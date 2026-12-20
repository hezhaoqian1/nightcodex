import type {
  ActiveRelicSynergy,
  ContentPack,
  EliteTrialChoice,
  EliteTrialKind,
  EliteTrialRewardKind,
  RelicInstance,
  RelicSynergyTag,
  RelicSynergyTier,
  RunState,
} from '../sim/index';

export interface EliteTrialAndSynergyOverlayCallbacks {
  readonly onChooseEliteTrial: (choice: EliteTrialChoice) => void;
  readonly isBlockedByOtherModal?: () => boolean;
}

export interface EliteTrialAndSynergyOverlayController {
  update(state: RunState | null, content: ContentPack | undefined, hidden: boolean): void;
  isEliteTrialOpen(): boolean;
  destroy(): void;
}

const SYNERGY_TAG_ORDER: readonly RelicSynergyTag[] = [
  'corrode',
  'ember',
  'echo',
  'seal',
  'bond',
  'breaker',
  'sustain',
  'burst',
];

const SYNERGY_TAG_SET: ReadonlySet<string> = new Set<string>(SYNERGY_TAG_ORDER);
const MAX_VISIBLE_SYNERGY_CHIPS = 4;
const MAX_CONTENT_RELICS_SCAN = 2048;
const MAX_OWNED_RELICS_SCAN = 512;
const MAX_SYNERGY_TAGS_SCAN = 32;
const MAX_ELITE_TRIALS_SCAN = 64;

function isSafeArray(value: unknown): value is readonly unknown[] {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  try {
    return Array.isArray(value);
  } catch {
    return false;
  }
}

function safeReadProp(obj: unknown, key: string): unknown {
  if (typeof obj !== 'object' || obj === null) {
    return undefined;
  }
  try {
    return (obj as Record<string, unknown>)[key];
  } catch {
    return undefined;
  }
}

function safeArrayScanLimit(arr: readonly unknown[], cap: number): number {
  try {
    const rawLen = arr.length;
    if (typeof rawLen !== 'number' || !Number.isFinite(rawLen) || rawLen <= 0) {
      return 0;
    }
    return Math.min(Math.floor(rawLen), cap);
  } catch {
    return 0;
  }
}

function safeReadArrayElement(arr: readonly unknown[], index: number): unknown {
  try {
    if (!Object.prototype.hasOwnProperty.call(arr, index)) {
      return undefined;
    }
    return arr[index];
  } catch {
    return undefined;
  }
}

function detachNodeSafely(
  node: HTMLElement | null | undefined,
  fallbackContainer?: HTMLElement | null,
): void {
  if (node == null) {
    return;
  }
  let removed = false;
  try {
    const removeFn = (node as { readonly remove?: () => void }).remove;
    if (typeof removeFn === 'function') {
      removeFn.call(node);
      const parentAfter: unknown = (node as { readonly parentNode?: unknown }).parentNode;
      removed = parentAfter === null || parentAfter === undefined;
    }
  } catch {
    // Fall through to parentNode / fallbackContainer removeChild.
  }
  if (!removed) {
    let parent: unknown = null;
    try {
      parent = (node as { readonly parentNode?: unknown }).parentNode ?? null;
    } catch {
      parent = null;
    }
    const targetParent = (parent ?? fallbackContainer ?? null) as {
      readonly removeChild?: (child: Node) => unknown;
    } | null;
    if (targetParent !== null) {
      try {
        if (typeof targetParent.removeChild === 'function') {
          targetParent.removeChild(node);
        }
      } catch {
        // Ignore restricted DOM teardown errors.
      }
    }
  }
}

interface TrialKindCopy {
  readonly title: string;
  readonly subtitle: string;
  readonly modifierLine: string;
  readonly accentColor: string;
}

const TRIAL_KIND_COPY: Readonly<Record<EliteTrialKind, TrialKindCopy>> = {
  iron_gauntlet: {
    title: '铁壁试炼',
    subtitle: '精锐试炼坛 · 重盾压阵',
    modifierLine: '试炼双敌开场全员额外获得护盾 +6，迎战后不可撤退。',
    accentColor: '#e5b869',
  },
  ember_crucible: {
    title: '烬火熔炉',
    subtitle: '精锐试炼坛 · 烈攻增伤',
    modifierLine: '试炼双敌全员攻击与技能威力 +10%，迎战后不可撤退。',
    accentColor: '#f08a5d',
  },
  echo_duel: {
    title: '回声对决',
    subtitle: '精锐试炼坛 · 疾速蓄能',
    modifierLine: '试炼双敌全员速度 +2 且开场起始充能 +2，迎战后不可撤退。',
    accentColor: '#7bc6d8',
  },
};

