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
  readonly hasUnownedRelic?: boolean;
}

export interface EliteTrialModalCallbacks {
  readonly onChoose: (choice: EliteTrialChoice) => void;
}

export interface EliteTrialModalController {
  readonly root: HTMLElement;
  update(trial: EliteTrialModalView | null): void;
  isOpen(): boolean;
  destroy(): void;
}

interface FocusableLike {
  focus?: () => void;
  readonly isConnected?: boolean;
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
    headline: '战中缔契率 +15% · 胜出全队回血 +20% 且本层敌意 -15',
    detail: '高契符印加持整场试炼战（结契率 +15%），凯旋后存活全队额外回血 +20% 并令本层敌意 -15。',
  },
};

const DEFAULT_ELITE_TRIAL_SUBTITLE =
  '古坛试炼阵石犹炽，迎战双精锐强敌即可赢取厚赏，或暂离试炼坛整备后再行启战。';
const EXHAUSTED_RARE_RELIC_BADGE = '秘藏已满';
const EXHAUSTED_RARE_RELIC_HEADLINE = '秘藏已满 · 常规战后休整';
const EXHAUSTED_RARE_RELIC_DETAIL = '本局可获遗物已全数收齐，胜出改为常规战后休整。';
const LEAVE_CARD_SUMMARY =
  '[2] 暂离保留：不触发精锐试炼战，安全离开并保留试炼坛与小地图印记且不增本层敌意（稍后整备重返此格可按 [E] 折返再战）';
const LEAVE_FOOTER_SUMMARY =
  '[0] / [S] / [Esc] 暂离试炼坛：不触发精锐试炼战，安全离开并保留试炼坛且不增本层敌意（稍后整备重返此格可按 [E] 折返再战）';

const SIG_FIELD = '\u001f';
const SIG_RECORD = '\u001e';
const MAX_ELITE_TRIAL_FLOOR = 99;
const MAX_ELITE_TRIAL_HOSTILITY = 999_999;
const MAX_ENEMY_PREVIEW_SCAN = 16;
const MAX_ENEMY_PREVIEW_COUNT = 6;
const MAX_OPTIONAL_COPY_CHARS = 120;
const UNSAFE_PREVIEW_NAME_RE =
  /(?:__proto__|constructor|prototype|\b(?:hasOwnProperty|toString|valueOf|undefined|NaN|Infinity|null)\b)/i;

function getOwnProp(obj: object, key: string): unknown {
  return Object.prototype.hasOwnProperty.call(obj, key)
    ? (obj as Record<string, unknown>)[key]
    : undefined;
}

