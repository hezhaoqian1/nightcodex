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
}

export interface EliteTrialModalCallbacks {
  readonly onChoose: (choice: EliteTrialChoice) => void;
  readonly onUiSound?: (variant: 'focus' | 'confirm') => void;
}

export interface EliteTrialPartyMemberSummary {
  readonly name?: string;
  readonly hp?: number;
  readonly maxHp?: number;
}

export interface EliteTrialModalUpdateOptions {
  readonly party?: readonly EliteTrialPartyMemberSummary[];
}

export interface EliteTrialModalController {
  readonly root: HTMLElement;
  update(trial: EliteTrialModalView | null, options?: EliteTrialModalUpdateOptions): void;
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
    headline: '战中结契率 +15% · 胜出全队回血 +20% 且本层敌意 -15',
    detail: '高契符印加持整场试炼战（结契率 +15%），凯旋后存活全队额外回血 +20% 并令本层敌意 -15。',
  },
};

const DEFAULT_ELITE_TRIAL_SUBTITLE =
  '古坛试炼阵石犹炽，迎战双精锐强敌即可赢取厚赏，或暂离试炼坛整备后再行启战。';

const SIG_FIELD = '\u001f';
const SIG_RECORD = '\u001e';
const MAX_ELITE_TRIAL_ENEMY_PREVIEWS = 16;
const MAX_ELITE_TRIAL_PARTY_SUMMARY = 16;
const ELITE_TRIAL_CRITICAL_HP_PCT = 45;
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

const MAX_ELITE_TOKEN_SCAN_LEN = 65_536;
const MAX_ELITE_TOKEN_SPANS = 16;
const MAX_ELITE_COPY_LEN = 65_536;
const MAX_ELITE_TRIM_SCAN = 1024;

function isEliteWsCode(code: number): boolean {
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

function boundedEliteTrim(raw: unknown, maxLen = MAX_ELITE_COPY_LEN): string {
  if (typeof raw !== 'string' || raw.length === 0) return '';
  const scanLimit = Math.min(raw.length, MAX_ELITE_TRIM_SCAN);
  let start = 0;
  while (start < scanLimit && isEliteWsCode(raw.charCodeAt(start))) {
    start += 1;
  }
  if (start >= scanLimit) return '';
  let end = Math.min(raw.length, start + maxLen);
  while (end > start && isEliteWsCode(raw.charCodeAt(end - 1))) {
    end -= 1;
  }
  return end > start ? raw.slice(start, end) : '';
}

const ELITE_TRIAL_TOKEN_RE =
  /(?:[+-]\d{1,6}(?:\.\d{1,2})?%?|×\d{1,4}(?:\.\d{1,2})?|(?<!\d)\d{1,6}(?:选\d{1,3}|\/\d{1,6}|(?:\.\d{1,2})?(?:%|(?=\s{0,2}(?:点|层|次|回合|格|步|血|件|充能|只|名|枚)))))/g;

function populateEliteTrialText(targetEl: HTMLElement, text: unknown): void {
  const safeText = typeof text === 'string' ? text : '';
  if (safeText.length > MAX_ELITE_TOKEN_SCAN_LEN) {
    targetEl.textContent = safeText;
    return;
  }
  const appendElitePlain = (chunk: string): void => {
    if (chunk.length === 0) return;
    const skipClause = '（亦可跳过）。';
    const sIdx = chunk.indexOf(skipClause);
    if (sIdx >= 0) {
      if (sIdx > 0) {
        targetEl.appendChild(createEl('span', undefined, chunk.slice(0, sIdx)));
      }
      targetEl.appendChild(createEl('span', 'nc-nowrap', skipClause));
      const rest = chunk.slice(sIdx + skipClause.length);
      if (rest.length > 0) {
        targetEl.appendChild(createEl('span', undefined, rest));
      }
      return;
    }
    targetEl.appendChild(createEl('span', undefined, chunk));
  };
  ELITE_TRIAL_TOKEN_RE.lastIndex = 0;
  let lastIdx = 0;
  let matched = false;
  let matchCount = 0;
  let match: RegExpExecArray | null;
  while ((match = ELITE_TRIAL_TOKEN_RE.exec(safeText)) !== null) {
    if (matchCount >= MAX_ELITE_TOKEN_SPANS) {
      break;
    }
    matched = true;
    matchCount += 1;
    if (match.index > lastIdx) {
      appendElitePlain(safeText.slice(lastIdx, match.index));
    }
    targetEl.appendChild(createEl('span', 'nc-nowrap-token nc-num', match[0]));
    lastIdx = match.index + match[0].length;
  }
  if (!matched) {
    if (safeText.includes('（亦可跳过）。')) {
      appendElitePlain(safeText);
      return;
    }
    targetEl.textContent = safeText;
    return;
  }
  if (lastIdx < safeText.length) {
    appendElitePlain(safeText.slice(lastIdx));
  }
}

function safeInt(value: unknown, min = 0): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return min;
  }
  return Math.max(min, Math.round(value));
}

