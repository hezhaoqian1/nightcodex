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
import {
  SAVE_STORAGE_SOFT_WARN_CHARS,
  type SaveSlotId,
  type SaveSlotStorageUsage,
  type SaveSlotSummary,
} from '../save/slots';
import type {
  BaseCampLastRunView,
  BaseCampStarterOptionView,
  BaseCampView,
} from './baseCampView';
import type { NewlyBoundBeastView } from './viewModel';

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
  readonly onSwitchSaveSlot?: (slotId: SaveSlotId) => void;
  readonly onCopySaveSlot?: (
    sourceSlotId: SaveSlotId,
    targetSlotId: SaveSlotId,
    overwrite?: boolean,
  ) => void;
  readonly onDeleteSaveSlot?: (slotId: SaveSlotId) => void;
  readonly onCardReveal?: (index: number, speciesId: string) => void;
  readonly onUnlockHighlight?: (unlockCount: number) => void;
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
type PendingSaveSlotConfirm =
  | {
      readonly kind: 'copy';
      readonly sourceSlotId: SaveSlotId;
      readonly targetSlotId: SaveSlotId;
    }
  | {
      readonly kind: 'delete';
      readonly slotId: SaveSlotId;
    };

const HARVEST_CARD_STAGGER_MS = 260;
const UNLOCK_DING_POST_FLIP_MS = 220;
const UNLOCK_DETAIL_MAX_CHARS = 18;

const SIG_FIELD = '\u001f';
const SIG_RECORD = '\u001e';
const SIG_GROUP = '\u001d';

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

