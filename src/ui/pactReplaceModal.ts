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

const FOCUS_NO_SCROLL_OPTIONS: FocusOptions = { preventScroll: true };
const SIG_FIELD = '\u001f';
const SIG_RECORD = '\u001e';

interface FocusableLike {
  focus?: (options?: FocusOptions) => void;
  readonly isConnected?: boolean;
}

function isFocusableLike(value: unknown): value is FocusableLike {
  return (
    value !== null &&
    typeof value === 'object' &&
    typeof (value as FocusableLike).focus === 'function'
  );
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

function buildPactRequestSignature(request: PactReplaceRequest): string {
  const stats = request.targetBaseStats;
  const statsSig =
    stats != null && typeof stats === 'object'
      ? `${stats.maxHp}:${stats.atk}:${stats.def}:${stats.spd}`
      : '';
  let sig =
    `${getHiDpiRatio()}${SIG_FIELD}${request.targetIndex}${SIG_FIELD}${request.targetName}` +
    `${SIG_FIELD}${request.targetSpeciesId ?? ''}${SIG_FIELD}${request.targetClan ?? ''}` +
    `${SIG_FIELD}${request.targetElement ?? ''}` +
    `${SIG_FIELD}${typeof request.targetAlreadyInCodex === 'boolean' ? (request.targetAlreadyInCodex ? '1' : '0') : ''}` +
    `${SIG_FIELD}${request.targetRoleLabel ?? ''}${SIG_FIELD}${statsSig}` +
    `${SIG_FIELD}${request.chancePct}` +
    `${SIG_FIELD}${request.recommendedSlotIndex !== undefined ? String(request.recommendedSlotIndex) : ''}`;
  const slots = Array.isArray(request.slots) ? request.slots : [];
  sig += `${SIG_RECORD}${slots.length}`;
  for (let i = 0; i < slots.length; i += 1) {
    const slot = slots[i];
    if (slot == null || typeof slot !== 'object' || slot.unit == null || typeof slot.unit !== 'object') {
      sig += `${SIG_RECORD}null`;
      continue;
    }
    const u = slot.unit;
    sig +=
      `${SIG_RECORD}${slot.slotIndex}${SIG_FIELD}${slot.isLivingActive ? '1' : '0'}` +
      `${SIG_FIELD}${slot.isRecommended ? '1' : '0'}${SIG_FIELD}${u.speciesId ?? ''}` +
      `${SIG_FIELD}${u.name}${SIG_FIELD}${u.clan ?? ''}${SIG_FIELD}${u.element ?? ''}` +
      `${SIG_FIELD}${u.hp}${SIG_FIELD}${u.maxHp}${SIG_FIELD}${u.shield}`;
    const affixes = Array.isArray(u.affixes) ? u.affixes : [];
    sig += `${SIG_FIELD}${affixes.length}`;
    for (let j = 0; j < affixes.length; j += 1) {
      const a = affixes[j];
      if (!a || typeof a !== 'object') {
        continue;
      }
      sig += `${SIG_FIELD}${a.id ?? ''}:${a.name ?? ''}:${a.polarity ?? ''}:${a.summary ?? ''}`;
    }
  }
  return sig;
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
  if (!Number.isFinite(value)) {
    return fallback;
  }
  return Math.max(min, Math.round(value));
}

function clampPct(value: number): number {
  if (!Number.isFinite(value)) {
    return 0;
  }
  return Math.max(0, Math.min(100, Math.round(value)));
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
  canvas.style.width = `${cssSize}px`;
  canvas.style.height = `${cssSize}px`;

  const ctx = canvas.getContext('2d');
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
const CODEX_ONLY_DEFAULT_ARIA =
  '仅结契入谱，保留当前三兽（弹窗内快捷键 0；战中按 Shift+P 可跳过本窗直接仅入谱）';
const CODEX_ONLY_RECOMMENDED_ARIA =
  '推荐仅结契入谱，保留当前三兽（弹窗内快捷键 0、Enter 或 P；战中按 Shift+P 可跳过本窗直接仅入谱）';

export function mountPactReplaceModal(
  container: HTMLElement,
  handlers: PactReplaceModalHandlers,
): PactReplaceModalController {
  let destroyed = false;
  let openState = false;
  let currentRequest: PactReplaceRequest | null = null;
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

  const recommendNoteEl = createEl('p', 'nc-pact-replace-recommend-note', '');
  recommendNoteEl.hidden = true;

  header.appendChild(titleRow);
  header.appendChild(subtitleEl);
  header.appendChild(targetStatsBar);
  header.appendChild(recommendNoteEl);
  card.appendChild(header);

  // Party slot list (all 3 slots)
  const slotsGrid = createEl('div', 'nc-pact-replace-slots');
  slotsGrid.setAttribute('role', 'group');
  slotsGrid.setAttribute('aria-label', '选择要替换的队伍席位');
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
  codexOnlyBtn.dataset.slotIndex = '-1';
  codexOnlyBtn.dataset.action = 'codex-only';
  codexOnlyBtn.title =
    '结契成功后仅收录进兽谱，保留当前全部三兽不换阵（弹窗内按 [0]；战中按 [Shift+P] 可跳过本窗直接仅入谱）';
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
    targetSpriteCanvas.width = 0;
    targetSpriteCanvas.height = 0;
    for (const canvas of renderedSlotCanvases) {
      canvas.width = 0;
      canvas.height = 0;
    }
    renderedSlotCanvases = [];
    replaceElementChildren(slotsGrid, []);
  }

  function captureShouldRestoreFocusBeforeClose(): boolean {
    if (typeof document === 'undefined') {
      return true;
    }
    const active: unknown = document.activeElement ?? null;
    return active === null || isDocumentRootElement(active) || isNodeInside(backdrop, active);
  }

  function restoreFocus(shouldRestore: boolean): void {
    const target = previouslyFocused;
    previouslyFocused = null;
    if (!shouldRestore || target === null || isDocumentRootElement(target)) {
      return;
    }
    focusElementSafely(target);
  }

  function closeInternal(): void {
    const shouldRestore = captureShouldRestoreFocusBeforeClose();
    openState = false;
    if (!backdrop.hidden) {
      backdrop.hidden = true;
    }
    currentRequest = null;
    lastRenderSignature = null;
    effectiveRecommendedSlot = -1;
    autoFocusedDefaultBtn = null;
    renderedSlotButtons = [];
    releaseRenderedCanvases();
    restoreFocus(shouldRestore);
  }

  function isRenderableSlot(
    slot: PactReplaceSlotOption | null | undefined,
  ): slot is PactReplaceSlotOption {
    return slot != null && typeof slot === 'object' && slot.unit != null && typeof slot.unit === 'object';
  }

  function confirmSlot(slotIndex: number): void {
    if (destroyed || !openState || currentRequest === null) {
      return;
    }
    if (slotIndex === -1) {
      const targetIndex = currentRequest.targetIndex;
      closeInternal();
      handlers.onUiSound?.('confirm');
      handlers.onSelectSlot(targetIndex, -1);
      return;
    }
    const safeSlots = Array.isArray(currentRequest.slots) ? currentRequest.slots : [];
    const slot = safeSlots.find((s) => isRenderableSlot(s) && s.slotIndex === slotIndex);
    if (!slot || slot.isLivingActive) {
      handlers.onUiSound?.('focus');
      return;
    }
    const targetIndex = currentRequest.targetIndex;
    closeInternal();
    handlers.onUiSound?.('confirm');
    handlers.onSelectSlot(targetIndex, slotIndex);
  }

  function cancelModal(): void {
    if (destroyed || !openState) {
      return;
    }
    closeInternal();
    handlers.onCancel?.();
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
    if (!(target instanceof HTMLElement)) {
      return null;
    }
    if (typeof target.closest === 'function') {
      const matched = target.closest('button[data-slot-index]');
      if (matched instanceof HTMLButtonElement) {
        return matched;
      }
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
    if (!btn || btn.disabled) {
      return;
    }
    const rawIdx = btn.dataset.slotIndex;
    if (rawIdx === undefined) {
      return;
    }
    const slotIdx = Number.parseInt(rawIdx, 10);
    if (Number.isInteger(slotIdx)) {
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
        const targetSlot = safeSlots[digitSlot];
        if (isRenderableSlot(targetSlot)) {
          confirmSlot(targetSlot.slotIndex);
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

    const docActive: unknown =
      typeof document !== 'undefined' ? (document.activeElement ?? null) : null;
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
      if (event.shiftKey) {
        if (activeIdx <= 0) {
          event.preventDefault();
          event.stopPropagation?.();
          event.stopImmediatePropagation?.();
          focusElementSafely(last);
        } else {
          event.stopPropagation?.();
          event.stopImmediatePropagation?.();
        }
      } else if (activeIdx === -1 || activeIdx >= focusables.length - 1) {
        event.preventDefault();
        event.stopPropagation?.();
        event.stopImmediatePropagation?.();
        focusElementSafely(first);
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
      autoFocusedDefaultBtn = null;
      focusElementSafely(focusables[nextIdx]);
      handlers.onUiSound?.('focus');
    }
  };

  slotsGrid.addEventListener('click', onSlotsClick);
  codexOnlyBtn.addEventListener('click', onCodexOnlyClick);
  cancelBtn.addEventListener('click', onCancelClick);
  backdrop.addEventListener('click', onBackdropClick);
  if (typeof window !== 'undefined') {
    window.addEventListener('keydown', onWindowKeyDown, true);
  }
  container.appendChild(backdrop);

  function renderSlots(request: PactReplaceRequest): void {
    const safeChance = clampPct(request.chancePct);
    titleEl.textContent = `满编结契 · 选择替换位（目标：「${request.targetName}」 ${safeChance}%）`;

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

    if (
      typeof request.targetSpeciesId === 'string' &&
      request.targetSpeciesId.trim().length > 0 &&
      safeTargetClan !== null &&
      safeTargetElement !== null
    ) {
      targetSpriteCanvas.hidden = false;
      drawMiniSprite(
        targetSpriteCanvas,
        request.targetSpeciesId,
        safeTargetClan,
        safeTargetElement,
        'left',
      );
    } else {
      targetSpriteCanvas.hidden = true;
      targetSpriteCanvas.width = 0;
      targetSpriteCanvas.height = 0;
    }

    const normalizedTargetSpeciesId =
      typeof request.targetSpeciesId === 'string' ? request.targetSpeciesId.trim() : '';
    const speciesPreview =
      normalizedTargetSpeciesId.length > 0
        ? SPECIES_PREVIEW_BY_ID.get(normalizedTargetSpeciesId)
        : undefined;
    const resolvedClan = safeTargetClan ?? speciesPreview?.clan;
    const customRole =
      typeof request.targetRoleLabel === 'string' ? request.targetRoleLabel.trim() : '';
    const roleShort =
      customRole.length > 0
        ? customRole
        : resolvedClan !== undefined &&
            Object.prototype.hasOwnProperty.call(CLAN_TACTICAL_ROLE_SHORT, resolvedClan)
          ? CLAN_TACTICAL_ROLE_SHORT[resolvedClan]
          : '';
    const baseStats = request.targetBaseStats ?? speciesPreview;
    const statParts: string[] = [];
    if (roleShort.length > 0) {
      statParts.push(`定位：${roleShort}`);
    }
    if (baseStats !== undefined) {
      statParts.push(
        `气血 ${safeInt(baseStats.maxHp, 1)}`,
        `攻 ${safeInt(baseStats.atk, 1)}`,
        `防 ${safeInt(baseStats.def, 0)}`,
        `速 ${safeInt(baseStats.spd, 1)}`,
      );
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
        : '该异兽尚未收录于兽谱，结契成功将计入新种收录';
    } else {
      targetCodexBadge.hidden = true;
      targetCodexBadge.className = 'nc-pact-replace-codex-badge';
      targetCodexBadge.textContent = '';
      targetCodexBadge.title = '';
    }
    targetStatsBar.hidden = targetStatsText.hidden && targetCodexBadge.hidden;

    const safeSlots = Array.isArray(request.slots) ? request.slots : [];
    const isExplicitCodexOnly = request.recommendedSlotIndex === -1;
    let isCodexOnlyRecommended = false;
    if (isExplicitCodexOnly) {
      effectiveRecommendedSlot = -1;
      isCodexOnlyRecommended = true;
    } else {
      const recommendedCandidate =
        typeof request.recommendedSlotIndex === 'number' &&
        Number.isInteger(request.recommendedSlotIndex) &&
        request.recommendedSlotIndex >= 0
          ? safeSlots.find(
              (s) =>
                isRenderableSlot(s) &&
                s.slotIndex === request.recommendedSlotIndex &&
                !s.isLivingActive,
            )
          : safeSlots.find((s) => isRenderableSlot(s) && s.isRecommended && !s.isLivingActive);
      const fallbackSelectable = safeSlots.find((s) => isRenderableSlot(s) && !s.isLivingActive);
      effectiveRecommendedSlot =
        recommendedCandidate?.slotIndex ?? fallbackSelectable?.slotIndex ?? -1;
      isCodexOnlyRecommended = effectiveRecommendedSlot === -1;
    }

    if (isCodexOnlyRecommended) {
      codexOnlyBtn.classList.add('nc-pact-replace-codex-btn--recommended');
      codexOnlyBtn.setAttribute('aria-current', 'true');
      codexOnlyBtn.textContent = CODEX_ONLY_RECOMMENDED_LABEL;
      codexOnlyBtn.setAttribute('aria-label', CODEX_ONLY_RECOMMENDED_ARIA);
      const hasMatchingLivingSlot =
        normalizedTargetSpeciesId.length > 0 &&
        safeSlots.some(
          (s) =>
            s != null &&
            s.unit != null &&
            (s.isLivingActive || s.unit.hp > 0) &&
            s.unit.speciesId === normalizedTargetSpeciesId,
        );
      recommendNoteEl.hidden = false;
      recommendNoteEl.textContent = hasMatchingLivingSlot
        ? '◆ 队内已有同名夜兽，建议 [0] 仅结契入谱不换位'
        : '◆ 当前无建议替换席位，推荐 [0] 仅结契入谱';
    } else {
      codexOnlyBtn.classList.remove('nc-pact-replace-codex-btn--recommended');
      codexOnlyBtn.removeAttribute?.('aria-current');
      codexOnlyBtn.textContent = CODEX_ONLY_DEFAULT_LABEL;
      codexOnlyBtn.setAttribute('aria-label', CODEX_ONLY_DEFAULT_ARIA);
      recommendNoteEl.hidden = true;
      recommendNoteEl.textContent = '';
    }

    renderedSlotButtons = [];
    for (const canvas of renderedSlotCanvases) {
      canvas.width = 0;
      canvas.height = 0;
    }
    renderedSlotCanvases = [];
    const nextSlotButtons: HTMLButtonElement[] = [];

    for (let displayIdx = 0; displayIdx < safeSlots.length; displayIdx += 1) {
      const slot = safeSlots[displayIdx];
      if (!isRenderableSlot(slot)) continue;
      const displaySlotNumber = displayIdx + 1;
      const { unit, slotIndex, isLivingActive } = slot;
      const isRecommended = !isLivingActive && slotIndex === effectiveRecommendedSlot;
      const isFainted = unit.hp <= 0;

      const btn = createEl('button', 'nc-pact-replace-slot');
      btn.type = 'button';
      btn.dataset.slotIndex = String(slotIndex);

      if (isLivingActive) {
        btn.disabled = true;
        btn.setAttribute('aria-disabled', 'true');
        btn.classList.add('nc-pact-replace-slot--disabled');
      } else if (isRecommended) {
        btn.classList.add('nc-pact-replace-slot--recommended');
        btn.setAttribute('aria-current', 'true');
      } else if (isFainted) {
        btn.classList.add('nc-pact-replace-slot--fainted');
      }

      // Top row: hotkey badge + state tag
      const topRow = createEl('div', 'nc-pact-replace-slot-top');
      const keyBadge = createEl('span', 'nc-pact-replace-key nc-num', `[${displaySlotNumber}]`);
      const isDuplicateRecommended =
        isRecommended &&
        typeof request.targetSpeciesId === 'string' &&
        request.targetSpeciesId.length > 0 &&
        unit.speciesId === request.targetSpeciesId;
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
      topRow.appendChild(keyBadge);
      topRow.appendChild(badgeEl);
      btn.appendChild(topRow);

      // Identity row: procedural sprite + name + clan/element
      const identityRow = createEl('div', 'nc-pact-replace-identity');
      const spriteCanvas = createEl('canvas', 'nc-canvas-icon nc-pact-replace-sprite');
      spriteCanvas.setAttribute('aria-hidden', 'true');
      const safeUnitClan = resolveSafeClan(unit.clan);
      const safeUnitElement = resolveSafeElement(unit.element);
      drawMiniSprite(
        spriteCanvas,
        typeof unit.speciesId === 'string' ? unit.speciesId : '',
        safeUnitClan ?? 'corrode',
        safeUnitElement ?? 'metal',
        'right',
      );
      renderedSlotCanvases.push(spriteCanvas);

      const infoCol = createEl('div', 'nc-pact-replace-info');
      infoCol.appendChild(createEl('strong', 'nc-pact-replace-name', unit.name));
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
      const hp = safeInt(unit.hp, 0);
      const maxHp = Math.max(1, safeInt(unit.maxHp, 1));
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
      barFill.style.width = `${hpPct}%`;
      barTrack.appendChild(barFill);
      hpWrap.appendChild(barTrack);
      btn.appendChild(hpWrap);

      // Affix pills (colorblind-safe polarity glyphs + descriptive tooltips matching hud.ts)
      const affixRow = createEl('div', 'nc-pact-replace-affixes');
      const affixSummaryEntries: Array<{ readonly compactLine: string; readonly fullLine: string }> = [];
      const unitAffixes = Array.isArray(unit.affixes) ? unit.affixes : [];
      let renderedAffixCount = 0;
      for (const affix of unitAffixes) {
        if (renderedAffixCount >= 3) {
          break;
        }
        if (!affix || typeof affix !== 'object') {
          continue;
        }
        const safePolarity = resolveSafeAffixPolarity(affix.polarity);
        const glyph = AFFIX_POLARITY_GLYPHS[safePolarity];
        const affixName =
          typeof affix.name === 'string' && affix.name.trim().length > 0
            ? affix.name.trim()
            : '未知词条';
        const pill = createEl(
          'span',
          `nc-pact-replace-affix nc-pact-replace-affix--${safePolarity}`,
          `${glyph}${affixName}`,
        );
        const rawSummary = typeof affix.summary === 'string' ? affix.summary.trim() : '';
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
        summaryEl.style.display = 'flex';
        summaryEl.style.flexDirection = 'column';
        summaryEl.style.gap = '2px';
        summaryEl.style.overflow = 'visible';
        summaryEl.style.webkitLineClamp = 'unset';
        for (let i = 0; i < affixSummaryEntries.length; i += 1) {
          const entry = affixSummaryEntries[i]!;
          const lineText =
            i < affixSummaryEntries.length - 1 ? `${entry.compactLine}\n` : entry.compactLine;
          const lineEl = createEl('div', 'nc-pact-replace-affix-line', lineText);
          lineEl.style.lineHeight = '1.3';
          lineEl.title = entry.fullLine;
          summaryEl.appendChild(lineEl);
        }
        const fullTooltip = affixSummaryEntries.map((entry) => entry.fullLine).join('\n');
        summaryEl.title = fullTooltip;
        summaryEl.setAttribute('aria-label', fullTooltip);
        btn.appendChild(summaryEl);
      }

      btn.setAttribute(
        'aria-label',
        isLivingActive
          ? `席位 ${displaySlotNumber} ${unit.name}，当前主战不可替换`
          : `替换席位 ${displaySlotNumber} ${unit.name}，${isFainted ? '已力竭，' : ''}气血 ${hp}/${maxHp}${isDuplicateRecommended ? '，同名推荐替换' : isRecommended ? '，推荐替换' : ''}`,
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
    const wasOpen = openState;
    if (!wasOpen) {
      const active: unknown =
        typeof document !== 'undefined' ? (document.activeElement ?? null) : null;
      previouslyFocused =
        isFocusableLike(active) &&
        !isDocumentRootElement(active) &&
        !isNodeInside(backdrop, active)
          ? active
          : null;
    }
    currentRequest = request;
    openState = true;
    const signature = buildPactRequestSignature(request);
    if (wasOpen && signature === lastRenderSignature) {
      if (backdrop.hidden) {
        backdrop.hidden = false;
      }
      const active: unknown =
        typeof document !== 'undefined' ? (document.activeElement ?? null) : null;
      if (active === null || isDocumentRootElement(active)) {
        const initialBtn = resolveInitialFocusButton();
        autoFocusedDefaultBtn = initialBtn;
        focusElementSafely(initialBtn);
      }
      return;
    }

    const activeBeforeRender: unknown =
      typeof document !== 'undefined' ? (document.activeElement ?? null) : null;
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
      !isDocumentRootElement(activeBeforeRender) &&
      !isNodeInside(backdrop, activeBeforeRender);

    lastRenderSignature = signature;
    renderSlots(request);
    if (backdrop.hidden) {
      backdrop.hidden = false;
    }

    if (!wasOpen) {
      const initialBtn = resolveInitialFocusButton();
      autoFocusedDefaultBtn = initialBtn;
      focusElementSafely(initialBtn);
    } else if (!activeOwnedByExternal) {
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
        const activeAfterRender: unknown =
          typeof document !== 'undefined' ? (document.activeElement ?? null) : null;
        const focusStillInside =
          activeAfterRender !== null &&
          !isDocumentRootElement(activeAfterRender) &&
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
    const shouldRestore = wasOpen ? captureShouldRestoreFocusBeforeClose() : false;
    destroyed = true;
    openState = false;
    currentRequest = null;
    lastRenderSignature = null;
    effectiveRecommendedSlot = -1;
    autoFocusedDefaultBtn = null;
    renderedSlotButtons = [];
    releaseRenderedCanvases();
    slotsGrid.removeEventListener('click', onSlotsClick);
    codexOnlyBtn.removeEventListener('click', onCodexOnlyClick);
    cancelBtn.removeEventListener('click', onCancelClick);
    backdrop.removeEventListener('click', onBackdropClick);
    if (typeof window !== 'undefined') {
      window.removeEventListener('keydown', onWindowKeyDown, true);
    }
    backdrop.remove();
    if (wasOpen) {
      restoreFocus(shouldRestore);
    } else {
      previouslyFocused = null;
    }
  }

  return { open, close, isOpen, destroy };
}