function sanitizeOptionalCopy(value: unknown): string {
  const bounded = boundedEliteTrim(value, MAX_ELITE_COPY_LEN);
  if (bounded.length === 0) {
    return '';
  }
  return bounded.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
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
  if (
    typeof rewardKind === 'string' &&
    Object.prototype.hasOwnProperty.call(ELITE_TRIAL_REWARD_META, rewardKind)
  ) {
    const matched = ELITE_TRIAL_REWARD_META[rewardKind];
    if (matched !== undefined) {
      return matched;
    }
  }
  return ELITE_TRIAL_REWARD_META.rare_relic;
}

function normalizeEliteTrial(raw: unknown): EliteTrialModalView | null {
  if (raw == null || !isSafeRecord(raw)) {
    return null;
  }
  const rawEliteTrialId = readPropStrict(raw, 'eliteTrialId');
  const rawFloor = readPropStrict(raw, 'floor');
  const rawKind = readPropStrict(raw, 'kind');
  const rawRewardKind = readPropStrict(raw, 'rewardKind');
  const rawTitle = readPropStrict(raw, 'title');
  const rawSubtitle = readPropStrict(raw, 'subtitle');
  const rawTag = readPropStrict(raw, 'tag');
  const rawRewardBadge = readPropStrict(raw, 'rewardBadge');
  const rawFloorHostility = readPropStrict(raw, 'floorHostility');
  const rawRewardHeadline = readPropStrict(raw, 'rewardHeadline');
  const rawRewardDetail = readPropStrict(raw, 'rewardDetail');
  const rawModifierHeadline = readPropStrict(raw, 'modifierHeadline');
  const rawModifierDetail = readPropStrict(raw, 'modifierDetail');
  const rawEnemyPreviewNames = readPropStrict(raw, 'enemyPreviewNames');

  if (
    rawEliteTrialId === SAFE_PROP_THREW ||
    rawFloor === SAFE_PROP_THREW ||
    rawKind === SAFE_PROP_THREW ||
    rawRewardKind === SAFE_PROP_THREW ||
    rawTitle === SAFE_PROP_THREW ||
    rawSubtitle === SAFE_PROP_THREW ||
    rawTag === SAFE_PROP_THREW ||
    rawRewardBadge === SAFE_PROP_THREW ||
    rawFloorHostility === SAFE_PROP_THREW ||
    rawRewardHeadline === SAFE_PROP_THREW ||
    rawRewardDetail === SAFE_PROP_THREW ||
    rawModifierHeadline === SAFE_PROP_THREW ||
    rawModifierDetail === SAFE_PROP_THREW ||
    rawEnemyPreviewNames === SAFE_PROP_THREW
  ) {
    return null;
  }

  const enemyPreviewNames: string[] = [];
  if (isSafeArray(rawEnemyPreviewNames)) {
    const limit = safeBoundedLength(rawEnemyPreviewNames, MAX_ELITE_TRIAL_ENEMY_PREVIEWS);
    for (let i = 0; i < limit; i += 1) {
      if (!safeHasIndex(rawEnemyPreviewNames, i)) {
        continue;
      }
      const rawName = readPropStrict(rawEnemyPreviewNames, String(i));
      if (rawName === SAFE_PROP_THREW) {
        continue;
      }
      const clean = sanitizeOptionalCopy(rawName);
      if (clean.length > 0) {
        enemyPreviewNames.push(clean);
      }
    }
  }

  const safeKind: EliteTrialKind =
    typeof rawKind === 'string' &&
    Object.prototype.hasOwnProperty.call(ELITE_TRIAL_KIND_META, rawKind)
      ? (rawKind as EliteTrialKind)
      : 'iron_gauntlet';
  const safeRewardKind: EliteTrialRewardKind =
    typeof rawRewardKind === 'string' &&
    Object.prototype.hasOwnProperty.call(ELITE_TRIAL_REWARD_META, rawRewardKind)
      ? (rawRewardKind as EliteTrialRewardKind)
      : 'rare_relic';

  return {
    eliteTrialId: sanitizeOptionalCopy(rawEliteTrialId),
    floor: safeInt(rawFloor, 1),
    kind: safeKind,
    rewardKind: safeRewardKind,
    title: sanitizeOptionalCopy(rawTitle),
    subtitle: sanitizeOptionalCopy(rawSubtitle),
    tag: sanitizeOptionalCopy(rawTag),
    rewardBadge: sanitizeOptionalCopy(rawRewardBadge),
    ...(typeof rawFloorHostility === 'number' && Number.isFinite(rawFloorHostility)
      ? { floorHostility: rawFloorHostility }
      : {}),
    rewardHeadline: sanitizeOptionalCopy(rawRewardHeadline),
    rewardDetail: sanitizeOptionalCopy(rawRewardDetail),
    modifierHeadline: sanitizeOptionalCopy(rawModifierHeadline),
    modifierDetail: sanitizeOptionalCopy(rawModifierDetail),
    enemyPreviewNames,
  };
}