interface RewardKindCopy {
  readonly badge: string;
  readonly summary: string;
}

const REWARD_KIND_COPY: Readonly<Record<EliteTrialRewardKind, RewardKindCopy>> = {
  rare_relic: {
    badge: '胜出赏赐 · 稀有遗物择遗',
    summary: '击败试炼双敌后，优先呈献稀有品质遗物择一纳入行囊。',
  },
  high_bond_sigil: {
    badge: '胜出赏赐 · 高契印记',
    summary: '试炼战全程结契率 +15%；得胜后全队回血 20% 并平息本层敌意 15 点。',
  },
};

interface SynergyTagCopy {
  readonly label: string;
  readonly tier1Effect: string;
  readonly tier2Effect: string;
  readonly color: string;
}

const SYNERGY_TAG_COPY: Readonly<Record<RelicSynergyTag, SynergyTagCopy>> = {
  corrode: {
    label: '蚀渊',
    tier1Effect: '引爆+8%',
    tier2Effect: '引爆+15% 攻+4%',
    color: '#6ad1b8',
  },
  ember: {
    label: '残薪',
    tier1Effect: '攻+6% 燃血-15%',
    tier2Effect: '攻+12% 燃血-25%',
    color: '#f08a5d',
  },
  echo: {
    label: '幽鸣',
    tier1Effect: '回响+8% 始能+1',
    tier2Effect: '回响+15% 余震+15% 始能+1',
    color: '#7bc6d8',
  },
  seal: {
    label: '刻印',
    tier1Effect: '始盾+5 减伤5%',
    tier2Effect: '始盾+10 减伤10%',
    color: '#e5b869',
  },
  bond: {
    label: '灵契',
    tier1Effect: '结契+7%',
    tier2Effect: '结契+14% 始敌意-8',
    color: '#d9a4ff',
  },
  breaker: {
    label: '破盾',
    tier1Effect: '破盾+1弱 攻+4%',
    tier2Effect: '破盾+2弱 攻+9%',
    color: '#f2c97d',
  },
  sustain: {
    label: '续命',
    tier1Effect: '层愈+8% 吸+2%',
    tier2Effect: '层愈+15% 吸+4%',
    color: '#88d88a',
  },
  burst: {
    label: '迸发',
    tier1Effect: '攻+7% 始能+1',
    tier2Effect: '攻+13% 引爆+5% 始能+1',
    color: '#f59595',
  },
};

function collectSynergiesFromRelicIds(
  seenRelicIds: ReadonlySet<string>,
  content?: ContentPack | null,
): readonly ActiveRelicSynergy[] {
  if (seenRelicIds.size < 2) {
    return [];
  }
  const contentRelics = safeReadProp(content, 'relics');
  if (!isSafeArray(contentRelics)) {
    return [];
  }
  const contentLimit = safeArrayScanLimit(contentRelics, MAX_CONTENT_RELICS_SCAN);
  if (contentLimit === 0) {
    return [];
  }

  const counts: Record<RelicSynergyTag, number> = {
    corrode: 0,
    ember: 0,
    echo: 0,
    seal: 0,
    bond: 0,
    breaker: 0,
    sustain: 0,
    burst: 0,
  };

  const matchedIds = new Set<string>();
  for (let i = 0; i < contentLimit; i += 1) {
    const def = safeReadArrayElement(contentRelics, i);
    if (typeof def !== 'object' || def === null) {
      continue;
    }
    const id = safeReadProp(def, 'id');
    if (typeof id !== 'string' || id.length === 0 || !seenRelicIds.has(id) || matchedIds.has(id)) {
      continue;
    }
    matchedIds.add(id);

    const rawTags = safeReadProp(def, 'synergyTags');
    if (isSafeArray(rawTags)) {
      const tagLimit = safeArrayScanLimit(rawTags, MAX_SYNERGY_TAGS_SCAN);
      const seenTagsOnRelic = new Set<string>();
      for (let j = 0; j < tagLimit; j += 1) {
        const rawTag = safeReadArrayElement(rawTags, j);
        if (
          typeof rawTag !== 'string' ||
          !SYNERGY_TAG_SET.has(rawTag) ||
          seenTagsOnRelic.has(rawTag)
        ) {
          continue;
        }
        seenTagsOnRelic.add(rawTag);
        counts[rawTag as RelicSynergyTag] += 1;
      }
    }
    if (matchedIds.size === seenRelicIds.size) {
      break;
    }
  }

  const activeTiers: ActiveRelicSynergy[] = [];
  for (let i = 0; i < SYNERGY_TAG_ORDER.length; i += 1) {
    const tag = SYNERGY_TAG_ORDER[i]!;
    const count = counts[tag];
    if (count < 2) {
      continue;
    }
    const activeTier: RelicSynergyTier = count >= 3 ? 2 : 1;
    activeTiers.push({
      tag,
      count,
      activeTier,
      nextThreshold: activeTier === 1 ? 3 : null,
    });
  }
  return activeTiers;
}