function addClass(el: HTMLElement, token: string): void {
  if (!token) return;
  if (el.classList && typeof el.classList.add === 'function') {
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
    el.classList.remove(token);
    return;
  }
  const tokens = el.className.split(/\s+/).filter((t) => t.length > 0 && t !== token);
  el.className = tokens.join(' ');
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
  while (el.children.length > 0) {
    const child = el.children[el.children.length - 1];
    if (!child) break;
    if (typeof child.remove === 'function') {
      child.remove();
    } else if (typeof el.removeChild === 'function') {
      el.removeChild(child);
    } else {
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

function safeInt(value: number, min = 0, fallback = min): number {
  if (!Number.isFinite(value)) {
    return fallback;
  }
  return Math.max(min, Math.round(value));
}

function clampPct(value: number): number {
  if (!Number.isFinite(value)) {
    return 0;
  }
  return Math.max(0, Math.min(100, value));
}

function formatBonusPct(value: number): string {
  if (!Number.isFinite(value) || value <= 0) {
    return '0';
  }
  const rounded = Math.round(value * 10) / 10;
  return Number.isInteger(rounded)
    ? String(rounded)
    : rounded.toFixed(1).replace(/\.0$/, '');
}

function formatDifficultyMasteryHint(item: DifficultyMasteryItem | undefined): string | null {
  if (!item) {
    return null;
  }
  const runs = safeInt(item.runs, 0);
  if (runs <= 0) {
    return null;
  }
  if (item.cleared || safeInt(item.victories, 0) > 0) {
    const winRatePct = clampPct(
      Math.floor((Number.isFinite(item.winRateBp) ? item.winRateBp : 0) / 100),
    );
    const bestStreak = safeInt(item.bestStreak, 0);
    if (
      typeof item.fastestVictoryTurns === 'number' &&
      Number.isFinite(item.fastestVictoryTurns) &&
      item.fastestVictoryTurns >= 0
    ) {
      return `已通关 · 胜率 ${winRatePct}% · 最佳连胜 ${bestStreak} · 最快 ${safeInt(item.fastestVictoryTurns, 0)} 回合`;
    }
    return `已通关 · 胜率 ${winRatePct}% · 最佳连胜 ${bestStreak}`;
  }
  const bestFloor = safeInt(item.bestFloor, 1);
  return `已尝试 ${runs} 局 · 最高第 ${bestFloor} 层`;
}

function getHiDpiRatio(): number {
  const raw = typeof window !== 'undefined' ? window.devicePixelRatio : 1;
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
    canvas.width = 0;
    canvas.height = 0;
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

function formatConciseUnlockDetail(
  rawDetail: string,
  maxChars = UNLOCK_DETAIL_MAX_CHARS,
): string {
  const trimmed = rawDetail.trim();
  if (trimmed.length <= maxChars) {
    return trimmed;
  }
  const colonIdx = trimmed.search(/[：:]/);
  if (colonIdx >= 4 && colonIdx <= maxChars) {
    return trimmed.slice(0, colonIdx).trim();
  }
  let bestStop = -1;
  for (let i = 4; i <= maxChars && i < trimmed.length; i += 1) {
    const ch = trimmed[i];
    if (ch === '，' || ch === '；' || ch === '。' || ch === ',' || ch === ';') {
      bestStop = i;
    }
  }
  if (bestStop >= 4) {
    return trimmed.slice(0, bestStop).trim();
  }
  return `${trimmed.slice(0, Math.max(1, maxChars - 1)).trimEnd()}…`;
}

function computeHarvestBaseSignature(lastRun: BaseCampLastRunView | null): string | null {
  if (lastRun === null) {
    return null;
  }
  let out =
    `${lastRun.outcome}${SIG_FIELD}${safeInt(lastRun.floorReached, 1)}${SIG_FIELD}${safeInt(lastRun.maxFloor, 1)}` +
    `${SIG_FIELD}${safeInt(lastRun.battlesWon, 0)}${SIG_FIELD}${safeInt(lastRun.relicsCollected, 0)}` +
    `${SIG_FIELD}${safeInt(lastRun.codexBoundBefore, 0)}${SIG_FIELD}${safeInt(lastRun.codexBoundAfter, 0)}` +
    `${SIG_FIELD}${safeInt(lastRun.codexTotal, 1)}${SIG_FIELD}${lastRun.bonusPctAfter}` +
    `${SIG_FIELD}${lastRun.bonusDeltaLabel ?? ''}${SIG_GROUP}${lastRun.newlyBoundBeasts.length}`;
  for (let i = 0; i < lastRun.newlyBoundBeasts.length; i += 1) {
    const b = lastRun.newlyBoundBeasts[i]!;
    out += `${SIG_RECORD}${b.speciesId}${SIG_FIELD}${b.name}${SIG_FIELD}${b.clan}${SIG_FIELD}${b.element}`;
  }
  out += `${SIG_GROUP}${lastRun.unlockNotices.length}`;
  for (let i = 0; i < lastRun.unlockNotices.length; i += 1) {
    const n = lastRun.unlockNotices[i]!;
    out += `${SIG_RECORD}${n.id}${SIG_FIELD}${n.kind}${SIG_FIELD}${n.title}${SIG_FIELD}${n.detail}${SIG_FIELD}${n.speciesId ?? ''}`;
  }
  return out;
}

function computeHarvestSignature(lastRun: BaseCampLastRunView | null, dpr: number): string | null {
  const base = computeHarvestBaseSignature(lastRun);
  return base === null ? null : `${base}${SIG_FIELD}${dpr}`;
}

function computeSquadSignature(view: BaseCampView, isPreview: boolean, dpr: number): string {
  const starterMap = new Map<string, BaseCampStarterOptionView>();
  for (let i = 0; i < view.starters.length; i += 1) {
    const s = view.starters[i]!;
    starterMap.set(s.speciesId, s);
  }
  let out = `${dpr}${SIG_FIELD}${view.maxPartySize}${SIG_FIELD}${isPreview ? '1' : '0'}${SIG_FIELD}${view.selectedStarterIds.length}`;
  for (let i = 0; i < view.selectedStarterIds.length; i += 1) {
    const id = view.selectedStarterIds[i]!;
    const s = starterMap.get(id);
    if (s) {
      out +=
        `${SIG_RECORD}${s.speciesId}${SIG_FIELD}${s.name}${SIG_FIELD}${s.clan}${SIG_FIELD}${s.element}` +
        `${SIG_FIELD}${s.maxHp}${SIG_FIELD}${s.atk}${SIG_FIELD}${s.def}${SIG_FIELD}${s.spd}${SIG_FIELD}${s.rarity}`;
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
): string {
  let out =
    `${dpr}${SIG_FIELD}${availability}${SIG_FIELD}${clan}${SIG_FIELD}${isPreview ? '1' : '0'}${SIG_FIELD}${view.maxPartySize}` +
    `${SIG_FIELD}${view.unlockedCount}${SIG_FIELD}${view.lockedCount}` +
    `${SIG_GROUP}${view.selectedStarterIds.length}`;
  for (let i = 0; i < view.selectedStarterIds.length; i += 1) {
    out += `${SIG_FIELD}${view.selectedStarterIds[i]!}`;
  }
  out += `${SIG_GROUP}${view.starters.length}`;
  for (let i = 0; i < view.starters.length; i += 1) {
    const s = view.starters[i]!;
    out +=
      `${SIG_RECORD}${s.speciesId}${SIG_FIELD}${s.name}${SIG_FIELD}${s.state}` +
      `${SIG_FIELD}${s.selectedSlotNumber ?? ''}${SIG_FIELD}${s.unlockedJustNow ? '1' : '0'}` +
      `${SIG_FIELD}${s.discovered ? '1' : '0'}${SIG_FIELD}${s.unlockConditionLabel}` +
      `${SIG_FIELD}${s.unlockProgressLabel ?? ''}`;
  }
  return out;
}

interface HarvestCardHandle {
  readonly cardEl: HTMLDivElement;
  readonly tagEl: HTMLSpanElement;
  readonly portraitCanvas: HTMLCanvasElement;
  readonly beast: NewlyBoundBeastView;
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
  let availabilityFilter: AvailabilityFilter = 'all';
  let clanFilter: ClanFilter = 'all';

  let lastHarvestSignature: string | null = null;
  let lastHarvestBaseSignature: string | null = null;
  let lastSquadSignature: string | null = null;
  let lastLoadoutSignature: string | null = null;
  let lastSaveSlotsSignature: string | null = null;
  let lastRosterSignature: string | null = null;
  let pendingSaveSlotConfirm: PendingSaveSlotConfirm | null = null;

  const harvestCanvases: HTMLCanvasElement[] = [];
  const squadPortraitCache = new Map<string, SquadCanvasCacheEntry>();
  const squadEmblemCache = new Map<string, SquadCanvasCacheEntry>();
  const rosterCardCache = new Map<string, CachedRosterCardEntry>();
  let emptyRosterEl: HTMLDivElement | null = null;

  const pendingTimers = new Set<ReturnType<typeof setTimeout>>();
  let harvestCards: HarvestCardHandle[] = [];
  let unlockPills: HTMLDivElement[] = [];
  let unlockHighlighted = false;

  const dynamicCleanupFns: Array<() => void> = [];
  const squadCleanupFns: Array<() => void> = [];
  const loadoutCleanupFns: Array<() => void> = [];
  const saveSlotsCleanupFns: Array<() => void> = [];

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

  function clearHarvestTimers(): void {
    for (const timerId of pendingTimers) {
      clearTimeout(timerId);
    }
    pendingTimers.clear();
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

  const harvestSummaryEl = createEl('div', 'nc-basecamp-harvest-summary nc-num', '');
  const harvestCardsRow = createEl('div', 'nc-basecamp-harvest-cards');
  const unlockStripEl = createEl('div', 'nc-basecamp-unlock-strip');
  unlockStripEl.setAttribute('role', 'status');
  unlockStripEl.setAttribute('aria-live', 'polite');
  unlockStripEl.hidden = true;

  harvestSection.appendChild(harvestSummaryEl);
  harvestSection.appendChild(harvestCardsRow);
  harvestSection.appendChild(unlockStripEl);
  shell.appendChild(harvestSection);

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

  const saveSlotsSectionEl = createEl('div', 'nc-basecamp-saveslots');
  saveSlotsSectionEl.setAttribute('aria-label', '存档槽位管理');
  saveSlotsSectionEl.hidden = true;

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
  squadCol.appendChild(saveSlotsSectionEl);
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
    btn.dataset.filterKind = 'availability';
    btn.dataset.filterValue = val;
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
    btn.dataset.filterKind = 'clan';
    btn.dataset.filterValue = opt.value;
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
        renderRoster(currentView, currentIsPreview);
      } else {
        queueRosterScrollCue();
      }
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
      if (typeof window !== 'undefined' && typeof window.cancelAnimationFrame === 'function') {
        window.cancelAnimationFrame(rosterScrollRafId);
      } else if (typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(rosterScrollRafId);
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
      typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function';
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
    handlers?.onOpenChronicle?.();
  };

  const onCodexClick = (): void => {
    if (destroyed) return;
    codexBtn.blur?.();
    handlers?.onOpenCodex?.();
  };

  const onStartClick = (): void => {
    if (destroyed || startBtn.disabled || currentView === null) return;
    if (currentView.selectedStarterIds.length === 0) return;
    startBtn.blur?.();
    handlers?.onStartRun?.([...currentView.selectedStarterIds]);
  };

  const onResetClick = (): void => {
    if (destroyed || resetBtn.disabled) return;
    resetBtn.blur?.();
    handlers?.onResetDefaultSquad?.();
  };

  chronicleBtn.addEventListener('click', onChronicleClick);
  codexBtn.addEventListener('click', onCodexClick);
  startBtn.addEventListener('click', onStartClick);
  resetBtn.addEventListener('click', onResetClick);

  // =========================================================================
  // Filter Helpers
  // =========================================================================
  function syncFilterChipStates(): void {
    for (const [val, btn] of availabilityButtons) {
      const active = val === availabilityFilter;
      toggleClass(btn, 'nc-filter-chip--active', active);
      btn.setAttribute('aria-pressed', String(active));
    }
    for (const [val, btn] of clanButtons) {
      const active = val === clanFilter;
      toggleClass(btn, 'nc-filter-chip--active', active);
      btn.setAttribute('aria-pressed', String(active));
    }
  }

  function updateAvailabilityCounts(view: BaseCampView): void {
    const allBtn = availabilityButtons.get('all');
    const unlockedBtn = availabilityButtons.get('unlocked');
    const lockedBtn = availabilityButtons.get('locked');
    if (allBtn) {
      allBtn.textContent = `全部 (${view.starters.length})`;
    }
    if (unlockedBtn) {
      unlockedBtn.textContent = `可选 (${safeInt(view.unlockedCount, 0)})`;
    }
    if (lockedBtn) {
      lockedBtn.textContent = `未解锁 (${safeInt(view.lockedCount, 0)})`;
    }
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
    handle.tagEl.textContent = '✦ 新入谱';
    handlers?.onCardReveal?.(index, handle.speciesId);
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
    handlers?.onUnlockHighlight?.(unlockPills.length);
  }

  function clearHarvestDom(): void {
    clearHarvestTimers();
    releaseCanvases(harvestCanvases);
    clearElementChildren(harvestCardsRow);
    clearElementChildren(unlockStripEl);
    removeClass(unlockStripEl, 'nc-basecamp-unlock-strip--ding');
    unlockStripEl.hidden = true;
    harvestCards = [];
    unlockPills = [];
    unlockHighlighted = false;
  }

  function renderHarvest(lastRun: BaseCampLastRunView | null, instantReveal: boolean): void {
    const dpr = getHiDpiRatio();
    const nextBaseSig = computeHarvestBaseSignature(lastRun);
    const nextSig = computeHarvestSignature(lastRun, dpr);
    if (nextSig === null || nextBaseSig === null || lastRun === null) {
      harvestSection.hidden = true;
      lastHarvestSignature = null;
      lastHarvestBaseSignature = null;
      clearHarvestDom();
      return;
    }

    harvestSection.hidden = false;

    if (nextSig === lastHarvestSignature) {
      if (instantReveal) {
        clearHarvestTimers();
        for (let i = 0; i < harvestCards.length; i += 1) {
          revealHarvestCardAt(i);
        }
        triggerUnlockDing();
      }
      return;
    }

    // DPR-only change for the same harvest snapshot: redraw canvases in place without re-firing callbacks
    if (nextBaseSig === lastHarvestBaseSignature) {
      lastHarvestSignature = nextSig;
      for (let i = 0; i < harvestCards.length; i += 1) {
        const handle = harvestCards[i]!;
        drawHarvestBeastPortrait(handle.portraitCanvas, handle.beast, HARVEST_PORTRAIT_CSS_SIZE);
      }
      if (instantReveal) {
        clearHarvestTimers();
        for (let i = 0; i < harvestCards.length; i += 1) {
          revealHarvestCardAt(i);
        }
        triggerUnlockDing();
      }
      return;
    }

    lastHarvestSignature = nextSig;
    lastHarvestBaseSignature = nextBaseSig;
    clearHarvestDom();

    const floorReached = safeInt(lastRun.floorReached, 1);
    const maxFloor = Math.max(floorReached, safeInt(lastRun.maxFloor, floorReached));
    const battlesWon = safeInt(lastRun.battlesWon, 0);
    const relicsCollected = safeInt(lastRun.relicsCollected, 0);
    const codexBefore = safeInt(lastRun.codexBoundBefore, 0);
    const codexAfter = safeInt(lastRun.codexBoundAfter, codexBefore);
    const codexTotal = Math.max(1, safeInt(lastRun.codexTotal, 1));
    const outcomeTag = lastRun.outcome === 'victory' ? '凯旋归夜' : '夜行止步';
    const deltaPart =
      lastRun.bonusDeltaLabel && lastRun.bonusDeltaLabel.trim().length > 0
        ? ` · 共鸣 ${lastRun.bonusDeltaLabel.trim()}`
        : '';

    harvestSummaryEl.textContent = `上局归来（${outcomeTag}）：第 ${floorReached}/${maxFloor} 层 · 胜 ${battlesWon} 战 · 遗物 ${relicsCollected} 件 · 兽谱 ${codexBefore} → ${codexAfter}/${codexTotal}${deltaPart}`;

    // Render newly-bound beast cards (staggered flip in live mode, instant in reducedMotion/preview)
    const beasts = lastRun.newlyBoundBeasts;
    harvestCardsRow.hidden = beasts.length === 0;
    for (let i = 0; i < beasts.length; i += 1) {
      const beast = beasts[i]!;
      const cardEl = createEl(
        'div',
        instantReveal
          ? 'nc-basecamp-harvest-card nc-basecamp-harvest-card--revealed'
          : 'nc-basecamp-harvest-card nc-basecamp-harvest-card--sealed',
      );
      cardEl.dataset.speciesId = beast.speciesId;
      cardEl.dataset.revealIndex = String(i);

      const tagEl = createEl('span', 'nc-basecamp-harvest-tag', '✦ 新入谱');
      const portrait = createEl('canvas', 'nc-canvas-icon nc-basecamp-harvest-portrait');
      drawHarvestBeastPortrait(portrait, beast, HARVEST_PORTRAIT_CSS_SIZE);
      harvestCanvases.push(portrait);

      const info = createEl('div', 'nc-basecamp-harvest-info');
      info.appendChild(createEl('strong', 'nc-basecamp-harvest-name', beast.name));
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
        speciesId: beast.speciesId,
        revealed: instantReveal,
      });
    }

    // Render "叮" golden lacquer unlock notice strip
    const notices = lastRun.unlockNotices;
    unlockStripEl.hidden = notices.length === 0;
    for (const notice of notices) {
      const pill = createEl(
        'div',
        `nc-basecamp-unlock-pill nc-basecamp-unlock-pill--${notice.kind}`,
      );
      pill.dataset.unlockId = notice.id;
      if (notice.speciesId) {
        pill.dataset.speciesId = notice.speciesId;
      }
      const fullDetail = notice.detail.trim();
      pill.title = fullDetail.length > 0 ? `${notice.title}：${fullDetail}` : notice.title;
      pill.appendChild(createEl('strong', 'nc-basecamp-unlock-title', notice.title));
      if (fullDetail.length > 0) {
        const conciseDetail = formatConciseUnlockDetail(fullDetail);
        pill.appendChild(createEl('span', 'nc-basecamp-unlock-detail', conciseDetail));
      }
      unlockPills.push(pill);
      unlockStripEl.appendChild(pill);
    }

    // Trigger immediate or staggered reveals
    if (instantReveal) {
      for (let i = 0; i < harvestCards.length; i += 1) {
        const handle = harvestCards[i];
        if (handle) {
          handlers?.onCardReveal?.(i, handle.speciesId);
        }
      }
      if (unlockPills.length > 0) {
        triggerUnlockDing();
      }
    } else {
      for (let i = 0; i < harvestCards.length; i += 1) {
        const cardIndex = i;
        scheduleHarvestTimer((cardIndex + 1) * HARVEST_CARD_STAGGER_MS, () => {
          revealHarvestCardAt(cardIndex);
        });
      }
      if (unlockPills.length > 0) {
        const dingDelay =
          harvestCards.length * HARVEST_CARD_STAGGER_MS + UNLOCK_DING_POST_FLIP_MS;
        scheduleHarvestTimer(dingDelay, () => {
          triggerUnlockDing();
        });
      }
    }
  }

  // =========================================================================
  // Left Column: 3-Slot Squad Tray & Synergy Coverage
  // =========================================================================
  function renderSquad(view: BaseCampView, isPreview: boolean): void {
    const dpr = getHiDpiRatio();
    const nextSig = computeSquadSignature(view, isPreview, dpr);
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

    const maxParty = Math.max(1, safeInt(view.maxPartySize, 3));
    const starterById = new Map<string, BaseCampStarterOptionView>();
    const livePortraitKeys = new Set<string>();
    for (const s of view.starters) {
      starterById.set(s.speciesId, s);
      livePortraitKeys.add(getSquadPortraitCacheKey(s, dpr));
    }

    const selectedOptions: BaseCampStarterOptionView[] = [];
    for (const id of view.selectedStarterIds.slice(0, maxParty)) {
      const found = starterById.get(id);
      if (found) {
        selectedOptions.push(found);
      }
    }

    squadCountEl.textContent = `${selectedOptions.length}/${maxParty}`;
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
        slotEl.dataset.slotNumber = String(slotNumber);
        slotEl.dataset.speciesId = member.speciesId;

        const slotHeader = createEl('div', 'nc-basecamp-slot-head');
        slotHeader.appendChild(createEl('span', 'nc-basecamp-slot-badge', roleLabel));
        slotHeader.appendChild(createEl('span', 'nc-basecamp-slot-role', member.roleLabel));
        slotEl.appendChild(slotHeader);

        const slotMain = createEl('div', 'nc-basecamp-slot-main');
        const portrait = getCachedSquadPortrait(member, dpr, activePortraitKeys);
        moveNodeToParent(slotMain, portrait);

        const info = createEl('div', 'nc-basecamp-slot-info');
        info.appendChild(createEl('strong', 'nc-basecamp-slot-name', member.name));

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
            `血 ${member.maxHp} · 攻 ${member.atk} · 防 ${member.def} · 速 ${member.spd}`,
          ),
        );
        slotMain.appendChild(info);
        slotEl.appendChild(slotMain);

        const actions = createEl('div', 'nc-basecamp-slot-actions');
        if (slotIdx > 0) {
          const promoteBtn = createEl('button', 'nc-btn nc-basecamp-promote-btn', '设为主战');
          promoteBtn.type = 'button';
          promoteBtn.dataset.action = 'promote';
          promoteBtn.dataset.speciesId = member.speciesId;
          promoteBtn.disabled = isPreview || handlers?.onPromoteLead === undefined;
          const speciesId = member.speciesId;
          const onPromote = (): void => {
            if (destroyed || promoteBtn.disabled) return;
            handlers?.onPromoteLead?.(speciesId);
          };
          promoteBtn.addEventListener('click', onPromote);
          squadCleanupFns.push(() => promoteBtn.removeEventListener('click', onPromote));
          actions.appendChild(promoteBtn);
        }

        const isSoleMember = selectedOptions.length <= 1;
        const removeBtn = createEl('button', 'nc-btn nc-basecamp-remove-btn', '移出');
        removeBtn.type = 'button';
        removeBtn.dataset.action = 'remove';
        removeBtn.dataset.speciesId = member.speciesId;
        removeBtn.disabled = isPreview || isSoleMember || handlers?.onToggleStarter === undefined;
        if (isSoleMember) {
          removeBtn.title = '至少保留 1 只夜兽出征';
        }
        const speciesId = member.speciesId;
        const onRemove = (): void => {
          if (destroyed || removeBtn.disabled) return;
          handlers?.onToggleStarter?.(speciesId);
        };
        removeBtn.addEventListener('click', onRemove);
        squadCleanupFns.push(() => removeBtn.removeEventListener('click', onRemove));
        actions.appendChild(removeBtn);

        slotEl.appendChild(actions);
        squadSlotsEl.appendChild(slotEl);
      } else {
        const emptySlot = createEl('div', 'nc-basecamp-slot nc-basecamp-slot--empty');
        emptySlot.dataset.slotNumber = String(slotNumber);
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
    const relics = view.startingRelicOptions ?? [];
    const diffs = view.difficultyOptions ?? [];
    const masteryByDiff = new Map<string, DifficultyMasteryItem>();
    const diffSummaries = view.chronicle?.difficulties ?? [];
    for (let i = 0; i < diffSummaries.length; i += 1) {
      const item = diffSummaries[i]!;
      masteryByDiff.set(item.difficulty, item);
    }
    let sig = `${isPreview ? '1' : '0'}${SIG_FIELD}${view.selectedStartingRelicId ?? ''}${SIG_FIELD}${view.selectedDifficultyId ?? 'standard'}${SIG_GROUP}${relics.length}`;
    for (let i = 0; i < relics.length; i += 1) {
      const r = relics[i]!;
      sig += `${SIG_RECORD}${r.id}${SIG_FIELD}${r.unlocked ? '1' : '0'}${SIG_FIELD}${r.selected ? '1' : '0'}${SIG_FIELD}${r.progressLabel ?? ''}`;
    }
    sig += `${SIG_GROUP}${diffs.length}`;
    for (let i = 0; i < diffs.length; i += 1) {
      const d = diffs[i]!;
      const m = masteryByDiff.get(d.id);
      const masterySig = m
        ? `${m.cleared ? '1' : '0'}:${m.runs}:${m.victories}:${m.winRateBp}:${m.bestStreak}:${m.bestFloor}:${m.fastestVictoryTurns ?? ''}`
        : '';
      sig += `${SIG_RECORD}${d.id}${SIG_FIELD}${d.unlocked ? '1' : '0'}${SIG_FIELD}${d.selected ? '1' : '0'}${SIG_FIELD}${d.progressLabel ?? ''}${SIG_FIELD}${masterySig}`;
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
      readonly tone?: 'summary' | 'upside' | 'downside';
    }
    interface LoadoutDetailContent {
      readonly lines: readonly LoadoutDetailLine[];
      readonly tooltip: string;
    }

    const makeDetailContent = (lines: readonly LoadoutDetailLine[]): LoadoutDetailContent => ({
      lines,
      tooltip: lines.map((line) => line.text).join('\n'),
    });

    const selectedDiff = diffs.find((d) => d.selected) ?? diffs[0] ?? null;
    const selectedRelic = relics.find((r) => r.selected) ?? null;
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
        return makeDetailContent([
          { text: `${selectedDiff.name}：${selectedDiff.description}`, tone: 'summary' },
        ]);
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
        detailEl.appendChild(createEl('span', lineClass, line.text));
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
      const group = createEl('div', 'nc-basecamp-loadout-group');
      group.appendChild(createEl('span', 'nc-basecamp-loadout-label', '夜行难度'));
      const chips = createEl('div', 'nc-basecamp-loadout-chips');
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
        btn.dataset.difficultyId = diff.id;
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
        const canSelect = diff.unlocked && !isPreview && handlers?.onSelectDifficulty !== undefined;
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
            return;
          }
          if (!canSelect || btn.disabled) return;
          pinnedDetail = null;
          handlers?.onSelectDifficulty?.(diffId);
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
      const group = createEl('div', 'nc-basecamp-loadout-group');
      const relicLabelEl = createEl('span', 'nc-basecamp-loadout-label', relicHeaderText);
      relicLabelEl.title = hasScrollHint
        ? `开局遗物：已解锁 ${unlockedRelicCount}/${totalRelicCount} 件，每局可选 1 件携行；下方列表可上下滑动查看全部遗物。`
        : `开局遗物：已解锁 ${unlockedRelicCount}/${totalRelicCount} 件，每局可选 1 件携行。`;
      group.appendChild(relicLabelEl);
      const chips = createEl('div', 'nc-basecamp-loadout-chips');
      chips.setAttribute('role', 'group');
      chips.setAttribute('aria-label', '开局遗物选择');
      loadoutRelicLabelEl = relicLabelEl;
      loadoutRelicChipsEl = chips;
      loadoutRelicUnlockedCount = unlockedRelicCount;
      loadoutRelicTotalCount = totalRelicCount;

      const noneSelected = (view.selectedStartingRelicId ?? null) === null;
      const noneBtn = createEl(
        'button',
        `nc-btn nc-basecamp-loadout-chip${noneSelected ? ' nc-basecamp-loadout-chip--selected' : ''}`,
        '轻装无遗物',
      );
      noneBtn.type = 'button';
      noneBtn.dataset.relicId = '';
      noneBtn.setAttribute('aria-pressed', String(noneSelected));
      const noneInfo = '轻装无遗物：不携带开局遗物，规避一切遗物代价词条。';
      const noneDetail = makeDetailContent([{ text: noneInfo, tone: 'summary' }]);
      noneBtn.title = noneInfo;
      noneBtn.disabled = isPreview || handlers?.onSelectStartingRelic === undefined;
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
        handlers?.onSelectStartingRelic?.(null);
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
        btn.dataset.relicId = relic.id;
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
          relic.unlocked && !isPreview && handlers?.onSelectStartingRelic !== undefined;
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
            return;
          }
          if (!canSelect || btn.disabled) return;
          pinnedDetail = null;
          handlers?.onSelectStartingRelic?.(relic.selected ? null : relicId);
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

  function hasSlotPendingTxn(
    slot: SaveSlotSummary,
    slotUsage?: SaveSlotStorageUsage,
  ): boolean {
    return (
      slot.status !== 'version_mismatch' &&
      slot.status !== 'storage_unavailable' &&
      slotUsage !== undefined &&
      Number.isFinite(slotUsage.txnChars) &&
      slotUsage.txnChars > 0
    );
  }

  function hasSlotBackupData(slotUsage?: SaveSlotStorageUsage): boolean {
    return (
      slotUsage !== undefined &&
      Number.isFinite(slotUsage.backupChars) &&
      slotUsage.backupChars > 0
    );
  }

  function formatSaveSlotMetaLabel(
    slot: SaveSlotSummary,
    isActive = false,
    slotUsage?: SaveSlotStorageUsage,
  ): string {
    if (slot.status === 'version_mismatch') {
      return '高版本锁';
    }
    if (slot.status === 'storage_unavailable') {
      return '存储不可用';
    }
    if (!isActive && hasSlotPendingTxn(slot, slotUsage)) {
      return '待前滚结算';
    }
    if (slot.status === 'empty') {
      return '空槽';
    }
    if (slot.status === 'corrupted') {
      return '主档异常';
    }
    if (slot.hasActiveRun && slot.activeRunFloor !== null) {
      return `第${safeInt(slot.activeRunFloor, 1)}层局内`;
    }
    const pacted = safeInt(slot.pactedSpeciesCount, 0);
    const total = Math.max(1, safeInt(slot.totalSpeciesCount, 1));
    return `兽谱 ${pacted}/${total}`;
  }

  function formatSaveStorageChars(chars: number): string {
    if (!Number.isFinite(chars) || chars <= 0) {
      return '0 B';
    }
    const safe = Math.floor(chars);
    if (safe < 1024) {
      return `${safe} B`;
    }
    if (safe < 1024 * 1024) {
      return `${(safe / 1024).toFixed(1)} KiB`;
    }
    return `${(safe / (1024 * 1024)).toFixed(2)} MiB`;
  }

  function formatSaveSlotUsageSuffix(slotUsage?: SaveSlotStorageUsage): string {
    if (slotUsage === undefined || !Number.isFinite(slotUsage.totalChars) || slotUsage.totalChars <= 0) {
      return '';
    }
    const totalLabel = formatSaveStorageChars(slotUsage.totalChars);
    const items: string[] = [];
    if (Number.isFinite(slotUsage.replayChars) && slotUsage.replayChars > 0) {
      items.push(`含回放 ${formatSaveStorageChars(slotUsage.replayChars)} · 支持跨刷新续录`);
    }
    if (Number.isFinite(slotUsage.backupChars) && slotUsage.backupChars > 0) {
      items.push('含影备');
    }
    if (Number.isFinite(slotUsage.txnChars) && slotUsage.txnChars > 0) {
      items.push('含待恢复结算日志');
    }

    if (items.length > 0) {
      return ` · 占用 ${totalLabel}（${items.join(' · ')}）`;
    }
    return ` · 占用 ${totalLabel}`;
  }

  function formatSaveSavedAtSuffix(savedAtMs: number | null): string {
    if (
      savedAtMs === null ||
      typeof savedAtMs !== 'number' ||
      !Number.isFinite(savedAtMs) ||
      savedAtMs <= 0
    ) {
      return '';
    }
    const d = new Date(Math.floor(savedAtMs));
    if (!Number.isFinite(d.getTime())) {
      return '';
    }
    const pad2 = (n: number): string => String(n).padStart(2, '0');
    const year = String(d.getFullYear()).padStart(4, '0');
    const label = `${year}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
    return ` · 保存于 ${label}`;
  }

  function formatActiveRunDifficultyLabel(difficultyId: string | null | undefined): string | null {
    if (difficultyId === 'standard') return '常规夜行';
    if (difficultyId === 'ashen') return '灰烬深夜';
    if (difficultyId === 'abyssal') return '渊夜试炼';
    return null;
  }

  function formatActiveRunPhaseLabel(phase: 'explore' | 'battle' | null | undefined): string | null {
    if (phase === 'battle') return '战斗中';
    if (phase === 'explore') return '探索中';
    return null;
  }

  function formatSaveSlotTooltip(
    slot: SaveSlotSummary,
    isActive: boolean,
    slotUsage?: SaveSlotStorageUsage,
  ): string {
    const slotTitle = `档位 ${slot.slotId + 1}${isActive ? '（当前）' : ''}`;
    const usageSuffix = formatSaveSlotUsageSuffix(slotUsage);
    const savedAtSuffix = formatSaveSavedAtSuffix(slot.lastSavedAt);
    const pendingTxnHint =
      !isActive && hasSlotPendingTxn(slot, slotUsage)
        ? '（切入将自动前滚恢复未完成结算）'
        : '';
    if (slot.status === 'empty') {
      if (hasSlotPendingTxn(slot, slotUsage)) {
        if (!isActive) {
          return `${slotTitle}：检测到未完成结算日志（主档待建），切入将自动前滚恢复未完成结算。${usageSuffix}`;
        }
        return `${slotTitle}：检测到未完成结算日志（主档待建），刷新或重试保存后将尝试恢复；若持续失败可点击「清空档位 ${slot.slotId + 1}」。${usageSuffix}`;
      }
      if (hasSlotBackupData(slotUsage)) {
        if (isActive) {
          return `${slotTitle}：主档为空（含残留影备数据），可直接启程或点击「清空档位 ${slot.slotId + 1}」清理残留影备。${usageSuffix}`;
        }
        return `${slotTitle}：主档为空（含残留影备数据），点击可切换至此槽位开启独立进度或清理残留影备。${usageSuffix}`;
      }
      return `${slotTitle}：空槽，点击可切换至此槽位开启独立进度。${usageSuffix}`;
    }
    if (slot.status === 'version_mismatch') {
      return `${slotTitle}：检测到更高版本存档，已自动保护以免覆写。${savedAtSuffix}${usageSuffix}`;
    }
    if (slot.status === 'corrupted') {
      if (!isActive && hasSlotPendingTxn(slot, slotUsage)) {
        return `${slotTitle}：检测到主档损坏且含未完成结算日志，切入将优先尝试自动前滚恢复；若仍异常可清空槽位重置。${savedAtSuffix}${usageSuffix}`;
      }
      return `${slotTitle}：存档数据异常，可切换后清空槽位重新开始。${savedAtSuffix}${usageSuffix}`;
    }
    if (slot.status === 'storage_unavailable') {
      return `${slotTitle}：本地存储不可用。`;
    }
    const pacted = safeInt(slot.pactedSpeciesCount, 0);
    const total = Math.max(1, safeInt(slot.totalSpeciesCount, 1));
    const attempted = safeInt(slot.runsAttempted, 0);
    const completed = safeInt(slot.runsCompleted, 0);
    const best = safeInt(slot.bestFloor, 0);
    let runPart = '';
    if (slot.hasActiveRun && slot.activeRunFloor !== null) {
      const runSegments: string[] = [`局内第 ${safeInt(slot.activeRunFloor, 1)} 层`];
      const phaseLabel = formatActiveRunPhaseLabel(slot.activeRunPhase);
      if (phaseLabel !== null) {
        runSegments.push(phaseLabel);
      }
      const diffLabel = formatActiveRunDifficultyLabel(slot.activeRunDifficultyId);
      if (diffLabel !== null) {
        runSegments.push(diffLabel);
      }
      runPart = `${runSegments.join(' · ')}（切换将续玩）· `;
    }
    return `${slotTitle}：${runPart}兽谱 ${pacted}/${total} · 已潜 ${attempted} 局 · 通关 ${completed} 局 · 最高第 ${best} 层${savedAtSuffix}${usageSuffix}${pendingTxnHint}`;
  }

  function renderSaveSlots(view: BaseCampView, isPreview: boolean): boolean {
    const hasSwitch = handlers?.onSwitchSaveSlot !== undefined;
    const hasCopy = handlers?.onCopySaveSlot !== undefined;
    const hasDelete = handlers?.onDeleteSaveSlot !== undefined;
    const rawSlots = view.saveSlots;
    const validRawSlots = Array.isArray(rawSlots)
      ? rawSlots.filter(
          (s): s is SaveSlotSummary =>
            s != null &&
            typeof s === 'object' &&
            (s.slotId === 0 || s.slotId === 1 || s.slotId === 2),
        )
      : [];
    if ((!hasSwitch && !hasCopy && !hasDelete) || validRawSlots.length === 0) {
      pendingSaveSlotConfirm = null;
      if (lastSaveSlotsSignature !== '') {
        lastSaveSlotsSignature = '';
        runCleanup(saveSlotsCleanupFns);
        clearElementChildren(saveSlotsSectionEl);
      }
      saveSlotsSectionEl.hidden = true;
      return false;
    }

    const slots = [...validRawSlots].sort((a, b) => a.slotId - b.slotId);
    const activeSlotId: SaveSlotId =
      view.activeSaveSlotId === 0 || view.activeSaveSlotId === 1 || view.activeSaveSlotId === 2
        ? view.activeSaveSlotId
        : (slots.find((s) => s.isActive)?.slotId ?? slots[0]!.slotId);
    const activeSummary = slots.find((s) => s.slotId === activeSlotId) ?? slots[0]!;
    const canCopyFromActive = !isPreview && hasCopy && activeSummary.status === 'ok';

    const storageUsage =
      !isPreview && view.saveStorageUsage?.available === true ? view.saveStorageUsage : null;
    const usageBySlotId = new Map<SaveSlotId, SaveSlotStorageUsage>();
    if (storageUsage !== null && Array.isArray(storageUsage.slots)) {
      for (let i = 0; i < storageUsage.slots.length; i += 1) {
        const entry = storageUsage.slots[i];
        if (entry != null && typeof entry === 'object') {
          usageBySlotId.set(entry.slotId, entry);
        }
      }
    }

    const isSlotOccupied = (slot: SaveSlotSummary): boolean => {
      const slotUsage = usageBySlotId.get(slot.slotId);
      return (
        slot.status !== 'empty' ||
        hasSlotPendingTxn(slot, slotUsage) ||
        hasSlotBackupData(slotUsage)
      );
    };

    const canDeleteActive =
      !isPreview &&
      hasDelete &&
      activeSummary.status !== 'storage_unavailable' &&
      isSlotOccupied(activeSummary);

    const formatActiveRunDetailForWarning = (slot: SaveSlotSummary): string | null => {
      if (!slot.hasActiveRun || slot.activeRunFloor === null) {
        return null;
      }
      const parts: string[] = [`第 ${safeInt(slot.activeRunFloor, 1)} 层`];
      const phaseLabel = formatActiveRunPhaseLabel(slot.activeRunPhase);
      if (phaseLabel !== null) {
        parts.push(phaseLabel);
      }
      const diffLabel = formatActiveRunDifficultyLabel(slot.activeRunDifficultyId);
      if (diffLabel !== null) {
        parts.push(diffLabel);
      }
      return parts.join(' · ');
    };

    if (pendingSaveSlotConfirm !== null) {
      if (isPreview) {
        pendingSaveSlotConfirm = null;
      } else if (pendingSaveSlotConfirm.kind === 'copy') {
        const armedSourceSlotId = pendingSaveSlotConfirm.sourceSlotId;
        const armedTargetSlotId = pendingSaveSlotConfirm.targetSlotId;
        const targetSummary = slots.find((s) => s.slotId === armedTargetSlotId);
        if (
          !canCopyFromActive ||
          armedSourceSlotId !== activeSlotId ||
          targetSummary === undefined ||
          targetSummary.slotId === activeSlotId ||
          !isSlotOccupied(targetSummary)
        ) {
          pendingSaveSlotConfirm = null;
        }
      } else if (!canDeleteActive || pendingSaveSlotConfirm.slotId !== activeSlotId) {
        pendingSaveSlotConfirm = null;
      }
    }
    const safeTotalUsageChars =
      storageUsage !== null && Number.isFinite(storageUsage.totalChars) && storageUsage.totalChars >= 0
        ? Math.floor(storageUsage.totalChars)
        : null;
    const safeTotalUsageKeys =
      storageUsage !== null && Number.isFinite(storageUsage.totalKeyCount) && storageUsage.totalKeyCount >= 0
        ? Math.floor(storageUsage.totalKeyCount)
        : 0;
    const isNearStorageQuota =
      safeTotalUsageChars !== null && safeTotalUsageChars >= SAVE_STORAGE_SOFT_WARN_CHARS;

    const rawNotice = view.saveSlotNotice ?? null;
    const fallbackHealthNotice =
      !isPreview &&
      (rawNotice === null || rawNotice.text.trim().length === 0) &&
      (activeSummary.status === 'corrupted' || activeSummary.status === 'version_mismatch')
        ? activeSummary.status === 'version_mismatch'
          ? {
              tone: 'warn' as const,
              text: `▲ 档位 ${activeSlotId + 1} 为高版本存档（已保护原槽防覆盖）：可切换至其他档位，或升级版本后继续。`,
            }
          : {
              tone: 'warn' as const,
              text: `▲ 档位 ${activeSlotId + 1} 数据异常（已保护原槽防覆盖）：可切换至其他正常档位，或点击「清空档位 ${activeSlotId + 1}」重置。`,
            }
        : null;
    const fallbackQuotaNotice =
      !isPreview &&
      fallbackHealthNotice === null &&
      (rawNotice === null || rawNotice.text.trim().length === 0) &&
      isNearStorageQuota &&
      safeTotalUsageChars !== null
        ? {
            tone: 'warn' as const,
            text: `▲ 本地三槽总占用已达 ${formatSaveStorageChars(safeTotalUsageChars)}，建议导出 NC1 备份码或清理闲置槽位以免触达存储上限。`,
          }
        : null;
    const pendingTxnSlotNumbers: number[] = [];
    if (!isPreview && storageUsage !== null) {
      for (let i = 0; i < slots.length; i += 1) {
        const s = slots[i]!;
        if (s.slotId !== activeSlotId && hasSlotPendingTxn(s, usageBySlotId.get(s.slotId))) {
          pendingTxnSlotNumbers.push(s.slotId + 1);
        }
      }
    }
    const fallbackPendingTxnNotice =
      !isPreview &&
      fallbackHealthNotice === null &&
      fallbackQuotaNotice === null &&
      (rawNotice === null || rawNotice.text.trim().length === 0) &&
      pendingTxnSlotNumbers.length > 0
        ? {
            tone: 'info' as const,
            text: `✦ 检测到档位 ${pendingTxnSlotNumbers.join('、')} 存在未完成结算日志：切换至该档位将自动前滚恢复进度。`,
          }
        : null;
    let armedConfirmNotice: { readonly tone: 'warn'; readonly text: string } | null = null;
    if (!isPreview && pendingSaveSlotConfirm !== null) {
      if (pendingSaveSlotConfirm.kind === 'copy') {
        const srcNum = pendingSaveSlotConfirm.sourceSlotId + 1;
        const armedTargetSlotId = pendingSaveSlotConfirm.targetSlotId;
        const targetNum = armedTargetSlotId + 1;
        const targetSummary = slots.find((s) => s.slotId === armedTargetSlotId);
        if (targetSummary !== undefined) {
          const targetUsage = usageBySlotId.get(targetSummary.slotId);
          const runDetail = formatActiveRunDetailForWarning(targetSummary);
          if (hasSlotPendingTxn(targetSummary, targetUsage)) {
            armedConfirmNotice = {
              tone: 'warn',
              text: `▲ 档位 ${targetNum} 含未完成结算日志（建议先切换自动前滚恢复）：再次点击「确认覆盖档位 ${targetNum}」将覆盖并丢弃该日志（按 Esc 取消）。`,
            };
          } else if (targetSummary.status === 'version_mismatch') {
            armedConfirmNotice = {
              tone: 'warn',
              text: `▲ 档位 ${targetNum} 为高版本受保护存档：再次点击「确认覆盖档位 ${targetNum}」将强制覆盖该槽位（按 Esc 取消）。`,
            };
          } else if (runDetail !== null) {
            armedConfirmNotice = {
              tone: 'warn',
              text: `▲ 档位 ${targetNum} 含进行中残局（${runDetail}）：再次点击「确认覆盖档位 ${targetNum}」将覆盖并丢失该局进度（按 Esc 取消）。`,
            };
          } else if (targetSummary.status === 'ok') {
            const pacted = safeInt(targetSummary.pactedSpeciesCount, 0);
            const total = Math.max(1, safeInt(targetSummary.totalSpeciesCount, 1));
            const attempted = safeInt(targetSummary.runsAttempted, 0);
            armedConfirmNotice = {
              tone: 'warn',
              text: `▲ 再次点击「确认覆盖档位 ${targetNum}」将用档位 ${srcNum} 覆盖档位 ${targetNum}（兽谱 ${pacted}/${total} · 已潜 ${attempted} 局，按 Esc 取消）。`,
            };
          } else if (targetSummary.status === 'empty' && hasSlotBackupData(targetUsage)) {
            armedConfirmNotice = {
              tone: 'warn',
              text: `▲ 档位 ${targetNum} 含残留影备数据：再次点击「确认覆盖档位 ${targetNum}」将用档位 ${srcNum} 覆盖并清理该影备（按 Esc 取消）。`,
            };
          } else {
            armedConfirmNotice = {
              tone: 'warn',
              text: `▲ 再次点击「确认覆盖档位 ${targetNum}」将用档位 ${srcNum} 覆盖异常槽位（按 Esc 取消）。`,
            };
          }
        }
      } else {
        const slotNum = pendingSaveSlotConfirm.slotId + 1;
        const activeUsage = usageBySlotId.get(activeSummary.slotId);
        const runDetail = formatActiveRunDetailForWarning(activeSummary);
        if (hasSlotPendingTxn(activeSummary, activeUsage)) {
          armedConfirmNotice = {
            tone: 'warn',
            text: `▲ 档位 ${slotNum} 含未完成结算日志：再次点击「确认清空档位 ${slotNum}」将永久清除并丢弃该日志（按 Esc 取消）。`,
          };
        } else if (activeSummary.status === 'version_mismatch') {
          armedConfirmNotice = {
            tone: 'warn',
            text: `▲ 档位 ${slotNum} 为高版本受保护存档：再次点击「确认清空档位 ${slotNum}」将永久清除并不可恢复（按 Esc 取消）。`,
          };
        } else if (runDetail !== null) {
          armedConfirmNotice = {
            tone: 'warn',
            text: `▲ 档位 ${slotNum} 含进行中残局（${runDetail}）：再次点击「确认清空档位 ${slotNum}」将永久清除全部进度（按 Esc 取消）。`,
          };
        } else if (activeSummary.status === 'ok') {
          const pacted = safeInt(activeSummary.pactedSpeciesCount, 0);
          const total = Math.max(1, safeInt(activeSummary.totalSpeciesCount, 1));
          const attempted = safeInt(activeSummary.runsAttempted, 0);
          armedConfirmNotice = {
            tone: 'warn',
            text: `▲ 再次点击「确认清空档位 ${slotNum}」将永久清除全部进度（兽谱 ${pacted}/${total} · 已潜 ${attempted} 局，按 Esc 取消）。`,
          };
        } else if (activeSummary.status === 'empty' && hasSlotBackupData(activeUsage)) {
          armedConfirmNotice = {
            tone: 'warn',
            text: `▲ 档位 ${slotNum} 含残留影备数据：再次点击「确认清空档位 ${slotNum}」将清理该残留影备（按 Esc 取消）。`,
          };
        } else {
          armedConfirmNotice = {
            tone: 'warn',
            text: `▲ 再次点击「确认清空档位 ${slotNum}」将清空异常存档并重置为空槽（按 Esc 取消）。`,
          };
        }
      }
    }

    const notice =
      armedConfirmNotice !== null
        ? armedConfirmNotice
        : rawNotice !== null && rawNotice.text.trim().length > 0
          ? rawNotice
          : (fallbackHealthNotice ?? fallbackQuotaNotice ?? fallbackPendingTxnNotice);
    const confirmSig =
      pendingSaveSlotConfirm === null
        ? ''
        : pendingSaveSlotConfirm.kind === 'copy'
          ? `copy:${pendingSaveSlotConfirm.sourceSlotId}:${pendingSaveSlotConfirm.targetSlotId}`
          : `delete:${pendingSaveSlotConfirm.slotId}`;

    let sig = `${isPreview ? '1' : '0'}${SIG_FIELD}${hasSwitch ? '1' : '0'}${hasCopy ? '1' : '0'}${hasDelete ? '1' : '0'}${SIG_FIELD}${activeSlotId}${SIG_FIELD}${confirmSig}${SIG_FIELD}${notice?.tone ?? ''}${SIG_FIELD}${notice?.text ?? ''}${SIG_FIELD}${safeTotalUsageChars ?? ''}:${safeTotalUsageKeys}`;
    for (let i = 0; i < slots.length; i += 1) {
      const s = slots[i]!;
      const su = usageBySlotId.get(s.slotId);
      sig +=
        `${SIG_RECORD}${s.slotId}${SIG_FIELD}${s.isActive ? '1' : '0'}${SIG_FIELD}${s.status}` +
        `${SIG_FIELD}${s.hasMeta ? '1' : '0'}${SIG_FIELD}${s.hasActiveRun ? '1' : '0'}` +
        `${SIG_FIELD}${s.metaStatus}${SIG_FIELD}${s.runStatus}` +
        `${SIG_FIELD}${s.pactedSpeciesCount}/${s.totalSpeciesCount}` +
        `${SIG_FIELD}${s.bestFloor}:${s.runsCompleted}:${s.runsAttempted}` +
        `${SIG_FIELD}${s.activeRunFloor ?? ''}:${s.activeRunPhase ?? ''}:${s.activeRunDifficultyId ?? ''}:${s.lastSavedAt ?? ''}` +
        `${SIG_FIELD}${su !== undefined ? `${su.totalChars}:${su.replayChars}:${su.backupChars}:${su.txnChars}` : ''}`;
    }

    if (sig === lastSaveSlotsSignature) {
      return false;
    }
    lastSaveSlotsSignature = sig;
    runCleanup(saveSlotsCleanupFns);
    clearElementChildren(saveSlotsSectionEl);
    saveSlotsSectionEl.hidden = false;

    const head = createEl('div', 'nc-basecamp-saveslots-head');
    head.appendChild(createEl('span', 'nc-basecamp-saveslots-label', '存档槽位'));
    if (safeTotalUsageChars !== null) {
      const totalLabel = formatSaveStorageChars(safeTotalUsageChars);
      const usageEl = createEl(
        'span',
        isNearStorageQuota
          ? 'nc-basecamp-saveslots-usage nc-basecamp-saveslots-usage--warn nc-num'
          : 'nc-basecamp-saveslots-usage nc-num',
        isNearStorageQuota ? `▲ 占用偏高 ${totalLabel}` : `占用 ${totalLabel}`,
      );
      const usageTitle = isNearStorageQuota
        ? `本地三槽存储合计占用 ${totalLabel}（共 ${safeTotalUsageKeys} 项键值），接近浏览器存储上限，建议导出 NC1 备份码或清理闲置槽位。`
        : `本地三槽存储合计占用 ${totalLabel}（共 ${safeTotalUsageKeys} 项键值）`;
      usageEl.title = usageTitle;
      usageEl.setAttribute('aria-label', usageTitle);
      head.appendChild(usageEl);
    }
    saveSlotsSectionEl.appendChild(head);

    const pillsRow = createEl('div', 'nc-basecamp-saveslots-pills');
    pillsRow.setAttribute('role', 'group');
    pillsRow.setAttribute('aria-label', '存档槽位切换');

    for (let i = 0; i < slots.length; i += 1) {
      const slot = slots[i]!;
      const isActive = slot.slotId === activeSlotId;
      const isWarn = slot.status === 'corrupted' || slot.status === 'version_mismatch';
      const cls = [
        'nc-btn',
        'nc-basecamp-saveslot-btn',
        isActive ? 'nc-basecamp-saveslot-btn--active' : '',
        slot.status === 'empty' ? 'nc-basecamp-saveslot-btn--empty' : '',
        isWarn ? 'nc-basecamp-saveslot-btn--warn' : '',
      ]
        .filter(Boolean)
        .join(' ');
      const btn = createEl('button', cls);
      btn.type = 'button';
      btn.dataset.saveSlotAction = 'switch';
      btn.dataset.saveSlotId = String(slot.slotId);
      btn.setAttribute('aria-pressed', String(isActive));
      btn.title = formatSaveSlotTooltip(slot, isActive, usageBySlotId.get(slot.slotId));
      btn.setAttribute('aria-label', btn.title);
      btn.disabled = isPreview || !hasSwitch;
      if (btn.disabled) {
        btn.setAttribute('aria-disabled', 'true');
      }

      const titleSpan = createEl(
        'span',
        'nc-basecamp-saveslot-title',
        isActive ? `档位 ${slot.slotId + 1} · 当前` : `档位 ${slot.slotId + 1}`,
      );
      const metaSpan = createEl(
        'span',
        'nc-basecamp-saveslot-meta nc-num',
        formatSaveSlotMetaLabel(slot, isActive, usageBySlotId.get(slot.slotId)),
      );
      btn.appendChild(titleSpan);
      btn.appendChild(metaSpan);

      const targetId = slot.slotId;
      const onSlotClick = (): void => {
        if (destroyed || btn.disabled) {
          return;
        }
        if (targetId === activeSlotId) {
          if (pendingSaveSlotConfirm !== null) {
            pendingSaveSlotConfirm = null;
            if (currentView !== null) {
              renderSaveSlots(currentView, currentIsPreview);
            }
          }
          return;
        }
        pendingSaveSlotConfirm = null;
        handlers?.onSwitchSaveSlot?.(targetId);
      };
      btn.addEventListener('click', onSlotClick);
      saveSlotsCleanupFns.push(() => {
        btn.removeEventListener('click', onSlotClick);
      });
      pillsRow.appendChild(btn);
    }
    saveSlotsSectionEl.appendChild(pillsRow);

    if (hasCopy || hasDelete) {
      const actionsRow = createEl('div', 'nc-basecamp-saveslots-actions');
      actionsRow.setAttribute('role', 'group');
      actionsRow.setAttribute('aria-label', '当前档位复制与清空');

      if (hasCopy) {
        for (let i = 0; i < slots.length; i += 1) {
          const target = slots[i]!;
          if (target.slotId === activeSlotId) {
            continue;
          }
          const isOccupied = isSlotOccupied(target);
          const isArmed =
            pendingSaveSlotConfirm !== null &&
            pendingSaveSlotConfirm.kind === 'copy' &&
            pendingSaveSlotConfirm.sourceSlotId === activeSlotId &&
            pendingSaveSlotConfirm.targetSlotId === target.slotId;
          const label = isArmed
            ? `确认覆盖档位 ${target.slotId + 1}`
            : `复制→档位 ${target.slotId + 1}`;
          const cls = [
            'nc-btn',
            'nc-basecamp-saveslot-action',
            isArmed ? 'nc-basecamp-saveslot-action--armed' : '',
          ]
            .filter(Boolean)
            .join(' ');
          const copyBtn = createEl('button', cls, label);
          copyBtn.type = 'button';
          copyBtn.dataset.saveSlotAction = 'copy';
          copyBtn.dataset.saveSlotId = String(activeSlotId);
          copyBtn.dataset.saveSlotTarget = String(target.slotId);
          if (isArmed) {
            copyBtn.setAttribute('data-confirm-armed', 'true');
          }
          copyBtn.disabled = !canCopyFromActive;
          if (copyBtn.disabled) {
            copyBtn.setAttribute('aria-disabled', 'true');
          }
          copyBtn.title = !canCopyFromActive
            ? `当前档位 ${activeSlotId + 1} 暂无可复制的有效进度`
            : isArmed
              ? `再次点击将用档位 ${activeSlotId + 1} 覆盖档位 ${target.slotId + 1}（按 Esc 取消）`
              : isOccupied
                ? `复制档位 ${activeSlotId + 1} 至档位 ${target.slotId + 1}（需二次确认覆盖）`
                : `复制档位 ${activeSlotId + 1} 至空槽档位 ${target.slotId + 1}`;
          copyBtn.setAttribute('aria-label', copyBtn.title);

          const targetSlotId = target.slotId;
          const onCopyClick = (): void => {
            if (destroyed || copyBtn.disabled) {
              return;
            }
            if (isOccupied) {
              const alreadyArmed =
                pendingSaveSlotConfirm !== null &&
                pendingSaveSlotConfirm.kind === 'copy' &&
                pendingSaveSlotConfirm.sourceSlotId === activeSlotId &&
                pendingSaveSlotConfirm.targetSlotId === targetSlotId;
              if (!alreadyArmed) {
                pendingSaveSlotConfirm = {
                  kind: 'copy',
                  sourceSlotId: activeSlotId,
                  targetSlotId,
                };
                if (currentView !== null) {
                  renderSaveSlots(currentView, currentIsPreview);
                  if (typeof saveSlotsSectionEl.querySelectorAll === 'function') {
                    const refreshed = Array.from(
                      saveSlotsSectionEl.querySelectorAll('button'),
                    ) as HTMLButtonElement[];
                    const armedBtn = refreshed.find(
                      (b) =>
                        b.dataset.saveSlotAction === 'copy' &&
                        b.dataset.saveSlotTarget === String(targetSlotId),
                    );
                    armedBtn?.focus?.();
                  }
                }
                return;
              }
              pendingSaveSlotConfirm = null;
              handlers?.onCopySaveSlot?.(activeSlotId, targetSlotId, true);
              return;
            }
            pendingSaveSlotConfirm = null;
            handlers?.onCopySaveSlot?.(activeSlotId, targetSlotId, false);
          };
          copyBtn.addEventListener('click', onCopyClick);
          saveSlotsCleanupFns.push(() => {
            copyBtn.removeEventListener('click', onCopyClick);
          });
          actionsRow.appendChild(copyBtn);
        }
      }

      if (hasDelete) {
        const isDeleteArmed =
          pendingSaveSlotConfirm !== null &&
          pendingSaveSlotConfirm.kind === 'delete' &&
          pendingSaveSlotConfirm.slotId === activeSlotId;
        const delCls = [
          'nc-btn',
          'nc-basecamp-saveslot-action',
          'nc-basecamp-saveslot-action--danger',
          isDeleteArmed ? 'nc-basecamp-saveslot-action--armed' : '',
        ]
          .filter(Boolean)
          .join(' ');
        const delBtn = createEl(
          'button',
          delCls,
          isDeleteArmed ? `确认清空档位 ${activeSlotId + 1}` : `清空档位 ${activeSlotId + 1}`,
        );
        delBtn.type = 'button';
        delBtn.dataset.saveSlotAction = 'delete';
        delBtn.dataset.saveSlotId = String(activeSlotId);
        if (isDeleteArmed) {
          delBtn.setAttribute('data-confirm-armed', 'true');
        }
        delBtn.disabled = !canDeleteActive;
        if (delBtn.disabled) {
          delBtn.setAttribute('aria-disabled', 'true');
        }
        delBtn.title = !canDeleteActive
          ? `档位 ${activeSlotId + 1} 当前为空，无需清空`
          : isDeleteArmed
            ? `再次点击将永久清空档位 ${activeSlotId + 1} 全部进度（按 Esc 取消）`
            : activeSummary.status === 'version_mismatch'
              ? `清空高版本档位 ${activeSlotId + 1}（需二次点击确认，清空后不可恢复）`
              : `清空档位 ${activeSlotId + 1}（需二次点击确认）`;
        delBtn.setAttribute('aria-label', delBtn.title);

        const onDeleteClick = (): void => {
          if (destroyed || delBtn.disabled) {
            return;
          }
          const alreadyArmed =
            pendingSaveSlotConfirm !== null &&
            pendingSaveSlotConfirm.kind === 'delete' &&
            pendingSaveSlotConfirm.slotId === activeSlotId;
          if (!alreadyArmed) {
            pendingSaveSlotConfirm = { kind: 'delete', slotId: activeSlotId };
            if (currentView !== null) {
              renderSaveSlots(currentView, currentIsPreview);
              if (typeof saveSlotsSectionEl.querySelectorAll === 'function') {
                const refreshed = Array.from(
                  saveSlotsSectionEl.querySelectorAll('button'),
                ) as HTMLButtonElement[];
                const armedBtn = refreshed.find((b) => b.dataset.saveSlotAction === 'delete');
                armedBtn?.focus?.();
              }
            }
            return;
          }
          pendingSaveSlotConfirm = null;
          handlers?.onDeleteSaveSlot?.(activeSlotId);
        };
        delBtn.addEventListener('click', onDeleteClick);
        saveSlotsCleanupFns.push(() => {
          delBtn.removeEventListener('click', onDeleteClick);
        });
        actionsRow.appendChild(delBtn);
      }

      saveSlotsSectionEl.appendChild(actionsRow);
    }

    if (notice !== null && notice.text.trim().length > 0) {
      const noticeCls =
        notice.tone === 'warn'
          ? 'nc-basecamp-saveslots-notice nc-basecamp-saveslots-notice--warn'
          : 'nc-basecamp-saveslots-notice';
      const noticeEl = createEl('div', noticeCls, notice.text);
      noticeEl.setAttribute('role', 'status');
      noticeEl.setAttribute('aria-live', 'polite');
      saveSlotsSectionEl.appendChild(noticeEl);
    }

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
    card.dataset.speciesId = starter.speciesId;
    card.dataset.starterState = 'locked';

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
    btn.dataset.speciesId = starter.speciesId;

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
      const toggle = handlers?.onToggleStarter;
      const swap = handlers?.onSwapStarter;
      if (currentView !== null) {
        const maxParty = Math.max(1, safeInt(currentView.maxPartySize, 3));
        const selectedIds = currentView.selectedStarterIds;
        const alreadySelected = selectedIds.includes(speciesId);
        if (!alreadySelected && selectedIds.length >= maxParty) {
          const removeId = selectedIds[selectedIds.length - 1];
          if (removeId !== undefined && removeId !== speciesId) {
            if (swap !== undefined) {
              swap(removeId, speciesId);
              return;
            }
            if (toggle !== undefined) {
              toggle(removeId);
              if (!destroyed && openState && !currentIsPreview) {
                toggle(speciesId);
              }
            }
            return;
          }
        }
      }
      toggle?.(speciesId);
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

  function renderRoster(view: BaseCampView, isPreview: boolean): boolean {
    const dpr = getHiDpiRatio();
    const nextSig = computeRosterSignature(view, availabilityFilter, clanFilter, isPreview, dpr);
    if (nextSig === lastRosterSignature) {
      return false;
    }
    lastRosterSignature = nextSig;

    // Prune cached roster cards for species no longer present in the active snapshot
    if (rosterCardCache.size > 0) {
      const liveSpeciesIds = new Set<string>();
      for (const s of view.starters) {
        liveSpeciesIds.add(s.speciesId);
      }
      for (const [key, entry] of rosterCardCache) {
        if (!liveSpeciesIds.has(entry.speciesId)) {
          disposeRosterCardEntry(entry);
          rosterCardCache.delete(key);
        }
      }
    }

    const maxParty = Math.max(1, safeInt(view.maxPartySize, 3));
    const isSquadFull = view.selectedStarterIds.length >= maxParty;
    const lastSelectedId =
      isSquadFull && view.selectedStarterIds.length > 0
        ? view.selectedStarterIds[view.selectedStarterIds.length - 1]
        : undefined;
    const lastSelectedStarter =
      lastSelectedId !== undefined
        ? view.starters.find((s) => s.speciesId === lastSelectedId)
        : undefined;
    const lastSlotNum = view.selectedStarterIds.length;
    const lastSelectedName = lastSelectedStarter?.name.trim() ?? '';
    const quickSwapHint =
      lastSelectedName.length > 0
        ? `点击替换 [${lastSlotNum}] ${lastSelectedName}`
        : '点击替换末位后排';

    const filtered = view.starters.filter((starter) => {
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
      queueRosterScrollCue();
      return true;
    }

    const desiredNodes: HTMLElement[] = [];
    const activeRosterEntries = new Set<CachedRosterCardEntry>();

    for (const starter of filtered) {
      if (starter.state === 'locked') {
        const entry = getOrCreateLockedRosterCard(starter, dpr);
        activeRosterEntries.add(entry);
        const fullTitle = starter.unlockProgressLabel
          ? `${starter.unlockConditionLabel}（${starter.unlockProgressLabel}）`
          : starter.unlockConditionLabel;
        entry.el.title = fullTitle;
        entry.el.dataset.starterState = 'locked';
        entry.habitatEl.textContent = starter.habitatLabel;
        entry.nameEl.textContent = starter.discovered ? starter.name : '未知之兽';
        const lockedClanMeta = getSafeClanMeta(starter.clan);
        const lockedElementLabel = getSafeElementLabel(starter.element);
        entry.metaEl.textContent = starter.discovered
          ? `${lockedClanMeta.short} · ${lockedElementLabel}行 · ${starter.roleLabel}`
          : `${lockedClanMeta.name} · ${lockedElementLabel}行 · ${starter.habitatLabel}`;
        entry.lockTextEl.textContent = starter.unlockConditionLabel;
        if (starter.unlockProgressLabel) {
          if (entry.lockProgressEl === null) {
            entry.lockProgressEl = createEl(
              'span',
              'nc-starter-lock-progress nc-num',
              starter.unlockProgressLabel,
            );
            entry.lockBox.appendChild(entry.lockProgressEl);
          } else {
            entry.lockProgressEl.textContent = starter.unlockProgressLabel;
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
      const isSelected = starter.state === 'selected';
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
      entry.el.dataset.starterState = starter.state;
      if (isQuickSwap) {
        entry.el.dataset.quickSwap = 'true';
      } else {
        delete entry.el.dataset.quickSwap;
      }
      entry.el.setAttribute('aria-pressed', String(isSelected));

      const isSoleSelected = isSelected && view.selectedStarterIds.length <= 1;
      const canActivateCard = isQuickSwap
        ? handlers?.onSwapStarter !== undefined || handlers?.onToggleStarter !== undefined
        : handlers?.onToggleStarter !== undefined;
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
      entry.el.title = isSoleSelected
        ? '出征底线（至少保留 1 只夜兽）'
        : isSelected
          ? `点击将「${starter.name}」移出出征阵容`
          : isQuickSwap
            ? lastSelectedName.length > 0
              ? `阵容已满 ${view.selectedStarterIds.length}/${maxParty}：点击用「${starter.name}」替换 [${lastSlotNum}]「${lastSelectedName}」`
              : `阵容已满 ${view.selectedStarterIds.length}/${maxParty}：点击用「${starter.name}」替换末位后排`
            : `点击将「${starter.name}」编入出征阵容`;

      let badgeText: string;
      let badgeClass: string;
      if (isSelected) {
        badgeText =
          starter.selectedSlotNumber !== null
            ? CARD_SLOT_BADGES[starter.selectedSlotNumber]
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
      entry.habitatEl.textContent = starter.habitatLabel;
      entry.nameEl.textContent = starter.name;
      const starterClanShort = getSafeClanMeta(starter.clan).short;
      const starterElementLabel = getSafeElementLabel(starter.element);
      entry.metaEl.textContent = `${starterClanShort} · ${starterElementLabel}行 · ${starter.roleLabel}`;
      entry.statsEl.textContent = `血${starter.maxHp} 攻${starter.atk} 防${starter.def} 速${starter.spd}`;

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
          ? `${starter.name}，${badgeText}，出征底线，至少保留 1 只夜兽`
          : isSelected
            ? `${starter.name}，${badgeText}，点击移出出征阵容`
            : `${starter.name}，${starterClanShort}，${starterElementLabel}行，${actionHintText}`,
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
    queueRosterScrollCue();
    return true;
  }

  // =========================================================================
  // Keyboard & Focus Trap
  // =========================================================================
  function hasHigherVisibleDialog(): boolean {
    const active = typeof document !== 'undefined' ? (document.activeElement ?? null) : null;
    if (active !== null && typeof (active as Element).closest === 'function') {
      const activeDialog = (active as Element).closest('[role="dialog"]');
      if (activeDialog !== null && activeDialog !== shell) {
        return true;
      }
    }
    const inspectDialogList = (dialogs: ArrayLike<Element>): boolean => {
      for (let i = 0; i < dialogs.length; i += 1) {
        const dlg = dialogs[i] as HTMLElement | undefined;
        if (!dlg || dlg === shell) {
          continue;
        }
        const hiddenAncestor = typeof dlg.closest === 'function' ? dlg.closest('[hidden]') : null;
        if (!dlg.hidden && hiddenAncestor === null) {
          return true;
        }
      }
      return false;
    };
    if (
      typeof container.querySelectorAll === 'function' &&
      inspectDialogList(container.querySelectorAll('[role="dialog"]'))
    ) {
      return true;
    }
    if (
      typeof document !== 'undefined' &&
      typeof document.querySelectorAll === 'function' &&
      inspectDialogList(document.querySelectorAll('[role="dialog"]'))
    ) {
      return true;
    }
    return false;
  }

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
    if (hasHigherVisibleDialog()) {
      return;
    }

    if (event.key === 'Tab') {
      const focusables = collectFocusableButtons();
      if (focusables.length === 0) {
        event.preventDefault?.();
        event.stopPropagation?.();
        event.stopImmediatePropagation?.();
        shell.focus?.();
        return;
      }
      const first = focusables[0]!;
      const last = focusables[focusables.length - 1]!;
      const active = typeof document !== 'undefined' ? (document.activeElement ?? null) : null;
      const activeIdx = focusables.indexOf(active as HTMLElement);
      const insideModal = activeIdx >= 0 || active === shell;
      if (event.shiftKey) {
        if (!insideModal || active === first || active === shell) {
          event.preventDefault?.();
          event.stopPropagation?.();
          event.stopImmediatePropagation?.();
          last.focus?.();
        } else {
          event.stopPropagation?.();
          event.stopImmediatePropagation?.();
        }
      } else if (!insideModal || active === last) {
        event.preventDefault?.();
        event.stopPropagation?.();
        event.stopImmediatePropagation?.();
        first.focus?.();
      } else {
        event.stopPropagation?.();
        event.stopImmediatePropagation?.();
      }
      return;
    }

    if (event.ctrlKey || event.metaKey || event.altKey) {
      return;
    }
    if (event.isComposing === true || event.key === 'Process') {
      return;
    }
    const active = typeof document !== 'undefined' ? (document.activeElement ?? null) : null;
    if (isEditableTarget(active) || isEditableTarget(event.target)) {
      return;
    }

    if (event.key === 'Escape' || event.code === 'Escape') {
      if (pendingSaveSlotConfirm !== null) {
        event.preventDefault?.();
        event.stopPropagation?.();
        event.stopImmediatePropagation?.();
        if (!event.repeat) {
          pendingSaveSlotConfirm = null;
          if (currentView !== null) {
            renderSaveSlots(currentView, currentIsPreview);
          }
        }
      }
      return;
    }

    if (event.code === 'KeyC' || event.key === 'c' || event.key === 'C') {
      if (handlers?.onOpenCodex !== undefined) {
        event.preventDefault?.();
        event.stopPropagation?.();
        event.stopImmediatePropagation?.();
        if (!event.repeat) {
          handlers.onOpenCodex();
        }
      }
      return;
    }

    if (event.code === 'KeyH' || event.key === 'h' || event.key === 'H') {
      if (handlers?.onOpenChronicle !== undefined) {
        event.preventDefault?.();
        event.stopPropagation?.();
        event.stopImmediatePropagation?.();
        if (!event.repeat) {
          handlers.onOpenChronicle();
        }
      }
      return;
    }

    if (event.key === 'Enter' || event.code === 'Enter' || event.code === 'NumpadEnter') {
      if (isButtonOrLinkElement(active) || isButtonOrLinkElement(event.target)) {
        return;
      }
      if (
        !startBtn.disabled &&
        currentView !== null &&
        currentView.selectedStarterIds.length > 0 &&
        handlers?.onStartRun !== undefined
      ) {
        event.preventDefault?.();
        event.stopPropagation?.();
        event.stopImmediatePropagation?.();
        if (!event.repeat) {
          handlers.onStartRun([...currentView.selectedStarterIds]);
        }
      }
    }
  };

  const hasWindowListeners =
    typeof window !== 'undefined' && typeof window.addEventListener === 'function';
  if (hasWindowListeners) {
    window.addEventListener('keydown', onWindowKeyDown, true);
    window.addEventListener('resize', onWindowResize);
  }

  container.appendChild(backdrop);

  // =========================================================================
  // Controller API
  // =========================================================================
  function update(view: BaseCampView | null, options?: BaseCampUpdateOptions): void {
    if (destroyed) {
      return;
    }
    const wasOpen = openState;
    if (view === null) {
      openState = false;
      currentView = null;
      backdrop.hidden = true;
      availabilityFilter = 'all';
      clanFilter = 'all';
      syncFilterChipStates();
      lastHarvestSignature = null;
      lastHarvestBaseSignature = null;
      lastSquadSignature = null;
      lastLoadoutSignature = null;
      lastSaveSlotsSignature = null;
      lastRosterSignature = null;
      pendingSaveSlotConfirm = null;
      clearHarvestDom();
      runCleanup(squadCleanupFns);
      runCleanup(loadoutCleanupFns);
      runCleanup(saveSlotsCleanupFns);
      clearSquadCaches();
      clearElementChildren(squadSlotsEl);
      clearLoadoutRelicRefs();
      clearElementChildren(loadoutSectionEl);
      loadoutSectionEl.hidden = true;
      clearElementChildren(saveSlotsSectionEl);
      saveSlotsSectionEl.hidden = true;
      clearRosterCardCache();
      clearElementChildren(rosterGridEl);
      cancelRosterScrollRaf();
      detachRosterScrollListener();
      setRosterHasMoreBelow(false);
      return;
    }

    const isPreview = Boolean(options?.isPreview);
    const reducedMotion = Boolean(options?.reducedMotion);
    const instantReveal = isPreview || reducedMotion;

    openState = true;
    currentView = view;
    currentIsPreview = isPreview;
    backdrop.hidden = false;
    attachRosterScrollListener();

    // Header stats & resonance meter
    const runsAttempted = safeInt(view.runsAttempted, 0);
    const runsCompleted = safeInt(view.runsCompleted, 0);
    const bestFloor = safeInt(view.bestFloor, 0);
    careerPillEl.textContent = `已潜 ${runsAttempted} 局 · 通关 ${runsCompleted} 局 · 最高第 ${bestFloor} 层`;

    const boundCount = safeInt(view.codexBoundCount, 0);
    const totalSpecies = Math.max(1, safeInt(view.codexTotalSpecies, 1));
    const completionPct = clampPct(Math.round((boundCount / totalSpecies) * 100));
    const bonusStr = formatBonusPct(view.globalBonusPct);
    resonanceTextEl.textContent = `兽谱 ${boundCount}/${totalSpecies} · 下局全员 +${bonusStr}%`;
    resonanceTextEl.title = view.globalBonusSummary;
    const completionRatio = Math.max(0, Math.min(1, completionPct / 100));
    resonanceTrack.setAttribute('aria-valuenow', String(completionPct));
    if (resonanceFill.style) {
      resonanceFill.style.transform = `scaleX(${completionRatio})`;
    }

    const hasChronicle = handlers?.onOpenChronicle !== undefined;
    chronicleBtn.hidden = !hasChronicle;
    chronicleBtn.disabled = !hasChronicle;
    codexBtn.hidden = handlers?.onOpenCodex === undefined;

    // Embark & reset CTA states
    const hasSquad = view.selectedStarterIds.length > 0;
    startBtn.disabled = !hasSquad || isPreview || handlers?.onStartRun === undefined;
    startBtn.textContent = isPreview
      ? '预览模式 · 出征阵容展示'
      : hasSquad
        ? '[Enter] 提灯出征 · 第 1 层'
        : '请先编入至少 1 只夜兽';
    resetBtn.disabled = isPreview || handlers?.onResetDefaultSquad === undefined;

    // Roster summary & availability tab counts
    rosterSummaryEl.textContent = `已解锁 ${safeInt(view.unlockedCount, 0)}/${view.starters.length} · 未解锁 ${safeInt(view.lockedCount, 0)}`;
    updateAvailabilityCounts(view);
    syncFilterChipStates();

    // Capture focused control identity before DOM reconciliation so keyboard focus never drops to body (R39 P2-10)
    type FocusKey =
      | { readonly kind: 'starter'; readonly speciesId: string }
      | { readonly kind: 'squad'; readonly action: string; readonly speciesId: string }
      | { readonly kind: 'difficulty'; readonly difficultyId: string }
      | { readonly kind: 'relic'; readonly relicId: string }
      | { readonly kind: 'saveSlotSwitch'; readonly slotId: string }
      | { readonly kind: 'saveSlotCopy'; readonly targetSlotId: string }
      | { readonly kind: 'saveSlotDelete'; readonly slotId: string };
    let prevFocusKey: FocusKey | null = null;
    if (wasOpen && typeof document !== 'undefined') {
      const active = document.activeElement as HTMLElement | null;
      if (active !== null && shell.contains(active)) {
        const ds = active.dataset;
        if (ds?.saveSlotAction === 'switch' && ds.saveSlotId !== undefined) {
          prevFocusKey = { kind: 'saveSlotSwitch', slotId: ds.saveSlotId };
        } else if (ds?.saveSlotAction === 'copy' && ds.saveSlotTarget !== undefined) {
          prevFocusKey = { kind: 'saveSlotCopy', targetSlotId: ds.saveSlotTarget };
        } else if (ds?.saveSlotAction === 'delete' && ds.saveSlotId !== undefined) {
          prevFocusKey = { kind: 'saveSlotDelete', slotId: ds.saveSlotId };
        } else if (ds?.difficultyId !== undefined) {
          prevFocusKey = { kind: 'difficulty', difficultyId: ds.difficultyId };
        } else if (ds?.relicId !== undefined) {
          prevFocusKey = { kind: 'relic', relicId: ds.relicId };
        } else if (ds?.action && ds?.speciesId) {
          prevFocusKey = { kind: 'squad', action: ds.action, speciesId: ds.speciesId };
        } else if (ds?.speciesId) {
          prevFocusKey = { kind: 'starter', speciesId: ds.speciesId };
        }
      }
    }

    // Render Harvest, Squad, Loadout (Difficulty & Starting Relic), Save Slots, and Roster
    const prevHarvestSig = lastHarvestSignature;
    renderHarvest(view.lastRun, instantReveal);
    renderSquad(view, isPreview);
    const loadoutRendered = renderLoadout(view, isPreview);
    const saveSlotsRendered = renderSaveSlots(view, isPreview);
    if (loadoutRendered || saveSlotsRendered || lastHarvestSignature !== prevHarvestSig || !wasOpen) {
      loadoutRelicScrollHintDirty = true;
    }
    const rosterRendered = renderRoster(view, isPreview);
    if (
      !rosterRendered &&
      (loadoutRendered || saveSlotsRendered || lastHarvestSignature !== prevHarvestSig || !wasOpen)
    ) {
      queueRosterScrollCue(true);
    }

    if (!wasOpen && openState) {
      if (!startBtn.disabled) {
        startBtn.focus?.();
      } else {
        shell.focus?.();
      }
    } else if (prevFocusKey !== null && typeof document !== 'undefined') {
      const curActive = document.activeElement as HTMLElement | null;
      const focusLost =
        curActive === null || !curActive.isConnected || !shell.contains(curActive);
      if (focusLost && typeof shell.querySelectorAll === 'function') {
        const buttons = Array.from(shell.querySelectorAll('button')) as HTMLButtonElement[];
        const targetBtn = buttons.find((b) => {
          if (b.disabled || b.hidden) return false;
          if (prevFocusKey.kind === 'saveSlotSwitch') {
            return (
              b.dataset.saveSlotAction === 'switch' &&
              b.dataset.saveSlotId === prevFocusKey.slotId
            );
          }
          if (prevFocusKey.kind === 'saveSlotCopy') {
            return (
              b.dataset.saveSlotAction === 'copy' &&
              b.dataset.saveSlotTarget === prevFocusKey.targetSlotId
            );
          }
          if (prevFocusKey.kind === 'saveSlotDelete') {
            return (
              b.dataset.saveSlotAction === 'delete' &&
              b.dataset.saveSlotId === prevFocusKey.slotId
            );
          }
          if (prevFocusKey.kind === 'difficulty') {
            return b.dataset.difficultyId === prevFocusKey.difficultyId;
          }
          if (prevFocusKey.kind === 'relic') {
            return b.dataset.relicId === prevFocusKey.relicId;
          }
          if (prevFocusKey.kind === 'squad') {
            return (
              b.dataset.action === prevFocusKey.action &&
              b.dataset.speciesId === prevFocusKey.speciesId
            );
          }
          return (
            b.classList.contains('nc-starter-card') &&
            b.dataset.speciesId === prevFocusKey.speciesId
          );
        });
        if (targetBtn) {
          targetBtn.focus?.();
        } else if (!startBtn.disabled) {
          startBtn.focus?.();
        } else {
          shell.focus?.();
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
    destroyed = true;
    openState = false;
    currentView = null;
    if (
      hasWindowListeners &&
      typeof window !== 'undefined' &&
      typeof window.removeEventListener === 'function'
    ) {
      window.removeEventListener('keydown', onWindowKeyDown, true);
      window.removeEventListener('resize', onWindowResize);
    }
    cancelRosterScrollRaf();
    setRosterHasMoreBelow(false);
    detachRosterScrollListener();
    clearLoadoutRelicRefs();
    chronicleBtn.removeEventListener('click', onChronicleClick);
    codexBtn.removeEventListener('click', onCodexClick);
    startBtn.removeEventListener('click', onStartClick);
    resetBtn.removeEventListener('click', onResetClick);
    runCleanup(dynamicCleanupFns);
    runCleanup(squadCleanupFns);
    runCleanup(loadoutCleanupFns);
    runCleanup(saveSlotsCleanupFns);
    pendingSaveSlotConfirm = null;
    lastSaveSlotsSignature = null;
    clearHarvestDom();
    clearSquadCaches();
    clearRosterCardCache();
    clearElementChildren(squadSlotsEl);
    clearElementChildren(loadoutSectionEl);
    clearElementChildren(saveSlotsSectionEl);
    clearElementChildren(rosterGridEl);
    backdrop.remove();
  }

  return { update, isOpen, destroy };
}