function resolveEliteTrialPartyWarning(options: unknown): string | null {
  if (!isSafeRecord(options)) {
    return null;
  }
  const rawParty = readPropStrict(options, 'party');
  if (rawParty === SAFE_PROP_THREW || !isSafeArray(rawParty)) {
    return null;
  }
  const limit = safeBoundedLength(rawParty, MAX_ELITE_TRIAL_PARTY_SUMMARY);
  let faintedCount = 0;
  let criticalCount = 0;
  let lowestAlivePct = 100;
  for (let i = 0; i < limit; i += 1) {
    if (!safeHasIndex(rawParty, i)) {
      continue;
    }
    const rawUnit = readPropStrict(rawParty, String(i));
    if (rawUnit === SAFE_PROP_THREW || !isSafeRecord(rawUnit)) {
      continue;
    }
    const rawHp = readPropStrict(rawUnit, 'hp');
    const rawMaxHp = readPropStrict(rawUnit, 'maxHp');
    if (rawHp === SAFE_PROP_THREW || rawMaxHp === SAFE_PROP_THREW) {
      continue;
    }
    if (
      typeof rawHp !== 'number' ||
      !Number.isFinite(rawHp) ||
      typeof rawMaxHp !== 'number' ||
      !Number.isFinite(rawMaxHp) ||
      rawMaxHp <= 0
    ) {
      continue;
    }
    const hp = Math.max(0, Math.floor(rawHp));
    const maxHp = Math.max(1, Math.floor(rawMaxHp));
    if (hp <= 0) {
      faintedCount += 1;
    } else {
      const pct = Math.max(1, Math.min(100, Math.round((hp * 100) / maxHp)));
      if (pct <= ELITE_TRIAL_CRITICAL_HP_PCT) {
        criticalCount += 1;
        if (pct < lowestAlivePct) {
          lowestAlivePct = pct;
        }
      }
    }
  }
  if (faintedCount > 0 && criticalCount > 0) {
    return `⚠ 队列告急：${faintedCount} 兽力竭 · ${criticalCount} 兽残血（最低 ${lowestAlivePct}%），本战不可撤退，建议先按 [2] 暂离整备`;
  }
  if (faintedCount > 0) {
    return `⚠ 队列告急：${faintedCount} 兽已力竭，本战不可撤退，建议先按 [2] 暂离整备`;
  }
  if (criticalCount > 0) {
    return `⚠ 气血告急：${criticalCount} 兽气血偏低（最低 ${lowestAlivePct}%），本战不可撤退，请慎选迎战`;
  }
  return null;
}