/**
 * Pure read-only display projection of active 2-piece / 3-piece relic synergies.
 * Mirrors sim tag-counting rules strictly via `src/sim/index` public types without deep-importing `src/sim/*`.
 */
export function collectActiveRelicSynergies(
  relics: readonly RelicInstance[],
  content?: ContentPack | null,
): readonly ActiveRelicSynergy[] {
  if (!isSafeArray(relics)) {
    return [];
  }
  const ownedLimit = safeArrayScanLimit(relics, MAX_OWNED_RELICS_SCAN);
  if (ownedLimit < 2) {
    return [];
  }

  const seenRelicIds = new Set<string>();
  for (let i = 0; i < ownedLimit; i += 1) {
    const relic = safeReadArrayElement(relics, i);
    if (typeof relic !== 'object' || relic === null) {
      continue;
    }
    if (safeReadProp(relic, 'active') !== true) {
      continue;
    }
    const relicId = safeReadProp(relic, 'id');
    if (typeof relicId !== 'string' || relicId.length === 0 || seenRelicIds.has(relicId)) {
      continue;
    }
    seenRelicIds.add(relicId);
  }
  return collectSynergiesFromRelicIds(seenRelicIds, content);
}

function resolveTrialKindCopy(kind: string): TrialKindCopy {
  if (typeof kind === 'string' && Object.prototype.hasOwnProperty.call(TRIAL_KIND_COPY, kind)) {
    return TRIAL_KIND_COPY[kind as EliteTrialKind];
  }
  return TRIAL_KIND_COPY.iron_gauntlet;
}

function resolveRewardKindCopy(rewardKind: string): RewardKindCopy {
  if (
    typeof rewardKind === 'string' &&
    Object.prototype.hasOwnProperty.call(REWARD_KIND_COPY, rewardKind)
  ) {
    return REWARD_KIND_COPY[rewardKind as EliteTrialRewardKind];
  }
  return REWARD_KIND_COPY.rare_relic;
}

function resolveSynergyTagCopy(tag: string): SynergyTagCopy | null {
  if (typeof tag === 'string' && Object.prototype.hasOwnProperty.call(SYNERGY_TAG_COPY, tag)) {
    return SYNERGY_TAG_COPY[tag as RelicSynergyTag];
  }
  return null;
}

interface ResolvedEliteTrialSnapshot {
  readonly id: string;
  readonly kind: string;
  readonly rewardKind: string;
}

function resolvePendingEliteTrialNode(
  state: RunState | null | undefined,
  rawPhase: unknown,
): ResolvedEliteTrialSnapshot | null {
  if (
    state == null ||
    rawPhase !== 'explore' ||
    safeReadProp(state, 'eliteTrialMode') !== true
  ) {
    return null;
  }
  const rawPendingId = safeReadProp(state, 'pendingEliteTrialId');
  if (typeof rawPendingId !== 'string') {
    return null;
  }
  const id = rawPendingId.trim();
  if (id.length === 0) {
    return null;
  }
  const dungeon = safeReadProp(state, 'dungeon');
  const eliteTrials = safeReadProp(dungeon, 'eliteTrials');
  if (!isSafeArray(eliteTrials)) {
    return null;
  }
  const limit = safeArrayScanLimit(eliteTrials, MAX_ELITE_TRIALS_SCAN);
  for (let i = 0; i < limit; i += 1) {
    const node = safeReadArrayElement(eliteTrials, i);
    if (
      typeof node === 'object' &&
      node !== null &&
      safeReadProp(node, 'id') === id &&
      safeReadProp(node, 'resolved') !== true
    ) {
      const rawKind = safeReadProp(node, 'kind');
      const rawRewardKind = safeReadProp(node, 'rewardKind');
      return {
        id,
        kind: typeof rawKind === 'string' ? rawKind : 'iron_gauntlet',
        rewardKind: typeof rawRewardKind === 'string' ? rawRewardKind : 'rare_relic',
      };
    }
  }
  return null;
}

interface OwnedRelicSynergySnapshot {
  readonly sig: string;
  readonly seenRelicIds: ReadonlySet<string> | null;
}

const EMPTY_RELIC_SYNERGY_SNAPSHOT: OwnedRelicSynergySnapshot = Object.freeze({
  sig: '',
  seenRelicIds: null,
});