function isTrialRecord(value: unknown): value is EliteTrialModalView {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isFocusableLike(value: unknown): value is FocusableLike {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  if (typeof HTMLElement === 'function') {
    return value instanceof HTMLElement;
  }
  return typeof (value as { readonly focus?: unknown }).focus === 'function';
}

function safeSetAttr(el: Element | null | undefined, name: string, value: string): void {
  if (el && typeof el.setAttribute === 'function') {
    el.setAttribute(name, value);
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

function safeInt(
  value: unknown,
  min = 0,
  max = MAX_ELITE_TRIAL_HOSTILITY,
): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return min;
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

function sanitizeControlChars(value: string): string {
  return value.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
}

function sanitizeOptionalCopy(value: unknown, maxLength = MAX_OPTIONAL_COPY_CHARS): string {
  if (typeof value !== 'string') {
    return '';
  }
  const cleaned = sanitizeControlChars(value);
  if (cleaned.length <= maxLength) {
    return cleaned;
  }
  return cleaned.slice(0, maxLength).trimEnd();
}

function sanitizeEnemyPreviewNames(raw: unknown): readonly string[] {
  if (!Array.isArray(raw)) {
    return [];
  }
  const out: string[] = [];
  const limit = Math.min(raw.length, MAX_ENEMY_PREVIEW_SCAN);
  for (let i = 0; i < limit && out.length < MAX_ENEMY_PREVIEW_COUNT; i += 1) {
    if (!Object.prototype.hasOwnProperty.call(raw, i)) {
      continue;
    }
    const cleaned = sanitizeOptionalCopy(raw[i]);
    if (cleaned.length === 0 || UNSAFE_PREVIEW_NAME_RE.test(cleaned)) {
      continue;
    }
    out.push(cleaned);
  }
  return out;
}

function resolveEffectiveRewardKind(raw: unknown): EliteTrialRewardKind {
  return raw === 'high_bond_sigil' ? 'high_bond_sigil' : 'rare_relic';
}

export function resolveEliteTrialDecisionAdvice(
  trial: EliteTrialModalView | null | undefined,
): string {
  if (!isTrialRecord(trial)) {
    return '';
  }
  const rawKind: unknown = getOwnProp(trial, 'kind');
  const isKnownKind =
    typeof rawKind === 'string' &&
    Object.prototype.hasOwnProperty.call(ELITE_TRIAL_KIND_META, rawKind);
  if (!isKnownKind) {
    return '建议：双精锐守阵厚赏且战中不可撤退，未整备妥当可按 [2] 暂离保留，稍后再战。';
  }
  const effectiveRewardKind = resolveEffectiveRewardKind(getOwnProp(trial, 'rewardKind'));
  const isHighBond = effectiveRewardKind === 'high_bond_sigil';
  const rawFloorHostility: unknown = getOwnProp(trial, 'floorHostility');
  const safeHostility =
    typeof rawFloorHostility === 'number' && Number.isFinite(rawFloorHostility)
      ? safeInt(rawFloorHostility, 0, MAX_ELITE_TRIAL_HOSTILITY)
      : null;
  const isZeroHostility = safeHostility === 0;
  const isRelicPoolExhausted = getOwnProp(trial, 'hasUnownedRelic') === false;

  if (rawKind === 'iron_gauntlet') {
    if (isHighBond) {
      return isZeroHostility
        ? '建议：敌重盾 +6 宜破盾克制，高契 +15% 胜后回血，敌意已归零；[2] 暂离。'
        : '建议：敌重盾 +6 宜破盾克制，高契 +15% 胜后回血降敌意；未备妥按 [2] 暂离。';
    }
    return isRelicPoolExhausted
      ? '建议：遗物已收齐胜后仅常规休整，敌重盾 +6 宜破盾克制；无需迎战可 [2] 暂离。'
      : '建议：敌重盾 +6 宜破盾克制夺稀珍遗物；未稳可按 [2] 暂离，先觅遗物或火盆回血。';
  }
  if (rawKind === 'ember_crucible') {
    if (isHighBond) {
      return isZeroHostility
        ? '建议：烈攻 +10% [1/2/3] 换阵，高契 +15% 回血，敌意已归零；[2] 暂离。'
        : '建议：烈攻 +10% 宜克制、[1/2/3] 换阵，高契 +15% 回血降敌意；[2] 暂离。';
    }
    return isRelicPoolExhausted
      ? '建议：遗物已收齐胜后仅常规休整，烈攻 +10% 宜 [1/2/3] 换阵；可 [2] 暂离。'
      : '建议：烈攻 +10% 宜克制与 [1/2/3] 换阵夺稀珍遗物；残血按 [2] 暂离先回血。';
  }
  if (isHighBond) {
    return isZeroHostility
      ? '建议：敌速充能 +2 [1/2/3] 换阵，高契 +15% 回血，敌意已归零；[2] 暂离。'
      : '建议：敌速充能 +2，健康首发 [1/2/3] 换阵，高契 +15% 回血降敌意；[2] 暂离。';
  }
  return isRelicPoolExhausted
    ? '建议：遗物已收齐胜后仅常规休整，敌速充能 +2 宜 [1/2/3] 换阵；可 [2] 暂离。'
    : '建议：敌速充能 +2 抢先出技，健康首发 [1/2/3] 换阵夺稀珍遗物；[2] 暂离整备。';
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
  const effective = resolveEffectiveRewardKind(rewardKind);
  if (Object.prototype.hasOwnProperty.call(ELITE_TRIAL_REWARD_META, effective)) {
    const matched = ELITE_TRIAL_REWARD_META[effective];
    if (matched !== undefined) {
      return matched;
    }
  }
  return ELITE_TRIAL_REWARD_META.rare_relic;
}

function buildTrialSignature(
  trial: EliteTrialModalView,
  effectiveRewardKind: EliteTrialRewardKind,
  adviceText: string,
  safeFloor: number,
  safeHostility: number | null,
  previewNames: readonly string[],
  isExhaustedRareRelic: boolean,
): string {
  const rawHasUnownedRelic = getOwnProp(trial, 'hasUnownedRelic');
  const hasUnownedRelicFlag =
    rawHasUnownedRelic === false ? '0' : rawHasUnownedRelic === true ? '1' : '';
  const parts: string[] = [
    sanitizeOptionalCopy(getOwnProp(trial, 'eliteTrialId')),
    String(safeFloor),
    sanitizeOptionalCopy(getOwnProp(trial, 'kind')),
    effectiveRewardKind,
    hasUnownedRelicFlag,
    isExhaustedRareRelic ? '1' : '0',
    sanitizeOptionalCopy(getOwnProp(trial, 'title')),
    sanitizeOptionalCopy(getOwnProp(trial, 'subtitle')),
    sanitizeOptionalCopy(getOwnProp(trial, 'tag')),
    sanitizeOptionalCopy(getOwnProp(trial, 'rewardBadge')),
    safeHostility !== null ? String(safeHostility) : '',
    sanitizeOptionalCopy(getOwnProp(trial, 'rewardHeadline')),
    sanitizeOptionalCopy(getOwnProp(trial, 'rewardDetail')),
    sanitizeOptionalCopy(getOwnProp(trial, 'modifierHeadline')),
    sanitizeOptionalCopy(getOwnProp(trial, 'modifierDetail')),
    adviceText,
    String(previewNames.length),
  ];
  for (let i = 0; i < previewNames.length; i += 1) {
    const name = previewNames[i];
    if (name !== undefined && name.length > 0) {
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

  const restoreFocus = (): void => {
    const target = previouslyFocused;
    previouslyFocused = null;
    if (target !== null && (target.isConnected === undefined || target.isConnected)) {
      target.focus?.();
    }
  };

  const clearOptionListeners = (): void => {
    for (const cleanup of optionListenerCleanups) {
      cleanup();
    }
    optionListenerCleanups = [];
    currentOptionButtons = [];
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
  safeSetAttr(dialog, 'role', 'dialog');
  safeSetAttr(dialog, 'aria-modal', 'true');
  safeSetAttr(dialog, 'aria-labelledby', titleId);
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
  const adviceEl = createEl('p', 'nc-elite-trial-advice', '');
  adviceEl.hidden = true;

  dialog.appendChild(eyebrowEl);
  dialog.appendChild(titleEl);
  dialog.appendChild(subtitleEl);
  dialog.appendChild(metaEl);
  dialog.appendChild(adviceEl);

  const optionsWrap = createEl('div', 'nc-elite-trial-options');
  dialog.appendChild(optionsWrap);

  const leaveBtn = createEl(
    'button',
    'nc-btn nc-elite-trial-leave-btn',
    '[0] / [S] / [Esc] 暂离试炼坛（保留未启，稍后可回）',
  );
  leaveBtn.type = 'button';
  leaveBtn.title = LEAVE_FOOTER_SUMMARY;
  safeSetAttr(leaveBtn, 'aria-label', LEAVE_FOOTER_SUMMARY);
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

  function isInsideDialog(node: unknown): boolean {
    if (node === null || typeof node !== 'object') {
      return false;
    }
    if (node === dialog) {
      return true;
    }
    if (typeof dialog.contains === 'function') {
      return dialog.contains(node as Node);
    }
    let cur: { readonly parentNode?: unknown } | null = node as { readonly parentNode?: unknown };
    while (cur !== null && typeof cur === 'object') {
      if (cur === dialog) {
        return true;
      }
      cur = (cur.parentNode ?? null) as { readonly parentNode?: unknown } | null;
    }
    return false;
  }

  function hasHigherOpenDialog(): boolean {
    const active = typeof document !== 'undefined' ? (document.activeElement ?? null) : null;
    if (active !== null && typeof (active as Element).closest === 'function') {
      const activeDialog = (active as Element).closest('[role="dialog"]');
      if (activeDialog !== null && activeDialog !== dialog) {
        return true;
      }
    }
    if (typeof container.querySelectorAll === 'function') {
      const dialogs = container.querySelectorAll('[role="dialog"]');
      let seenSelf = false;
      for (let i = 0; i < dialogs.length; i += 1) {
        const dlg = dialogs[i] as HTMLElement | undefined;
        if (!dlg) {
          continue;
        }
        if (dlg === dialog) {
          seenSelf = true;
          continue;
        }
        if (!seenSelf) {
          continue;
        }
        const hiddenAncestor =
          typeof dlg.closest === 'function' ? dlg.closest('[hidden]') : null;
        if (!dlg.hidden && hiddenAncestor === null) {
          return true;
        }
      }
    }
    return false;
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
    if (isEditableEventTarget(event.target) || hasHigherOpenDialog()) {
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
        dialog.focus?.();
        return;
      }
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      if (!first || !last) {
        return;
      }
      const active = typeof document !== 'undefined' ? document.activeElement : null;
      const activeIndex = focusables.indexOf(active as HTMLButtonElement);
      const insideModal = activeIndex >= 0 || active === dialog;
      if (event.shiftKey) {
        if (!insideModal || active === first || active === dialog) {
          event.preventDefault();
          last.focus?.();
        }
      } else if (!insideModal || active === last) {
        event.preventDefault();
        first.focus?.();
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
      const active = typeof document !== 'undefined' ? document.activeElement : null;
      const curIdx = focusables.indexOf(active as HTMLButtonElement);
      const nextIdx =
        curIdx === -1 ? 0 : (curIdx + delta + focusables.length) % focusables.length;
      focusables[nextIdx]?.focus?.();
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

  leaveBtn.addEventListener?.('click', onLeaveClick);
  container.appendChild(backdrop);

  function bindOptionClick(btn: HTMLButtonElement, choice: EliteTrialChoice): void {
    const handleClick = (): void => {
      if (destroyed || !openState) {
        return;
      }
      btn.blur?.();
      invokeChoice(choice);
    };
    btn.addEventListener?.('click', handleClick);
    optionListenerCleanups.push(() => {
      btn.removeEventListener?.('click', handleClick);
    });
  }

  function buildAcceptCard(
    trial: EliteTrialModalView,
    kindMeta: EliteTrialKindMeta,
    rewardMeta: EliteTrialRewardMeta,
    previewNames: readonly string[],
    isExhaustedRareRelic: boolean,
  ): HTMLButtonElement {
    const btn = createEl('button', 'nc-elite-trial-option nc-elite-trial-option--accept');
    btn.type = 'button';
    if (btn.dataset) {
      btn.dataset.choice = 'accept';
    }

    const resolvedTag = sanitizeOptionalCopy(getOwnProp(trial, 'tag')) || kindMeta.tag;
    const head = createEl('div', 'nc-elite-trial-option-head');
    head.appendChild(createEl('span', 'nc-elite-trial-option-key nc-num', '[1]'));
    head.appendChild(createEl('span', 'nc-elite-trial-option-tag', resolvedTag));
    btn.appendChild(head);

    btn.appendChild(createEl('div', 'nc-elite-trial-option-name', '迎战精锐试炼'));

    const fallbackRewardHeadline = isExhaustedRareRelic
      ? EXHAUSTED_RARE_RELIC_HEADLINE
      : rewardMeta.headline;
    const fallbackRewardDetail = isExhaustedRareRelic
      ? EXHAUSTED_RARE_RELIC_DETAIL
      : rewardMeta.detail;
    const rewardHeadline =
      sanitizeOptionalCopy(getOwnProp(trial, 'rewardHeadline')) || fallbackRewardHeadline;
    const rewardDetail =
      sanitizeOptionalCopy(getOwnProp(trial, 'rewardDetail')) || fallbackRewardDetail;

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

    const modifierHeadline =
      sanitizeOptionalCopy(getOwnProp(trial, 'modifierHeadline')) || kindMeta.modifierHeadline;
    const modifierDetail =
      sanitizeOptionalCopy(getOwnProp(trial, 'modifierDetail')) || kindMeta.modifierDetail;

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

    if (previewNames.length > 0) {
      const enemyStrip = createEl(
        'p',
        'nc-elite-trial-enemy-strip nc-num',
        `守阵精锐：${previewNames.join(' · ')}`,
      );
      downsideBox.appendChild(enemyStrip);
    }
    btn.appendChild(downsideBox);

    const acceptSummaryParts = [
      '[1] 迎战精锐试炼',
      resolvedTag,
      `试炼奖赏：${rewardHeadline}`,
      `试炼凶险：${modifierHeadline}`,
    ];
    if (previewNames.length > 0) {
      acceptSummaryParts.push(`守阵精锐：${previewNames.join('、')}`);
    }
    const acceptSummary = sanitizeControlChars(acceptSummaryParts.join('，'));
    btn.title = acceptSummary;
    safeSetAttr(btn, 'aria-label', acceptSummary);

    btn.appendChild(createEl('div', 'nc-elite-trial-cta nc-num', '按 [1] 或点击迎战试炼'));
    bindOptionClick(btn, 'accept');
    return btn;
  }

  function buildLeaveCard(): HTMLButtonElement {
    const btn = createEl('button', 'nc-elite-trial-option nc-elite-trial-option--leave');
    btn.type = 'button';
    if (btn.dataset) {
      btn.dataset.choice = 'leave';
    }
    btn.title = LEAVE_CARD_SUMMARY;
    safeSetAttr(btn, 'aria-label', LEAVE_CARD_SUMMARY);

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
        '暂不启战本座精锐试炼坛，稍后重返此格可按 [E] 再次迎战。',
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
    const validTrial = isTrialRecord(trial) ? trial : null;
    if (validTrial === null) {
      if (openState || lastRenderSignature !== null) {
        clearOptionListeners();
        safeClearChildren(optionsWrap);
      }
      if (adviceEl.textContent !== '') {
        adviceEl.textContent = '';
      }
      if (!adviceEl.hidden) {
        adviceEl.hidden = true;
      }
      openState = false;
      if (!backdrop.hidden) {
        backdrop.hidden = true;
      }
      lastRenderSignature = null;
      if (wasOpen) {
        restoreFocus();
      }
      return;
    }

    const safeFloor = Math.min(
      MAX_ELITE_TRIAL_FLOOR,
      safeInt(getOwnProp(validTrial, 'floor'), 1, MAX_ELITE_TRIAL_FLOOR),
    );
    const rawFloorHostility = getOwnProp(validTrial, 'floorHostility');
    const safeHostility =
      typeof rawFloorHostility === 'number' && Number.isFinite(rawFloorHostility)
        ? safeInt(rawFloorHostility, 0, MAX_ELITE_TRIAL_HOSTILITY)
        : null;
    const effectiveRewardKind = resolveEffectiveRewardKind(getOwnProp(validTrial, 'rewardKind'));
    const safeHasUnownedRelic = getOwnProp(validTrial, 'hasUnownedRelic');
    const isExhaustedRareRelic =
      effectiveRewardKind === 'rare_relic' && safeHasUnownedRelic === false;
    const previewNames = sanitizeEnemyPreviewNames(getOwnProp(validTrial, 'enemyPreviewNames'));
    const adviceText = resolveEliteTrialDecisionAdvice(validTrial);
    const signature = buildTrialSignature(
      validTrial,
      effectiveRewardKind,
      adviceText,
      safeFloor,
      safeHostility,
      previewNames,
      isExhaustedRareRelic,
    );

    if (!wasOpen && typeof document !== 'undefined') {
      const active: unknown = document.activeElement;
      previouslyFocused = isFocusableLike(active) ? active : null;
    }

    openState = true;
    if (backdrop.hidden) {
      backdrop.hidden = false;
    }

    if (signature === lastRenderSignature) {
      return;
    }
    lastRenderSignature = signature;

    const activeBeforeRender = typeof document !== 'undefined' ? document.activeElement : null;
    const prevFocusedIdx = currentOptionButtons.indexOf(activeBeforeRender as HTMLButtonElement);
    const hadFocusOnLeave = activeBeforeRender === leaveBtn;
    const activeWasInsideDialog = isInsideDialog(activeBeforeRender);
    const activeWasDisconnected =
      activeBeforeRender !== null &&
      (activeBeforeRender as FocusableLike).isConnected === false;

    const kindMeta = resolveKindMeta(getOwnProp(validTrial, 'kind') as EliteTrialKind);
    const rewardMeta = resolveRewardMeta(effectiveRewardKind);
    const hostilitySuffix = safeHostility !== null ? ` · 本层敌意 ${safeHostility}` : '';

    const resolvedTitle = sanitizeOptionalCopy(getOwnProp(validTrial, 'title')) || kindMeta.title;
    const resolvedSubtitle =
      sanitizeOptionalCopy(getOwnProp(validTrial, 'subtitle')) || DEFAULT_ELITE_TRIAL_SUBTITLE;
    const fallbackRewardBadge = isExhaustedRareRelic
      ? EXHAUSTED_RARE_RELIC_BADGE
      : rewardMeta.label;
    const resolvedRewardBadge =
      sanitizeOptionalCopy(getOwnProp(validTrial, 'rewardBadge')) || fallbackRewardBadge;
    const resolvedRuleSummary =
      sanitizeOptionalCopy(getOwnProp(validTrial, 'modifierHeadline')) || kindMeta.shortRule;

    titleEl.textContent = `第 ${safeFloor} 层 · 精锐试炼坛（${resolvedTitle}）`;
    subtitleEl.textContent = resolvedSubtitle;
    metaEl.textContent = `第 ${safeFloor} 层 · 奖赏品阶：${resolvedRewardBadge} · 试炼法则：${resolvedRuleSummary}${hostilitySuffix}`;
    if (adviceEl.textContent !== adviceText) {
      adviceEl.textContent = adviceText;
    }
    const shouldHideAdvice = adviceText.length === 0;
    if (adviceEl.hidden !== shouldHideAdvice) {
      adviceEl.hidden = shouldHideAdvice;
    }

    clearOptionListeners();
    safeClearChildren(optionsWrap);

    const acceptBtn = buildAcceptCard(
      validTrial,
      kindMeta,
      rewardMeta,
      previewNames,
      isExhaustedRareRelic,
    );
    const leaveCardBtn = buildLeaveCard();
    currentOptionButtons = [acceptBtn, leaveCardBtn];
    optionsWrap.appendChild(acceptBtn);
    optionsWrap.appendChild(leaveCardBtn);

    if (!wasOpen) {
      (currentOptionButtons[0] ?? leaveBtn).focus?.();
    } else if (
      !hadFocusOnLeave &&
      !hasHigherOpenDialog() &&
      (activeBeforeRender === null || activeWasDisconnected || activeWasInsideDialog)
    ) {
      const clampedIdx =
        prevFocusedIdx >= 0
          ? Math.min(prevFocusedIdx, Math.max(0, currentOptionButtons.length - 1))
          : 0;
      (currentOptionButtons[clampedIdx] ?? leaveBtn).focus?.();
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
    destroyed = true;
    openState = false;
    lastRenderSignature = null;
    clearOptionListeners();
    safeClearChildren(optionsWrap);
    if (adviceEl.textContent !== '') {
      adviceEl.textContent = '';
    }
    if (!adviceEl.hidden) {
      adviceEl.hidden = true;
    }
    if (!backdrop.hidden) {
      backdrop.hidden = true;
    }
    leaveBtn.removeEventListener?.('click', onLeaveClick);
    if (
      hasWindowListeners &&
      typeof window !== 'undefined' &&
      typeof window.removeEventListener === 'function'
    ) {
      window.removeEventListener('keydown', onWindowKeyDown, true);
    }
    safeRemoveNode(backdrop);
    if (wasOpen) {
      restoreFocus();
    }
  }

  return { root: backdrop, update, isOpen, destroy };
}
