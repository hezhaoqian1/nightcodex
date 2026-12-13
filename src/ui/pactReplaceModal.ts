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

function isNodeLike(value: unknown): value is HTMLElement {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  if (typeof HTMLElement !== 'undefined') {
    return value instanceof HTMLElement;
  }
  return true;
}

function isButtonLike(value: unknown): value is HTMLButtonElement {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  if (typeof HTMLButtonElement !== 'undefined') {
    return value instanceof HTMLButtonElement;
  }
  const tag = (value as { readonly tagName?: unknown }).tagName;
  return typeof tag === 'string' && tag.toUpperCase() === 'BUTTON';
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

function safeSetAttr(el: HTMLElement, name: string, value: string): void {
  if (typeof el.setAttribute === 'function') {
    el.setAttribute(name, value);
  }
}

function safeRemoveAttr(el: HTMLElement, name: string): void {
  if (typeof el.removeAttribute === 'function') {
    el.removeAttribute(name);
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

function safeAddClass(el: HTMLElement, ...tokens: string[]): void {
  if (el.classList && typeof el.classList.add === 'function') {
    el.classList.add(...tokens);
    return;
  }
  const list = (el.className || '').split(/\s+/).filter(Boolean);
  let changed = false;
  for (const token of tokens) {
    if (token && !list.includes(token)) {
      list.push(token);
      changed = true;
    }
  }
  if (changed) {
    el.className = list.join(' ');
  }
}

function safeRemoveClass(el: HTMLElement, ...tokens: string[]): void {
  if (el.classList && typeof el.classList.remove === 'function') {
    el.classList.remove(...tokens);
    return;
  }
  const removeSet = new Set(tokens);
  const list = (el.className || '').split(/\s+/).filter(Boolean);
  const next = list.filter((t) => !removeSet.has(t));
  if (next.length !== list.length) {
    el.className = next.join(' ');
  }
}

function safeToggleClass(el: HTMLElement, token: string, force: boolean): void {
  if (el.classList && typeof el.classList.toggle === 'function') {
    el.classList.toggle(token, force);
    return;
  }
  if (force) {
    safeAddClass(el, token);
  } else {
    safeRemoveClass(el, token);
  }
}

const MAX_PACT_REPLACE_SLOTS = 12;
const MAX_PACT_REPLACE_SLOT_INDEX = 99;
const MAX_PACT_REPLACE_TARGET_INDEX = 99;
const MAX_PACT_REPLACE_STAT = 999_999;
const MAX_PACT_AFFIX_SCAN = 24;
const PACT_CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]+/g;
const STRICT_NON_NEG_INT_RE = /^\d+$/;

function sanitizeControlText(raw: string): string {
  return raw.replace(PACT_CONTROL_CHAR_RE, ' ').trim();
}

function safeInt(
  value: unknown,
  min = 0,
  fallback = min,
  max = MAX_PACT_REPLACE_STAT,
): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return fallback;
  }
  const rounded = Math.round(value);
  if (rounded <= min) {
    return min;
  }
  if (rounded >= max) {
    return max;
  }
  return rounded === 0 ? 0 : rounded;
}

function clampPct(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return 0;
  }
  return Math.max(0, Math.min(100, Math.round(value)));
}

function resolveSafeName(value: unknown, fallback = '未知异兽'): string {
  if (typeof value !== 'string') {
    return fallback;
  }
  const cleaned = sanitizeControlText(value);
  return cleaned.length > 0 ? cleaned : fallback;
}

function resolveSafeTargetIndex(value: unknown): number {
  return typeof value === 'number' &&
    Number.isInteger(value) &&
    value >= 0 &&
    value <= MAX_PACT_REPLACE_TARGET_INDEX
    ? value
    : 0;
}

function isRenderableSlot(
  slot: PactReplaceSlotOption | null | undefined,
): slot is PactReplaceSlotOption {
  return (
    slot != null &&
    typeof slot === 'object' &&
    !Array.isArray(slot) &&
    Object.prototype.hasOwnProperty.call(slot, 'slotIndex') &&
    typeof slot.slotIndex === 'number' &&
    Number.isInteger(slot.slotIndex) &&
    slot.slotIndex >= 0 &&
    slot.slotIndex <= MAX_PACT_REPLACE_SLOT_INDEX &&
    Object.prototype.hasOwnProperty.call(slot, 'unit') &&
    slot.unit != null &&
    typeof slot.unit === 'object' &&
    !Array.isArray(slot.unit)
  );
}

function isBaseStatsObject(stats: unknown): stats is Partial<PactReplaceTargetBaseStats> {
  return stats != null && typeof stats === 'object' && !Array.isArray(stats);
}