function extractOwnedRelicSynergySnapshot(
  state: RunState | null | undefined,
  content: ContentPack | null | undefined,
  hidden: boolean,
  rawPhase: unknown,
): OwnedRelicSynergySnapshot {
  if (hidden || state == null || content == null) {
    return EMPTY_RELIC_SYNERGY_SNAPSHOT;
  }
  if (safeReadProp(state, 'relicSynergyMode') !== true) {
    return EMPTY_RELIC_SYNERGY_SNAPSHOT;
  }
  if (typeof rawPhase !== 'string' || rawPhase === 'gameover' || rawPhase === 'victory') {
    return EMPTY_RELIC_SYNERGY_SNAPSHOT;
  }
  const relics = safeReadProp(state, 'relics');
  if (!isSafeArray(relics)) {
    return EMPTY_RELIC_SYNERGY_SNAPSHOT;
  }
  const limit = safeArrayScanLimit(relics, MAX_OWNED_RELICS_SCAN);
  if (limit < 2) {
    return EMPTY_RELIC_SYNERGY_SNAPSHOT;
  }
  let sig = `${rawPhase}:`;
  const seenRelicIds = new Set<string>();
  for (let i = 0; i < limit; i += 1) {
    const r = safeReadArrayElement(relics, i);
    if (typeof r !== 'object' || r === null) {
      continue;
    }
    if (safeReadProp(r, 'active') !== true) {
      continue;
    }
    const id = safeReadProp(r, 'id');
    if (typeof id === 'string') {
      sig += `${id},`;
      if (id.length > 0 && !seenRelicIds.has(id)) {
        seenRelicIds.add(id);
      }
    }
  }
  return { sig, seenRelicIds };
}

function formatSynergyChipText(
  entry: ActiveRelicSynergy,
): { readonly text: string; readonly color: string } | null {
  const copy = resolveSynergyTagCopy(entry.tag);
  if (copy === null) {
    return null;
  }
  const effect = entry.activeTier >= 2 ? copy.tier2Effect : copy.tier1Effect;
  const tierBadge = entry.activeTier >= 2 ? '极鸣' : '共鸣';
  return {
    text: `${copy.label}${tierBadge}×${entry.count} (${effect})`,
    color: copy.color,
  };
}

const FOCUS_NO_SCROLL_OPTIONS: FocusOptions = Object.freeze({ preventScroll: true });