function buildTrialSignature(
  trial: EliteTrialModalView,
  partyWarningText: string | null = null,
): string {
  const names = isSafeArray(trial.enemyPreviewNames) ? trial.enemyPreviewNames : [];
  const limit = safeBoundedLength(names, MAX_ELITE_TRIAL_ENEMY_PREVIEWS);
  const parts: string[] = [
    sanitizeOptionalCopy(trial.eliteTrialId),
    String(safeInt(trial.floor, 1)),
    sanitizeOptionalCopy(trial.kind),
    sanitizeOptionalCopy(trial.rewardKind),
    sanitizeOptionalCopy(trial.title),
    sanitizeOptionalCopy(trial.subtitle),
    sanitizeOptionalCopy(trial.tag),
    sanitizeOptionalCopy(trial.rewardBadge),
    trial.floorHostility !== undefined && Number.isFinite(trial.floorHostility)
      ? String(Math.round(trial.floorHostility))
      : '',
    sanitizeOptionalCopy(trial.rewardHeadline),
    sanitizeOptionalCopy(trial.rewardDetail),
    sanitizeOptionalCopy(trial.modifierHeadline),
    sanitizeOptionalCopy(trial.modifierDetail),
    partyWarningText ?? '',
    String(limit),
  ];
  for (let i = 0; i < limit; i += 1) {
    if (!safeHasIndex(names, i)) {
      continue;
    }
    const name = sanitizeOptionalCopy(names[i]);
    if (name.length > 0) {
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

  const backdrop = createEl('div', 'nc-elite-trial-backdrop');
  backdrop.hidden = true;

  const titleId = `nc-elite-trial-title-${nextEliteTrialModalTitleId++}`;
  const dialog = createEl('section', 'nc-elite-trial-card nc-panel-frame');
  dialog.setAttribute('role', 'dialog');
  dialog.setAttribute('aria-modal', 'true');
  dialog.setAttribute('aria-labelledby', titleId);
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

  dialog.appendChild(eyebrowEl);
  dialog.appendChild(titleEl);
  dialog.appendChild(subtitleEl);
  dialog.appendChild(metaEl);

  const optionsWrap = createEl('div', 'nc-elite-trial-options');
  dialog.appendChild(optionsWrap);

  const leaveBtn = createEl(
    'button',
    'nc-btn nc-elite-trial-leave-btn',
    '[0] / [S] / [Esc] 暂离试炼坛（保留未启，稍后可回）',
  );
  leaveBtn.type = 'button';
  leaveBtn.title = '与 [2] 暂离保留等效：保留本座精锐试炼坛，稍后可返';
  dialog.appendChild(leaveBtn);

  backdrop.appendChild(dialog);

  const callEliteCb = <K extends keyof EliteTrialModalCallbacks>(
    key: K,
    ...args: Parameters<NonNullable<EliteTrialModalCallbacks[K]>>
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

  const invokeChoice = (choice: EliteTrialChoice): void => {
    if (destroyed || !openState) {
      return;
    }
    callEliteCb('onChoose', choice);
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
        callEliteCb('onUiSound', 'focus');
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
          callEliteCb('onUiSound', 'focus');
        }
      }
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

  function bindOptionClick(
    btn: HTMLButtonElement,
    choice: EliteTrialChoice,
    cleanupSink: (() => void)[],
  ): void {
    const handleClick = (): void => {
      if (destroyed || !openState) {
        return;
      }
      btn.blur?.();
      invokeChoice(choice);
    };
    btn.addEventListener('click', handleClick);
    cleanupSink.push(() => {
      btn.removeEventListener?.('click', handleClick);
    });
  }

  function buildAcceptCard(
    trial: EliteTrialModalView,
    kindMeta: EliteTrialKindMeta,
    rewardMeta: EliteTrialRewardMeta,
    partyWarningText: string | null,
    cleanupSink: (() => void)[],
  ): HTMLButtonElement {
    const btn = createEl('button', 'nc-elite-trial-option nc-elite-trial-option--accept');
    btn.type = 'button';
    setDatasetValue(btn, 'choice', 'accept');

    const resolvedTag = sanitizeOptionalCopy(trial.tag) || kindMeta.tag;
    const head = createEl('div', 'nc-elite-trial-option-head');
    head.appendChild(createEl('span', 'nc-elite-trial-option-key nc-num', '[1]'));
    head.appendChild(createEl('span', 'nc-elite-trial-option-tag', resolvedTag));
    btn.appendChild(head);

    btn.appendChild(createEl('div', 'nc-elite-trial-option-name', '迎战精锐试炼'));

    const rewardHeadline = sanitizeOptionalCopy(trial.rewardHeadline) || rewardMeta.headline;
    const rewardDetail = sanitizeOptionalCopy(trial.rewardDetail) || rewardMeta.detail;

    const upsideBox = createEl('div', 'nc-elite-trial-upside');
    upsideBox.appendChild(
      createEl(
        'span',
        'nc-elite-trial-section-label nc-elite-trial-section-label--upside',
        '▲ 试炼奖赏',
      ),
    );
    const rewardHeadEl = createEl('p', 'nc-elite-trial-reward-headline');
    populateEliteTrialText(rewardHeadEl, rewardHeadline);
    upsideBox.appendChild(rewardHeadEl);
    const rewardDetailEl = createEl('p', 'nc-elite-trial-reward-detail');
    populateEliteTrialText(rewardDetailEl, rewardDetail);
    upsideBox.appendChild(rewardDetailEl);
    btn.appendChild(upsideBox);

    const modifierHeadline = sanitizeOptionalCopy(trial.modifierHeadline) || kindMeta.modifierHeadline;
    const modifierDetail = sanitizeOptionalCopy(trial.modifierDetail) || kindMeta.modifierDetail;

    const downsideBox = createEl('div', 'nc-elite-trial-downside');
    downsideBox.appendChild(
      createEl(
        'span',
        'nc-elite-trial-section-label nc-elite-trial-section-label--downside',
        '▼ 试炼凶险',
      ),
    );
    const modHeadEl = createEl('p', 'nc-elite-trial-modifier-headline');
    populateEliteTrialText(modHeadEl, modifierHeadline);
    downsideBox.appendChild(modHeadEl);
    const modDetailEl = createEl('p', 'nc-elite-trial-modifier-detail');
    populateEliteTrialText(modDetailEl, modifierDetail);
    downsideBox.appendChild(modDetailEl);

    if (partyWarningText !== null) {
      const warnEl = createEl('p', 'nc-elite-trial-party-warning nc-num', partyWarningText);
      warnEl.setAttribute('role', 'status');
      downsideBox.appendChild(warnEl);
    }

    const previewNames: string[] = [];
    if (isSafeArray(trial.enemyPreviewNames)) {
      const limit = safeBoundedLength(trial.enemyPreviewNames, MAX_ELITE_TRIAL_ENEMY_PREVIEWS);
      for (let i = 0; i < limit; i += 1) {
        if (!safeHasIndex(trial.enemyPreviewNames, i)) {
          continue;
        }
        const clean = sanitizeOptionalCopy(trial.enemyPreviewNames[i]);
        if (clean.length > 0) {
          previewNames.push(clean);
        }
      }
    }
    if (previewNames.length > 0) {
      const enemyStrip = createEl(
        'p',
        'nc-elite-trial-enemy-strip nc-num',
        `守阵精锐：${previewNames.join(' · ')}`,
      );
      downsideBox.appendChild(enemyStrip);
    }
    btn.appendChild(downsideBox);

    btn.appendChild(createEl('div', 'nc-elite-trial-cta nc-num', '按 [1] 或点击迎战试炼'));
    bindOptionClick(btn, 'accept', cleanupSink);
    return btn;
  }

  function buildLeaveCard(cleanupSink: (() => void)[]): HTMLButtonElement {
    const btn = createEl('button', 'nc-elite-trial-option nc-elite-trial-option--leave');
    btn.type = 'button';
    setDatasetValue(btn, 'choice', 'leave');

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
    const leaveDetailEl = createEl('p', 'nc-elite-trial-reward-detail');
    leaveDetailEl.appendChild(
      createEl(
        'span',
        undefined,
        '不触发精锐试炼战，保持当前队伍气血与状态继续探图。本座试炼坛印记长留小地图，且不惊动附近游荡异兽、',
      ),
    );
    leaveDetailEl.appendChild(createEl('span', 'nc-nowrap', '不增本层敌意。'));
    upsideBox.appendChild(leaveDetailEl);
    btn.appendChild(upsideBox);

    const downsideBox = createEl('div', 'nc-elite-trial-downside nc-elite-trial-downside--leave');
    downsideBox.appendChild(
      createEl(
        'span',
        'nc-elite-trial-section-label nc-elite-trial-section-label--tradeoff',
        '▼ 权衡',
      ),
    );
    const leaveModifierDetailEl = createEl('p', 'nc-elite-trial-modifier-detail');
    leaveModifierDetailEl.appendChild(
      createEl('span', undefined, '暂缓本场试炼（与底部 [0]/[S]/[Esc] 等效），重返此格按 [E] '),
    );
    leaveModifierDetailEl.appendChild(createEl('span', 'nc-nowrap', '即可启战。'));
    downsideBox.appendChild(leaveModifierDetailEl);
    downsideBox.appendChild(
      createEl(
        'p',
        'nc-elite-trial-leave-note',
        '可先寻得憩息火盆、遗物祭坛（古坛）或藏器宝库整备全队战力，再折返夺取试炼厚赏。',
      ),
    );
    btn.appendChild(downsideBox);

    btn.appendChild(createEl('div', 'nc-elite-trial-cta nc-num', '按 [2] 或点击暂离保留'));
    bindOptionClick(btn, 'leave', cleanupSink);
    return btn;
  }

  function update(
    trial: EliteTrialModalView | null,
    options?: EliteTrialModalUpdateOptions,
  ): void {
    if (destroyed) {
      return;
    }
    const wasOpen = openState;
    const safeTrial = trial == null ? null : normalizeEliteTrial(trial);
    if (safeTrial == null) {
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

    const partyWarningText = resolveEliteTrialPartyWarning(options);
    const signature = buildTrialSignature(safeTrial, partyWarningText);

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

    const kindMeta = resolveKindMeta(safeTrial.kind);
    const rewardMeta = resolveRewardMeta(safeTrial.rewardKind);
    const safeFloor = safeInt(safeTrial.floor, 1);
    const hostilitySuffix =
      safeTrial.floorHostility !== undefined && Number.isFinite(safeTrial.floorHostility)
        ? ` · 本层敌意 ${safeInt(safeTrial.floorHostility, 0)}`
        : '';

    const resolvedTitle = sanitizeOptionalCopy(safeTrial.title) || kindMeta.title;
    const resolvedSubtitle = sanitizeOptionalCopy(safeTrial.subtitle) || DEFAULT_ELITE_TRIAL_SUBTITLE;
    const resolvedRewardBadge = sanitizeOptionalCopy(safeTrial.rewardBadge) || rewardMeta.label;
    const resolvedRuleSummary = sanitizeOptionalCopy(safeTrial.modifierHeadline) || kindMeta.shortRule;

    const nextCleanups: (() => void)[] = [];
    let clearedPreviousListeners = false;
    try {
      const acceptBtn = buildAcceptCard(safeTrial, kindMeta, rewardMeta, partyWarningText, nextCleanups);
      const leaveCardBtn = buildLeaveCard(nextCleanups);

      const nextButtons = [acceptBtn, leaveCardBtn];
      const nextTitle = `第 ${safeFloor} 层 · 精锐试炼坛（${resolvedTitle}）`;
      const nextMeta = `第 ${safeFloor} 层 · 奖赏品阶：${resolvedRewardBadge} · 试炼法则：${resolvedRuleSummary}${hostilitySuffix}`;

      clearedPreviousListeners = true;
      clearOptionListeners();
      titleEl.textContent = nextTitle;
      subtitleEl.textContent = resolvedSubtitle;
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
      const higherOpen = wasOpen && hasHigherOpenDialog(true);
      shouldRestore = wasOpen && !higherOpen ? canRestorePreviousFocusBeforeClose() : false;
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

  return { root: backdrop, update, isOpen, destroy };
}