function resolveOptionalStatInt(
  value: unknown,
  min: number,
  max = MAX_PACT_REPLACE_STAT,
): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min) {
    return null;
  }
  const rounded = Math.round(value);
  return rounded > max ? max : rounded;
}

function resolveUnitHpState(unit: UnitView): {
  readonly hp: number;
  readonly maxHp: number;
  readonly isFainted: boolean;
} {
  const maxHp = Math.max(1, safeInt(unit.maxHp, 1));
  const rawHp = unit.hp;
  const hp = rawHp === Number.POSITIVE_INFINITY ? maxHp : safeInt(rawHp, 0);
  return { hp, maxHp, isFainted: hp <= 0 };
}

function getHiDpiRatio(): number {
  const raw = typeof window !== 'undefined' ? window.devicePixelRatio : 1;
  if (!Number.isFinite(raw) || raw <= 0) {
    return 1;
  }
  return Math.min(raw, 2);
}

function drawMiniSprite(
  canvas: HTMLCanvasElement,
  speciesId: string,
  clan: ClanId,
  element: ElementId,
  facing: 'left' | 'right',
): void {
  const cssSize = SPRITE_SIZES.icon;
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
    return;
  }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, cssSize, cssSize);
  drawCreature(
    ctx,
    {
      speciesId,
      clan,
      element,
      facing,
    },
    cssSize / 2,
    cssSize / 2,
    cssSize,
    0,
  );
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
  readonly maxHp: number;
  readonly atk: number;
  readonly def: number;
  readonly spd: number;
}

const SPECIES_PREVIEW_BY_ID: ReadonlyMap<string, SpeciesPreviewMeta> = new Map(
  CONTENT_PACK.species.map((sp) => [
    sp.id,
    {
      clan: sp.clan,
      maxHp: sp.baseStats.maxHp,
      atk: sp.baseStats.atk,
      def: sp.baseStats.def,
      spd: sp.baseStats.spd,
    },
  ]),
);

const CODEX_ONLY_DEFAULT_LABEL = '[0] 仅结契入谱（保留当前三兽）';
const CODEX_ONLY_RECOMMENDED_LABEL = '◆ 推荐仅入谱 · [0] 仅结契入谱（保留当前三兽）';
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
const CANCEL_REPLACE_TITLE =
  '取消本次换位结契并返回当前战局，不消耗本回合与结契次数（快捷键 [Esc]）';
const CANCEL_REPLACE_ARIA =
  '取消本次换位结契，返回当前战局，不消耗本回合与结契次数（快捷键 Esc）';

interface PactReplaceRecommendation {
  readonly effectiveRecommendedSlot: number;
  readonly isCodexOnlyRecommended: boolean;
  readonly hasMatchingLivingSlot: boolean;
}

function resolvePactReplaceRecommendation(
  request: PactReplaceRequest,
): PactReplaceRecommendation {
  const safeSlots = Array.isArray(request.slots) ? request.slots : [];
  const slotScanLimit = Math.min(safeSlots.length, MAX_PACT_REPLACE_SLOTS);
  const normalizedTargetSpeciesId =
    typeof request.targetSpeciesId === 'string' ? sanitizeControlText(request.targetSpeciesId) : '';

  const isExplicitCodexOnly = request.recommendedSlotIndex === -1;
  const hasExplicitSlotIndex =
    typeof request.recommendedSlotIndex === 'number' &&
    Number.isInteger(request.recommendedSlotIndex) &&
    request.recommendedSlotIndex >= 0 &&
    request.recommendedSlotIndex <= MAX_PACT_REPLACE_SLOT_INDEX;

  let recommendedCandidate: PactReplaceSlotOption | undefined;
  let fallbackSelectable: PactReplaceSlotOption | undefined;
  let hasMatchingLivingSlot = false;

  for (let i = 0; i < slotScanLimit; i += 1) {
    if (!Object.prototype.hasOwnProperty.call(safeSlots, i)) {
      continue;
    }
    const s = safeSlots[i];
    if (!isRenderableSlot(s)) {
      continue;
    }
    if (!isExplicitCodexOnly && !s.isLivingActive) {
      if (fallbackSelectable === undefined) {
        fallbackSelectable = s;
      }
      if (recommendedCandidate === undefined) {
        if (hasExplicitSlotIndex) {
          if (s.slotIndex === request.recommendedSlotIndex) {
            recommendedCandidate = s;
          }
        } else if (Boolean(s.isRecommended)) {
          recommendedCandidate = s;
        }
      }
    }
    if (
      !hasMatchingLivingSlot &&
      normalizedTargetSpeciesId.length > 0 &&
      !resolveUnitHpState(s.unit).isFainted &&
      typeof s.unit.speciesId === 'string' &&
      sanitizeControlText(s.unit.speciesId) === normalizedTargetSpeciesId
    ) {
      hasMatchingLivingSlot = true;
    }
  }

  let effectiveRecommendedSlot = -1;
  let isCodexOnlyRecommended = false;

  if (isExplicitCodexOnly) {
    effectiveRecommendedSlot = -1;
    isCodexOnlyRecommended = true;
  } else {
    effectiveRecommendedSlot =
      recommendedCandidate?.slotIndex ?? fallbackSelectable?.slotIndex ?? -1;
    isCodexOnlyRecommended = effectiveRecommendedSlot === -1;
  }

  return {
    effectiveRecommendedSlot,
    isCodexOnlyRecommended,
    hasMatchingLivingSlot,
  };
}