interface FocusableLike {
  focus?: (options?: FocusOptions) => void;
  readonly isConnected?: boolean;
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

function isDocumentRootElement(
  value: unknown,
  ownerDoc?: { readonly body?: unknown; readonly documentElement?: unknown } | null,
): boolean {
  if (value === null || value === undefined) {
    return false;
  }
  try {
    const docRef = ownerDoc ?? (typeof document !== 'undefined' ? document : null);
    if (docRef === null) {
      return false;
    }
    return (
      (docRef.body != null && value === docRef.body) ||
      (docRef.documentElement != null && value === docRef.documentElement)
    );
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
  if (typeof root.contains === 'function') {
    try {
      return root.contains(target as Node);
    } catch {
      // Minimal headless stubs or cross-realm targets may not inherit DOM Node; fall back to parentNode traversal.
    }
  }
  let cur: unknown = safeReadProp(target, 'parentNode') ?? null;
  let depth = 0;
  while (cur !== null && cur !== undefined && depth < 64) {
    if (cur === root) {
      return true;
    }
    cur = safeReadProp(cur, 'parentNode') ?? null;
    depth += 1;
  }
  return false;
}

function safeReadActiveElement(
  ownerDoc: { readonly activeElement?: unknown } | null | undefined,
): unknown {
  if (ownerDoc == null) {
    return null;
  }
  try {
    return ownerDoc.activeElement ?? null;
  } catch {
    return null;
  }
}

function captureShouldRestoreFocusBeforeCloseHelper(
  ownerDoc: { readonly activeElement?: unknown; readonly body?: unknown; readonly documentElement?: unknown },
  backdrop: HTMLElement,
): boolean {
  const active = safeReadActiveElement(ownerDoc);
  return active === null || isDocumentRootElement(active, ownerDoc) || isNodeInside(backdrop, active);
}

function focusElementSafely(
  target: unknown,
  ownerDoc?: { readonly activeElement?: unknown } | null,
): boolean {
  if (!isFocusableLike(target)) {
    return false;
  }
  try {
    if (typeof target.focus !== 'function' || target.isConnected === false) {
      return false;
    }
    const docRef = ownerDoc ?? (typeof document !== 'undefined' ? document : null);
    if (docRef !== null && docRef.activeElement === target) {
      return false;
    }
  } catch {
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

export function mountEliteTrialAndSynergyOverlay(
  container: HTMLElement,
  callbacks: EliteTrialAndSynergyOverlayCallbacks,
): EliteTrialAndSynergyOverlayController {
  let doc: Document | null = null;
  let win: Window | null = null;
  let hasCreateElement = false;
  try {
    doc = container?.ownerDocument ?? (typeof document !== 'undefined' ? document : null);
    win = doc?.defaultView ?? (typeof window !== 'undefined' ? window : null);
    hasCreateElement = doc !== null && typeof doc.createElement === 'function';
  } catch {
    doc = null;
    win = null;
    hasCreateElement = false;
  }
  if (container == null || doc === null || !hasCreateElement) {
    return {
      update: () => {},
      isEliteTrialOpen: () => false,
      destroy: () => {},
    };
  }

  // 1. Elite Trial Modal DOM (mounted hidden with backdrop.hidden = true until pendingEliteTrialId is active)
  const backdrop = doc.createElement('div');
  backdrop.className = 'nc-elite-trial-backdrop';
  backdrop.hidden = true;
  backdrop.setAttribute('role', 'dialog');
  backdrop.setAttribute('aria-modal', 'true');
  backdrop.setAttribute('aria-label', '精锐试炼坛');
  backdrop.setAttribute('data-elite-trial-modal', 'closed');
  backdrop.style.cssText =
    'position:fixed;inset:0;z-index:48;display:none;align-items:center;justify-content:center;' +
    'background:rgba(9,11,18,0.74);padding:16px;box-sizing:border-box;pointer-events:auto;';

  const card = doc.createElement('div');
  card.className = 'nc-elite-trial-card';
  card.style.cssText =
    'width:min(560px,92vw);background:#151824;border:1.5px solid #d4a65a;border-radius:10px;' +
    'box-shadow:0 14px 40px rgba(0,0,0,0.68);padding:20px 22px;color:#edf0f7;' +
    'font-family:"Noto Sans SC","Microsoft YaHei",sans-serif;box-sizing:border-box;';

  const kicker = doc.createElement('div');
  kicker.className = 'nc-elite-trial-kicker';
  kicker.style.cssText =
    'display:inline-block;padding:3px 10px;border-radius:999px;border:1px solid rgba(229,184,105,0.55);' +
    'background:rgba(229,184,105,0.12);color:#f4d38a;font-size:12px;font-weight:600;letter-spacing:0.06em;';

  const titleEl = doc.createElement('h2');
  titleEl.className = 'nc-elite-trial-title';
  titleEl.style.cssText =
    'margin:10px 0 6px 0;font-size:22px;line-height:1.3;color:#f7e4b5;font-weight:700;';

  const modEl = doc.createElement('p');
  modEl.className = 'nc-elite-trial-mod';
  modEl.style.cssText = 'margin:0 0 12px 0;font-size:14px;line-height:1.55;color:#d6dce8;';

  const rewardBox = doc.createElement('div');
  rewardBox.className = 'nc-elite-trial-reward';
  rewardBox.style.cssText =
    'padding:11px 13px;border-radius:7px;background:rgba(106,209,184,0.10);' +
    'border:1px solid rgba(106,209,184,0.42);margin-bottom:16px;';

  const rewardBadgeEl = doc.createElement('div');
  rewardBadgeEl.style.cssText =
    'font-size:13px;font-weight:700;color:#8be4ce;margin-bottom:4px;';

  const rewardDescEl = doc.createElement('div');
  rewardDescEl.style.cssText = 'font-size:13px;line-height:1.5;color:#dbe8e4;';

  rewardBox.appendChild(rewardBadgeEl);
  rewardBox.appendChild(rewardDescEl);

  const actions = doc.createElement('div');
  actions.style.cssText = 'display:grid;grid-template-columns:1fr 1fr;gap:12px;';

  const acceptBtn = doc.createElement('button');
  acceptBtn.type = 'button';
  acceptBtn.className = 'nc-elite-trial-accept';
  acceptBtn.textContent = '[1] 接受试炼 · 迎战精锐';
  acceptBtn.style.cssText =
    'cursor:pointer;padding:11px 14px;border-radius:7px;border:1.5px solid #e5b869;' +
    'background:linear-gradient(180deg,#3d2d18,#2a1f12);color:#fbe5b0;font-size:14px;font-weight:700;';

  const leaveBtn = doc.createElement('button');
  leaveBtn.type = 'button';
  leaveBtn.className = 'nc-elite-trial-leave';
  leaveBtn.textContent = '[2] / [Esc] 暂且退避';
  leaveBtn.style.cssText =
    'cursor:pointer;padding:11px 14px;border-radius:7px;border:1px solid rgba(180,192,216,0.45);' +
    'background:#1c2130;color:#d6dce8;font-size:14px;font-weight:600;';

  actions.appendChild(acceptBtn);
  actions.appendChild(leaveBtn);

  card.appendChild(kicker);
  card.appendChild(titleEl);
  card.appendChild(modEl);
  card.appendChild(rewardBox);
  card.appendChild(actions);
  backdrop.appendChild(card);

  // 2. Active Relic Synergy HUD Pill (pointer-events:none; above .nc-hud z-index:40, below modals z-index:48)
  const synergyHost = doc.createElement('div');
  synergyHost.className = 'nc-relic-synergy-hud';
  synergyHost.setAttribute('data-relic-synergy-hud', 'empty');
  synergyHost.style.cssText =
    'position:fixed;right:16px;bottom:118px;top:auto;z-index:42;display:none;flex-direction:column;gap:4px;' +
    'align-items:flex-end;pointer-events:none;max-width:340px;' +
    'font-family:"Noto Sans SC","Microsoft YaHei",sans-serif;';

  let openTrialSig = '';
  let synergySig = '';
  let lastSynergyContent: ContentPack | undefined;
  let keyListenerAttached = false;
  let acceptListenerAttached = false;
  let leaveListenerAttached = false;
  let previouslyFocused: FocusableLike | null = null;
  let destroyed = false;

  const choose = (choice: EliteTrialChoice): void => {
    if (destroyed || openTrialSig.length === 0) {
      return;
    }
    if (callbacks.isBlockedByOtherModal?.() === true) {
      return;
    }
    callbacks.onChooseEliteTrial(choice);
  };

  const captureShouldRestoreFocusBeforeClose = (): boolean =>
    captureShouldRestoreFocusBeforeCloseHelper(doc, backdrop);

  const restoreFocus = (shouldRestore: boolean): void => {
    const prev = previouslyFocused;
    previouslyFocused = null;
    if (!shouldRestore || !isFocusableLike(prev) || isDocumentRootElement(prev, doc)) {
      return;
    }
    if (prev === acceptBtn || prev === leaveBtn || isNodeInside(backdrop, prev)) {
      return;
    }
    focusElementSafely(prev, doc);
  };

  const onAcceptClick = (): void => choose('accept');
  const onLeaveClick = (): void => choose('leave');

  let backdropAppended = false;
  let synergyHostAppended = false;
  try {
    container.appendChild(backdrop);
    backdropAppended = true;
    container.appendChild(synergyHost);
    synergyHostAppended = true;
    if (typeof acceptBtn.addEventListener === 'function') {
      acceptBtn.addEventListener('click', onAcceptClick);
      acceptListenerAttached = true;
    }
    if (typeof leaveBtn.addEventListener === 'function') {
      leaveBtn.addEventListener('click', onLeaveClick);
      leaveListenerAttached = true;
    }
  } catch (err) {
    destroyed = true;
    if (leaveListenerAttached) {
      leaveListenerAttached = false;
      try {
        if (typeof leaveBtn.removeEventListener === 'function') {
          leaveBtn.removeEventListener('click', onLeaveClick);
        }
      } catch {
        // Continue rollback cleanup.
      }
    }
    if (acceptListenerAttached) {
      acceptListenerAttached = false;
      try {
        if (typeof acceptBtn.removeEventListener === 'function') {
          acceptBtn.removeEventListener('click', onAcceptClick);
        }
      } catch {
        // Continue rollback cleanup.
      }
    }
    if (synergyHostAppended) {
      synergyHostAppended = false;
      detachNodeSafely(synergyHost, container);
    }
    if (backdropAppended) {
      backdropAppended = false;
      detachNodeSafely(backdrop, container);
    }
    throw err;
  }

  const onKeyDown = (event: KeyboardEvent): void => {
    if (destroyed || openTrialSig.length === 0) {
      return;
    }
    if (callbacks.isBlockedByOtherModal?.() === true) {
      return;
    }
    if (
      event.defaultPrevented ||
      event.ctrlKey ||
      event.metaKey ||
      event.altKey ||
      event.isComposing === true ||
      event.key === 'Process'
    ) {
      return;
    }
    const code = event.code;
    const key = typeof event.key === 'string' ? event.key.toLowerCase() : '';
    const consumeEvent = (): void => {
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation?.();
    };

    if (code === 'Tab' || key === 'tab') {
      consumeEvent();
      if (!event.repeat) {
        const activeEl = safeReadActiveElement(doc);
        if (event.shiftKey) {
          focusElementSafely(activeEl === acceptBtn ? leaveBtn : acceptBtn, doc);
        } else {
          focusElementSafely(activeEl === leaveBtn ? acceptBtn : leaveBtn, doc);
        }
      }
      return;
    }

    if (code === 'Enter' || code === 'NumpadEnter' || key === 'enter') {
      consumeEvent();
      if (!event.repeat) {
        const onLeave = safeReadActiveElement(doc) === leaveBtn || event.target === leaveBtn;
        choose(onLeave ? 'leave' : 'accept');
      }
      return;
    }

    if (code === 'Digit1' || code === 'Numpad1' || key === '1') {
      consumeEvent();
      if (!event.repeat) {
        choose('accept');
      }
      return;
    }
    if (
      code === 'Digit2' ||
      code === 'Numpad2' ||
      code === 'Digit0' ||
      code === 'Numpad0' ||
      code === 'Escape' ||
      code === 'KeyS' ||
      key === '2' ||
      key === '0' ||
      key === 's' ||
      key === 'escape'
    ) {
      consumeEvent();
      if (!event.repeat) {
        choose('leave');
      }
    }
  };

  const syncKeyListener = (wantAttached: boolean): void => {
    if (win === null || wantAttached === keyListenerAttached) {
      return;
    }
    if (wantAttached) {
      try {
        if (typeof win.addEventListener === 'function') {
          win.addEventListener('keydown', onKeyDown, true);
          keyListenerAttached = true;
        }
      } catch {
        keyListenerAttached = false;
      }
    } else {
      keyListenerAttached = false;
      try {
        if (typeof win.removeEventListener === 'function') {
          win.removeEventListener('keydown', onKeyDown, true);
        }
      } catch {
        // Ignore restricted window teardown errors.
      }
    }
  };

  return {
    update(state: RunState | null, content: ContentPack | undefined, hidden: boolean): void {
      if (destroyed) {
        return;
      }

      const rawPhase = state != null ? safeReadProp(state, 'phase') : undefined;

      // A. Elite Trial choice modal
      const pendingNode = hidden ? null : resolvePendingEliteTrialNode(state, rawPhase);
      let floorNum = 1;
      let nextTrialSig = '';
      if (pendingNode !== null) {
        const rawFloor = safeReadProp(state, 'floor');
        floorNum =
          typeof rawFloor === 'number' && Number.isFinite(rawFloor)
            ? Math.max(1, Math.floor(rawFloor))
            : 1;
        nextTrialSig = `${floorNum}|${pendingNode.id}|${pendingNode.kind}|${pendingNode.rewardKind}`;
      }
      if (nextTrialSig !== openTrialSig) {
        const wasOpen = openTrialSig.length > 0;
        openTrialSig = nextTrialSig;
        if (pendingNode === null) {
          const shouldRestore = wasOpen ? captureShouldRestoreFocusBeforeClose() : false;
          backdrop.hidden = true;
          backdrop.style.display = 'none';
          backdrop.setAttribute('data-elite-trial-modal', 'closed');
          syncKeyListener(false);
          if (wasOpen) {
            restoreFocus(shouldRestore);
          }
        } else {
          if (!wasOpen) {
            const activeEl = safeReadActiveElement(doc);
            previouslyFocused =
              isFocusableLike(activeEl) &&
              !isDocumentRootElement(activeEl, doc) &&
              activeEl !== acceptBtn &&
              activeEl !== leaveBtn &&
              !isNodeInside(backdrop, activeEl)
                ? activeEl
                : null;
          }
          const kindCopy = resolveTrialKindCopy(pendingNode.kind);
          const rewardCopy = resolveRewardKindCopy(pendingNode.rewardKind);
          kicker.textContent = `第 ${floorNum} 层 · ${kindCopy.subtitle}`;
          kicker.style.borderColor = kindCopy.accentColor;
          card.style.borderColor = kindCopy.accentColor;
          titleEl.textContent = `精锐试炼坛 · ${kindCopy.title}`;
          modEl.textContent = kindCopy.modifierLine;
          rewardBadgeEl.textContent = rewardCopy.badge;
          rewardDescEl.textContent = rewardCopy.summary;
          backdrop.hidden = false;
          backdrop.style.display = 'flex';
          backdrop.setAttribute('data-elite-trial-modal', 'open');
          syncKeyListener(true);
          if (!wasOpen) {
            focusElementSafely(acceptBtn, doc);
          }
        }
      }

      // B. Active Relic Synergy HUD Pill
      const synergySnapshot = extractOwnedRelicSynergySnapshot(state, content, hidden, rawPhase);
      const nextSynergySig = synergySnapshot.sig;
      const contentChanged = nextSynergySig.length > 0 && content !== lastSynergyContent;
      if (nextSynergySig !== synergySig || contentChanged) {
        synergySig = nextSynergySig;
        lastSynergyContent = nextSynergySig.length > 0 ? content : undefined;
        if (nextSynergySig.length === 0 || synergySnapshot.seenRelicIds === null) {
          synergyHost.style.display = 'none';
          synergyHost.setAttribute('data-relic-synergy-hud', 'empty');
          synergyHost.textContent = '';
        } else {
          const activeTiers = collectSynergiesFromRelicIds(synergySnapshot.seenRelicIds, content);
          if (activeTiers.length === 0) {
            synergyHost.style.display = 'none';
            synergyHost.setAttribute('data-relic-synergy-hud', 'empty');
            synergyHost.textContent = '';
          } else {
            if (rawPhase === 'battle') {
              synergyHost.style.top = '62px';
              synergyHost.style.bottom = 'auto';
            } else {
              synergyHost.style.top = 'auto';
              synergyHost.style.bottom = '118px';
            }
            synergyHost.textContent = '';
            const header = doc.createElement('div');
            header.style.cssText =
              'font-size:12px;font-weight:700;color:#f4d38a;padding:2px 8px;border-radius:4px;' +
              'background:rgba(15,18,28,0.88);border:1px solid rgba(229,184,105,0.55);';
            header.textContent = `❖ 遗物共鸣 (${activeTiers.length})`;
            synergyHost.appendChild(header);

            const visibleCount = Math.min(activeTiers.length, MAX_VISIBLE_SYNERGY_CHIPS);
            for (let i = 0; i < visibleCount; i += 1) {
              const entry = activeTiers[i]!;
              const chipCopy = formatSynergyChipText(entry);
              if (chipCopy === null) {
                continue;
              }
              const chip = doc.createElement('div');
              chip.className = 'nc-relic-synergy-chip';
              chip.setAttribute('data-synergy-tag', entry.tag);
              chip.setAttribute('data-synergy-tier', String(entry.activeTier));
              chip.style.cssText =
                `font-size:12px;font-weight:600;color:${chipCopy.color};padding:3px 9px;border-radius:5px;` +
                `background:rgba(15,18,28,0.92);border:1px solid ${chipCopy.color};` +
                'box-shadow:0 2px 8px rgba(0,0,0,0.45);white-space:nowrap;';
              chip.textContent = chipCopy.text;
              synergyHost.appendChild(chip);
            }
            if (activeTiers.length > MAX_VISIBLE_SYNERGY_CHIPS) {
              const moreEl = doc.createElement('div');
              moreEl.className = 'nc-relic-synergy-more';
              moreEl.style.cssText =
                'font-size:12px;font-weight:600;color:#cbd5e6;padding:2px 8px;border-radius:4px;' +
                'background:rgba(15,18,28,0.86);border:1px solid rgba(180,192,216,0.4);';
              moreEl.textContent = `+${activeTiers.length - MAX_VISIBLE_SYNERGY_CHIPS} 项共鸣生效中`;
              synergyHost.appendChild(moreEl);
            }
            synergyHost.style.display = 'flex';
            synergyHost.setAttribute('data-relic-synergy-hud', 'active');
          }
        }
      }
    },

    isEliteTrialOpen(): boolean {
      return !destroyed && openTrialSig.length > 0;
    },

    destroy(): void {
      if (destroyed) {
        return;
      }
      const wasOpen = openTrialSig.length > 0;
      let shouldRestore = false;
      try {
        shouldRestore = wasOpen ? captureShouldRestoreFocusBeforeClose() : false;
      } catch {
        shouldRestore = false;
      } finally {
        destroyed = true;
        openTrialSig = '';
        synergySig = '';
        lastSynergyContent = undefined;
        try {
          backdrop.hidden = true;
        } catch {
          // Ignore throwing backdrop.hidden setter on restricted stubs.
        }
        syncKeyListener(false);
        if (acceptListenerAttached) {
          acceptListenerAttached = false;
          try {
            if (typeof acceptBtn.removeEventListener === 'function') {
              acceptBtn.removeEventListener('click', onAcceptClick);
            }
          } catch {
            // Continue detaching remaining listeners and nodes.
          }
        }
        if (leaveListenerAttached) {
          leaveListenerAttached = false;
          try {
            if (typeof leaveBtn.removeEventListener === 'function') {
              leaveBtn.removeEventListener('click', onLeaveClick);
            }
          } catch {
            // Continue detaching remaining nodes.
          }
        }
        detachNodeSafely(backdrop, container);
        detachNodeSafely(synergyHost, container);
      }
      if (wasOpen) {
        try {
          restoreFocus(shouldRestore);
        } catch {
          previouslyFocused = null;
        }
      } else {
        previouslyFocused = null;
      }
    },
  };
}