function formatPactReplaceGuidanceNote(
  request: PactReplaceRequest,
  recommendation: PactReplaceRecommendation,
): string {
  const { isCodexOnlyRecommended, hasMatchingLivingSlot } = recommendation;

  if (isCodexOnlyRecommended) {
    if (hasMatchingLivingSlot) {
      return request.targetAlreadyInCodex === false
        ? '◆ 队内已有同名夜兽，建议 [0] 仅结契入谱不换位；保留当前三兽并永久收录新种、计入共鸣'
        : '◆ 队内已有同名夜兽，建议 [0] 仅结契入谱不换位';
    }
    return request.targetAlreadyInCodex === false
      ? '◆ 当前无建议替换席位，推荐 [0] 仅结契入谱；保留当前三兽并永久收录新种、计入共鸣'
      : '◆ 当前无建议替换席位，推荐 [0] 仅结契入谱';
  }

  if (request.targetAlreadyInCodex === false) {
    return '◇ 换位仅调整本局阵容，已入谱异兽永久保留；按 [0] 留当前三兽，仍永久收录新种并计入共鸣。';
  }
  if (request.targetAlreadyInCodex === true) {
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
  if (request == null || typeof request !== 'object' || Array.isArray(request)) {
    return '';
  }
  return formatPactReplaceGuidanceNote(request, resolvePactReplaceRecommendation(request));
}

export function mountPactReplaceModal(
  container: HTMLElement,
  handlers: PactReplaceModalHandlers,
): PactReplaceModalController {
  let destroyed = false;
  let openState = false;
  let currentRequest: PactReplaceRequest | null = null;
  let effectiveRecommendedSlot = -1;
  let previouslyFocused: FocusableLike | null = null;
  let renderedSlotButtons: Array<{
    readonly slotIndex: number;
    readonly disabled: boolean;
    readonly button: HTMLButtonElement;
  }> = [];

  const backdrop = createEl('div', 'nc-pact-replace-backdrop');
  backdrop.hidden = true;

  const titleId = `nc-pact-replace-title-${nextPactReplaceId++}`;
  const card = createEl('section', 'nc-pact-replace-card nc-panel-frame');
  safeSetAttr(card, 'role', 'dialog');
  safeSetAttr(card, 'aria-modal', 'true');
  safeSetAttr(card, 'aria-labelledby', titleId);
  card.tabIndex = -1;

  // Header
  const header = createEl('header', 'nc-pact-replace-header');
  const titleRow = createEl('div', 'nc-pact-replace-title-row');
  const targetSpriteCanvas = createEl('canvas', 'nc-canvas-icon nc-pact-replace-target-sprite');
  safeSetAttr(targetSpriteCanvas, 'aria-hidden', 'true');
  targetSpriteCanvas.hidden = true;
  const titleEl = createEl('h2', 'nc-pact-replace-title', '');
  titleEl.id = titleId;
  const targetMetaBadge = createEl('span', 'nc-pact-replace-target-meta', '');
  targetMetaBadge.hidden = true;
  titleRow.appendChild(targetSpriteCanvas);
  titleRow.appendChild(titleEl);
  titleRow.appendChild(targetMetaBadge);

  const subtitleEl = createEl('p', 'nc-pact-replace-subtitle');
  subtitleEl.appendChild(
    createEl(
      'span',
      undefined,
      '结契成功后将替换所选席位（失败不替换）· 按 [1]/[2]/[3] 直选 · [Enter]/[P] 确认推荐位 · [Esc] 取消',
    ),
  );
  subtitleEl.appendChild(document.createElement('br'));
  subtitleEl.appendChild(
    createEl(
      'span',
      undefined,
      '[0] 仅入谱不换阵 · 本窗按 [Shift+P] 同效，战中按 [Shift+P] 可跳过本窗直接仅入谱',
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
  safeSetAttr(slotsGrid, 'role', 'group');
  safeSetAttr(slotsGrid, 'aria-label', '选择要替换的队伍席位');
  card.appendChild(slotsGrid);

  // Footer
  const footer = createEl('footer', 'nc-pact-replace-footer');
  const footerHint = createEl(
    'span',
    'nc-pact-replace-hint',
    '提示：出战存活兽不可换；按 [0] 仅入谱不换阵，按数字键立即结契。',
  );
  footerHint.title =
    '出战存活兽不可换；本窗按 [0] 仅入谱不换阵，战中按 [Shift+P] 可跳过本窗直接仅入谱。';
  const actions = createEl('div', 'nc-pact-replace-actions');
  const codexOnlyBtn = createEl(
    'button',
    'nc-btn nc-pact-replace-codex-btn',
    CODEX_ONLY_DEFAULT_LABEL,
  );
  codexOnlyBtn.type = 'button';
  if (codexOnlyBtn.dataset) {
    codexOnlyBtn.dataset.slotIndex = '-1';
    codexOnlyBtn.dataset.action = 'codex-only';
  }
  codexOnlyBtn.title = CODEX_ONLY_DEFAULT_TITLE;
  safeSetAttr(codexOnlyBtn, 'aria-label', CODEX_ONLY_DEFAULT_ARIA);
  const cancelBtn = createEl('button', 'nc-btn nc-pact-replace-cancel', '取消 [Esc]');
  cancelBtn.type = 'button';
  cancelBtn.title = CANCEL_REPLACE_TITLE;
  safeSetAttr(cancelBtn, 'aria-label', CANCEL_REPLACE_ARIA);
  actions.appendChild(codexOnlyBtn);
  actions.appendChild(cancelBtn);
  footer.appendChild(footerHint);
  footer.appendChild(actions);
  card.appendChild(footer);

  backdrop.appendChild(card);

  let renderedSlotCanvases: HTMLCanvasElement[] = [];

  function releaseRenderedCanvases(): void {
    targetSpriteCanvas.width = 0;
    targetSpriteCanvas.height = 0;
    for (const canvas of renderedSlotCanvases) {
      canvas.width = 0;
      canvas.height = 0;
    }
    renderedSlotCanvases = [];
    safeClearChildren(slotsGrid);
  }

  function restoreFocus(): void {
    const target = previouslyFocused;
    previouslyFocused = null;
    if (target !== null && (target.isConnected === undefined || target.isConnected)) {
      target.focus?.();
    }
  }

  function closeInternal(): void {
    openState = false;
    backdrop.hidden = true;
    currentRequest = null;
    effectiveRecommendedSlot = -1;
    renderedSlotButtons = [];
    guidanceNoteEl.hidden = true;
    guidanceNoteEl.textContent = '';
    if (guidanceNoteEl.dataset) {
      delete guidanceNoteEl.dataset.guidanceTone;
    }
    safeRemoveClass(
      guidanceNoteEl,
      'nc-pact-replace-guidance--new-species',
      'nc-pact-replace-guidance--general',
    );
    recommendNoteEl.hidden = true;
    recommendNoteEl.textContent = '';
    releaseRenderedCanvases();
    restoreFocus();
  }

  function confirmSlot(slotIndex: number): void {
    if (destroyed || !openState || currentRequest === null) {
      return;
    }
    if (slotIndex === -1) {
      const targetIndex = resolveSafeTargetIndex(currentRequest.targetIndex);
      closeInternal();
      handlers?.onUiSound?.('confirm');
      handlers?.onSelectSlot?.(targetIndex, -1);
      return;
    }
    if (!Number.isInteger(slotIndex) || slotIndex < 0 || slotIndex > MAX_PACT_REPLACE_SLOT_INDEX) {
      handlers?.onUiSound?.('focus');
      return;
    }
    const safeSlots = Array.isArray(currentRequest.slots) ? currentRequest.slots : [];
    const slotScanLimit = Math.min(safeSlots.length, MAX_PACT_REPLACE_SLOTS);
    let slot: PactReplaceSlotOption | undefined;
    for (let i = 0; i < slotScanLimit; i += 1) {
      if (!Object.prototype.hasOwnProperty.call(safeSlots, i)) {
        continue;
      }
      const candidate = safeSlots[i];
      if (isRenderableSlot(candidate) && candidate.slotIndex === slotIndex) {
        slot = candidate;
        break;
      }
    }
    if (!slot || Boolean(slot.isLivingActive)) {
      handlers?.onUiSound?.('focus');
      return;
    }
    const targetIndex = resolveSafeTargetIndex(currentRequest.targetIndex);
    closeInternal();
    handlers?.onUiSound?.('confirm');
    handlers?.onSelectSlot?.(targetIndex, slotIndex);
  }

  function cancelModal(): void {
    if (destroyed || !openState) {
      return;
    }
    closeInternal();
    handlers?.onCancel?.();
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
    out.push(cancelBtn);
    return out;
  }

  function findSlotButtonFromTarget(target: EventTarget | null): HTMLButtonElement | null {
    if (!isNodeLike(target)) {
      return null;
    }
    if (typeof target.closest === 'function') {
      const matched = target.closest('button[data-slot-index]');
      if (isButtonLike(matched)) {
        return matched;
      }
    }
    for (const entry of renderedSlotButtons) {
      if (
        entry.button === target ||
        (typeof entry.button.contains === 'function' && entry.button.contains(target))
      ) {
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
    if (!btn || btn.disabled) {
      return;
    }
    let slotIdx: number;
    if (btn.dataset) {
      const rawIdx = btn.dataset.slotIndex;
      if (rawIdx === undefined || !STRICT_NON_NEG_INT_RE.test(rawIdx)) {
        return;
      }
      slotIdx = Number(rawIdx);
    } else {
      const matched = renderedSlotButtons.find((entry) => entry.button === btn);
      if (!matched) {
        return;
      }
      slotIdx = matched.slotIndex;
    }
    if (Number.isInteger(slotIdx) && slotIdx >= 0 && slotIdx <= MAX_PACT_REPLACE_SLOT_INDEX) {
      btn.blur?.();
      confirmSlot(slotIdx);
    }
  };

  const onCodexOnlyClick = (): void => {
    codexOnlyBtn.blur?.();
    confirmSlot(-1);
  };

  const onCancelClick = (): void => {
    cancelBtn.blur?.();
    cancelModal();
  };

  const onBackdropClick = (event: MouseEvent): void => {
    if (event.target === backdrop) {
      cancelModal();
    }
  };

  const onWindowKeyDown = (event: KeyboardEvent): void => {
    if (!openState || destroyed || currentRequest === null || event.defaultPrevented) {
      return;
    }
    if (event.ctrlKey || event.metaKey || event.altKey) {
      return;
    }

    const code = event.code ?? '';
    const key = event.key ?? '';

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
        const safeSlots = Array.isArray(currentRequest.slots) ? currentRequest.slots : [];
        if (
          digitSlot < safeSlots.length &&
          Object.prototype.hasOwnProperty.call(safeSlots, digitSlot)
        ) {
          const targetSlot = safeSlots[digitSlot];
          if (isRenderableSlot(targetSlot)) {
            confirmSlot(targetSlot.slotIndex);
          }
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

    const docActive = typeof document !== 'undefined' ? document.activeElement : null;
    const cardContains = (node: unknown): boolean =>
      node !== null && typeof card.contains === 'function' && card.contains(node as Node);
    const activeEl =
      docActive !== null && cardContains(docActive)
        ? docActive
        : isNodeLike(event.target) && cardContains(event.target)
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
      const focusables = getModalFocusables();
      if (focusables.length === 0) {
        event.preventDefault();
        event.stopPropagation?.();
        event.stopImmediatePropagation?.();
        card.focus?.();
        return;
      }
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      if (!first || !last) {
        return;
      }
      const activeIdx = focusables.indexOf(activeEl as HTMLButtonElement);
      if (event.shiftKey) {
        if (activeIdx <= 0) {
          event.preventDefault();
          event.stopPropagation?.();
          event.stopImmediatePropagation?.();
          last.focus?.();
        } else {
          event.stopPropagation?.();
          event.stopImmediatePropagation?.();
        }
      } else if (activeIdx === -1 || activeIdx >= focusables.length - 1) {
        event.preventDefault();
        event.stopPropagation?.();
        event.stopImmediatePropagation?.();
        first.focus?.();
      } else {
        event.stopPropagation?.();
        event.stopImmediatePropagation?.();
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
      focusables[nextIdx]?.focus?.();
      handlers?.onUiSound?.('focus');
    }
  };

  const hasWindowListeners =
    typeof window !== 'undefined' && typeof window.addEventListener === 'function';
  slotsGrid.addEventListener?.('click', onSlotsClick);
  codexOnlyBtn.addEventListener?.('click', onCodexOnlyClick);
  cancelBtn.addEventListener?.('click', onCancelClick);
  backdrop.addEventListener?.('click', onBackdropClick);
  if (hasWindowListeners) {
    window.addEventListener('keydown', onWindowKeyDown, true);
  }
  container.appendChild(backdrop);

  function renderSlots(request: PactReplaceRequest): void {
    const safeChance = clampPct(request.chancePct);
    const safeTargetName = resolveSafeName(request.targetName);
    titleEl.textContent = `满编结契 · 选择替换位（目标：「${safeTargetName}」 ${safeChance}%）`;

    const safeTargetClan = resolveSafeClan(request.targetClan);
    const safeTargetElement = resolveSafeElement(request.targetElement);

    if (safeTargetClan !== null && safeTargetElement !== null) {
      targetMetaBadge.hidden = false;
      targetMetaBadge.textContent = `${CLAN_LABELS[safeTargetClan].name} · ${ELEMENT_LABELS[safeTargetElement]}行`;
    } else if (safeTargetClan !== null || safeTargetElement !== null) {
      targetMetaBadge.hidden = false;
      targetMetaBadge.textContent = formatClanElementLabel(safeTargetClan, safeTargetElement);
    } else {
      targetMetaBadge.hidden = true;
      targetMetaBadge.textContent = '';
    }

    const normalizedTargetSpeciesId =
      typeof request.targetSpeciesId === 'string' ? request.targetSpeciesId.trim() : '';

    if (
      normalizedTargetSpeciesId.length > 0 &&
      safeTargetClan !== null &&
      safeTargetElement !== null
    ) {
      targetSpriteCanvas.hidden = false;
      drawMiniSprite(
        targetSpriteCanvas,
        normalizedTargetSpeciesId,
        safeTargetClan,
        safeTargetElement,
        'left',
      );
    } else {
      targetSpriteCanvas.hidden = true;
      targetSpriteCanvas.width = 0;
      targetSpriteCanvas.height = 0;
    }

    const speciesPreview =
      normalizedTargetSpeciesId.length > 0
        ? SPECIES_PREVIEW_BY_ID.get(normalizedTargetSpeciesId)
        : undefined;
    const resolvedClan = safeTargetClan ?? speciesPreview?.clan;
    const customRole =
      typeof request.targetRoleLabel === 'string'
        ? sanitizeControlText(request.targetRoleLabel)
        : '';
    const roleShort =
      customRole.length > 0
        ? customRole
        : resolvedClan !== undefined &&
            Object.prototype.hasOwnProperty.call(CLAN_TACTICAL_ROLE_SHORT, resolvedClan)
          ? CLAN_TACTICAL_ROLE_SHORT[resolvedClan]
          : '';
    const rawBaseStats = isBaseStatsObject(request.targetBaseStats)
      ? request.targetBaseStats
      : undefined;
    const statParts: string[] = [];
    if (roleShort.length > 0) {
      statParts.push(`定位：${roleShort}`);
    }
    if (speciesPreview !== undefined) {
      statParts.push(
        `气血 ${resolveOptionalStatInt(rawBaseStats?.maxHp, 1) ?? safeInt(speciesPreview.maxHp, 1)}`,
        `攻 ${resolveOptionalStatInt(rawBaseStats?.atk, 1) ?? safeInt(speciesPreview.atk, 1)}`,
        `防 ${resolveOptionalStatInt(rawBaseStats?.def, 0) ?? safeInt(speciesPreview.def, 0)}`,
        `速 ${resolveOptionalStatInt(rawBaseStats?.spd, 1) ?? safeInt(speciesPreview.spd, 1)}`,
      );
    } else if (rawBaseStats !== undefined) {
      const maxHp = resolveOptionalStatInt(rawBaseStats.maxHp, 1);
      const atk = resolveOptionalStatInt(rawBaseStats.atk, 1);
      const def = resolveOptionalStatInt(rawBaseStats.def, 0);
      const spd = resolveOptionalStatInt(rawBaseStats.spd, 1);
      if (maxHp !== null) statParts.push(`气血 ${maxHp}`);
      if (atk !== null) statParts.push(`攻 ${atk}`);
      if (def !== null) statParts.push(`防 ${def}`);
      if (spd !== null) statParts.push(`速 ${spd}`);
    }
    if (statParts.length > 0) {
      targetStatsText.hidden = false;
      targetStatsText.textContent = statParts.join(' · ');
    } else {
      targetStatsText.hidden = true;
      targetStatsText.textContent = '';
    }

    if (typeof request.targetAlreadyInCodex === 'boolean') {
      const alreadyBound = request.targetAlreadyInCodex;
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
      request.targetAlreadyInCodex === false
        ? CODEX_ONLY_NEW_SPECIES_TITLE
        : request.targetAlreadyInCodex === true
          ? CODEX_ONLY_BOUND_SPECIES_TITLE
          : CODEX_ONLY_DEFAULT_TITLE;

    const safeSlots = Array.isArray(request.slots) ? request.slots : [];
    const recommendation = resolvePactReplaceRecommendation(request);
    effectiveRecommendedSlot = recommendation.effectiveRecommendedSlot;
    const isCodexOnlyRecommended = recommendation.isCodexOnlyRecommended;
    const guidanceNote = formatPactReplaceGuidanceNote(request, recommendation);

    if (isCodexOnlyRecommended) {
      safeAddClass(codexOnlyBtn, 'nc-pact-replace-codex-btn--recommended');
      safeSetAttr(codexOnlyBtn, 'aria-current', 'true');
      codexOnlyBtn.textContent = CODEX_ONLY_RECOMMENDED_LABEL;
      safeSetAttr(codexOnlyBtn, 'aria-label', CODEX_ONLY_RECOMMENDED_ARIA);
      recommendNoteEl.hidden = false;
      recommendNoteEl.textContent = guidanceNote;
      guidanceNoteEl.hidden = true;
      guidanceNoteEl.textContent = '';
      if (guidanceNoteEl.dataset) {
        delete guidanceNoteEl.dataset.guidanceTone;
      }
      safeRemoveClass(
        guidanceNoteEl,
        'nc-pact-replace-guidance--new-species',
        'nc-pact-replace-guidance--general',
      );
    } else {
      safeRemoveClass(codexOnlyBtn, 'nc-pact-replace-codex-btn--recommended');
      safeRemoveAttr(codexOnlyBtn, 'aria-current');
      codexOnlyBtn.textContent = CODEX_ONLY_DEFAULT_LABEL;
      safeSetAttr(codexOnlyBtn, 'aria-label', CODEX_ONLY_DEFAULT_ARIA);
      recommendNoteEl.hidden = true;
      recommendNoteEl.textContent = '';
      guidanceNoteEl.hidden = guidanceNote.length === 0;
      guidanceNoteEl.textContent = guidanceNote;
      const isNewSpecies = request.targetAlreadyInCodex === false;
      if (guidanceNoteEl.dataset) {
        guidanceNoteEl.dataset.guidanceTone = isNewSpecies
          ? 'new-species'
          : request.targetAlreadyInCodex === true
            ? 'already-bound'
            : 'general';
      }
      safeToggleClass(guidanceNoteEl, 'nc-pact-replace-guidance--new-species', isNewSpecies);
      safeToggleClass(guidanceNoteEl, 'nc-pact-replace-guidance--general', !isNewSpecies);
    }

    renderedSlotButtons = [];
    for (const canvas of renderedSlotCanvases) {
      canvas.width = 0;
      canvas.height = 0;
    }
    renderedSlotCanvases = [];
    safeClearChildren(slotsGrid);

    const slotScanLimit = Math.min(safeSlots.length, MAX_PACT_REPLACE_SLOTS);
    for (let displayIdx = 0; displayIdx < slotScanLimit; displayIdx += 1) {
      if (!Object.prototype.hasOwnProperty.call(safeSlots, displayIdx)) {
        continue;
      }
      const slot = safeSlots[displayIdx];
      if (!isRenderableSlot(slot)) continue;
      const displaySlotNumber = displayIdx + 1;
      const { unit, slotIndex } = slot;
      const isLivingActive = Boolean(slot.isLivingActive);
      const isRecommended = !isLivingActive && slotIndex === effectiveRecommendedSlot;
      const { hp, maxHp, isFainted } = resolveUnitHpState(unit);
      const safeUnitName = resolveSafeName(unit.name);

      const btn = createEl('button', 'nc-pact-replace-slot');
      btn.type = 'button';
      if (btn.dataset) {
        btn.dataset.slotIndex = String(slotIndex);
      }

      if (isLivingActive) {
        btn.disabled = true;
        safeSetAttr(btn, 'aria-disabled', 'true');
        safeAddClass(btn, 'nc-pact-replace-slot--disabled');
      } else if (isRecommended) {
        safeAddClass(btn, 'nc-pact-replace-slot--recommended');
        safeSetAttr(btn, 'aria-current', 'true');
      } else if (isFainted) {
        safeAddClass(btn, 'nc-pact-replace-slot--fainted');
      }

      // Top row: positional hotkey badge ([1]..[3] only; omit unreachable [4+] badges) + state tag
      const topRow = createEl('div', 'nc-pact-replace-slot-top');
      if (displayIdx < 3) {
        const keyBadge = createEl('span', 'nc-pact-replace-key nc-num', `[${displaySlotNumber}]`);
        topRow.appendChild(keyBadge);
      }
      const isDuplicateRecommended =
        isRecommended &&
        normalizedTargetSpeciesId.length > 0 &&
        typeof unit.speciesId === 'string' &&
        unit.speciesId.trim() === normalizedTargetSpeciesId;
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
      safeSetAttr(spriteCanvas, 'aria-hidden', 'true');
      const safeUnitClan = resolveSafeClan(unit.clan);
      const safeUnitElement = resolveSafeElement(unit.element);
      drawMiniSprite(
        spriteCanvas,
        typeof unit.speciesId === 'string' ? unit.speciesId.trim() : '',
        safeUnitClan ?? 'corrode',
        safeUnitElement ?? 'metal',
        'right',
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

      // Affix pills (colorblind-safe polarity glyphs + descriptive tooltips matching hud.ts)
      const affixRow = createEl('div', 'nc-pact-replace-affixes');
      const affixSummaryEntries: Array<{ readonly compactLine: string; readonly fullLine: string }> = [];
      const unitAffixes = Array.isArray(unit.affixes) ? unit.affixes : [];
      const affixScanLimit = Math.min(unitAffixes.length, MAX_PACT_AFFIX_SCAN);
      let renderedAffixCount = 0;
      for (let affixIdx = 0; affixIdx < affixScanLimit; affixIdx += 1) {
        if (renderedAffixCount >= 3) {
          break;
        }
        if (!Object.prototype.hasOwnProperty.call(unitAffixes, affixIdx)) {
          continue;
        }
        const affix = unitAffixes[affixIdx];
        if (!affix || typeof affix !== 'object' || Array.isArray(affix)) {
          continue;
        }
        const safePolarity = resolveSafeAffixPolarity(affix.polarity);
        const glyph = AFFIX_POLARITY_GLYPHS[safePolarity];
        const cleanedAffixName =
          typeof affix.name === 'string' ? sanitizeControlText(affix.name) : '';
        const affixName = cleanedAffixName.length > 0 ? cleanedAffixName : '未知词条';
        const pill = createEl(
          'span',
          `nc-pact-replace-affix nc-pact-replace-affix--${safePolarity}`,
          `${glyph}${affixName}`,
        );
        const rawSummary =
          typeof affix.summary === 'string' ? sanitizeControlText(affix.summary) : '';
        const compactEntry =
          typeof affix.id === 'string' ? AFFIX_COMPACT_BY_ID.get(affix.id) : undefined;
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
        safeSetAttr(summaryEl, 'aria-label', fullTooltip);
        btn.appendChild(summaryEl);
      }

      safeSetAttr(
        btn,
        'aria-label',
        isLivingActive
          ? `席位 ${displaySlotNumber} ${safeUnitName}，当前主战不可替换`
          : `替换席位 ${displaySlotNumber} ${safeUnitName}，${isFainted ? '已力竭，' : ''}气血 ${hp}/${maxHp}${isDuplicateRecommended ? '，同名推荐替换' : isRecommended ? '，推荐替换' : ''}`,
      );

      renderedSlotButtons.push({
        slotIndex,
        disabled: isLivingActive,
        button: btn,
      });
      slotsGrid.appendChild(btn);
    }
  }

  function open(request: PactReplaceRequest): void {
    if (destroyed || request == null || typeof request !== 'object' || Array.isArray(request)) {
      return;
    }
    if (!openState) {
      const active: unknown = typeof document !== 'undefined' ? document.activeElement : null;
      previouslyFocused = isFocusableLike(active) ? active : null;
    }
    currentRequest = request;
    openState = true;
    backdrop.hidden = false;
    renderSlots(request);

    const initialFocusBtn =
      effectiveRecommendedSlot === -1
        ? !codexOnlyBtn.disabled && !codexOnlyBtn.hidden
          ? codexOnlyBtn
          : cancelBtn
        : renderedSlotButtons.find(
            (entry) => !entry.disabled && entry.slotIndex === effectiveRecommendedSlot,
          )?.button ??
          renderedSlotButtons.find((entry) => !entry.disabled)?.button ??
          codexOnlyBtn;
    initialFocusBtn.focus?.();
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
    destroyed = true;
    openState = false;
    currentRequest = null;
    effectiveRecommendedSlot = -1;
    renderedSlotButtons = [];
    releaseRenderedCanvases();
    previouslyFocused = null;
    slotsGrid.removeEventListener?.('click', onSlotsClick);
    codexOnlyBtn.removeEventListener?.('click', onCodexOnlyClick);
    cancelBtn.removeEventListener?.('click', onCancelClick);
    backdrop.removeEventListener?.('click', onBackdropClick);
    if (
      hasWindowListeners &&
      typeof window !== 'undefined' &&
      typeof window.removeEventListener === 'function'
    ) {
      window.removeEventListener('keydown', onWindowKeyDown, true);
    }
    safeRemoveNode(backdrop);
  }

  return { open, close, isOpen, destroy };
}
