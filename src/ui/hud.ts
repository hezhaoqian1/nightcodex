/**
 * Permanent Compact HUD for Nightcodex (夜谱).
 *
 * Strictly presentation-only:
 * - Reads immutable `UiViewModel` snapshots; zero game logic, zero probability calculation.
 * - Permanent layout: Top Bar, Top-Right Minimap (小地图), Bottom-Left 3-Slot Party Strip (队伍栏),
 *   Bottom-Right Relic Bar (遗物栏), and contextual Battle Binding Telemetry Bar.
 * - Colorblind-safe: combines PALETTE hues with procedural Canvas emblems, geometric glyphs,
 *   diagonal stripes, and explicit Chinese text labels.
 */

import { CONTENT_PACK } from '../data/content-pack';
import { SPRITE_SIZES } from '../render/coords';
import { drawCreature } from '../render/creatures';
import {
  drawClanEmblem,
  drawElementEmblem,
  drawRelicCategoryEmblem,
  drawRoomMarker,
  drawStatusGlyph,
} from '../render/emblems';
import { getFloorMinimapPalette, resolveFloorNumber } from '../render/floorThemes';
import {
  CLAN_LABELS,
  ELEMENT_LABELS,
  PALETTE,
  withAlpha,
  type ClanId,
  type ElementId,
} from '../render/palette';
import type {
  AffixView,
  BattleEventView,
  BattleView,
  CodexView,
  DungeonView,
  EnemyIntentView,
  FloorStairsStatus,
  FloorTelemetryView,
  FloorThemeTone,
  FloorThemeView,
  MinimapCellView,
  RelicSynergyBadgeView,
  RelicView,
  RoomMarker,
  SkillSlotView,
  StatusTone,
  SwitchBadgeTone,
  UiActionHandlers,
  UiViewModel,
  UnitEotWarningView,
  UnitSwitchForecastView,
  UnitView,
} from './viewModel';

export interface HudUpdateOptions {
  readonly isPreview?: boolean;
  readonly inBattleOutro?: boolean;
  readonly motionMode?: 'full' | 'reduced';
  readonly reducedStimulus?: boolean;
  readonly osReducedMotion?: boolean;
  readonly battleHudAlpha?: number;
}

export type BattleCadenceSweepParity = 'a' | 'b';

export interface HudController {
  update(vm: UiViewModel, options?: HudUpdateOptions): void;
  setBattleHudAlpha?(alpha: number): void;
  setBattleCadenceLocked?(locked: boolean, sweepParity?: BattleCadenceSweepParity): void;
  setBattleEntranceSkipHint?(visible: boolean, isBoss?: boolean): void;
  cycleSkillInspect?(): number | null;
  clearSkillInspect?(): void;
  canToggleBattlePopoverAfterEntranceSkip?(kind: 'pact' | 'target'): boolean;
  toggleTargetPopover?(): boolean;
  togglePactPopover?(): boolean;
  closeTargetPopover?(): void;
  dismissBattleActionPopovers?(): void;
  closeMixer?(): void;
  syncModalOverlayVisibility?(modalOpen?: boolean): void;
  destroy(): void;
}

const MINIMAP_FHD_W = 208;
const MINIMAP_FHD_H = 160;
const MINIMAP_DESKTOP_W = 164;
const MINIMAP_DESKTOP_H = 126;
const MINIMAP_COMPACT_W = 152;
const MINIMAP_COMPACT_H = 112;
const MAX_MINIMAP_CELLS = 65536;
const MINIMAP_SIZE_FHD = Object.freeze({ w: MINIMAP_FHD_W, h: MINIMAP_FHD_H });
const MINIMAP_SIZE_DESKTOP = Object.freeze({ w: MINIMAP_DESKTOP_W, h: MINIMAP_DESKTOP_H });
const MINIMAP_SIZE_COMPACT = Object.freeze({ w: MINIMAP_COMPACT_W, h: MINIMAP_COMPACT_H });
const PARTY_SLOT_COUNT = 3;
const PARTY_HP_TRAIL_DELAY_MS = 200;
const PARTY_HIT_FLASH_MS = 300;
const DEFAULT_MIXER_MASTER_VOLUME = 0.55;
const DEFAULT_MIXER_SFX_VOLUME = 1;
const DEFAULT_MIXER_AMBIENCE_VOLUME = 1;
let nextAudioMixerInstanceId = 1;
const EMPTY_SYNERGIES: readonly RelicSynergyBadgeView[] = Object.freeze([]);
const EMPTY_SKILLS: readonly SkillSlotView[] = Object.freeze([]);

// Packed single-byte minimap scratch grid bit layout (reuses 1 Uint8Array with 0 extra allocs):
// bits 0..2: fill kind (0=hidden/absent, 1=wallExplored, 2=wallVisible, 3=floorExplored, 4=floorVisible)
// bit 3: visible lantern overlay flag
// bits 4..5: walkable fog state (0=none, 1=explored walkable, 2=visible walkable)
const MINIMAP_FILL_KIND_MASK = 0x07;
const MINIMAP_FILL_WALL_EXPLORED = 1;
const MINIMAP_FILL_WALL_VISIBLE = 2;
const MINIMAP_FILL_FLOOR_EXPLORED = 3;
const MINIMAP_FILL_FLOOR_VISIBLE = 4;
const MINIMAP_LANTERN_BIT = 0x08;
const MINIMAP_WALK_MASK = 0x30;
const MINIMAP_WALK_EXPLORED = 0x10;
const MINIMAP_WALK_VISIBLE = 0x20;
const MINIMAP_SPAN_MERGE_MIN_CELLS = 64;

const MINIMAP_LEGEND_VAULT = 1;
const MINIMAP_LEGEND_TRAP = 2;
const MINIMAP_LEGEND_ALTAR = 4;
const MINIMAP_LEGEND_ELITE = 8;
const MINIMAP_LEGEND_SECRET = 16;
const MINIMAP_LEGEND_HEARTH = 32;
const MINIMAP_LEGEND_BRAZIER = 64;

const MAX_MINIMAP_COURTYARD_HEARTHS = 64;
// Flat numeric stride [hx, hy, stateCode(1=dim,2=kindled,3=embers), revealed(0|1)] for 0-alloc minimap hearth sync
const MINIMAP_HEARTH_STRIDE = 4;
const MINIMAP_HEARTH_STATE_DIM = 1;
const MINIMAP_HEARTH_STATE_KINDLED = 2;
const MINIMAP_HEARTH_STATE_EMBERS = 3;
const MINIMAP_HEARTH_DIM_STONE = '#C4D0E8';
const MINIMAP_HEARTH_KINDLED_HALO = withAlpha(PALETTE.amberBright, 0.36);

const MAX_MINIMAP_STELE_BRAZIERS = 64;
// Flat numeric stride [bx, by, stateCode(1=unlit,2=lit,3=spent), revealed(0|1)] for 0-alloc minimap brazier sync
const MINIMAP_BRAZIER_STRIDE = 4;
const MINIMAP_BRAZIER_STATE_UNLIT = 1;
const MINIMAP_BRAZIER_STATE_LIT = 2;
const MINIMAP_BRAZIER_STATE_SPENT = 3;
const MINIMAP_BRAZIER_UNLIT_STONE = '#C4D0E8';
const MINIMAP_BRAZIER_LIT_STONE = '#D8E0F0';
const MINIMAP_BRAZIER_LIT_HALO = withAlpha(PALETTE.amberBright, 0.36);

const MINIMAP_GRID_FRAME_STROKE = withAlpha(PALETTE.borderStrong, 0.85);
const MINIMAP_CORNER_OUTER_STROKE = PALETTE.borderStrong;
const MINIMAP_SURVEY_AMBER_STROKE = withAlpha(PALETTE.amberPrimary, 0.62);
const MINIMAP_PLAYER_HALO_FILL = withAlpha(PALETTE.amberPrimary, 0.28);
const MINIMAP_PLAYER_BEACON_STROKE = withAlpha(PALETTE.amberBright, 0.50);
const MINIMAP_WALL_VISIBLE_STROKE = PALETTE.textMuted;
const MINIMAP_WALL_EXPLORED_STROKE = withAlpha(PALETTE.borderStrong, 1);
const MINIMAP_LANTERN_TINT_FILL = withAlpha(PALETTE.amberPrimary, 0.06);
const MINIMAP_CHASING_HALO_FILL = withAlpha(PALETTE.foeOchre, 0.28);
const MINIMAP_STAIRS_UNLOCKED_HALO_FILL = withAlpha(PALETTE.jadeBright, 0.24);
const MINIMAP_STAIRS_UNLOCKED_RING_STROKE = PALETTE.jadeBright;
const MINIMAP_BACKING_DISC_MARKERS: ReadonlySet<string> = new Set([
  'encounter',
  'boss',
  'trap',
  'vault',
  'relic',
  'shrine',
  'sanctuary',
  'altar',
  'elite',
  'elite_trial',
  'secret',
  'secret_room',
  'exit',
  'stairs',
]);

let minimapWalkableGridScratch = new Uint8Array(0);
// Flat 0-alloc Pass 1 -> Pass 2 marker snapshots: stride 3 [cx, cy, flags(bit0=visible, bit1=chasing)] + parallel marker string list
const minimapMarkedCellsScratch: number[] = [];
const minimapMarkedMarkerScratch: MinimapCellView['marker'][] = [];
const minimapHearthsHashScratch: number[] = [];
const minimapHearthsRenderScratch: number[] = [];
const minimapBraziersHashScratch: number[] = [];
const minimapBraziersRenderScratch: number[] = [];

const EMPTY_RELIC_COUNT_LABEL = '0 件 · 探古坛';
const EMPTY_RELIC_TOOLTIP = '尚未拾取遗物 · 探索夜墟古坛（小地图「遗物」标记）可择一启封';
const EMPTY_RELIC_ARIA_LABEL = '遗物栏，当前 0 件，探索夜墟古坛可择一启封遗物';

const RELIC_CATEGORY_LABELS: Readonly<Record<RelicView['category'], string>> = {
  combat: '战斗遗物',
  dungeon: '行夜遗物',
  pact: '结契遗物',
};

const NO_DOWNSIDE_MARKERS: ReadonlySet<string> = new Set([
  '无',
  '无代价',
  '无额外代价',
  '暂无',
  '暂无代价',
  '无负效',
  '无负面效果',
  '无副作用',
  '—',
  '-',
  'none',
  'n/a',
]);

function hasConcreteRelicDownside(relic: RelicView): boolean {
  if (relic == null) {
    return false;
  }
  const rawCharges = relic.charges;
  const safeCharges = rawCharges === null ? null : safeInt(rawCharges, 0);
  const isActive = Boolean(relic.active);
  if (!isActive || (safeCharges !== null && safeCharges <= 0)) {
    return false;
  }
  const rawDownside = relic.downside;
  const raw = boundedHudTrim(rawDownside, 512);
  if (raw.length === 0) {
    return false;
  }
  return !NO_DOWNSIDE_MARKERS.has(raw.toLowerCase());
}

const EMBEDDED_PHASE_PROGRESS_RE = /[（(]\s*(?:当前\s*)?\d+\s*\/\s*\d+\s*阶\s*[）)]/;
const PHASE_PROGRESS_TOKEN_RE = /^\d+\/\d+阶$/;

function hasEmbeddedBondProgress(label: string, progress: string): boolean {
  const compactProgress = progress.replace(/\s+/g, '');
  if (compactProgress.length === 0) {
    return false;
  }
  if (PHASE_PROGRESS_TOKEN_RE.test(compactProgress) && EMBEDDED_PHASE_PROGRESS_RE.test(label)) {
    return true;
  }
  let openIdx = -1;
  for (let i = 0; i < label.length; i += 1) {
    const ch = label[i];
    if (ch === '（' || ch === '(') {
      openIdx = i + 1;
    } else if ((ch === '）' || ch === ')') && openIdx >= 0) {
      if (label.slice(openIdx, i).replace(/\s+/g, '').includes(compactProgress)) {
        return true;
      }
      openIdx = -1;
    }
  }
  return false;
}

const AFFIX_POLARITY_GLYPHS: Readonly<Record<UnitView['affixes'][number]['polarity'], string>> = {
  positive: '▲',
  tradeoff: '◆',
  cursed: '▼',
};

const AFFIX_POLARITY_LABELS: Readonly<Record<UnitView['affixes'][number]['polarity'], string>> = {
  positive: '增益',
  tradeoff: '权衡',
  cursed: '异变',
};

const FLOOR_THEME_TONE_CLASSES: Readonly<Record<FloorThemeTone, string>> = {
  neutral: 'nc-floor-chip--theme-neutral',
  mist: 'nc-floor-chip--theme-mist',
  lantern: 'nc-floor-chip--theme-lantern',
  tide_calm: 'nc-floor-chip--theme-tide-calm',
  tide_warning: 'nc-floor-chip--theme-tide-warning',
  tide_surge: 'nc-floor-chip--theme-tide-surge',
  echo: 'nc-floor-chip--theme-echo',
};

const DEFAULT_SKILL_KEYS = ['J', 'K', 'L'] as const;

const DEFAULT_SKILL_FALLBACKS: readonly { readonly key: string; readonly name: string }[] = [
  { key: 'J', name: '基础击' },
  { key: 'K', name: '压制破绽' },
];

function isValidElementId(value: unknown): value is ElementId {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(ELEMENT_LABELS, value);
}

function isValidClanId(value: unknown): value is ClanId {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(CLAN_LABELS, value);
}

function getSafeElementLabel(element: unknown): string {
  return isValidElementId(element) ? ELEMENT_LABELS[element] : '';
}

function getSafeClanShortLabel(clan: unknown): string {
  return isValidClanId(clan) ? CLAN_LABELS[clan].short : '';
}

function getSafeClanFullLabel(clan: unknown): string {
  return isValidClanId(clan) ? CLAN_LABELS[clan].name : '';
}

const TARGET_STATUS_FULL_NAMES: Readonly<Record<string, string>> = {
  corrode: '侵蚀',
  seal: '刻印',
  echo: '回声',
  pending_echo: '余响',
  ember: '烬火',
  vulnerable: '易伤',
  charge_lock: '封能',
};

const VALID_STATUS_TONES: ReadonlySet<StatusTone> = new Set([
  'corrode',
  'seal',
  'echo',
  'ember',
  'debuff',
]);

const TARGET_INSPECTOR_HOVER_CLOSE_MS = 160;
const PARTY_AFFIX_HOVER_CLOSE_MS = 420;
const PARTY_AFFIX_POPOVER_LEAVE_MS = 180;
export const BATTLE_LOG_MAX_EVENTS = 36;
const BATTLE_LOG_MAX_ENTRIES = BATTLE_LOG_MAX_EVENTS;
const BATTLE_LOG_MAX_SEEN_IDS = 512;
const BATTLE_LOG_EMPTY_TEXT = `尚无战报记录，出手后将在此留存最近 ${BATTLE_LOG_MAX_ENTRIES} 条回合流水。`;
const BATTLE_LOG_EMPTY_KEY_TEXT = '当前尚无关键拐点记录，点「全部」查看完整战报';

type BattleLogFilterMode = 'all' | 'key';

const BATTLE_LOG_KEY_EVENT_KINDS: ReadonlySet<string> = new Set([
  'phase',
  'charge',
  'interrupt',
  'shield_break',
  'faint',
  'crit',
  'bind_attempt',
  'bind_success',
  'bind_fail_rage',
  'swap',
]);

type BattleLogBadgeTone =
  | 'damage'
  | 'advantage'
  | 'disadvantage'
  | 'break'
  | 'echo'
  | 'status'
  | 'interrupt'
  | 'phase'
  | 'heal'
  | 'pact'
  | 'neutral';

interface BattleLogEntry {
  readonly id: string;
  readonly turn: number;
  readonly badgeTag: string;
  readonly badgeTone: BattleLogBadgeTone;
  readonly text: string;
  readonly isKey: boolean;
}

function isKeyBattleLogEntry(kind: unknown, badgeTone: BattleLogBadgeTone): boolean {
  if (
    badgeTone === 'phase' ||
    badgeTone === 'pact' ||
    badgeTone === 'advantage' ||
    badgeTone === 'interrupt' ||
    badgeTone === 'break'
  ) {
    return true;
  }
  return typeof kind === 'string' && BATTLE_LOG_KEY_EVENT_KINDS.has(kind);
}

function resolveBattleLogBadge(
  kind: unknown,
  effectiveness: unknown,
  label: string,
): { readonly tag: string; readonly tone: BattleLogBadgeTone } {
  if (kind === 'boss_intro') {
    if (label.includes('打断') || label.includes('破招')) {
      return { tag: '✦ 打断', tone: 'interrupt' };
    }
    if (label.includes('转阶')) {
      return { tag: '◆ 转阶', tone: 'phase' };
    }
    if (label.includes('移相')) {
      return { tag: '◆ 移相', tone: 'phase' };
    }
    if (label.includes('蓄力')) {
      return { tag: '◆ 蓄力', tone: 'phase' };
    }
    if (label.includes('召唤') || label.includes('唤卫')) {
      return { tag: '◆ 唤卫', tone: 'phase' };
    }
    return { tag: '◆ 首领', tone: 'phase' };
  }
  switch (kind) {
    case 'shield_break':
      return { tag: '◈ 破盾', tone: 'break' };
    case 'echo_discharge':
      return { tag: '◎ 余响', tone: 'echo' };
    case 'corrode_tick':
      return { tag: '▽ 侵蚀', tone: 'status' };
    case 'weakness_add':
      return { tag: '◇ 状态', tone: 'status' };
    case 'ember_recoil':
      return { tag: '▽ 烬噬', tone: 'status' };
    case 'crit':
      return effectiveness === 'advantage'
        ? { tag: '▲ 克制', tone: 'advantage' }
        : { tag: '▲ 暴击', tone: 'damage' };
    case 'hit':
      if (effectiveness === 'advantage') {
        return { tag: '▲ 克制', tone: 'advantage' };
      }
      if (effectiveness === 'disadvantage') {
        return { tag: '▼ 受阻', tone: 'disadvantage' };
      }
      return { tag: '◆ 伤害', tone: 'damage' };
    case 'heal':
      return { tag: '＋ 回复', tone: 'heal' };
    case 'bind_success':
      return { tag: '✦ 入谱', tone: 'pact' };
    case 'bind_fail_rage':
      return label.includes('挣脱')
        ? { tag: '◇ 未成', tone: 'neutral' }
        : { tag: '▲ 激怒', tone: 'phase' };
    case 'bind_attempt':
      return { tag: '◇ 结契', tone: 'pact' };
    case 'swap':
      return { tag: '⇄ 换阵', tone: 'neutral' };
    case 'miss':
      return { tag: '○ 闪避', tone: 'neutral' };
    case 'faint':
      return label.includes('击倒')
        ? { tag: '✦ 击倒', tone: 'advantage' }
        : { tag: '✕ 退场', tone: 'damage' };
    default:
      return { tag: '◇ 战报', tone: 'neutral' };
  }
}

const BATTLE_LOG_HIT_LABEL_RE = /^命中\s+(\d+)(?:\s*伤)?(\s*[（(].*)?$/;
const BATTLE_LOG_CRIT_LABEL_RE = /^暴击\s+(\d+)(?:\s*伤)?(\s*[（(].*)?$/;

function normalizeBattleLogLabel(kind: unknown, label: string): string {
  if (kind === 'hit') {
    const m = BATTLE_LOG_HIT_LABEL_RE.exec(label);
    if (m !== null) {
      return `造成 ${m[1]!} 伤${m[2] ?? ''}`;
    }
  } else if (kind === 'crit') {
    const m = BATTLE_LOG_CRIT_LABEL_RE.exec(label);
    if (m !== null) {
      return `暴击 ${m[1]!} 伤${m[2] ?? ''}`;
    }
  }
  return label;
}

function formatBattleLogFallbackLabel(kind: unknown, value: unknown): string {
  const hasFiniteValue = typeof value === 'number' && Number.isFinite(value);
  const safeVal = hasFiniteValue ? safeInt(value, 0) : null;
  switch (kind) {
    case 'hit':
      return safeVal !== null ? `造成 ${safeVal} 伤` : '造成伤害';
    case 'crit':
      return safeVal !== null ? `暴击 ${safeVal} 伤` : '触发暴击';
    case 'miss':
      return '攻击落空';
    case 'shield_break':
      return '护盾击破';
    case 'weakness_add':
      return safeVal !== null ? `状态叠加 +${safeVal}` : '附加异常状态';
    case 'corrode_tick':
      return safeVal !== null ? `侵蚀结算 -${safeVal}` : '侵蚀结算';
    case 'echo_discharge':
      return safeVal !== null ? `余响爆发 ${safeVal}` : '余响爆发';
    case 'ember_recoil':
      return safeVal !== null ? `烬火反噬 -${safeVal}` : '烬火反噬';
    case 'heal':
      return safeVal !== null ? `回复气血 +${safeVal}` : '气血回复';
    case 'bind_attempt':
      return safeVal !== null ? `尝试结契（${clampPct(safeVal)}%）` : '尝试结契';
    case 'bind_success':
      return '结契成功 · 入谱';
    case 'bind_fail_rage':
      return '结契未成 · 敌意激怒';
    case 'swap':
      return '切换主战夜兽';
    case 'boss_intro':
      return '镇守首领现身';
    case 'faint':
      return '力竭退场';
    default:
      return '战斗动态';
  }
}

const MAX_HUD_ACTIVE_SKILLS = 16;
const MAX_HUD_BATTLE_UNITS = 16;
const MAX_HUD_CODEX_ENTRIES = 512;
const MAX_HUD_RELIC_SYNERGIES = 64;
const MAX_HUD_RELICS = 256;
const MAX_HUD_RELIC_TAGS = 16;
const MAX_HUD_BONUS_DETAILS = 32;
const MAX_HUD_BATTLE_LOG_EVENTS = 256;
const MAX_HUD_UNIT_STATUSES = 32;
const MAX_HUD_UNIT_AFFIXES = 16;

function safeIsArray(value: unknown): value is readonly unknown[] {
  try {
    return Array.isArray(value);
  } catch {
    return false;
  }
}

function isSafeHudRecord(value: unknown): value is Record<string, unknown> {
  if (value == null || typeof value !== 'object') {
    return false;
  }
  try {
    return !Array.isArray(value);
  } catch {
    return false;
  }
}

function safeHudHasIndex(arr: readonly unknown[], index: number): boolean {
  try {
    return Object.prototype.hasOwnProperty.call(arr, index);
  } catch {
    return false;
  }
}

function safeHudProp<T>(obj: unknown, key: string, fallback: T): T {
  try {
    return (obj as Record<string, unknown>)[key] as T;
  } catch {
    return fallback;
  }
}

function safeHudPrimitiveStr(value: unknown): string {
  if (typeof value === 'string') {
    return value;
  }
  if (typeof value === 'number' || typeof value === 'boolean') {
    return String(value);
  }
  if (value === null) {
    return 'null';
  }
  if (value === undefined) {
    return 'undefined';
  }
  return '';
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

function resolveBattleUnitName(battle: BattleView, unitId: unknown): string {
  if (typeof unitId !== 'string') {
    return '';
  }
  const targetId = unitId.trim();
  if (targetId.length === 0) {
    return '';
  }
  const allies = safeHudProp<unknown>(battle, 'allies', null);
  if (safeIsArray(allies)) {
    const allyLimit = safeBoundedLength(allies, MAX_HUD_BATTLE_UNITS);
    for (let i = 0; i < allyLimit; i += 1) {
      if (!safeHudHasIndex(allies, i)) {
        continue;
      }
      const unit = safeHudProp<unknown>(allies, String(i), null);
      if (!isSafeHudRecord(unit)) {
        continue;
      }
      if (safeHudProp<unknown>(unit, 'instanceId', '') === targetId) {
        const rawName = safeHudProp<unknown>(unit, 'name', '');
        if (typeof rawName === 'string') {
          const trimmed = rawName.trim();
          if (trimmed.length > 0) {
            return trimmed;
          }
        }
      }
    }
  }
  const foes = safeHudProp<unknown>(battle, 'foes', null);
  if (safeIsArray(foes)) {
    const foeLimit = safeBoundedLength(foes, MAX_HUD_BATTLE_UNITS);
    for (let i = 0; i < foeLimit; i += 1) {
      if (!safeHudHasIndex(foes, i)) {
        continue;
      }
      const unit = safeHudProp<unknown>(foes, String(i), null);
      if (!isSafeHudRecord(unit)) {
        continue;
      }
      if (safeHudProp<unknown>(unit, 'instanceId', '') === targetId) {
        const rawName = safeHudProp<unknown>(unit, 'name', '');
        if (typeof rawName === 'string') {
          const trimmed = rawName.trim();
          if (trimmed.length > 0) {
            return trimmed;
          }
        }
      }
    }
  }
  return '';
}

function formatBattleLogEntryText(
  battle: BattleView,
  ev: Record<string, unknown>,
  safeLabel: string,
): string {
  const rawSourceId = safeHudProp<unknown>(ev, 'sourceId', '');
  const rawTargetId = safeHudProp<unknown>(ev, 'targetId', '');
  const sourceId = typeof rawSourceId === 'string' ? rawSourceId.trim() : '';
  const targetId = typeof rawTargetId === 'string' ? rawTargetId.trim() : '';
  const sourceName = resolveBattleUnitName(battle, sourceId);
  const targetName = resolveBattleUnitName(battle, targetId);
  const isDistinctUnits = sourceId.length > 0 && targetId.length > 0 && sourceId !== targetId;
  if (isDistinctUnits && sourceName.length > 0 && targetName.length > 0) {
    if (!safeLabel.includes(sourceName) && !safeLabel.includes(targetName)) {
      return `${sourceName} → ${targetName}：${safeLabel}`;
    }
    return safeLabel;
  }
  const actorName = targetName.length > 0 ? targetName : sourceName;
  if (actorName.length > 0 && !safeLabel.includes(actorName)) {
    return `${actorName}：${safeLabel}`;
  }
  return safeLabel;
}

type SafeAffixPolarity = UnitView['affixes'][number]['polarity'];

function getSafeAffixPolarity(polarity: unknown): SafeAffixPolarity {
  if (polarity === 'positive' || polarity === 'tradeoff' || polarity === 'cursed') {
    return polarity;
  }
  return 'tradeoff';
}

function getSafeStatusTone(tone: unknown): StatusTone {
  return typeof tone === 'string' && VALID_STATUS_TONES.has(tone as StatusTone)
    ? (tone as StatusTone)
    : 'debuff';
}

interface LivingFoeEntry {
  readonly key: string;
  readonly unit: UnitView;
}

function resolveSafeTargetName(unit: UnitView): string {
  const rawName = safeHudProp<unknown>(unit, 'name', '');
  const trimmed = typeof rawName === 'string' ? rawName.trim() : '';
  return trimmed.length > 0 ? trimmed : '未知目标';
}

function collectLivingFoeEntries(battle: BattleView | null): readonly LivingFoeEntry[] {
  if (!isSafeHudRecord(battle)) {
    return [];
  }
  const foes = safeHudProp<unknown>(battle, 'foes', null);
  if (!safeIsArray(foes)) {
    return [];
  }
  const foeLimit = safeBoundedLength(foes, MAX_HUD_BATTLE_UNITS);
  if (foeLimit === 0) {
    return [];
  }
  const seenKeys = new Set<string>();
  const out: LivingFoeEntry[] = [];
  for (let i = 0; i < foeLimit; i += 1) {
    if (!safeHudHasIndex(foes, i)) {
      continue;
    }
    const rawFoe = safeHudProp<unknown>(foes, String(i), null);
    if (!isSafeHudRecord(rawFoe)) {
      continue;
    }
    const rawHp = safeHudProp<unknown>(rawFoe, 'hp', undefined);
    if (typeof rawHp !== 'number' || !Number.isFinite(rawHp) || Math.round(rawHp) <= 0) {
      continue;
    }
    const rawInstanceId = safeHudProp<unknown>(rawFoe, 'instanceId', '');
    const rawId = typeof rawInstanceId === 'string' ? rawInstanceId.trim() : '';
    const key = rawId.length > 0 && !seenKeys.has(rawId) ? rawId : `__idx_${i}`;
    seenKeys.add(key);
    out.push({ key, unit: rawFoe as unknown as UnitView });
  }
  return out;
}

interface BackSnipeSkillSnapInput {
  readonly count: number;
  readonly activeSkills?: readonly (SkillSlotView | null | undefined)[] | null;
  readonly rowTargets: readonly (string | undefined)[];
  readonly castables: readonly boolean[];
  readonly blockedReasons: readonly string[];
}

interface BackSnipeFoeSnapInput {
  readonly unit: UnitView;
  readonly row: UnitView['row'];
}

function findDefaultBackSnipeTarget(
  battle: BattleView,
  foes: readonly UnitView[],
  lockedFoe: UnitView,
  opts?: {
    readonly lockedFoeRow?: UnitView['row'];
    readonly preReadFoes?: readonly BackSnipeFoeSnapInput[];
    readonly cachedSkills?: BackSnipeSkillSnapInput;
  },
): UnitView | null {
  const lockedRow =
    opts?.lockedFoeRow !== undefined ? opts.lockedFoeRow : safeHudProp<unknown>(lockedFoe, 'row', undefined);
  const preReadFoes = opts?.preReadFoes;
  const foeLimit =
    preReadFoes !== undefined
      ? safeBoundedLength(preReadFoes, MAX_HUD_BATTLE_UNITS)
      : safeBoundedLength(foes, MAX_HUD_BATTLE_UNITS);
  if (lockedRow !== 'front' || foeLimit < 2) {
    return null;
  }
  let firstBackFoe: UnitView | null = null;
  if (preReadFoes !== undefined) {
    for (let i = 0; i < foeLimit; i += 1) {
      if (!Object.prototype.hasOwnProperty.call(preReadFoes, i)) {
        continue;
      }
      const entry = preReadFoes[i];
      if (entry !== undefined && entry.unit !== lockedFoe && entry.row === 'back') {
        firstBackFoe = entry.unit;
        break;
      }
    }
  } else {
    for (let i = 0; i < foeLimit; i += 1) {
      if (!safeHudHasIndex(foes, i)) {
        continue;
      }
      const rawU = safeHudProp<unknown>(foes, String(i), null);
      if (!isSafeHudRecord(rawU) || (rawU as unknown as UnitView) === lockedFoe) {
        continue;
      }
      const rawHp = safeHudProp<unknown>(rawU, 'hp', undefined);
      if (typeof rawHp !== 'number' || !Number.isFinite(rawHp) || Math.round(rawHp) <= 0) {
        continue;
      }
      if (safeHudProp<unknown>(rawU, 'row', undefined) === 'back') {
        firstBackFoe = rawU as unknown as UnitView;
        break;
      }
    }
  }
  const activeSkills =
    opts?.cachedSkills?.activeSkills !== undefined
      ? opts.cachedSkills.activeSkills
      : safeHudProp<unknown>(battle, 'activeSkills', null);
  if (firstBackFoe === null || !safeIsArray(activeSkills)) {
    return null;
  }
  const cachedSkills = opts?.cachedSkills;
  const slotLimit = safeBoundedLength(activeSkills, 3);
  for (let i = 0; i < slotLimit; i += 1) {
    if (!safeHudHasIndex(activeSkills, i)) {
      continue;
    }
    const rawSk = safeHudProp<unknown>(activeSkills, String(i), null);
    if (!isSafeHudRecord(rawSk)) {
      continue;
    }
    const useCached = cachedSkills !== undefined && i < cachedSkills.count;
    const rowTarget = useCached
      ? cachedSkills.rowTargets[i]
      : safeHudProp<unknown>(rawSk, 'rowTarget', undefined);
    if (rowTarget !== 'back') {
      continue;
    }
    const isCastable = useCached
      ? cachedSkills.castables[i] !== false
      : safeHudProp<unknown>(rawSk, 'castable', true) !== false;
    if (!isCastable) {
      continue;
    }
    const rawCooldown = safeHudProp<unknown>(rawSk, 'cooldownRemaining', undefined);
    if (
      typeof rawCooldown === 'number' &&
      Number.isFinite(rawCooldown) &&
      Math.floor(rawCooldown) > 0
    ) {
      continue;
    }
    const rawBlocked = useCached
      ? cachedSkills.blockedReasons[i]
      : safeHudProp<unknown>(rawSk, 'blockedReason', undefined);
    if (typeof rawBlocked === 'string' && rawBlocked.trim().length > 0) {
      continue;
    }
    return firstBackFoe;
  }
  return null;
}

function resolveCurrentTargetFoe(
  battle: BattleView | null,
  preRead?: {
    readonly foes?: readonly UnitView[];
    readonly binding?: BattleView['binding'];
    readonly targetInstanceId?: unknown;
    readonly selectedTargetName?: unknown;
    readonly selectedTargetRow?: unknown;
  },
): UnitView | null {
  if (!isSafeHudRecord(battle)) {
    return null;
  }
  const foes =
    preRead?.foes !== undefined ? preRead.foes : safeHudProp<unknown>(battle, 'foes', null);
  if (!safeIsArray(foes)) {
    return null;
  }
  const foeLimit = safeBoundedLength(foes, MAX_HUD_BATTLE_UNITS);
  if (foeLimit === 0) {
    return null;
  }

  const rawBindingVal =
    preRead !== undefined && 'binding' in preRead
      ? preRead.binding
      : safeHudProp<unknown>(battle, 'binding', null);
  const binding = isSafeHudRecord(rawBindingVal)
    ? (rawBindingVal as unknown as NonNullable<BattleView['binding']> & {
        readonly targetId?: unknown;
      })
    : null;
  const rawBindingInstId =
    preRead !== undefined
      ? preRead.targetInstanceId
      : binding !== null
        ? safeHudProp<unknown>(binding, 'targetInstanceId', undefined)
        : undefined;
  const trimmedInstId = typeof rawBindingInstId === 'string' ? rawBindingInstId.trim() : '';
  const rawBindingLegacyId =
    trimmedInstId.length > 0 || binding === null
      ? undefined
      : safeHudProp<unknown>(binding, 'targetId', undefined);
  const trimmedLegacyId = typeof rawBindingLegacyId === 'string' ? rawBindingLegacyId.trim() : '';
  const rawTargetId = trimmedInstId.length > 0 ? trimmedInstId : trimmedLegacyId;

  const rawSelectedNameVal =
    preRead !== undefined
      ? preRead.selectedTargetName
      : safeHudProp<unknown>(battle, 'selectedTargetName', undefined);
  const rawSelectedName =
    typeof rawSelectedNameVal === 'string' ? rawSelectedNameVal.trim() : '';
  const rawSelectedRowVal =
    preRead !== undefined
      ? preRead.selectedTargetRow
      : safeHudProp<unknown>(battle, 'selectedTargetRow', undefined);
  const selectedRow =
    rawSelectedRowVal === 'front' || rawSelectedRowVal === 'back' ? rawSelectedRowVal : null;

  let firstLiving: UnitView | null = null;
  let nameRowMatch: UnitView | null = null;
  let nameOnlyMatch: UnitView | null = null;

  for (let i = 0; i < foeLimit; i += 1) {
    if (!safeHudHasIndex(foes, i)) {
      continue;
    }
    const rawFoe = safeHudProp<unknown>(foes, String(i), null);
    if (!isSafeHudRecord(rawFoe)) {
      continue;
    }
    const rawHp = safeHudProp<unknown>(rawFoe, 'hp', undefined);
    if (typeof rawHp !== 'number' || !Number.isFinite(rawHp) || Math.round(rawHp) <= 0) {
      continue;
    }
    const foe = rawFoe as unknown as UnitView;
    if (rawTargetId.length > 0 && safeHudProp<unknown>(rawFoe, 'instanceId', undefined) === rawTargetId) {
      return foe;
    }
    if (firstLiving === null) {
      firstLiving = foe;
    }
    if (rawSelectedName.length > 0 && safeHudProp<unknown>(rawFoe, 'name', undefined) === rawSelectedName) {
      if (
        selectedRow !== null &&
        safeHudProp<unknown>(rawFoe, 'row', undefined) === selectedRow &&
        nameRowMatch === null
      ) {
        nameRowMatch = foe;
      } else if (nameOnlyMatch === null) {
        nameOnlyMatch = foe;
      }
    }
  }

  return nameRowMatch ?? nameOnlyMatch ?? firstLiving;
}

function readOptionalUnitCombatStat(unit: UnitView, key: 'atk' | 'def'): number | null {
  const raw = safeHudProp<unknown>(unit, key, undefined);
  return typeof raw === 'number' && Number.isFinite(raw) ? safeInt(raw, 0) : null;
}

function resolveTargetSpd(unit: UnitView, battle: BattleView): number | null {
  const rawSpd = safeHudProp<unknown>(unit, 'spd', undefined);
  if (typeof rawSpd === 'number' && Number.isFinite(rawSpd)) {
    return safeInt(rawSpd, 0);
  }
  const unitInstanceId = safeHudProp<unknown>(unit, 'instanceId', undefined);
  if (typeof unitInstanceId !== 'string' || unitInstanceId.length === 0) {
    return null;
  }
  const turnOrder = safeHudProp<unknown>(battle, 'turnOrder', null);
  if (safeIsArray(turnOrder)) {
    const limit = safeBoundedLength(turnOrder, MAX_HUD_BATTLE_UNITS * 2);
    for (let i = 0; i < limit; i += 1) {
      if (!safeHudHasIndex(turnOrder, i)) {
        continue;
      }
      const slot = safeHudProp<unknown>(turnOrder, String(i), null);
      if (isSafeHudRecord(slot) && safeHudProp<unknown>(slot, 'instanceId', undefined) === unitInstanceId) {
        const slotSpd = safeHudProp<unknown>(slot, 'spd', undefined);
        if (typeof slotSpd === 'number' && Number.isFinite(slotSpd)) {
          return safeInt(slotSpd, 0);
        }
      }
    }
  }
  return null;
}

function resolveTargetIntent(unit: UnitView, battle: BattleView): EnemyIntentView | null {
  const unitInstanceId = safeHudProp<unknown>(unit, 'instanceId', undefined);
  if (typeof unitInstanceId !== 'string' || unitInstanceId.length === 0) {
    return null;
  }
  const enemyIntents = safeHudProp<unknown>(battle, 'enemyIntents', null);
  if (!safeIsArray(enemyIntents)) {
    return null;
  }
  const limit = safeBoundedLength(enemyIntents, MAX_HUD_BATTLE_UNITS * 2);
  for (let i = 0; i < limit; i += 1) {
    if (!safeHudHasIndex(enemyIntents, i)) {
      continue;
    }
    const intent = safeHudProp<unknown>(enemyIntents, String(i), null);
    if (isSafeHudRecord(intent) && safeHudProp<unknown>(intent, 'actorUid', undefined) === unitInstanceId) {
      return intent as unknown as EnemyIntentView;
    }
  }
  return null;
}

function getSafeAffixPolarityGlyph(polarity: unknown): string {
  if (
    typeof polarity === 'string' &&
    Object.prototype.hasOwnProperty.call(AFFIX_POLARITY_GLYPHS, polarity)
  ) {
    return AFFIX_POLARITY_GLYPHS[polarity as UnitView['affixes'][number]['polarity']];
  }
  return '◆';
}

function getSafeAffixPolarityLabel(polarity: unknown): string {
  if (
    typeof polarity === 'string' &&
    Object.prototype.hasOwnProperty.call(AFFIX_POLARITY_LABELS, polarity)
  ) {
    return AFFIX_POLARITY_LABELS[polarity as UnitView['affixes'][number]['polarity']];
  }
  return '词条';
}

function getSafeRelicCategory(category: unknown): RelicView['category'] | null {
  if (
    typeof category === 'string' &&
    Object.prototype.hasOwnProperty.call(RELIC_CATEGORY_LABELS, category)
  ) {
    return category as RelicView['category'];
  }
  return null;
}

function getSafeRelicCategoryLabel(category: unknown): string {
  const safeCategory = getSafeRelicCategory(category);
  return safeCategory !== null ? RELIC_CATEGORY_LABELS[safeCategory] : '遗物';
}

function getSafeFloorThemeToneClass(tone: unknown): string {
  if (
    typeof tone === 'string' &&
    Object.prototype.hasOwnProperty.call(FLOOR_THEME_TONE_CLASSES, tone)
  ) {
    return FLOOR_THEME_TONE_CLASSES[tone as FloorThemeTone];
  }
  return FLOOR_THEME_TONE_CLASSES.neutral;
}

const SKILL_ELEMENT_BY_ID: ReadonlyMap<string, ElementId> = new Map(
  CONTENT_PACK.skills
    .filter(
      (sk): sk is (typeof CONTENT_PACK.skills)[number] & { readonly element: ElementId } =>
        typeof sk.id === 'string' && isValidElementId(sk.element),
    )
    .map((sk) => [sk.id, sk.element]),
);

const SKILL_IS_OFFENSIVE_BY_ID: ReadonlyMap<string, boolean> = new Map(
  CONTENT_PACK.skills.map((sk) => [
    sk.id,
    sk.effect === 'damage' ||
      sk.effect === 'strip_shield' ||
      (Array.isArray(sk.effects) &&
        sk.effects.some(
          (eff) =>
            eff.kind === 'damage' ||
            eff.kind === 'strip_shield' ||
            (eff.kind === 'detonate_status' && eff.bonusEffect !== 'shield'),
        )),
  ]),
);

function getMinimapCssSize(): { readonly w: number; readonly h: number } {
  if (typeof window !== 'undefined') {
    if (window.innerWidth <= 1120 || window.innerHeight <= 680) {
      return MINIMAP_SIZE_COMPACT;
    }
    if (window.innerWidth >= 1680 && window.innerHeight >= 940) {
      return MINIMAP_SIZE_FHD;
    }
  }
  return MINIMAP_SIZE_DESKTOP;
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

function getHiDpiRatio(): number {
  const raw = typeof window !== 'undefined' ? window.devicePixelRatio : 1;
  if (!Number.isFinite(raw) || raw <= 0) {
    return 1;
  }
  return Math.min(raw, 2);
}

function detectOsReducedMotion(): boolean {
  try {
    return (
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches === true
    );
  } catch {
    return false;
  }
}

function prepareCanvas(
  canvas: HTMLCanvasElement,
  cssWidth: number,
  cssHeight: number,
): CanvasRenderingContext2D | null {
  const dpr = getHiDpiRatio();
  const targetW = Math.max(1, Math.round(cssWidth * dpr));
  const targetH = Math.max(1, Math.round(cssHeight * dpr));

  if (canvas.width !== targetW) {
    canvas.width = targetW;
  }
  if (canvas.height !== targetH) {
    canvas.height = targetH;
  }
  const cssWStr = `${cssWidth}px`;
  const cssHStr = `${cssHeight}px`;
  if (canvas.style.width !== cssWStr) {
    canvas.style.width = cssWStr;
  }
  if (canvas.style.height !== cssHStr) {
    canvas.style.height = cssHStr;
  }

  const ctx = canvas.getContext('2d');
  if (!ctx) {
    return null;
  }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, cssWidth, cssHeight);
  return ctx;
}

function clampPct(value: number): number {
  if (!Number.isFinite(value)) {
    return 0;
  }
  return Math.max(0, Math.min(100, value));
}

function volumeToPct(value: number | undefined, fallback: number): number {
  const raw = typeof value === 'number' && Number.isFinite(value) ? value : fallback;
  return clampPct(Math.round(raw * 100));
}

function parseSliderPct(rawValue: string, fallbackPct: number): number {
  const parsed = Number.parseFloat(rawValue);
  if (!Number.isFinite(parsed)) {
    return fallbackPct;
  }
  return clampPct(Math.round(parsed));
}

function formatScaleRatio(ratio: number): number {
  if (!Number.isFinite(ratio)) {
    return 0;
  }
  const clamped = Math.max(0, Math.min(1, ratio));
  return Number(clamped.toFixed(4));
}

function safeInt(value: number, min = 0, fallback = min): number {
  if (!Number.isFinite(value)) {
    return fallback;
  }
  return Math.max(min, Math.round(value));
}

function safeSignedInt(value: number, fallback = 0): number {
  if (!Number.isFinite(value)) {
    return fallback;
  }
  return Math.round(value);
}

function safeTrim(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

const HUD_CONTENTEDITABLE_SELECTOR =
  '[contenteditable=""], [contenteditable="true"], [contenteditable="plaintext-only"], [contenteditable="false"]';

function safeHudClosest(el: unknown, selector: string): unknown {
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

function safeHudGetAttribute(el: unknown, name: string): string | null {
  if (el === null || el === undefined || typeof el !== 'object') {
    return null;
  }
  try {
    const fn = (el as { readonly getAttribute?: unknown }).getAttribute;
    if (typeof fn !== 'function') {
      return null;
    }
    const val = (fn as (attr: string) => unknown).call(el, name);
    return typeof val === 'string' ? val : null;
  } catch {
    return null;
  }
}

function isHudNonElementNodeSafe(node: unknown): boolean {
  if (node === null || node === undefined || typeof node !== 'object') {
    return true;
  }
  if (typeof document !== 'undefined' && document !== null && node === document) {
    return true;
  }
  try {
    const nodeType = (node as { readonly nodeType?: unknown }).nodeType;
    if (typeof nodeType === 'number') {
      return nodeType !== 1;
    }
  } catch {
    // Fall through to duck-typed element detection.
  }
  let hasTagName = false;
  try {
    hasTagName = typeof (node as { readonly tagName?: unknown }).tagName === 'string';
  } catch {
    return false;
  }
  let hasClosest = false;
  try {
    hasClosest = typeof (node as { readonly closest?: unknown }).closest === 'function';
  } catch {
    return false;
  }
  let hasGetAttribute = false;
  try {
    hasGetAttribute =
      typeof (node as { readonly getAttribute?: unknown }).getAttribute === 'function';
  } catch {
    return false;
  }
  let hasHidden = false;
  try {
    const rawHidden = (node as { readonly hidden?: unknown }).hidden;
    hasHidden = typeof rawHidden === 'boolean' || typeof rawHidden === 'string';
  } catch {
    return false;
  }
  if (!hasTagName && !hasClosest && !hasGetAttribute && !hasHidden) {
    return getHudParentNodeSafe(node) !== null;
  }
  return false;
}

const EXTERNAL_INTERACTIVE_ROLES: ReadonlySet<string> = new Set([
  'button',
  'tab',
  'slider',
  'spinbutton',
  'menuitem',
  'menuitemradio',
  'menuitemcheckbox',
  'option',
  'checkbox',
  'radio',
  'switch',
  'textbox',
  'combobox',
  'listbox',
  'scrollbar',
  'link',
]);

function isExternalInteractiveFocusTarget(target: unknown): boolean {
  if (target === null || target === undefined || typeof target !== 'object') {
    return false;
  }
  if (
    typeof document !== 'undefined' &&
    document !== null &&
    (target === document || target === document.body || target === document.documentElement)
  ) {
    return false;
  }
  try {
    const rec = target as {
      readonly tagName?: unknown;
      readonly tabIndex?: unknown;
      readonly getAttribute?: unknown;
    };
    const tag = typeof rec.tagName === 'string' ? rec.tagName.trim().toUpperCase() : '';
    if (tag === 'BODY' || tag === 'HTML' || tag === 'CANVAS') {
      return false;
    }
    if (
      tag === 'BUTTON' ||
      tag === 'A' ||
      tag === 'INPUT' ||
      tag === 'SELECT' ||
      tag === 'TEXTAREA' ||
      tag === 'SUMMARY'
    ) {
      return true;
    }
    const getAttr = rec.getAttribute;
    if (typeof getAttr === 'function') {
      const rawRole = (getAttr as (this: unknown, name: string) => unknown).call(target, 'role');
      if (typeof rawRole === 'string' && EXTERNAL_INTERACTIVE_ROLES.has(rawRole.trim().toLowerCase())) {
        return true;
      }
      const rawTabIndex = (getAttr as (this: unknown, name: string) => unknown).call(
        target,
        'tabindex',
      );
      if (typeof rawTabIndex === 'string' && rawTabIndex.trim().length > 0) {
        const parsed = Number(rawTabIndex.trim());
        if (Number.isFinite(parsed) && parsed >= 0) {
          return true;
        }
      }
    }
    if (typeof rec.tabIndex === 'number' && Number.isFinite(rec.tabIndex) && rec.tabIndex >= 0) {
      return true;
    }
    return false;
  } catch {
    // Fail-closed on hostile DOM proxies so external widgets are never hijacked.
    return true;
  }
}

function isVisibleConnectedEditable(target: unknown): boolean {
  if (target === null || target === undefined || typeof target !== 'object') {
    return false;
  }
  if (typeof document !== 'undefined' && document !== null && target === document) {
    return false;
  }

  let cur: unknown = target;
  let firstElement: unknown = null;
  let targetContentEditable = false;
  let resolvedEditable: boolean | null = null;
  let hops = 0;
  const seen = new Set<unknown>();
  while (cur !== null && cur !== undefined && typeof cur === 'object' && hops < 32) {
    if (seen.has(cur)) {
      break;
    }
    seen.add(cur);
    if (isHudNonElementNodeSafe(cur)) {
      if (cur === target) {
        try {
          if ((cur as { readonly isContentEditable?: unknown }).isContentEditable === true) {
            targetContentEditable = true;
          }
        } catch {
          // Ignore throwing isContentEditable getter.
        }
      }
      cur = getHudParentNodeSafe(cur);
      hops += 1;
      continue;
    }
    if (firstElement === null) {
      firstElement = cur;
    }
    try {
      const rawTag = (cur as { readonly tagName?: unknown }).tagName;
      const tag = typeof rawTag === 'string' ? rawTag.trim().toUpperCase() : '';
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') {
        resolvedEditable = true;
        break;
      }
    } catch {
      // Continue checking contenteditable independently on hostile stubs.
    }
    const ceAttr = safeHudGetAttribute(cur, 'contenteditable');
    if (ceAttr !== null) {
      const norm = ceAttr.trim().toLowerCase();
      if (norm === '' || norm === 'true' || norm === 'plaintext-only') {
        resolvedEditable = true;
        break;
      }
      if (norm === 'false') {
        resolvedEditable = false;
        break;
      }
    }
    try {
      if ((cur as { readonly isContentEditable?: unknown }).isContentEditable === true) {
        resolvedEditable = true;
        break;
      }
    } catch {
      // Ignore throwing isContentEditable getter.
    }
    cur = getHudParentNodeSafe(cur);
    hops += 1;
  }

  if (resolvedEditable === null && firstElement !== null) {
    const nearestCe = safeHudClosest(firstElement, HUD_CONTENTEDITABLE_SELECTOR);
    if (nearestCe !== null && nearestCe !== undefined) {
      const nearestAttr = safeHudGetAttribute(nearestCe, 'contenteditable');
      if (nearestAttr !== null) {
        const norm = nearestAttr.trim().toLowerCase();
        resolvedEditable = norm === '' || norm === 'true' || norm === 'plaintext-only';
      } else {
        try {
          resolvedEditable =
            (nearestCe as { readonly isContentEditable?: unknown }).isContentEditable === true;
        } catch {
          resolvedEditable = false;
        }
      }
    }
  }

  const isEditable = resolvedEditable !== null ? resolvedEditable : targetContentEditable;
  if (!isEditable) {
    return false;
  }

  try {
    if ((target as { readonly isConnected?: unknown }).isConnected === false) {
      return false;
    }
  } catch {
    // Ignore restricted/throwing isConnected getter on stubs.
  }

  const inspectNode = firstElement ?? target;
  if (typeof document !== 'undefined' && document !== null && inspectNode === document) {
    return false;
  }
  if (safeHudClosest(inspectNode, '[hidden]') != null) {
    return false;
  }

  let visCur: unknown = inspectNode;
  let visHops = 0;
  const visSeen = new Set<unknown>();
  while (visCur !== null && visCur !== undefined && typeof visCur === 'object' && visHops < 32) {
    if (visSeen.has(visCur)) {
      break;
    }
    visSeen.add(visCur);
    if (visCur !== inspectNode && isHudNonElementNodeSafe(visCur)) {
      break;
    }
    const nodeObj = visCur as {
      readonly isConnected?: unknown;
      readonly hidden?: unknown;
    };
    try {
      if (nodeObj.isConnected === false) {
        return false;
      }
    } catch {
      // Ignore restricted/throwing isConnected getter on stubs.
    }
    try {
      if (
        nodeObj.hidden === true ||
        (typeof nodeObj.hidden === 'string' && nodeObj.hidden.length > 0)
      ) {
        return false;
      }
    } catch {
      // Ignore restricted/throwing hidden getter on stubs.
    }
    if (safeHudGetAttribute(visCur, 'hidden') !== null) {
      return false;
    }
    visCur = getHudParentNodeSafe(visCur);
    visHops += 1;
  }
  return true;
}

function isTargetContainedIn(parent: HTMLElement, target: EventTarget | null): boolean {
  if (target === null || target === undefined || typeof target !== 'object') {
    return false;
  }
  if (target === parent) {
    return true;
  }
  try {
    if (
      typeof Node === 'function' &&
      target instanceof Node &&
      typeof parent.contains === 'function'
    ) {
      return parent.contains(target);
    }
  } catch {
    // Fall back to parentNode traversal on hostile or cross-realm targets.
  }
  let cur: unknown = getHudParentNodeSafe(target);
  let hops = 0;
  while (cur !== null && cur !== undefined && typeof cur === 'object' && hops < 64) {
    if (cur === parent) {
      return true;
    }
    const next = getHudParentNodeSafe(cur);
    if (next === cur) {
      return false;
    }
    cur = next;
    hops += 1;
  }
  return false;
}

function getHudParentNodeSafe(node: unknown): unknown {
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

function readHudDataAttrSafe(el: unknown, datasetKey: string, attrName: string): string | null {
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

function setHudDataAttrSafe(
  el: HTMLElement,
  datasetKey: string,
  attrName: string,
  value: string,
): void {
  try {
    const ds = (el as { readonly dataset?: Record<string, string> | null }).dataset;
    if (ds !== null && ds !== undefined && typeof ds === 'object') {
      ds[datasetKey] = value;
    }
  } catch {
    // Fall back to setAttribute when dataset is missing or restricted.
  }
  try {
    el.setAttribute?.(attrName, value);
  } catch {
    // Ignore hostile setAttribute stub.
  }
}

function hasElementChildrenSafe(el: unknown): boolean {
  if (el === null || el === undefined || typeof el !== 'object') {
    return false;
  }
  try {
    const ch = (el as { readonly children?: { readonly length?: unknown } | null }).children;
    return ch != null && typeof ch.length === 'number' && ch.length > 0;
  } catch {
    return false;
  }
}

function hasClosestMethodSafe(value: unknown): boolean {
  if (value === null || value === undefined || typeof value !== 'object') {
    return false;
  }
  try {
    return typeof (value as { readonly closest?: unknown }).closest === 'function';
  } catch {
    return false;
  }
}

function isHudButtonElementLike(value: unknown): value is HTMLButtonElement {
  if (value === null || value === undefined || typeof value !== 'object') {
    return false;
  }
  let tagName: string | null = null;
  try {
    const rawTag = (value as { readonly tagName?: unknown }).tagName;
    if (typeof rawTag === 'string' && rawTag.length > 0) {
      tagName = rawTag.toUpperCase();
    }
  } catch {
    tagName = null;
  }
  if (tagName !== null) {
    return tagName === 'BUTTON';
  }
  try {
    if (typeof HTMLButtonElement === 'function' && value instanceof HTMLButtonElement) {
      return true;
    }
  } catch {
    // Ignore hostile or cross-realm HTMLButtonElement[Symbol.hasInstance].
  }
  return false;
}

function isAsciiWhitespaceCode(code: number): boolean {
  return code === 32 || code === 9 || code === 10 || code === 12 || code === 13;
}

function hasCssClassToken(rawClass: string, token: string): boolean {
  const tokenLen = token.length;
  const rawLen = rawClass.length;
  if (tokenLen === 0 || rawLen < tokenLen) {
    return false;
  }
  let idx = rawClass.indexOf(token);
  while (idx !== -1) {
    const startOk = idx === 0 || isAsciiWhitespaceCode(rawClass.charCodeAt(idx - 1));
    const endIdx = idx + tokenLen;
    const endOk = endIdx === rawLen || isAsciiWhitespaceCode(rawClass.charCodeAt(endIdx));
    if (startOk && endOk) {
      return true;
    }
    idx = rawClass.indexOf(token, idx + 1);
  }
  return false;
}

function hasHudCssClassSafe(el: unknown, token: string): boolean {
  if (el === null || el === undefined || typeof el !== 'object') {
    return false;
  }
  try {
    return hasElementClass(el as HTMLElement, token);
  } catch {
    // Fall through to className check if a hostile classList getter threw.
  }
  try {
    const rawClass = (el as { readonly className?: unknown }).className;
    if (typeof rawClass === 'string' && rawClass.length > 0) {
      return hasCssClassToken(rawClass, token);
    }
  } catch {
    // Ignore hostile className.
  }
  return false;
}

function isHudDomElementLikeSafe(value: unknown): boolean {
  if (value === null || value === undefined || typeof value !== 'object') {
    return false;
  }
  try {
    const candidate = value as {
      readonly tagName?: unknown;
      readonly nodeType?: unknown;
      readonly className?: unknown;
    };
    if (
      (typeof candidate.tagName === 'string' && candidate.tagName.length > 0) ||
      typeof candidate.nodeType === 'number' ||
      typeof candidate.className === 'string' ||
      'classList' in candidate
    ) {
      return true;
    }
  } catch {
    // Hostile DOM-like getter -> treat conservatively as DOM-like so containment is enforced.
    return true;
  }
  try {
    if (typeof Node === 'function' && value instanceof Node) {
      return true;
    }
  } catch {
    // Ignore hostile or cross-realm Node[Symbol.hasInstance].
  }
  try {
    if (typeof Element === 'function' && value instanceof Element) {
      return true;
    }
  } catch {
    // Ignore hostile or cross-realm Element[Symbol.hasInstance].
  }
  try {
    if (typeof HTMLElement === 'function' && value instanceof HTMLElement) {
      return true;
    }
  } catch {
    // Ignore hostile or cross-realm HTMLElement[Symbol.hasInstance].
  }
  return false;
}

function hasCleanAbsentParent(value: unknown): boolean {
  if (value === null || value === undefined || typeof value !== 'object') {
    return false;
  }
  try {
    const rec = value as { readonly parentElement?: unknown; readonly parentNode?: unknown };
    const parentEl = rec.parentElement;
    if (parentEl !== null && parentEl !== undefined) {
      return false;
    }
    const parentNode = rec.parentNode;
    if (parentNode !== null && parentNode !== undefined) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

function isValidHudBadgeClosestMatch(
  partyStrip: HTMLElement,
  closestHost: unknown,
  matched: unknown,
  badgeClass: string,
): boolean {
  if (matched === null || matched === undefined || matched === partyStrip || typeof matched !== 'object') {
    return false;
  }
  if (isHudDomElementLikeSafe(matched) || !hasCleanAbsentParent(matched)) {
    return hasHudCssClassSafe(matched, badgeClass) && isTargetContainedIn(partyStrip, matched as EventTarget);
  }
  return !isHudDomElementLikeSafe(closestHost) && hasCleanAbsentParent(closestHost);
}

function findHudAncestorWithDataAttr(
  target: unknown,
  boundary: HTMLElement,
  selector: string,
  datasetKey: string,
  attrName: string,
  requireButton: boolean,
): HTMLElement | null {
  if (target === null || target === undefined || typeof target !== 'object') {
    return null;
  }
  let cur: unknown = target;
  let hops = 0;
  let hitBoundary = false;
  let matchedInWalk: unknown = null;
  let firstElementForClosest: unknown = null;
  while (cur !== null && cur !== undefined && typeof cur === 'object' && hops < 64) {
    if (cur === boundary) {
      hitBoundary = true;
      break;
    }
    if (
      matchedInWalk === null &&
      (!requireButton || isHudButtonElementLike(cur)) &&
      readHudDataAttrSafe(cur, datasetKey, attrName) !== null
    ) {
      matchedInWalk = cur;
    }
    if (firstElementForClosest === null && hasClosestMethodSafe(cur)) {
      firstElementForClosest = cur;
    }
    const next = getHudParentNodeSafe(cur);
    if (next === cur) {
      break;
    }
    cur = next;
    hops += 1;
  }
  if (matchedInWalk !== null) {
    return hitBoundary || (hops >= 64 && isTargetContainedIn(boundary, matchedInWalk as EventTarget))
      ? (matchedInWalk as HTMLElement)
      : null;
  }
  if (!hitBoundary && firstElementForClosest !== null) {
    try {
      const closestFn = (firstElementForClosest as { readonly closest?: unknown }).closest;
      if (typeof closestFn === 'function') {
        const matched = (closestFn as (sel: string) => unknown).call(
          firstElementForClosest,
          selector,
        );
        if (
          matched !== null &&
          matched !== undefined &&
          matched !== boundary &&
          typeof matched === 'object' &&
          (!requireButton || isHudButtonElementLike(matched)) &&
          readHudDataAttrSafe(matched, datasetKey, attrName) !== null &&
          isTargetContainedIn(boundary, matched as EventTarget)
        ) {
          return matched as HTMLElement;
        }
      }
    } catch {
      // Ignore hostile closest() stub.
    }
  }
  return null;
}

function drawPlayerDiamond(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  radius: number,
  withHalo: boolean,
): void {
  ctx.save();
  try {
    if (withHalo) {
      ctx.fillStyle = MINIMAP_PLAYER_HALO_FILL;
      ctx.beginPath();
      ctx.arc(cx, cy, radius * 1.9, 0, Math.PI * 2);
      ctx.fill();

      // Subtle concentric outer lantern beacon ring so player stands out in dark Room-1 abyss
      ctx.strokeStyle = MINIMAP_PLAYER_BEACON_STROKE;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.arc(cx, cy, radius * 2.8, 0, Math.PI * 2);
      ctx.stroke();
    }

    ctx.beginPath();
    ctx.moveTo(cx, cy - radius);
    ctx.lineTo(cx + radius, cy);
    ctx.lineTo(cx, cy + radius);
    ctx.lineTo(cx - radius, cy);
    ctx.closePath();
    ctx.fillStyle = PALETTE.amberBright;
    ctx.fill();
    ctx.lineWidth = 1.25;
    ctx.strokeStyle = PALETTE.inkDeep;
    ctx.stroke();

    ctx.fillStyle = PALETTE.inkDeep;
    ctx.beginPath();
    ctx.arc(cx, cy, Math.max(1, radius * 0.26), 0, Math.PI * 2);
    ctx.fill();
  } finally {
    ctx.restore();
  }
}

function drawVaultMarker(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  size: number,
): void {
  if (!Number.isFinite(cx) || !Number.isFinite(cy) || !Number.isFinite(size) || size <= 0) {
    return;
  }
  const r = size * 0.44;
  ctx.save();
  try {
    ctx.translate(cx, cy);
    ctx.lineCap = 'square';
    ctx.lineJoin = 'miter';

    // Bronze-amber chamfered coffer / diamond-chest silhouette (>= 4.5:1 on all 5 floors & 4 vision modes)
    const halfW = 0.94 * r;
    const lidTopW = 0.62 * r;
    const baseW = 0.84 * r;
    const topY = -0.74 * r;
    const shoulderY = -0.18 * r;
    const bottomY = 0.74 * r;

    ctx.beginPath();
    ctx.moveTo(-lidTopW, topY);
    ctx.lineTo(lidTopW, topY);
    ctx.lineTo(halfW, shoulderY);
    ctx.lineTo(baseW, bottomY);
    ctx.lineTo(-baseW, bottomY);
    ctx.lineTo(-halfW, shoulderY);
    ctx.closePath();
    ctx.fillStyle = PALETTE.amberBright;
    ctx.fill();
    ctx.lineWidth = 1.15;
    ctx.strokeStyle = PALETTE.inkDeep;
    ctx.stroke();

    // Recessed dark lid seam & diamond lock housing framing the jade core
    const seamY = -0.12 * r;
    ctx.strokeStyle = PALETTE.inkDeep;
    ctx.lineWidth = Math.max(1.1, size * 0.11);
    ctx.beginPath();
    ctx.moveTo(-halfW * 0.88, seamY);
    ctx.lineTo(halfW * 0.88, seamY);
    ctx.stroke();

    const lockR = Math.max(1.6, 0.42 * r);
    ctx.fillStyle = PALETTE.inkDeep;
    ctx.beginPath();
    ctx.moveTo(0, seamY - lockR);
    ctx.lineTo(lockR * 1.05, seamY);
    ctx.lineTo(0, seamY + lockR * 1.15);
    ctx.lineTo(-lockR * 1.05, seamY);
    ctx.closePath();
    ctx.fill();

    // Crisp jade-bright inner core crossbar & jewel dot
    const coreR = Math.max(1.0, 0.23 * r);
    ctx.strokeStyle = PALETTE.jadeBright;
    ctx.lineWidth = Math.max(1, size * 0.09);
    ctx.beginPath();
    ctx.moveTo(-coreR * 1.45, seamY);
    ctx.lineTo(coreR * 1.45, seamY);
    ctx.stroke();

    ctx.fillStyle = PALETTE.jadeBright;
    ctx.beginPath();
    ctx.arc(0, seamY, coreR, 0, Math.PI * 2);
    ctx.fill();
  } finally {
    ctx.restore();
  }
}

function collectMinimapHearthSnapshots(
  dungeon: DungeonView,
  cols: number,
  rows: number,
  out: number[],
  preResolvedFloor?: number,
): void {
  out.length = 0;
  let resolvedFloor = 0;
  try {
    resolvedFloor =
      preResolvedFloor !== undefined ? preResolvedFloor : resolveFloorNumber(dungeon.floor);
  } catch {
    return;
  }
  // Strict 1F-only gate matching tiles.ts:28452 & liveAdapter.ts:13384 (0 reads of courtyardHearths on 2F..5F)
  if (resolvedFloor !== 1) {
    return;
  }
  let rawHearths: DungeonView['courtyardHearths'];
  let isArr = false;
  let rawLen = 0;
  try {
    rawHearths = dungeon.courtyardHearths;
    if (Array.isArray(rawHearths)) {
      isArr = true;
      rawLen = rawHearths.length;
    }
  } catch {
    return;
  }
  if (!isArr || !Number.isFinite(rawLen) || rawLen <= 0) {
    return;
  }
  const limit = Math.min(Math.floor(rawLen), MAX_MINIMAP_COURTYARD_HEARTHS);
  for (let i = 0; i < limit; i += 1) {
    let rawX: unknown;
    let rawY: unknown;
    let rawState: unknown;
    let stateCode = 0;
    let coordsValid = false;
    try {
      if (!Object.prototype.hasOwnProperty.call(rawHearths, i)) {
        continue;
      }
      const item = rawHearths![i];
      if (item == null || typeof item !== 'object') {
        continue;
      }
      rawX = item.x;
      rawY = item.y;
      if (
        typeof rawX !== 'number' ||
        typeof rawY !== 'number' ||
        !Number.isInteger(rawX) ||
        !Number.isInteger(rawY) ||
        rawX < 0 ||
        rawX >= cols ||
        rawY < 0 ||
        rawY >= rows
      ) {
        continue;
      }
      coordsValid = true;
      rawState = item.state;
      if (rawState === 'dim') {
        stateCode = MINIMAP_HEARTH_STATE_DIM;
      } else if (rawState === 'embers') {
        stateCode = MINIMAP_HEARTH_STATE_EMBERS;
      } else if (rawState === 'kindled') {
        const rawTurns: unknown = item.turnsRemaining;
        let turnsOk = false;
        if (rawTurns === undefined) {
          turnsOk = true;
        } else if (typeof rawTurns === 'number' && Number.isFinite(rawTurns)) {
          const floored = Math.floor(rawTurns);
          turnsOk = floored > 0 && Number.isSafeInteger(floored);
        }
        stateCode = turnsOk ? MINIMAP_HEARTH_STATE_KINDLED : MINIMAP_HEARTH_STATE_EMBERS;
      }
    } catch {
      stateCode = 0;
    }
    if (!coordsValid) {
      continue;
    }
    const hx = (rawX as number) + 0;
    const hy = (rawY as number) + 0;
    let existingIdx = -1;
    for (let j = 0; j < out.length; j += MINIMAP_HEARTH_STRIDE) {
      if (out[j] === hx && out[j + 1] === hy) {
        existingIdx = j;
        break;
      }
    }
    if (stateCode === 0) {
      // Last-wins tombstone: invalid duplicate at same (hx, hy) clears any earlier entry
      if (existingIdx >= 0) {
        const lastStart = out.length - MINIMAP_HEARTH_STRIDE;
        if (existingIdx !== lastStart) {
          out[existingIdx] = out[lastStart]!;
          out[existingIdx + 1] = out[lastStart + 1]!;
          out[existingIdx + 2] = out[lastStart + 2]!;
          out[existingIdx + 3] = out[lastStart + 3]!;
        }
        out.length = lastStart;
      }
      continue;
    }
    if (existingIdx >= 0) {
      out[existingIdx + 2] = stateCode;
      out[existingIdx + 3] = 0;
    } else {
      out.push(hx, hy, stateCode, 0);
    }
  }
}

function drawCourtyardHearthMinimapMarker(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  size: number,
  stateCode: number,
): void {
  if (!Number.isFinite(cx) || !Number.isFinite(cy) || !Number.isFinite(size) || size <= 0) {
    return;
  }
  const r = Math.max(2.6, size * 0.36);
  ctx.save();
  try {
    if (stateCode === MINIMAP_HEARTH_STATE_KINDLED) {
      // Warm radiant halo + dark ink backing + upright bright-amber flame diamond + hot cream core
      ctx.fillStyle = MINIMAP_HEARTH_KINDLED_HALO;
      ctx.beginPath();
      ctx.arc(cx, cy, Math.max(4.4, size * 0.62), 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = PALETTE.inkDeep;
      ctx.beginPath();
      ctx.arc(cx, cy, r * 1.18, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = PALETTE.amberBright;
      ctx.beginPath();
      ctx.moveTo(cx, cy - r * 1.12);
      ctx.lineTo(cx + r * 0.82, cy + r * 0.14);
      ctx.lineTo(cx, cy + r * 0.96);
      ctx.lineTo(cx - r * 0.82, cy + r * 0.14);
      ctx.closePath();
      ctx.fill();

      ctx.fillStyle = PALETTE.textPrimary;
      ctx.beginPath();
      ctx.arc(cx, cy + r * 0.08, Math.max(1.2, r * 0.36), 0, Math.PI * 2);
      ctx.fill();
    } else if (stateCode === MINIMAP_HEARTH_STATE_EMBERS) {
      // Dark backing + warm amber-ochre ring + glowing amber center ember pip
      ctx.fillStyle = PALETTE.inkDeep;
      ctx.beginPath();
      ctx.arc(cx, cy, r * 1.14, 0, Math.PI * 2);
      ctx.fill();

      ctx.strokeStyle = PALETTE.amberPrimary;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(cx, cy, r * 0.86, 0, Math.PI * 2);
      ctx.stroke();

      ctx.fillStyle = PALETTE.amberBright;
      ctx.beginPath();
      ctx.arc(cx, cy, Math.max(1.2, r * 0.38), 0, Math.PI * 2);
      ctx.fill();
    } else {
      // Dim unlit stone hearth: dark backing + crisp hollow moonlight-slate stone octagon rim
      ctx.fillStyle = PALETTE.inkDeep;
      ctx.beginPath();
      ctx.arc(cx, cy, r * 1.14, 0, Math.PI * 2);
      ctx.fill();

      const h = r * 0.84;
      const cut = h * 0.42;
      ctx.strokeStyle = MINIMAP_HEARTH_DIM_STONE;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(cx - cut, cy - h);
      ctx.lineTo(cx + cut, cy - h);
      ctx.lineTo(cx + h, cy - cut);
      ctx.lineTo(cx + h, cy + cut);
      ctx.lineTo(cx + cut, cy + h);
      ctx.lineTo(cx - cut, cy + h);
      ctx.lineTo(cx - h, cy + cut);
      ctx.lineTo(cx - h, cy - cut);
      ctx.closePath();
      ctx.stroke();
    }
  } finally {
    ctx.restore();
  }
}

function collectMinimapBrazierSnapshots(
  dungeon: DungeonView,
  cols: number,
  rows: number,
  out: number[],
  preResolvedFloor?: number,
): void {
  out.length = 0;
  let resolvedFloor = 0;
  try {
    resolvedFloor =
      preResolvedFloor !== undefined ? preResolvedFloor : resolveFloorNumber(dungeon.floor);
  } catch {
    return;
  }
  // Strict 2F-only gate matching 2F stele_mist rule (0 reads of dungeon.steleBraziers on 1F/3F..5F)
  if (resolvedFloor !== 2) {
    return;
  }
  let rawBraziers: DungeonView['steleBraziers'];
  let isArr = false;
  let rawLen = 0;
  try {
    rawBraziers = dungeon.steleBraziers;
    if (Array.isArray(rawBraziers)) {
      isArr = true;
      rawLen = rawBraziers.length;
    }
  } catch {
    return;
  }
  if (!isArr || !Number.isFinite(rawLen) || rawLen <= 0) {
    return;
  }
  const limit = Math.min(Math.floor(rawLen), MAX_MINIMAP_STELE_BRAZIERS);
  for (let i = 0; i < limit; i += 1) {
    let rawX: unknown;
    let rawY: unknown;
    let rawState: unknown;
    let stateCode = 0;
    let coordsValid = false;
    try {
      if (!Object.prototype.hasOwnProperty.call(rawBraziers, i)) {
        continue;
      }
      const item = rawBraziers![i];
      if (item == null || typeof item !== 'object') {
        continue;
      }
      rawX = item.x;
      rawY = item.y;
      if (
        typeof rawX !== 'number' ||
        typeof rawY !== 'number' ||
        !Number.isInteger(rawX) ||
        !Number.isInteger(rawY) ||
        rawX < 0 ||
        rawX >= cols ||
        rawY < 0 ||
        rawY >= rows
      ) {
        continue;
      }
      coordsValid = true;
      rawState = item.state;
      if (rawState === 'unlit') {
        stateCode = MINIMAP_BRAZIER_STATE_UNLIT;
      } else if (rawState === 'spent') {
        stateCode = MINIMAP_BRAZIER_STATE_SPENT;
      } else if (rawState === 'lit') {
        const rawTurns: unknown = item.turnsRemaining;
        let turnsOk = false;
        if (rawTurns === undefined) {
          turnsOk = true;
        } else if (typeof rawTurns === 'number' && Number.isFinite(rawTurns)) {
          const floored = Math.floor(rawTurns);
          turnsOk = floored > 0 && Number.isSafeInteger(floored);
        }
        stateCode = turnsOk ? MINIMAP_BRAZIER_STATE_LIT : MINIMAP_BRAZIER_STATE_SPENT;
      }
    } catch {
      stateCode = 0;
    }
    if (!coordsValid) {
      continue;
    }
    const bx = (rawX as number) + 0;
    const by = (rawY as number) + 0;
    let existingIdx = -1;
    for (let j = 0; j < out.length; j += MINIMAP_BRAZIER_STRIDE) {
      if (out[j] === bx && out[j + 1] === by) {
        existingIdx = j;
        break;
      }
    }
    if (stateCode === 0) {
      // Last-wins tombstone: invalid duplicate at same (bx, by) clears any earlier entry
      if (existingIdx >= 0) {
        const lastStart = out.length - MINIMAP_BRAZIER_STRIDE;
        if (existingIdx !== lastStart) {
          out[existingIdx] = out[lastStart]!;
          out[existingIdx + 1] = out[lastStart + 1]!;
          out[existingIdx + 2] = out[lastStart + 2]!;
          out[existingIdx + 3] = out[lastStart + 3]!;
        }
        out.length = lastStart;
      }
      continue;
    }
    if (existingIdx >= 0) {
      out[existingIdx + 2] = stateCode;
      out[existingIdx + 3] = 0;
    } else {
      out.push(bx, by, stateCode, 0);
    }
  }
}

function drawSteleBrazierMinimapMarker(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  size: number,
  stateCode: number,
): void {
  if (!Number.isFinite(cx) || !Number.isFinite(cy) || !Number.isFinite(size) || size <= 0) {
    return;
  }
  const r = Math.max(2.6, size * 0.36);
  ctx.save();
  try {
    if (stateCode === MINIMAP_BRAZIER_STATE_LIT) {
      // R69-B9E (16781 R142 Top #4): Lit stele brazier frames the amber flame inside a crisp #D8E0F0 illuminated cool-stone square bezel (1.5px),
      // unifying all 3 brazier states (unlit #C4D0E8 / lit #D8E0F0 / spent #A8B8D4) & 12x12 古炉 legend in the square stone family with zero 我方/出口 amber-diamond collision
      ctx.fillStyle = MINIMAP_BRAZIER_LIT_HALO;
      ctx.beginPath();
      ctx.arc(cx, cy, Math.max(4.4, size * 0.62), 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = PALETTE.bgAbyss;
      ctx.beginPath();
      ctx.arc(cx, cy, r * 1.18, 0, Math.PI * 2);
      ctx.fill();

      const h = r * 0.94;
      ctx.strokeStyle = MINIMAP_BRAZIER_LIT_STONE;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(cx - h, cy - h);
      ctx.lineTo(cx + h, cy - h);
      ctx.lineTo(cx + h, cy + h);
      ctx.lineTo(cx - h, cy + h);
      ctx.closePath();
      ctx.stroke();

      ctx.fillStyle = PALETTE.amberBright;
      ctx.beginPath();
      ctx.moveTo(cx, cy - r * 0.68);
      ctx.lineTo(cx + r * 0.54, cy + r * 0.06);
      ctx.lineTo(cx, cy + r * 0.62);
      ctx.lineTo(cx - r * 0.54, cy + r * 0.06);
      ctx.closePath();
      ctx.fill();

      ctx.fillStyle = PALETTE.textPrimary;
      ctx.beginPath();
      ctx.arc(cx, cy + r * 0.04, Math.max(1.1, r * 0.3), 0, Math.PI * 2);
      ctx.fill();
    } else if (stateCode === MINIMAP_BRAZIER_STATE_SPENT) {
      // R69-B9B (16781 R140 Top #3): Spent stele brazier stays in the square stone brazier family:
      // #0B0F1A backing disc + hollow #A8B8D4 muted-slate stone square frame (1.5px) + #E2A44F warm ash-ember center square pip
      // (zero #68C3B7 circular ring collision with Sanctuary 憩息, distinct from unlit empty square, lit flame diamond & 1F octagonal/circular hearths)
      ctx.fillStyle = PALETTE.bgAbyss;
      ctx.beginPath();
      ctx.arc(cx, cy, r * 1.14, 0, Math.PI * 2);
      ctx.fill();

      const h = r * 0.82;
      ctx.strokeStyle = '#A8B8D4';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(cx - h, cy - h);
      ctx.lineTo(cx + h, cy - h);
      ctx.lineTo(cx + h, cy + h);
      ctx.lineTo(cx - h, cy + h);
      ctx.closePath();
      ctx.stroke();

      const p = Math.max(1.0, r * 0.34);
      ctx.fillStyle = PALETTE.amberPrimary;
      ctx.fillRect(cx - p, cy - p, p * 2, p * 2);
    } else {
      // Unlit stele brazier: #0B0F1A backing disc + hollow #C4D0E8 cool stone square frame (1.5px, empty center)
      ctx.fillStyle = PALETTE.bgAbyss;
      ctx.beginPath();
      ctx.arc(cx, cy, r * 1.14, 0, Math.PI * 2);
      ctx.fill();

      const h = r * 0.82;
      ctx.strokeStyle = MINIMAP_BRAZIER_UNLIT_STONE;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(cx - h, cy - h);
      ctx.lineTo(cx + h, cy - h);
      ctx.lineTo(cx + h, cy + h);
      ctx.lineTo(cx - h, cy + h);
      ctx.closePath();
      ctx.stroke();
    }
  } finally {
    ctx.restore();
  }
}

function drawMinimapSurveyFrame(
  ctx: CanvasRenderingContext2D,
  minimapW: number,
  minimapH: number,
  offsetX: number,
  offsetY: number,
  gridW: number,
  gridH: number,
): void {
  ctx.save();
  try {
    const inset = 2.5;
    const left = inset;
    const top = inset;
    const right = minimapW - inset;
    const bottom = minimapH - inset;
    const arm = Math.max(6, Math.min(9, Math.floor(Math.min(minimapW, minimapH) * 0.065)));

    // 1. Crisp 1px sumi-ink architectural L-bracket corner ticks inside the minimap viewport border
    ctx.strokeStyle = MINIMAP_CORNER_OUTER_STROKE;
    ctx.lineWidth = 1;
    ctx.beginPath();
    // Top-left
    ctx.moveTo(left, top + arm);
    ctx.lineTo(left, top);
    ctx.lineTo(left + arm, top);
    // Top-right
    ctx.moveTo(right - arm, top);
    ctx.lineTo(right, top);
    ctx.lineTo(right, top + arm);
    // Bottom-left
    ctx.moveTo(left, bottom - arm);
    ctx.lineTo(left, bottom);
    ctx.lineTo(left + arm, bottom);
    // Bottom-right
    ctx.moveTo(right - arm, bottom);
    ctx.lineTo(right, bottom);
    ctx.lineTo(right, bottom - arm);
    ctx.stroke();

    // 2. Subtle warm-amber inner corner ticks + 4 cardinal midpoint survey ticks + grid corner accents
    const innerInset = inset + 2;
    const iLeft = innerInset;
    const iTop = innerInset;
    const iRight = minimapW - innerInset;
    const iBottom = minimapH - innerInset;
    const innerArm = Math.max(3, arm - 4);
    const midX = Math.floor(minimapW / 2) + 0.5;
    const midY = Math.floor(minimapH / 2) + 0.5;
    const tickLen = 3;

    // Dungeon grid architectural border (>= 3.0:1 against bgAbyss)
    const gx0 = offsetX - 0.5;
    const gy0 = offsetY - 0.5;
    const gx1 = offsetX + gridW + 0.5;
    const gy1 = offsetY + gridH + 0.5;
    ctx.strokeStyle = MINIMAP_GRID_FRAME_STROKE;
    ctx.lineWidth = 1;
    ctx.strokeRect(gx0, gy0, gridW + 1, gridH + 1);

    const gridArm = Math.max(3, Math.min(4, Math.floor(Math.min(gridW, gridH) * 0.08)));
    const hasInnerCornerRoom = offsetX > innerInset + 2 || offsetY > innerInset + 2;
    ctx.strokeStyle = MINIMAP_SURVEY_AMBER_STROKE;
    ctx.lineWidth = 1;
    ctx.beginPath();
    // Inner viewport corner accent ticks (skipped only if grid border sits flush against both axes)
    if (hasInnerCornerRoom) {
      ctx.moveTo(iLeft, iTop + innerArm);
      ctx.lineTo(iLeft, iTop);
      ctx.lineTo(iLeft + innerArm, iTop);
      ctx.moveTo(iRight - innerArm, iTop);
      ctx.lineTo(iRight, iTop);
      ctx.lineTo(iRight, iTop + innerArm);
      ctx.moveTo(iLeft, iBottom - innerArm);
      ctx.lineTo(iLeft, iBottom);
      ctx.lineTo(iLeft + innerArm, iBottom);
      ctx.moveTo(iRight - innerArm, iBottom);
      ctx.lineTo(iRight, iBottom);
      ctx.lineTo(iRight, iBottom - innerArm);
    }
    // Cardinal N/S/W/E surveyor edge ticks
    ctx.moveTo(midX, top);
    ctx.lineTo(midX, top + tickLen);
    ctx.moveTo(midX, bottom);
    ctx.lineTo(midX, bottom - tickLen);
    ctx.moveTo(left, midY);
    ctx.lineTo(left + tickLen, midY);
    ctx.moveTo(right, midY);
    ctx.lineTo(right - tickLen, midY);
    // Dungeon grid corner accent ticks
    ctx.moveTo(gx0, gy0 + gridArm);
    ctx.lineTo(gx0, gy0);
    ctx.lineTo(gx0 + gridArm, gy0);
    ctx.moveTo(gx1 - gridArm, gy0);
    ctx.lineTo(gx1, gy0);
    ctx.lineTo(gx1, gy0 + gridArm);
    ctx.moveTo(gx0, gy1 - gridArm);
    ctx.lineTo(gx0, gy1);
    ctx.lineTo(gx0 + gridArm, gy1);
    ctx.moveTo(gx1 - gridArm, gy1);
    ctx.lineTo(gx1, gy1);
    ctx.lineTo(gx1, gy1 - gridArm);
    ctx.stroke();
  } finally {
    ctx.restore();
  }
}

function renderMinimap(
  canvas: HTMLCanvasElement,
  dungeon: DungeonView,
  preCollectedHearths?: readonly number[],
  preCollectedBraziers?: readonly number[],
): void {
  const { w: minimapW, h: minimapH } = getMinimapCssSize();
  const ctx = prepareCanvas(canvas, minimapW, minimapH);
  if (!ctx) {
    return;
  }

  const resolvedFloor = resolveFloorNumber(
    safeHudProp<number | undefined>(dungeon, 'floor', 1),
  );
  const mm = getFloorMinimapPalette(resolvedFloor);
  const isFloorOne = resolvedFloor === 1;
  const bgFill = mm.bg;
  const wallVisibleFill = mm.wallVisible;
  const wallExploredFill = mm.wallExplored;
  const floorVisibleFill = isFloorOne ? PALETTE.bgElevated : mm.floorVisible;
  const floorExploredFill = isFloorOne ? PALETTE.bgPanel : mm.floorExplored;
  const wallVisibleStroke = isFloorOne ? MINIMAP_WALL_VISIBLE_STROKE : mm.wallRim;
  const wallExploredStroke = isFloorOne ? MINIMAP_WALL_EXPLORED_STROKE : mm.wallRimExplored;
  const lanternTintFill = isFloorOne ? MINIMAP_LANTERN_TINT_FILL : mm.floorLantern;

  ctx.fillStyle = bgFill;
  ctx.fillRect(0, 0, minimapW, minimapH);

  const cols = safeInt(safeHudProp<number>(dungeon, 'width', 1), 1);
  const rows = safeInt(safeHudProp<number>(dungeon, 'height', 1), 1);
  const totalCells = cols * rows;
  if (!Number.isFinite(totalCells) || totalCells <= 0 || totalCells > MAX_MINIMAP_CELLS) {
    return;
  }
  const pad = 6;
  const rawCellSize = Math.min((minimapW - pad * 2) / cols, (minimapH - pad * 2) / rows);
  const cellSize = rawCellSize >= 4 ? Math.floor(rawCellSize) : Math.max(1, rawCellSize);
  const gridW = cols * cellSize;
  const gridH = rows * cellSize;
  const offsetX = Math.floor((minimapW - gridW) / 2);
  const offsetY = Math.floor((minimapH - gridH) / 2);

  // Sumi-ink architectural viewport corner brackets, cardinal survey ticks & grid border
  drawMinimapSurveyFrame(ctx, minimapW, minimapH, offsetX, offsetY, gridW, gridH);

  // Single-pass index into the reusable scratch grid (packs fillKind, lantern bit & walkableFog into 1 Uint8Array)
  if (minimapWalkableGridScratch.length < totalCells) {
    minimapWalkableGridScratch = new Uint8Array(totalCells);
  } else {
    minimapWalkableGridScratch.fill(0, 0, totalCells);
  }
  const cellGrid = minimapWalkableGridScratch;

  // Pass 1: Index floor/wall/lantern/walkable state & collect markers in 1 scan, then batch terrain fills
  minimapMarkedCellsScratch.length = 0;
  minimapMarkedMarkerScratch.length = 0;
  try {
    let presentFillMask = 0;
    let hasAnyLantern = false;
    let hasExploredWalkable = false;
    let hasVisibleWalkable = false;
    let minPaintedRow = rows;
    let maxPaintedRow = -1;
    let minLanternRow = rows;
    let maxLanternRow = -1;
    let minWalkableRow = rows;
    let maxWalkableRow = -1;
    let minWalkableCol = cols;
    let maxWalkableCol = -1;

    let rawCells: unknown;
    try {
      rawCells = dungeon.cells;
    } catch {
      rawCells = null;
    }
    const cells = safeIsArray(rawCells)
      ? (rawCells as readonly DungeonView['cells'][number][])
      : null;
    const cellLimit = cells !== null ? safeBoundedLength(cells, MAX_MINIMAP_CELLS) : 0;
    for (let i = 0; i < cellLimit; i += 1) {
      let cell: DungeonView['cells'][number] | null | undefined;
      let cx: number;
      let cy: number;
      let cellFog: unknown;
      let cellMarker: unknown;
      let cellWalkable: boolean;
      let cellHasLantern: boolean;
      let cellChasing: boolean;
      try {
        if (!Object.prototype.hasOwnProperty.call(cells!, i)) {
          continue;
        }
        cell = cells![i];
        if (cell == null || typeof cell !== 'object') {
          continue;
        }
        const rawCx = cell.x;
        const rawCy = cell.y;
        if (
          typeof rawCx !== 'number' ||
          typeof rawCy !== 'number' ||
          !Number.isInteger(rawCx) ||
          !Number.isInteger(rawCy) ||
          rawCx < 0 ||
          rawCx >= cols ||
          rawCy < 0 ||
          rawCy >= rows
        ) {
          continue;
        }
        cx = rawCx;
        cy = rawCy;
        cellFog = cell.fog;
        cellMarker = cell.marker;
        cellWalkable = Boolean(cell.walkable);
        cellHasLantern = Boolean(cell.hasLantern);
        cellChasing = cell.chasing === true;
      } catch {
        continue;
      }
      const idx = cy * cols + cx;

      if (cellFog !== 'visible' && cellFog !== 'explored') {
        // Hidden/unknown cell stays bgFill (already painted over full minimap) and clears any prior duplicate-coord fill/lantern
        cellGrid[idx] = (cellGrid[idx] ?? 0) & MINIMAP_WALK_MASK;
        continue;
      }

      if (cy < minPaintedRow) minPaintedRow = cy;
      if (cy > maxPaintedRow) maxPaintedRow = cy;

      if (typeof cellMarker === 'string' && cellMarker !== 'none') {
        minimapMarkedCellsScratch.push(
          cx,
          cy,
          (cellFog === 'visible' ? 1 : 0) | (cellChasing ? 2 : 0),
        );
        minimapMarkedMarkerScratch.push(cellMarker as MinimapCellView['marker']);
      }

      if (!cellWalkable) {
        const fillKind =
          cellFog === 'visible' ? MINIMAP_FILL_WALL_VISIBLE : MINIMAP_FILL_WALL_EXPLORED;
        cellGrid[idx] = ((cellGrid[idx] ?? 0) & MINIMAP_WALK_MASK) | fillKind;
        presentFillMask |= 1 << fillKind;
        continue;
      }

      if (cy < minWalkableRow) minWalkableRow = cy;
      if (cy > maxWalkableRow) maxWalkableRow = cy;
      if (cx < minWalkableCol) minWalkableCol = cx;
      if (cx > maxWalkableCol) maxWalkableCol = cx;

      if (cellFog === 'visible') {
        hasVisibleWalkable = true;
        let packed = MINIMAP_WALK_VISIBLE | MINIMAP_FILL_FLOOR_VISIBLE;
        presentFillMask |= 1 << MINIMAP_FILL_FLOOR_VISIBLE;
        if (cellHasLantern) {
          packed |= MINIMAP_LANTERN_BIT;
          hasAnyLantern = true;
          if (cy < minLanternRow) minLanternRow = cy;
          if (cy > maxLanternRow) maxLanternRow = cy;
        }
        cellGrid[idx] = packed;
      } else {
        hasExploredWalkable = true;
        cellGrid[idx] = MINIMAP_WALK_EXPLORED | MINIMAP_FILL_FLOOR_EXPLORED;
        presentFillMask |= 1 << MINIMAP_FILL_FLOOR_EXPLORED;
      }
    }

    // Group non-hidden terrain fills by color bucket (<= 4 fillStyle writes) and coalesce contiguous horizontal spans
    const mergeSpans = totalCells >= MINIMAP_SPAN_MERGE_MIN_CELLS;
    const paintTerrainBucket = (targetKind: number, fillStyle: string): void => {
      if ((presentFillMask & (1 << targetKind)) === 0 || maxPaintedRow < minPaintedRow) {
        return;
      }
      let styleApplied = false;
      for (let y = minPaintedRow; y <= maxPaintedRow; y += 1) {
        const rowOffset = y * cols;
        const py = offsetY + y * cellSize;
        if (mergeSpans) {
          let x = 0;
          while (x < cols) {
            if (((cellGrid[rowOffset + x] ?? 0) & MINIMAP_FILL_KIND_MASK) !== targetKind) {
              x += 1;
              continue;
            }
            const runStart = x;
            x += 1;
            while (x < cols && ((cellGrid[rowOffset + x] ?? 0) & MINIMAP_FILL_KIND_MASK) === targetKind) {
              x += 1;
            }
            if (!styleApplied) {
              styleApplied = true;
              ctx.fillStyle = fillStyle;
            }
            const rx0 = offsetX + runStart * cellSize;
            const rx1 = offsetX + x * cellSize;
            ctx.fillRect(rx0, py, rx1 - rx0, cellSize);
          }
        } else {
          for (let x = 0; x < cols; x += 1) {
            if (((cellGrid[rowOffset + x] ?? 0) & MINIMAP_FILL_KIND_MASK) !== targetKind) {
              continue;
            }
            if (!styleApplied) {
              styleApplied = true;
              ctx.fillStyle = fillStyle;
            }
            ctx.fillRect(offsetX + x * cellSize, py, cellSize, cellSize);
          }
        }
      }
    };

    paintTerrainBucket(MINIMAP_FILL_WALL_EXPLORED, wallExploredFill);
    paintTerrainBucket(MINIMAP_FILL_WALL_VISIBLE, wallVisibleFill);
    paintTerrainBucket(MINIMAP_FILL_FLOOR_EXPLORED, floorExploredFill);
    paintTerrainBucket(MINIMAP_FILL_FLOOR_VISIBLE, floorVisibleFill);

    // Paint visible lantern floor tint cleanly on top of floorVisibleFill in 1 single fillStyle batch
    if (hasAnyLantern && maxLanternRow >= minLanternRow) {
      let lanternStyleApplied = false;
      for (let y = minLanternRow; y <= maxLanternRow; y += 1) {
        const rowOffset = y * cols;
        const py = offsetY + y * cellSize;
        if (mergeSpans) {
          let x = 0;
          while (x < cols) {
            if (((cellGrid[rowOffset + x] ?? 0) & MINIMAP_LANTERN_BIT) === 0) {
              x += 1;
              continue;
            }
            const runStart = x;
            x += 1;
            while (x < cols && ((cellGrid[rowOffset + x] ?? 0) & MINIMAP_LANTERN_BIT) !== 0) {
              x += 1;
            }
            if (!lanternStyleApplied) {
              lanternStyleApplied = true;
              ctx.fillStyle = lanternTintFill;
            }
            const rx0 = offsetX + runStart * cellSize;
            const rx1 = offsetX + x * cellSize;
            ctx.fillRect(rx0, py, rx1 - rx0, cellSize);
          }
        } else {
          for (let x = 0; x < cols; x += 1) {
            if (((cellGrid[rowOffset + x] ?? 0) & MINIMAP_LANTERN_BIT) === 0) {
              continue;
            }
            if (!lanternStyleApplied) {
              lanternStyleApplied = true;
              ctx.fillStyle = lanternTintFill;
            }
            ctx.fillRect(offsetX + x * cellSize, py, cellSize, cellSize);
          }
        }
      }
    }

    // Batch all wall-to-floor perimeter boundary segments into <= 2 ctx.stroke() calls
    // (1 for explored walkable cells, 1 for visible walkable cells) with pixel-identical coordinates.
    const strokeWallFogLayer = (targetWalkBits: number, strokeStyle: string): void => {
      if (maxWalkableRow < minWalkableRow || maxWalkableCol < minWalkableCol) {
        return;
      }
      let started = false;
      for (let y = minWalkableRow; y <= maxWalkableRow; y += 1) {
        const rowOffset = y * cols;
        const py = offsetY + y * cellSize;
        for (let x = minWalkableCol; x <= maxWalkableCol; x += 1) {
          if (((cellGrid[rowOffset + x] ?? 0) & MINIMAP_WALK_MASK) !== targetWalkBits) {
            continue;
          }
          const nWalk = y > 0 && ((cellGrid[rowOffset - cols + x] ?? 0) & MINIMAP_WALK_MASK) !== 0;
          const sWalk = y + 1 < rows && ((cellGrid[rowOffset + cols + x] ?? 0) & MINIMAP_WALK_MASK) !== 0;
          const wWalk = x > 0 && ((cellGrid[rowOffset + x - 1] ?? 0) & MINIMAP_WALK_MASK) !== 0;
          const eWalk = x + 1 < cols && ((cellGrid[rowOffset + x + 1] ?? 0) & MINIMAP_WALK_MASK) !== 0;
          if (nWalk && sWalk && wWalk && eWalk) {
            continue;
          }
          if (!started) {
            started = true;
            ctx.strokeStyle = strokeStyle;
            ctx.lineWidth = 1;
            ctx.beginPath();
          }
          const px = offsetX + x * cellSize;
          if (!nWalk) {
            ctx.moveTo(px, py + 0.5);
            ctx.lineTo(px + cellSize, py + 0.5);
          }
          if (!sWalk) {
            ctx.moveTo(px, py + cellSize - 0.5);
            ctx.lineTo(px + cellSize, py + cellSize - 0.5);
          }
          if (!wWalk) {
            ctx.moveTo(px + 0.5, py);
            ctx.lineTo(px + 0.5, py + cellSize);
          }
          if (!eWalk) {
            ctx.moveTo(px + cellSize - 0.5, py);
            ctx.lineTo(px + cellSize - 0.5, py + cellSize);
          }
        }
      }
      if (started) {
        ctx.stroke();
      }
    };
    if (hasExploredWalkable) {
      strokeWallFogLayer(MINIMAP_WALK_EXPLORED, wallExploredStroke);
    }
    if (hasVisibleWalkable) {
      strokeWallFogLayer(MINIMAP_WALK_VISIBLE, wallVisibleStroke);
    }

    const markerBackingFill = withAlpha(mm.bg, 0.88);
    // R69-B9K ([Core R162-Play-1]): Read stairsUnlocked once so unlocked exit stairs paint a high-contrast
    // PALETTE.jadeBright beacon halo + dark backing disc (visually distinct from amber vaults/hearths).
    const stairsUnlocked = safeHudProp<unknown>(dungeon, 'stairsUnlocked', true) !== false;
    // Pass 2: Draw all collected room markers & chasing rings cleanly ON TOP of all terrain & wall rims (0 untrusted cell re-reads)
    const markedCount = minimapMarkedMarkerScratch.length;
    for (let i = 0; i < markedCount; i += 1) {
      const base = i * 3;
      const cellX = minimapMarkedCellsScratch[base]!;
      const cellY = minimapMarkedCellsScratch[base + 1]!;
      const flags = minimapMarkedCellsScratch[base + 2]!;
      const isVisible = (flags & 1) !== 0;
      const isChasing = (flags & 2) !== 0;
      const marker = minimapMarkedMarkerScratch[i]!;
      const px = offsetX + cellX * cellSize;
      const py = offsetY + cellY * cellSize;
      const cx = px + cellSize / 2;
      const cy = py + cellSize / 2;
      const markerSize = Math.min(Math.max(9, cellSize * 1.6), 14);
      ctx.save();
      try {
        if (isChasing && isVisible) {
          ctx.fillStyle = MINIMAP_CHASING_HALO_FILL;
          ctx.beginPath();
          ctx.arc(cx, cy, Math.max(4.5, markerSize * 0.68), 0, Math.PI * 2);
          ctx.fill();
          ctx.strokeStyle = PALETTE.amberBright;
          ctx.lineWidth = 1.25;
          ctx.beginPath();
          ctx.arc(cx, cy, Math.max(4.2, markerSize * 0.62), 0, Math.PI * 2);
          ctx.stroke();
        }
        if (stairsUnlocked && (marker === 'exit' || (marker as string) === 'stairs')) {
          ctx.fillStyle = MINIMAP_STAIRS_UNLOCKED_HALO_FILL;
          ctx.beginPath();
          ctx.arc(cx, cy, Math.max(5.2, markerSize * 0.72), 0, Math.PI * 2);
          ctx.fill();
          ctx.strokeStyle = MINIMAP_STAIRS_UNLOCKED_RING_STROKE;
          ctx.lineWidth = 1.6;
          ctx.beginPath();
          ctx.arc(cx, cy, Math.max(4.8, markerSize * 0.66), 0, Math.PI * 2);
          ctx.stroke();
        }
        if (MINIMAP_BACKING_DISC_MARKERS.has(marker)) {
          ctx.fillStyle = markerBackingFill;
          ctx.beginPath();
          ctx.arc(cx, cy, markerSize * 0.54, 0, Math.PI * 2);
          ctx.fill();
        }
        if (!isVisible && marker === 'encounter') {
          ctx.globalAlpha = 0.86;
          const rimR = markerSize * 0.48;
          ctx.strokeStyle = PALETTE.inkDeep;
          ctx.lineWidth = 1.5;
          ctx.beginPath();
          ctx.moveTo(cx, cy - rimR);
          ctx.lineTo(cx + rimR, cy);
          ctx.lineTo(cx, cy + rimR);
          ctx.lineTo(cx - rimR, cy);
          ctx.closePath();
          ctx.stroke();
        }
        if ((marker as string) === 'vault') {
          drawVaultMarker(ctx, cx, cy, markerSize);
        } else if ((marker as string) === 'elite_trial') {
          drawRoomMarker(ctx, 'elite', cx, cy, markerSize);
        } else if ((marker as string) === 'secret' || (marker as string) === 'secret_room') {
          drawRoomMarker(ctx, 'secret', cx, cy, markerSize);
        } else if ((marker as string) === 'stairs') {
          drawRoomMarker(ctx, 'exit', cx, cy, markerSize);
        } else {
          drawRoomMarker(ctx, marker, cx, cy, markerSize);
        }
      } finally {
        ctx.restore();
      }
    }

    // Pass 2b: 1F Courtyard Hearths (`dim` / `kindled` / `embers`), strictly walkable + FoW-gated on non-hidden floor cells & drawn under Player Diamond
    let hearthsList: readonly number[];
    if (preCollectedHearths !== undefined) {
      hearthsList = preCollectedHearths;
    } else {
      collectMinimapHearthSnapshots(dungeon, cols, rows, minimapHearthsRenderScratch, resolvedFloor);
      hearthsList = minimapHearthsRenderScratch;
    }
    if (hearthsList.length > 0) {
      const hearthMarkerSize = Math.min(Math.max(9, cellSize * 1.6), 14);
      for (let i = 0; i < hearthsList.length; i += MINIMAP_HEARTH_STRIDE) {
        const hx = hearthsList[i]!;
        const hy = hearthsList[i + 1]!;
        const stateCode = hearthsList[i + 2]!;
        if (hx < 0 || hx >= cols || hy < 0 || hy >= rows) {
          continue;
        }
        // Strict walkable + FoW gate matching tiles.ts:14308: draw ONLY on explicitly present walkable visible/explored floor cells
        const fillKind = (cellGrid[hy * cols + hx] ?? 0) & MINIMAP_FILL_KIND_MASK;
        if (fillKind !== MINIMAP_FILL_FLOOR_EXPLORED && fillKind !== MINIMAP_FILL_FLOOR_VISIBLE) {
          continue;
        }
        const hcx = offsetX + hx * cellSize + cellSize / 2;
        const hcy = offsetY + hy * cellSize + cellSize / 2;
        drawCourtyardHearthMinimapMarker(ctx, hcx, hcy, hearthMarkerSize, stateCode);
      }
    }

    // Pass 2b (2F): Stele Braziers (`unlit` / `lit` / `spent`), strictly walkable + FoW-gated on non-hidden floor cells & drawn under Player Diamond
    let braziersList: readonly number[];
    if (preCollectedBraziers !== undefined) {
      braziersList = preCollectedBraziers;
    } else {
      collectMinimapBrazierSnapshots(dungeon, cols, rows, minimapBraziersRenderScratch, resolvedFloor);
      braziersList = minimapBraziersRenderScratch;
    }
    if (braziersList.length > 0) {
      const brazierMarkerSize = Math.min(Math.max(9, cellSize * 1.6), 14);
      for (let i = 0; i < braziersList.length; i += MINIMAP_BRAZIER_STRIDE) {
        const bx = braziersList[i]!;
        const by = braziersList[i + 1]!;
        const stateCode = braziersList[i + 2]!;
        if (bx < 0 || bx >= cols || by < 0 || by >= rows) {
          continue;
        }
        // Strict walkable + FoW gate matching tiles.ts:13030: draw ONLY on explicitly present walkable visible/explored floor cells
        const fillKind = (cellGrid[by * cols + bx] ?? 0) & MINIMAP_FILL_KIND_MASK;
        if (fillKind !== MINIMAP_FILL_FLOOR_EXPLORED && fillKind !== MINIMAP_FILL_FLOOR_VISIBLE) {
          continue;
        }
        const bcx = offsetX + bx * cellSize + cellSize / 2;
        const bcy = offsetY + by * cellSize + cellSize / 2;
        drawSteleBrazierMinimapMarker(ctx, bcx, bcy, brazierMarkerSize, stateCode);
      }
    }

    // Pass 3: Player lantern diamond indicator (always crisp ON TOP of all markers)
    const rawPx = safeHudProp<unknown>(dungeon, 'playerX', Number.NaN);
    const rawPy = safeHudProp<unknown>(dungeon, 'playerY', Number.NaN);
    if (
      typeof rawPx === 'number' &&
      typeof rawPy === 'number' &&
      Number.isFinite(rawPx) &&
      Number.isFinite(rawPy) &&
      rawPx >= 0 &&
      rawPx < cols &&
      rawPy >= 0 &&
      rawPy < rows
    ) {
      const playerCx = offsetX + rawPx * cellSize + cellSize / 2;
      const playerCy = offsetY + rawPy * cellSize + cellSize / 2;
      drawPlayerDiamond(ctx, playerCx, playerCy, Math.max(2.5, Math.min(4.8, cellSize * 0.34)), true);
    }
  } finally {
    minimapMarkedCellsScratch.length = 0;
    minimapMarkedMarkerScratch.length = 0;
    minimapHearthsRenderScratch.length = 0;
    minimapBraziersRenderScratch.length = 0;
  }
}

interface PartySlotRefs {
  readonly wrap: HTMLDivElement;
  readonly button: HTMLButtonElement;
  readonly activeSeal: HTMLSpanElement;
  readonly activeMatchupBadge: HTMLSpanElement;
  readonly contentWrap: HTMLDivElement;
  readonly emptyLabel: HTMLSpanElement;
  readonly portraitCanvas: HTMLCanvasElement;
  readonly nameEl: HTMLSpanElement;
  readonly rowChip: HTMLSpanElement;
  readonly elementCanvas: HTMLCanvasElement;
  readonly elementLabel: HTMLSpanElement;
  readonly clanCanvas: HTMLCanvasElement;
  readonly clanLabel: HTMLSpanElement;
  readonly affixWrap: HTMLSpanElement;
  readonly hpText: HTMLSpanElement;
  readonly shieldWrap: HTMLSpanElement;
  readonly shieldCanvas: HTMLCanvasElement;
  readonly shieldText: HTMLSpanElement;
  readonly hpTrailBar: HTMLDivElement;
  readonly hpBar: HTMLDivElement;
  readonly shieldBar: HTMLDivElement;
  readonly statusRow: HTMLDivElement;
  readonly weaknessBadge: HTMLSpanElement;
  readonly weaknessCanvas: HTMLCanvasElement;
  readonly weaknessText: HTMLSpanElement;
  readonly chargeBadge: HTMLSpanElement;
  readonly chargeCanvas: HTMLCanvasElement;
  readonly chargeText: HTMLSpanElement;
  readonly chargeExt: HTMLSpanElement;
  readonly chargeVal: HTMLSpanElement;
  readonly switchBadge: HTMLSpanElement;
  readonly eotBadge: HTMLSpanElement;
  readonly statusPillsWrap: HTMLSpanElement;
  statusRowVisiblePills: number;
  readonly onClick: () => void;
  portraitKey: string;
  elementKey: string;
  clanKey: string;
  affixKey: string;
  shieldDpr: number;
  weakDrawn: boolean;
  chargeKey: string;
  activeMatchupKey: string;
  switchForecastKey: string;
  eotWarningKey: string;
  statusKey: string;
  hpBarTransform: string;
  hpTrailTransform: string;
  hpTrailInstant: boolean;
  hpTrailRatio: number;
  hpTrailHp: number | null;
  shieldBarTransform: string;
  lastUnitId: string;
  lastHp: number | null;
  lastHpRatio: number;
  hpTrailTimer: ReturnType<typeof globalThis.setTimeout> | null;
  hitFlashTimer: ReturnType<typeof globalThis.setTimeout> | null;
  hitFlashActive: boolean;
}

function buildPartySlot(index: number, onSelect: (idx: number) => void): PartySlotRefs {
  const wrap = createEl('div', 'nc-party-slot-wrap nc-party-slot-wrap--empty');
  wrap.dataset.slotIndex = String(index);

  const button = createEl('button', 'nc-party-slot nc-party-slot--empty');
  button.type = 'button';
  button.dataset.slotIndex = String(index);
  button.disabled = true;

  const activeSeal = createEl('span', 'nc-active-seal', '主战');
  activeSeal.hidden = true;
  button.appendChild(activeSeal);

  const activeMatchupBadge = createEl('span', 'nc-active-matchup-badge nc-num');
  activeMatchupBadge.hidden = true;
  button.appendChild(activeMatchupBadge);

  const emptyLabel = createEl('span', undefined, `空位 ${index + 1}`);
  button.appendChild(emptyLabel);

  const contentWrap = createEl('div', 'nc-slot-content');
  contentWrap.style.display = 'none';

  // Header: 32px creature canvas + identity
  const header = createEl('div', 'nc-slot-header');
  const portraitWrap = createEl('div', 'nc-slot-portrait');
  const portraitCanvas = createEl('canvas', 'nc-canvas-icon');
  releaseCanvas(portraitCanvas);
  portraitWrap.appendChild(portraitCanvas);
  header.appendChild(portraitWrap);

  const identity = createEl('div', 'nc-slot-identity');
  const nameRow = createEl('div', 'nc-slot-name-row');
  const slotKey = createEl('span', 'nc-slot-key nc-num', `[${index + 1}]`);
  const nameEl = createEl('span', 'nc-slot-name');
  const rowChip = createEl('span', 'nc-row-chip');
  nameRow.appendChild(slotKey);
  nameRow.appendChild(nameEl);
  nameRow.appendChild(rowChip);
  identity.appendChild(nameRow);

  const emblemsRow = createEl('div', 'nc-slot-emblems');

  const elTag = createEl('span', 'nc-emblem-tag');
  const elementCanvas = createEl('canvas', 'nc-canvas-icon');
  releaseCanvas(elementCanvas);
  const elementLabel = createEl('span');
  elTag.appendChild(elementCanvas);
  elTag.appendChild(elementLabel);

  const clanTag = createEl('span', 'nc-emblem-tag');
  const clanCanvas = createEl('canvas', 'nc-canvas-icon');
  releaseCanvas(clanCanvas);
  const clanLabel = createEl('span');
  clanTag.appendChild(clanCanvas);
  clanTag.appendChild(clanLabel);

  const affixWrap = createEl('span', 'nc-slot-affixes');
  affixWrap.hidden = true;

  emblemsRow.appendChild(elTag);
  emblemsRow.appendChild(clanTag);
  emblemsRow.appendChild(affixWrap);
  identity.appendChild(emblemsRow);
  header.appendChild(identity);
  contentWrap.appendChild(header);

  // Vitals: dual HP + Shield readout & bar
  const vitalBlock = createEl('div', 'nc-vital-block');
  const vitalReadout = createEl('div', 'nc-vital-readout nc-num');
  const hpText = createEl('span', 'nc-hp-text');
  const shieldWrap = createEl('span', 'nc-emblem-tag nc-shield-text');
  shieldWrap.hidden = true;
  const shieldCanvas = createEl('canvas', 'nc-canvas-icon');
  releaseCanvas(shieldCanvas);
  const shieldText = createEl('span');
  shieldWrap.appendChild(shieldCanvas);
  shieldWrap.appendChild(shieldText);
  vitalReadout.appendChild(hpText);
  vitalReadout.appendChild(shieldWrap);
  vitalBlock.appendChild(vitalReadout);

  const barTrack = createEl('div', 'nc-bar-track');
  const hpTrailBar = createEl('div', 'nc-bar-hp-trail nc-bar-hp-trail--instant');
  const hpBar = createEl('div', 'nc-bar-hp');
  const shieldBar = createEl('div', 'nc-bar-shield');
  hpTrailBar.style.transform = 'scaleX(0)';
  hpBar.style.transform = 'scaleX(0)';
  shieldBar.style.transform = 'translateX(0%) scaleX(0)';
  shieldBar.hidden = true;
  barTrack.appendChild(hpTrailBar);
  barTrack.appendChild(hpBar);
  barTrack.appendChild(shieldBar);
  vitalBlock.appendChild(barTrack);
  contentWrap.appendChild(vitalBlock);

  // Status badges: Weakness + Charge
  const statusRow = createEl('div', 'nc-slot-status-row');

  const weaknessBadge = createEl('span', 'nc-status-badge nc-num');
  weaknessBadge.hidden = true;
  const weaknessCanvas = createEl('canvas', 'nc-canvas-icon');
  releaseCanvas(weaknessCanvas);
  const weaknessText = createEl('span');
  weaknessBadge.appendChild(weaknessCanvas);
  weaknessBadge.appendChild(weaknessText);

  const chargeBadge = createEl('span', 'nc-status-badge nc-num');
  const chargeCanvas = createEl('canvas', 'nc-canvas-icon');
  releaseCanvas(chargeCanvas);
  const chargeText = createEl('span');
  const chargePrefix = createEl('span', 'nc-charge-prefix', '充');
  const chargeExt = createEl('span', 'nc-charge-ext', '能 ');
  const chargeVal = createEl('span', 'nc-charge-val', '0');
  chargeText.appendChild(chargePrefix);
  chargeText.appendChild(chargeExt);
  chargeText.appendChild(chargeVal);
  chargeBadge.appendChild(chargeCanvas);
  chargeBadge.appendChild(chargeText);

  const switchBadge = createEl('span', 'nc-switch-badge nc-num');
  switchBadge.hidden = true;

  const eotBadge = createEl('span', 'nc-eot-badge nc-num');
  eotBadge.hidden = true;

  const statusPillsWrap = createEl('span', 'nc-status-pills');
  statusPillsWrap.hidden = true;

  statusRow.appendChild(weaknessBadge);
  statusRow.appendChild(chargeBadge);
  statusRow.appendChild(switchBadge);
  statusRow.appendChild(eotBadge);
  statusRow.appendChild(statusPillsWrap);
  contentWrap.appendChild(statusRow);

  button.appendChild(contentWrap);
  wrap.appendChild(button);

  const onClick = (): void => {
    if (!button.disabled) {
      onSelect(index);
    }
  };
  button.addEventListener('click', onClick);

  return {
    wrap,
    button,
    activeSeal,
    activeMatchupBadge,
    contentWrap,
    emptyLabel,
    portraitCanvas,
    nameEl,
    rowChip,
    elementCanvas,
    elementLabel,
    clanCanvas,
    clanLabel,
    affixWrap,
    hpText,
    shieldWrap,
    shieldCanvas,
    shieldText,
    hpTrailBar,
    hpBar,
    shieldBar,
    statusRow,
    weaknessBadge,
    weaknessCanvas,
    weaknessText,
    chargeBadge,
    chargeCanvas,
    chargeText,
    chargeExt,
    chargeVal,
    switchBadge,
    eotBadge,
    statusPillsWrap,
    statusRowVisiblePills: 0,
    onClick,
    portraitKey: '',
    elementKey: '',
    clanKey: '',
    affixKey: '',
    shieldDpr: 0,
    weakDrawn: false,
    chargeKey: '',
    activeMatchupKey: '',
    switchForecastKey: '',
    eotWarningKey: '',
    statusKey: '',
    hpBarTransform: 'scaleX(0)',
    hpTrailTransform: 'scaleX(0)',
    hpTrailInstant: true,
    hpTrailRatio: 0,
    hpTrailHp: null,
    shieldBarTransform: 'translateX(0%) scaleX(0)',
    lastUnitId: '',
    lastHp: null,
    lastHpRatio: 0,
    hpTrailTimer: null,
    hitFlashTimer: null,
    hitFlashActive: false,
  };
}

function formatFloorHostilityTooltip(floorHostility: number): string {
  return `本层敌意 ${floorHostility}（全局警戒）：撤退脱战、破印宝库、燃灯疗伤或结契失败会抬高此值，直接叠加入战中每只夜兽的综合敌意（不等同于单只目标自身敌意；约每 2 点压低 1% 结契率，可在憩息火盆敛息降低）`;
}

function formatSwitchBadgeTooltip(
  displayBadgeLabel: string,
  tone: SwitchBadgeTone,
  isAdvantageHighRisk: boolean,
  rawTooltip: string,
): string {
  if (rawTooltip.length > 0) {
    return rawTooltip;
  }
  if (isAdvantageHighRisk) {
    return `换阵提示（${displayBadgeLabel}）：五行克制目标但本回合敌方攻势较重，换入后需留意承伤`;
  }
  switch (tone) {
    case 'advantage':
      return `换阵提示（${displayBadgeLabel}）：五行克制当前敌方，换入出招可享克制增伤`;
    case 'disadvantage':
      return `换阵提示（${displayBadgeLabel}）：遭敌方五行克制，换入将承受更高伤害`;
    case 'lethal':
      return `换阵提示（${displayBadgeLabel}）：当前气血与护盾不足，换入预计遭敌方击倒`;
    case 'risk':
      return `换阵提示（${displayBadgeLabel}）：换入后本回合预计承受较高敌方伤害`;
  }
}

const HUD_WUXING_ADVANTAGE_TARGET: Readonly<Record<ElementId, ElementId>> = {
  metal: 'wood',
  wood: 'earth',
  earth: 'water',
  water: 'fire',
  fire: 'metal',
};

const HUD_ELEMENT_BIT: Readonly<Record<ElementId, number>> = {
  metal: 1 << 0,
  wood: 1 << 1,
  water: 1 << 2,
  fire: 1 << 3,
  earth: 1 << 4,
};

const HUD_WUXING_COUNTERED_BY: Readonly<Record<ElementId, ElementId>> = {
  metal: 'fire',
  wood: 'metal',
  water: 'earth',
  fire: 'water',
  earth: 'wood',
};

interface ActiveBattleMatchupContext {
  readonly targetElement: ElementId | null;
  readonly isExplicitTarget: boolean;
  readonly livingFoeElementsMask: number;
  readonly primaryBackSnipeElement: ElementId | null;
  readonly signature: string;
}

interface ResolvedActiveMatchup {
  readonly kind: 'advantage' | 'disadvantage';
  readonly label: '克敌 ▲' | '遭克 ▼';
  readonly tip: string;
}

interface BattleTargetPreReadScratch {
  hasPreRead: boolean;
  targetInstanceId: unknown;
  hasReadExplicitTarget: boolean;
  hasExplicitTarget: boolean | undefined;
  selectedTargetRow: unknown;
  selectedTargetName: unknown;
  hasSelectedTargetRow: boolean;
  hasSelectedTargetName: boolean;
}

function resolveBattleMatchupContext(
  phase: UiViewModel['phase'],
  battle: BattleView | null | undefined,
  preRead?: BattleTargetPreReadScratch,
): ActiveBattleMatchupContext | null {
  if (preRead !== undefined) {
    preRead.hasPreRead = false;
    preRead.hasReadExplicitTarget = false;
    preRead.hasSelectedTargetRow = false;
    preRead.hasSelectedTargetName = false;
  }
  if (phase !== 'battle' || !isSafeHudRecord(battle)) {
    return null;
  }
  const rawFoes = safeHudProp<unknown>(battle, 'foes', null);
  const foes = safeIsArray(rawFoes) ? (rawFoes as readonly UnitView[]) : [];
  const foeLimit = safeBoundedLength(foes, MAX_HUD_BATTLE_UNITS);
  let livingFoeElementsMask = 0;
  let frontFoeEl: ElementId | null = null;
  let firstLivingEl: ElementId | null = null;
  let firstLivingBackEl: ElementId | null = null;
  for (let i = 0; i < foeLimit; i += 1) {
    if (!safeHudHasIndex(foes, i)) {
      continue;
    }
    const f = safeHudProp<unknown>(foes, String(i), null);
    if (!isSafeHudRecord(f) || safeInt(safeHudProp<number>(f, 'hp', 0), 0) <= 0) {
      continue;
    }
    const foeEl = safeHudProp<ElementId | undefined>(f, 'element', undefined);
    if (isValidElementId(foeEl)) {
      livingFoeElementsMask |= HUD_ELEMENT_BIT[foeEl];
      if (firstLivingEl === null) {
        firstLivingEl = foeEl;
      }
      const foeRow = safeHudProp<unknown>(f, 'row', undefined);
      if (foeRow === 'front' && frontFoeEl === null) {
        frontFoeEl = foeEl;
      }
      if (foeRow === 'back' && firstLivingBackEl === null) {
        firstLivingBackEl = foeEl;
      }
    }
  }

  let targetElement: ElementId | null = null;
  let targetIsNonDefaultBack = false;
  const binding = safeHudProp<unknown>(battle, 'binding', null);
  if (isSafeHudRecord(binding)) {
    const rawTargetInstId = safeHudProp<unknown>(binding, 'targetInstanceId', undefined);
    if (preRead !== undefined) {
      preRead.hasPreRead = true;
      preRead.targetInstanceId = rawTargetInstId;
    }
    const targetId =
      typeof rawTargetInstId === 'string' && rawTargetInstId.length > 0 ? rawTargetInstId : null;
    let matched: UnitView | undefined;
    if (targetId !== null) {
      for (let i = 0; i < foeLimit; i += 1) {
        if (!safeHudHasIndex(foes, i)) {
          continue;
        }
        const f = safeHudProp<unknown>(foes, String(i), null);
        if (isSafeHudRecord(f) && safeHudProp<unknown>(f, 'instanceId', undefined) === targetId) {
          matched = f as unknown as UnitView;
          break;
        }
      }
    }
    if (matched !== undefined) {
      const matchedEl = safeHudProp<ElementId | undefined>(matched, 'element', undefined);
      if (safeInt(safeHudProp<number>(matched, 'hp', 0), 0) > 0 && isValidElementId(matchedEl)) {
        targetElement = matchedEl;
        targetIsNonDefaultBack =
          safeHudProp<unknown>(matched, 'row', undefined) === 'back' && frontFoeEl !== null;
      }
    } else {
      const rawTargetHp = safeHudProp<unknown>(binding, 'targetHp', undefined);
      const rawTargetEl = safeHudProp<ElementId | undefined>(binding, 'targetElement', undefined);
      if (
        typeof rawTargetHp === 'number' &&
        safeInt(rawTargetHp, 0) > 0 &&
        isValidElementId(rawTargetEl)
      ) {
        targetElement = rawTargetEl;
        livingFoeElementsMask |= HUD_ELEMENT_BIT[rawTargetEl];
      }
    }
  }
  if (targetElement === null) {
    targetElement = frontFoeEl ?? firstLivingEl;
  }
  if (targetElement === null && livingFoeElementsMask === 0) {
    return null;
  }

  const rawExplicitTarget = safeHudProp<unknown>(battle, 'hasExplicitTarget', undefined);
  if (preRead !== undefined) {
    preRead.hasReadExplicitTarget = true;
    preRead.hasExplicitTarget =
      typeof rawExplicitTarget === 'boolean' ? rawExplicitTarget : undefined;
  }
  let isExplicitTarget = rawExplicitTarget === true;
  if (!isExplicitTarget && rawExplicitTarget === undefined) {
    if (targetIsNonDefaultBack) {
      isExplicitTarget = true;
    } else {
      const rawSelRow = safeHudProp<unknown>(battle, 'selectedTargetRow', undefined);
      if (preRead !== undefined) {
        preRead.selectedTargetRow = rawSelRow;
        preRead.hasSelectedTargetRow = true;
      }
      if (rawSelRow === 'back') {
        const rawSelName = safeHudProp<unknown>(battle, 'selectedTargetName', undefined);
        if (preRead !== undefined) {
          preRead.selectedTargetName = rawSelName;
          preRead.hasSelectedTargetName = true;
        }
        isExplicitTarget = typeof rawSelName === 'string' && rawSelName.trim().length > 0;
      }
    }
  }
  const activeSkills = safeHudProp<unknown>(battle, 'activeSkills', null);
  let primarySkillIsBack = false;
  if (
    !isExplicitTarget &&
    safeIsArray(activeSkills) &&
    safeBoundedLength(activeSkills, 1) > 0 &&
    safeHudHasIndex(activeSkills, 0)
  ) {
    const firstSkill = safeHudProp<unknown>(activeSkills, '0', null);
    primarySkillIsBack =
      isSafeHudRecord(firstSkill) && safeHudProp<unknown>(firstSkill, 'rowTarget', undefined) === 'back';
  }
  const primaryBackSnipeElement = primarySkillIsBack ? firstLivingBackEl : null;

  return {
    targetElement,
    isExplicitTarget,
    livingFoeElementsMask,
    primaryBackSnipeElement,
    signature: `${targetElement ?? ''}|${isExplicitTarget ? 1 : 0}|${livingFoeElementsMask}|${primaryBackSnipeElement ?? ''}`,
  };
}

function resolveActiveMatchup(
  allyElement: ElementId,
  ctx: ActiveBattleMatchupContext | null,
): ResolvedActiveMatchup | null {
  if (ctx === null || !isValidElementId(allyElement)) {
    return null;
  }
  const counterEl = HUD_WUXING_COUNTERED_BY[allyElement];
  const hasLivingSideCounter = (ctx.livingFoeElementsMask & HUD_ELEMENT_BIT[counterEl]) !== 0;

  if (!ctx.isExplicitTarget) {
    if (hasLivingSideCounter) {
      const tip =
        ctx.targetElement === counterEl
          ? '主战遭目标五行克制（出手 0.75× · 受击 1.35×），可考虑换阵'
          : `主战遭敌方${ELEMENT_LABELS[counterEl]}行克制（出手 0.75× · 受击 1.35×），可考虑换阵`;
      return { kind: 'disadvantage', label: '遭克 ▼', tip };
    }
    if (ctx.targetElement !== null && HUD_WUXING_ADVANTAGE_TARGET[allyElement] === ctx.targetElement) {
      const snipeNote =
        ctx.primaryBackSnipeElement !== null && ctx.primaryBackSnipeElement !== ctx.targetElement
          ? `（注：[J] 越排自动袭后排${ELEMENT_LABELS[ctx.primaryBackSnipeElement]}行）`
          : '';
      return {
        kind: 'advantage',
        label: '克敌 ▲',
        tip: `主战五行克制目标（1.35×）${snipeNote}`,
      };
    }
    return null;
  }

  if (ctx.targetElement === null) {
    return null;
  }
  if (HUD_WUXING_ADVANTAGE_TARGET[allyElement] === ctx.targetElement) {
    const sideNote = hasLivingSideCounter
      ? `（另受场上${ELEMENT_LABELS[counterEl]}行克制，受击 1.35×）`
      : '';
    return {
      kind: 'advantage',
      label: '克敌 ▲',
      tip: `主战五行克制目标（1.35×）${sideNote}`,
    };
  }
  if (HUD_WUXING_ADVANTAGE_TARGET[ctx.targetElement] === allyElement) {
    return {
      kind: 'disadvantage',
      label: '遭克 ▼',
      tip: '主战遭目标五行克制（出手 0.75× · 受击 1.35×），可考虑换阵',
    };
  }
  return null;
}

function setCssCustomProperty(el: HTMLElement, name: string, value: string): void {
  const style = el.style as CSSStyleDeclaration | null | undefined;
  if (!style || typeof style !== 'object') {
    return;
  }
  if (typeof style.setProperty === 'function') {
    if (value.length > 0) {
      style.setProperty(name, value);
    } else if (typeof style.removeProperty === 'function') {
      style.removeProperty(name);
    } else {
      style.setProperty(name, '');
    }
    return;
  }
  const record = style as unknown as Record<string, string>;
  if (value.length > 0) {
    record[name] = value;
  } else {
    delete record[name];
  }
}

function hasFullClassList(el: HTMLElement): boolean {
  const cl = el.classList;
  return (
    cl != null &&
    typeof cl.contains === 'function' &&
    typeof cl.add === 'function' &&
    typeof cl.remove === 'function'
  );
}

function hasElementClass(el: HTMLElement, token: string): boolean {
  if (token.length === 0) {
    return false;
  }
  const cl = el.classList;
  if (
    cl != null &&
    typeof cl.contains === 'function' &&
    typeof cl.add === 'function' &&
    typeof cl.remove === 'function'
  ) {
    return cl.contains(token);
  }
  return typeof el.className === 'string' && hasCssClassToken(el.className, token);
}

function setElementClass(el: HTMLElement, token: string, enabled: boolean): void {
  if (token.length === 0) {
    return;
  }
  if (hasFullClassList(el)) {
    if (enabled) {
      el.classList.add(token);
    } else {
      el.classList.remove(token);
    }
    return;
  }
  const parts =
    typeof el.className === 'string'
      ? el.className.split(/[ \t\n\f\r]+/).filter((p) => p.length > 0)
      : [];
  if (enabled) {
    if (parts.includes(token)) {
      return;
    }
    parts.push(token);
    el.className = parts.join(' ');
    return;
  }
  const filtered = parts.filter((p) => p !== token);
  if (filtered.length !== parts.length) {
    el.className = filtered.join(' ');
  }
}

function computePartyAffixPopoverLeft(
  slotIndex: number,
  slotWrap: HTMLElement | undefined,
  stripEl: HTMLElement,
): string {
  const safeIdx = Math.max(0, Math.min(PARTY_SLOT_COUNT - 1, Math.floor(slotIndex)));
  const rawStripW = stripEl.clientWidth;
  const stripWidth = Number.isFinite(rawStripW) ? rawStripW : 0;
  if (stripWidth > 0) {
    // Explore-mode .nc-party-affix-popover has deterministic CSS width: min(368px, 100%).
    // Avoid reading hidden popoverEl.offsetWidth/clientWidth (always 0 while display:none).
    const popWidth = Math.min(368, stripWidth);
    const rawSlotLeft = slotWrap !== undefined ? slotWrap.offsetLeft : 0;
    const slotLeft = Number.isFinite(rawSlotLeft) ? rawSlotLeft : 0;
    const maxLeft = Math.max(0, stripWidth - popWidth);
    const clamped = Math.round(Math.max(0, Math.min(maxLeft, slotLeft)));
    return `${clamped}px`;
  }
  if (safeIdx <= 0) {
    return '0px';
  }
  const pct = safeIdx === 1 ? '33.33%' : '66.67%';
  return `min(${pct}, max(0px, 100% - 368px))`;
}

function clearPartySlotActiveMatchupBadge(slot: PartySlotRefs): void {
  if (slot.activeMatchupKey === '' && slot.activeMatchupBadge.hidden) {
    return;
  }
  slot.activeMatchupKey = '';
  slot.activeMatchupBadge.hidden = true;
  slot.activeMatchupBadge.textContent = '';
  slot.activeMatchupBadge.title = '';
  slot.activeMatchupBadge.removeAttribute('aria-label');
  slot.activeMatchupBadge.className = 'nc-active-matchup-badge nc-num';
}

function formatEotBadgeTooltip(eot: UnitEotWarningView, rawTooltip: string): string {
  if (rawTooltip.length > 0) {
    return rawTooltip;
  }
  const total = safeInt(safeHudProp<number>(eot, 'totalDamage', 0), 0);
  const net = safeInt(safeHudProp<number>(eot, 'netHpDamage', 0), 0);
  const corrode = safeInt(safeHudProp<number>(eot, 'corrodeDamage', 0), 0);
  const echo = safeInt(safeHudProp<number>(eot, 'echoDamage', 0), 0);
  const lethalRisk = safeHudProp<unknown>(eot, 'lethalRisk', false) === true;
  let sourceText: string;
  if (corrode > 0 && echo > 0) {
    const other = Math.max(0, total - corrode - echo);
    sourceText =
      other > 0
        ? `回合末预计受创 ${total}（侵蚀 ${corrode} + 敌方余响 ${echo} + 其他 ${other}）`
        : `回合末预计受创 ${total}（侵蚀 ${corrode} + 敌方余响 ${echo}）`;
  } else if (corrode > 0) {
    sourceText =
      corrode === total
        ? `回合末侵蚀预计受创 ${total}`
        : corrode < total
          ? `回合末预计受创 ${total}（侵蚀 ${corrode} + 其他 ${total - corrode}）`
          : `回合末预计受创 ${total}（侵蚀 ${corrode}）`;
  } else if (echo > 0) {
    sourceText =
      echo === total
        ? `回合末敌方余响预计受创 ${total}`
        : echo < total
          ? `回合末预计受创 ${total}（敌方余响 ${echo} + 其他 ${total - echo}）`
          : `回合末预计受创 ${total}（敌方余响 ${echo}）`;
  } else {
    sourceText = `回合末持续伤害预计受创 ${total}`;
  }
  const absorbed = Math.max(0, total - net);
  const netText =
    absorbed > 0 ? `护盾抵消 ${absorbed}，净损 ${net} 气血` : `净损 ${net} 气血`;
  return `${sourceText} · ${netText}${lethalRisk ? '（致死风险）' : ''}`;
}

function getSafeUnitAffixes(rawAffixes: unknown): readonly AffixView[] {
  if (!safeIsArray(rawAffixes)) {
    return [];
  }
  const limit = safeBoundedLength(rawAffixes, MAX_HUD_UNIT_AFFIXES);
  if (limit === 0) {
    return [];
  }
  const safe: AffixView[] = [];
  for (let i = 0; i < limit; i += 1) {
    if (!safeHudHasIndex(rawAffixes, i)) {
      continue;
    }
    const raw = safeHudProp<unknown>(rawAffixes, String(i), null);
    if (!isSafeHudRecord(raw)) {
      continue;
    }
    const rawId = safeHudProp<unknown>(raw, 'id', undefined);
    const rawName = safeHudProp<unknown>(raw, 'name', undefined);
    const rawSummary = safeHudProp<unknown>(raw, 'summary', undefined);
    const id = typeof rawId === 'string' ? rawId.trim() : '';
    const name = typeof rawName === 'string' ? rawName.trim() : '';
    const summary = typeof rawSummary === 'string' ? rawSummary.trim() : '';
    if (id.length === 0 && name.length === 0 && summary.length === 0) {
      continue;
    }
    safe.push({
      id: id.length > 0 ? id : `affix_${i}`,
      name: name.length > 0 ? name : id,
      summary: summary.length > 0 ? summary : name || id,
      polarity: getSafeAffixPolarity(safeHudProp<unknown>(raw, 'polarity', undefined)),
    });
  }
  return safe;
}

function sanitizePopoverCopy(raw: unknown): string {
  return typeof raw === 'string' ? raw.trim() : '';
}

function hasLabeledIntToken(
  text: string,
  prefix: string,
  value: number,
  forbiddenPrecedingChar?: string,
): boolean {
  const token = `${prefix} ${value}`;
  let fromIndex = 0;
  while (fromIndex < text.length) {
    const idx = text.indexOf(token, fromIndex);
    if (idx < 0) {
      return false;
    }
    const prevForbidden =
      forbiddenPrecedingChar !== undefined &&
      idx > 0 &&
      text[idx - 1] === forbiddenPrecedingChar;
    const afterIdx = idx + token.length;
    const nextCode = afterIdx < text.length ? text.charCodeAt(afterIdx) : -1;
    if (!prevForbidden && (nextCode < 48 || nextCode > 57)) {
      return true;
    }
    fromIndex = idx + 1;
  }
  return false;
}

interface PartyPopoverTacticalRow {
  readonly section: 'switch-forecast' | 'eot-warning';
  readonly tone: SafeAffixPolarity;
  readonly tag: string;
  readonly desc: string;
}

function buildPartySwitchForecastRow(
  forecast: UnitSwitchForecastView,
): PartyPopoverTacticalRow {
  const lethalRisk = safeHudProp<unknown>(forecast, 'lethalRisk', false) === true;
  const highRisk = safeHudProp<unknown>(forecast, 'highRisk', false) === true;
  const interruptsBossCharge =
    safeHudProp<unknown>(forecast, 'interruptsBossCharge', false) === true;
  const isForcedSwitch = safeHudProp<unknown>(forecast, 'isForcedSwitch', false) === true;
  const rawMatchup = safeHudProp<unknown>(forecast, 'matchup', undefined);
  const matchup =
    rawMatchup === 'advantage' || rawMatchup === 'disadvantage' ? rawMatchup : 'neutral';

  const tone: SafeAffixPolarity = lethalRisk
    ? 'cursed'
    : interruptsBossCharge
      ? 'tradeoff'
      : matchup === 'advantage' && !highRisk
        ? 'positive'
        : 'tradeoff';

  const rawInterruptReason = sanitizePopoverCopy(
    safeHudProp<unknown>(forecast, 'interruptReason', undefined),
  )
    .replace(/^✦\s*/, '')
    .trim();
  const rawBadgeLabel = sanitizePopoverCopy(safeHudProp<unknown>(forecast, 'badgeLabel', undefined));
  const matchupLabel =
    matchup === 'advantage' ? '克敌' : matchup === 'disadvantage' ? '遭克' : '五行持平';

  let tag: string;
  if (interruptsBossCharge) {
    const baseInterrupt =
      rawInterruptReason.length > 0
        ? rawInterruptReason.includes('可打断')
          ? `✦ ${rawInterruptReason}`
          : `✦ 可打断：${rawInterruptReason}`
        : '✦ 可打断首领蓄力';
    tag = lethalRisk ? `${baseInterrupt} · 致死风险` : baseInterrupt;
  } else {
    const labelPart = rawBadgeLabel.length > 0 ? rawBadgeLabel : matchupLabel;
    const parts: string[] = ['◆ 换阵预判', labelPart];
    if (lethalRisk && !labelPart.includes('致死')) {
      parts.push('致死风险');
    }
    if (isForcedSwitch && !labelPart.includes('自由换')) {
      parts.push('自由换人');
    }
    tag = parts.join(' · ');
  }

  const rawInDmg = safeHudProp<unknown>(forecast, 'estimatedIncomingDamage', undefined);
  const inDmg = typeof rawInDmg === 'number' && Number.isFinite(rawInDmg) ? safeInt(rawInDmg, 0) : 0;
  const rawNetDmg = safeHudProp<unknown>(forecast, 'estimatedNetDamage', undefined);
  const netDmg =
    typeof rawNetDmg === 'number' && Number.isFinite(rawNetDmg) ? safeInt(rawNetDmg, 0) : inDmg;
  const rawTooltip = sanitizePopoverCopy(safeHudProp<unknown>(forecast, 'tooltip', undefined));

  let desc: string;
  if (inDmg > 0) {
    const dmgPhrase = `预估承伤 ${inDmg}（净损血 ${netDmg}）`;
    if (rawTooltip.length === 0) {
      desc = dmgPhrase;
    } else {
      const hasInDmg =
        hasLabeledIntToken(rawTooltip, '预估承伤', inDmg) ||
        hasLabeledIntToken(rawTooltip, '预计承伤', inDmg) ||
        hasLabeledIntToken(rawTooltip, '承伤', inDmg);
      const hasNetDmg =
        netDmg === inDmg ||
        hasLabeledIntToken(rawTooltip, '净损血', netDmg) ||
        hasLabeledIntToken(rawTooltip, '净损', netDmg) ||
        hasLabeledIntToken(rawTooltip, '净伤', netDmg);
      if (hasInDmg && hasNetDmg) {
        desc = rawTooltip;
      } else if (hasInDmg) {
        desc = `净损血 ${netDmg} · ${rawTooltip}`;
      } else {
        desc = `${dmgPhrase} · ${rawTooltip}`;
      }
    }
  } else if (rawTooltip.length > 0) {
    desc = rawTooltip;
  } else {
    desc = isForcedSwitch
      ? '主战已退场：切入不耗回合（免受本回合敌袭）'
      : '预估承伤 0（本回合可安全换入）';
  }

  return {
    section: 'switch-forecast',
    tone,
    tag,
    desc,
  };
}

function buildPartyEotWarningRow(eot: UnitEotWarningView): PartyPopoverTacticalRow | null {
  const rawTotal = safeHudProp<unknown>(eot, 'totalDamage', undefined);
  if (typeof rawTotal !== 'number' || !Number.isFinite(rawTotal)) {
    return null;
  }
  const totalDmg = safeInt(rawTotal, 0);
  if (totalDmg <= 0) {
    return null;
  }

  const lethalRisk = safeHudProp<unknown>(eot, 'lethalRisk', false) === true;
  const rawCorrode = safeHudProp<unknown>(eot, 'corrodeDamage', undefined);
  const corrodeDmg =
    typeof rawCorrode === 'number' && Number.isFinite(rawCorrode) ? safeInt(rawCorrode, 0) : 0;
  const rawEcho = safeHudProp<unknown>(eot, 'echoDamage', undefined);
  const echoDmg =
    typeof rawEcho === 'number' && Number.isFinite(rawEcho) ? safeInt(rawEcho, 0) : 0;
  const rawNet = safeHudProp<unknown>(eot, 'netHpDamage', undefined);
  const netHpDmg =
    typeof rawNet === 'number' && Number.isFinite(rawNet) ? safeInt(rawNet, 0) : totalDmg;
  const isFullyShielded = !lethalRisk && netHpDmg === 0;
  const tone: SafeAffixPolarity = lethalRisk ? 'cursed' : isFullyShielded ? 'positive' : 'tradeoff';
  const rawBadgeLabel = sanitizePopoverCopy(safeHudProp<unknown>(eot, 'badgeLabel', undefined));
  const badgePart = rawBadgeLabel.length > 0 ? rawBadgeLabel : '蚀/鸣损血';
  const tag = isFullyShielded
    ? `◆ 回合末护盾抵消 · 盾抵${totalDmg}`
    : lethalRisk && !badgePart.includes('致死')
      ? `◆ 回合末预警 · ${badgePart} · 致死`
      : `◆ 回合末预警 · ${badgePart}`;

  const sourceParts: string[] = [];
  if (corrodeDmg > 0) {
    sourceParts.push(`侵蚀 ${corrodeDmg}`);
  }
  if (echoDmg > 0) {
    sourceParts.push(`余响 ${echoDmg}`);
  }
  const sourceClause = sourceParts.length > 0 ? `（${sourceParts.join(' + ')}）` : '';
  const breakdown = `预计受创 ${totalDmg}${sourceClause}，净损血 ${netHpDmg}`;

  const rawTooltip = sanitizePopoverCopy(safeHudProp<unknown>(eot, 'tooltip', undefined));
  let desc: string;
  if (rawTooltip.length === 0) {
    desc = breakdown;
  } else {
    const hasTotal =
      hasLabeledIntToken(rawTooltip, '受创', totalDmg) ||
      hasLabeledIntToken(rawTooltip, '损血', totalDmg, '净') ||
      hasLabeledIntToken(rawTooltip, '伤害', totalDmg, '净');
    const hasNet =
      hasLabeledIntToken(rawTooltip, '净损血', netHpDmg) ||
      hasLabeledIntToken(rawTooltip, '净损', netHpDmg);
    const hasSplit =
      corrodeDmg <= 0 ||
      echoDmg <= 0 ||
      (hasLabeledIntToken(rawTooltip, '侵蚀', corrodeDmg) &&
        hasLabeledIntToken(rawTooltip, '余响', echoDmg));
    desc = hasTotal && hasNet && hasSplit ? rawTooltip : `${breakdown} · ${rawTooltip}`;
  }

  return {
    section: 'eot-warning',
    tone,
    tag,
    desc,
  };
}

function clearPartySlotSwitchBadge(slot: PartySlotRefs): void {
  if (slot.switchForecastKey === '' && slot.switchBadge.hidden) {
    return;
  }
  slot.switchForecastKey = '';
  slot.switchBadge.hidden = true;
  slot.switchBadge.textContent = '';
  slot.switchBadge.title = '';
  slot.switchBadge.removeAttribute('aria-label');
  slot.switchBadge.className = 'nc-switch-badge nc-num';
}

function clearPartySlotEotBadge(slot: PartySlotRefs): void {
  if (slot.eotWarningKey === '' && slot.eotBadge.hidden) {
    return;
  }
  slot.eotWarningKey = '';
  slot.eotBadge.hidden = true;
  slot.eotBadge.textContent = '';
  slot.eotBadge.title = '';
  slot.eotBadge.removeAttribute('aria-label');
  slot.eotBadge.className = 'nc-eot-badge nc-num';
}

interface PartySlotUpdateOptions {
  readonly suppressHitFeedback?: boolean;
  readonly forceSyncTrail?: boolean;
}

function clearPartySlotHitTimers(slot: PartySlotRefs): void {
  if (slot.hpTrailTimer !== null) {
    globalThis.clearTimeout(slot.hpTrailTimer);
    slot.hpTrailTimer = null;
  }
  if (slot.hitFlashTimer !== null) {
    globalThis.clearTimeout(slot.hitFlashTimer);
    slot.hitFlashTimer = null;
  }
}

function setPartySlotHpTrailInstant(slot: PartySlotRefs, instant: boolean): void {
  if (slot.hpTrailInstant !== instant) {
    slot.hpTrailInstant = instant;
    slot.hpTrailBar.className = instant
      ? 'nc-bar-hp-trail nc-bar-hp-trail--instant'
      : 'nc-bar-hp-trail';
  }
}

function setPartySlotHpTrailTransform(slot: PartySlotRefs, transform: string): void {
  if (slot.hpTrailTransform !== transform) {
    slot.hpTrailTransform = transform;
    slot.hpTrailBar.style.transform = transform;
  }
}

function hasPendingPartySlotHitFeedback(slot: PartySlotRefs): boolean {
  return (
    slot.hpTrailTimer !== null ||
    slot.hitFlashTimer !== null ||
    slot.hitFlashActive ||
    slot.hpTrailTransform !== slot.hpBarTransform ||
    !slot.hpTrailInstant
  );
}

function resetPartySlotHitFeedback(
  slot: PartySlotRefs,
  syncTransform = slot.hpBarTransform,
  syncRatio = slot.lastHpRatio,
): void {
  clearPartySlotHitTimers(slot);
  setPartySlotHpTrailInstant(slot, true);
  slot.hpTrailRatio = syncRatio;
  slot.hpTrailHp = slot.lastHp;
  setPartySlotHpTrailTransform(slot, syncTransform);
  if (slot.hitFlashActive) {
    slot.hitFlashActive = false;
    setElementClass(slot.button, 'nc-party-slot--hit', false);
  }
}

function computePartySlotSignature(
  unit: UnitView | undefined,
  index: number,
  dpr = getHiDpiRatio(),
  activeMatchupCtx: ActiveBattleMatchupContext | null = null,
): string {
  if (!isSafeHudRecord(unit)) {
    return `empty\u001f${index}`;
  }
  const safeHp = safeInt(safeHudProp<number>(unit, 'hp', 0), 0);
  const safeMaxHp = safeInt(safeHudProp<number>(unit, 'maxHp', 1), 1);
  const safeShield = safeInt(safeHudProp<number>(unit, 'shield', 0), 0);
  const safeCharge = safeInt(safeHudProp<number>(unit, 'charge', 0), 0);
  const rawMaxCharge = safeHudProp<unknown>(unit, 'maxCharge', null);
  const safeMaxCharge = rawMaxCharge !== null ? safeInt(rawMaxCharge as number, 1) : -1;

  let affixSig = '';
  const rawAffixes = safeHudProp<unknown>(unit, 'affixes', null);
  if (safeIsArray(rawAffixes)) {
    const affixLimit = safeBoundedLength(rawAffixes, MAX_HUD_UNIT_AFFIXES);
    for (let i = 0; i < affixLimit; i += 1) {
      if (!safeHudHasIndex(rawAffixes, i)) {
        continue;
      }
      const raw = safeHudProp<unknown>(rawAffixes, String(i), null);
      if (!isSafeHudRecord(raw)) {
        continue;
      }
      const candId = safeHudProp<unknown>(raw, 'id', undefined);
      const candName = safeHudProp<unknown>(raw, 'name', undefined);
      const candSummary = safeHudProp<unknown>(raw, 'summary', undefined);
      const rawId = typeof candId === 'string' ? candId.trim() : '';
      const rawName = typeof candName === 'string' ? candName.trim() : '';
      const rawSummary = typeof candSummary === 'string' ? candSummary.trim() : '';
      if (rawId.length === 0 && rawName.length === 0 && rawSummary.length === 0) {
        continue;
      }
      const id = rawId.length > 0 ? rawId : `affix_${i}`;
      const name = rawName.length > 0 ? rawName : rawId;
      const summary = rawSummary.length > 0 ? rawSummary : rawName || rawId;
      const polarity = getSafeAffixPolarity(safeHudProp<unknown>(raw, 'polarity', undefined));
      affixSig += `\u001e${id}\u001d${polarity}\u001d${name}\u001d${summary}`;
    }
  }

  const rawFc = safeHudProp<unknown>(unit, 'switchForecast', null);
  const fc = isSafeHudRecord(rawFc) ? rawFc : null;
  const fcSig = fc
    ? `${safeHudPrimitiveStr(safeHudProp<unknown>(fc, 'matchup', ''))}\u001d${safeHudPrimitiveStr(safeHudProp<unknown>(fc, 'badgeTone', ''))}\u001d${safeHudProp<unknown>(fc, 'lethalRisk', false) ? 1 : 0}\u001d${safeHudProp<unknown>(fc, 'highRisk', false) ? 1 : 0}\u001d${sanitizePopoverCopy(safeHudProp<unknown>(fc, 'badgeLabel', undefined))}\u001d${sanitizePopoverCopy(safeHudProp<unknown>(fc, 'tooltip', undefined))}\u001d${safeHudProp<unknown>(fc, 'interruptsBossCharge', false) ? 1 : 0}\u001d${sanitizePopoverCopy(safeHudProp<unknown>(fc, 'interruptReason', undefined))}`
    : '';

  const rawEot = safeHudProp<unknown>(unit, 'eotWarning', null);
  const eot = isSafeHudRecord(rawEot) ? rawEot : null;
  const eotSig = eot
    ? `${safeInt(safeHudProp<number>(eot, 'corrodeDamage', 0), 0)}\u001d${safeInt(safeHudProp<number>(eot, 'echoDamage', 0), 0)}\u001d${safeInt(safeHudProp<number>(eot, 'totalDamage', 0), 0)}\u001d${safeInt(safeHudProp<number>(eot, 'netHpDamage', 0), 0)}\u001d${safeHudProp<unknown>(eot, 'lethalRisk', false) ? 1 : 0}\u001d${sanitizePopoverCopy(safeHudProp<unknown>(eot, 'badgeLabel', undefined))}\u001d${sanitizePopoverCopy(safeHudProp<unknown>(eot, 'tooltip', undefined))}`
    : '';

  let statusSig = '';
  const rawStatuses = safeHudProp<unknown>(unit, 'statuses', null);
  if (safeIsArray(rawStatuses)) {
    const statusLimit = safeBoundedLength(rawStatuses, MAX_HUD_UNIT_STATUSES);
    for (let i = 0; i < statusLimit; i += 1) {
      if (!safeHudHasIndex(rawStatuses, i)) {
        continue;
      }
      const st = safeHudProp<unknown>(rawStatuses, String(i), null);
      if (!isSafeHudRecord(st)) {
        continue;
      }
      const rawStacks = safeHudProp<unknown>(st, 'stacks', 0);
      const rawDuration = safeHudProp<unknown>(st, 'duration', 0);
      const stacks = typeof rawStacks === 'number' && Number.isFinite(rawStacks) ? Math.floor(rawStacks) : 0;
      const duration = typeof rawDuration === 'number' && Number.isFinite(rawDuration) ? Math.floor(rawDuration) : 0;
      const stId = safeHudPrimitiveStr(safeHudProp<unknown>(st, 'id', ''));
      const stTone = safeHudPrimitiveStr(safeHudProp<unknown>(st, 'tone', ''));
      const stShort = sanitizePopoverCopy(safeHudProp<unknown>(st, 'shortLabel', undefined));
      statusSig += `\u001e${stId}\u001d${stTone}\u001d${stShort}\u001d${stacks}\u001d${duration}`;
    }
  }

  const rawTel = safeHudProp<unknown>(unit, 'clanTelemetry', null);
  const tel = isSafeHudRecord(rawTel) ? rawTel : null;
  const rawEmberPct = tel !== null ? safeHudProp<unknown>(tel, 'emberBonusPct', 0) : 0;
  const telSig = tel
    ? `${safeHudPrimitiveStr(safeHudProp<unknown>(tel, 'corrodeDefShred', 0))}\u001d${safeHudPrimitiveStr(safeHudProp<unknown>(tel, 'corrodeEotDamage', 0))}\u001d${safeHudPrimitiveStr(safeHudProp<unknown>(tel, 'sealSlow', 0))}\u001d${typeof rawEmberPct === 'number' && Number.isFinite(rawEmberPct) ? Math.floor(rawEmberPct) : 0}`
    : '';

  const isActive = Boolean(safeHudProp<unknown>(unit, 'isActive', false));
  const isBoss = Boolean(safeHudProp<unknown>(unit, 'isBoss', false));
  const activeMatchupSig = isActive ? (activeMatchupCtx?.signature ?? '') : '';

  return (
    `${index}\u001f${dpr}\u001f${safeHudPrimitiveStr(safeHudProp<unknown>(unit, 'instanceId', ''))}\u001f${safeHudPrimitiveStr(safeHudProp<unknown>(unit, 'speciesId', ''))}\u001f${safeHudPrimitiveStr(safeHudProp<unknown>(unit, 'name', ''))}\u001f${safeHudPrimitiveStr(safeHudProp<unknown>(unit, 'clan', ''))}\u001f${safeHudPrimitiveStr(safeHudProp<unknown>(unit, 'element', ''))}\u001f${safeHudPrimitiveStr(safeHudProp<unknown>(unit, 'row', ''))}` +
    `\u001f${isActive ? 1 : 0}\u001f${isBoss ? 1 : 0}\u001f${activeMatchupSig}` +
    `\u001f${safeHp}/${safeMaxHp}+${safeShield}\u001f${safeCharge}/${safeMaxCharge}` +
    `\u001f${affixSig}\u001f${fcSig}\u001f${eotSig}\u001f${statusSig}\u001f${telSig}`
  );
}

function updatePartySlot(
  slot: PartySlotRefs,
  unit: UnitView | undefined,
  index: number,
  dpr = getHiDpiRatio(),
  activeMatchupCtx: ActiveBattleMatchupContext | null = null,
  updateOpts?: PartySlotUpdateOptions,
): void {
  if (!isSafeHudRecord(unit)) {
    clearPartySlotHitTimers(slot);
    slot.hitFlashActive = false;
    slot.lastUnitId = '';
    slot.lastHp = null;
    slot.lastHpRatio = 0;
    slot.hpTrailRatio = 0;
    slot.hpTrailHp = null;
    slot.wrap.className = 'nc-party-slot-wrap nc-party-slot-wrap--empty';
    slot.wrap.title = '';
    slot.wrap.tabIndex = -1;
    slot.wrap.removeAttribute('tabindex');
    slot.wrap.removeAttribute('aria-label');
    slot.button.className = 'nc-party-slot nc-party-slot--empty';
    slot.button.disabled = true;
    slot.button.removeAttribute('aria-pressed');
    slot.button.setAttribute('aria-label', `空位 ${index + 1}`);
    slot.button.title = '';
    slot.activeSeal.hidden = true;
    slot.emptyLabel.hidden = false;
    slot.contentWrap.style.display = 'none';
    slot.shieldWrap.hidden = true;
    slot.shieldText.textContent = '';
    slot.shieldWrap.title = '';
    slot.shieldWrap.removeAttribute('aria-label');
    slot.chargeBadge.title = '';
    slot.chargeBadge.removeAttribute('aria-label');
    setPartySlotHpTrailInstant(slot, true);
    setPartySlotHpTrailTransform(slot, 'scaleX(0)');
    if (slot.hpBarTransform !== 'scaleX(0)') {
      slot.hpBarTransform = 'scaleX(0)';
      slot.hpBar.style.transform = 'scaleX(0)';
    }
    if (slot.shieldBarTransform !== 'translateX(0%) scaleX(0)') {
      slot.shieldBarTransform = 'translateX(0%) scaleX(0)';
      slot.shieldBar.style.transform = 'translateX(0%) scaleX(0)';
    }
    slot.hpText.className = 'nc-hp-text';
    slot.hpText.textContent = '';
    slot.statusRowVisiblePills = 0;
    setElementClass(slot.statusRow, 'nc-slot-status-row--crowded', false);
    slot.shieldBar.hidden = true;
    slot.weaknessBadge.hidden = true;
    slot.weaknessText.textContent = '';
    clearPartySlotActiveMatchupBadge(slot);
    clearPartySlotSwitchBadge(slot);
    clearPartySlotEotBadge(slot);
    if (slot.statusKey !== '') {
      slot.statusPillsWrap.replaceChildren();
      slot.statusKey = '';
    }
    slot.statusPillsWrap.hidden = true;
    if (slot.affixKey !== '') {
      slot.affixWrap.replaceChildren();
      slot.affixKey = '';
    }
    slot.affixWrap.hidden = true;
    slot.portraitKey = '';
    slot.elementKey = '';
    slot.clanKey = '';
    slot.shieldDpr = 0;
    slot.chargeKey = '';
    return;
  }

  const safeHp = safeInt(safeHudProp<number>(unit, 'hp', 0), 0);
  const safeMaxHp = safeInt(safeHudProp<number>(unit, 'maxHp', 1), 1);
  const safeShield = safeInt(safeHudProp<number>(unit, 'shield', 0), 0);
  const rawInstanceId = safeHudProp<unknown>(unit, 'instanceId', '');
  const safeInstanceId = typeof rawInstanceId === 'string' ? rawInstanceId : safeHudPrimitiveStr(rawInstanceId);
  const rawUnitName = safeHudProp<unknown>(unit, 'name', '');
  const safeUnitName = typeof rawUnitName === 'string' ? rawUnitName : '';
  const rawSpeciesId = safeHudProp<unknown>(unit, 'speciesId', '');
  const safeSpeciesId = typeof rawSpeciesId === 'string' ? rawSpeciesId : '';
  const rawUnitRow = safeHudProp<unknown>(unit, 'row', 'front');
  const safeUnitRow: UnitView['row'] = rawUnitRow === 'back' ? 'back' : 'front';
  const rawUnitElement = safeHudProp<unknown>(unit, 'element', undefined);
  const rawUnitClan = safeHudProp<unknown>(unit, 'clan', undefined);
  const unitIsActive = Boolean(safeHudProp<unknown>(unit, 'isActive', false));
  const unitIsBoss = Boolean(safeHudProp<unknown>(unit, 'isBoss', false));
  const isFainted = safeHp <= 0;

  const denom = Math.max(safeMaxHp, safeHp + safeShield);
  const hpPct = clampPct((safeHp / denom) * 100);
  const shieldPct = isFainted ? 0 : clampPct(Math.min(100 - hpPct, (safeShield / denom) * 100));
  const hpRatio = formatScaleRatio(hpPct / 100);
  const shieldRatio = formatScaleRatio(Math.min(1 - hpRatio, shieldPct / 100));
  const nextHpTransform = `scaleX(${hpRatio})`;

  // Delayed HP trail & warm ivory hit feedback (same-unit HP loss only; suppressed under reducedMotion/reducedStimulus/transitions)
  const suppressHitFeedback = updateOpts?.suppressHitFeedback === true;
  const forceSyncTrail = updateOpts?.forceSyncTrail === true;
  const prevUnitId = slot.lastUnitId;
  const prevHp = slot.lastHp;
  const sameUnit = prevUnitId !== '' && prevUnitId === safeInstanceId && prevHp !== null;
  const isFullHp = safeHp >= safeMaxHp;
  const isHealed = sameUnit && safeHp > prevHp;
  const isDamaged = sameUnit && safeHp < prevHp;
  const shouldTriggerHit = isDamaged && !isFullHp && !suppressHitFeedback && !forceSyncTrail;
  const shouldResetHit =
    !sameUnit || isHealed || isFullHp || suppressHitFeedback || forceSyncTrail;

  slot.lastUnitId = safeInstanceId;
  slot.lastHp = safeHp;
  slot.lastHpRatio = hpRatio;

  if (slot.hpBarTransform !== nextHpTransform) {
    slot.hpBarTransform = nextHpTransform;
    slot.hpBar.style.transform = nextHpTransform;
  }

  if (shouldTriggerHit) {
    const nextTrailHp =
      slot.hpTrailTimer !== null && slot.hpTrailHp !== null
        ? Math.max(slot.hpTrailHp, prevHp)
        : prevHp;
    const prevHpScaledRatio = formatScaleRatio(clampPct((nextTrailHp / denom) * 100) / 100);
    const holdRatio = Math.max(hpRatio, prevHpScaledRatio);
    clearPartySlotHitTimers(slot);
    setPartySlotHpTrailInstant(slot, true);
    slot.hpTrailHp = nextTrailHp;
    slot.hpTrailRatio = holdRatio;
    setPartySlotHpTrailTransform(slot, `scaleX(${holdRatio})`);
    slot.hpTrailTimer = globalThis.setTimeout(() => {
      slot.hpTrailTimer = null;
      setPartySlotHpTrailInstant(slot, false);
      slot.hpTrailHp = slot.lastHp;
      slot.hpTrailRatio = slot.lastHpRatio;
      setPartySlotHpTrailTransform(slot, slot.hpBarTransform);
    }, PARTY_HP_TRAIL_DELAY_MS);
    slot.hitFlashActive = true;
    slot.hitFlashTimer = globalThis.setTimeout(() => {
      slot.hitFlashTimer = null;
      if (slot.hitFlashActive) {
        slot.hitFlashActive = false;
        setElementClass(slot.button, 'nc-party-slot--hit', false);
      }
    }, PARTY_HIT_FLASH_MS);
  } else if (shouldResetHit) {
    clearPartySlotHitTimers(slot);
    slot.hitFlashActive = false;
    setPartySlotHpTrailInstant(slot, true);
    slot.hpTrailHp = safeHp;
    slot.hpTrailRatio = hpRatio;
    setPartySlotHpTrailTransform(slot, nextHpTransform);
  } else if (slot.hpTrailTimer !== null && slot.hpTrailHp !== null) {
    const rescaledRatio = Math.max(
      hpRatio,
      formatScaleRatio(clampPct((slot.hpTrailHp / denom) * 100) / 100),
    );
    const rescaledTransform = `scaleX(${rescaledRatio})`;
    if (slot.hpTrailTransform !== rescaledTransform) {
      setPartySlotHpTrailInstant(slot, true);
      slot.hpTrailRatio = rescaledRatio;
      setPartySlotHpTrailTransform(slot, rescaledTransform);
    }
  } else if (slot.hpTrailTimer === null && slot.hpTrailTransform !== nextHpTransform) {
    setPartySlotHpTrailInstant(slot, true);
    slot.hpTrailHp = safeHp;
    slot.hpTrailRatio = hpRatio;
    setPartySlotHpTrailTransform(slot, nextHpTransform);
  }

  slot.button.disabled = isFainted;
  const baseSlotClass = unitIsActive
    ? 'nc-party-slot nc-party-slot--active'
    : 'nc-party-slot';
  slot.button.className = slot.hitFlashActive
    ? `${baseSlotClass} nc-party-slot--hit`
    : baseSlotClass;
  slot.button.setAttribute('aria-pressed', String(unitIsActive));
  const safeAffixes = getSafeUnitAffixes(safeHudProp<unknown>(unit, 'affixes', null));
  const affixDetails =
    safeAffixes.length > 0
      ? safeAffixes
          .map(
            (a) =>
              `${getSafeAffixPolarityGlyph(a.polarity)}${a.name}（${getSafeAffixPolarityLabel(a.polarity)}：${a.summary}）`,
          )
          .join('；')
      : '';
  const affixSummaryAria = affixDetails.length > 0 ? `，词条：${affixDetails}` : '';
  const rawForecast = !isFainted && !unitIsActive ? safeHudProp<unknown>(unit, 'switchForecast', undefined) : undefined;
  const forecast = isSafeHudRecord(rawForecast)
    ? (rawForecast as unknown as NonNullable<UnitView['switchForecast']>)
    : undefined;
  const forecastTooltip =
    forecast !== undefined ? sanitizePopoverCopy(safeHudProp<unknown>(forecast, 'tooltip', undefined)) : '';
  const forecastInterruptReason =
    forecast !== undefined ? sanitizePopoverCopy(safeHudProp<unknown>(forecast, 'interruptReason', undefined)) : '';
  const forecastInterruptsBoss =
    forecast !== undefined && safeHudProp<unknown>(forecast, 'interruptsBossCharge', false) === true;
  const forecastInterruptTip =
    forecastInterruptsBoss
      ? forecastInterruptReason.length > 0
        ? `✦ 可打断（${forecastInterruptReason}）`
        : '✦ 可打断首领蓄力'
      : '';
  const combinedForecastTip =
    forecastInterruptTip.length > 0 &&
    !(
      forecastInterruptReason.length > 0
        ? forecastTooltip.includes(forecastInterruptReason) && forecastTooltip.includes('可打断')
        : forecastTooltip.includes('可打断')
    )
      ? forecastTooltip.length > 0
        ? `${forecastInterruptTip} · ${forecastTooltip}`
        : forecastInterruptTip
      : forecastTooltip;
  const forecastSummaryAria = combinedForecastTip.length > 0 ? `，${combinedForecastTip}` : '';
  const activeMatchup =
    !isFainted && unitIsActive && isValidElementId(rawUnitElement)
      ? resolveActiveMatchup(rawUnitElement, activeMatchupCtx)
      : null;
  const activeMatchupTooltip = activeMatchup !== null ? activeMatchup.tip : '';
  const activeMatchupAria = activeMatchupTooltip.length > 0 ? `，${activeMatchupTooltip}` : '';
  const rawEotWarning = !isFainted ? safeHudProp<unknown>(unit, 'eotWarning', undefined) : undefined;
  const eotWarning = isSafeHudRecord(rawEotWarning)
    ? (rawEotWarning as unknown as UnitEotWarningView)
    : undefined;
  const rawEotLabel =
    eotWarning !== undefined ? sanitizePopoverCopy(safeHudProp<unknown>(eotWarning, 'badgeLabel', undefined)) : '';
  const rawEotTooltip =
    eotWarning !== undefined ? sanitizePopoverCopy(safeHudProp<unknown>(eotWarning, 'tooltip', undefined)) : '';
  const rawEotTotal =
    eotWarning !== undefined ? safeHudProp<unknown>(eotWarning, 'totalDamage', undefined) : undefined;
  const hasValidEot =
    eotWarning !== undefined &&
    rawEotLabel.length > 0 &&
    typeof rawEotTotal === 'number' &&
    Number.isFinite(rawEotTotal) &&
    safeInt(rawEotTotal, 0) > 0;
  const resolvedEotTip =
    hasValidEot && eotWarning !== undefined
      ? formatEotBadgeTooltip(eotWarning, rawEotTooltip)
      : '';
  const eotSummaryAria = resolvedEotTip.length > 0 ? `，${resolvedEotTip}` : '';
  const baseTitle =
    affixDetails.length > 0
      ? `${safeUnitName}（[${index + 1}] ${unitIsActive ? '主战' : '切换上阵'}）· 词条：${affixDetails}`
      : `${safeUnitName}（[${index + 1}] ${unitIsActive ? '主战' : '切换上阵'}）`;
  const titleParts: string[] = [baseTitle];
  if (activeMatchupTooltip.length > 0) {
    titleParts.push(activeMatchupTooltip);
  }
  if (combinedForecastTip.length > 0) {
    titleParts.push(combinedForecastTip);
  }
  if (resolvedEotTip.length > 0) {
    titleParts.push(resolvedEotTip);
  }
  slot.button.setAttribute(
    'aria-label',
    `${safeUnitName}，${unitIsActive ? '主战' : '替补'}，${safeUnitRow === 'front' ? '前排' : '后排'}，生命 ${safeHp}/${safeMaxHp}，护盾 ${safeShield}${affixSummaryAria}${activeMatchupAria}${forecastSummaryAria}${eotSummaryAria}`,
  );
  // R69-B9K ([Core R162-Play-2]): Join party slot native tooltip sections with newlines so 220+ char switch/affix tooltips stay readable instead of truncating on 1 line
  slot.button.title = titleParts.join('\n');
  slot.wrap.className = isFainted
    ? 'nc-party-slot-wrap nc-party-slot-wrap--fainted'
    : 'nc-party-slot-wrap';
  if (isFainted) {
    slot.wrap.title = slot.button.title;
    if (safeAffixes.length > 0) {
      slot.wrap.tabIndex = 0;
      slot.wrap.setAttribute('tabindex', '0');
      slot.wrap.setAttribute('aria-label', `${safeUnitName}（已退场，查看全部词条）${affixSummaryAria}`);
    } else {
      slot.wrap.tabIndex = -1;
      slot.wrap.removeAttribute('tabindex');
      slot.wrap.removeAttribute('aria-label');
    }
  } else {
    slot.wrap.title = '';
    slot.wrap.tabIndex = -1;
    slot.wrap.removeAttribute('tabindex');
    slot.wrap.removeAttribute('aria-label');
  }
  slot.activeSeal.hidden = !unitIsActive;
  if (activeMatchup !== null) {
    const nextActiveMatchupKey = `${activeMatchup.kind}|${activeMatchup.tip}`;
    if (slot.activeMatchupKey !== nextActiveMatchupKey) {
      slot.activeMatchupKey = nextActiveMatchupKey;
      slot.activeMatchupBadge.hidden = false;
      slot.activeMatchupBadge.className = `nc-active-matchup-badge nc-active-matchup-badge--${activeMatchup.kind} nc-num`;
      slot.activeMatchupBadge.textContent = activeMatchup.label;
      slot.activeMatchupBadge.title = activeMatchup.tip;
      slot.activeMatchupBadge.setAttribute('aria-label', activeMatchup.tip);
    }
  } else {
    clearPartySlotActiveMatchupBadge(slot);
  }
  slot.emptyLabel.hidden = true;
  slot.contentWrap.style.display = 'flex';

  // 32x32 live procedural creature portrait (memoized to avoid redundant per-step canvas redraws)
  const affixIds = safeAffixes.map((a) => a.id);
  const affixKey = affixIds.join(',');
  const safeUnitElement = isValidElementId(rawUnitElement) ? rawUnitElement : null;
  const safeUnitClan = isValidClanId(rawUnitClan) ? rawUnitClan : null;
  const nextPortraitKey = `${safeSpeciesId}|${safeHudPrimitiveStr(rawUnitClan)}|${safeHudPrimitiveStr(rawUnitElement)}|${affixKey}|${unitIsBoss ? 1 : 0}@${dpr}`;
  if (slot.portraitKey !== nextPortraitKey) {
    slot.portraitKey = nextPortraitKey;
    const iconSize = SPRITE_SIZES.icon;
    const pCtx = prepareCanvas(slot.portraitCanvas, iconSize, iconSize);
    if (pCtx) {
      drawCreature(
        pCtx,
        {
          speciesId: safeSpeciesId,
          clan: (safeUnitClan ?? 'corrode') as UnitView['clan'],
          element: (safeUnitElement ?? 'fire') as UnitView['element'],
          affixes: affixIds,
          isBoss: unitIsBoss,
          facing: 'right',
        },
        iconSize / 2,
        iconSize / 2,
        iconSize,
        0,
      );
    }
  }

  slot.nameEl.textContent = safeUnitName;
  slot.rowChip.textContent = safeUnitRow === 'front' ? '前排' : '后排';
  slot.rowChip.className =
    safeUnitRow === 'front' ? 'nc-row-chip nc-row-chip--front' : 'nc-row-chip';

  // 16px WuXing & Clan emblems (memoized with DPR invalidation & own-property prototype-key guard)
  const embSize = SPRITE_SIZES.emblemSmall;
  const nextElementKey = `${safeUnitElement ?? ''}@${dpr}`;
  if (slot.elementKey !== nextElementKey) {
    slot.elementKey = nextElementKey;
    const elCtx = prepareCanvas(slot.elementCanvas, embSize, embSize);
    if (elCtx && safeUnitElement !== null) {
      drawElementEmblem(elCtx, safeUnitElement, embSize / 2, embSize / 2, embSize);
    }
  }
  slot.elementLabel.textContent = getSafeElementLabel(rawUnitElement);

  const nextClanKey = `${safeUnitClan ?? ''}@${dpr}`;
  if (slot.clanKey !== nextClanKey) {
    slot.clanKey = nextClanKey;
    const clanCtx = prepareCanvas(slot.clanCanvas, embSize, embSize);
    if (clanCtx && safeUnitClan !== null) {
      drawClanEmblem(clanCtx, safeUnitClan, embSize / 2, embSize / 2, embSize);
    }
  }
  slot.clanLabel.textContent = getSafeClanShortLabel(rawUnitClan);

  // Compact rolled affix short tag(s) in emblems row (0px extra card height; non-color polarity glyph + full tooltip)
  const nextAffixKey = safeAffixes
    .map((a) => `${a.id}:${a.polarity}:${a.name}:${a.summary}`)
    .join('|');
  if (slot.affixKey !== nextAffixKey) {
    slot.affixKey = nextAffixKey;
    slot.affixWrap.replaceChildren();
    if (safeAffixes.length > 0) {
      slot.affixWrap.hidden = false;
      const affixListText = safeAffixes
        .map(
          (a) =>
            `${getSafeAffixPolarityGlyph(a.polarity)} ${a.name}（${getSafeAffixPolarityLabel(a.polarity)}）：${a.summary}`,
        )
        .join('；');
      const fullTooltip =
        safeAffixes.length > 1 ? `共 ${safeAffixes.length} 条词条：${affixListText}` : affixListText;
      const first = safeAffixes[0]!;
      const primaryChip = createEl(
        'span',
        `nc-affix-chip nc-affix-chip--${first.polarity}`,
        `${getSafeAffixPolarityGlyph(first.polarity)}${first.name}`,
      );
      primaryChip.title = fullTooltip;
      primaryChip.setAttribute('aria-label', fullTooltip);
      slot.affixWrap.appendChild(primaryChip);
      if (safeAffixes.length > 1) {
        const extraCount = safeAffixes.length - 1;
        const hasHiddenCursed = safeAffixes.slice(1).some((a) => a.polarity === 'cursed');
        const moreChip = createEl(
          'span',
          hasHiddenCursed
            ? 'nc-affix-chip nc-affix-chip--more nc-affix-chip--more-cursed nc-num'
            : 'nc-affix-chip nc-affix-chip--more nc-num',
          `+${extraCount}词`,
        );
        if (hasHiddenCursed) {
          moreChip.dataset.cursedGlyph = '▼';
        }
        moreChip.title = fullTooltip;
        moreChip.setAttribute(
          'aria-label',
          hasHiddenCursed
            ? `另有 ${extraCount} 条词条，含异变词条（${fullTooltip}）`
            : `另有 ${extraCount} 条词条（${fullTooltip}）`,
        );
        slot.affixWrap.appendChild(moreChip);
      }
    } else {
      slot.affixWrap.hidden = true;
    }
  }

  // Dual HP + Shield bars & tabular readout
  const isLowHp = safeHp > 0 && safeHp / safeMaxHp <= 0.3;
  slot.hpText.className = isFainted
    ? 'nc-hp-text nc-hp-text--fainted'
    : isLowHp
      ? 'nc-hp-text nc-hp-text--low'
      : 'nc-hp-text';
  slot.hpText.textContent = isFainted
    ? `${safeHp}/${safeMaxHp} · 已退场`
    : isLowHp
      ? `${safeHp}/${safeMaxHp} · 危`
      : `${safeHp}/${safeMaxHp}`;

  if (!isFainted && safeShield > 0) {
    slot.shieldWrap.hidden = false;
    slot.shieldText.textContent = `+${safeShield}`;
    const shieldTip = `当前护盾 ${safeShield}：优先抵挡敌方直接伤害与回合末侵蚀`;
    slot.shieldWrap.title = shieldTip;
    slot.shieldWrap.setAttribute('aria-label', shieldTip);
    if (slot.shieldDpr !== dpr) {
      slot.shieldDpr = dpr;
      const shCtx = prepareCanvas(slot.shieldCanvas, 12, 12);
      if (shCtx) {
        drawStatusGlyph(shCtx, 'shield', 6, 6, 12, { color: PALETTE.jadeBright });
      }
    }
  } else {
    slot.shieldWrap.hidden = true;
    slot.shieldText.textContent = '';
    slot.shieldWrap.title = '';
    slot.shieldWrap.removeAttribute('aria-label');
  }

  slot.hpBar.className = isLowHp ? 'nc-bar-hp nc-bar-hp--low' : 'nc-bar-hp';

  const hpOffsetPct = Number((hpRatio * 100).toFixed(2));
  const nextShieldTransform = `translateX(${hpOffsetPct}%) scaleX(${shieldRatio})`;
  if (slot.shieldBarTransform !== nextShieldTransform) {
    slot.shieldBarTransform = nextShieldTransform;
    slot.shieldBar.style.transform = nextShieldTransform;
  }
  slot.shieldBar.hidden = isFainted || safeShield <= 0;

  if (isFainted) {
    slot.weaknessBadge.hidden = true;
    slot.chargeBadge.hidden = true;
    slot.chargeBadge.title = '';
    slot.chargeBadge.removeAttribute('aria-label');
    clearPartySlotSwitchBadge(slot);
    clearPartySlotEotBadge(slot);
    if (slot.statusKey !== 'fainted') {
      slot.statusKey = 'fainted';
      slot.statusPillsWrap.replaceChildren();
    }
    slot.statusPillsWrap.hidden = true;
    slot.statusRowVisiblePills = 0;
    setElementClass(slot.statusRow, 'nc-slot-status-row--crowded', false);
    return;
  }

  // Weakness is strictly an enemy-side pact stat; never display a misleading 虚弱 badge on player party cards.
  slot.weaknessBadge.hidden = true;
  slot.weaknessText.textContent = '';

  // Charge badge (supports null maxCharge when live sim does not expose charge cap yet)
  slot.chargeBadge.hidden = false;
  const safeCharge = safeInt(safeHudProp<number>(unit, 'charge', 0), 0);
  const rawMaxChargeVal = safeHudProp<unknown>(unit, 'maxCharge', null);
  const safeMaxCharge = rawMaxChargeVal !== null ? safeInt(rawMaxChargeVal as number, 1) : null;
  const isChargeFull = safeMaxCharge !== null && safeCharge >= safeMaxCharge;
  slot.chargeVal.textContent =
    safeMaxCharge !== null ? `${safeCharge}/${safeMaxCharge}` : `${safeCharge}`;
  const chargeTip =
    safeMaxCharge !== null
      ? isChargeFull
        ? `充能 ${safeCharge}/${safeMaxCharge}（已满）：可释放消耗充能的高阶招式`
        : `充能 ${safeCharge}/${safeMaxCharge}：使用基础招式可积攒充能，用于释放高阶招式`
      : `充能 ${safeCharge}：使用基础招式可积攒充能，用于释放高阶招式`;
  slot.chargeBadge.title = chargeTip;
  slot.chargeBadge.setAttribute('aria-label', chargeTip);
  slot.chargeBadge.className = isChargeFull
    ? 'nc-status-badge nc-status-badge--charge-full nc-num'
    : 'nc-status-badge nc-num';
  const nextChargeKey = `${isChargeFull ? 'full' : 'normal'}@${dpr}`;
  if (slot.chargeKey !== nextChargeKey) {
    slot.chargeKey = nextChargeKey;
    const chCtx = prepareCanvas(slot.chargeCanvas, 13, 13);
    if (chCtx) {
      drawStatusGlyph(chCtx, 'charge', 6.5, 6.5, 13, {
        color: isChargeFull ? PALETTE.amberBright : PALETTE.textSecondary,
      });
    }
  }

  // Compact battle switch-in matchup & incoming-risk badge (living bench allies only; memoized, zero canvases)
  const rawBadgeLabel =
    forecast !== undefined ? sanitizePopoverCopy(safeHudProp<unknown>(forecast, 'badgeLabel', undefined)) : '';
  const isInterruptSwitch = forecastInterruptsBoss;
  if (forecast !== undefined && (rawBadgeLabel.length > 0 || isInterruptSwitch)) {
    const rawForecastTone = safeHudProp<unknown>(forecast, 'badgeTone', undefined);
    const forecastLethal = Boolean(safeHudProp<unknown>(forecast, 'lethalRisk', false));
    const forecastHighRisk = safeHudProp<unknown>(forecast, 'highRisk', false) === true;
    const forecastMatchup = safeHudProp<unknown>(forecast, 'matchup', undefined);
    const tone: NonNullable<NonNullable<UnitView['switchForecast']>['badgeTone']> =
      rawForecastTone === 'lethal' ||
      rawForecastTone === 'disadvantage' ||
      rawForecastTone === 'advantage' ||
      rawForecastTone === 'risk'
        ? rawForecastTone
        : forecastLethal
          ? 'lethal'
          : forecastMatchup === 'disadvantage'
            ? 'disadvantage'
            : forecastMatchup === 'advantage'
              ? 'advantage'
              : 'risk';
    const isAdvantageHighRisk =
      !isInterruptSwitch && tone === 'advantage' && forecastHighRisk;
    const displayBadgeLabel = isInterruptSwitch
      ? forecastLethal
        ? '✦可打断·危'
        : '✦ 可打断'
      : isAdvantageHighRisk
        ? '克·承压!'
        : rawBadgeLabel;
    const badgeClassName = isInterruptSwitch
      ? forecastLethal
        ? 'nc-switch-badge nc-switch-badge--lethal nc-switch-badge--interrupt nc-num'
        : 'nc-switch-badge nc-switch-badge--interrupt nc-num'
      : isAdvantageHighRisk
        ? 'nc-switch-badge nc-switch-badge--advantage nc-switch-badge--high-risk nc-num'
        : `nc-switch-badge nc-switch-badge--${tone} nc-num`;
    const baseSwitchTip =
      isInterruptSwitch &&
      forecastTooltip.length === 0 &&
      rawBadgeLabel.length === 0 &&
      !forecastLethal
        ? ''
        : formatSwitchBadgeTooltip(
            rawBadgeLabel.length > 0 ? rawBadgeLabel : displayBadgeLabel,
            tone,
            isAdvantageHighRisk,
            forecastTooltip,
          );
    const resolvedSwitchTip =
      forecastInterruptTip.length > 0 &&
      !(
        forecastInterruptReason.length > 0
          ? baseSwitchTip.includes(forecastInterruptReason) && baseSwitchTip.includes('可打断')
          : baseSwitchTip.includes('可打断')
      )
        ? baseSwitchTip.length > 0
          ? `${forecastInterruptTip} · ${baseSwitchTip}`
          : forecastInterruptTip
        : baseSwitchTip;
    const nextSwitchKey =
      `${tone}|${isAdvantageHighRisk ? '1' : '0'}|${isInterruptSwitch ? '1' : '0'}|${forecastLethal ? '1' : '0'}|${forecastInterruptReason}|${displayBadgeLabel}|${resolvedSwitchTip}`;
    if (slot.switchForecastKey !== nextSwitchKey) {
      slot.switchForecastKey = nextSwitchKey;
      slot.switchBadge.hidden = false;
      slot.switchBadge.className = badgeClassName;
      slot.switchBadge.textContent = displayBadgeLabel;
      slot.switchBadge.title = resolvedSwitchTip;
      slot.switchBadge.setAttribute('aria-label', resolvedSwitchTip);
    }
  } else {
    clearPartySlotSwitchBadge(slot);
  }

  // Compact End-of-Turn corrode / pending_echo damage & lethal warning badge (memoized, zero canvases)
  // R69-B9K (@mon-core [R163-Play-2]): When shield absorbs 100% of EOT DoT (netHpDamage === 0, !lethalRisk),
  // display neutral jade `盾抵N` (.nc-eot-badge--shielded) instead of misleading alarm `末-N`.
  if (hasValidEot && eotWarning !== undefined) {
    const isEotLethal = safeHudProp<unknown>(eotWarning, 'lethalRisk', false) === true;
    const rawEotNet = safeHudProp<unknown>(eotWarning, 'netHpDamage', undefined);
    const eotTotalInt = safeInt(rawEotTotal as number, 0);
    const eotNetInt =
      typeof rawEotNet === 'number' && Number.isFinite(rawEotNet)
        ? safeInt(rawEotNet, 0)
        : eotTotalInt;
    const isEotFullyShielded = !isEotLethal && eotTotalInt > 0 && eotNetInt === 0;
    const displayEotLabel = isEotFullyShielded ? `盾抵${eotTotalInt}` : rawEotLabel;
    const nextEotKey = `${isEotLethal ? '2' : isEotFullyShielded ? '1' : '0'}|${displayEotLabel}|${resolvedEotTip}`;
    if (slot.eotWarningKey !== nextEotKey) {
      slot.eotWarningKey = nextEotKey;
      slot.eotBadge.hidden = false;
      slot.eotBadge.className = isEotLethal
        ? 'nc-eot-badge nc-eot-badge--lethal nc-num'
        : isEotFullyShielded
          ? 'nc-eot-badge nc-eot-badge--shielded nc-num'
          : 'nc-eot-badge nc-num';
      slot.eotBadge.textContent = displayEotLabel;
      slot.eotBadge.title = resolvedEotTip;
      slot.eotBadge.setAttribute('aria-label', resolvedEotTip);
    }
  } else {
    clearPartySlotEotBadge(slot);
  }

  const hasSwitchAndEot = !slot.switchBadge.hidden && !slot.eotBadge.hidden;
  const maxVisibleStatusChips = hasSwitchAndEot ? 1 : 2;

  // Compact clan/combat status pills (memoized, strictly single-row with live clan telemetry & explanatory tooltips)
  const validStatuses: Array<{
    readonly id: string;
    readonly tone: NonNullable<UnitView['statuses']>[number]['tone'];
    readonly shortLabel: string;
    readonly stacks: number;
    readonly duration: number;
  }> = [];
  const rawUnitStatuses = safeHudProp<unknown>(unit, 'statuses', null);
  if (safeIsArray(rawUnitStatuses)) {
    const statusLimit = safeBoundedLength(rawUnitStatuses, MAX_HUD_UNIT_STATUSES);
    for (let i = 0; i < statusLimit; i += 1) {
      if (!safeHudHasIndex(rawUnitStatuses, i)) {
        continue;
      }
      const st = safeHudProp<unknown>(rawUnitStatuses, String(i), null);
      if (!isSafeHudRecord(st)) {
        continue;
      }
      const rawShort = safeHudProp<unknown>(st, 'shortLabel', undefined);
      const rawStacks = safeHudProp<unknown>(st, 'stacks', undefined);
      if (
        typeof rawShort === 'string' &&
        rawShort.trim().length > 0 &&
        typeof rawStacks === 'number' &&
        Number.isFinite(rawStacks) &&
        Math.floor(rawStacks) > 0
      ) {
        const rawStId = safeHudProp<unknown>(st, 'id', '');
        const rawStDur = safeHudProp<unknown>(st, 'duration', 0);
        const rawStTone = safeHudProp<unknown>(st, 'tone', undefined);
        validStatuses.push({
          id: typeof rawStId === 'string' ? rawStId : safeHudPrimitiveStr(rawStId),
          tone: getSafeStatusTone(rawStTone),
          shortLabel: rawShort.trim(),
          stacks: Math.floor(rawStacks),
          duration:
            typeof rawStDur === 'number' && Number.isFinite(rawStDur) ? Math.floor(rawStDur) : 0,
        });
      }
    }
  }
  const rawClanTelVal = safeHudProp<unknown>(unit, 'clanTelemetry', undefined);
  const clanTelemetry = isSafeHudRecord(rawClanTelVal) ? rawClanTelVal : undefined;
  const telCorrodeDefShred =
    clanTelemetry !== undefined ? safeInt(safeHudProp<number>(clanTelemetry, 'corrodeDefShred', 0), 0) : 0;
  const telCorrodeEotDamage =
    clanTelemetry !== undefined ? safeInt(safeHudProp<number>(clanTelemetry, 'corrodeEotDamage', 0), 0) : 0;
  const telSealSlow =
    clanTelemetry !== undefined ? safeInt(safeHudProp<number>(clanTelemetry, 'sealSlow', 0), 0) : 0;
  const rawTelEmberPct =
    clanTelemetry !== undefined ? safeHudProp<unknown>(clanTelemetry, 'emberBonusPct', 0) : 0;
  const emberBonusPct =
    safeUnitClan === 'ember' &&
    typeof rawTelEmberPct === 'number' &&
    Number.isFinite(rawTelEmberPct) &&
    rawTelEmberPct > 0
      ? Math.floor(rawTelEmberPct)
      : 0;
  const hasEmberStatus = validStatuses.some((st) => st.id === 'ember');
  const nextStatusKey =
    validStatuses
      .map((st) => `${st.id}:${st.tone}:${st.shortLabel}:${st.stacks}:${st.duration}`)
      .join('|') +
    `|t:${telCorrodeDefShred}:${telCorrodeEotDamage}:${telSealSlow}:${emberBonusPct}|a:${unitIsActive ? 1 : 0}|m:${maxVisibleStatusChips}`;
  if (slot.statusKey !== nextStatusKey) {
    slot.statusKey = nextStatusKey;
    const formatChipDisplay = (
      st: (typeof validStatuses)[number],
    ): { readonly text: string; readonly decayArrow: boolean; readonly emberPctExt?: string; readonly vulnExt?: string; readonly vulnSuffix?: string } => {
      const label = st.shortLabel;
      const stacks = st.stacks;
      if (st.id === 'seal' && telSealSlow > 0) {
        return { text: `${label}${stacks}`, decayArrow: true };
      }
      if (st.id === 'ember' && emberBonusPct > 0) {
        return { text: `${label}${stacks}`, decayArrow: false, emberPctExt: `+${emberBonusPct}%` };
      }
      if (st.id === 'vulnerable' && label.length >= 2) {
        return { text: label.slice(0, 1), decayArrow: false, vulnExt: label.slice(1), vulnSuffix: String(stacks) };
      }
      return { text: `${label}${stacks}`, decayArrow: false };
    };
    const describeStatus = (st: (typeof validStatuses)[number]): string => {
      const label = st.shortLabel;
      const stacks = st.stacks;
      const durSuffix = st.duration > 0 ? `（余 ${st.duration} 回合）` : '';
      switch (st.id) {
        case 'corrode': {
          const shred = telCorrodeDefShred;
          const eot = telCorrodeEotDamage;
          const detail =
            eot > 0
              ? `回合末侵蚀 -${eot} 气血${shred > 0 ? `并破甲 -${shred}` : ''}（前/后排均会发作）`
              : '回合末持续侵蚀损血并削弱护甲（前/后排均会发作）';
          return `${label}×${stacks}${durSuffix}：${detail}`;
        }
        case 'seal': {
          const slow = telSealSlow;
          return slow > 0
            ? `刻印 ${stacks} 层${durSuffix}：速度降低 ${slow}（最高 -4），敌方技能可引爆`
            : `刻印 ${stacks} 层${durSuffix}：满 3 层起降速（最高 -4），敌方技能可引爆`;
        }
        case 'echo':
          return `回声标记 ${stacks} 层${durSuffix}：可触发余响联动`;
        case 'pending_echo':
          return `余响蓄势 ${stacks}${durSuffix}：回合末或换阵时追加回响伤害`;
        case 'ember':
          return emberBonusPct > 0
            ? `残薪增伤 +${emberBonusPct}%${durSuffix}（按已损气血与烬 ${stacks} 层累加）`
            : `残薪烬火 ${stacks} 层${durSuffix}：按已损气血与烬层累加增伤`;
        case 'vulnerable':
          return `${label}×${stacks}${durSuffix}：受到伤害提高（每层 +12%，最高 +48%）`;
        case 'charge_lock':
          return `${label}×${stacks}${durSuffix}：暂时无法获得充能`;
        default:
          return `${label}×${stacks}${durSuffix}：战斗状态效果`;
      }
    };
    const displayChips: Array<{
      readonly id: string;
      readonly tone: string;
      readonly text: string;
      readonly decayArrow: boolean;
      readonly emberPctExt?: string;
      readonly vulnExt?: string;
      readonly vulnSuffix?: string;
      readonly title: string;
    }> = validStatuses.map((st) => {
      const formatted = formatChipDisplay(st);
      return {
        id: st.id,
        tone: st.tone,
        text: formatted.text,
        decayArrow: formatted.decayArrow,
        emberPctExt: formatted.emberPctExt,
        vulnExt: formatted.vulnExt,
        vulnSuffix: formatted.vulnSuffix,
        title: describeStatus(st),
      };
    });
    if (!hasEmberStatus && emberBonusPct > 0) {
      displayChips.unshift({
        id: 'ember_bonus',
        tone: 'ember',
        text: `燃+${emberBonusPct}%`,
        decayArrow: false,
        title: `残薪增伤 +${emberBonusPct}%（按已损气血与烬层累加）`,
      });
    }
    if (hasSwitchAndEot) {
      // When both switch & EOT badges share the compact status row, keep the active corrode DoT pill
      // visible in the single uncollapsed slot (compact width + preserves EOT cause clarity).
      const corrodeIdx = displayChips.findIndex((item) => item.id === 'corrode');
      if (corrodeIdx > 0) {
        const [corrodeItem] = displayChips.splice(corrodeIdx, 1);
        if (corrodeItem !== undefined) {
          displayChips.unshift(corrodeItem);
        }
      }
    }
    slot.statusPillsWrap.replaceChildren();
    if (displayChips.length > 0) {
      slot.statusPillsWrap.hidden = false;
      for (const item of displayChips.slice(0, maxVisibleStatusChips)) {
        const chip = createEl(
          'span',
          `nc-status-badge nc-status-badge--${item.tone} nc-num`,
        );
        if (item.decayArrow) {
          chip.appendChild(createEl('span', undefined, item.text));
          chip.appendChild(createEl('span', 'nc-status-decay-arrow', '↓'));
        } else if (item.emberPctExt !== undefined) {
          // R69-B9K (16781 R147 Top #3): Isolate `+N%` into `.nc-ember-pct-ext` so crowded 720p battle cards can visually collapse it to sr-only while preserving full textContent & tooltip
          chip.appendChild(createEl('span', undefined, item.text));
          chip.appendChild(createEl('span', 'nc-ember-pct-ext', item.emberPctExt));
        } else if (item.vulnExt !== undefined && item.vulnSuffix !== undefined) {
          // R69-B9L (16781 R149 #1): Isolate 2nd char of `易伤N` into `.nc-vuln-label-ext` for crowded 720p battle slots (visual `易N`, verbatim `textContent="易伤N"`)
          chip.appendChild(createEl('span', undefined, item.text));
          chip.appendChild(createEl('span', 'nc-vuln-label-ext', item.vulnExt));
          chip.appendChild(createEl('span', undefined, item.vulnSuffix));
        } else {
          chip.textContent = item.text;
        }
        chip.title = item.title;
        chip.setAttribute('aria-label', item.title);
        slot.statusPillsWrap.appendChild(chip);
      }
      if (displayChips.length > maxVisibleStatusChips) {
        const hiddenItems = displayChips.slice(maxVisibleStatusChips);
        const hasHiddenNegative = hiddenItems.some(
          (it) =>
            it.tone === 'debuff' ||
            it.tone === 'corrode' ||
            it.tone === 'seal' ||
            it.tone === 'weakness',
        );
        const overflowTitle = hiddenItems.map((it) => it.title).join('；');
        const overflowChip = createEl(
          'span',
          hasHiddenNegative
            ? 'nc-status-badge nc-status-badge--overflow nc-status-badge--overflow-warn nc-num'
            : 'nc-status-badge nc-status-badge--overflow nc-num',
          `+${hiddenItems.length}`,
        );
        overflowChip.title = overflowTitle;
        overflowChip.setAttribute(
          'aria-label',
          `另有 ${hiddenItems.length} 项战斗状态：${overflowTitle}`,
        );
        slot.statusPillsWrap.appendChild(overflowChip);
      }
      slot.statusRowVisiblePills =
        Math.min(displayChips.length, maxVisibleStatusChips) +
        (displayChips.length > maxVisibleStatusChips ? 1 : 0);
    } else {
      slot.statusPillsWrap.hidden = true;
      slot.statusRowVisiblePills = 0;
    }
  }

  const totalVisibleBadges =
    (slot.chargeBadge.hidden ? 0 : 1) +
    (slot.switchBadge.hidden ? 0 : 1) +
    (slot.eotBadge.hidden ? 0 : 1) +
    slot.statusRowVisiblePills;
  setElementClass(slot.statusRow, 'nc-slot-status-row--crowded', totalVisibleBadges >= 4);
}

interface LegendEntry {
  readonly label: string;
  readonly marker: RoomMarker | 'player' | 'vault' | 'hearth' | 'brazier';
  readonly conditionalVault?: boolean;
  readonly conditionalTrap?: boolean;
  readonly conditionalAltar?: boolean;
  readonly conditionalElite?: boolean;
  readonly conditionalSecret?: boolean;
  readonly conditionalHearth?: boolean;
  readonly conditionalBrazier?: boolean;
}

export function encodeMinimapMarkerCode(marker: string | undefined): number {
  switch (marker) {
    case undefined:
    case '':
    case 'none':
      return 0;
    case 'player':
      return 1;
    case 'stairs':
      return 2;
    case 'shrine':
      return 3;
    case 'sanctuary':
      return 4;
    case 'boss':
      return 5;
    case 'encounter':
      return 6;
    case 'vault':
      return 7;
    case 'trap':
      return 8;
    case 'altar':
      return 9;
    case 'elite':
      return 10;
    case 'secret':
    case 'secret_room':
      return 11;
    case 'relic':
      return 12;
    case 'exit':
      return 13;
    case 'entrance':
      return 14;
    case 'start':
      return 15;
    case 'elite_trial':
      return 16;
    default:
      return 31;
  }
}

interface MinimapCellsScanScratch {
  hash: number;
  hearthsHash: number;
  braziersHash: number;
  legendFlags: number;
}

const minimapCellsScanScratch: MinimapCellsScanScratch = {
  hash: 0,
  hearthsHash: 0,
  braziersHash: 0,
  legendFlags: 0,
};

export function hashMinimapCells(
  cells: readonly DungeonView['cells'][number][],
  width?: number,
  height?: number,
): number {
  scanMinimapCellsInto(cells, minimapCellsScanScratch, width, height);
  return minimapCellsScanScratch.hash;
}

function scanMinimapCellsInto(
  cells: readonly DungeonView['cells'][number][],
  out: MinimapCellsScanScratch,
  width?: number,
  height?: number,
  hearthScratch?: number[],
  brazierScratch?: number[],
): void {
  let h = 0x811c9dc5;
  let legendFlags = 0;
  const hearthLen = hearthScratch !== undefined ? hearthScratch.length : 0;
  const brazierLen = brazierScratch !== undefined ? brazierScratch.length : 0;
  if (!safeIsArray(cells)) {
    out.hash = h >>> 0;
    out.hearthsHash = 0x811c9dc5;
    out.braziersHash = 0x811c9dc5;
    out.legendFlags = 0;
    return;
  }
  const hasCols = width !== undefined;
  const hasRows = height !== undefined;
  const cols = hasCols ? safeInt(width, 1) : 0;
  const rows = hasRows ? safeInt(height, 1) : 0;
  if (hasCols && hasRows) {
    const totalCells = cols * rows;
    if (!Number.isFinite(totalCells) || totalCells <= 0 || totalCells > MAX_MINIMAP_CELLS) {
      out.hash = h >>> 0;
      out.hearthsHash = 0x811c9dc5;
      out.braziersHash = 0x811c9dc5;
      out.legendFlags = 0;
      return;
    }
  }
  // When bounded by cols * rows <= MAX_MINIMAP_CELLS (65536) with cols, rows >= 1,
  // every valid integer cell satisfies 0 <= c.x, c.y <= 65535, so (c.x << 16) | c.y
  // packs both coordinates losslessly into one 32-bit FNV-1a mix.
  const bounded16 = hasCols && hasRows && cols <= 65536 && rows <= 65536;
  const cellLimit = safeBoundedLength(cells, MAX_MINIMAP_CELLS);
  for (let i = 0; i < cellLimit; i += 1) {
    let cx: number;
    let cy: number;
    let fog: unknown;
    let walkable: boolean;
    let marker: string | undefined;
    let hasLantern: boolean;
    let chasing: boolean;
    try {
      if (!Object.prototype.hasOwnProperty.call(cells, i)) {
        continue;
      }
      const c = cells[i];
      if (c == null || typeof c !== 'object') {
        continue;
      }
      const rawX = c.x;
      const rawY = c.y;
      if (
        typeof rawX !== 'number' ||
        typeof rawY !== 'number' ||
        !Number.isInteger(rawX) ||
        !Number.isInteger(rawY) ||
        rawX < 0 ||
        rawY < 0 ||
        (hasCols && rawX >= cols) ||
        (hasRows && rawY >= rows)
      ) {
        continue;
      }
      cx = rawX;
      cy = rawY;
      fog = c.fog;
      walkable = Boolean(c.walkable);
      marker = c.marker;
      hasLantern = Boolean(c.hasLantern);
      chasing = Boolean(c.chasing);
    } catch {
      continue;
    }
    const fogCode = fog === 'visible' ? 2 : fog === 'explored' ? 1 : 0;
    if (hearthLen > 0) {
      for (let k = 0; k < hearthLen; k += MINIMAP_HEARTH_STRIDE) {
        if (hearthScratch![k] === cx && hearthScratch![k + 1] === cy) {
          hearthScratch![k + 3] = fogCode !== 0 && walkable ? 1 : 0;
        }
      }
    }
    if (brazierLen > 0) {
      for (let k = 0; k < brazierLen; k += MINIMAP_BRAZIER_STRIDE) {
        if (brazierScratch![k] === cx && brazierScratch![k + 1] === cy) {
          brazierScratch![k + 3] = fogCode !== 0 && walkable ? 1 : 0;
        }
      }
    }
    const markerCode =
      marker === undefined || marker === 'none' || marker === ''
        ? 0
        : encodeMinimapMarkerCode(marker);
    if (fogCode !== 0 && markerCode >= 7 && markerCode <= 16) {
      if (markerCode === 7) {
        legendFlags |= MINIMAP_LEGEND_VAULT;
      } else if (markerCode === 8) {
        legendFlags |= MINIMAP_LEGEND_TRAP;
      } else if (markerCode === 9) {
        legendFlags |= MINIMAP_LEGEND_ALTAR;
      } else if (markerCode === 10 || markerCode === 16) {
        legendFlags |= MINIMAP_LEGEND_ELITE;
      } else if (markerCode === 11) {
        legendFlags |= MINIMAP_LEGEND_SECRET;
      }
    }
    // Zero-allocation FNV-1a over full integer x/y (no & 255 aliasing) + 10-bit flags:
    // bit 0: chasing, bit 1: walkable, bits 2..6: marker (5-bit, 0..31),
    // bits 7..8: fog (2-bit), bit 9: hasLantern
    const flags =
      (hasLantern ? 512 : 0) |
      (fogCode << 7) |
      ((markerCode & 31) << 2) |
      (walkable ? 2 : 0) |
      (chasing ? 1 : 0);
    if (bounded16) {
      h ^= (cx << 16) | cy;
      h = Math.imul(h, 0x01000193);
    } else {
      const xLo = cx | 0;
      const yLo = cy | 0;
      h ^= xLo;
      h = Math.imul(h, 0x01000193);
      if (cx !== xLo) {
        h ^= Math.floor(cx / 0x100000000) | 0;
        h = Math.imul(h, 0x01000193);
      }
      h ^= yLo;
      h = Math.imul(h, 0x01000193);
      if (cy !== yLo) {
        h ^= Math.floor(cy / 0x100000000) | 0;
        h = Math.imul(h, 0x01000193);
      }
    }
    h ^= flags;
    h = Math.imul(h, 0x01000193);
  }
  let hh = 0x811c9dc5;
  if (hearthLen > 0) {
    for (let k = 0; k < hearthLen; k += MINIMAP_HEARTH_STRIDE) {
      if (hearthScratch![k + 3] === 1) {
        legendFlags |= MINIMAP_LEGEND_HEARTH;
        hh ^= ((hearthScratch![k]! << 16) | (hearthScratch![k + 1]! & 0xffff));
        hh = Math.imul(hh, 0x01000193);
        hh ^= hearthScratch![k + 2]!;
        hh = Math.imul(hh, 0x01000193);
      }
    }
  }
  let bh = 0x811c9dc5;
  if (brazierLen > 0) {
    for (let k = 0; k < brazierLen; k += MINIMAP_BRAZIER_STRIDE) {
      if (brazierScratch![k + 3] === 1) {
        legendFlags |= MINIMAP_LEGEND_BRAZIER;
        bh ^= ((brazierScratch![k]! << 16) | (brazierScratch![k + 1]! & 0xffff));
        bh = Math.imul(bh, 0x01000193);
        bh ^= brazierScratch![k + 2]!;
        bh = Math.imul(bh, 0x01000193);
      }
    }
  }
  out.hash = h >>> 0;
  out.hearthsHash = hh >>> 0;
  out.braziersHash = bh >>> 0;
  out.legendFlags = legendFlags;
}

// Preserved as the structural end-marker for the R55 hashMinimapCells zero-allocation static contract test.
function dungeonHasVault(dungeon: DungeonView): boolean {
  let rawCells: unknown;
  try {
    rawCells = dungeon.cells;
  } catch {
    return false;
  }
  if (!safeIsArray(rawCells)) {
    return false;
  }
  const limit = safeBoundedLength(rawCells, MAX_MINIMAP_CELLS);
  for (let i = 0; i < limit; i += 1) {
    try {
      if (!Object.prototype.hasOwnProperty.call(rawCells, i)) {
        continue;
      }
      const cell = rawCells[i] as DungeonView['cells'][number] | null | undefined;
      if (
        cell != null &&
        typeof cell === 'object' &&
        (cell.fog === 'explored' || cell.fog === 'visible') &&
        (cell.marker as string) === 'vault'
      ) {
        return true;
      }
    } catch {
      continue;
    }
  }
  return false;
}

const MINIMAP_LEGEND_ENTRIES: readonly LegendEntry[] = [
  { label: '我方', marker: 'player' },
  { label: '遭遇', marker: 'encounter' },
  { label: '遗物', marker: 'relic' },
  { label: '憩息', marker: 'sanctuary' },
  { label: '出口', marker: 'exit' },
  { label: '首领', marker: 'boss' },
  { label: '残炉', marker: 'hearth', conditionalHearth: true },
  { label: '古炉', marker: 'brazier', conditionalBrazier: true },
  { label: '宝库', marker: 'vault', conditionalVault: true },
  { label: '机关', marker: 'trap', conditionalTrap: true },
  { label: '血契', marker: 'altar', conditionalAltar: true },
  { label: '试炼', marker: 'elite', conditionalElite: true },
  { label: '暗室', marker: 'secret', conditionalSecret: true },
];

function runBestEffort(fn: () => void): void {
  try {
    fn();
  } catch {
    // Best-effort teardown step.
  }
}

function clearChildrenSafe(el: HTMLElement | null | undefined): void {
  if (el === null || el === undefined) {
    return;
  }
  try {
    if (typeof el.replaceChildren === 'function') {
      el.replaceChildren();
      return;
    }
  } catch {
    // Fall through to textContent fallback.
  }
  try {
    el.textContent = '';
  } catch {
    // Best-effort child clearing.
  }
}

function removeElementSafe(el: HTMLElement | null | undefined): void {
  if (el === null || el === undefined) {
    return;
  }
  let removed = false;
  try {
    if (typeof el.remove === 'function') {
      el.remove();
      removed = true;
    }
  } catch {
    removed = false;
  }
  if (!removed) {
    try {
      const parent = el.parentNode;
      if (parent !== null && parent !== undefined && typeof parent.removeChild === 'function') {
        parent.removeChild(el);
      }
    } catch {
      // Best-effort DOM removal fallback.
    }
  }
}

function releaseCanvas(canvas: HTMLCanvasElement): void {
  try {
    canvas.width = 0;
  } catch {
    // Best-effort canvas teardown.
  }
  try {
    canvas.height = 0;
  } catch {
    // Best-effort canvas teardown.
  }
}

function buildMinimapLegend(): {
  readonly element: HTMLDivElement;
  readonly canvases: readonly HTMLCanvasElement[];
  readonly hearthItem: HTMLSpanElement | null;
  readonly brazierItem: HTMLSpanElement | null;
  readonly vaultItem: HTMLSpanElement | null;
  readonly trapItem: HTMLSpanElement | null;
  readonly altarItem: HTMLSpanElement | null;
  readonly eliteItem: HTMLSpanElement | null;
  readonly secretItem: HTMLSpanElement | null;
  readonly redrawIcons: (stairsUnlocked?: boolean) => void;
} {
  const legend = createEl('div', 'nc-minimap-legend');
  const canvases: HTMLCanvasElement[] = [];
  const entriesWithCanvas: Array<{
    readonly marker: LegendEntry['marker'];
    readonly canvas: HTMLCanvasElement;
  }> = [];
  let hearthItem: HTMLSpanElement | null = null;
  let brazierItem: HTMLSpanElement | null = null;
  let vaultItem: HTMLSpanElement | null = null;
  let trapItem: HTMLSpanElement | null = null;
  let altarItem: HTMLSpanElement | null = null;
  let eliteItem: HTMLSpanElement | null = null;
  let secretItem: HTMLSpanElement | null = null;

  for (const entry of MINIMAP_LEGEND_ENTRIES) {
    const item = createEl('span', 'nc-legend-item');
    item.dataset.legendMarker = entry.marker;
    if (entry.conditionalHearth) {
      item.hidden = true;
      hearthItem = item;
    } else if (entry.conditionalBrazier) {
      item.hidden = true;
      brazierItem = item;
    } else if (entry.conditionalVault) {
      item.hidden = true;
      vaultItem = item;
    } else if (entry.conditionalTrap) {
      item.hidden = true;
      trapItem = item;
    } else if (entry.conditionalAltar) {
      item.hidden = true;
      altarItem = item;
    } else if (entry.conditionalElite) {
      item.hidden = true;
      eliteItem = item;
    } else if (entry.conditionalSecret) {
      item.hidden = true;
      secretItem = item;
    }
    const iconCanvas = createEl('canvas', 'nc-legend-canvas');
    canvases.push(iconCanvas);
    entriesWithCanvas.push({ marker: entry.marker, canvas: iconCanvas });
    const label = createEl('span', undefined, entry.label);
    item.appendChild(iconCanvas);
    item.appendChild(label);
    legend.appendChild(item);
  }

  let lastExitUnlocked = false;
  const drawExitLegend = (ctx: CanvasRenderingContext2D): void => {
    if (lastExitUnlocked) {
      ctx.fillStyle = MINIMAP_STAIRS_UNLOCKED_HALO_FILL; ctx.beginPath(); ctx.arc(6, 6, 5.6, 0, Math.PI * 2); ctx.fill();
      ctx.strokeStyle = MINIMAP_STAIRS_UNLOCKED_RING_STROKE; ctx.lineWidth = 1.3; ctx.beginPath(); ctx.arc(6, 6, 5.1, 0, Math.PI * 2); ctx.stroke();
      ctx.fillStyle = withAlpha(PALETTE.bgAbyss, 0.92); ctx.beginPath(); ctx.arc(6, 6, 4.25, 0, Math.PI * 2); ctx.fill();
    }
    drawRoomMarker(ctx, 'exit', 6, 6, lastExitUnlocked ? 7.4 : 11);
  };
  const redrawIcons = (stairsUnlocked?: boolean): void => {
    if (stairsUnlocked !== undefined) {
      if (stairsUnlocked === lastExitUnlocked) return;
      lastExitUnlocked = stairsUnlocked;
      const exitPair = entriesWithCanvas.find((p) => p.marker === 'exit');
      const ctx = exitPair ? prepareCanvas(exitPair.canvas, 12, 12) : null;
      if (ctx) drawExitLegend(ctx);
      return;
    }
    for (let i = 0; i < entriesWithCanvas.length; i += 1) {
      const pair = entriesWithCanvas[i]!;
      const ctx = prepareCanvas(pair.canvas, 12, 12);
      if (!ctx) continue;
      if (pair.marker === 'player') drawPlayerDiamond(ctx, 6, 6, 4.5, false);
      else if (pair.marker === 'hearth') drawCourtyardHearthMinimapMarker(ctx, 6, 6, 9.5, MINIMAP_HEARTH_STATE_KINDLED);
      else if (pair.marker === 'brazier') drawSteleBrazierMinimapMarker(ctx, 6, 6, 9.5, MINIMAP_BRAZIER_STATE_LIT);
      else if (pair.marker === 'vault') drawVaultMarker(ctx, 6, 6, 11);
      else if (pair.marker === 'exit') drawExitLegend(ctx);
      else drawRoomMarker(ctx, pair.marker, 6, 6, 11);
    }
  };
  redrawIcons();

  return {
    element: legend,
    canvases,
    hearthItem,
    brazierItem,
    vaultItem,
    trapItem,
    altarItem,
    eliteItem,
    secretItem,
    redrawIcons,
  };
}

/**
 * Mounts the permanent Nightcodex compact HUD into `container`.
 */
export function mountHud(
  container: HTMLElement,
  handlers?: UiActionHandlers,
): HudController {
  let destroyed = false;
  let wroteDatasetMotion = false;
  let currentRelics: readonly RelicView[] = [];
  let currentRelicCssCategories: readonly RelicView['category'][] = [];
  let lastRelicSignature = '';
  let lastRelicSynergySignature = '';
  let hasRenderedRelics = false;
  interface MutableRelicTagScratch {
    tag: NonNullable<RelicView['synergyTags']>[number]['tag'];
    label: string;
  }
  interface MutableRelicSnapshot {
    id: string;
    name: string;
    rawCategory: unknown;
    cssCategory: RelicView['category'];
    upside: string;
    downside: string;
    charges: number | null;
    active: boolean;
    synergyTagCount: number;
    synergyTags: MutableRelicTagScratch[];
  }
  interface MutableSynergySnapshot {
    tag: RelicSynergyBadgeView['tag'];
    safeLabel: string;
    count: number;
    tier: 1 | 2;
    nextThreshold: 2 | 3 | null;
    pillLabel: string;
    activeBonusSummary: string;
    nextBonusSummary: string | null;
    tooltip: string;
  }
  const scratchRelicSnaps: MutableRelicSnapshot[] = [];
  const scratchSynergySnaps: MutableSynergySnapshot[] = [];
  const scratchSkillRowTargets: (string | undefined)[] = [];
  const scratchSkillNames: (string | undefined)[] = [];
  const scratchSkillKeyHints: (string | undefined)[] = [];
  const scratchSkillCastables: boolean[] = [];
  const scratchSkillBlockedReasons: string[] = [];
  const scratchBattleTargetPreRead: BattleTargetPreReadScratch = {
    hasPreRead: false,
    targetInstanceId: undefined,
    hasReadExplicitTarget: false,
    hasExplicitTarget: undefined,
    selectedTargetRow: undefined,
    selectedTargetName: undefined,
    hasSelectedTargetRow: false,
    hasSelectedTargetName: false,
  };
  const scratchResolveTargetPreRead: {
    foes: readonly UnitView[] | undefined;
    binding: BattleView['binding'];
    targetInstanceId: unknown;
    selectedTargetName: unknown;
    selectedTargetRow: unknown;
  } = {
    foes: undefined,
    binding: null,
    targetInstanceId: undefined,
    selectedTargetName: undefined,
    selectedTargetRow: undefined,
  };
  const scratchBackSnipeCachedSkills: {
    count: number;
    activeSkills: readonly (SkillSlotView | null | undefined)[] | null;
    rowTargets: readonly (string | undefined)[];
    castables: readonly boolean[];
    blockedReasons: readonly string[];
  } = {
    count: 0,
    activeSkills: null,
    rowTargets: scratchSkillRowTargets,
    castables: scratchSkillCastables,
    blockedReasons: scratchSkillBlockedReasons,
  };
  const scratchBackSnipeOpts: {
    readonly cachedSkills: BackSnipeSkillSnapInput;
  } = {
    cachedSkills: scratchBackSnipeCachedSkills,
  };
  let lastResolvedHasLockedTarget = false;
  let hasRenderedParty = false;
  let lastPartyUnits: readonly UnitView[] = [];
  let lastActiveMatchupCtx: ActiveBattleMatchupContext | null = null;
  let lastSynergyStripWasUnmeasured = false;
  let pendingSynergyOverflowRafId: number | null = null;
  let needsSynergyOverflowSync = false;
  let needsRelicOverflowSync = false;
  let needsDownsideLedgerOverflowSync = false;
  let lastDownsideLedgerWasUnmeasured = false;
  let lastDownsideLedgerFadeBottom = false;
  let lastRelicListWasUnmeasured = false;
  let hasRenderedMinimap = false;
  let lastMinimapFloor = -1;
  let lastMinimapGridW = Number.NaN;
  let lastMinimapGridH = Number.NaN;
  let lastMinimapPlayerX = -1;
  let lastMinimapPlayerY = -1;
  let lastMinimapExploredPct: number | undefined = undefined;
  let lastMinimapChasing = -1;
  let lastMinimapStairsUnlocked = -1;
  let lastMinimapCellsHash = 0;
  let lastMinimapHearthsHash = 0;
  let lastMinimapBraziersHash = 0;
  let lastFloorTelemetrySignature = '';
  let lastFloorTelemetryRef: FloorTelemetryView | undefined;
  let lastFloorThemeRef: FloorThemeView | undefined;
  let lastMinimapDungeonRef: DungeonView | null = null;
  let lastMinimapW = 0;
  let lastMinimapH = 0;
  let lastMinimapDpr = 0;
  let lastRenderedDpr = getHiDpiRatio();
  let lastHearthLegendVisible = false;
  let lastBrazierLegendVisible = false;
  let lastVaultLegendVisible = false;
  let lastTrapLegendVisible = false;
  let lastAltarLegendVisible = false;
  let lastEliteLegendVisible = false;
  let lastSecretLegendVisible = false;
  let lastLegendDense = false;
  let pendingResizeRafId: number | null = null;
  let lastDungeonView: DungeonView | null = null;
  let hoveredRelicId: string | null = null;
  let pinnedRelicId: string | null = null;
  let lastRenderedRelicPopoverId: string | null = null;
  let currentActiveSynergies: readonly RelicSynergyBadgeView[] = EMPTY_SYNERGIES;
  const synergyButtonByTag = new Map<string, HTMLButtonElement>();
  let hoveredSynergyTag: string | null = null;
  let pinnedSynergyTag: string | null = null;
  let lastRenderedSynergyPopoverTag: string | null = null;
  let lastRelicPanelHasSynergies = false;
  let lastSynergyStripDense = false;
  let lastSynergyStripUltraDense = false;
  let lastSynergyStripOverflow = false;
  let lastSynergyHiddenCount = 0;
  let lastAuthoritativeSynergyHiddenCount = 0;
  let lastRelicListOverflow = false;
  let lastRelicListHiddenCount = 0;
  let lastMeasuredRelicClientH = 0;
  let lastMeasuredRelicScrollH = 0;
  let lastMeasuredSynergyOverflowOrigin: number | null = null;
  let lastAuthoritativeRelicHiddenCount = 0;
  let currentActiveDownsides: readonly RelicView[] = [];
  let lastRelicDownsideKey = 'hidden';
  let hoveredDownsideLedger = false;
  let pinnedDownsideLedger = false;
  let lastRenderedDownsideLedger = false;
  let lastRenderedRelicPopoverContentKey = '';
  let lastTopBarKey = '';
  let lastAudioMixerKey = '';
  let lastAudioMuted = false;
  let mixerOpen = false;
  let mixerMasterPct = volumeToPct(undefined, DEFAULT_MIXER_MASTER_VOLUME);
  let mixerSfxPct = volumeToPct(undefined, DEFAULT_MIXER_SFX_VOLUME);
  let mixerAmbiencePct = volumeToPct(undefined, DEFAULT_MIXER_AMBIENCE_VOLUME);
  let lastTopBarTurn = Number.NaN;
  let lastMinimapHidden: boolean | null = null;
  let lastBattleLayout: boolean | null = null;
  let lastBattleOutroClass: boolean | null = null;
  let lastRelicToastVictory = false;
  let lastMinimapCoordText = '';
  let lastBindingCleared = false;
  let lastBindingHeaderKey = '';
  let lastBindingCodexKey = 'hidden';
  let lastConditionPillKey = '';
  let lastRelicToastKey = 'hidden';
  let lastCoachKey = 'hidden';
  let inspectedPartySlot: number | null = null;
  let pinnedPartySlot: number | null = null;
  let partyAffixHoverCloseTimer: ReturnType<typeof globalThis.setTimeout> | null = null;
  let lastPartyAffixPinnedVisual = false;
  let lastBottomDockRelicEmpty: boolean | null = null;
  let lastPartyAffixPopoverKey = '';
  let lastPartyAffixAnchorKey = '';
  let lastPartyAffixPopLeft = '';
  const lastPartySlotSigs: string[] = Array.from({ length: PARTY_SLOT_COUNT }, () => '');
  let lastInBattleForParty: boolean | null = null;
  let lastSuppressHitFeedback = false;

  const root = createEl('div', 'nc-hud');
  root.setAttribute('aria-label', '夜谱常驻状态栏');

  // =========================================================================
  // 1. Top Bar
  // =========================================================================
  const topBar = createEl('header', 'nc-topbar');

  const topLeft = createEl('div', 'nc-topbar-left');
  const floorBadge = createEl('span', 'nc-floor-badge nc-num', '第 1/5 层');
  const floorTitle = createEl('span', 'nc-floor-title', '');
  const turnPill = createEl('span', 'nc-meta-pill');
  const turnLabel = createEl('span', undefined, '步数');
  const turnValue = createEl('strong', 'nc-num', '0');
  turnPill.appendChild(turnLabel);
  turnPill.appendChild(turnValue);

  const hostilityPill = createEl('span', 'nc-meta-pill nc-hostility-pill');
  const hostilityLabel = createEl('span', undefined, '本层敌意');
  const hostilityValue = createEl('strong', 'nc-num', '0');
  const initialHostilityTip = formatFloorHostilityTooltip(0);
  hostilityPill.title = initialHostilityTip;
  hostilityPill.setAttribute('aria-label', initialHostilityTip);
  hostilityPill.appendChild(hostilityLabel);
  hostilityPill.appendChild(hostilityValue);
  hostilityPill.hidden = true;

  const chasingPill = createEl('span', 'nc-chasing-pill nc-num', '▲ 追击 0 只');
  chasingPill.hidden = true;

  const seedPill = createEl('span', 'nc-meta-pill nc-seed-pill nc-num', '');
  topLeft.appendChild(floorBadge);
  topLeft.appendChild(floorTitle);
  topLeft.appendChild(turnPill);
  topLeft.appendChild(hostilityPill);
  topLeft.appendChild(chasingPill);
  topLeft.appendChild(seedPill);

  const topRight = createEl('div', 'nc-topbar-right');
  const previewBadge = createEl('span', 'nc-preview-badge', '预览态');
  previewBadge.hidden = true;

  const saveBtn = createEl('button', 'nc-btn nc-save-pill', '✓ 进度已保存');
  saveBtn.type = 'button';
  saveBtn.hidden = true;
  saveBtn.setAttribute('aria-label', '立即确认保存本地进度');

  const codexBtn = createEl('button', 'nc-btn nc-btn--amber nc-codex-btn');
  codexBtn.type = 'button';
  const codexBtnText = createEl('span', undefined, '兽谱 (0/0)');
  const codexBtnPct = createEl('span', 'nc-codex-btn-pct nc-num', '0%');
  const codexBtnKey = createEl('span', 'nc-num', '[C]');
  codexBtn.appendChild(codexBtnText);
  codexBtn.appendChild(codexBtnPct);
  codexBtn.appendChild(codexBtnKey);

  const motionBtn = createEl('button', 'nc-btn nc-motion-btn', '动画：完整');
  motionBtn.type = 'button';
  motionBtn.setAttribute('aria-pressed', 'false');
  motionBtn.setAttribute('aria-label', '切换动画模式：完整或精简');

  const muteBtn = createEl('button', 'nc-btn');
  muteBtn.type = 'button';
  muteBtn.setAttribute('aria-pressed', 'false');
  muteBtn.textContent = '♪ 音效 [M]';

  const mixerInstanceId = nextAudioMixerInstanceId++;
  const mixerPopoverId = `nc-audio-mixer-popover-${mixerInstanceId}`;

  const mixerToggleBtn = createEl('button', 'nc-btn nc-audio-mixer-toggle', '调音');
  mixerToggleBtn.type = 'button';
  mixerToggleBtn.setAttribute('aria-expanded', 'false');
  mixerToggleBtn.setAttribute('aria-haspopup', 'dialog');
  mixerToggleBtn.setAttribute('aria-controls', mixerPopoverId);
  mixerToggleBtn.setAttribute('aria-label', '打开混音设置');
  mixerToggleBtn.title = '打开混音设置（主音量 / 音效 / 环境音）';

  topRight.appendChild(previewBadge);
  topRight.appendChild(saveBtn);
  topRight.appendChild(codexBtn);
  topRight.appendChild(motionBtn);
  topRight.appendChild(muteBtn);
  topRight.appendChild(mixerToggleBtn);

  topBar.appendChild(topLeft);
  topBar.appendChild(topRight);
  root.appendChild(topBar);

  // Compact Top-Right Audio Mixer Popover (hidden by default; anchored below topbar right edge)
  const mixerPopover = createEl('div', 'nc-audio-mixer-popover nc-panel-frame');
  mixerPopover.id = mixerPopoverId;
  mixerPopover.setAttribute('id', mixerPopoverId);
  mixerPopover.setAttribute('role', 'dialog');
  mixerPopover.setAttribute('aria-label', '混音设置');
  mixerPopover.hidden = true;

  const mixerHead = createEl('div', 'nc-audio-mixer-head');
  const mixerTitle = createEl('span', 'nc-audio-mixer-title', '夜庭混音');
  const mixerHeadActions = createEl('div', 'nc-audio-mixer-head-actions');

  const mixerMuteBtn = createEl('button', 'nc-btn nc-audio-mixer-mute', '静音 [M]');
  mixerMuteBtn.type = 'button';
  mixerMuteBtn.setAttribute('aria-pressed', 'false');
  mixerMuteBtn.setAttribute('aria-label', '切换静音状态');

  const mixerCloseBtn = createEl('button', 'nc-btn nc-audio-mixer-close', '×');
  mixerCloseBtn.type = 'button';
  mixerCloseBtn.setAttribute('aria-label', '关闭混音设置');
  mixerCloseBtn.title = '关闭混音设置 [Esc]';

  mixerHeadActions.appendChild(mixerMuteBtn);
  mixerHeadActions.appendChild(mixerCloseBtn);
  mixerHead.appendChild(mixerTitle);
  mixerHead.appendChild(mixerHeadActions);

  interface MixerSliderRefs {
    readonly row: HTMLDivElement;
    readonly input: HTMLInputElement;
    readonly valueEl: HTMLSpanElement;
    lastSliderPct: number;
  }

  const buildMixerSliderRow = (
    channel: 'master' | 'sfx' | 'ambience',
    labelText: string,
    initialPct: number,
  ): MixerSliderRefs => {
    const clampedInitialPct = clampPct(Math.round(initialPct));
    const initialPctStr = String(clampedInitialPct);
    const initialPctLabel = `${clampedInitialPct}%`;
    const inputId = `nc-audio-mixer-${channel}-${mixerInstanceId}`;
    const row = createEl('div', 'nc-audio-mixer-row');
    const label = createEl('label', 'nc-audio-mixer-label', labelText);
    label.htmlFor = inputId;
    label.setAttribute('for', inputId);

    const input = createEl('input', 'nc-audio-mixer-slider');
    input.id = inputId;
    input.setAttribute('id', inputId);
    input.type = 'range';
    input.setAttribute('type', 'range');
    input.min = '0';
    input.max = '100';
    input.step = '1';
    input.value = initialPctStr;
    input.setAttribute('min', '0');
    input.setAttribute('max', '100');
    input.setAttribute('step', '1');
    input.setAttribute('aria-label', labelText);
    input.setAttribute('aria-valuemin', '0');
    input.setAttribute('aria-valuemax', '100');
    input.setAttribute('aria-valuenow', initialPctStr);
    input.setAttribute('aria-valuetext', initialPctLabel);
    setCssCustomProperty(input, '--nc-slider-pct', initialPctLabel);
    input.dataset.mixerChannel = channel;

    const valueEl = createEl('span', 'nc-audio-mixer-val nc-num', initialPctLabel);
    valueEl.dataset.mixerValue = channel;

    row.appendChild(label);
    row.appendChild(input);
    row.appendChild(valueEl);
    return { row, input, valueEl, lastSliderPct: clampedInitialPct };
  };

  const mixerRows = createEl('div', 'nc-audio-mixer-rows');
  const masterSliderRow = buildMixerSliderRow('master', '主音量', mixerMasterPct);
  const sfxSliderRow = buildMixerSliderRow('sfx', '音效', mixerSfxPct);
  const ambienceSliderRow = buildMixerSliderRow('ambience', '环境音', mixerAmbiencePct);
  mixerRows.appendChild(masterSliderRow.row);
  mixerRows.appendChild(sfxSliderRow.row);
  mixerRows.appendChild(ambienceSliderRow.row);

  mixerPopover.appendChild(mixerHead);
  mixerPopover.appendChild(mixerRows);
  root.appendChild(mixerPopover);

  function applyMixerSliderDom(refs: MixerSliderRefs, pct: number): void {
    const clampedPct = clampPct(Math.round(pct));
    const pctStr = String(clampedPct);
    const pctLabel = `${clampedPct}%`;
    refs.input.value = pctStr;
    refs.input.setAttribute('aria-valuenow', pctStr);
    refs.input.setAttribute('aria-valuetext', pctLabel);
    refs.valueEl.textContent = pctLabel;
    if (refs.lastSliderPct !== clampedPct) {
      refs.lastSliderPct = clampedPct;
      setCssCustomProperty(refs.input, '--nc-slider-pct', pctLabel);
    }
  }

  function syncAudioMixerDom(
    muted: boolean,
    masterPct: number,
    sfxPct: number,
    ambiencePct: number,
  ): void {
    lastAudioMuted = muted;
    mixerMasterPct = masterPct;
    mixerSfxPct = sfxPct;
    mixerAmbiencePct = ambiencePct;

    if (mixerPopover.hidden !== !mixerOpen) {
      mixerPopover.hidden = !mixerOpen;
    }
    setElementClass(mixerPopover, 'nc-audio-mixer-popover--muted', muted);
    setElementClass(root, 'nc-hud--mixer-open', mixerOpen);

    const nextToggleClass = mixerOpen
      ? 'nc-btn nc-audio-mixer-toggle nc-btn--active'
      : 'nc-btn nc-audio-mixer-toggle';
    if (mixerToggleBtn.className !== nextToggleClass) {
      mixerToggleBtn.className = nextToggleClass;
    }
    mixerToggleBtn.setAttribute('aria-expanded', mixerOpen ? 'true' : 'false');
    mixerToggleBtn.setAttribute('aria-label', mixerOpen ? '关闭混音设置' : '打开混音设置');

    const nextMuteText = muted ? '✕ 已静音 [M]' : '静音 [M]';
    const nextMuteClass = muted
      ? 'nc-btn nc-audio-mixer-mute nc-btn--active'
      : 'nc-btn nc-audio-mixer-mute';
    if (mixerMuteBtn.textContent !== nextMuteText) {
      mixerMuteBtn.textContent = nextMuteText;
    }
    if (mixerMuteBtn.className !== nextMuteClass) {
      mixerMuteBtn.className = nextMuteClass;
    }
    mixerMuteBtn.setAttribute('aria-pressed', String(muted));

    applyMixerSliderDom(masterSliderRow, masterPct);
    applyMixerSliderDom(sfxSliderRow, sfxPct);
    applyMixerSliderDom(ambienceSliderRow, ambiencePct);
  }

  const mixerFocusables: readonly HTMLElement[] = [
    mixerMuteBtn,
    mixerCloseBtn,
    masterSliderRow.input,
    sfxSliderRow.input,
    ambienceSliderRow.input,
  ];

  const containerOwnerDoc: Document | null = (() => {
    try {
      const owner = (container as { readonly ownerDocument?: unknown }).ownerDocument;
      return owner !== null && owner !== undefined && typeof owner === 'object'
        ? (owner as Document)
        : null;
    } catch {
      return null;
    }
  })();

  function getActiveElementSafe(): Element | null {
    const liveDoc = typeof document !== 'undefined' && document !== null ? document : null;
    if (liveDoc !== null) {
      try {
        const active = liveDoc.activeElement;
        if (active != null) {
          return active;
        }
      } catch {
        // Fall through to container.ownerDocument fallback.
      }
    }
    let liveOwnerDoc: Document | null = null;
    try {
      const rawOwner = (container as { readonly ownerDocument?: unknown }).ownerDocument;
      if (rawOwner !== null && rawOwner !== undefined && typeof rawOwner === 'object') {
        liveOwnerDoc = rawOwner as Document;
      }
    } catch {
      liveOwnerDoc = null;
    }
    const fallbackDoc = liveOwnerDoc ?? containerOwnerDoc;
    if (fallbackDoc !== null && fallbackDoc !== liveDoc) {
      try {
        return fallbackDoc.activeElement ?? null;
      } catch {
        return null;
      }
    }
    return null;
  }

  function focusSafe(el: unknown): boolean {
    if (el === null || el === undefined || typeof el !== 'object') {
      return false;
    }
    try {
      const fn = (el as { readonly focus?: unknown }).focus;
      if (typeof fn !== 'function') {
        return false;
      }
      (fn as () => void).call(el);
      return true;
    } catch {
      return false;
    }
  }

  function blurSafe(el: unknown): void {
    if (el === null || el === undefined || typeof el !== 'object') {
      return;
    }
    try {
      const fn = (el as { readonly blur?: unknown }).blur;
      if (typeof fn === 'function') {
        (fn as () => void).call(el);
      }
    } catch {
      // Ignore hostile blur() implementations.
    }
  }

  function isIndexableCollection(value: unknown): value is ArrayLike<unknown> {
    if (value === null || value === undefined || typeof value !== 'object') {
      return false;
    }
    try {
      const candidate = value as { length?: unknown; [Symbol.iterator]?: unknown };
      return (
        typeof candidate.length === 'number' &&
        Number.isFinite(candidate.length) &&
        candidate.length >= 0 &&
        typeof candidate[Symbol.iterator] === 'function'
      );
    } catch {
      return false;
    }
  }

  function safeGetCollectionLength(list: ArrayLike<unknown>): number {
    try {
      const len = list.length;
      return typeof len === 'number' && Number.isFinite(len) && len > 0 ? len : 0;
    } catch {
      return 0;
    }
  }

  function safeGetCollectionItem(list: ArrayLike<unknown>, index: number): unknown {
    try {
      return list[index];
    } catch {
      return undefined;
    }
  }

  function safeGetAttributeRaw(node: unknown, name: string): unknown {
    if (node === null || node === undefined || typeof node !== 'object') {
      return null;
    }
    try {
      const fn = (node as { readonly getAttribute?: unknown }).getAttribute;
      if (typeof fn !== 'function') {
        return null;
      }
      return (fn as (attr: string) => unknown).call(node, name);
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

  function isNonElementNode(node: unknown): boolean {
    if (node === null || node === undefined || typeof node !== 'object') {
      return true;
    }
    if (
      (typeof document !== 'undefined' && document !== null && node === document) ||
      (containerOwnerDoc !== null && node === containerOwnerDoc)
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

  function getNextParentSafe(node: unknown): unknown {
    if (node === null || node === undefined || typeof node !== 'object') {
      return null;
    }
    try {
      const parentNode = (node as { readonly parentNode?: unknown }).parentNode;
      if (parentNode !== undefined) {
        return parentNode;
      }
    } catch {
      // Fall through to parentElement.
    }
    try {
      return (node as { readonly parentElement?: unknown }).parentElement ?? null;
    } catch {
      return null;
    }
  }

  function getComputedStyleSafe(node: unknown): CSSStyleDeclaration | null {
    if (typeof window === 'undefined' || window === null) {
      return null;
    }
    try {
      const fn = window.getComputedStyle;
      if (typeof fn !== 'function') {
        return null;
      }
      return fn.call(window, node as Element) ?? null;
    } catch {
      return null;
    }
  }

  function isCssHiddenKeyword(raw: unknown, keyword: 'none' | 'hidden'): boolean {
    if (raw === keyword) {
      return true;
    }
    if (typeof raw !== 'string' || raw.length === 0) {
      return false;
    }
    return raw.trim().toLowerCase() === keyword;
  }

  function isNodeComputedHidden(node: unknown): boolean {
    const computed = getComputedStyleSafe(node);
    if (computed !== null) {
      try {
        if (isCssHiddenKeyword(computed.display, 'none')) {
          return true;
        }
      } catch {
        // Continue checking computed visibility independently.
      }
      try {
        if (isCssHiddenKeyword(computed.visibility, 'hidden')) {
          return true;
        }
      } catch {
        // Ignore hostile computed visibility getter.
      }
    }
    return false;
  }

  function isNodeSelfHidden(node: unknown, checkComputed = true): boolean {
    if (node === null || node === undefined || typeof node !== 'object') {
      return true;
    }
    try {
      const rawHidden = (node as { readonly hidden?: unknown }).hidden;
      if (rawHidden === true || (typeof rawHidden === 'string' && rawHidden.length > 0)) {
        return true;
      }
    } catch {
      // Continue checking attributes/styles independently.
    }
    const hiddenAttr = safeGetAttributeRaw(node, 'hidden');
    if (hiddenAttr !== null && hiddenAttr !== undefined) {
      return true;
    }
    if (safeGetAttributeRaw(node, 'aria-hidden') === 'true') {
      return true;
    }
    let style: { readonly display?: unknown; readonly visibility?: unknown } | null | undefined;
    try {
      style = (
        node as {
          readonly style?: { readonly display?: unknown; readonly visibility?: unknown } | null;
        }
      ).style;
    } catch {
      style = null;
    }
    if (style != null) {
      try {
        if (isCssHiddenKeyword(style.display, 'none')) {
          return true;
        }
      } catch {
        // Continue checking inline visibility independently.
      }
      try {
        if (isCssHiddenKeyword(style.visibility, 'hidden')) {
          return true;
        }
      } catch {
        // Ignore hostile inline visibility getter.
      }
    }
    if (checkComputed && isNodeComputedHidden(node)) {
      return true;
    }
    return false;
  }

  const MAX_OTHER_DIALOG_SCAN_DEPTH = 8;
  const MAX_OTHER_DIALOG_SCAN_NODES = 64;
  interface DialogScanBranch {
    readonly nodes: unknown[];
    readonly depths: number[];
    head: number;
  }
  const dialogScanBranches: DialogScanBranch[] = [];

  let cachedVisibleDialogEl: unknown = null;
  let cachedVisibleDialogStopAt: unknown = null;
  const cachedDialogChainNodes: unknown[] = [];
  const cachedDialogChainIds: string[] = [];
  const cachedDialogChainClasses: string[] = [];
  const cachedDialogChainDisplays: string[] = [];
  const cachedDialogChainVisibilities: string[] = [];
  const cachedDialogChainCssTexts: string[] = [];
  const cachedDialogChainAttrCounts: number[] = [];
  const cachedDialogChainAttrKeys: string[] = [];
  const cachedDialogChainAttrVals: string[] = [];
  const dialogNamedNodeMapScratch: {
    attrs: ArrayLike<{ readonly name?: unknown; readonly value?: unknown }> | null;
    len: number;
  } = { attrs: null, len: 0 };

  function invalidateSteadyVisibleDialogCache(): void {
    cachedVisibleDialogEl = null;
    cachedVisibleDialogStopAt = null;
    cachedDialogChainNodes.length = 0;
    cachedDialogChainIds.length = 0;
    cachedDialogChainClasses.length = 0;
    cachedDialogChainDisplays.length = 0;
    cachedDialogChainVisibilities.length = 0;
    cachedDialogChainCssTexts.length = 0;
    cachedDialogChainAttrCounts.length = 0;
    cachedDialogChainAttrKeys.length = 0;
    cachedDialogChainAttrVals.length = 0;
    dialogNamedNodeMapScratch.attrs = null;
    dialogNamedNodeMapScratch.len = 0;
  }

  function readSafeNodeStringProp(node: unknown, prop: 'id' | 'className'): string | null {
    try {
      const v = (node as Record<string, unknown>)[prop];
      return typeof v === 'string' ? v : '';
    } catch {
      return null;
    }
  }

  const dialogStyleReadScratch = { disp: '', vis: '', cssText: '' };

  function readSafeInlineStyleFields(node: unknown): boolean {
    try {
      const st = (
        node as {
          readonly style?: {
            readonly display?: unknown;
            readonly visibility?: unknown;
            readonly cssText?: unknown;
          } | null;
        }
      ).style;
      if (st == null || typeof st !== 'object') {
        dialogStyleReadScratch.disp = '';
        dialogStyleReadScratch.vis = '';
        dialogStyleReadScratch.cssText = '';
        return true;
      }
      dialogStyleReadScratch.disp = typeof st.display === 'string' ? st.display : '';
      dialogStyleReadScratch.vis = typeof st.visibility === 'string' ? st.visibility : '';
      dialogStyleReadScratch.cssText = typeof st.cssText === 'string' ? st.cssText : '';
      return true;
    } catch {
      return false;
    }
  }

  function readSafeNamedNodeMap(node: unknown): boolean {
    try {
      const attrs = (node as { readonly attributes?: unknown }).attributes;
      if (attrs == null || typeof attrs !== 'object') {
        dialogNamedNodeMapScratch.attrs = null;
        dialogNamedNodeMapScratch.len = 0;
        return false;
      }
      const len = (attrs as { readonly length?: unknown }).length;
      if (typeof len !== 'number' || !Number.isInteger(len) || len < 0 || len > 128) {
        dialogNamedNodeMapScratch.attrs = null;
        dialogNamedNodeMapScratch.len = 0;
        return false;
      }
      dialogNamedNodeMapScratch.attrs = attrs as ArrayLike<{
        readonly name?: unknown;
        readonly value?: unknown;
      }>;
      dialogNamedNodeMapScratch.len = len;
      return true;
    } catch {
      dialogNamedNodeMapScratch.attrs = null;
      dialogNamedNodeMapScratch.len = 0;
      return false;
    }
  }

  // R69-B8O R2 ([R136-2][P1]): Zero-allocation full-chain identity + style + attribute verification
  // walking from `el` all the way past `stopAt` (`container`) to `documentElement`.
  function matchesSteadyVisibleDialogCache(el: unknown, stopAt: unknown): boolean {
    if (
      cachedDialogChainNodes.length === 0 ||
      el !== cachedVisibleDialogEl ||
      stopAt !== cachedVisibleDialogStopAt
    ) {
      return false;
    }
    let cur: unknown = el;
    let nodeIdx = 0;
    let attrCursor = 0;
    const expectedNodes = cachedDialogChainNodes.length;
    while (cur !== null && cur !== undefined && !isNonElementNode(cur) && nodeIdx < 64) {
      if (nodeIdx >= expectedNodes || cur !== cachedDialogChainNodes[nodeIdx]) {
        return false;
      }
      const idVal = readSafeNodeStringProp(cur, 'id');
      const clsVal = readSafeNodeStringProp(cur, 'className');
      if (idVal === null || clsVal === null) {
        return false;
      }
      if (
        idVal !== cachedDialogChainIds[nodeIdx] ||
        clsVal !== cachedDialogChainClasses[nodeIdx]
      ) {
        return false;
      }
      if (
        !readSafeInlineStyleFields(cur) ||
        dialogStyleReadScratch.disp !== cachedDialogChainDisplays[nodeIdx] ||
        dialogStyleReadScratch.vis !== cachedDialogChainVisibilities[nodeIdx] ||
        dialogStyleReadScratch.cssText !== cachedDialogChainCssTexts[nodeIdx]
      ) {
        return false;
      }
      if (!readSafeNamedNodeMap(cur)) {
        return false;
      }
      const attrs = dialogNamedNodeMapScratch.attrs!;
      const attrLen = dialogNamedNodeMapScratch.len;
      dialogNamedNodeMapScratch.attrs = null;
      dialogNamedNodeMapScratch.len = 0;
      if (attrLen !== cachedDialogChainAttrCounts[nodeIdx]) {
        return false;
      }
      for (let a = 0; a < attrLen; a += 1) {
        let name: unknown;
        let val: unknown;
        try {
          const item = attrs[a];
          name = item?.name;
          val = item?.value;
        } catch {
          return false;
        }
        if (
          typeof name !== 'string' ||
          typeof val !== 'string' ||
          name !== cachedDialogChainAttrKeys[attrCursor] ||
          val !== cachedDialogChainAttrVals[attrCursor]
        ) {
          return false;
        }
        attrCursor += 1;
      }
      cur = getNextParentSafe(cur);
      nodeIdx += 1;
    }
    return nodeIdx === expectedNodes && attrCursor === cachedDialogChainAttrKeys.length;
  }

  function recordSteadyVisibleDialogCache(el: unknown, stopAt: unknown): void {
    invalidateSteadyVisibleDialogCache();
    let cur: unknown = el;
    let hops = 0;
    while (cur !== null && cur !== undefined && !isNonElementNode(cur) && hops < 64) {
      const idVal = readSafeNodeStringProp(cur, 'id');
      const clsVal = readSafeNodeStringProp(cur, 'className');
      const stOk = readSafeInlineStyleFields(cur);
      const attrsOk = readSafeNamedNodeMap(cur);
      if (idVal === null || clsVal === null || !stOk || !attrsOk) {
        invalidateSteadyVisibleDialogCache();
        return;
      }
      const attrs = dialogNamedNodeMapScratch.attrs!;
      const attrLen = dialogNamedNodeMapScratch.len;
      dialogNamedNodeMapScratch.attrs = null;
      dialogNamedNodeMapScratch.len = 0;
      cachedDialogChainNodes.push(cur);
      cachedDialogChainIds.push(idVal);
      cachedDialogChainClasses.push(clsVal);
      cachedDialogChainDisplays.push(dialogStyleReadScratch.disp);
      cachedDialogChainVisibilities.push(dialogStyleReadScratch.vis);
      cachedDialogChainCssTexts.push(dialogStyleReadScratch.cssText);
      cachedDialogChainAttrCounts.push(attrLen);
      for (let a = 0; a < attrLen; a += 1) {
        let name: unknown;
        let val: unknown;
        try {
          const item = attrs[a];
          name = item?.name;
          val = item?.value;
        } catch {
          invalidateSteadyVisibleDialogCache();
          return;
        }
        if (typeof name !== 'string' || typeof val !== 'string') {
          invalidateSteadyVisibleDialogCache();
          return;
        }
        cachedDialogChainAttrKeys.push(name);
        cachedDialogChainAttrVals.push(val);
      }
      cur = getNextParentSafe(cur);
      hops += 1;
    }
    if (cur !== null && cur !== undefined && !isNonElementNode(cur)) {
      invalidateSteadyVisibleDialogCache();
      return;
    }
    cachedVisibleDialogEl = el;
    cachedVisibleDialogStopAt = stopAt;
  }

  function isDialogElementHidden(
    el: unknown,
    stopAt: unknown = container,
    allowSteadyVisibleCache = false,
  ): boolean {
    if (isNonElementNode(el)) {
      return true;
    }
    // Pass 1 (pure DOM / inline only — zero window.getComputedStyle calls):
    // Short-circuit disconnected, self-hidden, or ancestor-[hidden]/inline-hidden dialogs first.
    try {
      if ((el as { readonly isConnected?: unknown }).isConnected === false) {
        if (el === cachedVisibleDialogEl) {
          invalidateSteadyVisibleDialogCache();
        }
        return true;
      }
    } catch {
      // Ignore hostile isConnected getter.
    }
    if (isNodeSelfHidden(el, false)) {
      if (el === cachedVisibleDialogEl) {
        invalidateSteadyVisibleDialogCache();
      }
      return true;
    }
    if (safeClosest(el, '[hidden]') != null) {
      if (el === cachedVisibleDialogEl) {
        invalidateSteadyVisibleDialogCache();
      }
      return true;
    }
    let cur: unknown = getNextParentSafe(el);
    let hops = 0;
    while (
      cur !== null &&
      cur !== undefined &&
      cur !== stopAt &&
      !isNonElementNode(cur) &&
      hops < 64
    ) {
      if (isNodeSelfHidden(cur, false)) {
        if (el === cachedVisibleDialogEl) {
          invalidateSteadyVisibleDialogCache();
        }
        return true;
      }
      cur = getNextParentSafe(cur);
      hops += 1;
    }
    if (allowSteadyVisibleCache && matchesSteadyVisibleDialogCache(el, stopAt)) {
      return false;
    }
    // Pass 2 (computed style only if Pass 1 did not already prove the dialog hidden):
    if (isNodeComputedHidden(el)) {
      if (el === cachedVisibleDialogEl) {
        invalidateSteadyVisibleDialogCache();
      }
      return true;
    }
    cur = getNextParentSafe(el);
    hops = 0;
    while (
      cur !== null &&
      cur !== undefined &&
      cur !== stopAt &&
      !isNonElementNode(cur) &&
      hops < 64
    ) {
      if (isNodeComputedHidden(cur)) {
        if (el === cachedVisibleDialogEl) {
          invalidateSteadyVisibleDialogCache();
        }
        return true;
      }
      cur = getNextParentSafe(cur);
      hops += 1;
    }
    if (allowSteadyVisibleCache) {
      recordSteadyVisibleDialogCache(el, stopAt);
    } else if (cachedVisibleDialogEl !== null && el !== cachedVisibleDialogEl) {
      invalidateSteadyVisibleDialogCache();
    }
    return false;
  }

  function isExternalDialogHidden(el: unknown, allowSteadyVisibleCache = false): boolean {
    return isDialogElementHidden(el, null, allowSteadyVisibleCache);
  }

  function hasInContainerVisibleDialog(allowSteadyVisibleCache = false): boolean {
    let containerChildren: unknown;
    try {
      containerChildren = (container as { readonly children?: unknown }).children;
    } catch {
      containerChildren = null;
    }
    const containerChildrenLen = isIndexableCollection(containerChildren)
      ? safeGetCollectionLength(containerChildren)
      : 0;
    if (isIndexableCollection(containerChildren) && containerChildrenLen > 0) {
      let activeBranchCount = 0;
      try {
        for (
          let i = 0;
          i < containerChildrenLen && activeBranchCount < MAX_OTHER_DIALOG_SCAN_NODES;
          i += 1
        ) {
          const child = safeGetCollectionItem(containerChildren, i);
          if (
            child === null ||
            child === undefined ||
            typeof child !== 'object' ||
            child === root ||
            child === relicToastLayer ||
            child === mixerPopover
          ) {
            continue;
          }
          let branch = dialogScanBranches[activeBranchCount];
          if (branch === undefined) {
            branch = { nodes: [], depths: [], head: 0 };
            dialogScanBranches[activeBranchCount] = branch;
          } else {
            branch.nodes.length = 0;
            branch.depths.length = 0;
            branch.head = 0;
          }
          branch.nodes.push(child);
          branch.depths.push(0);
          activeBranchCount += 1;
        }
        if (activeBranchCount === 0) {
          return false;
        }
        let remaining = MAX_OTHER_DIALOG_SCAN_NODES;
        let hasActiveBranch = true;
        while (remaining > 0 && hasActiveBranch) {
          hasActiveBranch = false;
          for (let b = 0; b < activeBranchCount && remaining > 0; b += 1) {
            const branch = dialogScanBranches[b]!;
            if (branch.head >= branch.nodes.length) {
              continue;
            }
            const node = branch.nodes[branch.head];
            const depth = branch.depths[branch.head]!;
            branch.nodes[branch.head] = undefined;
            branch.head += 1;
            remaining -= 1;

            if (!isNodeSelfHidden(node, false)) {
              if (safeGetAttributeRaw(node, 'role') === 'dialog') {
                if (!isDialogElementHidden(node, container, allowSteadyVisibleCache)) {
                  return true;
                }
              } else if (
                depth < MAX_OTHER_DIALOG_SCAN_DEPTH &&
                branch.nodes.length - branch.head < remaining
              ) {
                let branchChildren: unknown;
                try {
                  branchChildren = (node as { readonly children?: unknown }).children;
                } catch {
                  branchChildren = null;
                }
                if (isIndexableCollection(branchChildren)) {
                  const branchChildrenLen = safeGetCollectionLength(branchChildren);
                  for (
                    let c = 0;
                    c < branchChildrenLen && branch.nodes.length - branch.head < remaining;
                    c += 1
                  ) {
                    const childNode = safeGetCollectionItem(branchChildren, c);
                    if (
                      childNode !== null &&
                      childNode !== undefined &&
                      typeof childNode === 'object' &&
                      childNode !== root &&
                      childNode !== relicToastLayer &&
                      childNode !== mixerPopover
                    ) {
                      branch.nodes.push(childNode);
                      branch.depths.push(depth + 1);
                    }
                  }
                }
              }
            }
            if (branch.head < branch.nodes.length) {
              hasActiveBranch = true;
            }
          }
        }
        return false;
      } finally {
        for (let b = 0; b < activeBranchCount; b += 1) {
          const branch = dialogScanBranches[b]!;
          branch.nodes.length = 0;
          branch.depths.length = 0;
          branch.head = 0;
        }
      }
    }
    let dialogs: unknown = null;
    try {
      const qsa = (container as { readonly querySelectorAll?: unknown }).querySelectorAll;
      if (typeof qsa === 'function') {
        dialogs = (qsa as (sel: string) => unknown).call(container, '[role="dialog"]');
      }
    } catch {
      dialogs = null;
    }
    if (dialogs === null || dialogs === undefined || typeof dialogs !== 'object') {
      return false;
    }
    const dialogsLen = safeGetCollectionLength(dialogs as ArrayLike<unknown>);
    for (let i = 0; i < dialogsLen; i += 1) {
      const el = safeGetCollectionItem(dialogs as ArrayLike<unknown>, i);
      if (
        el !== null &&
        el !== undefined &&
        typeof el === 'object' &&
        el !== mixerPopover &&
        !isDialogElementHidden(el, container, allowSteadyVisibleCache)
      ) {
        return true;
      }
    }
    return false;
  }

  function resolveNearestElementSafe(node: unknown): unknown {
    // R69-B8O ([R133-4][P2]): 0-hop fast return avoids allocating new Set() on steady frames
    if (node === null || node === undefined || typeof node !== 'object') {
      return null;
    }
    if (!isNonElementNode(node) && !isHudNonElementNodeSafe(node)) {
      return node;
    }
    let cur: unknown = getNextParentSafe(node);
    let hops = 1;
    let seen: Set<unknown> | null = null;
    while (cur !== null && cur !== undefined && typeof cur === 'object' && hops < 32) {
      if (cur === node || (seen !== null && seen.has(cur))) {
        return null;
      }
      if (!isNonElementNode(cur) && !isHudNonElementNodeSafe(cur)) {
        return cur;
      }
      if (seen === null) {
        seen = new Set<unknown>();
        seen.add(node);
      }
      seen.add(cur);
      cur = getNextParentSafe(cur);
      hops += 1;
    }
    return null;
  }

  function hasOtherVisibleDialog(allowSteadyVisibleCache = false): boolean {
    if (hasInContainerVisibleDialog(allowSteadyVisibleCache)) {
      return true;
    }
    const activeEl = getActiveElementSafe();
    const activeElementNode = resolveNearestElementSafe(activeEl);
    const activeDlg = safeClosest(activeElementNode, '[role="dialog"]');
    if (
      activeDlg !== null &&
      activeDlg !== mixerPopover &&
      !isExternalDialogHidden(activeDlg, allowSteadyVisibleCache)
    ) {
      return true;
    }
    if (cachedVisibleDialogEl !== null) {
      invalidateSteadyVisibleDialogCache();
    }
    return false;
  }

  function hasVisibleBlockingModal(): boolean {
    if (typeof document === 'undefined' || document === null) {
      return false;
    }
    let dialogs: unknown = null;
    try {
      const qsa = (document as { readonly querySelectorAll?: unknown }).querySelectorAll;
      if (typeof qsa === 'function') {
        dialogs = (qsa as (sel: string) => unknown).call(document, '[role="dialog"]');
      }
    } catch {
      return false;
    }
    if (dialogs === null || dialogs === undefined || typeof dialogs !== 'object') {
      return false;
    }
    const len = safeGetCollectionLength(dialogs as ArrayLike<unknown>);
    for (let i = 0; i < len; i += 1) {
      const dlg = safeGetCollectionItem(dialogs as ArrayLike<unknown>, i);
      if (
        dlg !== null &&
        dlg !== undefined &&
        typeof dlg === 'object' &&
        !isDialogElementHidden(dlg, null)
      ) {
        return true;
      }
    }
    return false;
  }

  function setMixerOpen(
    nextOpen: boolean,
    opts?: { readonly playSound?: boolean; readonly restoreFocus?: boolean },
  ): void {
    if (destroyed || mixerOpen === nextOpen) {
      return;
    }
    if (nextOpen && (hasOtherVisibleDialog() || callHudHandler(handlers, 'isGlobalHotkeyBlocked', 'm') === true)) {
      return;
    }
    mixerOpen = nextOpen;
    lastAudioMixerKey =
      `${lastAudioMuted ? 1 : 0}|${mixerMasterPct}|${mixerSfxPct}|${mixerAmbiencePct}|${mixerOpen ? 1 : 0}`;
    syncAudioMixerDom(lastAudioMuted, mixerMasterPct, mixerSfxPct, mixerAmbiencePct);
    if (!nextOpen) {
      callHudHandler(handlers, 'onCommitAudioPreferences');
    }
    if (opts?.playSound === true) {
      callHudHandler(handlers, 'onUiSound', 'focus');
    }
    if (nextOpen) {
      if (inspectedSkillSlot !== null || !skillPopover.hidden) {
        closeSkillPopover();
      }
      if (isTargetInspectorOpen() || !targetPopover.hidden) {
        closeTargetPopover();
      }
      if (battleLogOpen || !battleLogDrawer.hidden) {
        closeBattleLogDrawer();
      }
      if (isPactPopoverOpen() || !pactPopover.hidden) {
        closePactPopover();
      }
      if (inspectedPartySlot !== null || !partyAffixPopover.hidden) {
        closePartyAffixPopover();
      }
      if (
        pinnedRelicId !== null ||
        hoveredRelicId !== null ||
        pinnedSynergyTag !== null ||
        hoveredSynergyTag !== null ||
        pinnedDownsideLedger ||
        hoveredDownsideLedger ||
        !relicPopover.hidden
      ) {
        pinnedRelicId = null;
        hoveredRelicId = null;
        pinnedSynergyTag = null;
        hoveredSynergyTag = null;
        pinnedDownsideLedger = false;
        hoveredDownsideLedger = false;
        syncRelicPopover();
      }
      focusSafe(masterSliderRow.input);
    } else if (!opts?.restoreFocus || !focusSafe(mixerToggleBtn)) {
      const activeEl = getActiveElementSafe();
      if (activeEl !== null && isTargetContainedIn(mixerPopover, activeEl)) {
        blurSafe(activeEl);
      }
    }
  }

  // Subtle single-line live event whisper anchored top-left beneath topbar (hidden when empty)
  const whisperBar = createEl('div', 'nc-whisper-bar');
  whisperBar.hidden = true;
  root.appendChild(whisperBar);

  // Minimal First-Minute Onboarding Coach Strip (shown only for fresh runs, auto-dismisses)
  const coachStrip = createEl('aside', 'nc-coach-strip');
  coachStrip.hidden = true;
  coachStrip.setAttribute('aria-label', '初入夜墟指引');
  const coachTag = createEl('span', 'nc-coach-tag', '');
  const coachText = createEl('span', 'nc-coach-text', '');
  const coachDismissBtn = createEl('button', 'nc-btn nc-coach-dismiss', '知道了');
  coachDismissBtn.type = 'button';
  coachDismissBtn.setAttribute('aria-label', '关闭新手指引');
  coachStrip.appendChild(coachTag);
  coachStrip.appendChild(coachText);
  coachStrip.appendChild(coachDismissBtn);
  root.appendChild(coachStrip);

  // Discoverable, clickable battle-entrance fast-skip pill (standalone class, bottom-right bay, transition-only)
  const entranceSkipHintBtn = createEl(
    'button',
    'nc-entrance-skip-hint',
    '» [Space] / 点击跳过',
  );
  entranceSkipHintBtn.type = 'button';
  entranceSkipHintBtn.hidden = true;
  entranceSkipHintBtn.setAttribute('aria-label', '按 Space、Enter、Esc 或点击跳过遇敌入场动画');
  entranceSkipHintBtn.title = '按 [Space] / [Enter] / [Esc] 或点击立刻跳过入场；直接按招式键可跳过并立即出招';
  root.appendChild(entranceSkipHintBtn);

  // =========================================================================
  // 2. Top-Right Minimap Panel
  // =========================================================================
  const minimapPanel = createEl('section', 'nc-minimap-panel nc-panel-frame');
  minimapPanel.setAttribute('aria-label', '夜墟小地图');

  const minimapHeader = createEl('div', 'nc-minimap-header');
  const minimapTitle = createEl('span', 'nc-minimap-title', '小地图');
  const minimapCoord = createEl('span', 'nc-minimap-coord nc-num', '(0, 0)');
  minimapHeader.appendChild(minimapTitle);
  minimapHeader.appendChild(minimapCoord);

  const minimapFrame = createEl('div', 'nc-minimap-frame');
  const minimapCanvas = createEl('canvas', 'nc-minimap-canvas');
  minimapFrame.appendChild(minimapCanvas);

  const {
    element: minimapLegend,
    canvases: legendCanvases,
    hearthItem: hearthLegendItem,
    brazierItem: brazierLegendItem,
    vaultItem: vaultLegendItem,
    trapItem: trapLegendItem,
    altarItem: altarLegendItem,
    eliteItem: eliteLegendItem,
    secretItem: secretLegendItem,
    redrawIcons: redrawMinimapLegendIcons,
  } = buildMinimapLegend();
  const floorTelemetryEl = createEl('div', 'nc-floor-telemetry');
  floorTelemetryEl.hidden = true;
  floorTelemetryEl.setAttribute(
    'aria-label',
    '本层目标状态（仅统计已探明区域内的未领遗物、憩息与石阶状态）',
  );
  floorTelemetryEl.title = '仅统计已探明区域内的未领遗物、憩息与石阶状态';
  const floorThemeChip = createEl('span', 'nc-floor-chip nc-floor-chip--theme');
  floorThemeChip.hidden = true;
  floorThemeChip.dataset.telemetryKind = 'theme';
  const relicCanvases: HTMLCanvasElement[] = [];
  const relicButtonById = new Map<string, HTMLButtonElement>();

  minimapPanel.appendChild(minimapHeader);
  minimapPanel.appendChild(minimapFrame);
  minimapPanel.appendChild(minimapLegend);
  minimapPanel.appendChild(floorTelemetryEl);
  root.appendChild(minimapPanel);

  function resetFloorThemeChip(): void {
    floorThemeChip.hidden = true;
    floorThemeChip.className = 'nc-floor-chip nc-floor-chip--theme';
    floorThemeChip.textContent = '';
    floorThemeChip.title = '';
    floorThemeChip.removeAttribute('aria-label');
    delete floorThemeChip.dataset.ruleId;
    delete floorThemeChip.dataset.tidePhase;
  }

  function renderFloorTelemetry(
    telemetry: FloorTelemetryView | undefined,
    floorTheme: FloorThemeView | undefined,
  ): void {
    const safeTelemetry = isSafeHudRecord(telemetry) ? telemetry : undefined;
    const safeThemeRec = isSafeHudRecord(floorTheme) ? floorTheme : undefined;
    const rawThemeChipLabel =
      safeThemeRec !== undefined ? safeHudProp<unknown>(safeThemeRec, 'chipLabel', '') : '';
    const trimmedThemeChipLabel =
      typeof rawThemeChipLabel === 'string' ? rawThemeChipLabel.trim() : '';
    const validTheme =
      safeThemeRec !== undefined && trimmedThemeChipLabel.length > 0
        ? (safeThemeRec as unknown as FloorThemeView)
        : undefined;

    if (!safeTelemetry && !validTheme) {
      if (
        lastFloorTelemetrySignature !== 'none' ||
        lastFloorTelemetryRef !== undefined ||
        lastFloorThemeRef !== undefined
      ) {
        lastFloorTelemetrySignature = 'none';
        lastFloorTelemetryRef = undefined;
        lastFloorThemeRef = undefined;
        resetFloorThemeChip();
        floorTelemetryEl.hidden = true;
        floorTelemetryEl.replaceChildren();
      }
      return;
    }

    if (
      (safeTelemetry as unknown as FloorTelemetryView | undefined) === lastFloorTelemetryRef &&
      validTheme === lastFloorThemeRef &&
      lastFloorTelemetrySignature !== ''
    ) {
      return;
    }

    const themeChipLabel = trimmedThemeChipLabel;
    const themeTitle =
      validTheme !== undefined ? safeTrim(safeHudProp<unknown>(validTheme, 'title', '')) : '';
    const themeDetail =
      validTheme !== undefined ? safeTrim(safeHudProp<unknown>(validTheme, 'detail', '')) : '';
    const rawThemeTone =
      validTheme !== undefined ? safeHudProp<unknown>(validTheme, 'tone', 'neutral') : 'neutral';
    const themeTone: FloorThemeTone =
      typeof rawThemeTone === 'string' &&
      Object.prototype.hasOwnProperty.call(FLOOR_THEME_TONE_CLASSES, rawThemeTone)
        ? (rawThemeTone as FloorThemeTone)
        : 'neutral';
    const rawThemeRuleId =
      validTheme !== undefined ? safeHudProp<unknown>(validTheme, 'ruleId', '') : '';
    const themeRuleId = typeof rawThemeRuleId === 'string' ? rawThemeRuleId : '';
    const rawThemeTidePhase =
      validTheme !== undefined ? safeHudProp<unknown>(validTheme, 'tidePhase', '') : '';
    const themeTidePhase = typeof rawThemeTidePhase === 'string' ? rawThemeTidePhase : '';
    const themeSig =
      validTheme !== undefined
        ? `${themeRuleId}|${safeInt(safeHudProp<number>(validTheme, 'turn', 0), 0)}|${themeChipLabel}|${themeTone}|${themeTitle}|${themeDetail}|${themeTidePhase}`
        : 'none';

    const safeExploredPct =
      safeTelemetry !== undefined
        ? clampPct(safeInt(safeHudProp<number>(safeTelemetry, 'exploredPct', 0), 0))
        : 0;
    const safeRoamers =
      safeTelemetry !== undefined
        ? safeInt(safeHudProp<number>(safeTelemetry, 'remainingRoamers', 0), 0)
        : 0;
    const safeRelics =
      safeTelemetry !== undefined
        ? safeInt(safeHudProp<number>(safeTelemetry, 'discoveredUnclaimedRelics', 0), 0)
        : 0;
    const safeSanctuaries =
      safeTelemetry !== undefined
        ? safeInt(safeHudProp<number>(safeTelemetry, 'discoveredUnclaimedSanctuaries', 0), 0)
        : 0;
    const rawVaults =
      safeTelemetry !== undefined
        ? safeHudProp<number | undefined>(safeTelemetry, 'discoveredUnopenedVaults', undefined)
        : undefined;
    const safeVaults = rawVaults !== undefined ? safeInt(rawVaults, 0) : 0;
    const rawTraps =
      safeTelemetry !== undefined
        ? safeHudProp<number | undefined>(safeTelemetry, 'discoveredActiveTraps', undefined)
        : undefined;
    const safeTraps = rawTraps !== undefined ? safeInt(rawTraps, 0) : 0;
    const rawAltars =
      safeTelemetry !== undefined
        ? safeHudProp<number | undefined>(safeTelemetry, 'altarUnspent', undefined)
        : undefined;
    const safeAltars = rawAltars !== undefined ? safeInt(rawAltars, 0) : 0;
    const rawEliteTrials =
      safeTelemetry !== undefined
        ? safeHudProp<number | undefined>(safeTelemetry, 'eliteTrialUnresolved', undefined)
        : undefined;
    const safeEliteTrials = rawEliteTrials !== undefined ? safeInt(rawEliteTrials, 0) : 0;
    const rawSecretRooms =
      safeTelemetry !== undefined
        ? safeHudProp<number | undefined>(safeTelemetry, 'secretRoomUnclaimed', undefined)
        : undefined;
    const safeSecretRooms =
      rawSecretRooms !== undefined ? safeInt(rawSecretRooms, 0) : 0;
    const rawStairsStatus =
      safeTelemetry !== undefined
        ? safeHudProp<unknown>(safeTelemetry, 'stairsStatus', 'undiscovered')
        : 'undiscovered';
    const stairsStatus: FloorStairsStatus =
      rawStairsStatus === 'locked_boss' || rawStairsStatus === 'unlocked'
        ? rawStairsStatus
        : 'undiscovered';
    const fallbackStairsLabel =
      stairsStatus === 'unlocked'
        ? '石阶·已启'
        : stairsStatus === 'locked_boss'
          ? '石阶·镇守锁'
          : '石阶·未寻';
    const rawLabel =
      safeTelemetry !== undefined
        ? safeTrim(safeHudProp<unknown>(safeTelemetry, 'stairsLabel', ''))
        : '';
    const safeStairsLabel = rawLabel.length > 0 ? rawLabel : fallbackStairsLabel;

    const telemetrySig = safeTelemetry
      ? `${safeExploredPct}|${safeRoamers}|${safeRelics}|${safeSanctuaries}|${safeVaults}|${safeTraps}|${safeAltars}|${safeEliteTrials}|${safeSecretRooms}|${stairsStatus}|${safeStairsLabel}`
      : 'no_telemetry';
    const nextSig = `${telemetrySig}||${themeSig}`;
    lastFloorTelemetryRef = safeTelemetry as unknown as FloorTelemetryView | undefined;
    lastFloorThemeRef = validTheme;
    if (nextSig === lastFloorTelemetrySignature) {
      return;
    }
    lastFloorTelemetrySignature = nextSig;
    floorTelemetryEl.hidden = false;

    const summaryParts: string[] = [];
    const chips: HTMLSpanElement[] = [];

    if (safeTelemetry) {
      summaryParts.push(
        `已探明 ${safeExploredPct}%`,
        safeRoamers > 0 ? `余异兽 ${safeRoamers} 处` : '异兽已清',
      );

      const exploredChip = createEl(
        'span',
        'nc-floor-chip nc-floor-chip--explored nc-num',
        `探索${safeExploredPct}%`,
      );
      exploredChip.dataset.telemetryKind = 'explored';
      exploredChip.title = `当前已探明本层可行走区域 ${safeExploredPct}%`;
      chips.push(exploredChip);

      const roamerChip = createEl(
        'span',
        safeRoamers > 0
          ? 'nc-floor-chip nc-floor-chip--roamers nc-num'
          : 'nc-floor-chip nc-floor-chip--roamers nc-floor-chip--clear nc-num',
        safeRoamers > 0 ? `异兽${safeRoamers}` : '异兽已清',
      );
      roamerChip.dataset.telemetryKind = 'roamers';
      roamerChip.title =
        safeRoamers > 0
          ? `本层尚余 ${safeRoamers} 处未解决游荡异兽`
          : '本层游荡异兽已全部清剿';
      chips.push(roamerChip);

      if (safeRelics > 0) {
        const relicChip = createEl(
          'span',
          'nc-floor-chip nc-floor-chip--relic nc-num',
          `遗物${safeRelics}`,
        );
        relicChip.dataset.telemetryKind = 'relic';
        relicChip.title = `已探明区域内尚有 ${safeRelics} 处未领取遗物祭坛`;
        chips.push(relicChip);
        summaryParts.push(`未领遗物 ${safeRelics} 处`);
      }

      if (safeSanctuaries > 0) {
        const sanctuaryChip = createEl(
          'span',
          'nc-floor-chip nc-floor-chip--sanctuary nc-num',
          `憩息${safeSanctuaries}`,
        );
        sanctuaryChip.dataset.telemetryKind = 'sanctuary';
        sanctuaryChip.title = `已探明区域内尚有 ${safeSanctuaries} 处未使用憩息火盆`;
        chips.push(sanctuaryChip);
        summaryParts.push(`未用憩息 ${safeSanctuaries} 处`);
      }

      if (safeVaults > 0) {
        const vaultChip = createEl(
          'span',
          'nc-floor-chip nc-floor-chip--vault nc-num',
          `宝库${safeVaults}`,
        );
        vaultChip.dataset.telemetryKind = 'vault';
        vaultChip.title = `已探明区域内尚有 ${safeVaults} 处未启封藏器宝库`;
        chips.push(vaultChip);
        summaryParts.push(`未启宝库 ${safeVaults} 处`);
      }

      if (safeTraps > 0) {
        const trapChip = createEl(
          'span',
          'nc-floor-chip nc-floor-chip--trap nc-num',
          `机关${safeTraps}`,
        );
        trapChip.dataset.telemetryKind = 'trap';
        trapChip.title = `已探明区域内尚有 ${safeTraps} 处未触发可见机关`;
        chips.push(trapChip);
        summaryParts.push(`可见机关 ${safeTraps} 处`);
      }

      if (safeAltars > 0) {
        const altarChip = createEl(
          'span',
          'nc-floor-chip nc-floor-chip--altar nc-num',
          `血契${safeAltars}`,
        );
        altarChip.dataset.telemetryKind = 'altar';
        altarChip.title = `已探明 ${safeAltars} 座未启血契古坛 · 踏入可献血换契`;
        chips.push(altarChip);
        summaryParts.push(`未启血契 ${safeAltars} 座`);
      }

      if (safeEliteTrials > 0) {
        const eliteTrialChip = createEl(
          'span',
          'nc-floor-chip nc-floor-chip--elite-trial nc-num',
          `试炼${safeEliteTrials}`,
        );
        eliteTrialChip.dataset.telemetryKind = 'elite_trial';
        eliteTrialChip.title = `已探明 ${safeEliteTrials} 座未决精锐试炼 · 踏入可迎战双精锐赢取重赏`;
        chips.push(eliteTrialChip);
        summaryParts.push(`未决试炼 ${safeEliteTrials} 座`);
      }

      if (safeSecretRooms > 0) {
        const secretRoomChip = createEl(
          'span',
          'nc-floor-chip nc-floor-chip--secret-room nc-num',
          `暗室 ${safeSecretRooms}`,
        );
        secretRoomChip.dataset.telemetryKind = 'secret_room';
        secretRoomChip.title = `已探明 ${safeSecretRooms} 处未启隐藏暗室 · 撞破或 [E] 启裂墙后踏入可收取秘藏`;
        chips.push(secretRoomChip);
        summaryParts.push(`未启暗室 ${safeSecretRooms} 处`);
      }

      const stairsClass =
        stairsStatus === 'unlocked'
          ? 'nc-floor-chip nc-floor-chip--stairs nc-floor-chip--stairs-unlocked'
          : stairsStatus === 'locked_boss'
            ? 'nc-floor-chip nc-floor-chip--stairs nc-floor-chip--stairs-locked'
            : 'nc-floor-chip nc-floor-chip--stairs nc-floor-chip--stairs-undiscovered';
      const stairsChip = createEl('span', stairsClass, safeStairsLabel);
      stairsChip.dataset.telemetryKind = 'stairs';
      stairsChip.dataset.stairsStatus = stairsStatus;
      stairsChip.title =
        stairsStatus === 'unlocked'
          ? '下层石阶已探明并启封，可前往下探'
          : stairsStatus === 'locked_boss'
            ? '已探明下层石阶，需先击败或结契本层镇守首领解封'
            : '下层石阶尚未探明';
      chips.push(stairsChip);
      summaryParts.push(safeStairsLabel);
    }

    if (validTheme !== undefined) {
      const toneClass = getSafeFloorThemeToneClass(themeTone);
      floorThemeChip.hidden = false;
      floorThemeChip.className = `nc-floor-chip nc-floor-chip--theme ${toneClass} nc-num`;
      floorThemeChip.textContent = themeChipLabel;
      floorThemeChip.dataset.telemetryKind = 'theme';
      floorThemeChip.dataset.ruleId = themeRuleId;
      if (themeTidePhase.length > 0) {
        floorThemeChip.dataset.tidePhase = themeTidePhase;
      } else {
        delete floorThemeChip.dataset.tidePhase;
      }
      const themeTooltip =
        themeTitle.length > 0 && themeDetail.length > 0
          ? `${themeTitle} · ${themeDetail}`
          : themeDetail || themeTitle || themeChipLabel;
      floorThemeChip.title = themeTooltip;
      floorThemeChip.setAttribute('aria-label', themeTooltip);
      chips.push(floorThemeChip);
      summaryParts.push(themeTitle.length > 0 ? `${themeTitle}（${themeChipLabel}）` : themeChipLabel);
    } else {
      resetFloorThemeChip();
    }

    const summaryText = `本层目标状态（仅统计已探明区域）：${summaryParts.join(' · ')}`;
    floorTelemetryEl.setAttribute('aria-label', summaryText);
    floorTelemetryEl.title = summaryText;
    floorTelemetryEl.replaceChildren(...chips);
  }

  // =========================================================================
  // 2b. Non-Blocking Shrine Relic Acquisition Toast (top-center)
  // =========================================================================
  const relicToastEl = createEl('aside', 'nc-relic-toast nc-panel-frame');
  relicToastEl.setAttribute('role', 'status');
  relicToastEl.setAttribute('aria-live', 'polite');
  relicToastEl.hidden = true;

  const relicToastHead = createEl('div', 'nc-relic-toast-head');
  const relicToastTitleWrap = createEl('div', 'nc-relic-toast-title-wrap');
  const relicToastTag = createEl('span', 'nc-relic-toast-tag', '❖ 启封遗物');
  const relicToastName = createEl('strong', 'nc-relic-toast-name', '');
  const relicToastCount = createEl('span', 'nc-relic-toast-count nc-num', '');
  relicToastTitleWrap.appendChild(relicToastTag);
  relicToastTitleWrap.appendChild(relicToastName);
  relicToastTitleWrap.appendChild(relicToastCount);

  const relicToastDismissBtn = createEl('button', 'nc-btn nc-relic-toast-dismiss', '知道了');
  relicToastDismissBtn.type = 'button';
  relicToastDismissBtn.setAttribute('aria-label', '关闭遗物拾取提示');
  relicToastHead.appendChild(relicToastTitleWrap);
  relicToastHead.appendChild(relicToastDismissBtn);

  const relicToastBody = createEl('div', 'nc-relic-toast-body');
  const relicToastUpside = createEl('div', 'nc-relic-toast-line nc-relic-toast-line--upside', '');
  const relicToastDownside = createEl('div', 'nc-relic-toast-line nc-relic-toast-line--downside', '');
  relicToastBody.appendChild(relicToastUpside);
  relicToastBody.appendChild(relicToastDownside);

  relicToastEl.appendChild(relicToastHead);
  relicToastEl.appendChild(relicToastBody);
  const relicToastLayer = createEl('div', 'nc-relic-toast-layer');
  relicToastLayer.appendChild(relicToastEl);

  // =========================================================================
  // 3. Battle Binding Telemetry Bar (contextual: shown only with battle.binding)
  // =========================================================================
  const bindingBar = createEl('section', 'nc-binding-bar');
  bindingBar.hidden = true;
  bindingBar.setAttribute('aria-label', '结契概率明细');

  const bindingTop = createEl('div', 'nc-binding-top');
  const bindingTargetWrap = createEl('div', 'nc-binding-target');
  const bindingTargetPrefix = createEl('span', undefined, '结契目标');
  const bindingTargetName = createEl('span', 'nc-binding-target-name', '');
  const bindingCodexPill = createEl('span', 'nc-binding-codex-pill', '');
  bindingCodexPill.hidden = true;
  const bindingTargetMeta = createEl('span', 'nc-binding-target-meta nc-num', '');
  bindingTargetMeta.hidden = true;
  const bindingTurnTag = createEl('span', 'nc-meta-pill nc-num', '');
  const bindingEnragePill = createEl('span', 'nc-enrage-pill nc-num', '');
  bindingEnragePill.hidden = true;
  bindingTargetWrap.appendChild(bindingTargetPrefix);
  bindingTargetWrap.appendChild(bindingTargetName);
  bindingTargetWrap.appendChild(bindingCodexPill);
  bindingTargetWrap.appendChild(bindingTargetMeta);
  bindingTargetWrap.appendChild(bindingTurnTag);
  bindingTargetWrap.appendChild(bindingEnragePill);

  const targetInspectBtn = createEl(
    'button',
    'nc-btn nc-target-inspect-btn nc-num',
    '[T] 敌情',
  );
  targetInspectBtn.type = 'button';
  targetInspectBtn.hidden = true;
  targetInspectBtn.setAttribute('aria-expanded', 'false');
  targetInspectBtn.setAttribute('aria-controls', 'nc-target-popover');
  targetInspectBtn.setAttribute(
    'aria-label',
    '按 [T] 或点击查看敌情详情（悬停预览，点击或按 [T] 固定，按 [Esc] 关闭）',
  );
  targetInspectBtn.title = '按 [T] 或点击查看当前锁定敌兽详情（悬停预览，点击或按 [T] 固定，按 [Esc] 关闭）';

  const skillInspectBtn = createEl(
    'button',
    'nc-btn nc-skill-inspect-btn nc-num',
    '[I] 详解',
  );
  skillInspectBtn.type = 'button';
  skillInspectBtn.hidden = true;
  skillInspectBtn.setAttribute('aria-expanded', 'false');
  skillInspectBtn.setAttribute('aria-label', '按 [I] 或点击查看与切换招式详解');
  skillInspectBtn.title = '按 [I] 或点击查看并轮切招式详解与克制预估（按 [Esc] 关闭）';

  const battleLogBtn = createEl(
    'button',
    'nc-btn nc-battle-log-btn nc-num',
    '[H] 战报',
  );
  battleLogBtn.type = 'button';
  battleLogBtn.hidden = true;
  battleLogBtn.setAttribute('aria-expanded', 'false');
  battleLogBtn.setAttribute('aria-controls', 'nc-battle-log-drawer');
  battleLogBtn.setAttribute(
    'aria-label',
    `按 [H] 或点击展开或折叠最近 ${BATTLE_LOG_MAX_ENTRIES} 条战斗战报（按 [Esc] 关闭）`,
  );
  battleLogBtn.title = `按 [H] 或点击展开/折叠最近 ${BATTLE_LOG_MAX_ENTRIES} 条战斗战报（按 [Esc] 关闭）`;

  const bindingChanceWrap = createEl('div', 'nc-binding-chance');
  const bindingChanceLabel = createEl('span', 'nc-binding-chance-label');
  const bindingChancePrefix = createEl('span', 'nc-binding-chance-prefix', '结契成功率');
  const bindingChanceRem = createEl('span', 'nc-binding-chance-rem nc-num', '');
  bindingChanceRem.hidden = true;
  bindingChanceLabel.appendChild(bindingChancePrefix);
  bindingChanceLabel.appendChild(bindingChanceRem);
  const bindingChanceVal = createEl('span', 'nc-binding-chance-value nc-num', '0%');
  bindingChanceWrap.appendChild(bindingChanceLabel);
  bindingChanceWrap.appendChild(bindingChanceVal);

  bindingTop.appendChild(bindingTargetWrap);
  bindingTop.appendChild(targetInspectBtn);
  bindingTop.appendChild(skillInspectBtn);
  bindingTop.appendChild(battleLogBtn);
  bindingTop.appendChild(bindingChanceWrap);

  const bindingTrack = createEl('div', 'nc-binding-meter-track');
  bindingTrack.setAttribute('role', 'progressbar');
  bindingTrack.setAttribute('aria-valuemin', '0');
  bindingTrack.setAttribute('aria-valuemax', '100');
  bindingTrack.setAttribute('aria-valuenow', '0');
  const bindingFill = createEl('div', 'nc-binding-meter-fill');
  bindingFill.style.transform = 'scaleX(0)';
  bindingTrack.appendChild(bindingFill);

  const bindingBottom = createEl('div', 'nc-binding-bottom');
  const bindingFactors = createEl('div', 'nc-binding-factors');

  const factorBaseChip = createEl('span', 'nc-factor-chip nc-num');
  factorBaseChip.hidden = true;

  const factorWeakChip = createEl('span', 'nc-factor-chip nc-factor-chip--pos nc-num');
  const factorWeakCanvas = createEl('canvas', 'nc-canvas-icon');
  releaseCanvas(factorWeakCanvas);
  const factorWeakText = createEl('span');
  factorWeakChip.appendChild(factorWeakCanvas);
  factorWeakChip.appendChild(factorWeakText);

  const factorClanChip = createEl('span', 'nc-factor-chip nc-factor-chip--clan nc-num');
  const factorClanText = createEl('span');
  factorClanChip.appendChild(factorClanText);

  const factorHostChip = createEl('span', 'nc-factor-chip nc-factor-chip--neg nc-num');
  const factorHostCanvas = createEl('canvas', 'nc-canvas-icon');
  releaseCanvas(factorHostCanvas);
  const factorHostText = createEl('span');
  factorHostChip.appendChild(factorHostCanvas);
  factorHostChip.appendChild(factorHostText);

  const factorBonusChip = createEl('span', 'nc-factor-chip nc-num');
  factorBonusChip.setAttribute('role', 'button');
  factorBonusChip.setAttribute('aria-controls', 'nc-pact-popover');
  factorBonusChip.setAttribute('aria-expanded', 'false');
  factorBonusChip.hidden = true;

  function renderBindingFactorIcons(): void {
    const fwCtx = prepareCanvas(factorWeakCanvas, 13, 13);
    if (fwCtx) {
      drawStatusGlyph(fwCtx, 'weakness', 6.5, 6.5, 13, { color: PALETTE.allyTeal });
    }
    const fhCtx = prepareCanvas(factorHostCanvas, 13, 13);
    if (fhCtx) {
      drawStatusGlyph(fhCtx, 'hostility', 6.5, 6.5, 13, { color: PALETTE.dangerCoral });
    }
  }
  renderBindingFactorIcons();

  function syncStaticDprIcons(): void {
    redrawMinimapLegendIcons();
    renderBindingFactorIcons();
  }

  bindingFactors.appendChild(factorBaseChip);
  bindingFactors.appendChild(factorWeakChip);
  bindingFactors.appendChild(factorClanChip);
  bindingFactors.appendChild(factorHostChip);
  bindingFactors.appendChild(factorBonusChip);

  const conditionPill = createEl('span', 'nc-condition-pill');
  conditionPill.hidden = true;

  const battleActionHint = createEl('span', 'nc-battle-hint-pill');
  battleActionHint.hidden = true;

  bindingBottom.appendChild(bindingFactors);
  bindingBottom.appendChild(conditionPill);
  bindingBottom.appendChild(battleActionHint);

  const pactHintStrip = createEl('div', 'nc-pact-hint-strip nc-num');
  pactHintStrip.hidden = true;

  const battleActions = createEl('div', 'nc-battle-actions');
  const buildSkillSlot = (
    slotIdx: number,
    initialLabel: string,
    initiallyHidden = false,
  ): { readonly wrap: HTMLSpanElement; readonly btn: HTMLButtonElement } => {
    const wrap = createEl('span', 'nc-skill-slot');
    wrap.dataset.skillSlot = String(slotIdx);
    wrap.hidden = initiallyHidden;
    const btn = createEl('button', 'nc-btn nc-battle-action-btn', initialLabel);
    btn.type = 'button';
    btn.dataset.skillSlot = String(slotIdx);
    btn.hidden = initiallyHidden;
    wrap.appendChild(btn);
    return { wrap, btn };
  };
  const skillSlot0 = buildSkillSlot(0, '[J] 基础击');
  const skillSlot1 = buildSkillSlot(1, '[K] 压制破绽');
  const skillSlot2 = buildSkillSlot(2, '[L] 秘技', true);
  const skillBtn0 = skillSlot0.btn;
  const skillBtn1 = skillSlot1.btn;
  const skillBtn2 = skillSlot2.btn;
  const targetBtn = createEl('button', 'nc-btn nc-battle-action-btn nc-battle-action-btn--target', '[Tab] 切目标');
  targetBtn.type = 'button';
  targetBtn.hidden = true;
  const pactSlot = createEl('span', 'nc-pact-slot');
  const pactBtn = createEl(
    'button',
    'nc-btn nc-btn--amber nc-battle-action-btn nc-battle-action-btn--pact',
    '[P] 尝试结契',
  );
  pactBtn.type = 'button';
  pactSlot.appendChild(pactBtn);
  const fleeBtn = createEl(
    'button',
    'nc-btn nc-battle-action-btn nc-battle-action-btn--flee',
    '[F] 撤退',
  );
  fleeBtn.type = 'button';

  battleActions.appendChild(skillSlot0.wrap);
  battleActions.appendChild(skillSlot1.wrap);
  battleActions.appendChild(skillSlot2.wrap);
  battleActions.appendChild(targetBtn);
  battleActions.appendChild(pactSlot);
  battleActions.appendChild(fleeBtn);

  // Instant hover/focus skill inspection popover floating cleanly above bindingBar
  const skillPopover = createEl('div', 'nc-skill-popover nc-panel-frame');
  skillPopover.setAttribute('role', 'tooltip');
  skillPopover.hidden = true;
  const skillPopHead = createEl('div', 'nc-skill-pop-head');
  const skillPopTitle = createEl('strong', 'nc-skill-pop-title', '');
  const skillPopBadges = createEl('div', 'nc-skill-pop-badges');
  skillPopHead.appendChild(skillPopTitle);
  skillPopHead.appendChild(skillPopBadges);
  const skillPopStatus = createEl('p', 'nc-skill-pop-status', '');
  skillPopStatus.hidden = true;
  const skillPopDesc = createEl('p', 'nc-skill-pop-desc', '');
  const skillPopImpact = createEl('div', 'nc-skill-popover-impact nc-num');
  skillPopImpact.hidden = true;
  const skillPopImpactTarget = createEl('span', 'nc-skill-impact-target', '');
  const skillPopImpactMatchup = createEl('span', 'nc-skill-impact-matchup', '');
  skillPopImpactMatchup.hidden = true;
  const skillPopImpactEffect = createEl('span', 'nc-skill-impact-effect', '');
  skillPopImpact.appendChild(skillPopImpactTarget);
  skillPopImpact.appendChild(skillPopImpactMatchup);
  skillPopImpact.appendChild(skillPopImpactEffect);
  // Keep head(0), status(1), desc(2) DOM order intact; CSS flex order displays impact right below status.
  skillPopover.appendChild(skillPopHead);
  skillPopover.appendChild(skillPopStatus);
  skillPopover.appendChild(skillPopDesc);
  skillPopover.appendChild(skillPopImpact);

  // On-demand Current Target Inspector Popover (collapsed by default, styled & responsive via styles.css)
  const targetPopover = createEl('div', 'nc-target-popover nc-panel-frame');
  targetPopover.id = 'nc-target-popover';
  targetPopover.setAttribute('role', 'region');
  targetPopover.setAttribute('aria-label', '当前锁定目标详情');
  targetPopover.tabIndex = 0;
  targetPopover.hidden = true;

  const targetPopSwitcher = createEl('div', 'nc-target-pop-switcher');
  targetPopSwitcher.hidden = true;
  const targetPopTabs = createEl('div', 'nc-target-pop-tabs');
  targetPopTabs.setAttribute('role', 'tablist');
  targetPopTabs.setAttribute('aria-label', '切换检视敌兽');
  const targetPopSwitchHint = createEl('div', 'nc-target-pop-switch-hint nc-num', '');
  targetPopSwitcher.appendChild(targetPopTabs);
  targetPopSwitcher.appendChild(targetPopSwitchHint);

  const targetPopHead = createEl('div', 'nc-target-pop-head');
  const targetPopTitleGroup = createEl('div', 'nc-target-pop-title-group');
  const targetPopTitle = createEl('strong', 'nc-target-pop-title', '');
  const targetPopScrollCue = createEl('span', 'nc-target-pop-scroll-cue nc-num');
  targetPopScrollCue.appendChild(createEl('span', 'nc-scroll-cue-prefix', '↓ '));
  targetPopScrollCue.appendChild(createEl('span', 'nc-scroll-cue-ext', '下滑'));
  targetPopScrollCue.appendChild(createEl('span', 'nc-scroll-cue-tail', '更多'));
  targetPopScrollCue.title = '按 ↑/↓ 或 PageUp/PageDown 或滚轮浏览更多敌情';
  targetPopScrollCue.setAttribute('aria-hidden', 'true');
  targetPopScrollCue.hidden = true;
  targetPopTitleGroup.appendChild(targetPopTitle);
  targetPopTitleGroup.appendChild(targetPopScrollCue);
  const targetPopBadges = createEl('div', 'nc-target-pop-badges');
  targetPopHead.appendChild(targetPopTitleGroup);
  targetPopHead.appendChild(targetPopBadges);

  const targetPopStats = createEl('div', 'nc-target-pop-stats nc-num');
  const targetPopIntent = createEl('div', 'nc-target-pop-intent');
  const targetPopStatuses = createEl('div', 'nc-target-pop-statuses');

  const targetPopClan = createEl('div', 'nc-target-pop-clan');
  targetPopClan.hidden = true;

  const targetPopAffixes = createEl('div', 'nc-target-pop-affixes');
  targetPopAffixes.hidden = true;

  const targetPopBoss = createEl('div', 'nc-target-pop-boss nc-num');
  targetPopBoss.hidden = true;

  targetPopover.appendChild(targetPopSwitcher);
  targetPopover.appendChild(targetPopHead);
  targetPopover.appendChild(targetPopStats);
  targetPopover.appendChild(targetPopIntent);
  targetPopover.appendChild(targetPopBoss);
  targetPopover.appendChild(targetPopStatuses);
  targetPopover.appendChild(targetPopClan);
  targetPopover.appendChild(targetPopAffixes);

  // On-demand Collapsible Battle Combat Log Drawer (collapsed by default, responsive via styles.css)
  const battleLogDrawer = createEl('div', 'nc-battle-log-drawer nc-panel-frame');
  battleLogDrawer.id = 'nc-battle-log-drawer';
  battleLogDrawer.setAttribute('role', 'region');
  battleLogDrawer.setAttribute('aria-label', '战斗战报记录');
  battleLogDrawer.tabIndex = 0;
  battleLogDrawer.hidden = true;

  const battleLogHead = createEl('div', 'nc-battle-log-head');
  const battleLogTitle = createEl('strong', 'nc-battle-log-title', '战斗战报');
  const battleLogFilters = createEl('div', 'nc-battle-log-filters');
  battleLogFilters.setAttribute('role', 'group');
  battleLogFilters.setAttribute('aria-label', '战报筛选');
  const battleLogFilterAllBtn = createEl(
    'button',
    'nc-battle-log-filter nc-battle-log-filter--active',
    '全部',
  );
  battleLogFilterAllBtn.type = 'button';
  setHudDataAttrSafe(battleLogFilterAllBtn, 'logFilter', 'data-log-filter', 'all');
  battleLogFilterAllBtn.setAttribute('aria-pressed', 'true');
  battleLogFilterAllBtn.title = '显示全部战斗战报记录';
  const battleLogFilterKeyBtn = createEl('button', 'nc-battle-log-filter', '关键');
  battleLogFilterKeyBtn.type = 'button';
  setHudDataAttrSafe(battleLogFilterKeyBtn, 'logFilter', 'data-log-filter', 'key');
  battleLogFilterKeyBtn.setAttribute('aria-pressed', 'false');
  battleLogFilterKeyBtn.title = '仅显示关键拐点（破盾、打断、转阶、克制、暴击、结契、换阵、退场）';
  battleLogFilters.appendChild(battleLogFilterAllBtn);
  battleLogFilters.appendChild(battleLogFilterKeyBtn);
  const battleLogCount = createEl(
    'span',
    'nc-battle-log-count nc-num',
    `0/${BATTLE_LOG_MAX_ENTRIES} 条 · [Esc] 关闭`,
  );
  battleLogHead.appendChild(battleLogTitle);
  battleLogHead.appendChild(battleLogFilters);
  battleLogHead.appendChild(battleLogCount);

  const battleLogBody = createEl('div', 'nc-battle-log-body');
  battleLogDrawer.appendChild(battleLogHead);
  battleLogDrawer.appendChild(battleLogBody);

  // [M5-C Slice C5] Hover/focus Pact Binding Breakdown Popover anchored in right battle bay
  const pactPopover = createEl('div', 'nc-pact-popover nc-panel-frame');
  pactPopover.id = 'nc-pact-popover';
  pactPopover.setAttribute('role', 'tooltip');
  pactPopover.tabIndex = 0;
  pactPopover.hidden = true;

  const pactPopHead = createEl('div', 'nc-pact-pop-head');
  const pactPopTitleGroup = createEl('div', 'nc-pact-pop-title-group');
  const pactPopTitle = createEl('strong', 'nc-pact-pop-title', '');
  const pactPopScrollCue = createEl('span', 'nc-pact-pop-scroll-cue nc-num');
  pactPopScrollCue.appendChild(createEl('span', 'nc-scroll-cue-prefix', '↓ '));
  pactPopScrollCue.appendChild(createEl('span', 'nc-scroll-cue-ext', '下滑'));
  pactPopScrollCue.appendChild(createEl('span', 'nc-scroll-cue-tail', '更多'));
  pactPopScrollCue.title = '按 ↑/↓ 或 PageUp/PageDown 或滚轮浏览更多结契细则';
  pactPopScrollCue.setAttribute('aria-hidden', 'true');
  pactPopScrollCue.hidden = true;
  pactPopTitleGroup.appendChild(pactPopTitle);
  pactPopTitleGroup.appendChild(pactPopScrollCue);
  const pactPopMeta = createEl('div', 'nc-pact-pop-meta nc-num');
  const pactPopChance = createEl('span', 'nc-pact-pop-chance nc-num', '0%');
  const pactPopAttempts = createEl('span', 'nc-pact-pop-attempts nc-num', '');
  pactPopAttempts.hidden = true;
  pactPopMeta.appendChild(pactPopChance);
  pactPopMeta.appendChild(pactPopAttempts);
  pactPopHead.appendChild(pactPopTitleGroup);
  pactPopHead.appendChild(pactPopMeta);

  const pactPopBody = createEl('div', 'nc-pact-pop-body');
  pactPopover.appendChild(pactPopHead);
  pactPopover.appendChild(pactPopBody);

  const skillSlotRefs = [skillSlot0, skillSlot1, skillSlot2] as const;
  let currentActiveSkills: readonly (SkillSlotView | null | undefined)[] = [];
  let currentActiveAllyElement: ElementId | null = null;
  let currentBattleLivingFoeCount = 0;
  let currentInspectedBattle: BattleView | null = null;
  let targetInspectorPinned = false;
  let targetInspectorHovered = false;
  let targetInspectorFocused = false;
  let targetInspectorHoverCloseTimer: ReturnType<typeof globalThis.setTimeout> | null = null;
  let lastTargetInspectBtnVisible = false;
  let lastTargetInspectBtnActive = false;
  let lastTargetPopoverKey = '';
  let targetPopoverHasContent = false;
  let lastRenderedInspectedTargetKey = '';
  let lastTargetMemoBattleRef: BattleView | null = null;
  let lastTargetMemoOverrideKey: string | null = null;
  let inspectedTargetOverrideKey: string | null = null;
  let lastTrackedLockedTargetSig = '';
  let lastPartyAffixMemoSlot: number | null = null;
  let lastPartyAffixMemoUnitRef: UnitView | null = null;
  let lastPartyAffixMemoBattlePhase = false;
  let lastPartyAffixMemoAlphaReady = true;
  let pactPopoverHovered = false;
  let pactPopoverFocused = false;
  let pactPopoverPinned = false;
  let pactPopoverHoverCloseTimer: ReturnType<typeof globalThis.setTimeout> | null = null;
  let lastPactPopoverKey = ''; let pactPopoverHasDom = false; let pactPopoverPrevBattleDom = false;
  let lastPactActiveAllyAlive = true;
  let lastPactIsPartyFull = false;
  let lastPactHasInteractiveActions = false;
  let lastPactMemoBindingRef: BattleView['binding'] | null = null;
  let lastPactMemoActiveAllyAlive = true;
  let lastPactMemoIsPartyFull = false;
  let lastPactMemoHasInteractiveActions = false;
  let lastPactMemoBattleEnrage: number | undefined = undefined;
  let battleLogOpen = false;
  let battleLogFilter: BattleLogFilterMode = 'all';
  let lastBattleLogFilterRendered: BattleLogFilterMode = 'all';
  let lastBattleLogBtnVisible = false;
  let lastBattleLogBtnActive = false;
  let lastBattleLogDrawerKey = '';
  const battleLogRing: Array<BattleLogEntry | undefined> = new Array(BATTLE_LOG_MAX_ENTRIES);
  let battleLogRingHead = 0;
  let battleLogRingCount = 0;
  const battleLogSeenIds = new Set<string>();
  const battleLogFoeIds = new Set<string>();
  const battleLogAllyIds = new Set<string>();
  let lastLoggedBattleTurn: number | null = null;
  let lastLoggedBattleRef: BattleView | null = null;
  let battleLogVersion = 0;
  let lastIsBattlePhase = false;
  let lastIsPartyBattlePhase = false;
  let currentBattleHudAlpha = 1;
  let inspectedSkillSlot: number | null = null;
  let inspectedSkillPinned = false;
  let lastHighlightedSkillSlot: number | null = null;
  let lastSkillInspectBtnVisible = false;
  let lastSkillInspectBtnActive = false;
  let lastSkillPopoverKey = ''; let skillPopoverHasDom = false; let skillPopoverPrevBattleDom = false;
  let lastBindingTargetMetaKey = '';
  let lastBattleTargetKey = '';
  let lastPactSetupHintKey = '';
  let lastBindingFillTransform = 'scaleX(0)';
  let lastBindingFactorsCompact = false;
  let lastFactorBaseKey = 'hidden';
  let lastFactorWeakKey = '';
  let lastFactorClanKey = '';
  let lastFactorHostKey = '';
  let lastFactorBonusKey = '0|0';
  let lastWhisperKey = 'hidden';
  let lastUnmaskedWhisperKey = 'hidden';
  let lastUnmaskedWhisperText = '';
  let lastUnmaskedWhisperClass = 'nc-whisper-bar';
  let lastHudBlockedWhisperByVm = false;
  const lastSkillSlotKeys: string[] = ['', '', ''];
  let lastTargetBtnKey = 'hidden';
  let lastBattleActionsDense = false;
  let lastBattleCadenceLocked = false;
  let lastBattleCadenceSweepParity: BattleCadenceSweepParity = 'a';
  let lastEntranceSkipHintVisible = false;
  let lastEntranceSkipHintBoss = false;
  let lastPactBtnKey = '';
  let lastFleeBtnKey = '';
  let lastBattleActionHintKey = 'hidden';
  let lastCoachPulseMask = 0;

  function countInspectableActiveSkills(): number {
    if (!safeIsArray(currentActiveSkills)) return 0;
    const limit = Math.min(safeBoundedLength(currentActiveSkills, MAX_HUD_ACTIVE_SKILLS), skillSlotRefs.length);
    let count = 0;
    for (let i = 0; i < limit; i += 1) {
      if (safeHudHasIndex(currentActiveSkills, i) && safeHudProp<unknown>(currentActiveSkills, String(i), null) != null) count += 1;
    }
    return count;
  }

  function findNextInspectableSkillSlot(afterSlot: number): number | null {
    if (!safeIsArray(currentActiveSkills)) return null;
    const limit = Math.min(safeBoundedLength(currentActiveSkills, MAX_HUD_ACTIVE_SKILLS), skillSlotRefs.length);
    for (let i = Math.max(0, afterSlot); i < limit; i += 1) {
      if (safeHudHasIndex(currentActiveSkills, i) && safeHudProp<unknown>(currentActiveSkills, String(i), null) != null) return i;
    }
    return null;
  }

  function syncInspectedSkillHighlight(activeSlot: number | null): void {
    if (lastHighlightedSkillSlot === activeSlot) {
      return;
    }
    if (lastHighlightedSkillSlot !== null) {
      const prevWrap = skillSlotRefs[lastHighlightedSkillSlot]?.wrap;
      if (prevWrap) {
        setElementClass(prevWrap, 'nc-skill-slot--inspected', false);
      }
    }
    lastHighlightedSkillSlot = activeSlot;
    if (activeSlot !== null) {
      const nextWrap = skillSlotRefs[activeSlot]?.wrap;
      if (nextWrap) {
        setElementClass(nextWrap, 'nc-skill-slot--inspected', true);
      }
    }
  }

  function syncSkillInspectButtonState(): void {
    const inspectableCount = countInspectableActiveSkills();
    const nextVisible = !bindingBar.hidden && !battleActions.hidden && inspectableCount > 0;
    if (nextVisible !== lastSkillInspectBtnVisible) {
      lastSkillInspectBtnVisible = nextVisible;
      skillInspectBtn.hidden = !nextVisible;
    }
    const nextActive = nextVisible && !skillPopover.hidden && inspectedSkillSlot !== null;
    if (nextActive !== lastSkillInspectBtnActive) {
      lastSkillInspectBtnActive = nextActive;
      setElementClass(skillInspectBtn, 'nc-btn--active', nextActive);
      skillInspectBtn.setAttribute('aria-expanded', nextActive ? 'true' : 'false');
    }
  }

  function isTargetInspectorOpen(): boolean {
    return targetInspectorPinned || targetInspectorHovered || targetInspectorFocused;
  }

  function canToggleTargetInspector(): boolean {
    return (
      !destroyed &&
      lastIsBattlePhase &&
      !bindingBar.hidden &&
      !targetInspectBtn.hidden &&
      bindingBar.style.pointerEvents !== 'none' &&
      currentBattleHudAlpha >= 1 &&
      currentInspectedBattle !== null &&
      lastResolvedHasLockedTarget
    );
  }

  function syncTargetInspectButtonState(preResolvedHasTarget?: boolean): void {
    const hasTarget =
      preResolvedHasTarget !== undefined
        ? lastIsBattlePhase && preResolvedHasTarget
        : lastIsBattlePhase && resolveCurrentTargetFoe(currentInspectedBattle) !== null;
    const nextVisible = !bindingBar.hidden && hasTarget;
    if (nextVisible !== lastTargetInspectBtnVisible) {
      lastTargetInspectBtnVisible = nextVisible;
      targetInspectBtn.hidden = !nextVisible;
    }
    const nextActive = nextVisible && !targetPopover.hidden && isTargetInspectorOpen();
    if (nextActive !== lastTargetInspectBtnActive) {
      lastTargetInspectBtnActive = nextActive;
      setElementClass(targetInspectBtn, 'nc-btn--active', nextActive);
      targetInspectBtn.setAttribute('aria-expanded', nextActive ? 'true' : 'false');
    }
  }

  function clearTargetInspectorHoverCloseTimer(): void {
    if (targetInspectorHoverCloseTimer !== null) {
      globalThis.clearTimeout(targetInspectorHoverCloseTimer);
      targetInspectorHoverCloseTimer = null;
    }
  }

  interface TargetPopoverOverflowState {
    readonly isScrollable: boolean;
    readonly hasMoreBelow: boolean;
  }
  const TARGET_POPOVER_NO_OVERFLOW: TargetPopoverOverflowState = {
    isScrollable: false,
    hasMoreBelow: false,
  };
  const TARGET_POPOVER_MORE_BELOW: TargetPopoverOverflowState = {
    isScrollable: true,
    hasMoreBelow: true,
  };
  const TARGET_POPOVER_AT_BOTTOM: TargetPopoverOverflowState = {
    isScrollable: true,
    hasMoreBelow: false,
  };
  const TARGET_POPOVER_SCROLL_OPTS: AddEventListenerOptions = { passive: true };

  let targetPopScrollCueRaf: number | null = null;
  let targetPopGeomCacheRaf: number | null = null;
  let targetPopGeomCacheValid = false;
  let targetPopGeomSh = 0;
  let targetPopGeomCh = 0;
  let targetPopGeomSt = 0;
  let lastTargetPopScrollCueHidden = true;
  let lastTargetPopScrollCueReached = false;
  let lastTargetPopoverOverflow = false;

  function cancelTargetPopoverGeomCacheRaf(): void {
    if (targetPopGeomCacheRaf !== null) {
      const caf = globalThis.cancelAnimationFrame;
      if (typeof caf === 'function') {
        runBestEffort(() => caf(targetPopGeomCacheRaf!));
      }
      targetPopGeomCacheRaf = null;
    }
  }

  function invalidateTargetPopoverGeomCache(): void {
    targetPopGeomCacheValid = false;
    cancelTargetPopoverGeomCacheRaf();
  }

  function scheduleTargetPopoverGeomCacheInvalidate(): void {
    if (targetPopGeomCacheRaf !== null) {
      return;
    }
    const raf = globalThis.requestAnimationFrame;
    if (typeof raf !== 'function') {
      targetPopGeomCacheValid = false;
      return;
    }
    let completedSync = false;
    try {
      const rafId = raf(() => {
        completedSync = true;
        targetPopGeomCacheRaf = null;
        targetPopGeomCacheValid = false;
      });
      if (!completedSync) {
        targetPopGeomCacheRaf = rafId;
      }
    } catch {
      targetPopGeomCacheRaf = null;
      targetPopGeomCacheValid = false;
    }
  }

  function cancelTargetPopoverScrollCueRaf(): void {
    if (targetPopScrollCueRaf !== null) {
      const caf = globalThis.cancelAnimationFrame;
      if (typeof caf === 'function') {
        runBestEffort(() => caf(targetPopScrollCueRaf!));
      }
      targetPopScrollCueRaf = null;
    }
  }

  function applyTargetPopoverScrollCue(state: TargetPopoverOverflowState): void {
    const nextHidden = !state.isScrollable;
    const nextReached = state.isScrollable && !state.hasMoreBelow;
    const nextOverflow = state.hasMoreBelow;
    if (nextHidden !== lastTargetPopScrollCueHidden) {
      lastTargetPopScrollCueHidden = nextHidden;
      targetPopScrollCue.hidden = nextHidden; if (nextHidden) resetTargetRunwayVerifyCache();
      setElementClass(targetPopover, 'nc-target-popover--scrollable', state.isScrollable);
    }
    if (nextReached !== lastTargetPopScrollCueReached) {
      lastTargetPopScrollCueReached = nextReached;
      setElementClass(targetPopScrollCue, 'nc-target-pop-scroll-cue--reached', nextReached);
    }
    if (nextOverflow !== lastTargetPopoverOverflow) {
      lastTargetPopoverOverflow = nextOverflow;
      setElementClass(targetPopover, 'nc-target-popover--overflow', nextOverflow);
    }
  }

  function resetTargetPopoverScrollCue(): void {
    applyTargetPopoverScrollCue(TARGET_POPOVER_NO_OVERFLOW);
  }

  function computeTargetPopoverOverflowState(
    sh: number,
    ch: number,
    st: number,
  ): TargetPopoverOverflowState {
    if (!Number.isFinite(sh) || !Number.isFinite(ch) || !Number.isFinite(st) || ch <= 0) {
      return TARGET_POPOVER_NO_OVERFLOW;
    }
    if (sh - ch <= 2) {
      return TARGET_POPOVER_NO_OVERFLOW;
    }
    const bottomTol = Math.min(6, Math.max(2, Math.floor((sh - ch) * 0.5)));
    return sh - st - ch > bottomTol ? TARGET_POPOVER_MORE_BELOW : TARGET_POPOVER_AT_BOTTOM;
  }

  function measureTargetPopoverOverflow(fromContentSync = false): TargetPopoverOverflowState {
    let sh = 0;
    let ch = 0;
    let st = 0;
    try {
      sh = Number((targetPopover as { readonly scrollHeight?: unknown }).scrollHeight);
      ch = Number((targetPopover as { readonly clientHeight?: unknown }).clientHeight);
      st = Number((targetPopover as { readonly scrollTop?: unknown }).scrollTop);
    } catch {
      return TARGET_POPOVER_NO_OVERFLOW;
    }
    if (fromContentSync && !lastTargetPopScrollCueHidden && shouldRemeasureTargetPopoverRunway(sh, ch)) {
      return remeasureTargetPopoverWithoutRunway(st);
    }
    return computeTargetPopoverOverflowState(sh, ch, st);
  }

  function syncTargetPopoverScrollCue(fromContentSync = false): void {
    if (destroyed || targetPopover.hidden) {
      resetTargetPopoverScrollCue();
      return;
    }
    applyTargetPopoverScrollCue(measureTargetPopoverOverflow(fromContentSync));
  }

  function scheduleTargetPopoverScrollCue(): void {
    cancelTargetPopoverScrollCueRaf();
    if (destroyed || targetPopover.hidden) {
      resetTargetPopoverScrollCue();
      return;
    }
    const raf = globalThis.requestAnimationFrame;
    if (typeof raf !== 'function') {
      syncTargetPopoverScrollCue(true);
      return;
    }
    let completedSync = false;
    try {
      const rafId = raf(() => {
        completedSync = true;
        targetPopScrollCueRaf = null;
        syncTargetPopoverScrollCue(true);
      });
      if (!completedSync) {
        targetPopScrollCueRaf = rafId;
      }
    } catch {
      targetPopScrollCueRaf = null;
      syncTargetPopoverScrollCue(true);
    }
  }

  const onTargetPopoverScroll = (): void => {
    if (destroyed) {
      return;
    }
    invalidateTargetPopoverGeomCache();
    syncTargetPopoverScrollCue();
  };

  function resetTargetPopoverScrollTopSafe(): void {
    try {
      (targetPopover as { scrollTop: number }).scrollTop = 0;
    } catch {
      // Ignore read-only scrollTop stubs in headless tests.
    }
  }

  function closeTargetPopover(): void {
    clearTargetInspectorHoverCloseTimer();
    cancelTargetPopoverScrollCueRaf();
    invalidateTargetPopoverGeomCache();
    resetTargetPopoverScrollTopSafe();
    resetTargetPopoverScrollCue();
    targetInspectorPinned = false;
    targetInspectorHovered = false;
    targetInspectorFocused = false;
    inspectedTargetOverrideKey = null;
    lastRenderedInspectedTargetKey = '';
    lastTargetMemoBattleRef = null;
    lastTargetMemoOverrideKey = null;
    if (!targetPopSwitcher.hidden || hasElementChildrenSafe(targetPopTabs)) {
      targetPopSwitcher.hidden = true;
      targetPopTabs.replaceChildren();
      targetPopSwitchHint.textContent = '';
    }
    if (!targetPopover.hidden || lastTargetPopoverKey !== '') {
      lastTargetPopoverKey = '';
      targetPopover.hidden = true;
      setElementClass(root, 'nc-hud--target-open', false);
    }
    // Core [R154-Play-1]: Purge stale hidden [T] DOM snapshot once on close/battle-exit so
    // previous-battle foe text/badges/intents never linger inside the hidden popover across later battles.
    if (targetPopoverHasContent) {
      targetPopoverHasContent = false;
      targetPopTitle.textContent = '';
      targetPopBadges.replaceChildren();
      targetPopStats.replaceChildren();
      targetPopIntent.replaceChildren();
      targetPopStatuses.replaceChildren();
      targetPopBoss.hidden = true;
      targetPopBoss.replaceChildren();
      targetPopClan.hidden = true;
      targetPopClan.replaceChildren();
      targetPopAffixes.hidden = true;
      targetPopAffixes.replaceChildren();
    }
    syncTargetInspectButtonState();
  }

  interface TargetPopoverStatusSnap {
    readonly id: string;
    readonly shortLabel: string;
    readonly stacks: number;
    readonly duration: number;
    readonly tone: StatusTone;
  }
  interface TargetPopoverAffixSnap {
    readonly id: string;
    readonly polarity: ReturnType<typeof getSafeAffixPolarity>;
    readonly name: string;
    readonly summary: string;
  }
  interface TargetPopoverUnitSnap {
    readonly safeName: string;
    readonly rawElement: unknown;
    readonly validElement: ElementId | null;
    readonly clan: unknown;
    readonly row: UnitView['row'];
    readonly isBoss: boolean;
    readonly safeHp: number;
    readonly safeMaxHp: number;
    readonly safeShield: number;
    readonly safeWeak: number;
    readonly statuses: readonly TargetPopoverStatusSnap[];
    readonly statusSig: string;
    readonly clanTelemetry: UnitView['clanTelemetry'];
    readonly affixes: readonly TargetPopoverAffixSnap[];
    readonly affixSig: string;
  }
  interface TargetPopoverTabSnap {
    readonly key: string;
    readonly unit: UnitView;
    readonly name: string;
    readonly row: UnitView['row'];
    readonly isBoss: boolean;
    readonly safeHp: number;
  }
  interface TargetPopoverIntentSnap {
    readonly actorUid: string;
    readonly label: string;
    readonly skillName: string;
    readonly shortLabel: string;
    readonly actsFirst: boolean;
    readonly remainingTurns: number | undefined;
    readonly targetRow: string;
    readonly estimatedDamage: string;
  }
  interface TargetPopoverBossChargeSnap {
    readonly ultimateName: string;
    readonly remainingTurns: number;
    readonly targetSummary: string;
    readonly interruptLabel: string;
    readonly pierceShield: boolean;
  }
  interface TargetPopoverBossStageSnap {
    readonly phase: number;
    readonly maxPhases: number;
    readonly phaseTitle: string;
    readonly phaseThresholdsBp: readonly (number | undefined)[];
    readonly intentSummary: string;
  }

  function snapshotTargetPopoverUnit(
    unit: UnitView,
    preRead?: TargetPopoverTabSnap,
  ): TargetPopoverUnitSnap {
    const safeName = preRead !== undefined ? preRead.name : resolveSafeTargetName(unit);
    const rawElement = safeHudProp<unknown>(unit, 'element', undefined);
    const validElement: ElementId | null = isValidElementId(rawElement) ? rawElement : null;
    const clan = safeHudProp<unknown>(unit, 'clan', undefined);
    const rawRow = preRead !== undefined ? preRead.row : safeHudProp<unknown>(unit, 'row', 'front');
    const row: UnitView['row'] = rawRow === 'back' ? 'back' : 'front';
    const isBoss =
      preRead !== undefined ? preRead.isBoss : Boolean(safeHudProp<unknown>(unit, 'isBoss', false));
    const safeHp =
      preRead !== undefined ? preRead.safeHp : safeInt(safeHudProp<number>(unit, 'hp', 0), 0);
    const safeMaxHp = safeInt(safeHudProp<number>(unit, 'maxHp', 1), 1);
    const safeShield = safeInt(safeHudProp<number>(unit, 'shield', 0), 0);
    const safeWeak = safeInt(safeHudProp<number>(unit, 'weakness', 0), 0);

    const rawStatuses = safeHudProp<unknown>(unit, 'statuses', null);
    const statuses: TargetPopoverStatusSnap[] = [];
    let statusSig = '';
    if (safeIsArray(rawStatuses)) {
      const statusLimit = safeBoundedLength(rawStatuses, MAX_HUD_UNIT_STATUSES);
      for (let i = 0; i < statusLimit; i += 1) {
        if (!safeHudHasIndex(rawStatuses, i)) continue;
        const st = safeHudProp<unknown>(rawStatuses, String(i), null);
        if (!isSafeHudRecord(st)) continue;
        const rawStId = safeHudProp<unknown>(st, 'id', undefined);
        const safeStId = typeof rawStId === 'string' ? rawStId : '';
        const rawShort = safeHudProp<unknown>(st, 'shortLabel', undefined);
        const safeShort = typeof rawShort === 'string' ? rawShort.trim() : '';
        const rawStacks = safeHudProp<unknown>(st, 'stacks', undefined);
        const rawDur = safeHudProp<unknown>(st, 'duration', undefined);
        const rawTone = safeHudProp<unknown>(st, 'tone', undefined);
        statusSig += `\u001e${safeStId}\u001d${typeof rawShort === 'string' ? rawShort : ''}\u001d${safeHudPrimitiveStr(rawStacks)}\u001d${safeHudPrimitiveStr(rawDur)}\u001d${safeHudPrimitiveStr(rawTone)}`;
        if (
          safeShort.length > 0 &&
          typeof rawStacks === 'number' &&
          Number.isFinite(rawStacks) &&
          Math.floor(rawStacks) > 0
        ) {
          statuses.push({
            id: safeStId,
            shortLabel: safeShort,
            stacks: Math.floor(rawStacks),
            duration:
              typeof rawDur === 'number' && Number.isFinite(rawDur) ? Math.floor(rawDur) : 0,
            tone: getSafeStatusTone(rawTone),
          });
        }
      }
    }

    const rawClanTel = safeHudProp<unknown>(unit, 'clanTelemetry', undefined);
    const clanTelemetry: UnitView['clanTelemetry'] = isSafeHudRecord(rawClanTel)
      ? {
          corrodeStacks: safeInt(safeHudProp<number>(rawClanTel, 'corrodeStacks', 0), 0),
          corrodeDefShred: safeInt(safeHudProp<number>(rawClanTel, 'corrodeDefShred', 0), 0),
          corrodeEotDamage: safeInt(safeHudProp<number>(rawClanTel, 'corrodeEotDamage', 0), 0),
          sealStacks: safeInt(safeHudProp<number>(rawClanTel, 'sealStacks', 0), 0),
          sealSlow: safeInt(safeHudProp<number>(rawClanTel, 'sealSlow', 0), 0),
          echoStacks: safeInt(safeHudProp<number>(rawClanTel, 'echoStacks', 0), 0),
          pendingEcho: safeInt(safeHudProp<number>(rawClanTel, 'pendingEcho', 0), 0),
          emberStacks: safeInt(safeHudProp<number>(rawClanTel, 'emberStacks', 0), 0),
          emberBonusPct: safeInt(safeHudProp<number>(rawClanTel, 'emberBonusPct', 0), 0),
        }
      : undefined;

    const rawAffixes = safeHudProp<unknown>(unit, 'affixes', null);
    const affixes: TargetPopoverAffixSnap[] = [];
    let affixSig = '';
    if (safeIsArray(rawAffixes)) {
      const affixLimit = safeBoundedLength(rawAffixes, MAX_HUD_UNIT_AFFIXES);
      for (let i = 0; i < affixLimit; i += 1) {
        if (!safeHudHasIndex(rawAffixes, i)) continue;
        const a = safeHudProp<unknown>(rawAffixes, String(i), null);
        if (!isSafeHudRecord(a)) continue;
        const safePol = getSafeAffixPolarity(safeHudProp<unknown>(a, 'polarity', undefined));
        const rawAffId = safeHudProp<unknown>(a, 'id', undefined);
        const safeId = typeof rawAffId === 'string' ? rawAffId : '';
        const rawAffName = safeHudProp<unknown>(a, 'name', undefined);
        const safeNameRaw = typeof rawAffName === 'string' ? rawAffName : '';
        const rawAffSum = safeHudProp<unknown>(a, 'summary', undefined);
        const safeSumRaw = typeof rawAffSum === 'string' ? rawAffSum : '';
        affixSig += `\u001e${safeId}\u001d${safePol}\u001d${safeNameRaw}\u001d${safeSumRaw}`;
        const trimmedName = safeNameRaw.trim();
        const trimmedSum = safeSumRaw.trim();
        if (trimmedName.length > 0 || trimmedSum.length > 0) {
          affixes.push({
            id: safeId,
            polarity: safePol,
            name: trimmedName,
            summary: trimmedSum,
          });
        }
      }
    }

    return {
      safeName,
      rawElement,
      validElement,
      clan,
      row,
      isBoss,
      safeHp,
      safeMaxHp,
      safeShield,
      safeWeak,
      statuses,
      statusSig,
      clanTelemetry,
      affixes,
      affixSig,
    };
  }

  function buildTargetPopoverKey(
    unitSnap: TargetPopoverUnitSnap,
    bossStage: TargetPopoverBossStageSnap | undefined,
    bossCharge: TargetPopoverBossChargeSnap | undefined,
    intent: TargetPopoverIntentSnap | null,
    atk: number | null,
    def: number | null,
    spd: number | null,
    tabSnaps: readonly TargetPopoverTabSnap[],
    lockedKey: string,
    inspectedKey: string,
    backSnipeTargetName: string,
    explicitLock: boolean,
    battleIsBoss: boolean,
  ): string {
    const intentSig = intent !== null
      ? `${intent.actorUid}|${intent.label}|${intent.skillName}|${intent.shortLabel}|${intent.actsFirst ? 1 : 0}|${intent.remainingTurns ?? ''}|${intent.targetRow}|${intent.estimatedDamage}`
      : 'none';
    const tel = unitSnap.clanTelemetry;
    const telSig = tel !== undefined
      ? `${tel.corrodeStacks}|${tel.corrodeDefShred}|${tel.corrodeEotDamage}|${tel.sealStacks}|${tel.sealSlow}|${tel.echoStacks}|${tel.pendingEcho}|${tel.emberStacks}|${tel.emberBonusPct}`
      : '';
    let bossThresholdsSig = '';
    if (bossStage !== undefined) {
      for (let i = 0; i < bossStage.phaseThresholdsBp.length; i += 1) {
        const tVal = bossStage.phaseThresholdsBp[i];
        if (tVal !== undefined) {
          bossThresholdsSig += bossThresholdsSig.length > 0 ? `,${tVal}` : String(tVal);
        }
      }
    }
    const bossSig = bossStage !== undefined
      ? `${bossStage.phase}/${bossStage.maxPhases}|${bossStage.phaseTitle}|${bossThresholdsSig}|${bossStage.intentSummary}|${
          bossCharge !== undefined
            ? `${bossCharge.ultimateName}|${bossCharge.remainingTurns}|${bossCharge.targetSummary}|${bossCharge.interruptLabel}|${bossCharge.pierceShield ? 1 : 0}`
            : ''
        }`
      : '';
    let switcherSig = '';
    if (tabSnaps.length >= 2) {
      for (let i = 0; i < tabSnaps.length; i += 1) {
        const entry = tabSnaps[i]!;
        switcherSig += `\u001e${entry.key}\u001d${entry.name}\u001d${entry.row}\u001d${entry.isBoss ? 1 : 0}`;
      }
      switcherSig += `\u001dL:${lockedKey}\u001dI:${inspectedKey}\u001dE:${explicitLock ? 1 : 0}\u001dS:${backSnipeTargetName}\u001dB:${battleIsBoss ? 1 : 0}`;
    }
    return (
      `${inspectedKey}\u001f${unitSnap.safeName}\u001f${safeHudPrimitiveStr(unitSnap.rawElement)}\u001f${safeHudPrimitiveStr(unitSnap.clan)}\u001f${safeHudPrimitiveStr(unitSnap.row)}\u001f${unitSnap.isBoss ? 1 : 0}` +
      `\u001f${unitSnap.safeHp}/${unitSnap.safeMaxHp}+${unitSnap.safeShield}|w${unitSnap.safeWeak}|a${atk ?? ''}|d${def ?? ''}|s${spd ?? ''}` +
      `\u001f${intentSig}\u001f${unitSnap.statusSig}\u001f${telSig}\u001f${unitSnap.affixSig}\u001f${bossSig}\u001f${switcherSig}`
    );
  }

  function syncTargetPopover(opts?: { readonly preserveTabFocus?: boolean }): void {
    if (
      !lastIsBattlePhase ||
      bindingBar.hidden ||
      bindingBar.style.pointerEvents === 'none' ||
      currentBattleHudAlpha < 1 ||
      !isTargetInspectorOpen()
    ) {
      closeTargetPopover();
      return;
    }
    const battle = currentInspectedBattle;
    if (!battle || !lastResolvedHasLockedTarget) {
      closeTargetPopover();
      return;
    }
    if (
      !targetPopover.hidden &&
      lastTargetPopoverKey !== '' &&
      lastTargetMemoBattleRef === battle &&
      lastTargetMemoOverrideKey === inspectedTargetOverrideKey
    ) {
      syncTargetInspectButtonState(true);
      return;
    }

    // R69-B8V R2 ([R147-2][P1]): Single-pass living-foe snapshot + locked-target resolution so foe.hp/instanceId/name/row/isBoss are strictly read <= 1 time per syncTargetPopover call
    const rawBattleFoesVal = safeHudProp<unknown>(battle, 'foes', null);
    const rawBattleFoesLimit = safeIsArray(rawBattleFoesVal)
      ? safeBoundedLength(rawBattleFoesVal, MAX_HUD_BATTLE_UNITS)
      : 0;
    if (rawBattleFoesLimit === 0 || !safeIsArray(rawBattleFoesVal)) {
      closeTargetPopover();
      return;
    }
    const rawBattleFoes = rawBattleFoesVal as readonly UnitView[];
    const rawBindingVal = safeHudProp<unknown>(battle, 'binding', null);
    const binding = isSafeHudRecord(rawBindingVal)
      ? (rawBindingVal as unknown as NonNullable<BattleView['binding']> & { readonly targetId?: unknown })
      : null;
    const rawBindingInstId = binding !== null ? safeHudProp<unknown>(binding, 'targetInstanceId', undefined) : undefined;
    const trimmedInstId = typeof rawBindingInstId === 'string' ? rawBindingInstId.trim() : '';
    const rawBindingLegacyId =
      trimmedInstId.length > 0 || binding === null
        ? undefined
        : safeHudProp<unknown>(binding, 'targetId', undefined);
    const trimmedLegacyId = typeof rawBindingLegacyId === 'string' ? rawBindingLegacyId.trim() : '';
    const rawTargetId = trimmedInstId.length > 0 ? trimmedInstId : trimmedLegacyId;
    const rawSelectedNameVal = safeHudProp<unknown>(battle, 'selectedTargetName', undefined);
    const rawSelectedName = typeof rawSelectedNameVal === 'string' ? rawSelectedNameVal.trim() : '';
    const rawSelectedRowVal = safeHudProp<unknown>(battle, 'selectedTargetRow', undefined);
    const selectedRow =
      rawSelectedRowVal === 'front' || rawSelectedRowVal === 'back' ? rawSelectedRowVal : null;

    const seenKeys = new Set<string>();
    const tabSnaps: TargetPopoverTabSnap[] = [];
    let idMatchSnap: TargetPopoverTabSnap | null = null;
    let nameRowMatchSnap: TargetPopoverTabSnap | null = null;
    let nameOnlyMatchSnap: TargetPopoverTabSnap | null = null;

    for (let i = 0; i < rawBattleFoesLimit; i += 1) {
      if (!safeHudHasIndex(rawBattleFoes, i)) {
        continue;
      }
      const rawFoe = safeHudProp<unknown>(rawBattleFoes, String(i), null);
      if (!isSafeHudRecord(rawFoe)) {
        continue;
      }
      const foe = rawFoe as unknown as UnitView;
      const rawHp = safeHudProp<unknown>(rawFoe, 'hp', undefined);
      if (typeof rawHp !== 'number' || !Number.isFinite(rawHp) || Math.round(rawHp) <= 0) {
        continue;
      }
      const rawInstanceId = safeHudProp<unknown>(rawFoe, 'instanceId', undefined);
      const trimmedId = typeof rawInstanceId === 'string' ? rawInstanceId.trim() : '';
      const key = trimmedId.length > 0 && !seenKeys.has(trimmedId) ? trimmedId : `__idx_${i}`;
      seenKeys.add(key);
      const rawNameVal = safeHudProp<unknown>(rawFoe, 'name', undefined);
      const trimmedName = typeof rawNameVal === 'string' ? rawNameVal.trim() : '';
      const safeName = trimmedName.length > 0 ? trimmedName : '未知目标';
      const rawRow = safeHudProp<unknown>(rawFoe, 'row', 'front');
      const row: UnitView['row'] = rawRow === 'back' ? 'back' : 'front';
      const isBoss = Boolean(safeHudProp<unknown>(rawFoe, 'isBoss', false));
      const snap: TargetPopoverTabSnap = {
        key,
        unit: foe,
        name: safeName,
        row,
        isBoss,
        safeHp: safeInt(rawHp, 0),
      };
      tabSnaps.push(snap);
      if (idMatchSnap === null && rawTargetId.length > 0 && rawInstanceId === rawTargetId) {
        idMatchSnap = snap;
      }
      if (rawSelectedName.length > 0 && rawNameVal === rawSelectedName) {
        if (selectedRow !== null && row === selectedRow && nameRowMatchSnap === null) {
          nameRowMatchSnap = snap;
        } else if (nameOnlyMatchSnap === null) {
          nameOnlyMatchSnap = snap;
        }
      }
    }

    const resolvedLockedTabSnap =
      idMatchSnap ?? nameRowMatchSnap ?? nameOnlyMatchSnap ?? tabSnaps[0] ?? null;
    if (resolvedLockedTabSnap === null) {
      closeTargetPopover();
      return;
    }

    let inspectedEntry: TargetPopoverTabSnap = resolvedLockedTabSnap;
    if (inspectedTargetOverrideKey !== null) {
      if (tabSnaps.length < 2 || inspectedTargetOverrideKey === resolvedLockedTabSnap.key) {
        inspectedTargetOverrideKey = null;
      } else {
        const overrideMatch = tabSnaps.find((entry) => entry.key === inspectedTargetOverrideKey);
        if (overrideMatch !== undefined) {
          inspectedEntry = overrideMatch;
        } else {
          inspectedTargetOverrideKey = null;
        }
      }
    }

    const lockedEntry = resolvedLockedTabSnap;
    const unit = inspectedEntry.unit;
    const unitSnap = snapshotTargetPopoverUnit(unit, inspectedEntry);
    const isInspectingLocked = inspectedEntry.key === lockedEntry.key;

    const backSnipeTarget = findDefaultBackSnipeTarget(
      battle,
      rawBattleFoes,
      lockedEntry.unit,
      {
        lockedFoeRow: resolvedLockedTabSnap.row,
        preReadFoes: tabSnaps,
      },
    );
    const hasBackSnipe = backSnipeTarget !== null;
    let backSnipeTargetName = '';
    if (backSnipeTarget !== null) {
      const matchedBackSnap = tabSnaps.find((t) => t.unit === backSnipeTarget);
      backSnipeTargetName =
        matchedBackSnap !== undefined ? matchedBackSnap.name : resolveSafeTargetName(backSnipeTarget);
    }
    const explicitLock = safeHudProp<unknown>(battle, 'hasExplicitTarget', false) === true;
    const battleIsBoss = safeHudProp<unknown>(battle, 'isBoss', false) === true;
    const rawBossStage = unitSnap.isBoss ? safeHudProp<unknown>(battle, 'bossStage', undefined) : undefined;
    let bossStage: TargetPopoverBossStageSnap | undefined;
    let bossCharge: TargetPopoverBossChargeSnap | undefined;
    if (isSafeHudRecord(rawBossStage)) {
      const rawThresholds = safeHudProp<unknown>(rawBossStage, 'phaseThresholdsBp', undefined);
      const safeThresholds: (number | undefined)[] = [];
      if (safeIsArray(rawThresholds)) {
        const tLimit = safeBoundedLength(rawThresholds, 16);
        for (let i = 0; i < tLimit; i += 1) {
          if (!safeHudHasIndex(rawThresholds, i)) {
            safeThresholds.push(undefined);
            continue;
          }
          const tVal = safeHudProp<unknown>(rawThresholds, String(i), undefined);
          safeThresholds.push(typeof tVal === 'number' && Number.isFinite(tVal) ? tVal : undefined);
        }
      }
      const rawPhaseTitleVal = safeHudProp<unknown>(rawBossStage, 'phaseTitle', '');
      const rawIntentSumVal = safeHudProp<unknown>(rawBossStage, 'intentSummary', '');
      bossStage = {
        phase: safeInt(safeHudProp<number>(rawBossStage, 'phase', 1), 1),
        maxPhases: safeInt(safeHudProp<number>(rawBossStage, 'maxPhases', 2), 1, 2),
        phaseTitle: typeof rawPhaseTitleVal === 'string' ? rawPhaseTitleVal : '',
        phaseThresholdsBp: safeThresholds,
        intentSummary: typeof rawIntentSumVal === 'string' ? rawIntentSumVal : '',
      };
      const rawBossCharge = safeHudProp<unknown>(rawBossStage, 'charge', undefined);
      if (isSafeHudRecord(rawBossCharge)) {
        const rawUltVal = safeHudProp<unknown>(rawBossCharge, 'ultimateName', '');
        const rawTgtVal = safeHudProp<unknown>(rawBossCharge, 'targetSummary', '');
        const rawIntVal = safeHudProp<unknown>(rawBossCharge, 'interruptLabel', '');
        bossCharge = {
          ultimateName: typeof rawUltVal === 'string' ? rawUltVal : '',
          remainingTurns: safeInt(safeHudProp<number>(rawBossCharge, 'remainingTurns', 0), 0),
          targetSummary: typeof rawTgtVal === 'string' ? rawTgtVal : '',
          interruptLabel: typeof rawIntVal === 'string' ? rawIntVal : '',
          pierceShield: safeHudProp<unknown>(rawBossCharge, 'pierceShield', false) === true,
        };
      }
    }

    const rawIntent = resolveTargetIntent(unit, battle);
    let intent: TargetPopoverIntentSnap | null = null;
    if (isSafeHudRecord(rawIntent)) {
      const rawLabelVal = safeHudProp<unknown>(rawIntent, 'label', '');
      const rawSkillVal = safeHudProp<unknown>(rawIntent, 'skillName', '');
      const rawShortVal = safeHudProp<unknown>(rawIntent, 'shortLabel', '');
      const rawRemVal = safeHudProp<unknown>(rawIntent, 'remainingTurns', undefined);
      intent = {
        actorUid: safeHudPrimitiveStr(safeHudProp<unknown>(rawIntent, 'actorUid', '')),
        label: typeof rawLabelVal === 'string' ? rawLabelVal : '',
        skillName: typeof rawSkillVal === 'string' ? rawSkillVal : '',
        shortLabel: typeof rawShortVal === 'string' ? rawShortVal : '',
        actsFirst: safeHudProp<unknown>(rawIntent, 'actsFirst', false) === true,
        remainingTurns:
          typeof rawRemVal === 'number' && Number.isFinite(rawRemVal)
            ? Math.floor(rawRemVal)
            : undefined,
        targetRow: safeHudPrimitiveStr(safeHudProp<unknown>(rawIntent, 'targetRow', '')),
        estimatedDamage: safeHudPrimitiveStr(safeHudProp<unknown>(rawIntent, 'estimatedDamage', '')),
      };
    }
    const atk = readOptionalUnitCombatStat(unit, 'atk');
    const def = readOptionalUnitCombatStat(unit, 'def');
    const spd = resolveTargetSpd(unit, battle);
    const nextKey = buildTargetPopoverKey(
      unitSnap,
      bossStage,
      bossCharge,
      intent,
      atk,
      def,
      spd,
      tabSnaps,
      lockedEntry.key,
      inspectedEntry.key,
      backSnipeTargetName,
      explicitLock,
      battleIsBoss,
    );

    const targetContentChanged = lastTargetPopoverKey !== nextKey;
    const preReplaceActiveEl = targetContentChanged ? getActiveElementSafe() : null;
    const hadFocusInTargetTabs =
      preReplaceActiveEl !== null && isTargetContainedIn(targetPopTabs, preReplaceActiveEl);
    if (targetContentChanged) {
      lastTargetPopoverKey = nextKey;
      invalidateTargetPopoverGeomCache();

      // 0. Multi-foe target switcher tabs & front-lock/inspected-vs-locked clarity cue
      if (tabSnaps.length >= 2) {
        targetPopSwitcher.hidden = false;
        const isEffectivelyLocked = !(hasBackSnipe && !explicitLock);
        const tabButtons: HTMLButtonElement[] = [];
        let lockedTabSnap: TargetPopoverTabSnap = tabSnaps[0]!;
        for (let i = 0; i < tabSnaps.length; i += 1) {
          const tab = tabSnaps[i]!;
          const isInspectedTab = tab.key === inspectedEntry.key;
          const isLockedTab = isEffectivelyLocked && tab.key === lockedEntry.key;
          const isDefaultFrontTab = !isEffectivelyLocked && tab.key === lockedEntry.key;
          if (tab.key === lockedEntry.key) {
            lockedTabSnap = tab;
          }
          const isBackRow = tab.row === 'back';
          const rowShort = isBackRow ? '后' : '前';
          const rowFull = isBackRow ? '后排' : '前排';
          const tabName = tab.name;
          const tabClasses = [
            'nc-target-pop-tab',
            'nc-num',
            isInspectedTab ? 'nc-target-pop-tab--active' : '',
            isLockedTab ? 'nc-target-pop-tab--locked' : '',
            isDefaultFrontTab ? 'nc-target-pop-tab--default' : '',
          ]
            .filter(Boolean)
            .join(' ');
          const tabBtn = createEl(
            'button',
            tabClasses,
            isLockedTab
              ? `◎ ${rowShort}·${tabName}`
              : isDefaultFrontTab
                ? `◇ ${rowShort}·${tabName}`
                : `${rowShort}·${tabName}`,
          );
          tabBtn.type = 'button';
          tabBtn.tabIndex = isInspectedTab ? 0 : -1;
          setHudDataAttrSafe(tabBtn, 'targetKey', 'data-target-key', tab.key);
          tabBtn.setAttribute('role', 'tab');
          tabBtn.setAttribute('aria-selected', isInspectedTab ? 'true' : 'false');
          tabBtn.title = isLockedTab
            ? isInspectedTab
              ? `当前检视且为战斗锁定目标：${tabName}（${rowFull}）`
              : `当前战斗锁定目标：${tabName}（${rowFull}），点击切回检视`
            : isDefaultFrontTab
              ? isInspectedTab
                ? `当前默认前排目标（越排技默认击后排「${backSnipeTargetName}」）：${tabName}（${rowFull}），首按 [Tab] 锁定前排`
                : `默认前排目标（越排技默认击后排「${backSnipeTargetName}」）：${tabName}（${rowFull}），点击切回检视，首按 [Tab] 锁定前排`
              : isInspectedTab
                ? `当前仅检视此敌：${tabName}（${rowFull}），按 [Tab] 或点击敌兽可切换锁定`
                : `点击切看 ${tabName}（${rowFull}）详情`;
          tabButtons.push(tabBtn);
        }
        targetPopTabs.replaceChildren(...tabButtons);

        const lockedName = lockedTabSnap.name;
        const lockedRowFull = lockedTabSnap.row === 'back' ? '后排' : '前排';
        const nextRowLabel = battleIsBoss ? '护卫' : '后排';
        if (!isInspectingLocked) {
          targetPopSwitchHint.className =
            'nc-target-pop-switch-hint nc-target-pop-switch-hint--preview nc-num';
          targetPopSwitchHint.textContent = !isEffectivelyLocked
            ? `仅检视 · 越排→后排「${backSnipeTargetName}」，首按 [Tab] 锁前排（◇${lockedName}）`
            : `仅检视 · 当前锁定 ◎${lockedName}（${lockedRowFull}），←/→ 切看或按 [Tab] 切目标`;
        } else if (hasBackSnipe && !explicitLock) {
          targetPopSwitchHint.className =
            'nc-target-pop-switch-hint nc-target-pop-switch-hint--snipe nc-num';
          targetPopSwitchHint.textContent = `越排→后排「${backSnipeTargetName}」 · 首按 [Tab] 锁前排，←/→ 或点击页签切看`;
        } else if (hasBackSnipe && explicitLock) {
          targetPopSwitchHint.className =
            'nc-target-pop-switch-hint nc-target-pop-switch-hint--locked nc-num';
          targetPopSwitchHint.textContent = `◎ 前排已锁 · 再按 [Tab] 切${nextRowLabel}，←/→ 或点击页签切看`;
        } else {
          targetPopSwitchHint.className = 'nc-target-pop-switch-hint nc-num';
          targetPopSwitchHint.textContent = '◎ 当前锁定目标 · ←/→ 或点击页签切看，按 [Tab] 切换';
        }
      } else if (!targetPopSwitcher.hidden || hasElementChildrenSafe(targetPopTabs)) {
        targetPopSwitcher.hidden = true;
        targetPopTabs.replaceChildren();
        targetPopSwitchHint.textContent = '';
      }

      // 1. Header: Name + Role / Element / Clan / Row / Boss badges
      const safeTargetName = unitSnap.safeName;
      targetPopTitle.textContent = safeTargetName;
      targetPopoverHasContent = true;
      const headBadges: HTMLSpanElement[] = [];
      if (tabSnaps.length >= 2) {
        if (!isInspectingLocked) {
          headBadges.push(
            createEl(
              'span',
              'nc-skill-pop-badge nc-target-pop-role-badge nc-target-pop-role-badge--inspect',
              '仅检视',
            ),
          );
        } else if (hasBackSnipe && !explicitLock) {
          headBadges.push(
            createEl(
              'span',
              'nc-skill-pop-badge nc-target-pop-role-badge nc-target-pop-role-badge--default',
              '默认前排',
            ),
          );
        } else {
          headBadges.push(
            createEl(
              'span',
              'nc-skill-pop-badge nc-target-pop-role-badge nc-target-pop-role-badge--locked',
              '◎ 已锁目标',
            ),
          );
        }
      }
      if (unitSnap.isBoss) {
        headBadges.push(
          createEl('span', 'nc-skill-pop-badge nc-skill-pop-badge--cost', '✦ 镇守'),
        );
      }
      if (unitSnap.validElement !== null) {
        headBadges.push(
          createEl(
            'span',
            `nc-skill-pop-badge nc-skill-pop-badge--el nc-skill-pop-badge--el-${unitSnap.validElement}`,
            `${ELEMENT_LABELS[unitSnap.validElement]}行`,
          ),
        );
      }
      const clanName = getSafeClanFullLabel(unitSnap.clan);
      if (clanName.length > 0) {
        headBadges.push(createEl('span', 'nc-skill-pop-badge', clanName));
      }
      const isBackRowUnit = unitSnap.row === 'back';
      headBadges.push(
        createEl(
          'span',
          isBackRowUnit ? 'nc-skill-pop-badge nc-skill-pop-badge--back' : 'nc-skill-pop-badge',
          isBackRowUnit ? '后排' : '前排',
        ),
      );
      targetPopBadges.replaceChildren(...headBadges);

      // 1b. Vitals & Combat Stats (only show stats present on UnitView/turnOrder; never fabricate)
      const safeHp = unitSnap.safeHp;
      const safeMaxHp = unitSnap.safeMaxHp;
      const safeShield = unitSnap.safeShield;
      const safeWeakness = unitSnap.safeWeak;
      const statChips: HTMLSpanElement[] = [];
      statChips.push(createEl('span', 'nc-target-pop-stat', `气血 ${safeHp}/${safeMaxHp}`));
      if (safeShield > 0) {
        statChips.push(
          createEl('span', 'nc-target-pop-stat nc-target-pop-stat--shield', `护盾 ${safeShield}`),
        );
      }
      if (atk !== null) {
        statChips.push(createEl('span', 'nc-target-pop-stat', `攻 ${atk}`));
      }
      if (def !== null) {
        statChips.push(createEl('span', 'nc-target-pop-stat', `防 ${def}`));
      }
      if (spd !== null) {
        statChips.push(createEl('span', 'nc-target-pop-stat', `速 ${spd}`));
      }
      if (safeWeakness > 0) {
        statChips.push(
          createEl(
            'span',
            'nc-target-pop-stat nc-target-pop-stat--weakness',
            `虚弱 ${safeWeakness}`,
          ),
        );
      }
      targetPopStats.replaceChildren(...statChips);

      // 2. Intent section
      // R69-B8S R2 ([R142-3][P2]) + R69-B8V ([R146-1][P1]): Reuse single-read bossStage & bossCharge snapshots (zero TOCTOU multi-read)
      const rawBossInterrupt = bossCharge != null ? bossCharge.interruptLabel : undefined;
      const hoistedBossInterrupt =
        typeof rawBossInterrupt === 'string' ? rawBossInterrupt.trim() : '';

      const intentChildren: HTMLElement[] = [];
      const intentHead = createEl('div', 'nc-target-pop-intent-head');
      const intentLabelEl = createEl('span', 'nc-target-pop-section-label', '本回合意图');
      intentHead.appendChild(intentLabelEl);

      let displayedIntentSkillName = '';
      if (intent !== null) {
        const intentActsFirst = intent.actsFirst === true;
        if (intentActsFirst) {
          const firstBadge = createEl(
            'span',
            'nc-skill-pop-badge nc-skill-pop-badge--cost',
            '▲ 先手',
          );
          intentHead.appendChild(firstBadge);
        }
        // R69-B8K ([R132-1][R128-Play-1]): Hoist Boss charge interrupt cue directly into targetPopIntent so it stays above the 123px 720p fold for both solo & multi-foe Boss battles
        const rawIntentSkill = intent.skillName;
        const rawSkillName = typeof rawIntentSkill === 'string' ? rawIntentSkill.trim() : '';
        if (rawSkillName.length > 0) {
          displayedIntentSkillName = rawSkillName;
          intentHead.appendChild(createEl('span', 'nc-skill-pop-badge', `「${rawSkillName}」`));
        }
        const rawRemTurns = intent.remainingTurns;
        const hasChargeTurns =
          typeof rawRemTurns === 'number' &&
          Number.isFinite(rawRemTurns) &&
          Math.floor(rawRemTurns) >= 0;
        if (hasChargeTurns) {
          const remTurns = Math.floor(rawRemTurns);
          intentHead.appendChild(
            createEl(
              'span',
              'nc-skill-pop-badge nc-skill-pop-badge--cost nc-num',
              remTurns <= 1 ? '本回合释放' : `蓄力余 ${remTurns} 回合`,
            ),
          );
        }
        intentChildren.push(intentHead);

        const rawLabelVal = intent.label;
        const trimmedIntentLabel = typeof rawLabelVal === 'string' ? rawLabelVal.trim() : '';
        const rawShortLabelVal = trimmedIntentLabel.length > 0 ? undefined : intent.shortLabel;
        const trimmedShortLabel =
          typeof rawShortLabelVal === 'string' ? rawShortLabelVal.trim() : '';
        const rawIntentText =
          trimmedIntentLabel.length > 0
            ? trimmedIntentLabel
            : trimmedShortLabel.length > 0
              ? trimmedShortLabel
              : rawSkillName || '蓄势待发';
        // R69-B8M R2 (16781 R128 Top #1 / Audit R134-3 & R134-B8M-R2-1): Omit redundant "[先手 · ]蓄力中 · <skillName>（剩余 N 回合 / 本回合释放）" line when intentHead + hoisted interrupt already convey it so 720p ✦ 镇守阶段 clears 130px cleanly
        let isRedundantBossChargeDesc = false;
        if (
          unitSnap.isBoss &&
          rawSkillName.length > 0 &&
          hasChargeTurns &&
          hoistedBossInterrupt.length > 0 &&
          rawIntentText.includes(rawSkillName)
        ) {
          const strippedLead = intentActsFirst
            ? rawIntentText.replace(/^先手\s*[·・：:\-—]?\s*/, '')
            : rawIntentText;
          const remainder = strippedLead
            .replace(/^蓄力中\s*[·・：:\-—]?\s*/, '')
            .replace(rawSkillName, '')
            .replace(/\s+/g, '')
            .replace(/[（(]?(?:剩余\d+回合|蓄力余\d+回合|本回合释放)[）)]?/g, '')
            .replace(/[·・：:，,。\-—]/g, '');
          isRedundantBossChargeDesc = remainder.length === 0;
        }
        if (!isRedundantBossChargeDesc) {
          const intentDesc = createEl('p', 'nc-target-pop-intent-text', rawIntentText);
          intentChildren.push(intentDesc);
        }
      } else {
        intentChildren.push(intentHead);
        const rawBossSummary = bossStage != null ? bossStage.intentSummary : undefined;
        const bossFallback = typeof rawBossSummary === 'string' ? rawBossSummary.trim() : '';
        const intentEmpty = createEl(
          'p',
          'nc-target-pop-intent-text nc-target-pop-intent-text--empty',
          bossFallback.length > 0 ? bossFallback : '暂无明确意图',
        );
        intentChildren.push(intentEmpty);
      }
      if (hoistedBossInterrupt.length > 0) {
        intentChildren.push(
          createEl('div', 'nc-target-pop-boss-interrupt', `破招要点：${hoistedBossInterrupt}`),
        );
      }
      targetPopIntent.replaceChildren(...intentChildren);

      // 3. Statuses section (reusing single-read unitSnap.statuses; zero TOCTOU on st.id/shortLabel/stacks)
      const statusSectionChildren: HTMLElement[] = [];
      const statusHeading = createEl('span', 'nc-target-pop-section-label', '当前状态');
      statusSectionChildren.push(statusHeading);

      const validStatuses = unitSnap.statuses;
      const statusList = createEl('div', 'nc-target-pop-status-list');
      if (validStatuses.length === 0) {
        const emptyStatus = createEl('span', 'nc-target-pop-empty', '无异常状态');
        statusList.appendChild(emptyStatus);
      } else {
        const useCompactStatusChips = validStatuses.length >= 3;
        for (let i = 0; i < validStatuses.length; i += 1) {
          const st = validStatuses[i]!;
          const shortLbl = st.shortLabel;
          const fullName = Object.prototype.hasOwnProperty.call(TARGET_STATUS_FULL_NAMES, st.id)
            ? TARGET_STATUS_FULL_NAMES[st.id]!
            : shortLbl;
          const fullDisplayName =
            fullName !== shortLbl && !fullName.includes(shortLbl)
              ? `${fullName}（${shortLbl}）`
              : fullName;
          const fullDurText = st.duration > 0 ? ` · 余 ${st.duration} 回合` : '';
          const fullChipText = `${fullDisplayName}×${st.stacks}${fullDurText}`;
          const renderedChipText = useCompactStatusChips
            ? `${fullName}×${st.stacks}${st.duration > 0 ? `·余${st.duration}回` : ''}`
            : fullChipText;
          const chip = createEl(
            'span',
            `nc-status-badge nc-status-badge--${st.tone} nc-target-pop-status-item nc-num`,
            renderedChipText,
          );
          if (useCompactStatusChips) {
            chip.title = fullChipText;
            chip.setAttribute('aria-label', fullChipText);
          }
          statusList.appendChild(chip);
        }
      }
      statusSectionChildren.push(statusList);
      targetPopStatuses.replaceChildren(...statusSectionChildren);

      // 4a. Clan telemetry section (only if any active telemetry values > 0)
      const tel = unitSnap.clanTelemetry;
      const clanLines: string[] = [];
      if (tel != null) {
        const cStacks = safeInt(tel.corrodeStacks, 0);
        const cShred = safeInt(tel.corrodeDefShred, 0);
        const cEot = safeInt(tel.corrodeEotDamage, 0);
        if (cStacks > 0 || cShred > 0 || cEot > 0) {
          const parts: string[] = [];
          if (cStacks > 0) parts.push(`${cStacks}层`);
          if (cShred > 0) parts.push(`破甲-${cShred}`);
          if (cEot > 0) parts.push(`回合末-${cEot}气血`);
          clanLines.push(`蚀渊侵蚀：${parts.join(' · ')}`);
        }
        const sStacks = safeInt(tel.sealStacks, 0);
        const sSlow = safeInt(tel.sealSlow, 0);
        if (sStacks > 0 || sSlow > 0) {
          const parts: string[] = [];
          if (sStacks > 0) parts.push(`${sStacks}层`);
          if (sSlow > 0) parts.push(`降速-${sSlow}`);
          clanLines.push(`刻印压制：${parts.join(' · ')}`);
        }
        const eStacks = safeInt(tel.echoStacks, 0);
        const ePend = safeInt(tel.pendingEcho, 0);
        if (eStacks > 0 || ePend > 0) {
          const parts: string[] = [];
          if (eStacks > 0) parts.push(`回声${eStacks}层`);
          if (ePend > 0) parts.push(`待发余响 ${ePend}`);
          clanLines.push(`幽鸣回响：${parts.join(' · ')}`);
        }
        const mStacks = safeInt(tel.emberStacks, 0);
        const mBonus = safeInt(tel.emberBonusPct, 0);
        if (mStacks > 0 || mBonus > 0) {
          const parts: string[] = [];
          if (mStacks > 0) parts.push(`烬${mStacks}层`);
          if (mBonus > 0) parts.push(`增伤+${mBonus}%`);
          clanLines.push(`残薪炽燃：${parts.join(' · ')}`);
        }
      }
      if (clanLines.length > 0) {
        targetPopClan.hidden = false;
        const clanChildren: HTMLElement[] = [];
        clanChildren.push(createEl('span', 'nc-target-pop-section-label', '族系机制'));
        for (let i = 0; i < clanLines.length; i += 1) {
          clanChildren.push(createEl('div', 'nc-target-pop-clan-line nc-num', clanLines[i]!));
        }
        targetPopClan.replaceChildren(...clanChildren);
      } else if (!targetPopClan.hidden || hasElementChildrenSafe(targetPopClan)) {
        targetPopClan.hidden = true;
        targetPopClan.replaceChildren();
      }

      // 4b. Affixes section (reusing single-read unitSnap.affixes)
      const affixRows: HTMLDivElement[] = [];
      for (let i = 0; i < unitSnap.affixes.length; i += 1) {
        const a = unitSnap.affixes[i]!;
        const safeName = a.name;
        const safeSummary = a.summary;
        const safePolarity = a.polarity;
        const displayName = safeName.length > 0 ? safeName : safeSummary;
        const row = createEl(
          'div',
          `nc-party-affix-pop-row nc-party-affix-pop-row--${safePolarity} nc-target-pop-affix-row`,
        );
        const tag = createEl(
          'span',
          `nc-party-affix-pop-tag nc-party-affix-pop-tag--${safePolarity}`,
          `${getSafeAffixPolarityGlyph(safePolarity)} ${displayName} · ${getSafeAffixPolarityLabel(safePolarity)}`,
        );
        const desc = createEl('span', 'nc-party-affix-pop-desc', safeSummary || displayName);
        row.appendChild(tag);
        row.appendChild(desc);
        affixRows.push(row);
      }
      if (affixRows.length > 0) {
        targetPopAffixes.hidden = false;
        targetPopAffixes.replaceChildren(
          createEl('span', 'nc-target-pop-section-label', '词条效果'),
          ...affixRows,
        );
      } else if (!targetPopAffixes.hidden || hasElementChildrenSafe(targetPopAffixes)) {
        targetPopAffixes.hidden = true;
        targetPopAffixes.replaceChildren();
      }

      // 4c. Boss stage section (reusing single-read bossStage & bossCharge snapshots from above)
      if (bossStage != null) {
        targetPopBoss.hidden = false;
        const bossChildren: HTMLElement[] = [];
        const safePhase = safeInt(bossStage.phase, 1);
        const safeMaxPhases = safeInt(bossStage.maxPhases, 1, 2);
        const rawPhaseTitle = bossStage.phaseTitle;
        const trimmedPhaseTitle = typeof rawPhaseTitle === 'string' ? rawPhaseTitle.trim() : '';
        const phaseTitle = trimmedPhaseTitle.length > 0 ? ` · ${trimmedPhaseTitle}` : '';
        const bossPhaseEl = createEl(
          'div',
          'nc-target-pop-boss-phase',
          `✦ 镇守阶段 · 第 ${safePhase}/${safeMaxPhases} 阶${phaseTitle}`,
        );
        bossPhaseEl.appendChild(
          createEl('span', 'nc-sr-only', ` P${safePhase}/${safeMaxPhases}`),
        );
        bossChildren.push(bossPhaseEl);

        const rawThresholds = bossStage.phaseThresholdsBp;
        if (safePhase < safeMaxPhases && rawThresholds.length > 0) {
          const startIdx = Math.max(0, safePhase - 1);
          const thresholds: string[] = [];
          for (let i = startIdx; i < rawThresholds.length; i += 1) {
            const bp = rawThresholds[i];
            if (bp !== undefined && bp > 0) {
              thresholds.push(`${Math.round(bp / 100)}%`);
            }
          }
          if (thresholds.length > 0) {
            bossChildren.push(
              createEl(
                'div',
                'nc-target-pop-boss-threshold',
                `转阶阈值：${thresholds.join(' / ')}`,
              ),
            );
          }
        }

        if (bossCharge != null) {
          const rawRem = bossCharge.remainingTurns;
          const rem = safeInt(rawRem, 0);
          const rawUltName = bossCharge.ultimateName;
          const trimmedUltName = typeof rawUltName === 'string' ? rawUltName.trim() : '';
          const ultName = trimmedUltName.length > 0 ? trimmedUltName : '镇守绝技';
          const rawTargetSum = bossCharge.targetSummary;
          const trimmedTargetSum = typeof rawTargetSum === 'string' ? rawTargetSum.trim() : '';
          const pierceTag = bossCharge.pierceShield === true ? '（穿盾）' : '';
          const timingLabel = rem <= 1 ? '本回合释放' : `余 ${rem} 回合`;
          // R69-B8S (16781 R132 Ugliest #1): When intentHead right above already shows 「ultName」, use compact charge summary so final-phase phase+charge fits on 1 crisp row at both 720p & 1080p
          const chargeText =
            displayedIntentSkillName.length > 0 && displayedIntentSkillName === ultName
              ? `绝技 · ${timingLabel}${trimmedTargetSum.length > 0 ? ` · ${trimmedTargetSum}` : ''}${pierceTag}`
              : `蓄力绝技「${ultName}」· ${timingLabel}${trimmedTargetSum.length > 0 ? ` · 目标 ${trimmedTargetSum}` : ''}${pierceTag}`;
          bossChildren.push(createEl('div', 'nc-target-pop-boss-charge', chargeText));
        }
        targetPopBoss.replaceChildren(...bossChildren);
      } else if (!targetPopBoss.hidden || hasElementChildrenSafe(targetPopBoss)) {
        targetPopBoss.hidden = true;
        targetPopBoss.replaceChildren();
      }
    }

    // Mutually exclusive with skill, battle log, party affix & relic popovers so they never overlap
    if (inspectedSkillSlot !== null || !skillPopover.hidden) {
      closeSkillPopover();
    }
    if (battleLogOpen || !battleLogDrawer.hidden) {
      closeBattleLogDrawer();
    }
    if (isPactPopoverOpen() || !pactPopover.hidden) {
      closePactPopover();
    }
    if (inspectedPartySlot !== null) {
      closePartyAffixPopover();
    }
    if (
      pinnedRelicId !== null ||
      hoveredRelicId !== null ||
      pinnedSynergyTag !== null ||
      hoveredSynergyTag !== null ||
      pinnedDownsideLedger ||
      hoveredDownsideLedger
    ) {
      pinnedRelicId = null;
      hoveredRelicId = null;
      pinnedSynergyTag = null;
      hoveredSynergyTag = null;
      pinnedDownsideLedger = false;
      hoveredDownsideLedger = false;
      syncRelicPopover();
    }
    const wasTargetPopHidden = targetPopover.hidden;
    const inspectedTargetChanged = lastRenderedInspectedTargetKey !== inspectedEntry.key;
    if (wasTargetPopHidden) {
      targetPopover.hidden = false;
      setElementClass(root, 'nc-hud--target-open', true);
    }
    if (wasTargetPopHidden || inspectedTargetChanged) {
      lastRenderedInspectedTargetKey = inspectedEntry.key;
      resetTargetPopoverScrollTopSafe();
      resetTargetPopoverScrollCue();
    }
    if (
      hadFocusInTargetTabs &&
      opts?.preserveTabFocus !== false &&
      !targetPopover.hidden &&
      !targetPopSwitcher.hidden
    ) {
      restoreFocusToActiveTargetTab();
    }
    if (wasTargetPopHidden || targetContentChanged || inspectedTargetChanged) {
      scheduleTargetPopoverScrollCue();
    }
    lastTargetMemoBattleRef = battle;
    lastTargetMemoOverrideKey = inspectedTargetOverrideKey;
    syncTargetInspectButtonState(true);
  }

  function closeSkillPopover(purgeDom = false): void {
    inspectedSkillSlot = null;
    inspectedSkillPinned = false;
    syncInspectedSkillHighlight(null);
    if (!skillPopover.hidden) {
      lastSkillPopoverKey = '';
      skillPopover.hidden = true;
      setElementClass(skillPopover, 'nc-skill-popover--has-impact', false);
      setElementClass(skillPopover, 'nc-skill-popover--blocked', false);
      setElementClass(skillPopover, 'nc-skill-popover--impact-compact', false);
      setElementClass(root, 'nc-hud--skill-open', false);
    }
    if ((purgeDom || skillPopoverPrevBattleDom) && (skillPopoverHasDom || lastSkillPopoverKey !== '')) {
      lastSkillPopoverKey = '';
      skillPopoverHasDom = false;
      skillPopoverPrevBattleDom = false;
      // R69-B9K ([R165-4]): Purge stale prior-battle DOM snapshot on battle exit / outro / destroy
      skillPopTitle.textContent = '';
      skillPopBadges.replaceChildren();
      skillPopStatus.hidden = true;
      skillPopStatus.textContent = '';
      skillPopStatus.title = '';
      skillPopImpact.hidden = true;
      skillPopImpactTarget.textContent = '';
      skillPopImpactMatchup.hidden = true;
      skillPopImpactMatchup.className = 'nc-skill-impact-matchup';
      skillPopImpactMatchup.textContent = '';
      skillPopImpactEffect.textContent = '';
      skillPopImpactEffect.title = '';
      skillPopDesc.textContent = '';
      skillPopDesc.title = '';
    }
    syncSkillInspectButtonState();
  }

  function canToggleBattleLog(): boolean {
    return (
      !destroyed &&
      lastIsBattlePhase &&
      !bindingBar.hidden &&
      !battleLogBtn.hidden &&
      bindingBar.style.pointerEvents !== 'none' &&
      currentBattleHudAlpha >= 1
    );
  }

  function syncBattleLogButtonState(): void {
    const nextVisible = lastIsBattlePhase && !bindingBar.hidden;
    if (nextVisible !== lastBattleLogBtnVisible) {
      lastBattleLogBtnVisible = nextVisible;
      battleLogBtn.hidden = !nextVisible;
    }
    const nextActive = nextVisible && !battleLogDrawer.hidden && battleLogOpen;
    if (nextActive !== lastBattleLogBtnActive) {
      lastBattleLogBtnActive = nextActive;
      setElementClass(battleLogBtn, 'nc-btn--active', nextActive);
      battleLogBtn.setAttribute('aria-expanded', nextActive ? 'true' : 'false');
    }
  }

  function resetBattleLogCache(): void {
    const hadState =
      battleLogRingCount > 0 ||
      battleLogSeenIds.size > 0 ||
      battleLogFoeIds.size > 0 ||
      battleLogAllyIds.size > 0 ||
      lastLoggedBattleTurn !== null ||
      lastBattleLogDrawerKey !== '' ||
      battleLogFilter !== 'all';
    battleLogRing.fill(undefined);
    battleLogRingHead = 0;
    battleLogRingCount = 0;
    battleLogSeenIds.clear();
    battleLogFoeIds.clear();
    battleLogAllyIds.clear();
    lastLoggedBattleTurn = null;
    lastLoggedBattleRef = null;
    battleLogFilter = 'all';
    syncBattleLogFilterButtons();
    if (hadState) {
      battleLogVersion += 1;
    }
    if (lastBattleLogDrawerKey !== '') {
      lastBattleLogDrawerKey = '';
      if (hasElementChildrenSafe(battleLogBody)) {
        battleLogBody.replaceChildren();
      }
      // Core [R161-Play-2]: Reset hidden [H] drawer counter so stale previous-battle counts never persist into next battle T1.
      const defaultLogCountText = `0/${BATTLE_LOG_MAX_ENTRIES} 条 · [Esc] 关闭`;
      if (battleLogCount.textContent !== defaultLogCountText) {
        battleLogCount.textContent = defaultLogCountText;
      }
    }
  }

  // R69-B9P ([R170-R2-1]) + R69-B9R (@mon-core [R171-4][P1]): Breakpoint-aware runway band (17px @ >780p vs 28px @ <=780p)
  // + verified (sh, ch) memoization eliminates repeated 3x scrollHeight FSL per turn while still clearing fake overflow on shrink/resize.
  let lastVerifiedTargetRunwaySh = -1;
  let lastVerifiedTargetRunwayCh = -1;

  function resetTargetRunwayVerifyCache(): void {
    lastVerifiedTargetRunwaySh = -1;
    lastVerifiedTargetRunwayCh = -1;
  }

  function getTargetPopoverRunwayBandPx(): number {
    const vh = typeof window !== 'undefined' && window !== null ? Number(window.innerHeight) : 0;
    return Number.isFinite(vh) && vh > 780 ? 17 : 28;
  }

  function shouldRemeasureTargetPopoverRunway(sh: number, ch: number): boolean {
    if (!Number.isFinite(sh) || !Number.isFinite(ch) || ch <= 0) {
      return false;
    }
    const delta = sh - ch;
    if (delta <= 2 || delta > getTargetPopoverRunwayBandPx()) {
      return false;
    }
    if (
      lastVerifiedTargetRunwaySh > 0 &&
      lastVerifiedTargetRunwayCh > 0 &&
      sh >= lastVerifiedTargetRunwaySh &&
      ch <= lastVerifiedTargetRunwayCh
    ) {
      return false;
    }
    return true;
  }

  function remeasureTargetPopoverWithoutRunway(prevSt: number): TargetPopoverOverflowState {
    setElementClass(targetPopover, 'nc-target-popover--scrollable', false);
    let pureSh = 0;
    let pureCh = 0;
    try {
      pureSh = Number((targetPopover as { readonly scrollHeight?: unknown }).scrollHeight);
      pureCh = Number((targetPopover as { readonly clientHeight?: unknown }).clientHeight);
    } catch {
      resetTargetRunwayVerifyCache();
      return TARGET_POPOVER_NO_OVERFLOW;
    }
    if (!Number.isFinite(pureSh) || !Number.isFinite(pureCh) || pureCh <= 0 || pureSh - pureCh <= 2) {
      resetTargetRunwayVerifyCache();
      return TARGET_POPOVER_NO_OVERFLOW;
    }
    setElementClass(targetPopover, 'nc-target-popover--scrollable', true);
    let fullSh = pureSh;
    let fullCh = pureCh;
    try {
      if (Number.isFinite(prevSt) && prevSt > 0) {
        (targetPopover as { scrollTop: number }).scrollTop = prevSt;
      }
      fullSh = Number((targetPopover as { readonly scrollHeight?: unknown }).scrollHeight);
      fullCh = Number((targetPopover as { readonly clientHeight?: unknown }).clientHeight);
    } catch {
      // Preserve measured pure dimensions on stub elements.
    }
    if (Number.isFinite(fullSh) && Number.isFinite(fullCh) && fullCh > 0) {
      lastVerifiedTargetRunwaySh = fullSh;
      lastVerifiedTargetRunwayCh = fullCh;
    }
    const clampedSt = Number.isFinite(prevSt) && prevSt > 0 ? prevSt : 0;
    return computeTargetPopoverOverflowState(fullSh, fullCh, clampedSt);
  }

  function syncSkillPopover(): void {
    if (bindingBar.hidden || battleActions.hidden || inspectedSkillSlot === null) {
      closeSkillPopover();
      return;
    }
    const rawSk =
      safeIsArray(currentActiveSkills) && safeHudHasIndex(currentActiveSkills, inspectedSkillSlot)
        ? safeHudProp<unknown>(currentActiveSkills, String(inspectedSkillSlot), undefined)
        : undefined;
    if (!isSafeHudRecord(rawSk)) {
      closeSkillPopover();
      return;
    }
    const inspectableCount = countInspectableActiveSkills();
    const rawSkillId = safeHudProp<unknown>(rawSk, 'id', '');
    const safeSkillId = typeof rawSkillId === 'string' ? rawSkillId : safeHudPrimitiveStr(rawSkillId);
    const rawKeyHint = safeHudProp<unknown>(rawSk, 'keyHint', '');
    const safeKeyHint = typeof rawKeyHint === 'string' ? rawKeyHint : safeHudPrimitiveStr(rawKeyHint);
    const rawSkillName = safeHudProp<unknown>(rawSk, 'name', '');
    const safeSkillName = typeof rawSkillName === 'string' ? rawSkillName : '';
    const rawRowTarget = safeHudProp<unknown>(rawSk, 'rowTarget', '');
    const safeRowTarget = rawRowTarget === 'back' || rawRowTarget === 'front' ? rawRowTarget : '';
    const rawCostTag = safeHudProp<unknown>(rawSk, 'costTag', '');
    const safeCostTag = typeof rawCostTag === 'string' ? rawCostTag : '';
    const safeCastable = safeHudProp<unknown>(rawSk, 'castable', true) !== false;
    const rawBlockedReason = safeHudProp<unknown>(rawSk, 'blockedReason', '');
    const safeBlockedReason = typeof rawBlockedReason === 'string' ? rawBlockedReason : '';
    const rawDesc = safeHudProp<unknown>(rawSk, 'description', '');
    const safeDesc = typeof rawDesc === 'string' ? rawDesc : '';
    const interruptsBossCharge = safeHudProp<unknown>(rawSk, 'interruptsBossCharge', false) === true;
    const rawIntReason = interruptsBossCharge
      ? safeHudProp<unknown>(rawSk, 'interruptReason', '')
      : '';
    const rawInterruptReason = typeof rawIntReason === 'string' ? rawIntReason.trim() : '';

    const rawImpact = safeHudProp<unknown>(rawSk, 'impactPreview', undefined);
    const impactRecord = isSafeHudRecord(rawImpact) ? rawImpact : null;
    const rawImpTarget =
      impactRecord !== null ? safeHudProp<unknown>(impactRecord, 'targetSummary', '') : '';
    const impTargetSummary = typeof rawImpTarget === 'string' ? rawImpTarget : '';
    const rawImpMatchupTag =
      impactRecord !== null ? safeHudProp<unknown>(impactRecord, 'matchupTag', '') : '';
    const impMatchupTag = typeof rawImpMatchupTag === 'string' ? rawImpMatchupTag : '';
    const rawImpTone =
      impactRecord !== null ? safeHudProp<unknown>(impactRecord, 'matchupTone', '') : '';
    const impMatchupTone =
      rawImpTone === 'advantage' || rawImpTone === 'disadvantage' || rawImpTone === 'neutral'
        ? rawImpTone
        : 'neutral';
    const rawImpEffect =
      impactRecord !== null ? safeHudProp<unknown>(impactRecord, 'effectSummary', '') : '';
    const impEffectSummary = typeof rawImpEffect === 'string' ? rawImpEffect : '';

    const skillEl = typeof rawSkillId === 'string' ? SKILL_ELEMENT_BY_ID.get(rawSkillId) : undefined;
    const isCrossEl =
      skillEl !== undefined &&
      typeof rawSkillId === 'string' &&
      SKILL_IS_OFFENSIVE_BY_ID.get(rawSkillId) === true &&
      currentActiveAllyElement !== null &&
      skillEl !== currentActiveAllyElement;
    const nextPopKey =
      `${safeSkillId}|${safeKeyHint}|${safeSkillName}|${skillEl ?? ''}|${isCrossEl ? 1 : 0}|${currentActiveAllyElement ?? ''}|${safeRowTarget}|${safeCostTag}|${safeCastable ? 1 : 0}|${safeBlockedReason}|${safeDesc}|${interruptsBossCharge ? 1 : 0}|${rawInterruptReason}|${currentBattleLivingFoeCount >= 2 ? 2 : 1}|${inspectableCount > 1 ? 1 : 0}|` +
      `${impactRecord !== null ? '1' : '0'}|${impTargetSummary}|${impMatchupTag}|${impMatchupTone}|${impEffectSummary}`;
    if (lastSkillPopoverKey !== nextPopKey) {
      lastSkillPopoverKey = nextPopKey;
      skillPopoverHasDom = true;
      skillPopoverPrevBattleDom = false;
      skillPopTitle.textContent = `[${safeKeyHint}] ${safeSkillName}`;
      skillPopBadges.replaceChildren();
      if (interruptsBossCharge) {
        const cleanedReason = rawInterruptReason.replace(/^✦\s*/, '').trim();
        const reasonText = cleanedReason.length > 0 ? cleanedReason : '可打断';
        const interruptBadge = createEl(
          'span',
          'nc-skill-pop-badge nc-skill-pop-badge--interrupt',
          `✦ ${reasonText}`,
        );
        interruptBadge.title =
          cleanedReason.length > 0
            ? `可打断首领蓄力：${cleanedReason}`
            : '可打断首领蓄力';
        skillPopBadges.appendChild(interruptBadge);
      }
      if (skillEl !== undefined) {
        const elLabel = ELEMENT_LABELS[skillEl];
        const elBadge = createEl(
          'span',
          `nc-skill-pop-badge nc-skill-pop-badge--el nc-skill-pop-badge--el-${skillEl}`,
          `${elLabel}行`,
        );
        elBadge.dataset.skillElement = skillEl;
        if (isCrossEl && currentActiveAllyElement !== null) {
          elBadge.dataset.crossElement = '1';
          elBadge.title = `跨行招式：本技按「${elLabel}行」结算五行克制（主战为${ELEMENT_LABELS[currentActiveAllyElement]}行）`;
        } else {
          elBadge.title = `本技按「${elLabel}行」结算五行克制`;
        }
        skillPopBadges.appendChild(elBadge);
      }
      const hasCostTag = safeCostTag.trim().length > 0;
      if (safeRowTarget === 'back') {
        const backLabel =
          currentBattleLivingFoeCount >= 2
            ? skillEl !== undefined && (hasCostTag || interruptsBossCharge)
              ? '越排·锁后'
              : '越排 · 默认锁后排'
            : '越排技';
        skillPopBadges.appendChild(
          createEl(
            'span',
            'nc-skill-pop-badge nc-skill-pop-badge--back',
            backLabel,
          ),
        );
      }
      if (hasCostTag) {
        skillPopBadges.appendChild(
          createEl('span', 'nc-skill-pop-badge nc-skill-pop-badge--cost nc-num', safeCostTag),
        );
      }
      if (inspectableCount > 1) {
        const inspectKeyBadge = createEl('span', 'nc-skill-pop-badge nc-num', '[I] 切招');
        inspectKeyBadge.title = '按 [I] 切换招式预览，按 [Esc] 关闭';
        skillPopBadges.appendChild(inspectKeyBadge);
      }
      const isBlockedSkill = !safeCastable && safeBlockedReason.trim().length > 0;
      setElementClass(skillPopover, 'nc-skill-popover--blocked', isBlockedSkill);
      if (isBlockedSkill) {
        const statusText = `✕ 当前不可施放：${safeBlockedReason.trim()}`;
        skillPopStatus.hidden = false;
        skillPopStatus.textContent = statusText;
        skillPopStatus.title = statusText;
      } else {
        skillPopStatus.hidden = true;
        skillPopStatus.textContent = '';
        skillPopStatus.title = '';
      }
      if (impactRecord !== null) {
        setElementClass(skillPopover, 'nc-skill-popover--has-impact', true);
        skillPopImpact.hidden = false;
        skillPopImpactTarget.textContent = impTargetSummary;
        const rawMatchup = impMatchupTag.trim();
        const impactTextLen =
          `${impTargetSummary}${rawMatchup}${impEffectSummary}`.replace(/\s+/g, '').length;
        const impactCompact = impactTextLen <= 26;
        setElementClass(skillPopover, 'nc-skill-popover--impact-compact', impactCompact);
        if (rawMatchup.length > 0) {
          const matchupGlyph =
            impMatchupTone === 'advantage'
              ? '▲'
              : impMatchupTone === 'disadvantage'
                ? '▼'
                : '◆';
          skillPopImpactMatchup.hidden = false;
          skillPopImpactMatchup.className = `nc-skill-impact-matchup nc-skill-impact-matchup--${impMatchupTone}`;
          skillPopImpactMatchup.textContent = `${matchupGlyph} ${rawMatchup}`;
        } else {
          skillPopImpactMatchup.hidden = true;
          skillPopImpactMatchup.className = 'nc-skill-impact-matchup';
          skillPopImpactMatchup.textContent = '';
        }
        skillPopImpactEffect.textContent = impEffectSummary;
        skillPopImpactEffect.title = impEffectSummary;
      } else {
        setElementClass(skillPopover, 'nc-skill-popover--has-impact', false);
        setElementClass(skillPopover, 'nc-skill-popover--impact-compact', false);
        skillPopImpact.hidden = true;
        skillPopImpactTarget.textContent = '';
        skillPopImpactMatchup.hidden = true;
        skillPopImpactMatchup.className = 'nc-skill-impact-matchup';
        skillPopImpactMatchup.textContent = '';
        skillPopImpactEffect.textContent = '';
        skillPopImpactEffect.title = '';
      }
      const desc = safeDesc.trim();
      const resolvedDesc =
        desc.length > 0
          ? desc
          : safeRowTarget === 'back'
            ? '默认越过前锋直击后排敌兽；按 [Tab] 或点击敌兽可手动指定目标。'
            : '施放当前主战夜兽的主动技。';
      skillPopDesc.textContent = resolvedDesc;
      skillPopDesc.title = resolvedDesc;
    }
    // Mutually exclusive with target inspector, battle log, relic, synergy & party affix popovers so they never stack
    if (isTargetInspectorOpen() || !targetPopover.hidden) {
      closeTargetPopover();
    }
    if (battleLogOpen || !battleLogDrawer.hidden) {
      closeBattleLogDrawer();
    }
    if (isPactPopoverOpen() || !pactPopover.hidden) {
      closePactPopover();
    }
    if (inspectedPartySlot !== null) {
      closePartyAffixPopover();
    }
    if (
      pinnedRelicId !== null ||
      hoveredRelicId !== null ||
      pinnedSynergyTag !== null ||
      hoveredSynergyTag !== null ||
      pinnedDownsideLedger ||
      hoveredDownsideLedger
    ) {
      pinnedRelicId = null;
      hoveredRelicId = null;
      pinnedSynergyTag = null;
      hoveredSynergyTag = null;
      pinnedDownsideLedger = false;
      hoveredDownsideLedger = false;
      syncRelicPopover();
    }
    if (skillPopover.hidden) {
      skillPopover.hidden = false;
      setElementClass(root, 'nc-hud--skill-open', true);
    }
    syncInspectedSkillHighlight(inspectedSkillSlot);
    syncSkillInspectButtonState();
  }

  function pushBattleLogEntry(entry: BattleLogEntry): void {
    if (battleLogRingCount < BATTLE_LOG_MAX_ENTRIES) {
      const idx = (battleLogRingHead + battleLogRingCount) % BATTLE_LOG_MAX_ENTRIES;
      battleLogRing[idx] = entry;
      battleLogRingCount += 1;
    } else {
      battleLogRing[battleLogRingHead] = entry;
      battleLogRingHead = (battleLogRingHead + 1) % BATTLE_LOG_MAX_ENTRIES;
    }
  }

  function syncBattleLogFilterButtons(): void {
    if (lastBattleLogFilterRendered === battleLogFilter) {
      return;
    }
    lastBattleLogFilterRendered = battleLogFilter;
    const isAll = battleLogFilter === 'all';
    runBestEffort(() => {
      setElementClass(battleLogFilterAllBtn, 'nc-battle-log-filter--active', isAll);
      setElementClass(battleLogFilterKeyBtn, 'nc-battle-log-filter--active', !isAll);
      battleLogFilterAllBtn.setAttribute?.('aria-pressed', isAll ? 'true' : 'false');
      battleLogFilterKeyBtn.setAttribute?.('aria-pressed', isAll ? 'false' : 'true');
    });
  }

  function closeBattleLogDrawer(): void {
    battleLogOpen = false;
    if (!battleLogDrawer.hidden) {
      battleLogDrawer.hidden = true;
      setElementClass(root, 'nc-hud--log-open', false);
    }
    syncBattleLogButtonState();
  }

  function collectBattleLogEvents(battle: BattleView): void {
    if (battle === lastLoggedBattleRef || !isSafeHudRecord(battle)) {
      return;
    }
    const safeTurn = safeInt(safeHudProp<number>(battle, 'turn', 1), 1);
    let startedNewBattle = false;
    if (lastLoggedBattleTurn !== null && safeTurn < lastLoggedBattleTurn) {
      resetBattleLogCache();
      startedNewBattle = true;
    }

    const currentFoeIds: string[] = [];
    const foes = safeHudProp<unknown>(battle, 'foes', null);
    if (safeIsArray(foes)) {
      const foeLimit = safeBoundedLength(foes, MAX_HUD_BATTLE_UNITS);
      for (let i = 0; i < foeLimit; i += 1) {
        if (!safeHudHasIndex(foes, i)) {
          continue;
        }
        const foe = safeHudProp<unknown>(foes, String(i), null);
        if (isSafeHudRecord(foe)) {
          const rawInst = safeHudProp<unknown>(foe, 'instanceId', '');
          if (typeof rawInst === 'string') {
            const id = rawInst.trim();
            if (id.length > 0) {
              currentFoeIds.push(id);
            }
          }
        }
      }
    }
    const currentAllyIds: string[] = [];
    const allies = safeHudProp<unknown>(battle, 'allies', null);
    if (safeIsArray(allies)) {
      const allyLimit = safeBoundedLength(allies, MAX_HUD_BATTLE_UNITS);
      for (let i = 0; i < allyLimit; i += 1) {
        if (!safeHudHasIndex(allies, i)) {
          continue;
        }
        const ally = safeHudProp<unknown>(allies, String(i), null);
        if (isSafeHudRecord(ally)) {
          const rawInst = safeHudProp<unknown>(ally, 'instanceId', '');
          if (typeof rawInst === 'string') {
            const id = rawInst.trim();
            if (id.length > 0) {
              currentAllyIds.push(id);
            }
          }
        }
      }
    }

    if (
      currentFoeIds.length > 0 &&
      battleLogFoeIds.size > 0 &&
      !currentFoeIds.some((id) => battleLogFoeIds.has(id))
    ) {
      resetBattleLogCache();
      startedNewBattle = true;
    } else if (
      currentAllyIds.length > 0 &&
      battleLogAllyIds.size > 0 &&
      !currentAllyIds.some((id) => battleLogAllyIds.has(id))
    ) {
      resetBattleLogCache();
      startedNewBattle = true;
    }
    if (startedNewBattle) {
      // Core [R154-Play-1]: Clear pinned target tab override & force immediate refresh on direct
      // Battle A -> Battle B updates while preserving open [H]/[T] refresh contracts (m5/r123/r130).
      inspectedTargetOverrideKey = null;
      lastTargetPopoverKey = '';
      lastTargetMemoBattleRef = null;
      lastTargetMemoOverrideKey = null;
      // R69-B9L ([R166-4]) + R69-B9M ([R167-3]): Purge stale prior-battle [I]/[P] DOM immediately when hidden,
      // or arm prev-battle flag when open so any Battle B close immediately purges Battle A DOM.
      if (skillPopover.hidden && (skillPopoverHasDom || lastSkillPopoverKey !== '')) {
        closeSkillPopover(true);
      } else if (skillPopoverHasDom || lastSkillPopoverKey !== '') {
        skillPopoverPrevBattleDom = true;
      }
      if (pactPopover.hidden && (pactPopoverHasDom || lastPactPopoverKey !== '')) {
        closePactPopover(true);
      } else if (pactPopoverHasDom || lastPactPopoverKey !== '') {
        pactPopoverPrevBattleDom = true;
      }
    }

    lastLoggedBattleTurn = safeTurn;
    lastLoggedBattleRef = battle;
    for (let i = 0; i < currentFoeIds.length; i += 1) {
      battleLogFoeIds.add(currentFoeIds[i]!);
    }
    for (let i = 0; i < currentAllyIds.length; i += 1) {
      battleLogAllyIds.add(currentAllyIds[i]!);
    }

    const rawCombatLogEvents = safeHudProp<unknown>(battle, 'combatLogEvents', null);
    const logEvents = safeIsArray(rawCombatLogEvents)
      ? rawCombatLogEvents
      : safeHudProp<unknown>(battle, 'recentEvents', null);
    if (!safeIsArray(logEvents)) {
      return;
    }

    let added = false;
    const logLimit = safeBoundedLength(logEvents, MAX_HUD_BATTLE_LOG_EVENTS);
    for (let i = 0; i < logLimit; i += 1) {
      if (!safeHudHasIndex(logEvents, i)) {
        continue;
      }
      const evRaw = safeHudProp<unknown>(logEvents, String(i), null);
      if (!isSafeHudRecord(evRaw)) {
        continue;
      }
      const rawIdVal = safeHudProp<unknown>(evRaw, 'id', '');
      const rawId = typeof rawIdVal === 'string' ? rawIdVal.trim() : '';
      if (rawId.length === 0 || battleLogSeenIds.has(rawId)) {
        continue;
      }
      battleLogSeenIds.add(rawId);
      if (battleLogSeenIds.size > BATTLE_LOG_MAX_SEEN_IDS) {
        const oldestSeenId = battleLogSeenIds.values().next().value;
        if (oldestSeenId !== undefined) {
          battleLogSeenIds.delete(oldestSeenId);
        }
      }

      // Core [R156-5][P1]: Single-read safe extraction of all battle event fields.
      const evLabelVal = safeHudProp<unknown>(evRaw, 'label', '');
      const evKind = safeHudProp<unknown>(evRaw, 'kind', '');
      const evValue = safeHudProp<unknown>(evRaw, 'value', undefined);
      const evEffectiveness = safeHudProp<unknown>(evRaw, 'effectiveness', undefined);
      const evTurn = safeHudProp<unknown>(evRaw, 'turn', undefined);

      const rawLabel = typeof evLabelVal === 'string' ? evLabelVal.trim() : '';
      let safeLabel =
        rawLabel.length > 0 ? rawLabel : formatBattleLogFallbackLabel(evKind, evValue);
      if (
        evKind === 'bind_attempt' &&
        safeLabel === '结契' &&
        typeof evValue === 'number' &&
        Number.isFinite(evValue)
      ) {
        safeLabel = `结契 ${clampPct(safeInt(evValue, 0))}%`;
      }
      safeLabel = normalizeBattleLogLabel(evKind, safeLabel);

      const badge = resolveBattleLogBadge(evKind, evEffectiveness, safeLabel);
      const text = formatBattleLogEntryText(battle, evRaw, safeLabel);
      const entryTurn =
        typeof evTurn === 'number' && Number.isFinite(evTurn)
          ? evTurn === 0
            ? 0
            : safeInt(evTurn, 1, safeTurn)
          : safeTurn;
      pushBattleLogEntry({
        id: rawId,
        turn: entryTurn,
        badgeTag: badge.tag,
        badgeTone: badge.tone,
        text,
        isKey: isKeyBattleLogEntry(evKind, badge.tone),
      });
      added = true;
    }

    if (added) {
      battleLogVersion += 1;
    }
  }

  function syncBattleLogDrawer(): void {
    if (!battleLogOpen || !canToggleBattleLog()) {
      closeBattleLogDrawer();
      return;
    }

    const nextKey = `${battleLogVersion}|${battleLogFilter}`;
    if (lastBattleLogDrawerKey !== nextKey) {
      lastBattleLogDrawerKey = nextKey;
      syncBattleLogFilterButtons();

      if (battleLogRingCount === 0) {
        battleLogCount.textContent =
          battleLogFilter === 'key'
            ? '关键 0/0 条 · [Esc] 关闭'
            : `0/${BATTLE_LOG_MAX_ENTRIES} 条 · [Esc] 关闭`;
        battleLogBody.replaceChildren(
          createEl('div', 'nc-battle-log-empty', BATTLE_LOG_EMPTY_TEXT),
        );
      } else {
        const onlyKey = battleLogFilter === 'key';
        const turnOrder: number[] = [];
        const entriesByTurn = new Map<number, BattleLogEntry[]>();
        let visibleCount = 0;
        for (let i = 0; i < battleLogRingCount; i += 1) {
          const entry = battleLogRing[(battleLogRingHead + i) % BATTLE_LOG_MAX_ENTRIES]!;
          if (onlyKey && !entry.isKey) {
            continue;
          }
          visibleCount += 1;
          let bucket = entriesByTurn.get(entry.turn);
          if (!bucket) {
            bucket = [];
            entriesByTurn.set(entry.turn, bucket);
            turnOrder.push(entry.turn);
          }
          bucket.push(entry);
        }

        battleLogCount.textContent = onlyKey
          ? `关键 ${visibleCount}/${battleLogRingCount} 条 · [Esc] 关闭`
          : `最近 ${battleLogRingCount}/${BATTLE_LOG_MAX_ENTRIES} 条 · [Esc] 关闭`;

        if (visibleCount === 0) {
          battleLogBody.replaceChildren(
            createEl(
              'div',
              'nc-battle-log-empty nc-battle-log-empty--filtered',
              BATTLE_LOG_EMPTY_KEY_TEXT,
            ),
          );
        } else {
          const groupNodes: HTMLElement[] = [];
          for (let t = turnOrder.length - 1; t >= 0; t -= 1) {
            const turnNum = turnOrder[t]!;
            const bucket = entriesByTurn.get(turnNum);
            if (!bucket || bucket.length === 0) {
              continue;
            }
            const groupEl = createEl('section', 'nc-battle-log-group');
            setHudDataAttrSafe(groupEl, 'turn', 'data-turn', String(turnNum));
            const turnHeaderLabel = turnNum === 0 ? '开场遭追袭' : `第 ${turnNum} 回合`;
            groupEl.appendChild(createEl('div', 'nc-battle-log-turn nc-num', turnHeaderLabel));

            const listEl = createEl('ul', 'nc-battle-log-list');
            for (let j = 0; j < bucket.length; j += 1) {
              const entry = bucket[j]!;
              const itemEl = createEl('li', 'nc-battle-log-item');
              const badgeEl = createEl(
                'span',
                `nc-battle-log-badge nc-battle-log-badge--${entry.badgeTone}`,
                entry.badgeTag,
              );
              const textEl = createEl('span', 'nc-battle-log-text', entry.text);
              itemEl.appendChild(badgeEl);
              itemEl.appendChild(textEl);
              listEl.appendChild(itemEl);
            }
            groupEl.appendChild(listEl);
            groupNodes.push(groupEl);
          }
          battleLogBody.replaceChildren(...groupNodes);
        }
      }
    }

    // Mutually exclusive with skill, target inspector, party affix & relic popovers
    if (inspectedSkillSlot !== null || !skillPopover.hidden) {
      closeSkillPopover();
    }
    if (isTargetInspectorOpen() || !targetPopover.hidden) {
      closeTargetPopover();
    }
    if (inspectedPartySlot !== null || !partyAffixPopover.hidden) {
      closePartyAffixPopover();
    }
    if (isPactPopoverOpen() || !pactPopover.hidden) {
      closePactPopover();
    }
    if (
      pinnedRelicId !== null ||
      hoveredRelicId !== null ||
      pinnedSynergyTag !== null ||
      hoveredSynergyTag !== null ||
      pinnedDownsideLedger ||
      hoveredDownsideLedger ||
      !relicPopover.hidden
    ) {
      pinnedRelicId = null;
      hoveredRelicId = null;
      pinnedSynergyTag = null;
      hoveredSynergyTag = null;
      pinnedDownsideLedger = false;
      hoveredDownsideLedger = false;
      syncRelicPopover();
    }

    if (battleLogDrawer.hidden) {
      battleLogDrawer.hidden = false;
      setElementClass(root, 'nc-hud--log-open', true);
    }
    syncBattleLogButtonState();
  }

  function toggleBattleLogDrawer(): void {
    if (!canToggleBattleLog()) {
      closeBattleLogDrawer();
      return;
    }
    battleLogOpen = !battleLogOpen;
    if (battleLogOpen) {
      if (mixerOpen) {
        setMixerOpen(false);
      }
      syncBattleLogDrawer();
    } else {
      closeBattleLogDrawer();
    }
  }

  let pactPopScrollCueRaf: number | null = null;
  let lastPactPopScrollCueState: TargetPopoverOverflowState = TARGET_POPOVER_NO_OVERFLOW;
  let lastPactPopTargetName = '';
  let pactPopGeomSh = 0;
  let pactPopGeomCh = 0;
  let pactPopGeomSt = 0;
  let pactPopGeomCacheValid = false;
  let pactPopGeomCacheRaf: number | null = null;

  function invalidatePactPopoverGeomCache(): void {
    pactPopGeomCacheValid = false;
    if (pactPopGeomCacheRaf !== null) {
      const caf = globalThis.cancelAnimationFrame;
      if (typeof caf === 'function') {
        runBestEffort(() => caf(pactPopGeomCacheRaf!));
      }
      pactPopGeomCacheRaf = null;
    }
  }

  function schedulePactPopoverGeomCacheInvalidate(): void {
    if (pactPopGeomCacheRaf !== null) {
      return;
    }
    const raf = globalThis.requestAnimationFrame;
    if (typeof raf !== 'function') {
      pactPopGeomCacheValid = false;
      return;
    }
    let completedSync = false;
    try {
      const id = raf(() => {
        completedSync = true;
        pactPopGeomCacheRaf = null;
        pactPopGeomCacheValid = false;
      });
      if (!completedSync) {
        pactPopGeomCacheRaf = id;
      }
    } catch {
      pactPopGeomCacheRaf = null;
      pactPopGeomCacheValid = false;
    }
  }

  function cancelPactPopoverScrollCueRaf(): void {
    if (pactPopScrollCueRaf !== null) {
      const caf = globalThis.cancelAnimationFrame;
      if (typeof caf === 'function') {
        runBestEffort(() => caf(pactPopScrollCueRaf!));
      }
      pactPopScrollCueRaf = null;
    }
  }

  function applyPactPopoverScrollCue(next: TargetPopoverOverflowState): void {
    if (lastPactPopScrollCueState === next) {
      return;
    }
    lastPactPopScrollCueState = next;
    const nextHidden = next === TARGET_POPOVER_NO_OVERFLOW;
    const nextReached = next === TARGET_POPOVER_AT_BOTTOM;
    if (pactPopScrollCue.hidden !== nextHidden) {
      pactPopScrollCue.hidden = nextHidden;
    }
    setElementClass(pactPopScrollCue, 'nc-pact-pop-scroll-cue--reached', nextReached);
  }

  function resetPactPopoverScrollCue(): void {
    applyPactPopoverScrollCue(TARGET_POPOVER_NO_OVERFLOW);
  }

  function measurePactPopoverOverflow(): TargetPopoverOverflowState {
    let sh = 0;
    let ch = 0;
    let st = 0;
    try {
      sh = Number((pactPopover as { readonly scrollHeight?: unknown }).scrollHeight);
      ch = Number((pactPopover as { readonly clientHeight?: unknown }).clientHeight);
      st = Number((pactPopover as { readonly scrollTop?: unknown }).scrollTop);
    } catch {
      return TARGET_POPOVER_NO_OVERFLOW;
    }
    return computeTargetPopoverOverflowState(sh, ch, st);
  }

  function syncPactPopoverScrollCue(): void {
    if (destroyed || pactPopover.hidden) {
      resetPactPopoverScrollCue();
      return;
    }
    applyPactPopoverScrollCue(measurePactPopoverOverflow());
  }

  function schedulePactPopoverScrollCue(): void {
    cancelPactPopoverScrollCueRaf();
    if (destroyed || pactPopover.hidden) {
      resetPactPopoverScrollCue();
      return;
    }
    const raf = globalThis.requestAnimationFrame;
    if (typeof raf !== 'function') {
      syncPactPopoverScrollCue();
      return;
    }
    let completedSync = false;
    try {
      const rafId = raf(() => {
        completedSync = true;
        pactPopScrollCueRaf = null;
        syncPactPopoverScrollCue();
      });
      if (!completedSync) {
        pactPopScrollCueRaf = rafId;
      }
    } catch {
      pactPopScrollCueRaf = null;
      syncPactPopoverScrollCue();
    }
  }

  const onPactPopoverScroll = (): void => {
    if (destroyed) {
      return;
    }
    invalidatePactPopoverGeomCache();
    syncPactPopoverScrollCue();
  };

  function resetPactPopoverScrollTopSafe(): void {
    try {
      (pactPopover as { scrollTop: number }).scrollTop = 0;
    } catch {
      // Ignore read-only scrollTop stubs in headless tests.
    }
  }

  function clearPactPopoverHoverCloseTimer(): void {
    if (pactPopoverHoverCloseTimer !== null) {
      globalThis.clearTimeout(pactPopoverHoverCloseTimer);
      pactPopoverHoverCloseTimer = null;
    }
  }

  function isPactPopoverOpen(): boolean {
    return pactPopoverHovered || pactPopoverFocused || pactPopoverPinned;
  }

  function canShowPactPopover(): boolean {
    return (
      lastIsBattlePhase &&
      currentBattleHudAlpha >= 1 &&
      !bindingBar.hidden &&
      bindingBar.style.pointerEvents !== 'none' &&
      isSafeHudRecord(currentInspectedBattle) &&
      isSafeHudRecord(safeHudProp<unknown>(currentInspectedBattle, 'binding', null))
    );
  }

  function closePactPopover(purgeDom = false): void {
    clearPactPopoverHoverCloseTimer();
    cancelPactPopoverScrollCueRaf();
    invalidatePactPopoverGeomCache();
    resetPactPopoverScrollTopSafe();
    resetPactPopoverScrollCue();
    pactPopoverHovered = false;
    pactPopoverFocused = false;
    pactPopoverPinned = false;
    lastPactPopTargetName = '';
    lastPactMemoBindingRef = null;
    factorBonusChip.setAttribute?.('aria-expanded', 'false');
    if (!pactPopover.hidden) {
      pactPopover.hidden = true;
      setElementClass(root, 'nc-hud--pact-open', false);
    }
    if ((purgeDom || pactPopoverPrevBattleDom) && (pactPopoverHasDom || lastPactPopoverKey !== '')) {
      lastPactPopoverKey = '';
      pactPopoverHasDom = false;
      pactPopoverPrevBattleDom = false;
      // R69-B9K ([R165-4]): Purge stale prior-battle header & body DOM on battle exit / outro / destroy
      pactPopTitle.textContent = '';
      pactPopChance.textContent = '';
      pactPopAttempts.hidden = true;
      pactPopAttempts.textContent = '';
      pactPopBody.replaceChildren();
    }
  }

  function syncPactPopover(): void {
    if (!isPactPopoverOpen() || !canShowPactPopover()) {
      closePactPopover();
      return;
    }
    const battle = currentInspectedBattle;
    const rawBindingVal = isSafeHudRecord(battle) ? safeHudProp<unknown>(battle, 'binding', null) : null;
    const binding = isSafeHudRecord(rawBindingVal)
      ? (rawBindingVal as unknown as NonNullable<BattleView['binding']>)
      : null;
    if (binding === null) {
      closePactPopover();
      return;
    }
    const battleEnrage = safeHudProp<number | undefined>(battle, 'enemyEnrageStacks', undefined);
    if (
      !pactPopover.hidden &&
      lastPactPopoverKey !== '' &&
      lastPactMemoBindingRef === binding &&
      lastPactMemoActiveAllyAlive === lastPactActiveAllyAlive &&
      lastPactMemoIsPartyFull === lastPactIsPartyFull &&
      lastPactMemoHasInteractiveActions === lastPactHasInteractiveActions &&
      Object.is(lastPactMemoBattleEnrage, battleEnrage)
    ) {
      return;
    }

    const rawTargetName = safeHudProp<unknown>(binding, 'targetName', undefined);
    const trimmedTargetName = typeof rawTargetName === 'string' ? rawTargetName.trim() : '';
    const safeTargetName = trimmedTargetName.length > 0 ? trimmedTargetName : '未知目标';
    const chance = clampPct(safeInt(safeHudProp<number>(binding, 'chancePct', 0), 0));
    const rawAttemptsRem = safeHudProp<unknown>(binding, 'attemptsRemaining', undefined);
    const rawMaxAttempts = safeHudProp<unknown>(binding, 'maxAttempts', undefined);
    const hasRem = typeof rawAttemptsRem === 'number' && Number.isFinite(rawAttemptsRem);
    const hasMax =
      typeof rawMaxAttempts === 'number' &&
      Number.isFinite(rawMaxAttempts) &&
      rawMaxAttempts > 0;
    const safeRem = hasRem ? safeInt(rawAttemptsRem, 0) : null;
    const safeMax = hasRem && hasMax ? safeInt(rawMaxAttempts, 1) : null;
    const attemptsExhausted = safeRem !== null && safeRem <= 0;
    const conditionMet = safeHudProp<unknown>(binding, 'conditionMet', false) === true;
    const canPactNow = lastPactActiveAllyAlive && conditionMet && !attemptsExhausted;

    const rawCondLabelVal = safeHudProp<unknown>(binding, 'bondConditionLabel', undefined);
    const rawCondLabel = typeof rawCondLabelVal === 'string' ? rawCondLabelVal.trim() : '';
    const rawCondProgressVal = safeHudProp<unknown>(binding, 'bondConditionProgress', undefined);
    const rawCondProgress =
      typeof rawCondProgressVal === 'string' ? rawCondProgressVal.trim() : '';
    const progressSuffix =
      rawCondProgress.length > 0 && !hasEmbeddedBondProgress(rawCondLabel, rawCondProgress)
        ? `（${rawCondProgress}）`
        : '';

    let statusText: string;
    let statusLocked = false;
    if (attemptsExhausted) {
      statusLocked = true;
      statusText =
        safeMax !== null
          ? `✕ 本战结契次数已耗尽（${safeRem}/${safeMax}）`
          : '✕ 本战结契次数已耗尽';
    } else if (!lastPactActiveAllyAlive) {
      statusLocked = true;
      statusText = '✕ 主战已倒下，请先按 [1]/[2]/[3] 切换存活夜兽再尝试结契';
    } else if (!conditionMet) {
      statusLocked = true;
      const condDesc = rawCondLabel.length > 0 ? rawCondLabel : '请先达成目标结契条件';
      statusText = `✕ 未满足结契条件：${condDesc}${progressSuffix}`;
    } else if (rawCondLabel.length > 0) {
      statusText = `✓ 结契条件已达成：${rawCondLabel}${progressSuffix}`;
    } else {
      statusText = '✓ 可立即按 [P] 尝试结契';
    }

    const rawBreakdownVal = safeHudProp<unknown>(binding, 'breakdown', null);
    const breakdown = isSafeHudRecord(rawBreakdownVal) ? rawBreakdownVal : null;
    const rawBasePct = breakdown !== null ? safeHudProp<unknown>(breakdown, 'basePct', undefined) : undefined;
    const basePct =
      typeof rawBasePct === 'number' && Number.isFinite(rawBasePct)
        ? safeInt(rawBasePct, 0)
        : null;
    const rawWeakBonus =
      breakdown !== null ? safeHudProp<unknown>(breakdown, 'weaknessBonusPct', undefined) : undefined;
    const weakBonus =
      typeof rawWeakBonus === 'number' && Number.isFinite(rawWeakBonus)
        ? safeSignedInt(rawWeakBonus, 0)
        : 0;
    const rawSameClanCount =
      breakdown !== null ? safeHudProp<unknown>(breakdown, 'sameClanCount', undefined) : undefined;
    const sameClanCount =
      typeof rawSameClanCount === 'number' && Number.isFinite(rawSameClanCount)
        ? safeInt(rawSameClanCount, 0)
        : 0;
    const rawSameClanBonus =
      breakdown !== null ? safeHudProp<unknown>(breakdown, 'sameClanBonusPct', undefined) : undefined;
    const sameClanBonus =
      typeof rawSameClanBonus === 'number' && Number.isFinite(rawSameClanBonus)
        ? safeSignedInt(rawSameClanBonus, 0)
        : 0;
    const rawHostilityPenalty =
      breakdown !== null ? safeHudProp<unknown>(breakdown, 'hostilityPenaltyPct', undefined) : undefined;
    const hostilityPenalty =
      typeof rawHostilityPenalty === 'number' && Number.isFinite(rawHostilityPenalty)
        ? Math.abs(safeSignedInt(rawHostilityPenalty, 0))
        : 0;
    const rawFloorH =
      breakdown !== null ? safeHudProp<unknown>(breakdown, 'floorHostility', undefined) : undefined;
    const safeFloorH =
      typeof rawFloorH === 'number' && Number.isFinite(rawFloorH)
        ? safeInt(rawFloorH, 0)
        : null;
    const rawTargetH =
      breakdown !== null ? safeHudProp<unknown>(breakdown, 'targetHostility', undefined) : undefined;
    const safeTargetH =
      typeof rawTargetH === 'number' && Number.isFinite(rawTargetH)
        ? safeInt(rawTargetH, 0)
        : null;
    const rawEnrage = battleEnrage ?? safeHudProp<unknown>(binding, 'enrageStacks', undefined);
    const safeEnrage =
      typeof rawEnrage === 'number' && Number.isFinite(rawEnrage)
        ? safeInt(rawEnrage, 0)
        : 0;
    const rawBonusPct =
      breakdown !== null ? safeHudProp<unknown>(breakdown, 'relicAffixBonusPct', undefined) : undefined;
    const bonusPct =
      typeof rawBonusPct === 'number' && Number.isFinite(rawBonusPct)
        ? safeSignedInt(rawBonusPct, 0)
        : 0;
    const rawBonusDetails =
      breakdown !== null
        ? safeHudProp<unknown>(breakdown, 'relicAffixBonusDetails', undefined)
        : undefined;
    const bonusDetails: string[] = [];
    if (safeIsArray(rawBonusDetails)) {
      const bonusLimit = safeBoundedLength(rawBonusDetails, MAX_HUD_BONUS_DETAILS);
      for (let i = 0; i < bonusLimit; i += 1) {
        if (!safeHudHasIndex(rawBonusDetails, i)) {
          continue;
        }
        const d = safeHudProp<unknown>(rawBonusDetails, String(i), undefined);
        if (typeof d === 'string') {
          const trimmed = d.trim();
          if (trimmed.length > 0) {
            bonusDetails.push(trimmed);
          }
        }
      }
    }
    const rawHintVal = safeHudProp<unknown>(binding, 'pactSetupHint', undefined);
    const rawHint = typeof rawHintVal === 'string' ? rawHintVal.trim() : '';
    const showShiftPNote = lastPactHasInteractiveActions && lastPactIsPartyFull && canPactNow;

    const hasBreakdown = breakdown != null;
    const nextKey =
      `${safeTargetName}\u0000${chance}\u0000${safeRem ?? ''}/${safeMax ?? ''}\u0000${statusLocked ? 1 : 0}\u0000${statusText}\u0000` +
      `${hasBreakdown ? 1 : 0}|${basePct ?? ''}|${weakBonus}|${sameClanCount}|${sameClanBonus}|${hostilityPenalty}|${safeTargetH ?? ''}|${safeFloorH ?? ''}|${safeEnrage}|${bonusPct}\u0000` +
      `${bonusDetails.join('|')}\u0000${rawHint}\u0000${showShiftPNote ? 1 : 0}`;

    const wasPactPopHidden = pactPopover.hidden;
    const pactContentChanged = lastPactPopoverKey !== nextKey;
    const pactTargetChanged = lastPactPopTargetName !== safeTargetName;

    if (pactContentChanged) {
      lastPactPopoverKey = nextKey;
      pactPopoverHasDom = true;
      pactPopoverPrevBattleDom = false;
      pactPopTitle.textContent = `✦ 结契预判 · ${safeTargetName}`;
      pactPopChance.textContent = `${chance}%`;
      if (safeRem !== null && safeMax !== null) {
        pactPopAttempts.hidden = false;
        pactPopAttempts.textContent = `余 ${safeRem}/${safeMax} 次`;
      } else {
        pactPopAttempts.hidden = true;
        pactPopAttempts.textContent = '';
      }

      const bodyNodes: HTMLElement[] = [];
      const statusRow = createEl(
        'div',
        statusLocked ? 'nc-pact-pop-status nc-pact-pop-status--locked' : 'nc-pact-pop-status',
        statusText,
      );
      bodyNodes.push(statusRow);

      if (hasBreakdown) {
        const factorsWrap = createEl('div', 'nc-pact-pop-factors nc-num');
        if (basePct !== null) {
          factorsWrap.appendChild(createEl('span', 'nc-pact-pop-chip', `基础 ${basePct}%`));
        }
        const weakSigned = weakBonus >= 0 ? `+${weakBonus}` : String(weakBonus);
        factorsWrap.appendChild(
          createEl(
            'span',
            weakBonus > 0 ? 'nc-pact-pop-chip nc-pact-pop-chip--pos' : 'nc-pact-pop-chip',
            `虚弱 ${weakSigned}%`,
          ),
        );
        const clanSigned = sameClanBonus >= 0 ? `+${sameClanBonus}` : String(sameClanBonus);
        factorsWrap.appendChild(
          createEl(
            'span',
            sameClanBonus > 0 ? 'nc-pact-pop-chip nc-pact-pop-chip--pos' : 'nc-pact-pop-chip',
            `同族×${sameClanCount} ${clanSigned}%`,
          ),
        );
        factorsWrap.appendChild(
          createEl(
            'span',
            hostilityPenalty > 0 ? 'nc-pact-pop-chip nc-pact-pop-chip--neg' : 'nc-pact-pop-chip',
            `敌意 -${hostilityPenalty}%`,
          ),
        );
        if (bonusPct !== 0) {
          const signedBonus = bonusPct > 0 ? `+${bonusPct}` : String(bonusPct);
          // R69-B8T R2 (@mon-core [R141-Play-1][P2] + [R143 P2-1]): Distinguish -50% lower clamp （触底） vs +50% upper clamp （封顶） matching combat.ts ±5000 bp
          const bonusCapSuffix =
            bonusPct <= -50 ? '（触底）' : bonusPct >= 50 ? '（封顶）' : '';
          factorsWrap.appendChild(
            createEl(
              'span',
              bonusPct > 0 ? 'nc-pact-pop-chip nc-pact-pop-chip--pos' : 'nc-pact-pop-chip nc-pact-pop-chip--neg',
              `契修 ${signedBonus}%${bonusCapSuffix}`,
            ),
          );
        }
        // R69-B8T R2 (@mon-core [R141-Play-1][P2] + [R143 P2-1]): Exact half-percent math (HOSTILITY_PENALTY_BP=50 -> -0.5%/pt) so odd hostility (e.g. 95.5% -> 95%) accurately shows 保底 5% / 上限 95%
        const rawHalfPct =
          basePct !== null
            ? safeTargetH !== null && safeFloorH !== null
              ? (basePct + weakBonus + sameClanBonus + bonusPct) * 2 - (safeTargetH + safeFloorH)
              : (basePct + weakBonus + sameClanBonus - hostilityPenalty + bonusPct) * 2
            : null;
        if (chance <= 5 && rawHalfPct !== null && rawHalfPct < 10) {
          factorsWrap.appendChild(
            createEl('span', 'nc-pact-pop-chip nc-pact-pop-chip--cap', '保底 5%'),
          );
        } else if (chance >= 95 && rawHalfPct !== null && rawHalfPct > 190) {
          factorsWrap.appendChild(
            createEl('span', 'nc-pact-pop-chip nc-pact-pop-chip--cap', '上限 95%'),
          );
        }
        bodyNodes.push(factorsWrap);
      }

      const detailParts: string[] = [];
      // R69-B8S (@mon-core [R140-Play-1]): Include compact conversion note （每2点-1%） matching combat.ts HOSTILITY_PENALTY_BP=50 without triggering 720p line-wrap
      if (safeTargetH !== null && safeFloorH !== null) {
        detailParts.push(`敌意来源：单体 ${safeTargetH} + 本层 ${safeFloorH}（每2点-1%）`);
      } else if (safeTargetH !== null) {
        detailParts.push(`敌意来源：单体 ${safeTargetH}（每2点-1%）`);
      } else if (safeFloorH !== null) {
        detailParts.push(`敌意来源：本层 ${safeFloorH}（每2点-1%）`);
      }
      // R69-B9O (Core [R168-Play-2]): Clarify relic battle-start hostility lives inside targetHostility (not floorHostility)
      if (safeTargetH !== null && safeTargetH > 0) {
        detailParts.push('单体含初始/遗物/激怒');
      }
      if (safeEnrage > 0) {
        detailParts.push(`激怒×${safeEnrage}`);
      }
      if (bonusDetails.length > 0) {
        detailParts.push(`契修（遗物/词条）：${bonusDetails.join('、')}`);
      } else if (bonusPct !== 0) {
        const signedBonusText = bonusPct > 0 ? `+${bonusPct}` : String(bonusPct);
        detailParts.push(`契修（遗物/词条结契修正）：${signedBonusText}%`);
      }
      if (detailParts.length > 0) {
        bodyNodes.push(createEl('div', 'nc-pact-pop-detail nc-num', detailParts.join(' · ')));
      }

      if (rawHint.length > 0) {
        bodyNodes.push(createEl('div', 'nc-pact-pop-hint nc-num', `◇ ${rawHint}`));
      }
      if (showShiftPNote && !rawHint.includes('Shift+P')) {
        bodyNodes.push(
          createEl('div', 'nc-pact-pop-detail nc-num', '◇ 满编按 [Shift+P] 跳过换位直接仅入谱'),
        );
      }

      pactPopBody.replaceChildren(...bodyNodes);
    }

    // 6-way bidirectional mutual exclusion with all other HUD popovers/drawers
    if (inspectedSkillSlot !== null || !skillPopover.hidden) {
      closeSkillPopover();
    }
    if (isTargetInspectorOpen() || !targetPopover.hidden) {
      closeTargetPopover();
    }
    if (battleLogOpen || !battleLogDrawer.hidden) {
      closeBattleLogDrawer();
    }
    if (inspectedPartySlot !== null || !partyAffixPopover.hidden) {
      closePartyAffixPopover();
    }
    if (
      pinnedRelicId !== null ||
      hoveredRelicId !== null ||
      pinnedSynergyTag !== null ||
      hoveredSynergyTag !== null ||
      pinnedDownsideLedger ||
      hoveredDownsideLedger ||
      !relicPopover.hidden
    ) {
      pinnedRelicId = null;
      hoveredRelicId = null;
      pinnedSynergyTag = null;
      hoveredSynergyTag = null;
      pinnedDownsideLedger = false;
      hoveredDownsideLedger = false;
      syncRelicPopover();
    }

    if (wasPactPopHidden) {
      pactPopover.hidden = false;
      setElementClass(root, 'nc-hud--pact-open', true);
    }
    if (wasPactPopHidden || pactTargetChanged) {
      lastPactPopTargetName = safeTargetName;
      invalidatePactPopoverGeomCache();
      resetPactPopoverScrollTopSafe();
    } else if (pactContentChanged) {
      invalidatePactPopoverGeomCache();
    }
    if (wasPactPopHidden || pactContentChanged || pactTargetChanged) {
      schedulePactPopoverScrollCue();
    }
    if (!factorBonusChip.hidden) {
      factorBonusChip.setAttribute?.('aria-expanded', 'true');
    }
    lastPactMemoBindingRef = binding;
    lastPactMemoActiveAllyAlive = lastPactActiveAllyAlive;
    lastPactMemoIsPartyFull = lastPactIsPartyFull;
    lastPactMemoHasInteractiveActions = lastPactHasInteractiveActions;
    lastPactMemoBattleEnrage = battleEnrage;
  }

  bindingBar.appendChild(skillPopover);
  bindingBar.appendChild(targetPopover);
  bindingBar.appendChild(battleLogDrawer);
  bindingBar.appendChild(pactPopover);
  bindingBar.appendChild(bindingTop);
  bindingBar.appendChild(bindingTrack);
  bindingBar.appendChild(bindingBottom);
  bindingBar.appendChild(pactHintStrip);
  bindingBar.appendChild(battleActions);

  // =========================================================================
  // 4. Bottom Region: Binding Bar stacked cleanly above 3-Slot Party + Relic Dock
  // =========================================================================
  const bottomRegion = createEl('div', 'nc-bottom-region');
  bottomRegion.appendChild(bindingBar);

  const bottomDock = createEl('div', 'nc-bottom-dock');

  const partyStrip = createEl('section', 'nc-party-strip');
  partyStrip.setAttribute('aria-label', '队伍栏');

  // Lightweight hover/focus Party Affix Popover anchored cleanly above the party strip
  const partyAffixPopover = createEl('div', 'nc-party-affix-popover nc-panel-frame');
  partyAffixPopover.setAttribute('role', 'tooltip');
  partyAffixPopover.tabIndex = 0;
  partyAffixPopover.hidden = true;
  const partyAffixPopHead = createEl('div', 'nc-party-affix-pop-head');
  const partyAffixPopTitle = createEl('strong', 'nc-party-affix-pop-title', '');
  const partyAffixPopMeta = createEl('span', 'nc-party-affix-pop-meta');
  const partyAffixPopCount = createEl('span', 'nc-party-affix-pop-count nc-num', '');
  const partyAffixPinBtn = createEl('button', 'nc-party-affix-pin-btn', '钉住');
  partyAffixPinBtn.type = 'button';
  partyAffixPinBtn.setAttribute('aria-pressed', 'false');
  partyAffixPinBtn.setAttribute('aria-label', '钉住或取消钉住队伍详卡');
  partyAffixPinBtn.title = '点击钉住详卡（或右键队伍卡），便于保持展开与滚动阅读';
  partyAffixPopMeta.appendChild(partyAffixPopCount);
  partyAffixPopMeta.appendChild(partyAffixPinBtn);
  partyAffixPopHead.appendChild(partyAffixPopTitle);
  partyAffixPopHead.appendChild(partyAffixPopMeta);
  const partyAffixPopList = createEl('div', 'nc-party-affix-pop-list');
  partyAffixPopover.appendChild(partyAffixPopHead);
  partyAffixPopover.appendChild(partyAffixPopList);
  partyStrip.appendChild(partyAffixPopover);

  const partySlots: PartySlotRefs[] = [];
  for (let i = 0; i < PARTY_SLOT_COUNT; i++) {
    const slot = buildPartySlot(i, (idx) => {
      if (destroyed) {
        return;
      }
      blurSafe(slot.button);
      if (pinnedPartySlot !== null) {
        closePartyAffixPopover();
      }
      callHudHandler(handlers, 'onSelectPartySlot', idx);
    });
    partySlots.push(slot);
    partyStrip.appendChild(slot.wrap);
  }

  interface PartyAffixAnchorMeasurement {
    readonly anchorKey: string;
    readonly left: string;
    readonly anchorChanged: boolean;
  }

  function hasValidPartyAffixes(unit: UnitView | undefined): boolean {
    if (!isSafeHudRecord(unit)) {
      return false;
    }
    const affixes = safeHudProp<unknown>(unit, 'affixes', null);
    if (!safeIsArray(affixes)) {
      return false;
    }
    const limit = safeBoundedLength(affixes, MAX_HUD_UNIT_AFFIXES);
    for (let i = 0; i < limit; i += 1) {
      if (safeHudHasIndex(affixes, i) && safeHudProp<unknown>(affixes, String(i), null) != null) {
        return true;
      }
    }
    return false;
  }

  function canInspectPartySlot(
    unit: UnitView | undefined,
    isBattlePhase: boolean,
    alphaReady: boolean,
  ): boolean {
    if (!isSafeHudRecord(unit)) {
      return false;
    }
    if (hasValidPartyAffixes(unit)) {
      return true;
    }
    if (!isBattlePhase || !alphaReady || safeInt(safeHudProp<number>(unit, 'hp', 0), 0) <= 0) {
      return false;
    }
    const hasForecast =
      !Boolean(safeHudProp<unknown>(unit, 'isActive', false)) &&
      isSafeHudRecord(safeHudProp<unknown>(unit, 'switchForecast', null));
    const hasEot = isSafeHudRecord(safeHudProp<unknown>(unit, 'eotWarning', null));
    return hasForecast || hasEot;
  }

  function measurePartyAffixAnchor(
    slotIdx: number,
    isBattleDocked: boolean,
    forceMeasure = false,
  ): PartyAffixAnchorMeasurement {
    const viewportW =
      typeof window !== 'undefined' && Number.isFinite(window.innerWidth) && window.innerWidth > 0
        ? Math.round(window.innerWidth)
        : 1280;
    const shouldAnchor = viewportW > 960 && !isBattleDocked;
    const anchorKey = shouldAnchor ? `${slotIdx}@${viewportW}` : 'docked';
    const anchorChanged = forceMeasure || lastPartyAffixAnchorKey !== anchorKey;
    const left = anchorChanged
      ? shouldAnchor
        ? computePartyAffixPopoverLeft(slotIdx, partySlots[slotIdx]?.wrap, partyStrip)
        : ''
      : lastPartyAffixPopLeft;
    return { anchorKey, left, anchorChanged };
  }

  function applyBattleCadenceLocked(
    locked: boolean,
    sweepParity?: BattleCadenceSweepParity,
  ): void {
    const nextLocked = locked === true;
    if (!nextLocked) {
      if (!lastBattleCadenceLocked) {
        return;
      }
      lastBattleCadenceLocked = false;
      lastBattleCadenceSweepParity = 'a';
      try {
        setElementClass(battleActions, 'is-cadence-locked', false);
      } catch {
        // Guard frozen or throwing classList/className stubs so unlock/destroy never aborts
      }
      try {
        setElementClass(battleActions, 'is-cadence-locked--alt', false);
      } catch {
        // Guard frozen or throwing classList/className stubs so unlock/destroy never aborts
      }
      try {
        const ds = battleActions.dataset;
        if (ds != null && typeof ds === 'object') {
          delete ds.cadenceLocked;
          delete ds.cadenceSweep;
        }
      } catch {
        // Guard frozen or read-only dataset stubs
      }
      try {
        if (typeof battleActions.removeAttribute === 'function') {
          battleActions.removeAttribute('data-cadence-locked');
          battleActions.removeAttribute('data-cadence-sweep');
        }
      } catch {
        // Guard throwing removeAttribute stubs
      }
      return;
    }

    const nextParity: BattleCadenceSweepParity =
      sweepParity === 'b' ? 'b' : sweepParity === 'a' ? 'a' : lastBattleCadenceSweepParity;
    if (lastBattleCadenceLocked && lastBattleCadenceSweepParity === nextParity) {
      return;
    }
    const wasLocked = lastBattleCadenceLocked;
    const parityChanged = !wasLocked || lastBattleCadenceSweepParity !== nextParity;
    lastBattleCadenceLocked = true;
    lastBattleCadenceSweepParity = nextParity;

    if (!wasLocked) {
      try {
        setElementClass(battleActions, 'is-cadence-locked', true);
      } catch {
        // Guard frozen or throwing classList/className stubs
      }
      try {
        const ds = battleActions.dataset;
        if (ds != null && typeof ds === 'object') {
          ds.cadenceLocked = 'true';
        }
      } catch {
        // Guard frozen or read-only dataset stubs
      }
      try {
        if (typeof battleActions.setAttribute === 'function') {
          battleActions.setAttribute('data-cadence-locked', 'true');
        }
      } catch {
        // Guard throwing setAttribute stubs
      }
    }

    if (parityChanged) {
      try {
        setElementClass(battleActions, 'is-cadence-locked--alt', nextParity === 'b');
      } catch {
        // Guard frozen or throwing classList/className stubs
      }
      try {
        const ds = battleActions.dataset;
        if (ds != null && typeof ds === 'object') {
          ds.cadenceSweep = nextParity;
        }
      } catch {
        // Guard frozen or read-only dataset stubs
      }
      try {
        if (typeof battleActions.setAttribute === 'function') {
          battleActions.setAttribute('data-cadence-sweep', nextParity);
        }
      } catch {
        // Guard throwing setAttribute stubs
      }
    }
  }

  function applyBattleEntranceSkipHint(visible: boolean, isBoss = false): void {
    const nextVisible = visible === true;
    const nextBoss = nextVisible && isBoss === true;
    if (!nextVisible) {
      if (!lastEntranceSkipHintVisible) {
        return;
      }
      lastEntranceSkipHintVisible = false;
      lastEntranceSkipHintBoss = false;
      try {
        entranceSkipHintBtn.hidden = true;
      } catch {
        // Guard throwing hidden stubs so teardown never aborts
      }
      try {
        setElementClass(root, 'nc-hud--entrance-skip-open', false);
      } catch {
        // Guard throwing root classList/className stubs
      }
      try {
        setElementClass(entranceSkipHintBtn, 'nc-entrance-skip-hint--boss', false);
      } catch {
        // Guard throwing classList/className stubs
      }
      try {
        const ds = entranceSkipHintBtn.dataset;
        if (ds != null && typeof ds === 'object') {
          delete ds.entranceSkipHint;
          delete ds.entranceBoss;
        }
      } catch {
        // Guard frozen or read-only dataset stubs
      }
      try {
        if (typeof entranceSkipHintBtn.removeAttribute === 'function') {
          entranceSkipHintBtn.removeAttribute('data-entrance-skip-hint');
          entranceSkipHintBtn.removeAttribute('data-entrance-boss');
        }
      } catch {
        // Guard throwing removeAttribute stubs
      }
      return;
    }

    if (lastEntranceSkipHintVisible && lastEntranceSkipHintBoss === nextBoss) {
      return;
    }
    const wasVisible = lastEntranceSkipHintVisible;
    const bossChanged = !wasVisible || lastEntranceSkipHintBoss !== nextBoss;
    lastEntranceSkipHintVisible = true;
    lastEntranceSkipHintBoss = nextBoss;

    if (!wasVisible) {
      try {
        entranceSkipHintBtn.hidden = false;
      } catch {
        // Guard throwing hidden stubs
      }
      try {
        setElementClass(root, 'nc-hud--entrance-skip-open', true);
      } catch {
        // Guard throwing root classList/className stubs
      }
      try {
        const ds = entranceSkipHintBtn.dataset;
        if (ds != null && typeof ds === 'object') {
          ds.entranceSkipHint = 'visible';
        }
      } catch {
        // Guard frozen or read-only dataset stubs
      }
      try {
        if (typeof entranceSkipHintBtn.setAttribute === 'function') {
          entranceSkipHintBtn.setAttribute('data-entrance-skip-hint', 'visible');
        }
      } catch {
        // Guard throwing setAttribute stubs
      }
    }

    if (bossChanged) {
      try {
        setElementClass(entranceSkipHintBtn, 'nc-entrance-skip-hint--boss', nextBoss);
      } catch {
        // Guard throwing classList/className stubs
      }
      try {
        const ds = entranceSkipHintBtn.dataset;
        if (ds != null && typeof ds === 'object') {
          if (nextBoss) {
            ds.entranceBoss = 'true';
          } else {
            delete ds.entranceBoss;
          }
        }
      } catch {
        // Guard frozen or read-only dataset stubs
      }
      try {
        if (nextBoss) {
          if (typeof entranceSkipHintBtn.setAttribute === 'function') {
            entranceSkipHintBtn.setAttribute('data-entrance-boss', 'true');
          }
        } else if (typeof entranceSkipHintBtn.removeAttribute === 'function') {
          entranceSkipHintBtn.removeAttribute('data-entrance-boss');
        }
      } catch {
        // Guard throwing attribute stubs
      }
    }
  }

  function syncInspectedPartySlotClass(activeIdx: number | null): void {
    const token = 'nc-party-slot--affix-inspected';
    for (let i = 0; i < partySlots.length; i += 1) {
      const wrap = partySlots[i]!.wrap;
      const shouldHave = activeIdx === i;
      const hasClass = hasElementClass(wrap, token);
      if (shouldHave !== hasClass) {
        setElementClass(wrap, token, shouldHave);
      }
    }
  }

  function clearPartyAffixHoverCloseTimer(): void {
    if (partyAffixHoverCloseTimer !== null) {
      globalThis.clearTimeout(partyAffixHoverCloseTimer);
      partyAffixHoverCloseTimer = null;
    }
  }

  function syncPartyAffixPinVisual(): void {
    const isPinned = pinnedPartySlot !== null && inspectedPartySlot === pinnedPartySlot;
    if (isPinned === lastPartyAffixPinnedVisual) {
      return;
    }
    lastPartyAffixPinnedVisual = isPinned;
    partyAffixPinBtn.textContent = isPinned ? '已钉住' : '钉住';
    partyAffixPinBtn.setAttribute('aria-pressed', isPinned ? 'true' : 'false');
    setElementClass(partyAffixPinBtn, 'nc-party-affix-pin-btn--active', isPinned);
    setElementClass(partyAffixPopover, 'nc-party-affix-popover--pinned', isPinned);
  }

  function closePartyAffixPopover(): void {
    clearPartyAffixHoverCloseTimer();
    inspectedPartySlot = null;
    pinnedPartySlot = null;
    syncPartyAffixPinVisual();
    lastPartyAffixMemoSlot = null;
    lastPartyAffixMemoUnitRef = null;
    syncInspectedPartySlotClass(null);
    lastPartyAffixAnchorKey = '';
    if (lastPartyAffixPopLeft !== '') {
      lastPartyAffixPopLeft = '';
      setCssCustomProperty(partyStrip, '--nc-party-pop-left', '');
    }
    if (!partyAffixPopover.hidden || lastPartyAffixPopoverKey !== '') {
      lastPartyAffixPopoverKey = '';
      partyAffixPopover.hidden = true;
      partyAffixPopList.replaceChildren();
      setElementClass(root, 'nc-hud--party-affix-open', false);
    }
  }

  function readSafeLastPartyUnit(slotIdx: number): UnitView | undefined {
    if (!safeIsArray(lastPartyUnits) || slotIdx < 0 || slotIdx >= PARTY_SLOT_COUNT) {
      return undefined;
    }
    if (!safeHudHasIndex(lastPartyUnits, slotIdx)) {
      return undefined;
    }
    const candidate = safeHudProp<unknown>(lastPartyUnits, String(slotIdx), undefined);
    return isSafeHudRecord(candidate) ? (candidate as unknown as UnitView) : undefined;
  }

  function syncPartyAffixPopover(premeasured?: PartyAffixAnchorMeasurement): void {
    if (inspectedPartySlot === null) {
      closePartyAffixPopover();
      return;
    }
    const unit = readSafeLastPartyUnit(inspectedPartySlot);
    if (!unit) {
      closePartyAffixPopover();
      return;
    }
    const alphaReady = currentBattleHudAlpha >= 1;
    if (
      !partyAffixPopover.hidden &&
      lastPartyAffixPopoverKey !== '' &&
      lastPartyAffixMemoSlot === inspectedPartySlot &&
      lastPartyAffixMemoUnitRef === unit &&
      lastPartyAffixMemoBattlePhase === lastIsPartyBattlePhase &&
      lastPartyAffixMemoAlphaReady === alphaReady
    ) {
      const fastAnchor =
        premeasured !== undefined
          ? premeasured
          : measurePartyAffixAnchor(inspectedPartySlot, !bindingBar.hidden);
      if (fastAnchor.anchorChanged) {
        lastPartyAffixAnchorKey = fastAnchor.anchorKey;
        if (lastPartyAffixPopLeft !== fastAnchor.left) {
          lastPartyAffixPopLeft = fastAnchor.left;
          setCssCustomProperty(partyStrip, '--nc-party-pop-left', fastAnchor.left);
        }
      }
      syncPartyAffixPinVisual();
      return;
    }
    const safeAffixes = getSafeUnitAffixes(safeHudProp<unknown>(unit, 'affixes', null));
    const isFainted = safeInt(safeHudProp<number>(unit, 'hp', 0), 0) <= 0;
    const unitIsActive = Boolean(safeHudProp<unknown>(unit, 'isActive', false));
    const showBattleTactical = lastIsPartyBattlePhase && alphaReady && !isFainted;

    const rawForecastVal =
      showBattleTactical && !unitIsActive
        ? safeHudProp<unknown>(unit, 'switchForecast', null)
        : null;
    const switchRow = isSafeHudRecord(rawForecastVal)
      ? buildPartySwitchForecastRow(rawForecastVal as unknown as UnitSwitchForecastView)
      : null;
    const rawEotVal = showBattleTactical ? safeHudProp<unknown>(unit, 'eotWarning', null) : null;
    const eotRow = isSafeHudRecord(rawEotVal)
      ? buildPartyEotWarningRow(rawEotVal as unknown as UnitEotWarningView)
      : null;

    const hasSwitchForecast = switchRow !== null;
    const hasEotWarning = eotRow !== null;
    const hasTacticalRows = hasSwitchForecast || hasEotWarning;

    if (safeAffixes.length === 0 && !hasTacticalRows) {
      closePartyAffixPopover();
      return;
    }

    // Phase 1 (Pure Reads): use caller's pre-write measurement when provided, otherwise measure
    // anchor geometry BEFORE any DOM writes so the browser never suffers Write -> Sync-Read reflow.
    const anchor =
      premeasured !== undefined
        ? premeasured
        : measurePartyAffixAnchor(inspectedPartySlot, !bindingBar.hidden);
    const nextAnchorKey = anchor.anchorKey;
    const anchorChanged = anchor.anchorChanged;
    const nextLeft = anchor.left;

    // Phase 2 (Batched Writes): apply popover content, visibility, slot highlight, and CSS var.
    const rawUnitId = safeHudProp<unknown>(unit, 'instanceId', '');
    const safeUnitId = typeof rawUnitId === 'string' ? rawUnitId : '';
    const rawUnitName = safeHudProp<unknown>(unit, 'name', '');
    const safeUnitName =
      typeof rawUnitName === 'string' && rawUnitName.trim().length > 0
        ? rawUnitName.trim()
        : `夜兽 ${inspectedPartySlot + 1}`;
    const nextPopKey =
      `${inspectedPartySlot}\u0000${safeUnitId}\u0000${safeUnitName}\u0000${isFainted ? 1 : 0}\u0000${unitIsActive ? 1 : 0}\u0000${lastIsPartyBattlePhase ? 1 : 0}\u0000${alphaReady ? 1 : 0}\u0000` +
      (switchRow !== null
        ? `sw:${switchRow.tone}\u001d${switchRow.tag}\u001d${switchRow.desc}`
        : '') +
      '\u0000' +
      (eotRow !== null ? `eot:${eotRow.tone}\u001d${eotRow.tag}\u001d${eotRow.desc}` : '') +
      '\u0000' +
      safeAffixes.map((a) => `${a.id}:${a.polarity}:${a.name}:${a.summary}`).join('|');

    if (lastPartyAffixPopoverKey !== nextPopKey) {
      lastPartyAffixPopoverKey = nextPopKey;
      partyAffixPopTitle.textContent = isFainted ? `${safeUnitName} · 已退场` : safeUnitName;
      if (safeAffixes.length > 0 && !hasTacticalRows) {
        partyAffixPopCount.textContent = `共 ${safeAffixes.length} 条词条`;
      } else if (safeAffixes.length > 0 && hasTacticalRows) {
        partyAffixPopCount.textContent = `战况 · 共 ${safeAffixes.length} 条词条`;
      } else if (hasSwitchForecast && hasEotWarning) {
        partyAffixPopCount.textContent =
          eotRow?.tone === 'positive' ? '换阵 · 回合末抵消' : '换阵 · 回合末预警';
      } else {
        partyAffixPopCount.textContent = hasSwitchForecast
          ? '换阵预判'
          : eotRow?.tone === 'positive'
            ? '回合末抵消'
            : '回合末预警';
      }

      const rows: HTMLDivElement[] = [];
      const appendTacticalRow = (spec: PartyPopoverTacticalRow): void => {
        const row = createEl(
          'div',
          `nc-party-affix-pop-row nc-party-affix-pop-row--${spec.tone}`,
        );
        row.dataset.section = spec.section;
        const tag = createEl(
          'span',
          `nc-party-affix-pop-tag nc-party-affix-pop-tag--${spec.tone}`,
          spec.tag,
        );
        const desc = createEl('span', 'nc-party-affix-pop-desc', spec.desc);
        row.appendChild(tag);
        row.appendChild(desc);
        rows.push(row);
      };

      if (switchRow !== null) {
        appendTacticalRow(switchRow);
      }
      if (eotRow !== null) {
        appendTacticalRow(eotRow);
      }
      for (let i = 0; i < safeAffixes.length; i += 1) {
        const a = safeAffixes[i]!;
        const row = createEl('div', `nc-party-affix-pop-row nc-party-affix-pop-row--${a.polarity}`);
        const tag = createEl(
          'span',
          `nc-party-affix-pop-tag nc-party-affix-pop-tag--${a.polarity}`,
          `${getSafeAffixPolarityGlyph(a.polarity)} ${a.name} · ${getSafeAffixPolarityLabel(a.polarity)}`,
        );
        const summaryText = typeof a.summary === 'string' ? a.summary.trim() : '';
        const desc = createEl('span', 'nc-party-affix-pop-desc', summaryText || a.name);
        row.appendChild(tag);
        row.appendChild(desc);
        rows.push(row);
      }
      partyAffixPopList.replaceChildren(...rows);
    }
    if (isTargetInspectorOpen() || !targetPopover.hidden) {
      closeTargetPopover();
    }
    if (battleLogOpen || !battleLogDrawer.hidden) {
      closeBattleLogDrawer();
    }
    if (isPactPopoverOpen() || !pactPopover.hidden) {
      closePactPopover();
    }
    if (inspectedSkillSlot !== null) {
      closeSkillPopover();
    }
    if (
      pinnedRelicId !== null ||
      hoveredRelicId !== null ||
      pinnedSynergyTag !== null ||
      hoveredSynergyTag !== null ||
      pinnedDownsideLedger ||
      hoveredDownsideLedger
    ) {
      pinnedRelicId = null;
      hoveredRelicId = null;
      pinnedSynergyTag = null;
      hoveredSynergyTag = null;
      pinnedDownsideLedger = false;
      hoveredDownsideLedger = false;
      syncRelicPopover();
    }
    if (partyAffixPopover.hidden) {
      partyAffixPopover.hidden = false;
      setElementClass(root, 'nc-hud--party-affix-open', true);
    }
    syncInspectedPartySlotClass(inspectedPartySlot);
    syncPartyAffixPinVisual();
    if (anchorChanged) {
      lastPartyAffixAnchorKey = nextAnchorKey;
      if (lastPartyAffixPopLeft !== nextLeft) {
        lastPartyAffixPopLeft = nextLeft;
        setCssCustomProperty(partyStrip, '--nc-party-pop-left', nextLeft);
      }
    }
    lastPartyAffixMemoSlot = inspectedPartySlot;
    lastPartyAffixMemoUnitRef = unit;
    lastPartyAffixMemoBattlePhase = lastIsPartyBattlePhase;
    lastPartyAffixMemoAlphaReady = alphaReady;
  }

  const relicPanel = createEl('section', 'nc-relic-panel nc-panel-frame');
  relicPanel.setAttribute('aria-label', EMPTY_RELIC_ARIA_LABEL);
  relicPanel.title = EMPTY_RELIC_TOOLTIP;

  const relicHeader = createEl('div', 'nc-relic-header');
  const relicTitle = createEl('span', 'nc-relic-title', '遗物栏');
  const relicDownsideBadge = createEl('button', 'nc-relic-downside-badge nc-num', '');
  relicDownsideBadge.type = 'button';
  relicDownsideBadge.hidden = true;
  relicDownsideBadge.setAttribute('aria-expanded', 'false');
  const relicCount = createEl('span', 'nc-relic-count nc-num', EMPTY_RELIC_COUNT_LABEL);
  const synergyOverflowCue = createEl('span', 'nc-synergy-overflow-cue nc-num', '');
  synergyOverflowCue.hidden = true;
  const relicOverflowCue = createEl('span', 'nc-relic-overflow-cue nc-num', '');
  relicOverflowCue.hidden = true;
  relicHeader.appendChild(relicTitle);
  relicHeader.appendChild(relicDownsideBadge);
  relicHeader.appendChild(relicCount);
  relicHeader.appendChild(synergyOverflowCue);
  relicHeader.appendChild(relicOverflowCue);

  const synergyStrip = createEl('div', 'nc-synergy-strip');
  synergyStrip.hidden = true;
  synergyStrip.setAttribute('aria-label', '已激活遗物共鸣');

  const relicList = createEl('div', 'nc-relic-list');

  // Accessible Relic Popover anchored above the relic panel
  const relicPopover = createEl('div', 'nc-relic-popover');
  relicPopover.setAttribute('role', 'tooltip');
  relicPopover.hidden = true;

  const popHead = createEl('div', 'nc-relic-pop-head');
  const popName = createEl('span', 'nc-relic-pop-name');
  const popCat = createEl('span', 'nc-relic-pop-cat');
  popHead.appendChild(popName);
  popHead.appendChild(popCat);

  const popUpsideRow = createEl('div', 'nc-relic-pop-row nc-relic-pop-row--upside');
  const popUpsideTag = createEl('span', 'nc-relic-pop-tag nc-relic-pop-tag--upside', '▲ 增益');
  const popUpsideDesc = createEl('span', 'nc-relic-pop-desc');
  popUpsideRow.appendChild(popUpsideTag);
  popUpsideRow.appendChild(popUpsideDesc);

  const popDownsideRow = createEl('div', 'nc-relic-pop-row nc-relic-pop-row--downside');
  const popDownsideTag = createEl('span', 'nc-relic-pop-tag nc-relic-pop-tag--downside', '▼ 代价');
  const popDownsideDesc = createEl('span', 'nc-relic-pop-desc');
  popDownsideRow.appendChild(popDownsideTag);
  popDownsideRow.appendChild(popDownsideDesc);

  const popDownsideLedgerList = createEl('ul', 'nc-downside-ledger-list');
  popDownsideLedgerList.setAttribute('aria-label', '累计遗物代价明细');
  popDownsideLedgerList.hidden = true;

  const popFoot = createEl('div', 'nc-relic-pop-foot nc-num');
  const popChargeInfo = createEl('span');
  const popStateInfo = createEl('span');
  popFoot.appendChild(popChargeInfo);
  popFoot.appendChild(popStateInfo);

  relicPopover.appendChild(popHead);
  relicPopover.appendChild(popUpsideRow);
  relicPopover.appendChild(popDownsideRow);
  relicPopover.appendChild(popDownsideLedgerList);
  relicPopover.appendChild(popFoot);

  relicPanel.appendChild(relicPopover);
  relicPanel.appendChild(relicHeader);
  relicPanel.appendChild(synergyStrip);
  relicPanel.appendChild(relicList);

  bottomDock.appendChild(partyStrip);
  bottomDock.appendChild(relicPanel);
  bottomRegion.appendChild(bottomDock);
  root.appendChild(bottomRegion);

  // =========================================================================
  // Relic Inspection & Popover Rendering (event-delegated, zero listener leaks)
  // =========================================================================
  const MAX_DOWNSIDE_SCAN_LEN = 65_536;
  const MAX_DOWNSIDE_SPANS = 16;
  const DOWNSIDE_NUM_RE =
    /(?:[+-]\d{1,6}(?:\.\d{1,2})?%?|×\d{1,4}(?:\.\d{1,2})?|(?<!\d)\d{1,6}(?:\/\d{1,6}|(?:\.\d{1,2})?(?:%|(?:[–~-]\d{1,6}(?:\.\d{1,2})?)?(?=\s{0,2}(?:点|层|次|回合|格|步|血|件|充能)))))/g;

  function populateDownsideDesc(descEl: HTMLElement, text: string): void {
    if (text.length > MAX_DOWNSIDE_SCAN_LEN) {
      descEl.textContent = text;
      return;
    }
    DOWNSIDE_NUM_RE.lastIndex = 0;
    let lastIdx = 0;
    let matched = false;
    let matchCount = 0;
    let match: RegExpExecArray | null;
    while ((match = DOWNSIDE_NUM_RE.exec(text)) !== null) {
      if (matchCount >= MAX_DOWNSIDE_SPANS) {
        break;
      }
      matched = true;
      matchCount += 1;
      if (match.index > lastIdx) {
        descEl.appendChild(createEl('span', undefined, text.slice(lastIdx, match.index)));
      }
      descEl.appendChild(createEl('span', 'nc-downside-num nc-num', match[0]));
      lastIdx = match.index + match[0].length;
    }
    if (!matched) {
      descEl.textContent = text;
      return;
    }
    if (lastIdx < text.length) {
      descEl.appendChild(createEl('span', undefined, text.slice(lastIdx)));
    }
  }

  function getActiveRelicId(): string | null {
    return pinnedRelicId ?? hoveredRelicId;
  }

  function getActiveSynergyTag(): string | null {
    return pinnedSynergyTag ?? hoveredSynergyTag;
  }

  function syncRelicPopover(): void {
    const activeId = getActiveRelicId();
    const activeSynTag = activeId === null ? getActiveSynergyTag() : null;
    const activeDownside =
      activeId === null &&
      activeSynTag === null &&
      (pinnedDownsideLedger || hoveredDownsideLedger) &&
      currentActiveDownsides.length > 0;
    if (
      activeId === null &&
      activeSynTag === null &&
      !activeDownside &&
      lastRenderedRelicPopoverId === null &&
      lastRenderedSynergyPopoverTag === null &&
      !lastRenderedDownsideLedger &&
      relicPopover.hidden
    ) {
      return;
    }
    const relic: RelicView | undefined =
      activeId && Array.isArray(currentRelics)
        ? currentRelics.find((r: RelicView) => r != null && r.id === activeId)
        : undefined;
    const synergy: RelicSynergyBadgeView | undefined =
      relic === undefined && activeSynTag !== null && Array.isArray(currentActiveSynergies)
        ? currentActiveSynergies.find(
            (b: RelicSynergyBadgeView) => b != null && b.tag === activeSynTag,
          )
        : undefined;
    const showDownside = relic === undefined && synergy === undefined && activeDownside;
    const prevSelectedId = lastRenderedRelicPopoverId;
    const nextSelectedId = relic?.id ?? null;
    const prevSelectedSyn = lastRenderedSynergyPopoverTag;
    const nextSelectedSyn = synergy?.tag ?? null;

    if (prevSelectedId !== null && prevSelectedId !== nextSelectedId) {
      const prevBtn = relicButtonById.get(prevSelectedId);
      if (prevBtn) {
        setElementClass(prevBtn, 'nc-relic-slot--selected', false);
        prevBtn.setAttribute('aria-expanded', 'false');
      }
    }
    if (nextSelectedId !== null && prevSelectedId !== nextSelectedId) {
      const nextBtn = relicButtonById.get(nextSelectedId);
      if (nextBtn) {
        setElementClass(nextBtn, 'nc-relic-slot--selected', true);
        nextBtn.setAttribute('aria-expanded', 'true');
      }
    }

    if (prevSelectedSyn !== null && prevSelectedSyn !== nextSelectedSyn) {
      const prevSynBtn = synergyButtonByTag.get(prevSelectedSyn);
      if (prevSynBtn) {
        setElementClass(prevSynBtn, 'nc-synergy-pill--selected', false);
        prevSynBtn.setAttribute('aria-expanded', 'false');
      }
    }
    if (nextSelectedSyn !== null && prevSelectedSyn !== nextSelectedSyn) {
      const nextSynBtn = synergyButtonByTag.get(nextSelectedSyn);
      if (nextSynBtn) {
        setElementClass(nextSynBtn, 'nc-synergy-pill--selected', true);
        nextSynBtn.setAttribute('aria-expanded', 'true');
      }
    }

    if (lastRenderedDownsideLedger !== showDownside) {
      setElementClass(relicDownsideBadge, 'nc-relic-downside-badge--selected', showDownside);
      relicDownsideBadge.setAttribute('aria-expanded', showDownside ? 'true' : 'false');
    }

    const nextContentKey = relic
      ? `relic:${relic.id}|${lastRelicSignature}`
      : synergy
        ? `synergy:${synergy.tag}|${lastRelicSynergySignature}`
        : showDownside
          ? `downside:${lastRelicDownsideKey}|${bindingBar.hidden ? 'e' : 'b'}`
          : '';
    if (
      nextContentKey !== '' &&
      nextContentKey === lastRenderedRelicPopoverContentKey &&
      !relicPopover.hidden
    ) {
      return;
    }

    if (relic) {
      needsDownsideLedgerOverflowSync = false;
      lastDownsideLedgerWasUnmeasured = false;
      setDownsideLedgerFadeBottom(false);
      resetDownsideLedgerScrollTopSafe();
      resetDownsideLedgerMeasureCache();
      if (!needsSynergyOverflowSync && !needsRelicOverflowSync) {
        cancelPendingSynergyOverflowRaf();
      }
      popName.textContent = relic.name;
      popCat.textContent = getSafeRelicCategoryLabel(relic.category);
      popUpsideRow.hidden = false;
      popDownsideRow.hidden = false;
      popDownsideLedgerList.replaceChildren();
      popDownsideLedgerList.hidden = true;
      setElementClass(relicPopover, 'nc-relic-popover--downside-ledger', false);
      setElementClass(relicPopover, 'nc-relic-popover--downside-grid', false);
      popUpsideTag.textContent = '▲ 增益';
      popUpsideDesc.textContent = relic.upside;
      popDownsideTag.textContent = '▼ 代价';
      popDownsideDesc.textContent = relic.downside;
      const rawRelicCharges = relic.charges;
      const safeCharges = rawRelicCharges === null ? null : safeInt(rawRelicCharges, 0);
      const isActiveRelic = Boolean(relic.active);
      const isDepleted = !isActiveRelic || (safeCharges !== null && safeCharges <= 0);
      popChargeInfo.textContent =
        safeCharges === null
          ? '机制：被动常驻'
          : !isDepleted && safeCharges > 0
            ? `限次可用 · 余 ${safeCharges} 次`
            : '限次已耗尽（下局重置）';
      popStateInfo.textContent =
        safeCharges === null
          ? isDepleted
            ? '○ 未生效'
            : '● 生效中'
          : isDepleted
            ? '○ 本局已耗尽'
            : '● 生效中';
      if (isTargetInspectorOpen() || !targetPopover.hidden) {
        closeTargetPopover();
      }
      if (battleLogOpen || !battleLogDrawer.hidden) {
        closeBattleLogDrawer();
      }
      if (isPactPopoverOpen() || !pactPopover.hidden) {
        closePactPopover();
      }
      if (inspectedSkillSlot !== null) {
        closeSkillPopover();
      }
      if (inspectedPartySlot !== null) {
        closePartyAffixPopover();
      }
      relicPopover.hidden = false;
      setElementClass(root, 'nc-hud--relic-open', true);
      lastRenderedRelicPopoverId = relic.id;
      lastRenderedSynergyPopoverTag = null;
      lastRenderedDownsideLedger = false;
      lastRenderedRelicPopoverContentKey = nextContentKey;
      return;
    }

    if (synergy) {
      needsDownsideLedgerOverflowSync = false;
      lastDownsideLedgerWasUnmeasured = false;
      setDownsideLedgerFadeBottom(false);
      resetDownsideLedgerScrollTopSafe();
      resetDownsideLedgerMeasureCache();
      if (!needsSynergyOverflowSync && !needsRelicOverflowSync) {
        cancelPendingSynergyOverflowRaf();
      }
      const isTier2 = synergy.tier === 2;
      const safeCount = safeInt(synergy.count, isTier2 ? 3 : 2);
      popName.textContent = `${isTier2 ? '❖ ' : '✦ '}${synergy.label}共鸣（${safeCount}件）`;
      popCat.textContent = isTier2 ? '3件 · 极鸣' : '2件 · 共鸣';
      popUpsideRow.hidden = false;
      popDownsideRow.hidden = false;
      popDownsideLedgerList.replaceChildren();
      popDownsideLedgerList.hidden = true;
      setElementClass(relicPopover, 'nc-relic-popover--downside-ledger', false);
      setElementClass(relicPopover, 'nc-relic-popover--downside-grid', false);
      popUpsideTag.textContent = '▲ 生效加成';
      const rawActiveSummary = synergy.activeBonusSummary;
      const trimmedActiveSummary =
        typeof rawActiveSummary === 'string' ? rawActiveSummary.trim() : '';
      popUpsideDesc.textContent =
        trimmedActiveSummary.length > 0 ? trimmedActiveSummary : synergy.tooltip;
      popDownsideTag.textContent = isTier2 ? '✦ 满阶' : '◇ 下阶';
      const rawNextSummary = isTier2 ? null : synergy.nextBonusSummary;
      const trimmedNextSummary = typeof rawNextSummary === 'string' ? rawNextSummary.trim() : '';
      popDownsideDesc.textContent =
        !isTier2 && trimmedNextSummary.length > 0
          ? `再携 1 件升格极鸣：${trimmedNextSummary}`
          : '已达满阶极鸣，全部共鸣加成常驻生效';
      popChargeInfo.textContent = `同类词条：${safeCount} 件（同名遗物不叠）`;
      popStateInfo.textContent = isTier2 ? '❖ 极鸣生效中' : '● 共鸣生效中';
      if (isTargetInspectorOpen() || !targetPopover.hidden) {
        closeTargetPopover();
      }
      if (battleLogOpen || !battleLogDrawer.hidden) {
        closeBattleLogDrawer();
      }
      if (isPactPopoverOpen() || !pactPopover.hidden) {
        closePactPopover();
      }
      if (inspectedSkillSlot !== null) {
        closeSkillPopover();
      }
      if (inspectedPartySlot !== null) {
        closePartyAffixPopover();
      }
      relicPopover.hidden = false;
      setElementClass(root, 'nc-hud--relic-open', true);
      lastRenderedRelicPopoverId = null;
      lastRenderedSynergyPopoverTag = synergy.tag;
      lastRenderedDownsideLedger = false;
      lastRenderedRelicPopoverContentKey = nextContentKey;
      return;
    }

    if (showDownside) {
      const count = currentActiveDownsides.length;
      popName.textContent = '▼ 遗物代价总览';
      popCat.textContent = `生效 ${count} 项`;
      popUpsideRow.hidden = true;
      popDownsideRow.hidden = true;
      popDownsideLedgerList.hidden = false;
      setElementClass(relicPopover, 'nc-relic-popover--downside-ledger', true);
      setElementClass(relicPopover, 'nc-relic-popover--downside-grid', count >= 4);
      const ledgerItems: HTMLLIElement[] = [];
      const summaryParts: string[] = [];
      for (let i = 0; i < count; i += 1) {
        const activeRelic = currentActiveDownsides[i]!;
        const activeName = activeRelic.name;
        const downsideText = boundedHudTrim(activeRelic.downside, MAX_DOWNSIDE_SCAN_LEN);
        summaryParts.push(`「${activeName}」${downsideText}`);
        const row = createEl('li', 'nc-downside-ledger-item');
        row.appendChild(createEl('span', 'nc-downside-ledger-name', `「${activeName}」`));
        const descSpan = createEl('span', 'nc-downside-ledger-desc');
        populateDownsideDesc(descSpan, downsideText);
        row.appendChild(descSpan);
        ledgerItems.push(row);
      }
      popDownsideLedgerList.replaceChildren(...ledgerItems);
      resetDownsideLedgerMeasureCache();
      setDownsideLedgerFadeBottom(false);
      resetDownsideLedgerScrollTopSafe();
      popDownsideTag.textContent = '▼ 累计代价';
      popDownsideDesc.textContent = summaryParts.join('；');
      popChargeInfo.textContent = formatDownsideLedgerChargeInfo(count, count >= 7);
      popStateInfo.textContent = '按 [Esc] 或点击别处关闭';
      if (isTargetInspectorOpen() || !targetPopover.hidden) {
        closeTargetPopover();
      }
      if (battleLogOpen || !battleLogDrawer.hidden) {
        closeBattleLogDrawer();
      }
      if (isPactPopoverOpen() || !pactPopover.hidden) {
        closePactPopover();
      }
      if (inspectedSkillSlot !== null) {
        closeSkillPopover();
      }
      if (inspectedPartySlot !== null) {
        closePartyAffixPopover();
      }
      relicPopover.hidden = false;
      setElementClass(root, 'nc-hud--relic-open', true);
      lastRenderedRelicPopoverId = null;
      lastRenderedSynergyPopoverTag = null;
      lastRenderedDownsideLedger = true;
      lastRenderedRelicPopoverContentKey = nextContentKey;
      scheduleDownsideLedgerOverflowSync();
      return;
    }

    needsDownsideLedgerOverflowSync = false;
    lastDownsideLedgerWasUnmeasured = false;
    setDownsideLedgerFadeBottom(false);
    resetDownsideLedgerScrollTopSafe();
    resetDownsideLedgerMeasureCache();
    if (!needsSynergyOverflowSync && !needsRelicOverflowSync) {
      cancelPendingSynergyOverflowRaf();
    }

    popUpsideRow.hidden = false;
    popDownsideRow.hidden = false;
    popDownsideLedgerList.replaceChildren();
    popDownsideLedgerList.hidden = true;
    setElementClass(relicPopover, 'nc-relic-popover--downside-ledger', false);
    setElementClass(relicPopover, 'nc-relic-popover--downside-grid', false);
    relicPopover.hidden = true;
    setElementClass(root, 'nc-hud--relic-open', false);
    lastRenderedRelicPopoverId = null;
    lastRenderedSynergyPopoverTag = null;
    lastRenderedDownsideLedger = false;
    lastRenderedRelicPopoverContentKey = '';
  }

  function cancelPendingSynergyOverflowRaf(): void {
    needsSynergyOverflowSync = false;
    needsRelicOverflowSync = false;
    needsDownsideLedgerOverflowSync = false;
    const rafId = pendingSynergyOverflowRafId;
    pendingSynergyOverflowRafId = null;
    if (rafId !== null) {
      try {
        if (
          typeof window !== 'undefined' &&
          window !== null &&
          typeof window.cancelAnimationFrame === 'function'
        ) {
          window.cancelAnimationFrame(rafId);
        }
      } catch {
        // Best-effort RAF teardown.
      }
    }
  }

  function isSynergyStripAncestorHidden(): boolean {
    if (
      container.hidden ||
      root.hidden ||
      bottomRegion.hidden ||
      bottomDock.hidden ||
      relicPanel.hidden
    ) {
      return true;
    }
    let cur: unknown = container.parentNode;
    let hops = 0;
    while (cur !== null && cur !== undefined && typeof cur === 'object' && hops < 16) {
      if ((cur as { hidden?: unknown }).hidden === true) {
        return true;
      }
      cur = (cur as { parentNode?: unknown }).parentNode;
      hops += 1;
    }
    return false;
  }

  function commitSynergyOverflowDom(hasRightOverflow: boolean, hiddenCount: number): void {
    const safeHiddenCount = hasRightOverflow
      ? Math.max(0, Math.min(Math.max(0, currentActiveSynergies.length - 1), hiddenCount))
      : 0;
    if (
      lastSynergyStripOverflow === hasRightOverflow &&
      lastSynergyHiddenCount === safeHiddenCount
    ) {
      return;
    }
    lastSynergyStripOverflow = hasRightOverflow;
    lastSynergyHiddenCount = safeHiddenCount;
    setElementClass(synergyStrip, 'nc-synergy-strip--overflow', hasRightOverflow);
    if (hasRightOverflow) {
      const label = safeHiddenCount > 0 ? `▸ +${safeHiddenCount} 共鸣` : '▸ 可横滚';
      synergyOverflowCue.textContent = label;
      const tip =
        safeHiddenCount > 0
          ? `共鸣条右侧还有 ${safeHiddenCount} 项已激活共鸣未显示，向右横滚查看全部`
          : '共鸣条右侧仍有已激活共鸣，向右横滚查看全部';
      synergyOverflowCue.title = tip;
      synergyOverflowCue.setAttribute?.('aria-label', tip);
      synergyOverflowCue.hidden = false;
    } else {
      synergyOverflowCue.hidden = true;
      synergyOverflowCue.textContent = '';
      synergyOverflowCue.title = '';
      synergyOverflowCue.removeAttribute?.('aria-label');
    }
  }

  function syncSynergyStripOverflow(): void {
    if (destroyed) {
      return;
    }
    needsSynergyOverflowSync = false;
    if (!needsRelicOverflowSync && !needsDownsideLedgerOverflowSync) {
      cancelPendingSynergyOverflowRaf();
    }
    if (currentActiveSynergies.length === 0 || synergyStrip.hidden) {
      lastSynergyStripWasUnmeasured = false;
      lastMeasuredSynergyOverflowOrigin = null;
      lastAuthoritativeSynergyHiddenCount = 0;
      commitSynergyOverflowDom(false, 0);
      return;
    }
    if (isSynergyStripAncestorHidden()) {
      lastSynergyStripWasUnmeasured = true;
      return;
    }
    let hasRightOverflow: boolean | null = null;
    let hiddenCount = 0;
    let authoritativeMeasurement = false;
    // Prefer direct child-to-container rect geometry when available in real browsers:
    // `lastPill.right - strip.right` is immune to Chromium vs Firefox/Safari `scrollWidth`
    // differences and avoids null-rect throws on minimal DOM stubs.
    const lastPill = synergyStrip.lastElementChild;
    if (
      lastPill != null &&
      typeof synergyStrip.getBoundingClientRect === 'function' &&
      typeof lastPill.getBoundingClientRect === 'function'
    ) {
      let stripRect: DOMRect | null = null;
      let pillRect: DOMRect | null = null;
      try {
        stripRect = synergyStrip.getBoundingClientRect();
        pillRect = lastPill.getBoundingClientRect();
      } catch {
        stripRect = null;
        pillRect = null;
      }
      if (
        stripRect != null &&
        pillRect != null &&
        Number.isFinite(stripRect.right) &&
        Number.isFinite(stripRect.width) &&
        stripRect.width > 0 &&
        Number.isFinite(pillRect.right) &&
        Number.isFinite(pillRect.width) &&
        pillRect.width > 0
      ) {
        const rawScrollL = synergyStrip.scrollLeft;
        const scrollL =
          typeof rawScrollL === 'number' && Number.isFinite(rawScrollL) ? rawScrollL : 0;
        lastSynergyStripWasUnmeasured = false;
        lastMeasuredSynergyOverflowOrigin = pillRect.right - stripRect.right + scrollL;
        hasRightOverflow = pillRect.right - stripRect.right > 2;
        authoritativeMeasurement = true;
        if (hasRightOverflow) {
          const children = synergyStrip.children;
          let offRight = 0;
          if (children != null && typeof children.length === 'number') {
            for (let i = 0; i < children.length; i += 1) {
              const child = children[i];
              if (child === lastPill) {
                offRight += 1;
                continue;
              }
              if (child != null && typeof child.getBoundingClientRect === 'function') {
                let childRect: DOMRect | null = null;
                try {
                  childRect = child.getBoundingClientRect();
                } catch {
                  childRect = null;
                }
                if (
                  childRect != null &&
                  Number.isFinite(childRect.right) &&
                  Number.isFinite(childRect.width) &&
                  childRect.width > 0 &&
                  childRect.right > stripRect.right + 2
                ) {
                  offRight += 1;
                }
              }
            }
          }
          hiddenCount = Math.max(1, offRight);
        }
      }
    }
    if (hasRightOverflow === null) {
      const rawClientW = synergyStrip.clientWidth;
      const rawScrollW = synergyStrip.scrollWidth;
      const rawScrollL = synergyStrip.scrollLeft;
      const clientW = typeof rawClientW === 'number' && Number.isFinite(rawClientW) ? rawClientW : 0;
      const scrollW = typeof rawScrollW === 'number' && Number.isFinite(rawScrollW) ? rawScrollW : 0;
      const scrollL = typeof rawScrollL === 'number' && Number.isFinite(rawScrollL) ? rawScrollL : 0;
      const isHeadlessUnmeasured = clientW === 0 && scrollW === 0;
      lastSynergyStripWasUnmeasured = isHeadlessUnmeasured;
      lastMeasuredSynergyOverflowOrigin = isHeadlessUnmeasured ? null : scrollW - clientW;
      hasRightOverflow = isHeadlessUnmeasured
        ? currentActiveSynergies.length >= 5
        : scrollW - clientW - scrollL > 2;
      authoritativeMeasurement = !isHeadlessUnmeasured;
      if (hasRightOverflow) {
        if (isHeadlessUnmeasured) {
          hiddenCount = Math.max(1, currentActiveSynergies.length - 4);
        } else if (scrollW > 0) {
          const hiddenFrac = Math.max(0, (scrollW - clientW - scrollL) / scrollW);
          hiddenCount = Math.max(
            1,
            Math.min(
              Math.max(1, currentActiveSynergies.length - 1),
              Math.round(currentActiveSynergies.length * hiddenFrac),
            ),
          );
        }
      }
    }
    if (hasRightOverflow && authoritativeMeasurement) {
      lastAuthoritativeSynergyHiddenCount = hiddenCount;
    }
    commitSynergyOverflowDom(hasRightOverflow, hiddenCount);
  }

  function formatDownsideLedgerChargeInfo(count: number, scrollable: boolean): string {
    return scrollable ? `已生效双刃遗物：${count} 件 · 可上下滚` : `已生效双刃遗物：${count} 件`;
  }

  interface DownsideLedgerOverflowMeasurement {
    readonly scrollable: boolean;
    readonly fadeBottom: boolean;
  }
  let lastMeasuredDownsideScrollH = 0;
  let lastMeasuredDownsideClientH = 0;

  function resetDownsideLedgerMeasureCache(): void {
    lastMeasuredDownsideScrollH = 0;
    lastMeasuredDownsideClientH = 0;
  }

  function measureDownsideLedgerOverflow(): DownsideLedgerOverflowMeasurement | undefined {
    if (
      destroyed ||
      !lastRenderedDownsideLedger ||
      relicPopover.hidden ||
      popDownsideLedgerList.hidden
    ) {
      resetDownsideLedgerMeasureCache();
      return undefined;
    }
    if (isSynergyStripAncestorHidden()) {
      resetDownsideLedgerMeasureCache();
      lastDownsideLedgerWasUnmeasured = true;
      return undefined;
    }
    lastDownsideLedgerWasUnmeasured = false;
    let scrollH = 0;
    let clientH = 0;
    let scrollT = 0;
    try {
      const rawScrollH = popDownsideLedgerList.scrollHeight;
      const rawClientH = popDownsideLedgerList.clientHeight;
      const rawScrollT = popDownsideLedgerList.scrollTop;
      scrollH = typeof rawScrollH === 'number' && Number.isFinite(rawScrollH) ? rawScrollH : 0;
      clientH = typeof rawClientH === 'number' && Number.isFinite(rawClientH) ? rawClientH : 0;
      scrollT = typeof rawScrollT === 'number' && Number.isFinite(rawScrollT) ? rawScrollT : 0;
    } catch {
      lastMeasuredDownsideScrollH = 0;
      lastMeasuredDownsideClientH = 0;
      return { scrollable: false, fadeBottom: false };
    }
    lastMeasuredDownsideScrollH = scrollH;
    lastMeasuredDownsideClientH = clientH;
    if (scrollH === 0 && clientH === 0) {
      const fallback = currentActiveDownsides.length >= 7;
      return { scrollable: fallback, fadeBottom: fallback };
    }
    const scrollable = scrollH - clientH > 2;
    const fadeBottom = scrollable && scrollH - clientH - scrollT > 4;
    return { scrollable, fadeBottom };
  }

  function setDownsideLedgerFadeBottom(next: boolean): void {
    if (lastDownsideLedgerFadeBottom === next) {
      return;
    }
    lastDownsideLedgerFadeBottom = next;
    setElementClass(popDownsideLedgerList, 'nc-downside-ledger-list--fade-bottom', next);
  }

  function resetDownsideLedgerScrollTopSafe(): void {
    try {
      (popDownsideLedgerList as { scrollTop: number }).scrollTop = 0;
    } catch {
      // Ignore read-only scrollTop stubs in headless tests.
    }
  }

  function syncDownsideLedgerFadeBottom(): void {
    if (
      destroyed ||
      !lastRenderedDownsideLedger ||
      relicPopover.hidden ||
      popDownsideLedgerList.hidden
    ) {
      setDownsideLedgerFadeBottom(false);
      return;
    }
    let scrollH = 0;
    let clientH = 0;
    let scrollT = 0;
    try {
      const rawSh = popDownsideLedgerList.scrollHeight;
      const rawCh = popDownsideLedgerList.clientHeight;
      const rawSt = popDownsideLedgerList.scrollTop;
      scrollH = typeof rawSh === 'number' && Number.isFinite(rawSh) ? rawSh : 0;
      clientH = typeof rawCh === 'number' && Number.isFinite(rawCh) ? rawCh : 0;
      scrollT = typeof rawSt === 'number' && Number.isFinite(rawSt) ? rawSt : 0;
    } catch {
      setDownsideLedgerFadeBottom(false);
      return;
    }
    if (scrollH === 0 && clientH === 0) {
      setDownsideLedgerFadeBottom(currentActiveDownsides.length >= 7);
      return;
    }
    const overflow = scrollH - clientH > 2;
    const moreBelow = overflow && scrollH - clientH - scrollT > 4;
    setDownsideLedgerFadeBottom(moreBelow);
  }

  function applyDownsideLedgerOverflow(measured: DownsideLedgerOverflowMeasurement): void {
    needsDownsideLedgerOverflowSync = false;
    if (!needsSynergyOverflowSync && !needsRelicOverflowSync) {
      cancelPendingSynergyOverflowRaf();
    }
    if (
      destroyed ||
      !lastRenderedDownsideLedger ||
      relicPopover.hidden ||
      popDownsideLedgerList.hidden
    ) {
      setDownsideLedgerFadeBottom(false);
      return;
    }
    const nextText = formatDownsideLedgerChargeInfo(currentActiveDownsides.length, measured.scrollable);
    if (popChargeInfo.textContent !== nextText) {
      popChargeInfo.textContent = nextText;
    }
    setDownsideLedgerFadeBottom(measured.fadeBottom);
  }

  function scheduleDownsideLedgerOverflowSync(): void {
    if (
      destroyed ||
      !lastRenderedDownsideLedger ||
      relicPopover.hidden ||
      popDownsideLedgerList.hidden
    ) {
      needsDownsideLedgerOverflowSync = false;
      lastDownsideLedgerWasUnmeasured = false;
      resetDownsideLedgerMeasureCache();
      if (!needsSynergyOverflowSync && !needsRelicOverflowSync) {
        cancelPendingSynergyOverflowRaf();
      }
      return;
    }
    if (isSynergyStripAncestorHidden()) {
      needsDownsideLedgerOverflowSync = false;
      lastDownsideLedgerWasUnmeasured = true;
      if (!needsSynergyOverflowSync && !needsRelicOverflowSync) {
        cancelPendingSynergyOverflowRaf();
      }
      return;
    }
    const canDefer =
      typeof window !== 'undefined' &&
      window !== null &&
      typeof window.requestAnimationFrame === 'function';
    if (!canDefer) {
      const measured = measureDownsideLedgerOverflow();
      if (measured !== undefined) {
        applyDownsideLedgerOverflow(measured);
      }
      return;
    }
    needsDownsideLedgerOverflowSync = true;
    scheduleCoalescedOverflowRaf();
  }

  function setBindingBarHidden(nextHidden: boolean): void {
    if (bindingBar.hidden === nextHidden) {
      return;
    }
    bindingBar.hidden = nextHidden;
    if (lastRenderedDownsideLedger && !relicPopover.hidden) {
      resetDownsideLedgerMeasureCache();
      lastRenderedRelicPopoverContentKey = '';
      scheduleDownsideLedgerOverflowSync();
    }
  }

  function flushCoalescedOverflowRaf(): void {
    pendingSynergyOverflowRafId = null;
    const runSynergy = needsSynergyOverflowSync;
    const runRelic = needsRelicOverflowSync;
    const runDownsideLedger = needsDownsideLedgerOverflowSync;
    needsSynergyOverflowSync = false;
    needsRelicOverflowSync = false;
    needsDownsideLedgerOverflowSync = false;
    if (destroyed) {
      return;
    }
    // Pure read phase for relic & downside-ledger overflow BEFORE any DOM write so coalesced rAF never triggers Write -> Sync-Read
    const premeasuredRelic = runRelic ? measureRelicListOverflow() : undefined;
    const premeasuredDownsideScrollable = runDownsideLedger
      ? measureDownsideLedgerOverflow()
      : undefined;
    if (runSynergy) {
      syncSynergyStripOverflow();
    }
    if (premeasuredRelic !== undefined) {
      applyRelicListOverflow(premeasuredRelic);
    }
    if (premeasuredDownsideScrollable !== undefined) {
      applyDownsideLedgerOverflow(premeasuredDownsideScrollable);
    }
  }

  function scheduleCoalescedOverflowRaf(): void {
    if (pendingSynergyOverflowRafId !== null || pendingResizeRafId !== null) {
      return;
    }
    let completedSync = false;
    try {
      const rafId = window.requestAnimationFrame(() => {
        completedSync = true;
        flushCoalescedOverflowRaf();
      });
      if (!completedSync) {
        pendingSynergyOverflowRafId = rafId;
      }
    } catch {
      pendingSynergyOverflowRafId = null;
      flushCoalescedOverflowRaf();
    }
  }

  function scheduleSynergyStripOverflowSync(): void {
    if (destroyed) {
      return;
    }
    if (currentActiveSynergies.length === 0 || synergyStrip.hidden) {
      needsSynergyOverflowSync = false;
      syncSynergyStripOverflow();
      return;
    }
    if (isSynergyStripAncestorHidden()) {
      needsSynergyOverflowSync = false;
      if (!needsRelicOverflowSync && !needsDownsideLedgerOverflowSync) {
        cancelPendingSynergyOverflowRaf();
      }
      lastSynergyStripWasUnmeasured = true;
      return;
    }
    const canDeferMeasuredSync =
      typeof window !== 'undefined' &&
      typeof window.requestAnimationFrame === 'function' &&
      typeof synergyStrip.getBoundingClientRect === 'function';
    if (!canDeferMeasuredSync) {
      syncSynergyStripOverflow();
      return;
    }
    needsSynergyOverflowSync = true;
    scheduleCoalescedOverflowRaf();
  }

  interface RelicListOverflowMeasurement {
    readonly overflow: boolean;
    readonly hiddenCount: number;
    readonly unmeasured: boolean;
  }

  function measureRelicListOverflow(): RelicListOverflowMeasurement {
    if (currentRelics.length === 0 || relicList.hidden) {
      lastMeasuredRelicClientH = 0;
      lastMeasuredRelicScrollH = 0;
      lastAuthoritativeRelicHiddenCount = 0;
      return { overflow: false, hiddenCount: 0, unmeasured: false };
    }
    if (isSynergyStripAncestorHidden()) {
      return {
        overflow: lastRelicListOverflow,
        hiddenCount: lastRelicListHiddenCount,
        unmeasured: true,
      };
    }
    const rawClientH = relicList.clientHeight;
    const rawScrollH = relicList.scrollHeight;
    const rawScrollT = relicList.scrollTop;
    const clientH = typeof rawClientH === 'number' && Number.isFinite(rawClientH) ? rawClientH : 0;
    const scrollH = typeof rawScrollH === 'number' && Number.isFinite(rawScrollH) ? rawScrollH : 0;
    const scrollT = typeof rawScrollT === 'number' && Number.isFinite(rawScrollT) ? rawScrollT : 0;
    const isHeadlessUnmeasured = clientH === 0 && scrollH === 0;
    if (isHeadlessUnmeasured) {
      lastMeasuredRelicClientH = 0;
      lastMeasuredRelicScrollH = 0;
      const fallbackOverflow = currentRelics.length >= 11;
      return {
        overflow: fallbackOverflow,
        hiddenCount: fallbackOverflow ? currentRelics.length - 10 : 0,
        // <= 5 relics always fit on a single row (never overflow 2-row cap); keep 6+ unmeasured so
        // CSS-hidden -> visible transitions re-measure accurately without causing steady headless rAFs.
        unmeasured: currentRelics.length >= 6,
      };
    }
    lastMeasuredRelicClientH = clientH;
    lastMeasuredRelicScrollH = scrollH;
    const hasBottomOverflow = scrollH - clientH - scrollT > 2;
    if (!hasBottomOverflow) {
      return { overflow: false, hiddenCount: 0, unmeasured: false };
    }
    let hiddenCount = 0;
    if (typeof relicList.getBoundingClientRect === 'function') {
      let listRect: DOMRect | null = null;
      try {
        listRect = relicList.getBoundingClientRect();
      } catch {
        listRect = null;
      }
      if (
        listRect != null &&
        Number.isFinite(listRect.top) &&
        Number.isFinite(listRect.height) &&
        listRect.height > 0
      ) {
        const listBottom = Number.isFinite(listRect.bottom)
          ? listRect.bottom
          : listRect.top + listRect.height;
        const children = relicList.children;
        let measuredChildren = 0;
        let belowFold = 0;
        if (children != null && typeof children.length === 'number') {
          for (let i = 0; i < children.length; i += 1) {
            const child = children[i];
            if (child != null && typeof child.getBoundingClientRect === 'function') {
              let childRect: DOMRect | null = null;
              try {
                childRect = child.getBoundingClientRect();
              } catch {
                childRect = null;
              }
              if (
                childRect != null &&
                Number.isFinite(childRect.top) &&
                Number.isFinite(childRect.height) &&
                childRect.height > 0
              ) {
                measuredChildren += 1;
                const childBottom = Number.isFinite(childRect.bottom)
                  ? childRect.bottom
                  : childRect.top + childRect.height;
                if (childBottom > listBottom + 2) {
                  belowFold += 1;
                }
              }
            }
          }
        }
        if (measuredChildren > 0 && belowFold > 0) {
          hiddenCount = belowFold;
        }
      }
    }
    if (hiddenCount <= 0 && scrollH > 0) {
      const hiddenFrac = Math.max(0, (scrollH - clientH - scrollT) / scrollH);
      hiddenCount = Math.max(
        1,
        Math.min(currentRelics.length - 1, Math.round(currentRelics.length * hiddenFrac)),
      );
    }
    return { overflow: true, hiddenCount, unmeasured: false };
  }

  function commitRelicListOverflowDom(measured: RelicListOverflowMeasurement): void {
    lastRelicListWasUnmeasured = measured.unmeasured;
    if (
      lastRelicListOverflow === measured.overflow &&
      lastRelicListHiddenCount === measured.hiddenCount
    ) {
      return;
    }
    lastRelicListOverflow = measured.overflow;
    lastRelicListHiddenCount = measured.hiddenCount;
    setElementClass(relicList, 'nc-relic-list--overflow', measured.overflow);
    if (measured.overflow) {
      const countLabel = measured.hiddenCount > 0 ? `+${measured.hiddenCount} 可滚` : '可下滚';
      relicOverflowCue.textContent = `▾ ${countLabel}`;
      const tip =
        measured.hiddenCount > 0
          ? `遗物栏下方还有 ${measured.hiddenCount} 件遗物未显示，向下滚动查看全部`
          : '遗物栏下方仍有更多遗物，向下滚动查看全部';
      relicOverflowCue.title = tip;
      relicOverflowCue.setAttribute('aria-label', tip);
      relicOverflowCue.hidden = false;
    } else {
      relicOverflowCue.hidden = true;
      relicOverflowCue.textContent = '';
      relicOverflowCue.title = '';
      relicOverflowCue.removeAttribute('aria-label');
    }
  }

  function applyRelicListOverflow(measured: RelicListOverflowMeasurement): void {
    needsRelicOverflowSync = false;
    if (!needsSynergyOverflowSync && !needsDownsideLedgerOverflowSync) {
      cancelPendingSynergyOverflowRaf();
    }
    if (measured.overflow && !measured.unmeasured) {
      lastAuthoritativeRelicHiddenCount = measured.hiddenCount;
    }
    commitRelicListOverflowDom(measured);
  }

  function syncRelicListOverflow(): void {
    if (destroyed) {
      return;
    }
    needsRelicOverflowSync = false;
    if (!needsSynergyOverflowSync && !needsDownsideLedgerOverflowSync) {
      cancelPendingSynergyOverflowRaf();
    }
    applyRelicListOverflow(measureRelicListOverflow());
  }

  function scheduleRelicListOverflowSync(): void {
    if (destroyed) {
      return;
    }
    if (currentRelics.length === 0 || relicList.hidden) {
      syncRelicListOverflow();
      return;
    }
    if (isSynergyStripAncestorHidden()) {
      needsRelicOverflowSync = false;
      if (!needsSynergyOverflowSync && !needsDownsideLedgerOverflowSync) {
        cancelPendingSynergyOverflowRaf();
      }
      lastRelicListWasUnmeasured = true;
      return;
    }
    const canDeferMeasuredSync =
      typeof window !== 'undefined' &&
      typeof window.requestAnimationFrame === 'function' &&
      typeof relicList.getBoundingClientRect === 'function';
    if (!canDeferMeasuredSync) {
      syncRelicListOverflow();
      return;
    }
    needsRelicOverflowSync = true;
    scheduleCoalescedOverflowRaf();
  }

  function renderRelicSynergies(synergies: readonly RelicSynergyBadgeView[] | undefined): void {
    // R69-B8V ([R146-1][P1]): Single-read reusable scratch snapshot (0 steady-frame allocations, <=1 getter read per synergy property)
    let activeCount = 0;
    let pinnedFound = false;
    let hoveredFound = false;
    let nextSig = '';
    if (safeIsArray(synergies)) {
      const synergyLimit = safeBoundedLength(synergies, MAX_HUD_RELIC_SYNERGIES);
      for (let i = 0; i < synergyLimit; i += 1) {
        if (!safeHudHasIndex(synergies, i)) continue;
        const badge = safeHudProp<unknown>(synergies, String(i), null);
        if (!isSafeHudRecord(badge)) continue;
        const rawTier = safeHudProp<unknown>(badge, 'tier', 0);
        if (rawTier !== 1 && rawTier !== 2) continue;
        const rawTag = safeHudProp<unknown>(badge, 'tag', '');
        const safeTagStr = typeof rawTag === 'string' ? rawTag : '';
        const safeTag = safeTagStr as RelicSynergyBadgeView['tag'];
        const rawLabel = safeHudProp<unknown>(badge, 'label', '');
        const trimmedLabel = typeof rawLabel === 'string' ? rawLabel.trim() : '';
        const safeLabel = trimmedLabel.length > 0 ? trimmedLabel : safeTagStr;
        const safeCount = safeInt(safeHudProp<number>(badge, 'count', 0), rawTier === 2 ? 3 : 2);
        const rawPillLabel = safeHudProp<unknown>(badge, 'pillLabel', '');
        const safePillLabel = typeof rawPillLabel === 'string' ? rawPillLabel : '';
        const rawTooltip = safeHudProp<unknown>(badge, 'tooltip', '');
        const safeTooltip = typeof rawTooltip === 'string' ? rawTooltip : '';
        const rawActiveBonus = safeHudProp<unknown>(badge, 'activeBonusSummary', '');
        const safeActiveBonus = typeof rawActiveBonus === 'string' ? rawActiveBonus : '';
        const rawNextBonus = safeHudProp<unknown>(badge, 'nextBonusSummary', null);
        const safeNextBonus = typeof rawNextBonus === 'string' ? rawNextBonus : null;
        const rawNextThreshold = safeHudProp<unknown>(badge, 'nextThreshold', null);
        const safeNextThreshold: 2 | 3 | null =
          rawNextThreshold === 2 || rawNextThreshold === 3 ? rawNextThreshold : null;

        let slot = scratchSynergySnaps[activeCount];
        if (slot === undefined) {
          slot = {
            tag: safeTag,
            safeLabel,
            count: safeCount,
            tier: rawTier,
            nextThreshold: safeNextThreshold,
            pillLabel: safePillLabel,
            activeBonusSummary: safeActiveBonus,
            nextBonusSummary: safeNextBonus,
            tooltip: safeTooltip,
          };
          scratchSynergySnaps[activeCount] = slot;
        } else {
          slot.tag = safeTag;
          slot.safeLabel = safeLabel;
          slot.count = safeCount;
          slot.tier = rawTier;
          slot.nextThreshold = safeNextThreshold;
          slot.pillLabel = safePillLabel;
          slot.activeBonusSummary = safeActiveBonus;
          slot.nextBonusSummary = safeNextBonus;
          slot.tooltip = safeTooltip;
        }
        activeCount += 1;
        if (pinnedSynergyTag !== null && safeTag === pinnedSynergyTag) {
          pinnedFound = true;
        }
        if (hoveredSynergyTag !== null && safeTag === hoveredSynergyTag) {
          hoveredFound = true;
        }
        nextSig += `\u001e${safeTagStr}\u001f${safeLabel}\u001f${rawTier}\u001f${safeCount}\u001f${safePillLabel}\u001f${safeTooltip}\u001f${safeActiveBonus}\u001f${safeNextBonus ?? ''}`;
      }
    }
    if (scratchSynergySnaps.length > activeCount) {
      scratchSynergySnaps.length = activeCount;
    }

    const hasSynergies = activeCount > 0;
    if (lastRelicPanelHasSynergies !== hasSynergies) {
      lastRelicPanelHasSynergies = hasSynergies;
      lastMeasuredRelicClientH = 0;
      lastMeasuredRelicScrollH = 0;
      lastAuthoritativeRelicHiddenCount = 0;
      setElementClass(relicPanel, 'nc-relic-panel--has-synergies', hasSynergies);
      setElementClass(bottomDock, 'nc-bottom-dock--relic-synergies', hasSynergies);
      setElementClass(root, 'nc-hud--synergies-active', hasSynergies);
      if (currentRelics.length > 0 && !relicList.hidden && (hasSynergies || lastRelicListOverflow)) {
        scheduleRelicListOverflowSync();
      }
    }
    const isDenseSynergies = activeCount >= 4;
    if (lastSynergyStripDense !== isDenseSynergies) {
      lastSynergyStripDense = isDenseSynergies;
      setElementClass(synergyStrip, 'nc-synergy-strip--dense', isDenseSynergies);
    }
    const isUltraDenseSynergies = activeCount >= 7;
    if (lastSynergyStripUltraDense !== isUltraDenseSynergies) {
      lastSynergyStripUltraDense = isUltraDenseSynergies;
      setElementClass(synergyStrip, 'nc-synergy-strip--ultra-dense', isUltraDenseSynergies);
    }
    if (activeCount === 0) {
      currentActiveSynergies = EMPTY_SYNERGIES;
      if (lastSynergyStripOverflow || pendingSynergyOverflowRafId !== null) {
        syncSynergyStripOverflow();
      }
      if (synergyButtonByTag.size > 0) {
        synergyButtonByTag.clear();
      }
      if (hoveredSynergyTag !== null || pinnedSynergyTag !== null) {
        hoveredSynergyTag = null;
        pinnedSynergyTag = null;
        syncRelicPopover();
      }
      if (lastRelicSynergySignature !== 'none' || !synergyStrip.hidden) {
        lastRelicSynergySignature = 'none';
        synergyStrip.hidden = true;
        synergyStrip.replaceChildren();
      }
      return;
    }

    let clearedStaleSynergy = false;
    if (pinnedSynergyTag !== null && !pinnedFound) {
      pinnedSynergyTag = null;
      clearedStaleSynergy = true;
    }
    if (hoveredSynergyTag !== null && !hoveredFound) {
      hoveredSynergyTag = null;
      clearedStaleSynergy = true;
    }

    const fullSig = `${activeCount}${nextSig}`;
    if (fullSig === lastRelicSynergySignature) {
      if (
        lastSynergyStripWasUnmeasured &&
        !synergyStrip.hidden &&
        !isSynergyStripAncestorHidden()
      ) {
        scheduleSynergyStripOverflowSync();
      }
      if (clearedStaleSynergy) {
        syncRelicPopover();
      }
      return;
    }
    lastRelicSynergySignature = fullSig;

    // Commit immutable plain snapshots so syncRelicPopover never re-reads external getters
    const frozenActive: RelicSynergyBadgeView[] = [];
    for (let i = 0; i < activeCount; i += 1) {
      const s = scratchSynergySnaps[i]!;
      frozenActive.push({
        tag: s.tag,
        label: s.safeLabel,
        count: s.count,
        tier: s.tier,
        nextThreshold: s.nextThreshold,
        pillLabel: s.pillLabel,
        activeBonusSummary: s.activeBonusSummary,
        nextBonusSummary: s.nextBonusSummary,
        tooltip: s.tooltip,
      });
    }
    currentActiveSynergies = frozenActive;

    synergyStrip.hidden = false;
    synergyButtonByTag.clear();

    const isCrowdedSynergies = activeCount >= 5;
    const pills: HTMLButtonElement[] = [];
    for (let i = 0; i < activeCount; i += 1) {
      const badge = frozenActive[i]!;
      const isTier2 = badge.tier === 2;
      const safeCount = badge.count;
      const safeLabel = badge.label;
      const fallbackLabel = isTier2
        ? `❖ ${safeLabel} ${safeCount}件·极鸣`
        : `✦ ${safeLabel} ${safeCount}件`;
      const trimmedPill = badge.pillLabel.trim();
      const fullLabelText = trimmedPill.length > 0 ? trimmedPill : fallbackLabel;
      const labelText = isUltraDenseSynergies
        ? isTier2
          ? `❖${safeLabel}${safeCount}极`
          : `✦${safeLabel}${safeCount}`
        : isCrowdedSynergies
          ? isTier2
            ? `❖ ${safeLabel}${safeCount}·极`
            : `✦ ${safeLabel}${safeCount}`
          : fullLabelText;
      const pill = createEl(
        'button',
        isTier2 ? 'nc-synergy-pill nc-synergy-pill--tier2 nc-num' : 'nc-synergy-pill nc-num',
        labelText,
      );
      pill.type = 'button';
      pill.dataset.synergyTag = badge.tag;
      pill.dataset.synergyTier = String(badge.tier);
      pill.setAttribute('aria-expanded', 'false');
      const trimmedTip = badge.tooltip.trim();
      const tipText =
        trimmedTip.length > 0 ? trimmedTip : `${safeLabel} ${safeCount}件：${badge.activeBonusSummary}`;
      pill.title = tipText;
      pill.setAttribute('aria-label', tipText);
      synergyButtonByTag.set(badge.tag, pill);
      pills.push(pill);
    }
    synergyStrip.replaceChildren(...pills);
    lastMeasuredSynergyOverflowOrigin = null;
    lastAuthoritativeSynergyHiddenCount = 0;
    scheduleSynergyStripOverflowSync();
    lastRenderedSynergyPopoverTag = null;
    lastRenderedRelicPopoverContentKey = '';
    if (clearedStaleSynergy || hoveredSynergyTag !== null || pinnedSynergyTag !== null) {
      syncRelicPopover();
    }
  }

  function clearRelicList(preserveMeasuredDims = false): void {
    for (const canvas of relicCanvases) {
      releaseCanvas(canvas);
    }
    relicCanvases.length = 0;
    relicButtonById.clear();
    clearChildrenSafe(relicList);
    lastAuthoritativeRelicHiddenCount = 0;
    if (!preserveMeasuredDims) {
      lastMeasuredRelicClientH = 0;
      lastMeasuredRelicScrollH = 0;
    }
    lastRenderedRelicPopoverId = null;
    lastRenderedRelicPopoverContentKey = '';
  }

  function renderRelics(
    relics: readonly RelicView[],
    dpr = getHiDpiRatio(),
    skipOverflowSync = false,
  ): void {
    // R69-B8V ([R146-1][P1]): Single-read reusable scratch snapshot (0 steady-frame allocations, <=1 getter read per relic property, whitelisted category CSS token)
    let count = 0;
    let itemsSig = '';
    let pinnedFound = false;
    let hoveredFound = false;
    if (safeIsArray(relics)) {
      const relicLimit = safeBoundedLength(relics, MAX_HUD_RELICS);
      for (let i = 0; i < relicLimit; i += 1) {
        if (!safeHudHasIndex(relics, i)) continue;
        const r = safeHudProp<unknown>(relics, String(i), null);
        if (!isSafeHudRecord(r)) continue;
        const rawId = safeHudProp<unknown>(r, 'id', '');
        const safeId = typeof rawId === 'string' ? rawId : '';
        const rawName = safeHudProp<unknown>(r, 'name', '');
        const safeName = typeof rawName === 'string' ? rawName : '';
        const rawCategory = safeHudProp<unknown>(r, 'category', 'combat');
        const validCategory = getSafeRelicCategory(rawCategory);
        const cssCategory: RelicView['category'] = validCategory ?? 'combat';
        const rawCharges = safeHudProp<unknown>(r, 'charges', null);
        const safeCharges = rawCharges === null ? null : safeInt(rawCharges as number, 0);
        const isActive = Boolean(safeHudProp<unknown>(r, 'active', false));
        const rawUpside = safeHudProp<unknown>(r, 'upside', '');
        const safeUpside = typeof rawUpside === 'string' ? rawUpside : '';
        const rawDownside = safeHudProp<unknown>(r, 'downside', '');
        const safeDownside = typeof rawDownside === 'string' ? rawDownside : '';

        let slot = scratchRelicSnaps[count];
        if (slot === undefined) {
          slot = {
            id: safeId,
            name: safeName,
            rawCategory,
            cssCategory,
            upside: safeUpside,
            downside: safeDownside,
            charges: safeCharges,
            active: isActive,
            synergyTagCount: 0,
            synergyTags: [],
          };
          scratchRelicSnaps[count] = slot;
        } else {
          slot.id = safeId;
          slot.name = safeName;
          slot.rawCategory = rawCategory;
          slot.cssCategory = cssCategory;
          slot.upside = safeUpside;
          slot.downside = safeDownside;
          slot.charges = safeCharges;
          slot.active = isActive;
        }

        let tagSig = '';
        let tagCount = 0;
        const rawTags = safeHudProp<unknown>(r, 'synergyTags', null);
        if (safeIsArray(rawTags)) {
          const tagLimit = safeBoundedLength(rawTags, MAX_HUD_RELIC_TAGS);
          for (let j = 0; j < tagLimit; j += 1) {
            if (!safeHudHasIndex(rawTags, j)) continue;
            const t = safeHudProp<unknown>(rawTags, String(j), null);
            if (isSafeHudRecord(t)) {
              const rawTTag = safeHudProp<unknown>(t, 'tag', '');
              const tTagStr = safeHudPrimitiveStr(rawTTag);
              const tTag = tTagStr as NonNullable<RelicView['synergyTags']>[number]['tag'];
              const rawTLabel = safeHudProp<unknown>(t, 'label', '');
              const tLabel = typeof rawTLabel === 'string' ? rawTLabel : '';
              let tagScratch = slot.synergyTags[tagCount];
              if (tagScratch === undefined) {
                tagScratch = { tag: tTag, label: tLabel };
                slot.synergyTags[tagCount] = tagScratch;
              } else {
                tagScratch.tag = tTag;
                tagScratch.label = tLabel;
              }
              tagCount += 1;
              tagSig += `,${tTagStr}:${tLabel}`;
            }
          }
        }
        slot.synergyTagCount = tagCount;
        if (slot.synergyTags.length > tagCount) {
          slot.synergyTags.length = tagCount;
        }
        itemsSig += `|${safeId}:${safeHudPrimitiveStr(rawCategory)}:${safeCharges ?? 'p'}:${isActive ? '1' : '0'}:${safeName}:${safeUpside}:${safeDownside}:${tagSig}`;
        if (pinnedRelicId !== null && safeId === pinnedRelicId) {
          pinnedFound = true;
        }
        if (hoveredRelicId !== null && safeId === hoveredRelicId) {
          hoveredFound = true;
        }
        count += 1;
      }
    }
    if (scratchRelicSnaps.length > count) {
      scratchRelicSnaps.length = count;
    }

    if (pinnedRelicId && !pinnedFound) {
      pinnedRelicId = null;
    }
    if (hoveredRelicId && !hoveredFound) {
      hoveredRelicId = null;
    }

    const nextSig = count === 0 ? 'empty' : `${count}@${dpr}${itemsSig}`;
    if (hasRenderedRelics && nextSig === lastRelicSignature) {
      if (
        !skipOverflowSync &&
        lastRelicListWasUnmeasured &&
        !relicList.hidden &&
        !isSynergyStripAncestorHidden()
      ) {
        scheduleRelicListOverflowSync();
      }
      if (
        !skipOverflowSync &&
        lastDownsideLedgerWasUnmeasured &&
        lastRenderedDownsideLedger &&
        !relicPopover.hidden &&
        !popDownsideLedgerList.hidden &&
        !isSynergyStripAncestorHidden()
      ) {
        scheduleDownsideLedgerOverflowSync();
      }
      syncRelicPopover();
      return;
    }
    hasRenderedRelics = true;
    lastRelicSignature = nextSig;

    // Commit immutable plain snapshots so syncRelicPopover & DPR redraws never re-read external getters
    const frozenRelics: RelicView[] = [];
    const frozenCssCategories: RelicView['category'][] = [];
    for (let i = 0; i < count; i += 1) {
      const s = scratchRelicSnaps[i]!;
      let copiedTags: { readonly tag: NonNullable<RelicView['synergyTags']>[number]['tag']; readonly label: string }[] | undefined;
      if (s.synergyTagCount > 0) {
        copiedTags = [];
        for (let j = 0; j < s.synergyTagCount; j += 1) {
          const ts = s.synergyTags[j]!;
          copiedTags.push({ tag: ts.tag, label: ts.label });
        }
      }
      frozenRelics.push({
        id: s.id,
        name: s.name,
        category: s.rawCategory as RelicView['category'],
        upside: s.upside,
        downside: s.downside,
        charges: s.charges,
        active: s.active,
        synergyTags: copiedTags,
      });
      frozenCssCategories.push(s.cssCategory);
    }
    currentRelics = frozenRelics;
    currentRelicCssCategories = frozenCssCategories;

    const isEmpty = count === 0;
    relicCount.textContent = isEmpty ? EMPTY_RELIC_COUNT_LABEL : `${count} 件`;
    relicPanel.title = isEmpty ? EMPTY_RELIC_TOOLTIP : '';
    relicPanel.setAttribute(
      'aria-label',
      isEmpty ? EMPTY_RELIC_ARIA_LABEL : `遗物栏，已持有 ${count} 件`,
    );

    const activeDownsides: RelicView[] = [];
    for (let i = 0; i < frozenRelics.length; i += 1) {
      const r = frozenRelics[i]!;
      if (hasConcreteRelicDownside(r)) {
        activeDownsides.push(r);
      }
    }
    currentActiveDownsides = activeDownsides;
    if (activeDownsides.length === 0) {
      hoveredDownsideLedger = false;
      pinnedDownsideLedger = false;
    }
    let nextDownsideKey = 'hidden';
    if (activeDownsides.length > 0) {
      nextDownsideKey = String(activeDownsides.length);
      for (let i = 0; i < activeDownsides.length; i += 1) {
        const r = activeDownsides[i]!;
        nextDownsideKey += `\u001e${r.id}\u001f${r.name}\u001f${boundedHudTrim(r.downside, MAX_DOWNSIDE_SCAN_LEN)}`;
      }
    }
    if (nextDownsideKey !== lastRelicDownsideKey) {
      lastRelicDownsideKey = nextDownsideKey;
      if (activeDownsides.length === 0) {
        relicDownsideBadge.hidden = true;
        setElementClass(relicDownsideBadge, 'nc-relic-downside-badge--stacked', false);
        setElementClass(relicDownsideBadge, 'nc-relic-downside-badge--selected', false);
        relicDownsideBadge.textContent = '';
        relicDownsideBadge.title = '';
        relicDownsideBadge.removeAttribute('aria-label');
        relicDownsideBadge.setAttribute('aria-expanded', 'false');
      } else {
        const dCount = activeDownsides.length;
        const ledgerParts: string[] = [];
        for (let i = 0; i < dCount; i += 1) {
          const r = activeDownsides[i]!;
          ledgerParts.push(`「${r.name}」${boundedHudTrim(r.downside, 512)}`);
        }
        const ledgerTip = `点击展开/收起生效遗物代价总览（共 ${dCount} 项）：${ledgerParts.join('；')}`;
        relicDownsideBadge.hidden = false;
        setElementClass(relicDownsideBadge, 'nc-relic-downside-badge--stacked', dCount >= 2);
        relicDownsideBadge.textContent = `▼ 代价 ×${dCount}`;
        relicDownsideBadge.title = ledgerTip;
        relicDownsideBadge.setAttribute('aria-label', ledgerTip);
      }
    }

    clearRelicList(skipOverflowSync);
    setElementClass(relicPanel, 'nc-relic-panel--empty', isEmpty);
    if (lastBottomDockRelicEmpty !== isEmpty) {
      lastBottomDockRelicEmpty = isEmpty;
      setElementClass(bottomDock, 'nc-bottom-dock--relic-empty', isEmpty);
    }

    if (isEmpty) {
      relicList.hidden = true;
      syncRelicListOverflow();
      syncRelicPopover();
      return;
    }

    relicList.hidden = false;

    for (let i = 0; i < frozenRelics.length; i += 1) {
      const relic = frozenRelics[i]!;
      const cssCategory = currentRelicCssCategories[i] ?? 'combat';
      const safeCharges = relic.charges;
      const isDepleted = !relic.active || (safeCharges !== null && safeCharges <= 0);
      const btn = createEl(
        'button',
        `nc-relic-slot nc-relic-slot--${cssCategory}${isDepleted ? ' nc-relic-slot--inactive' : ''}`,
      );
      btn.type = 'button';
      btn.dataset.relicId = relic.id;
      btn.setAttribute('aria-expanded', 'false');
      const stateDesc =
        safeCharges === null
          ? isDepleted
            ? '未生效'
            : '被动常驻'
          : safeCharges > 0 && relic.active
            ? `限次可用，余 ${safeCharges} 次`
            : '本局次数已耗尽';
      const validSynergyTags = relic.synergyTags ?? [];
      const synergySuffix =
        validSynergyTags.length > 0
          ? `，共鸣：${validSynergyTags.map((t) => t.label).join('/')}`
          : '';
      const ariaDesc = `${relic.name}（${getSafeRelicCategoryLabel(relic.category)} · ${stateDesc}），增益：${relic.upside}，代价：${relic.downside}${synergySuffix}`;
      btn.setAttribute('aria-label', ariaDesc);
      btn.title = ariaDesc;

      const iconCanvas = createEl('canvas', 'nc-relic-canvas');
      const iconCtx = prepareCanvas(iconCanvas, 16, 16);
      if (iconCtx) {
        drawRelicCategoryEmblem(iconCtx, cssCategory, 8, 8, 15, {
          color: isDepleted ? PALETTE.textSecondary : undefined,
        });
      }
      relicCanvases.push(iconCanvas);
      btn.appendChild(iconCanvas);
      btn.appendChild(createEl('span', 'nc-relic-name', relic.name));

      if (safeCharges !== null) {
        const badge = createEl(
          'span',
          !isDepleted && safeCharges > 0
            ? 'nc-relic-charge nc-num'
            : 'nc-relic-charge nc-relic-charge--empty nc-num',
          !isDepleted && safeCharges > 0 ? `余${safeCharges}次` : '已耗尽',
        );
        btn.appendChild(badge);
      } else if (isDepleted) {
        btn.appendChild(createEl('span', 'nc-relic-charge nc-relic-charge--empty', '未生效'));
      }

      relicButtonById.set(relic.id, btn);
      relicList.appendChild(btn);
    }

    if (!skipOverflowSync) {
      scheduleRelicListOverflowSync();
    }
    syncRelicPopover();
  }

  function findRelicButton(target: EventTarget | null): HTMLButtonElement | null {
    return findHudAncestorWithDataAttr(
      target,
      relicList,
      'button[data-relic-id]',
      'relicId',
      'data-relic-id',
      true,
    ) as HTMLButtonElement | null;
  }

  function findSynergyButton(target: EventTarget | null): HTMLButtonElement | null {
    return findHudAncestorWithDataAttr(
      target,
      synergyStrip,
      'button[data-synergy-tag]',
      'synergyTag',
      'data-synergy-tag',
      true,
    ) as HTMLButtonElement | null;
  }

  const onRelicClick = (event: MouseEvent): void => {
    if (destroyed) {
      return;
    }
    const btn = findRelicButton(event.target);
    if (!btn) {
      return;
    }
    const relicId = readHudDataAttrSafe(btn, 'relicId', 'data-relic-id');
    if (!relicId) {
      return;
    }
    if (mixerOpen) {
      setMixerOpen(false);
    }
    pinnedSynergyTag = null;
    hoveredSynergyTag = null;
    pinnedDownsideLedger = false;
    hoveredDownsideLedger = false;
    if (pinnedRelicId === relicId) {
      pinnedRelicId = null;
      hoveredRelicId = null;
    } else {
      pinnedRelicId = relicId;
    }
    syncRelicPopover();
    callHudHandler(handlers, 'onUiSound', 'focus');
    callHudHandler(handlers, 'onSelectRelic', relicId);
  };

  const onRelicPointerOver = (event: MouseEvent): void => {
    if (destroyed || mixerOpen) {
      return;
    }
    const btn = findRelicButton(event.target);
    if (!btn) {
      return;
    }
    hoveredSynergyTag = null;
    hoveredDownsideLedger = false;
    hoveredRelicId = readHudDataAttrSafe(btn, 'relicId', 'data-relic-id');
    syncRelicPopover();
  };

  const onSynergyClick = (event: MouseEvent): void => {
    if (destroyed) {
      return;
    }
    const btn = findSynergyButton(event.target);
    if (!btn) {
      return;
    }
    const tag = readHudDataAttrSafe(btn, 'synergyTag', 'data-synergy-tag');
    if (!tag) {
      return;
    }
    if (mixerOpen) {
      setMixerOpen(false);
    }
    pinnedRelicId = null;
    hoveredRelicId = null;
    pinnedDownsideLedger = false;
    hoveredDownsideLedger = false;
    if (pinnedSynergyTag === tag) {
      pinnedSynergyTag = null;
      hoveredSynergyTag = null;
    } else {
      pinnedSynergyTag = tag;
    }
    syncRelicPopover();
    callHudHandler(handlers, 'onUiSound', 'focus');
  };

  const onSynergyPointerOver = (event: MouseEvent): void => {
    if (destroyed || mixerOpen) {
      return;
    }
    const btn = findSynergyButton(event.target);
    if (!btn) {
      return;
    }
    hoveredRelicId = null;
    hoveredDownsideLedger = false;
    hoveredSynergyTag = readHudDataAttrSafe(btn, 'synergyTag', 'data-synergy-tag');
    syncRelicPopover();
  };

  const onSynergyFocusIn = (event: FocusEvent): void => {
    if (destroyed || mixerOpen) {
      return;
    }
    const btn = findSynergyButton(event.target);
    if (!btn) {
      return;
    }
    hoveredRelicId = null;
    hoveredDownsideLedger = false;
    hoveredSynergyTag = readHudDataAttrSafe(btn, 'synergyTag', 'data-synergy-tag');
    syncRelicPopover();
  };

  const onDownsideClick = (): void => {
    if (destroyed || currentActiveDownsides.length === 0) {
      return;
    }
    if (mixerOpen) {
      setMixerOpen(false);
    }
    pinnedRelicId = null;
    hoveredRelicId = null;
    pinnedSynergyTag = null;
    hoveredSynergyTag = null;
    if (pinnedDownsideLedger) {
      pinnedDownsideLedger = false;
      hoveredDownsideLedger = false;
    } else {
      pinnedDownsideLedger = true;
    }
    syncRelicPopover();
    callHudHandler(handlers, 'onUiSound', 'focus');
  };

  const onDownsidePointerOver = (): void => {
    if (destroyed || mixerOpen || currentActiveDownsides.length === 0) {
      return;
    }
    hoveredRelicId = null;
    hoveredSynergyTag = null;
    hoveredDownsideLedger = true;
    syncRelicPopover();
  };

  const onDownsideFocusIn = (): void => {
    if (destroyed || mixerOpen || currentActiveDownsides.length === 0) {
      return;
    }
    hoveredRelicId = null;
    hoveredSynergyTag = null;
    hoveredDownsideLedger = true;
    syncRelicPopover();
  };

  const onRelicPanelPointerOut = (event: MouseEvent): void => {
    if (destroyed || isTargetContainedIn(relicPanel, event.relatedTarget)) {
      return;
    }
    hoveredRelicId = null;
    hoveredSynergyTag = null;
    hoveredDownsideLedger = false;
    syncRelicPopover();
  };

  const onRelicFocusIn = (event: FocusEvent): void => {
    if (destroyed || mixerOpen) {
      return;
    }
    const btn = findRelicButton(event.target);
    if (!btn) {
      return;
    }
    hoveredSynergyTag = null;
    hoveredDownsideLedger = false;
    hoveredRelicId = readHudDataAttrSafe(btn, 'relicId', 'data-relic-id');
    syncRelicPopover();
  };

  const onRelicPanelFocusOut = (event: FocusEvent): void => {
    if (destroyed || isTargetContainedIn(relicPanel, event.relatedTarget)) {
      return;
    }
    hoveredRelicId = null;
    hoveredSynergyTag = null;
    hoveredDownsideLedger = false;
    syncRelicPopover();
  };

  const onDownsideLedgerScroll = (): void => {
    if (
      destroyed ||
      !lastRenderedDownsideLedger ||
      relicPopover.hidden ||
      popDownsideLedgerList.hidden
    ) {
      setDownsideLedgerFadeBottom(false);
      return;
    }
    // R69-B8M ([R134-2]): Zero-reflow scroll sync from cached rAF dimensions (reads ONLY scrollTop),
    // then coalesces authoritative measurement into a single rAF like onRelicListScroll.
    if (lastMeasuredDownsideClientH > 0 && lastMeasuredDownsideScrollH > 0) {
      let scrollT = 0;
      try {
        const rawSt = popDownsideLedgerList.scrollTop;
        scrollT = typeof rawSt === 'number' && Number.isFinite(rawSt) ? rawSt : 0;
      } catch {
        setDownsideLedgerFadeBottom(false);
        return;
      }
      const overflow = lastMeasuredDownsideScrollH - lastMeasuredDownsideClientH > 2;
      const moreBelow = overflow && lastMeasuredDownsideScrollH - lastMeasuredDownsideClientH - scrollT > 4;
      setDownsideLedgerFadeBottom(moreBelow);
      scheduleDownsideLedgerOverflowSync();
      return;
    }
    if (
      typeof window !== 'undefined' &&
      window !== null &&
      typeof window.requestAnimationFrame === 'function'
    ) {
      scheduleDownsideLedgerOverflowSync();
      return;
    }
    syncDownsideLedgerFadeBottom();
  };

  const onRelicListScroll = (): void => {
    if (destroyed || currentRelics.length === 0 || relicList.hidden) {
      return;
    }
    // R69-B7U [R105 P2-2]: Preserve synchronous boundary flip on scroll while eliminating
    // ratio-estimated +1->+N text flicker by reusing lastAuthoritativeRelicHiddenCount until
    // the coalesced rAF commits exact child-rect counts (0 mid-scroll DOM writes/reflows).
    if (lastMeasuredRelicClientH > 0 && lastMeasuredRelicScrollH > 0) {
      const rawScrollT = relicList.scrollTop;
      const scrollT =
        typeof rawScrollT === 'number' && Number.isFinite(rawScrollT) ? rawScrollT : 0;
      const hasBottomOverflow =
        lastMeasuredRelicScrollH - lastMeasuredRelicClientH - scrollT > 2;
      if (hasBottomOverflow !== lastRelicListOverflow) {
        if (!hasBottomOverflow) {
          commitRelicListOverflowDom({ overflow: false, hiddenCount: 0, unmeasured: false });
        } else {
          const restoredCount = Math.min(
            Math.max(0, currentRelics.length - 1),
            Math.max(0, lastAuthoritativeRelicHiddenCount),
          );
          commitRelicListOverflowDom({
            overflow: true,
            hiddenCount: restoredCount,
            unmeasured: false,
          });
        }
      }
    }
    scheduleRelicListOverflowSync();
  };

  const onSynergyStripScroll = (): void => {
    if (destroyed || currentActiveSynergies.length === 0 || synergyStrip.hidden) {
      return;
    }
    // R69-B7Q [8c068d0e P1-3]: Zero-reflow immediate scroll sync from cached rAF overflow origin
    // (reads ONLY scrollLeft, zero sync getBoundingClientRect/clientWidth/scrollWidth), then
    // coalesces authoritative rect measurement into a single rAF.
    if (lastMeasuredSynergyOverflowOrigin !== null) {
      const rawScrollL = synergyStrip.scrollLeft;
      const scrollL =
        typeof rawScrollL === 'number' && Number.isFinite(rawScrollL) ? rawScrollL : 0;
      const hasRightOverflow = lastMeasuredSynergyOverflowOrigin - scrollL > 2;
      if (lastSynergyStripOverflow !== hasRightOverflow) {
        if (!hasRightOverflow) {
          commitSynergyOverflowDom(false, 0);
        } else {
          const restoredCount = Math.min(
            Math.max(0, currentActiveSynergies.length - 1),
            Math.max(0, lastAuthoritativeSynergyHiddenCount),
          );
          commitSynergyOverflowDom(true, restoredCount);
        }
      }
    }
    scheduleSynergyStripOverflowSync();
  };

  relicList.addEventListener('click', onRelicClick);
  relicList.addEventListener('mouseover', onRelicPointerOver);
  relicList.addEventListener('scroll', onRelicListScroll, { passive: true });
  popDownsideLedgerList.addEventListener('scroll', onDownsideLedgerScroll, TARGET_POPOVER_SCROLL_OPTS);
  synergyStrip.addEventListener('click', onSynergyClick);
  synergyStrip.addEventListener('mouseover', onSynergyPointerOver);
  synergyStrip.addEventListener('focusin', onSynergyFocusIn);
  synergyStrip.addEventListener('scroll', onSynergyStripScroll, { passive: true });
  relicDownsideBadge.addEventListener('click', onDownsideClick);
  relicDownsideBadge.addEventListener('mouseover', onDownsidePointerOver);
  relicDownsideBadge.addEventListener('focusin', onDownsideFocusIn);
  relicPanel.addEventListener('mouseout', onRelicPanelPointerOut);
  relicList.addEventListener('focusin', onRelicFocusIn);
  relicPanel.addEventListener('focusout', onRelicPanelFocusOut);

  // =========================================================================
  // Battle Binding Telemetry & Action Strip Renderer
  // =========================================================================
  function renderBinding(
    battle: BattleView | null,
    suppressPactHint = false,
    codex?: CodexView | null,
    preRead?: BattleTargetPreReadScratch,
  ): void {
    const safeBattleRec = isSafeHudRecord(battle) ? battle : null;
    const rawBindingObj = safeBattleRec !== null ? safeHudProp<unknown>(safeBattleRec, 'binding', null) : null;
    const binding = isSafeHudRecord(rawBindingObj) ? (rawBindingObj as unknown as BattleView['binding']) : null;
    if (!battle || safeBattleRec === null || binding === null) {
      if (
        lastBindingCleared &&
        bindingBar.hidden &&
        inspectedSkillSlot === null &&
        skillPopover.hidden
      ) {
        return;
      }
      setBindingBarHidden(true);
      currentActiveSkills = EMPTY_SKILLS;
      scratchSkillRowTargets.length = 0;
      scratchSkillNames.length = 0;
      scratchSkillKeyHints.length = 0;
      scratchSkillCastables.length = 0;
      scratchSkillBlockedReasons.length = 0;
      currentActiveAllyElement = null;
      currentBattleLivingFoeCount = 0;
      lastBattleTargetKey = '';
      lastBindingHeaderKey = '';
      lastConditionPillKey = '';
      if (lastBindingCodexKey !== 'hidden') {
        lastBindingCodexKey = 'hidden';
        bindingCodexPill.hidden = true;
        bindingCodexPill.textContent = '';
        bindingCodexPill.title = '';
        bindingCodexPill.removeAttribute('aria-label');
        bindingCodexPill.className = 'nc-binding-codex-pill';
      }
      if (lastBindingTargetMetaKey !== '') {
        lastBindingTargetMetaKey = '';
        bindingTargetMeta.hidden = true;
        bindingTargetMeta.textContent = '';
        bindingTargetMeta.title = '';
        bindingTargetMeta.removeAttribute('aria-label');
        bindingTargetMeta.className = 'nc-binding-target-meta nc-num';
      }
      if (lastPactSetupHintKey !== '') {
        lastPactSetupHintKey = '';
        pactHintStrip.hidden = true;
        pactHintStrip.textContent = '';
        pactHintStrip.title = '';
        pactHintStrip.removeAttribute('aria-label');
        delete pactHintStrip.dataset.shiftPactTag;
        pactHintStrip.className = 'nc-pact-hint-strip nc-num';
      }
      if (lastBindingFillTransform !== 'scaleX(0)') {
        lastBindingFillTransform = 'scaleX(0)';
        bindingFill.style.transform = 'scaleX(0)';
      }
      if (lastBindingFactorsCompact) {
        lastBindingFactorsCompact = false;
        setElementClass(bindingFactors, 'nc-binding-factors--compact', false);
      }
      if (lastFactorBonusKey !== '0|0') {
        lastFactorBonusKey = '0|0';
        factorBonusChip.hidden = true;
        factorBonusChip.tabIndex = -1;
        factorBonusChip.removeAttribute('aria-describedby');
        factorBonusChip.setAttribute('aria-expanded', 'false');
        factorBonusChip.textContent = '';
        factorBonusChip.title = '';
        factorBonusChip.removeAttribute('aria-label');
        factorBonusChip.className = 'nc-factor-chip nc-num';
      }
      // Core [R155-Play-4] / [R158-Play-2]: Hide & disable action bar and skill/pact/flee buttons
      // whenever battle is absent (including post-battle outro) so zero empty enabled buttons linger.
      battleActions.hidden = true;
      pactSlot.hidden = true;
      pactBtn.hidden = true;
      pactBtn.disabled = true;
      fleeBtn.hidden = true;
      fleeBtn.disabled = true;
      for (let i = 0; i < skillSlotRefs.length; i += 1) {
        const slot = skillSlotRefs[i];
        if (slot) {
          slot.wrap.hidden = true;
          slot.btn.hidden = true;
          slot.btn.disabled = true;
        }
        if (lastSkillSlotKeys[i] !== '') {
          lastSkillSlotKeys[i] = '';
          if (slot) {
            setElementClass(slot.wrap, 'nc-skill-slot--interrupt', false);
            setElementClass(slot.wrap, 'nc-skill-slot--disabled', false);
            slot.wrap.title = '';
            setElementClass(slot.btn, 'nc-battle-action-btn--has-badge', false);
            setElementClass(slot.btn, 'nc-battle-action-btn--structured', false);
            if (slot.btn.children.length > 0) {
              slot.btn.replaceChildren();
            }
            slot.btn.textContent = '';
            slot.btn.title = '';
            slot.btn.removeAttribute('aria-description');
            delete slot.btn.dataset.skillIndex;
            delete slot.btn.dataset.skillElement;
            delete slot.btn.dataset.crossElement;
          }
        }
      }
      lastPactBtnKey = '';
      lastFleeBtnKey = '';
      targetBtn.hidden = true;
      targetBtn.disabled = true;
      if (lastTargetBtnKey !== 'hidden') {
        lastTargetBtnKey = 'hidden';
      }
      if (lastBattleActionsDense) {
        lastBattleActionsDense = false;
        setElementClass(battleActions, 'nc-battle-actions--dense', false);
      }
      applyBattleCadenceLocked(false);
      if (lastBattleActionHintKey !== 'hidden') {
        lastBattleActionHintKey = 'hidden';
        battleActionHint.hidden = true;
        battleActionHint.title = '';
      }
      currentInspectedBattle = null;
      lastResolvedHasLockedTarget = false;
      lastTrackedLockedTargetSig = '';
      closeSkillPopover(true);
      closeTargetPopover();
      resetBattleLogCache();
      closeBattleLogDrawer();
      closePactPopover(true);
      lastBindingCleared = true;
      return;
    }
    lastBindingCleared = false;

    // R69-B8V R2 ([R146-1][R147-2][P1]) + R69-B9E ([R159-1][P0]): Single-read snapshots & Symbol-safe target header key
    const battleHasExplicitTarget =
      preRead?.hasReadExplicitTarget === true
        ? preRead.hasExplicitTarget === true
        : safeHudProp<unknown>(battle, 'hasExplicitTarget', undefined) === true;
    const rawSelectedTargetName =
      preRead?.hasSelectedTargetName === true
        ? preRead.selectedTargetName
        : safeHudProp<unknown>(battle, 'selectedTargetName', undefined);
    const selectedTargetName =
      typeof rawSelectedTargetName === 'string' ? rawSelectedTargetName : undefined;
    const rawSelectedTargetRow =
      preRead?.hasSelectedTargetRow === true
        ? preRead.selectedTargetRow
        : safeHudProp<unknown>(battle, 'selectedTargetRow', undefined);
    const selectedTargetRow: BattleView['selectedTargetRow'] =
      rawSelectedTargetRow === 'front' || rawSelectedTargetRow === 'back'
        ? rawSelectedTargetRow
        : undefined;
    const rawBindingTargetInstanceId =
      preRead?.hasPreRead === true
        ? preRead.targetInstanceId
        : safeHudProp<unknown>(binding, 'targetInstanceId', '');
    const bindingTargetInstanceId =
      typeof rawBindingTargetInstanceId === 'string' ? rawBindingTargetInstanceId : '';
    const rawBindingTargetName = safeHudProp<unknown>(binding, 'targetName', '');
    const safeBindingTargetName = typeof rawBindingTargetName === 'string' ? rawBindingTargetName : '';
    const bindingConditionMet = Boolean(safeHudProp<unknown>(binding, 'conditionMet', false));

    const nextBattleTargetKey = `${selectedTargetName ?? ''}|${selectedTargetRow ?? ''}|${bindingTargetInstanceId}|${safeBindingTargetName}`;
    const targetChanged =
      lastBattleTargetKey !== '' && lastBattleTargetKey !== nextBattleTargetKey;
    lastBattleTargetKey = nextBattleTargetKey;

    setBindingBarHidden(false);
    const rawFoesList = safeHudProp<unknown>(battle, 'foes', null);
    const foesList: readonly UnitView[] = safeIsArray(rawFoesList)
      ? (rawFoesList as readonly UnitView[])
      : [];
    const foesLimit = safeBoundedLength(foesList, MAX_HUD_BATTLE_UNITS);
    const rawAlliesList = safeHudProp<unknown>(battle, 'allies', null);
    const alliesList: readonly UnitView[] = safeIsArray(rawAlliesList)
      ? (rawAlliesList as readonly UnitView[])
      : [];
    const alliesLimit = safeBoundedLength(alliesList, MAX_HUD_BATTLE_UNITS);
    const rawActiveSkills = safeHudProp<unknown>(battle, 'activeSkills', null);
    const activeSkillsList: readonly SkillSlotView[] | null = safeIsArray(rawActiveSkills)
      ? (rawActiveSkills as readonly SkillSlotView[])
      : null;
    currentActiveSkills = activeSkillsList ?? EMPTY_SKILLS;

    // Compact in-battle target Codex status pill (✦ 新种 / ✓ 已入谱), memoized for 0 steady-frame writes
    const rawTargetSpeciesId = safeHudProp<unknown>(binding, 'targetSpeciesId', '');
    let resolvedTargetSpeciesId =
      typeof rawTargetSpeciesId === 'string' ? rawTargetSpeciesId.trim() : '';
    let matchedSpeciesFoe = resolvedTargetSpeciesId.length > 0;
    let scannedLivingFoeCount = 0;
    let hasLivingFrontFoe = false;
    let firstLivingFoe: UnitView | undefined;
    for (let i = 0; i < foesLimit; i += 1) {
      if (!safeHudHasIndex(foesList, i)) {
        continue;
      }
      const foeRaw = safeHudProp<unknown>(foesList, String(i), null);
      if (!isSafeHudRecord(foeRaw)) {
        continue;
      }
      const foe = foeRaw as unknown as UnitView;
      if (!matchedSpeciesFoe && safeHudProp<unknown>(foeRaw, 'instanceId', undefined) === bindingTargetInstanceId) {
        const rawFoeSpecies = safeHudProp<unknown>(foeRaw, 'speciesId', '');
        resolvedTargetSpeciesId = typeof rawFoeSpecies === 'string' ? rawFoeSpecies.trim() : '';
        matchedSpeciesFoe = true;
      }
      const foeHp = safeInt(safeHudProp<number>(foeRaw, 'hp', 0), 0);
      if (foeHp > 0) {
        scannedLivingFoeCount += 1;
        if (firstLivingFoe === undefined) {
          firstLivingFoe = foe;
        }
        if (!hasLivingFrontFoe && safeHudProp<unknown>(foeRaw, 'row', undefined) === 'front') {
          hasLivingFrontFoe = true;
        }
      }
    }
    const rawLivingFoeCount = safeHudProp<unknown>(battle, 'livingFoeCount', undefined);
    const livingFoeCount =
      typeof rawLivingFoeCount === 'number' && Number.isFinite(rawLivingFoeCount)
        ? Math.max(0, Math.floor(rawLivingFoeCount))
        : scannedLivingFoeCount;
    currentBattleLivingFoeCount = livingFoeCount;
    let matchedCodexBoundCount = -1;
    const codexEntries = codex != null ? safeHudProp<unknown>(codex, 'entries', null) : null;
    if (resolvedTargetSpeciesId.length > 0 && safeIsArray(codexEntries)) {
      const codexEntriesLimit = safeBoundedLength(codexEntries, MAX_HUD_CODEX_ENTRIES);
      for (let i = 0; i < codexEntriesLimit; i += 1) {
        if (!safeHudHasIndex(codexEntries, i)) {
          continue;
        }
        const entry = safeHudProp<unknown>(codexEntries, String(i), null);
        if (
          isSafeHudRecord(entry) &&
          safeHudProp<unknown>(entry, 'speciesId', undefined) === resolvedTargetSpeciesId
        ) {
          matchedCodexBoundCount = safeInt(safeHudProp<number>(entry, 'boundCount', 0), 0);
          break;
        }
      }
    }
    const nextBindingCodexKey =
      matchedCodexBoundCount < 0
        ? 'hidden'
        : matchedCodexBoundCount > 0
          ? `b\u0000${safeBindingTargetName}\u0000${matchedCodexBoundCount}`
          : `n\u0000${safeBindingTargetName}`;
    if (nextBindingCodexKey !== lastBindingCodexKey) {
      lastBindingCodexKey = nextBindingCodexKey;
      if (matchedCodexBoundCount < 0) {
        bindingCodexPill.hidden = true;
        bindingCodexPill.textContent = '';
        bindingCodexPill.title = '';
        bindingCodexPill.removeAttribute('aria-label');
        bindingCodexPill.className = 'nc-binding-codex-pill';
      } else if (matchedCodexBoundCount === 0) {
        const newTip = `未入兽谱新种「${safeBindingTargetName}」· 成功结契可收录入谱并永久提升兽谱共鸣`;
        bindingCodexPill.hidden = false;
        bindingCodexPill.className = 'nc-binding-codex-pill nc-binding-codex-pill--new';
        bindingCodexPill.textContent = '✦ 新种';
        bindingCodexPill.title = newTip;
        bindingCodexPill.setAttribute('aria-label', newTip);
      } else {
        const boundTip = `「${safeBindingTargetName}」已收录入兽谱（已结契 ${matchedCodexBoundCount} 次）`;
        bindingCodexPill.hidden = false;
        bindingCodexPill.className = 'nc-binding-codex-pill nc-binding-codex-pill--bound';
        bindingCodexPill.textContent = '✓ 已入谱';
        bindingCodexPill.title = boundTip;
        bindingCodexPill.setAttribute('aria-label', boundTip);
      }
    }

    const metaEl = safeHudProp<NonNullable<BattleView['binding']>['targetElement']>(binding, 'targetElement', undefined);
    const metaRow = safeHudProp<NonNullable<BattleView['binding']>['targetRow']>(binding, 'targetRow', undefined);
    const rawTargetShield = safeHudProp<number | undefined>(binding, 'targetShield', undefined);
    const metaShield = rawTargetShield !== undefined ? safeInt(rawTargetShield, 0) : undefined;
    const rawTargetHp = safeHudProp<number | undefined>(binding, 'targetHp', undefined);
    const metaHp = rawTargetHp !== undefined ? safeInt(rawTargetHp, 0) : undefined;
    const rawTargetMaxHp = safeHudProp<number | undefined>(binding, 'targetMaxHp', undefined);
    const metaMaxHp = rawTargetMaxHp !== undefined ? safeInt(rawTargetMaxHp, 1) : undefined;
    const hasLivingFoe = scannedLivingFoeCount > 0;
    const frontCleared = hasLivingFoe && !hasLivingFrontFoe;

    // R69-B8V R2 ([R147-1/2][P1]): Reuse mount-scoped skill scratch arrays (0 per-frame array allocs, single-read rowTarget/name/keyHint/castable/blockedReason)
    const activeSkillsCount =
      activeSkillsList !== null ? safeBoundedLength(activeSkillsList, MAX_HUD_ACTIVE_SKILLS) : 0;
    let backSnipeCount = 0;
    let firstBackSnipeKey = '';
    let backSnipeKeysLabel = '';
    if (activeSkillsList !== null) {
      for (let i = 0; i < activeSkillsCount; i += 1) {
        const rawSk = safeHudHasIndex(activeSkillsList, i)
          ? safeHudProp<unknown>(activeSkillsList, String(i), undefined)
          : undefined;
        const sk = isSafeHudRecord(rawSk) ? rawSk : null;
        const rawSkRowTarget =
          sk !== null ? safeHudProp<unknown>(sk, 'rowTarget', undefined) : undefined;
        const skRowTarget: SkillSlotView['rowTarget'] =
          rawSkRowTarget === 'back' || rawSkRowTarget === 'front' ? rawSkRowTarget : undefined;
        const rawSkName =
          sk !== null ? safeHudProp<unknown>(sk, 'name', undefined) : undefined;
        const skName = typeof rawSkName === 'string' ? rawSkName : undefined;
        const rawSkKeyHint =
          sk !== null ? safeHudProp<unknown>(sk, 'keyHint', undefined) : undefined;
        const skKeyHint = typeof rawSkKeyHint === 'string' ? rawSkKeyHint : undefined;
        const skCastable =
          sk !== null ? safeHudProp<unknown>(sk, 'castable', true) !== false : true;
        const rawSkBlocked =
          sk !== null ? safeHudProp<unknown>(sk, 'blockedReason', undefined) : undefined;
        const skBlockedReason = typeof rawSkBlocked === 'string' ? rawSkBlocked.trim() : '';
        scratchSkillRowTargets[i] = skRowTarget;
        scratchSkillNames[i] = skName;
        scratchSkillKeyHints[i] = skKeyHint;
        scratchSkillCastables[i] = skCastable;
        scratchSkillBlockedReasons[i] = skBlockedReason;
        if (
          sk != null &&
          (skRowTarget === 'back' || (typeof skName === 'string' && skName.endsWith('·后')))
        ) {
          const rawHint = typeof skKeyHint === 'string' ? skKeyHint.trim() : undefined;
          const hint =
            rawHint !== undefined && rawHint.length > 0
              ? rawHint
              : (DEFAULT_SKILL_KEYS[i] ?? String(i + 1));
          const keyToken = `[${hint}]`;
          if (
            backSnipeKeysLabel !== keyToken &&
            !backSnipeKeysLabel.startsWith(`${keyToken}/`) &&
            !backSnipeKeysLabel.endsWith(`/${keyToken}`) &&
            !backSnipeKeysLabel.includes(`/${keyToken}/`)
          ) {
            if (backSnipeCount === 0) {
              firstBackSnipeKey = keyToken;
              backSnipeKeysLabel = keyToken;
            } else {
              backSnipeKeysLabel += `/${keyToken}`;
            }
            backSnipeCount += 1;
          }
        }
      }
    }
    if (scratchSkillRowTargets.length > activeSkillsCount) {
      scratchSkillRowTargets.length = activeSkillsCount;
    }
    if (scratchSkillNames.length > activeSkillsCount) {
      scratchSkillNames.length = activeSkillsCount;
    }
    if (scratchSkillKeyHints.length > activeSkillsCount) {
      scratchSkillKeyHints.length = activeSkillsCount;
    }
    if (scratchSkillCastables.length > activeSkillsCount) {
      scratchSkillCastables.length = activeSkillsCount;
    }
    if (scratchSkillBlockedReasons.length > activeSkillsCount) {
      scratchSkillBlockedReasons.length = activeSkillsCount;
    }
    const hasBackSnipe = backSnipeCount > 0;
    const backSnipePhrase = hasBackSnipe ? `${backSnipeKeysLabel} 越排满伤` : '';
    const isPrimaryOnlyBackSnipe = backSnipeCount === 1 && firstBackSnipeKey === '[J]';
    const backMetaMode =
      metaRow !== 'back'
        ? 'front'
        : frontCleared
          ? 'back_exposed'
          : hasBackSnipe
            ? `back_snipe:${backSnipeKeysLabel}`
            : 'back_guarded';
    const safeMetaElLabel = getSafeElementLabel(metaEl);
    const nextTargetMetaKey = `${safeBindingTargetName}|${safeMetaElLabel}|${metaRow ?? ''}|${backMetaMode}|${metaShield ?? ''}|${metaHp ?? ''}|${metaMaxHp ?? ''}`;
    if (lastBindingTargetMetaKey !== nextTargetMetaKey) {
      lastBindingTargetMetaKey = nextTargetMetaKey;
      const metaParts: string[] = [];
      if (safeMetaElLabel.length > 0) {
        metaParts.push(`${safeMetaElLabel}行`);
      }
      if (metaRow !== undefined) {
        if (metaRow === 'back') {
          metaParts.push(
            frontCleared
              ? '后100%'
              : hasBackSnipe
                ? isPrimaryOnlyBackSnipe
                  ? '后60%·越排满'
                  : `后60%·${backSnipePhrase}`
                : '后60%',
          );
        } else {
          metaParts.push('前排');
        }
      }
      if (metaShield !== undefined && metaShield > 0) {
        metaParts.push(`盾${metaShield}`);
      }
      if (metaParts.length > 0) {
        bindingTargetMeta.hidden = false;
        bindingTargetMeta.textContent = metaParts.join(' · ');
        bindingTargetMeta.className =
          metaRow === 'back'
            ? 'nc-binding-target-meta nc-binding-target-meta--back nc-num'
            : 'nc-binding-target-meta nc-num';
        const tipParts: string[] = [safeBindingTargetName];
        if (safeMetaElLabel.length > 0) tipParts.push(`${safeMetaElLabel}行`);
        if (metaRow !== undefined) {
          tipParts.push(
            metaRow === 'back'
              ? frontCleared
                ? '后排（单攻60% / 群攻85% / 越排100% · 前排已清当前满伤100%）'
                : '后排（单攻60% / 群攻85% / 越排100%）'
              : '前排',
          );
          if (metaRow === 'back' && !frontCleared && hasBackSnipe) {
            tipParts.push(backSnipePhrase);
          }
        }
        if (metaHp !== undefined && metaMaxHp !== undefined) {
          tipParts.push(`气血 ${metaHp}/${metaMaxHp}`);
        }
        if (metaShield !== undefined && metaShield > 0) {
          tipParts.push(`护盾 ${metaShield}`);
        }
        const fullMetaTip = tipParts.join(' · ');
        bindingTargetMeta.title = fullMetaTip;
        bindingTargetMeta.setAttribute('aria-label', fullMetaTip);
      } else {
        bindingTargetMeta.hidden = true;
        bindingTargetMeta.textContent = '';
        bindingTargetMeta.title = '';
        bindingTargetMeta.removeAttribute('aria-label');
        bindingTargetMeta.className = 'nc-binding-target-meta nc-num';
      }
    }
    const safeBattleTurn = safeInt(safeHudProp<number>(battle, 'turn', 1), 1);
    const rawBattleEnrage = safeHudProp<number | undefined>(battle, 'enemyEnrageStacks', undefined);
    const rawBindingEnrage =
      rawBattleEnrage !== undefined
        ? rawBattleEnrage
        : safeHudProp<number>(binding, 'enrageStacks', 0);
    const enrageStacks = safeInt(rawBindingEnrage, 0);
    const chance = clampPct(safeInt(safeHudProp<number>(binding, 'chancePct', 0), 0));
    const rawAttemptsRem = safeHudProp<unknown>(binding, 'attemptsRemaining', undefined);
    const attemptsRem = typeof rawAttemptsRem === 'number' ? rawAttemptsRem : undefined;
    const rawMaxAttempts = safeHudProp<unknown>(binding, 'maxAttempts', undefined);
    const maxAttempts = typeof rawMaxAttempts === 'number' ? rawMaxAttempts : undefined;
    const attemptsHeaderKey =
      attemptsRem !== undefined && maxAttempts !== undefined
        ? `${safeInt(attemptsRem, 0)}/${safeInt(maxAttempts, 1)}`
        : 'none';
    const nextBindingHeaderKey =
      `${safeBindingTargetName}\u0000${safeBattleTurn}\u0000${enrageStacks}\u0000${chance}\u0000${attemptsHeaderKey}`;
    if (nextBindingHeaderKey !== lastBindingHeaderKey) {
      lastBindingHeaderKey = nextBindingHeaderKey;
      bindingTargetName.textContent = safeBindingTargetName;
      bindingTurnTag.textContent = `第 ${safeBattleTurn} 回合`;
      bindingTurnTag.hidden = false;
      if (enrageStacks > 0) {
        bindingEnragePill.hidden = false;
        bindingEnragePill.textContent = `▲ 激怒×${enrageStacks}`;
      } else {
        bindingEnragePill.hidden = true;
      }
      if (attemptsRem !== undefined && maxAttempts !== undefined) {
        bindingChancePrefix.textContent = '结契率';
        bindingChanceRem.textContent = `（余 ${safeInt(attemptsRem, 0)}/${safeInt(maxAttempts, 1)}）`;
        bindingChanceRem.hidden = false;
      } else {
        bindingChancePrefix.textContent = '结契成功率';
        bindingChanceRem.textContent = '';
        bindingChanceRem.hidden = true;
      }
      bindingChanceVal.textContent = `${chance}%`;
      bindingTrack.setAttribute('aria-valuenow', String(chance));
    }
    const chanceRatio = formatScaleRatio(chance / 100);
    const nextBindingFillTransform = `scaleX(${chanceRatio})`;
    if (lastBindingFillTransform !== nextBindingFillTransform) {
      lastBindingFillTransform = nextBindingFillTransform;
      bindingFill.style.transform = nextBindingFillTransform;
    }

    let validAllyCount = 0;
    let activeAllyUnit: UnitView | undefined;
    for (let i = 0; i < alliesLimit; i += 1) {
      if (!safeHudHasIndex(alliesList, i)) {
        continue;
      }
      const rawAlly = safeHudProp<unknown>(alliesList, String(i), null);
      if (isSafeHudRecord(rawAlly)) {
        validAllyCount += 1;
        if (activeAllyUnit === undefined && safeHudProp<unknown>(rawAlly, 'isActive', false)) {
          activeAllyUnit = rawAlly as unknown as UnitView;
        }
      }
    }
    const rawActiveAllyElement =
      activeAllyUnit !== undefined
        ? safeHudProp<ElementId | undefined>(activeAllyUnit, 'element', undefined)
        : undefined;
    const activeAllyElement: ElementId | null = isValidElementId(rawActiveAllyElement)
      ? rawActiveAllyElement
      : null;
    currentActiveAllyElement = activeAllyElement;
    // R69-B8V R2 ([AUD-11Q-4][P1]): Match combat.ts:3959-3966 — require an explicit living active ally with finite hp > 0
    const rawActiveAllyHp =
      activeAllyUnit !== undefined ? safeHudProp<unknown>(activeAllyUnit, 'hp', undefined) : undefined;
    const activeAllyAlive =
      activeAllyUnit !== undefined &&
      typeof rawActiveAllyHp === 'number' &&
      Number.isFinite(rawActiveAllyHp) &&
      rawActiveAllyHp > 0;
    const attemptsExhausted = attemptsRem !== undefined && attemptsRem <= 0;

    const rawBondConditionLabel = safeTrim(safeHudProp<unknown>(binding, 'bondConditionLabel', ''));
    const hasBondCondition = rawBondConditionLabel.length > 0;
    const progressText = safeTrim(safeHudProp<unknown>(binding, 'bondConditionProgress', ''));
    const hasBondProgress = progressText.length > 0;
    const progressSuffix =
      hasBondProgress && !hasEmbeddedBondProgress(rawBondConditionLabel, progressText)
        ? `（${progressText}）`
        : '';
    const conditionText = hasBondCondition
      ? bindingConditionMet
        ? activeAllyAlive || attemptsExhausted
          ? `✓ 条件达成：${rawBondConditionLabel}${progressSuffix}`
          : `✓ 条件达成：${rawBondConditionLabel}${progressSuffix}（需先换存活主战）`
        : `✕ 未满足：${rawBondConditionLabel}${progressSuffix}`
      : '';

    const rawBreakdown = safeHudProp<unknown>(binding, 'breakdown', null);
    const breakdown = isSafeHudRecord(rawBreakdown)
      ? (rawBreakdown as unknown as NonNullable<NonNullable<BattleView['binding']>['breakdown']>)
      : null;
    const rawBonusPct =
      breakdown !== null
        ? safeHudProp<number | undefined>(breakdown, 'relicAffixBonusPct', undefined)
        : undefined;
    const bonusPct = rawBonusPct !== undefined ? safeSignedInt(rawBonusPct, 0) : 0;
    const hasBonus = bonusPct !== 0;
    // R69-B9G ([R161-1] & Core [R156-Play-1]): Ultra-long >=32-char warnings (e.g., element-unreachable)
    // promote to full-width wrap + compact factor chips while preserving r51-b's 29-char Boss contract.
    const isLongCondition = hasBondCondition && conditionText.length >= 32;
    const useCompactContainer = hasBondCondition && (hasBonus || isLongCondition);
    const useCompactLabels =
      useCompactContainer && (conditionText.length >= 16 || hasBondProgress);

    if (useCompactContainer !== lastBindingFactorsCompact) {
      lastBindingFactorsCompact = useCompactContainer;
      setElementClass(bindingFactors, 'nc-binding-factors--compact', useCompactContainer);
    }

    const rawBasePct =
      breakdown !== null ? safeHudProp<number | undefined>(breakdown, 'basePct', undefined) : undefined;
    const basePctVal = rawBasePct !== undefined ? safeInt(rawBasePct, 0) : null;
    const nextFactorBaseKey =
      basePctVal !== null ? `${basePctVal}|${useCompactLabels ? 1 : 0}` : 'hidden';
    if (nextFactorBaseKey !== lastFactorBaseKey) {
      lastFactorBaseKey = nextFactorBaseKey;
      if (basePctVal !== null) {
        factorBaseChip.hidden = false;
        factorBaseChip.textContent = useCompactLabels
          ? `基础${basePctVal}%`
          : `基础 ${basePctVal}%`;
        const baseTip = `基础结契率 ${basePctVal}%`;
        factorBaseChip.title = baseTip;
        factorBaseChip.setAttribute('aria-label', baseTip);
      } else {
        factorBaseChip.hidden = true;
        factorBaseChip.textContent = '';
        factorBaseChip.title = '';
        factorBaseChip.removeAttribute('aria-label');
      }
    }

    if (breakdown === null) {
      if (lastFactorWeakKey !== 'hidden') {
        lastFactorWeakKey = 'hidden';
        factorWeakChip.hidden = true;
        factorWeakText.textContent = '';
        factorWeakChip.title = '';
        factorWeakChip.removeAttribute('aria-label');
      }
      if (lastFactorClanKey !== 'hidden') {
        lastFactorClanKey = 'hidden';
        factorClanChip.hidden = true;
        factorClanText.textContent = '';
        factorClanChip.title = '';
        factorClanChip.removeAttribute('aria-label');
      }
      if (lastFactorHostKey !== 'hidden') {
        lastFactorHostKey = 'hidden';
        factorHostChip.hidden = true;
        factorHostText.textContent = '';
        factorHostChip.title = '';
        factorHostChip.removeAttribute('aria-label');
      }
    } else {
      const weakBonus = safeSignedInt(
        safeHudProp<number>(breakdown, 'weaknessBonusPct', 0),
        0,
      );
      const sameClanCount = safeInt(
        safeHudProp<number>(breakdown, 'sameClanCount', 0),
        0,
      );
      const sameClanBonus = safeSignedInt(
        safeHudProp<number>(breakdown, 'sameClanBonusPct', 0),
        0,
      );
      const hostilityPenalty = Math.abs(
        safeSignedInt(safeHudProp<number>(breakdown, 'hostilityPenaltyPct', 0), 0),
      );

      const weakSigned = weakBonus >= 0 ? `+${weakBonus}` : String(weakBonus);
      const nextFactorWeakKey = `${weakBonus}|${useCompactLabels ? 1 : 0}`;
      if (nextFactorWeakKey !== lastFactorWeakKey) {
        lastFactorWeakKey = nextFactorWeakKey;
        factorWeakChip.hidden = false;
        factorWeakText.textContent = useCompactLabels
          ? `▲弱${weakSigned}%`
          : `▲ 虚弱 ${weakSigned}%`;
        const weakTip = `目标虚弱结契加成（${weakSigned}%）`;
        factorWeakChip.title = weakTip;
        factorWeakChip.setAttribute('aria-label', weakTip);
      }

      const clanSigned = sameClanBonus >= 0 ? `+${sameClanBonus}` : String(sameClanBonus);
      const nextFactorClanKey = `${sameClanCount}|${sameClanBonus}|${useCompactLabels ? 1 : 0}`;
      if (nextFactorClanKey !== lastFactorClanKey) {
        lastFactorClanKey = nextFactorClanKey;
        factorClanChip.hidden = false;
        factorClanText.textContent = useCompactLabels
          ? `▲同×${sameClanCount}${clanSigned}%`
          : `▲ 同族×${sameClanCount} ${clanSigned}%`;
        const clanTip = `队伍同族结契加成（同族×${sameClanCount}，${clanSigned}%）`;
        factorClanChip.title = clanTip;
        factorClanChip.setAttribute('aria-label', clanTip);
      }

      const rawFloorHostility = safeHudProp<unknown>(breakdown, 'floorHostility', undefined);
      const rawTargetHostility = safeHudProp<unknown>(breakdown, 'targetHostility', undefined);
      const hasDetailedHostility =
        (typeof rawFloorHostility === 'number' && Number.isFinite(rawFloorHostility)) ||
        (typeof rawTargetHostility === 'number' && Number.isFinite(rawTargetHostility));
      const safeFloorH =
        typeof rawFloorHostility === 'number' && Number.isFinite(rawFloorHostility)
          ? safeInt(rawFloorHostility, 0)
          : null;
      const safeTargetH =
        typeof rawTargetHostility === 'number' && Number.isFinite(rawTargetHostility)
          ? safeInt(rawTargetHostility, 0)
          : null;
      const rawEffectiveHostility = safeHudProp<unknown>(binding, 'effectiveHostility', undefined);
      const safeEffectiveH =
        typeof rawEffectiveHostility === 'number' && Number.isFinite(rawEffectiveHostility)
          ? safeInt(rawEffectiveHostility, 0)
          : safeFloorH !== null || safeTargetH !== null
            ? Math.max(0, (safeFloorH ?? 0) + (safeTargetH ?? 0))
            : null;
      const nextFactorHostKey = hasDetailedHostility
        ? `${hostilityPenalty}|${useCompactLabels ? 1 : 0}|d|${safeEffectiveH ?? 'n'}|${safeFloorH ?? 'n'}|${safeTargetH ?? 'n'}`
        : `${hostilityPenalty}|${useCompactLabels ? 1 : 0}`;
      if (nextFactorHostKey !== lastFactorHostKey) {
        lastFactorHostKey = nextFactorHostKey;
        factorHostChip.hidden = false;
        factorHostText.textContent = useCompactLabels
          ? `▼敌-${hostilityPenalty}%`
          : `▼ 敌意 -${hostilityPenalty}%`;
        let hostTip: string;
        if (hasDetailedHostility && safeEffectiveH !== null) {
          const sourceDetail =
            safeFloorH !== null && safeTargetH !== null
              ? `目标单体敌意 ${safeTargetH} + 本层敌意 ${safeFloorH}，含初始、遗物战内敌意与战中激怒`
              : safeTargetH !== null
                ? `目标单体敌意 ${safeTargetH}，含初始、遗物战内敌意与战中激怒`
                : `含本层敌意 ${safeFloorH} 与目标自身敌意`;
          hostTip = `综合敌意 ${safeEffectiveH}（${sourceDetail}），压低结契率 -${hostilityPenalty}%（约每 2 点敌意 -1%）；结契失败会推高敌意，可通过安抚技缓和目标敌意或于憩息火盆敛息降低本层敌意`;
        } else {
          hostTip = `综合敌意（本层敌意 + 目标自身敌意）带来的结契减益（-${hostilityPenalty}%；结契失败会推高敌意，可通过安抚技或火盆敛息降低）`;
        }
        factorHostChip.title = hostTip;
        factorHostChip.setAttribute('aria-label', hostTip);
      }
    }

    const rawBonusDetails = isSafeHudRecord(breakdown)
      ? safeHudProp<unknown>(breakdown, 'relicAffixBonusDetails', undefined)
      : undefined;
    const bonusDetails: string[] = [];
    if (safeIsArray(rawBonusDetails)) {
      const bonusDetailsLimit = safeBoundedLength(rawBonusDetails, MAX_HUD_BONUS_DETAILS);
      for (let i = 0; i < bonusDetailsLimit; i += 1) {
        if (!safeHudHasIndex(rawBonusDetails, i)) {
          continue;
        }
        const entry = safeHudProp<unknown>(rawBonusDetails, String(i), undefined);
        if (typeof entry === 'string') {
          const trimmed = entry.trim();
          if (trimmed.length > 0) {
            bonusDetails.push(trimmed);
          }
        }
      }
    }
    const bonusDetailsKey = bonusDetails.join('|');
    const nextFactorBonusKey = hasBonus
      ? `${bonusPct}|${useCompactLabels ? 1 : 0}|${bonusDetailsKey}`
      : '0|0';
    if (nextFactorBonusKey !== lastFactorBonusKey) {
      lastFactorBonusKey = nextFactorBonusKey;
      if (hasBonus) {
        factorBonusChip.hidden = false;
        factorBonusChip.className =
          bonusPct > 0
            ? 'nc-factor-chip nc-factor-chip--pos nc-factor-chip--interactive nc-num'
            : 'nc-factor-chip nc-factor-chip--neg nc-factor-chip--interactive nc-num';
        factorBonusChip.tabIndex = 0;
        factorBonusChip.setAttribute('aria-describedby', 'nc-pact-popover');
        factorBonusChip.setAttribute('aria-expanded', !pactPopover.hidden ? 'true' : 'false');
        factorBonusChip.textContent = useCompactLabels
          ? bonusPct > 0
            ? `▲契+${bonusPct}%`
            : `▼契${bonusPct}%`
          : bonusPct > 0
            ? `▲ 契修 +${bonusPct}%`
            : `▼ 契修 ${bonusPct}%`;
        const signedBonusPct = `${bonusPct > 0 ? '+' : ''}${bonusPct}`;
        const bonusTip =
          bonusDetails.length > 0
            ? `遗物与当前主战词条净结契修正（${signedBonusPct}%）：${bonusDetails.join('、')}`
            : `遗物与当前主战词条净结契修正（${signedBonusPct}%）`;
        factorBonusChip.title = bonusTip;
        factorBonusChip.setAttribute('aria-label', bonusTip);
      } else {
        factorBonusChip.hidden = true;
        factorBonusChip.className = 'nc-factor-chip nc-num';
        factorBonusChip.tabIndex = -1;
        factorBonusChip.removeAttribute('aria-describedby');
        factorBonusChip.setAttribute('aria-expanded', 'false');
        factorBonusChip.textContent = '';
        factorBonusChip.title = '';
        factorBonusChip.removeAttribute('aria-label');
      }
    }

    const nextConditionPillKey = hasBondCondition
      ? `${bindingConditionMet ? 1 : 0}|${isLongCondition ? 1 : 0}\u0000${conditionText}`
      : 'hidden';
    if (nextConditionPillKey !== lastConditionPillKey) {
      lastConditionPillKey = nextConditionPillKey;
      if (hasBondCondition) {
        conditionPill.hidden = false;
        const baseCondClass = bindingConditionMet
          ? 'nc-condition-pill nc-condition-pill--met'
          : 'nc-condition-pill nc-condition-pill--unmet';
        conditionPill.className = isLongCondition
          ? `${baseCondClass} nc-condition-pill--long`
          : baseCondClass;
        conditionPill.textContent = conditionText;
        conditionPill.title = conditionText;
      } else {
        conditionPill.hidden = true;
        conditionPill.className = 'nc-condition-pill';
        conditionPill.textContent = '';
        conditionPill.title = '';
      }
    }

    const hasInteractiveActions =
      !lastBattleOutroClass &&
      (readHudHandler(handlers, 'onUseSkill') !== undefined ||
        readHudHandler(handlers, 'onAttemptPact') !== undefined);
    const canPact = activeAllyAlive && bindingConditionMet && !attemptsExhausted;
    const isPartyFull = validAllyCount >= 3;
    lastPactActiveAllyAlive = activeAllyAlive;
    lastPactIsPartyFull = isPartyFull;
    lastPactHasInteractiveActions = hasInteractiveActions;

    const rawPactHint = suppressPactHint
      ? ''
      : safeTrim(safeHudProp<unknown>(binding, 'pactSetupHint', ''));
    const effectivePactHint =
      rawPactHint.length > 0
        ? rawPactHint
        : !suppressPactHint && hasInteractiveActions && isPartyFull && canPact
          ? '满编直投：[Shift+P] 跳过换位直接仅入谱'
          : '';
    const showShiftPactTag =
      hasInteractiveActions &&
      isPartyFull &&
      canPact &&
      !suppressPactHint &&
      rawPactHint.length > 0 &&
      !rawPactHint.includes('Shift+P');
    const nextPactSetupHintKey =
      effectivePactHint.length > 0 ? `${effectivePactHint}\u0000${showShiftPactTag ? 1 : 0}` : '';
    if (nextPactSetupHintKey !== lastPactSetupHintKey) {
      lastPactSetupHintKey = nextPactSetupHintKey;
      if (effectivePactHint.length > 0) {
        const hasCaution = effectivePactHint.includes('遭克慎入');
        pactHintStrip.hidden = false;
        pactHintStrip.className =
          `${hasCaution ? 'nc-pact-hint-strip nc-pact-hint-strip--caution' : 'nc-pact-hint-strip'}` +
          `${showShiftPactTag ? ' nc-pact-hint-strip--with-shift-pact' : ''} nc-num`;
        pactHintStrip.textContent = `◇ ${effectivePactHint}`;
        if (showShiftPactTag) {
          pactHintStrip.dataset.shiftPactTag = '[Shift+P] 仅入谱';
          pactHintStrip.title = `${effectivePactHint} · 满编按 [Shift+P] 跳过换位直接仅入谱`;
          pactHintStrip.setAttribute(
            'aria-label',
            `${effectivePactHint}，满编按 Shift+P 跳过换位直接仅入谱`,
          );
        } else {
          delete pactHintStrip.dataset.shiftPactTag;
          pactHintStrip.title = effectivePactHint;
          pactHintStrip.setAttribute('aria-label', effectivePactHint);
        }
      } else {
        pactHintStrip.hidden = true;
        pactHintStrip.className = 'nc-pact-hint-strip nc-num';
        pactHintStrip.textContent = '';
        pactHintStrip.title = '';
        pactHintStrip.removeAttribute('aria-label');
        delete pactHintStrip.dataset.shiftPactTag;
      }
    }

    scratchResolveTargetPreRead.foes = foesList;
    scratchResolveTargetPreRead.binding = binding;
    scratchResolveTargetPreRead.targetInstanceId = bindingTargetInstanceId;
    scratchResolveTargetPreRead.selectedTargetName = selectedTargetName;
    scratchResolveTargetPreRead.selectedTargetRow = selectedTargetRow;
    const lockedTargetFoe = resolveCurrentTargetFoe(battle, scratchResolveTargetPreRead);
    scratchResolveTargetPreRead.foes = undefined;
    scratchResolveTargetPreRead.binding = null;

    if (battleActions.hidden !== !hasInteractiveActions) {
      battleActions.hidden = !hasInteractiveActions;
    }
    if (!hasInteractiveActions) {
      applyBattleCadenceLocked(false);
      // [R163-6][P2] / [R163-R2-2][P2]: Keep all 6 battle action buttons disabled (and targetBtn hidden) whenever actions are non-interactive (outro/preview-no-handlers)
      if (!pactBtn.disabled) pactBtn.disabled = true;
      if (!fleeBtn.disabled) fleeBtn.disabled = true;
      if (!targetBtn.hidden) targetBtn.hidden = true;
      if (!targetBtn.disabled) targetBtn.disabled = true;
      for (let i = 0; i < skillSlotRefs.length; i += 1) {
        const slot = skillSlotRefs[i];
        if (slot && !slot.btn.disabled) {
          slot.btn.disabled = true;
        }
        if (lastSkillSlotKeys[i] !== '') {
          lastSkillSlotKeys[i] = '';
        }
      }
      if (lastPactBtnKey !== '') lastPactBtnKey = '';
      if (lastFleeBtnKey !== '') lastFleeBtnKey = '';
      if (lastTargetBtnKey !== 'hidden') lastTargetBtnKey = 'hidden';
      if (lastBattleOutroClass) {
        closeSkillPopover(true);
        closePactPopover(true);
        closeBattleLogDrawer();
      }
    }
    if (hasInteractiveActions) {
      if (pactSlot.hidden) pactSlot.hidden = false;
      if (pactBtn.hidden) pactBtn.hidden = false;
      if (fleeBtn.hidden) fleeBtn.hidden = false;
      const hasExplicitSkills = activeSkillsList !== null;
      let visibleSkillCount = 0;
      for (let i = 0; i < skillSlotRefs.length; i++) {
        const slot = skillSlotRefs[i];
        if (!slot) continue;
        const { wrap, btn } = slot;
        const rawSkSlot =
          activeSkillsList !== null &&
          i < activeSkillsCount &&
          safeHudHasIndex(activeSkillsList, i)
            ? safeHudProp<unknown>(activeSkillsList, String(i), undefined)
            : undefined;
        const sk: SkillSlotView | undefined = isSafeHudRecord(rawSkSlot)
          ? (rawSkSlot as unknown as SkillSlotView)
          : undefined;
        const fallback = hasExplicitSkills ? undefined : DEFAULT_SKILL_FALLBACKS[i];
        if (!sk && !fallback) {
          if (lastSkillSlotKeys[i] !== 'hidden') {
            lastSkillSlotKeys[i] = 'hidden';
            wrap.hidden = true;
            setElementClass(wrap, 'nc-skill-slot--disabled', false);
            setElementClass(wrap, 'nc-skill-slot--interrupt', false);
            wrap.title = '';
            btn.hidden = true;
            btn.disabled = true;
            setElementClass(btn, 'nc-battle-action-btn--has-badge', false);
            setElementClass(btn, 'nc-battle-action-btn--structured', false);
            if (btn.children.length > 0) {
              btn.replaceChildren();
            }
            btn.textContent = '';
            btn.title = '';
            btn.removeAttribute('aria-description');
            delete btn.dataset.skillIndex;
            delete btn.dataset.skillElement;
            delete btn.dataset.crossElement;
          }
          if (inspectedSkillSlot === i) {
            closeSkillPopover();
          }
          continue;
        }
        visibleSkillCount += 1;
        const hasCachedSlot = i < activeSkillsCount;
        const keyLabel = (hasCachedSlot ? scratchSkillKeyHints[i] : undefined) ?? fallback?.key ?? String(i + 1);
        const nameLabel = (hasCachedSlot ? scratchSkillNames[i] : undefined) ?? fallback?.name ?? '秘技';
        const rawSkId = sk !== undefined ? safeHudProp<unknown>(sk, 'id', undefined) : undefined;
        const safeSkId = typeof rawSkId === 'string' ? rawSkId : undefined;
        const skillEl = safeSkId !== undefined ? SKILL_ELEMENT_BY_ID.get(safeSkId) : undefined;
        const isOffensiveSkill =
          safeSkId !== undefined && SKILL_IS_OFFENSIVE_BY_ID.get(safeSkId) === true;
        const crossEl: ElementId | null =
          skillEl !== undefined &&
          isOffensiveSkill &&
          activeAllyElement !== null &&
          skillEl !== activeAllyElement
            ? skillEl
            : null;
        const rowTarget = (hasCachedSlot ? scratchSkillRowTargets[i] : undefined) ?? '';
        const backSuffix = rowTarget === 'back' && livingFoeCount >= 2 ? '·后' : '';
        const rawCostTag = sk !== undefined ? safeHudProp<unknown>(sk, 'costTag', undefined) : undefined;
        const costSuffix =
          typeof rawCostTag === 'string' && rawCostTag.length > 0 ? `·${rawCostTag}` : '';
        const blocked = hasCachedSlot
          ? scratchSkillCastables[i] === false
          : sk !== undefined && safeHudProp<unknown>(sk, 'castable', true) === false;
        const interruptsBossCharge =
          sk !== undefined && safeHudProp<unknown>(sk, 'interruptsBossCharge', false) === true;
        const rawInterruptReasonVal =
          sk !== undefined ? safeHudProp<unknown>(sk, 'interruptReason', undefined) : undefined;
        const interruptReason =
          typeof rawInterruptReasonVal === 'string' ? rawInterruptReasonVal.trim() : '';
        const rawSkillDescVal =
          sk !== undefined ? safeHudProp<unknown>(sk, 'description', undefined) : undefined;
        const skillDesc = typeof rawSkillDescVal === 'string' ? rawSkillDescVal.trim() : '';
        const blockedMsg = hasCachedSlot
          ? (scratchSkillBlockedReasons[i] ?? '')
          : (() => {
              const rawBlockedSlot =
                sk !== undefined ? safeHudProp<unknown>(sk, 'blockedReason', undefined) : undefined;
              return typeof rawBlockedSlot === 'string' ? rawBlockedSlot.trim() : '';
            })();
        const rawImpact =
          sk !== undefined ? safeHudProp<unknown>(sk, 'impactPreview', undefined) : undefined;
        const impact = isSafeHudRecord(rawImpact)
          ? (rawImpact as unknown as SkillSlotView['impactPreview'])
          : undefined;
        const rawImpactTarget =
          impact !== undefined ? safeHudProp<unknown>(impact, 'targetSummary', '') : '';
        const impactTarget = typeof rawImpactTarget === 'string' ? rawImpactTarget : '';
        const rawImpactMatchup =
          impact !== undefined ? safeHudProp<unknown>(impact, 'matchupTag', '') : '';
        const impactMatchup = typeof rawImpactMatchup === 'string' ? rawImpactMatchup : '';
        const rawImpactEffect =
          impact !== undefined ? safeHudProp<unknown>(impact, 'effectSummary', '') : '';
        const impactEffect = typeof rawImpactEffect === 'string' ? rawImpactEffect : '';
        const rawSkillIndex =
          sk !== undefined ? safeHudProp<unknown>(sk, 'skillIndex', i) : i;
        const skillIndexStr =
          typeof rawSkillIndex === 'number' && Number.isFinite(rawSkillIndex)
            ? String(rawSkillIndex)
            : String(i);
        const nextSlotKey =
          `v\u0000${keyLabel}\u0000${nameLabel}\u0000${skillEl ?? ''}\u0000${crossEl ?? ''}\u0000${activeAllyElement ?? ''}\u0000${backSuffix}\u0000${costSuffix}\u0000${blocked ? 1 : 0}\u0000${interruptsBossCharge ? 1 : 0}\u0000${interruptReason}\u0000${skillIndexStr}\u0000${rowTarget}\u0000${blockedMsg}\u0000${impact !== undefined ? 1 : 0}\u0000${impactTarget}\u0000${impactMatchup}\u0000${impactEffect}\u0000${skillDesc}`;
        if (lastSkillSlotKeys[i] !== nextSlotKey) {
          lastSkillSlotKeys[i] = nextSlotKey;
          wrap.hidden = false;
          btn.hidden = false;
          if (btn.children.length > 0) {
            btn.replaceChildren();
          }
          btn.disabled = blocked;
          if (skillEl !== undefined) {
            btn.dataset.skillElement = skillEl;
          } else {
            delete btn.dataset.skillElement;
          }
          const hasStructuredTags = !interruptsBossCharge && (costSuffix.length > 0 || blocked);
          setElementClass(btn, 'nc-battle-action-btn--has-badge', interruptsBossCharge);
          setElementClass(btn, 'nc-battle-action-btn--structured', hasStructuredTags);
          if (interruptsBossCharge) {
            btn.textContent = '';
            btn.appendChild(
              createEl(
                'span',
                'nc-skill-btn-label',
                `[${keyLabel}] ${nameLabel}${backSuffix}${costSuffix}`,
              ),
            );
            if (crossEl !== null) {
              btn.dataset.crossElement = crossEl;
              const elTag = createEl(
                'span',
                `nc-skill-el-tag nc-skill-el-tag--${crossEl}`,
                `·${ELEMENT_LABELS[crossEl]}`,
              );
              elTag.dataset.skillElement = crossEl;
              btn.appendChild(elTag);
            } else {
              delete btn.dataset.crossElement;
            }
            btn.appendChild(createEl('span', 'nc-skill-interrupt-badge', '✦ 可打断'));
            if (blocked) {
              btn.appendChild(createEl('span', 'nc-skill-blocked-mark', ' ✕'));
            }
          } else if (hasStructuredTags) {
            btn.textContent = '';
            btn.appendChild(createEl('span', 'nc-skill-key', `[${keyLabel}] `));
            btn.appendChild(createEl('span', 'nc-skill-name', nameLabel));
            if (backSuffix.length > 0) {
              btn.appendChild(createEl('span', 'nc-skill-meta', backSuffix));
            }
            if (costSuffix.length > 0) {
              btn.appendChild(createEl('span', 'nc-skill-cost', costSuffix));
            }
            if (crossEl !== null) {
              btn.dataset.crossElement = crossEl;
              const elTag = createEl(
                'span',
                `nc-skill-el-tag nc-skill-el-tag--${crossEl}`,
                `·${ELEMENT_LABELS[crossEl]}`,
              );
              elTag.dataset.skillElement = crossEl;
              btn.appendChild(elTag);
            } else {
              delete btn.dataset.crossElement;
            }
            if (blocked) {
              btn.appendChild(createEl('span', 'nc-skill-blocked-mark', ' ✕'));
            }
          } else {
            btn.textContent = `[${keyLabel}] ${nameLabel}${backSuffix}`;
            if (crossEl !== null) {
              btn.dataset.crossElement = crossEl;
              const elTag = createEl(
                'span',
                `nc-skill-el-tag nc-skill-el-tag--${crossEl}`,
                `·${ELEMENT_LABELS[crossEl]}`,
              );
              elTag.dataset.skillElement = crossEl;
              btn.appendChild(elTag);
            } else {
              delete btn.dataset.crossElement;
            }
          }
          setElementClass(wrap, 'nc-skill-slot--disabled', blocked);
          setElementClass(wrap, 'nc-skill-slot--interrupt', interruptsBossCharge);
          let impactTip = '';
          if (impact !== undefined) {
            if (impactTarget.length > 0) {
              impactTip = impactTarget;
            }
            if (impactMatchup.length > 0) {
              impactTip = impactTip.length > 0 ? `${impactTip} · ${impactMatchup}` : impactMatchup;
            }
            if (impactEffect.length > 0) {
              impactTip = impactTip.length > 0 ? `${impactTip} · ${impactEffect}` : impactEffect;
            }
          }
          const interruptTip = interruptsBossCharge
            ? interruptReason.length > 0
              ? interruptReason.startsWith('✦')
                ? interruptReason
                : `✦ 可打断：${interruptReason}`
              : '✦ 可打断：可打断首领蓄力'
            : '';
          const crossElTip =
            crossEl !== null && activeAllyElement !== null
              ? `跨行招式：${ELEMENT_LABELS[crossEl]}行（主战为${ELEMENT_LABELS[activeAllyElement]}行）`
              : '';
          const backTip =
            rowTarget === 'back'
              ? '自动越排锁定后排敌兽（按 [Tab] 或点击敌兽可手动指定目标）'
              : '';
          let tipText = '';
          if (blockedMsg.length > 0) {
            tipText = blockedMsg;
          }
          if (interruptTip.length > 0) {
            tipText = tipText.length > 0 ? `${tipText} · ${interruptTip}` : interruptTip;
          }
          if (crossElTip.length > 0) {
            tipText = tipText.length > 0 ? `${tipText} · ${crossElTip}` : crossElTip;
          }
          if (impactTip.length > 0) {
            tipText = tipText.length > 0 ? `${tipText} · ${impactTip}` : impactTip;
          }
          if (backTip.length > 0) {
            tipText = tipText.length > 0 ? `${tipText} · ${backTip}` : backTip;
          }
          if (skillDesc.length > 0) {
            tipText = tipText.length > 0 ? `${tipText} · ${skillDesc}` : skillDesc;
          }
          tipText = tipText.length > 0 ? `${tipText} · 按 [I] 切换招式预览` : '按 [I] 切换招式预览';
          btn.title = tipText;
          btn.setAttribute('aria-description', tipText);
          wrap.title = blocked ? tipText : '';
          btn.dataset.skillIndex = skillIndexStr;
        }
      }

      const showTargetCycle = readHudHandler(handlers, 'onCycleTarget') !== undefined && livingFoeCount >= 2;
      if (showTargetCycle) {
        const fallbackFoe = firstLivingFoe;
        const rawFallbackName = isSafeHudRecord(fallbackFoe) ? safeHudProp<unknown>(fallbackFoe, 'name', undefined) : undefined;
        const safeFallbackName = typeof rawFallbackName === 'string' && rawFallbackName.trim().length > 0 ? rawFallbackName : undefined;
        const rawFallbackRow = isSafeHudRecord(fallbackFoe) ? safeHudProp<unknown>(fallbackFoe, 'row', undefined) : undefined;
        const targetLabel = selectedTargetName ?? safeFallbackName ?? '目标';
        const rowTag = (selectedTargetRow ?? rawFallbackRow) === 'back' ? '·后' : '·前';
        scratchBackSnipeCachedSkills.count = activeSkillsCount;
        scratchBackSnipeCachedSkills.activeSkills = activeSkillsList;
        const backSnipeForBtn =
          rowTag === '·前' &&
          lockedTargetFoe !== null &&
          !battleHasExplicitTarget
            ? findDefaultBackSnipeTarget(battle, foesList, lockedTargetFoe, scratchBackSnipeOpts)
            : null;
        scratchBackSnipeCachedSkills.activeSkills = null;
        const targetGlyph = backSnipeForBtn !== null ? '◇' : '◎';
        const backSnipeBtnName =
          backSnipeForBtn !== null ? resolveSafeTargetName(backSnipeForBtn) : '';
        const nextTargetBtnKey = `v\u0000${targetGlyph}\u0000${targetLabel}\u0000${rowTag}\u0000${backSnipeBtnName}`;
        if (lastTargetBtnKey !== nextTargetBtnKey) {
          lastTargetBtnKey = nextTargetBtnKey;
          targetBtn.hidden = false;
          targetBtn.disabled = false;
          targetBtn.textContent = `[Tab] ${targetGlyph}${targetLabel}${rowTag}`;
          targetBtn.title =
            backSnipeForBtn !== null
              ? `当前为默认前排（越排技默认击后排「${backSnipeBtnName}」），首按 [Tab] 或 [Q] 锁定前排，再按切换目标（后排目标单攻受 60%、群攻受 85%、越排技受 100% 伤害；[P] 对当前选中目标结契）`
              : '按 [Tab] 或 [Q] 切换攻击与结契目标（后排目标单攻受 60%、群攻受 85%、越排技受 100% 伤害；[P] 对当前选中目标结契）';
        }
      } else if (lastTargetBtnKey !== 'hidden') {
        lastTargetBtnKey = 'hidden';
        targetBtn.hidden = true;
        targetBtn.disabled = true;
      }

      const nextDense = visibleSkillCount >= 3 && showTargetCycle;
      if (nextDense !== lastBattleActionsDense) {
        lastBattleActionsDense = nextDense;
        setElementClass(battleActions, 'nc-battle-actions--dense', nextDense);
      }

      const targetDiffersFromPact =
        showTargetCycle &&
        selectedTargetName !== undefined &&
        selectedTargetName !== null &&
        selectedTargetName !== safeBindingTargetName;
      const densePactLabel = visibleSkillCount >= 3 ? 1 : 0;
      const condLabelForTip = rawBondConditionLabel;
      const nextPactBtnKey = `${canPact ? 1 : 0}\u0000${attemptsExhausted ? 1 : 0}\u0000${activeAllyAlive ? 1 : 0}\u0000${bindingConditionMet ? 1 : 0}\u0000${targetDiffersFromPact ? 1 : 0}\u0000${densePactLabel}\u0000${isPartyFull ? 1 : 0}\u0000${chance}\u0000${safeBindingTargetName}\u0000${condLabelForTip}`;
      if (lastPactBtnKey !== nextPactBtnKey) {
        lastPactBtnKey = nextPactBtnKey;
        pactBtn.disabled = !canPact;
        setElementClass(pactSlot, 'nc-pact-slot--disabled', !canPact);
        const lockSuffix = !bindingConditionMet ? ' ✕' : '';
        pactBtn.textContent = attemptsExhausted
          ? '[P] 结契次数耗尽'
          : !activeAllyAlive
            ? '[P] 需先换阵'
            : targetDiffersFromPact
              ? visibleSkillCount >= 3
                ? `[P] 契·${safeBindingTargetName} ${chance}%${lockSuffix}`
                : `[P] 结契·${safeBindingTargetName} ${chance}%${lockSuffix}`
              : `[P] 结契 ${chance}%${lockSuffix}`;
        const pactTooltip = canPact
          ? isPartyFull
            ? `按 [P] 对「${safeBindingTargetName}」尝试结契（当前成功率 ${chance}%；满编按 [P] 选替换槽位，按 [Shift+P] 直接仅入谱（跳过换位弹窗））`
            : `按 [P] 对「${safeBindingTargetName}」尝试结契（当前成功率 ${chance}%）`
          : attemptsExhausted
            ? '本战结契次数已耗尽，无法再次尝试结契'
            : !activeAllyAlive
              ? '当前主战已倒下，请先按 [1]/[2]/[3] 切换存活夜兽后再结契'
              : `尚未满足结契条件：${rawBondConditionLabel.length > 0 ? rawBondConditionLabel : '请先达成目标结契条件'}`;
        pactBtn.title = pactTooltip;
        pactBtn.setAttribute('aria-label', pactTooltip);
        pactBtn.setAttribute('aria-description', pactTooltip);
        if (canPact) {
          pactSlot.title = '';
          pactSlot.removeAttribute('aria-label');
          pactSlot.tabIndex = -1;
          delete pactBtn.dataset.pactLockReason;
        } else {
          pactSlot.title = pactTooltip;
          pactSlot.setAttribute('aria-label', pactTooltip);
          pactSlot.tabIndex = 0;
          pactBtn.dataset.pactLockReason = attemptsExhausted
            ? 'exhausted'
            : !activeAllyAlive
              ? 'ally_fainted'
              : 'condition_unmet';
        }
      }

      const isBossBattle = safeHudProp<unknown>(battle, 'isBoss', false) === true;
      const isEliteTrial = safeHudProp<unknown>(battle, 'isEliteTrial', false) === true;
      const canFlee = safeHudProp<unknown>(battle, 'canFlee', true) !== false && !isBossBattle && !isEliteTrial;
      const fleeDelta = safeInt(safeHudProp<number>(battle, 'fleeHostilityDelta', 10), 0);
      const nextFleeBtnKey = `${canFlee ? 1 : 0}|${showTargetCycle ? 1 : 0}|${fleeDelta}|${isEliteTrial ? 1 : 0}|${isBossBattle ? 1 : 0}`;
      if (lastFleeBtnKey !== nextFleeBtnKey) {
        lastFleeBtnKey = nextFleeBtnKey;
        fleeBtn.disabled = !canFlee;
        fleeBtn.textContent = canFlee
          ? showTargetCycle
            ? '[F] 撤退'
            : `[F] 撤退 (+${fleeDelta}敌意)`
          : isEliteTrial
            ? '试炼不可撤退'
            : showTargetCycle
              ? '不可撤退'
              : isBossBattle
                ? '镇守不可撤退'
                : '绝路不可撤退';
        fleeBtn.title = canFlee
          ? `撤退脱战（本层敌意 +${fleeDelta}）`
          : isEliteTrial
            ? '精锐试炼不可撤退'
            : isBossBattle
              ? '镇守首领不可撤退'
              : '此战绝路封锁，不可撤退';
      }

      if (lastBattleActionHintKey !== 'hidden') {
        lastBattleActionHintKey = 'hidden';
        battleActionHint.hidden = true;
        battleActionHint.title = '';
      }
    } else if (!lastBattleOutroClass && safeHudProp<unknown>(battle, 'canFlee', undefined) !== undefined) {
      const fleeDelta = safeInt(safeHudProp<number>(battle, 'fleeHostilityDelta', 10), 0);
      const isBossBattle = safeHudProp<unknown>(battle, 'isBoss', false) === true;
      const isEliteTrial = safeHudProp<unknown>(battle, 'isEliteTrial', false) === true;
      const canFleeNonInteractive =
        safeHudProp<unknown>(battle, 'canFlee', true) !== false && !isBossBattle && !isEliteTrial;
      const nextHintKey = `v|${canFleeNonInteractive ? 1 : 0}|${fleeDelta}|${isBossBattle ? 1 : 0}|${isEliteTrial ? 1 : 0}|${isPartyFull ? 1 : 0}|${canPact ? 1 : 0}`;
      if (lastBattleActionHintKey !== nextHintKey) {
        lastBattleActionHintKey = nextHintKey;
        battleActionHint.hidden = false;
        const baseHint = canFleeNonInteractive
          ? `[F] 撤退 (+${fleeDelta}敌意)`
          : isBossBattle
            ? '镇守不可撤退 · [R] 重开'
            : isEliteTrial
              ? '试炼不可撤退 · [R] 重开'
              : '此战不可撤退 · [R] 重开';
        battleActionHint.textContent =
          canFleeNonInteractive && isPartyFull && canPact
            ? `${baseHint} · [Shift+P] 仅入谱`
            : baseHint;
        battleActionHint.title =
          isPartyFull && canPact
            ? `${baseHint} · 满编战中按 [Shift+P] 跳过换位弹窗直接仅入谱`
            : '';
      }
    } else if (lastBattleActionHintKey !== 'hidden') {
      lastBattleActionHintKey = 'hidden';
      battleActionHint.hidden = true;
      battleActionHint.title = '';
    }
    if (lastIsBattlePhase) {
      // [R162-1]: Detect direct Battle A -> Battle B transitions BEFORE syncing [I]/[T] popovers
      // so stale popovers/drawers close immediately without a wasted Battle B DOM rebuild.
      collectBattleLogEvents(battle);
    }
    if (targetChanged && inspectedSkillSlot !== null && !inspectedSkillPinned) {
      closeSkillPopover();
    }
    syncSkillPopover();
    currentInspectedBattle = battle;
    lastResolvedHasLockedTarget = lockedTargetFoe !== null;
    let lockedTargetIdx = -1;
    if (lockedTargetFoe !== null && safeIsArray(foesList)) {
      for (let i = 0; i < foesLimit; i += 1) {
        if (
          safeHudHasIndex(foesList, i) &&
          safeHudProp<unknown>(foesList, String(i), undefined) === lockedTargetFoe
        ) {
          lockedTargetIdx = i;
          break;
        }
      }
    }
    const rawLockedId =
      lockedTargetFoe !== null ? safeHudProp<unknown>(lockedTargetFoe, 'instanceId', '') : '';
    const safeLockedId = typeof rawLockedId === 'string' ? rawLockedId : '';
    const rawLockedRow =
      lockedTargetFoe !== null ? safeHudProp<unknown>(lockedTargetFoe, 'row', '') : '';
    const safeLockedRow = safeHudPrimitiveStr(rawLockedRow);
    const nextLockedTargetSig =
      lockedTargetFoe !== null
        ? `${lockedTargetIdx}\u001f${safeLockedId}\u001f${resolveSafeTargetName(lockedTargetFoe)}\u001f${safeLockedRow}\u001f${battleHasExplicitTarget ? 1 : 0}`
        : '';
    if (nextLockedTargetSig !== lastTrackedLockedTargetSig) {
      lastTrackedLockedTargetSig = nextLockedTargetSig;
      inspectedTargetOverrideKey = null;
    }
    if (!lastIsBattlePhase || lockedTargetFoe === null) {
      closeTargetPopover();
    } else if (isTargetInspectorOpen()) {
      syncTargetPopover();
    } else {
      syncTargetInspectButtonState(true);
    }
    if (lastIsBattlePhase) {
      syncBattleLogButtonState();
      if (battleLogOpen) {
        syncBattleLogDrawer();
      }
      if (isPactPopoverOpen()) {
        syncPactPopover();
      }
    } else {
      closeSkillPopover(true);
      closeBattleLogDrawer();
      closePactPopover(true);
    }
  }

  // =========================================================================
  // Topbar, Battle Action & Global Listeners (cleaned up on destroy)
  // =========================================================================
  const onCodexClick = (): void => {
    if (destroyed) {
      return;
    }
    blurSafe(codexBtn);
    if (mixerOpen) {
      setMixerOpen(false);
    }
    callHudHandler(handlers, 'onOpenCodex');
  };

  const onSaveClick = (): void => {
    if (destroyed) {
      return;
    }
    blurSafe(saveBtn);
    if (mixerOpen) {
      setMixerOpen(false);
    }
    callHudHandler(handlers, 'onManualSave');
  };

  const onMuteClick = (): void => {
    if (destroyed) {
      return;
    }
    blurSafe(muteBtn);
    callHudHandler(handlers, 'onToggleMute');
  };

  const onMixerToggleClick = (): void => {
    if (destroyed) {
      return;
    }
    blurSafe(mixerToggleBtn);
    setMixerOpen(!mixerOpen, { playSound: true });
  };

  const onMixerMuteClick = (): void => {
    if (destroyed) {
      return;
    }
    callHudHandler(handlers, 'onToggleMute');
  };

  const onMixerCloseClick = (event?: MouseEvent): void => {
    if (destroyed) {
      return;
    }
    blurSafe(mixerCloseBtn);
    const restoreFocus = !(typeof event?.detail === 'number' && event.detail > 0);
    setMixerOpen(false, { playSound: true, restoreFocus });
  };

  const onMasterSliderInput = (): void => {
    if (destroyed) {
      return;
    }
    const pct = parseSliderPct(masterSliderRow.input.value, mixerMasterPct);
    mixerMasterPct = pct;
    applyMixerSliderDom(masterSliderRow, pct);
    lastAudioMixerKey =
      `${lastAudioMuted ? 1 : 0}|${mixerMasterPct}|${mixerSfxPct}|${mixerAmbiencePct}|${mixerOpen ? 1 : 0}`;
    callHudHandler(handlers, 'onSetMasterVolume', pct / 100);
  };

  const onSfxSliderInput = (): void => {
    if (destroyed) {
      return;
    }
    const pct = parseSliderPct(sfxSliderRow.input.value, mixerSfxPct);
    mixerSfxPct = pct;
    applyMixerSliderDom(sfxSliderRow, pct);
    lastAudioMixerKey =
      `${lastAudioMuted ? 1 : 0}|${mixerMasterPct}|${mixerSfxPct}|${mixerAmbiencePct}|${mixerOpen ? 1 : 0}`;
    callHudHandler(handlers, 'onSetSfxVolume', pct / 100);
  };

  const onAmbienceSliderInput = (): void => {
    if (destroyed) {
      return;
    }
    const pct = parseSliderPct(ambienceSliderRow.input.value, mixerAmbiencePct);
    mixerAmbiencePct = pct;
    applyMixerSliderDom(ambienceSliderRow, pct);
    lastAudioMixerKey =
      `${lastAudioMuted ? 1 : 0}|${mixerMasterPct}|${mixerSfxPct}|${mixerAmbiencePct}|${mixerOpen ? 1 : 0}`;
    callHudHandler(handlers, 'onSetAmbienceVolume', pct / 100);
  };

  const onMixerSliderChange = (): void => {
    if (destroyed) {
      return;
    }
    callHudHandler(handlers, 'onCommitAudioPreferences');
    callHudHandler(handlers, 'onUiSound', 'focus');
  };

  const readBtnSkillIndex = (btn: HTMLButtonElement, fallback: number): number => {
    const raw = btn.dataset.skillIndex;
    if (raw !== undefined) {
      const parsed = Number.parseInt(raw, 10);
      if (Number.isInteger(parsed) && parsed >= 0) {
        return parsed;
      }
    }
    return fallback;
  };

  const readInspectedSkillSlot = (target: EventTarget | null): number | null => {
    const slotEl = findHudAncestorWithDataAttr(
      target,
      battleActions,
      '[data-skill-slot]',
      'skillSlot',
      'data-skill-slot',
      false,
    );
    if (!slotEl) {
      return null;
    }
    const parsed = Number.parseInt(readHudDataAttrSafe(slotEl, 'skillSlot', 'data-skill-slot') ?? '', 10);
    return Number.isInteger(parsed) && parsed >= 0 ? parsed : null;
  };

  const onSkillPointerOver = (event: MouseEvent): void => {
    if (destroyed || mixerOpen) {
      return;
    }
    const slot = readInspectedSkillSlot(event.target);
    if (slot === null) {
      return;
    }
    inspectedSkillSlot = slot;
    inspectedSkillPinned = false;
    syncSkillPopover();
  };

  const onSkillPointerOut = (event: MouseEvent): void => {
    if (destroyed) {
      return;
    }
    if (readInspectedSkillSlot(event.target) === null) {
      return;
    }
    if (readInspectedSkillSlot(event.relatedTarget) !== null) {
      return;
    }
    inspectedSkillSlot = null;
    inspectedSkillPinned = false;
    syncSkillPopover();
  };

  const onSkillFocusIn = (event: FocusEvent): void => {
    if (destroyed || mixerOpen) {
      return;
    }
    const slot = readInspectedSkillSlot(event.target);
    if (slot === null) {
      return;
    }
    inspectedSkillSlot = slot;
    inspectedSkillPinned = false;
    syncSkillPopover();
  };

  const readInspectedPartySlot = (target: EventTarget | null): number | null => {
    const slotEl = findHudAncestorWithDataAttr(
      target,
      partyStrip,
      '[data-slot-index]',
      'slotIndex',
      'data-slot-index',
      false,
    );
    if (!slotEl) {
      return null;
    }
    const parsed = Number.parseInt(readHudDataAttrSafe(slotEl, 'slotIndex', 'data-slot-index') ?? '', 10);
    return Number.isInteger(parsed) && parsed >= 0 && parsed < PARTY_SLOT_COUNT ? parsed : null;
  };

  const isInsideBadgeTooltipTarget = (target: EventTarget | null): boolean => {
    if (target === null || target === undefined || typeof target !== 'object') {
      return false;
    }
    let cur: unknown = target;
    let hops = 0;
    let hitBoundary = false;
    let matchedBadgeInWalk: unknown = null;
    let firstElementForClosest: unknown = null;
    while (cur !== null && cur !== undefined && typeof cur === 'object' && hops < 64) {
      if (cur === partyStrip) {
        hitBoundary = true;
        break;
      }
      if (
        matchedBadgeInWalk === null &&
        (hasHudCssClassSafe(cur, 'nc-eot-badge') || hasHudCssClassSafe(cur, 'nc-switch-badge'))
      ) {
        matchedBadgeInWalk = cur;
      }
      if (firstElementForClosest === null && hasClosestMethodSafe(cur)) {
        firstElementForClosest = cur;
      }
      const next = getHudParentNodeSafe(cur);
      if (next === cur) {
        break;
      }
      cur = next;
      hops += 1;
    }
    if (matchedBadgeInWalk !== null) {
      return hitBoundary || (hops >= 64 && isTargetContainedIn(partyStrip, matchedBadgeInWalk as EventTarget));
    }
    if (!hitBoundary && firstElementForClosest !== null) {
      try {
        const closestFn = (firstElementForClosest as { readonly closest?: unknown }).closest;
        if (typeof closestFn === 'function') {
          const eot = (closestFn as (sel: string) => unknown).call(
            firstElementForClosest,
            '.nc-eot-badge',
          );
          if (isValidHudBadgeClosestMatch(partyStrip, firstElementForClosest, eot, 'nc-eot-badge')) {
            return true;
          }
          const sw = (closestFn as (sel: string) => unknown).call(
            firstElementForClosest,
            '.nc-switch-badge',
          );
          if (isValidHudBadgeClosestMatch(partyStrip, firstElementForClosest, sw, 'nc-switch-badge')) {
            return true;
          }
        }
      } catch {
        // Ignore hostile closest() stub.
      }
    }
    return false;
  };

  const isInsidePartyAffixPopover = (target: EventTarget | null): boolean =>
    isTargetContainedIn(partyAffixPopover, target);

  const isBattleHoverTransitTarget = (target: EventTarget | null): boolean => {
    if (target == null || typeof target !== 'object') {
      return false;
    }
    if (isTargetContainedIn(bottomRegion, target)) {
      return true;
    }
    try {
      const tag = (target as { readonly tagName?: unknown }).tagName;
      if (typeof tag === 'string' && tag.toUpperCase() === 'CANVAS') {
        return true;
      }
    } catch {
      // Ignore hostile tagName getter.
    }
    return false;
  };

  const onPartyPointerOver = (event: MouseEvent): void => {
    if (destroyed || mixerOpen) {
      return;
    }
    clearPartyAffixHoverCloseTimer();
    if (isInsidePartyAffixPopover(event.target)) {
      return;
    }
    if (isInsideBadgeTooltipTarget(event.target)) {
      if (pinnedPartySlot === null) {
        closePartyAffixPopover();
      }
      return;
    }
    const slotIdx = readInspectedPartySlot(event.target);
    if (slotIdx === null) {
      return;
    }
    if (pinnedPartySlot !== null) {
      return;
    }
    inspectedPartySlot = slotIdx;
    syncPartyAffixPopover();
  };

  const onPartyPointerOut = (event: MouseEvent): void => {
    if (destroyed) {
      return;
    }
    if (isTargetContainedIn(partyStrip, event.relatedTarget)) {
      clearPartyAffixHoverCloseTimer();
      return;
    }
    if (pinnedPartySlot !== null) {
      clearPartyAffixHoverCloseTimer();
      return;
    }
    if (
      !bindingBar.hidden &&
      !partyAffixPopover.hidden &&
      isBattleHoverTransitTarget(event.relatedTarget)
    ) {
      clearPartyAffixHoverCloseTimer();
      const delayMs = isInsidePartyAffixPopover(event.target)
        ? PARTY_AFFIX_POPOVER_LEAVE_MS
        : PARTY_AFFIX_HOVER_CLOSE_MS;
      partyAffixHoverCloseTimer = globalThis.setTimeout(() => {
        partyAffixHoverCloseTimer = null;
        if (!destroyed && pinnedPartySlot === null) {
          closePartyAffixPopover();
        }
      }, delayMs);
      return;
    }
    closePartyAffixPopover();
  };

  const onPartyContextMenu = (event: MouseEvent): void => {
    if (
      destroyed ||
      mixerOpen ||
      lastInBattleOutro ||
      lastHasPartyBlockingModal ||
      (lastIsLiveBattlePhase && currentBattleHudAlpha < 1) ||
      isInsidePartyAffixPopover(event.target)
    ) {
      return;
    }
    const slotIdx = readInspectedPartySlot(event.target);
    if (slotIdx === null) {
      return;
    }
    const unit = readSafeLastPartyUnit(slotIdx);
    if (
      !canInspectPartySlot(unit, lastIsPartyBattlePhase, currentBattleHudAlpha >= 1) ||
      hasOtherVisibleDialog()
    ) {
      return;
    }
    event.preventDefault?.();
    clearPartyAffixHoverCloseTimer();
    if (pinnedPartySlot === slotIdx && !partyAffixPopover.hidden) {
      closePartyAffixPopover();
      return;
    }
    pinnedPartySlot = slotIdx;
    inspectedPartySlot = slotIdx;
    syncPartyAffixPopover();
  };

  const onPartyAffixPinClick = (event: MouseEvent): void => {
    if (destroyed || inspectedPartySlot === null || partyAffixPopover.hidden) {
      return;
    }
    event.stopPropagation?.();
    clearPartyAffixHoverCloseTimer();
    if (pinnedPartySlot === inspectedPartySlot) {
      blurSafe(partyAffixPinBtn);
      pinnedPartySlot = null;
      syncPartyAffixPinVisual();
      return;
    }
    if (
      lastInBattleOutro ||
      lastHasPartyBlockingModal ||
      (lastIsLiveBattlePhase && currentBattleHudAlpha < 1) ||
      hasOtherVisibleDialog() ||
      hasVisibleBlockingModal()
    ) {
      blurSafe(partyAffixPinBtn);
      return;
    }
    pinnedPartySlot = inspectedPartySlot;
    syncPartyAffixPinVisual();
    blurSafe(partyAffixPinBtn);
  };

  const onPartyFocusIn = (event: FocusEvent): void => {
    if (destroyed || mixerOpen) {
      return;
    }
    clearPartyAffixHoverCloseTimer();
    if (isInsidePartyAffixPopover(event.target)) {
      return;
    }
    if (isInsideBadgeTooltipTarget(event.target)) {
      if (pinnedPartySlot === null) {
        closePartyAffixPopover();
      }
      return;
    }
    const slotIdx = readInspectedPartySlot(event.target);
    if (slotIdx === null) {
      return;
    }
    if (pinnedPartySlot !== null) {
      return;
    }
    inspectedPartySlot = slotIdx;
    syncPartyAffixPopover();
  };

  const onPartyFocusOut = (event: FocusEvent): void => {
    if (destroyed) {
      return;
    }
    if (pinnedPartySlot !== null) {
      return;
    }
    const leftSlot = readInspectedPartySlot(event.target) !== null;
    const leftPopover = isInsidePartyAffixPopover(event.target);
    if (!leftSlot && !leftPopover) {
      return;
    }
    if (
      readInspectedPartySlot(event.relatedTarget) !== null ||
      isInsidePartyAffixPopover(event.relatedTarget)
    ) {
      return;
    }
    closePartyAffixPopover();
  };

  const onPartyWheel = (event: WheelEvent): void => {
    if (destroyed || partyAffixPopover.hidden) {
      return;
    }
    if (partyAffixPopover.scrollHeight <= partyAffixPopover.clientHeight) {
      return;
    }
    if (isInsidePartyAffixPopover(event.target)) {
      return;
    }
    const maxScroll = Math.max(0, partyAffixPopover.scrollHeight - partyAffixPopover.clientHeight);
    const nextScroll = Math.max(0, Math.min(maxScroll, partyAffixPopover.scrollTop + event.deltaY));
    if (nextScroll !== partyAffixPopover.scrollTop) {
      partyAffixPopover.scrollTop = nextScroll;
      event.preventDefault();
    }
  };

  const onSkillFocusOut = (event: FocusEvent): void => {
    if (destroyed) {
      return;
    }
    if (readInspectedSkillSlot(event.target) === null) {
      return;
    }
    if (readInspectedSkillSlot(event.relatedTarget) !== null) {
      return;
    }
    inspectedSkillSlot = null;
    inspectedSkillPinned = false;
    syncSkillPopover();
  };

  const onSkill0Click = (): void => {
    if (destroyed) {
      return;
    }
    skillBtn0.blur();
    inspectedSkillSlot = null;
    syncSkillPopover();
    callHudHandler(handlers, 'onUseSkill', readBtnSkillIndex(skillBtn0, 0));
  };

  const onSkill1Click = (): void => {
    if (destroyed) {
      return;
    }
    skillBtn1.blur();
    inspectedSkillSlot = null;
    syncSkillPopover();
    callHudHandler(handlers, 'onUseSkill', readBtnSkillIndex(skillBtn1, 1));
  };

  const onSkill2Click = (): void => {
    if (destroyed) {
      return;
    }
    skillBtn2.blur();
    inspectedSkillSlot = null;
    syncSkillPopover();
    callHudHandler(handlers, 'onUseSkill', readBtnSkillIndex(skillBtn2, 2));
  };

  const onTargetClick = (): void => {
    if (destroyed) {
      return;
    }
    targetBtn.blur();
    callHudHandler(handlers, 'onCycleTarget');
  };

  const onSkillInspectClick = (): void => {
    if (destroyed) {
      return;
    }
    if (mixerOpen) {
      setMixerOpen(false);
    }
    blurSafe(skillInspectBtn);
    const hasSkills =
      countInspectableActiveSkills() > 0 && !bindingBar.hidden && !battleActions.hidden;
    cycleSkillInspect();
    if (hasSkills) {
      callHudHandler(handlers, 'onUiSound', 'focus');
    }
  };

  const onBattleLogClick = (): void => {
    if (destroyed) {
      return;
    }
    if (mixerOpen) {
      setMixerOpen(false);
    }
    blurSafe(battleLogBtn);
    toggleBattleLogDrawer();
  };

  function handleBattleLogFilterClick(
    event: MouseEvent | undefined,
    btn: HTMLButtonElement,
    fallbackMode: BattleLogFilterMode,
  ): void {
    event?.stopPropagation?.();
    if (destroyed || mixerOpen || !battleLogOpen || !canToggleBattleLog()) {
      blurSafe(btn);
      return;
    }
    const isPointerClick = typeof event?.detail === 'number' && event.detail > 0;
    const rawMode = readHudDataAttrSafe(btn, 'logFilter', 'data-log-filter');
    const nextMode: BattleLogFilterMode =
      rawMode === 'key' ? 'key' : rawMode === 'all' ? 'all' : fallbackMode;
    const changed = battleLogFilter !== nextMode;
    if (changed) {
      battleLogFilter = nextMode;
      syncBattleLogDrawer();
    }
    if (isPointerClick) {
      blurSafe(btn);
      const activeEl = getActiveElementSafe();
      if (activeEl !== null && activeEl !== btn && isTargetContainedIn(battleLogFilters, activeEl)) {
        blurSafe(activeEl);
      }
    }
    if (changed) {
      callHudHandler(handlers, 'onUiSound', 'focus');
    }
  }

  const onBattleLogFilterAllClick = (event: MouseEvent): void => {
    handleBattleLogFilterClick(event, battleLogFilterAllBtn, 'all');
  };

  const onBattleLogFilterKeyClick = (event: MouseEvent): void => {
    handleBattleLogFilterClick(event, battleLogFilterKeyBtn, 'key');
  };

  function toggleTargetInspectorPinned(): void {
    if (destroyed) {
      return;
    }
    if (mixerOpen) {
      setMixerOpen(false);
    }
    clearTargetInspectorHoverCloseTimer();
    if (!canToggleTargetInspector()) {
      closeTargetPopover();
      return;
    }
    if (targetInspectorPinned) {
      targetInspectorPinned = false;
      targetInspectorHovered = false;
      targetInspectorFocused = false;
    } else {
      targetInspectorPinned = true;
    }
    syncTargetPopover();
    callHudHandler(handlers, 'onUiSound', 'focus');
  }

  const onTargetInspectClick = (): void => {
    if (destroyed) {
      return;
    }
    toggleTargetInspectorPinned();
    blurSafe(targetInspectBtn);
  };

  function findTargetTabButton(rawTarget: unknown): HTMLElement | null {
    if (rawTarget === null || rawTarget === undefined || typeof rawTarget !== 'object') {
      return null;
    }
    let cur: unknown = rawTarget;
    for (let hops = 0; cur != null && typeof cur === 'object' && hops < 64; hops += 1) {
      if (cur === targetPopTabs) {
        break;
      }
      try {
        if (hasHudCssClassSafe(cur, 'nc-target-pop-tab')) {
          return cur as HTMLElement;
        }
        const rec = cur as { readonly parentElement?: unknown; readonly parentNode?: unknown };
        cur = rec.parentElement ?? rec.parentNode ?? null;
      } catch {
        cur = null;
      }
    }
    try {
      const closestFn = (rawTarget as { readonly closest?: unknown }).closest;
      if (typeof closestFn === 'function') {
        const matched = (closestFn as (sel: string) => unknown).call(
          rawTarget,
          '.nc-target-pop-tab',
        );
        if (
          matched != null &&
          typeof matched === 'object' &&
          hasHudCssClassSafe(matched, 'nc-target-pop-tab')
        ) {
          return matched as HTMLElement;
        }
      }
    } catch {
      // Ignore hostile closest() stub.
    }
    return null;
  }

  function restoreFocusToActiveTargetTab(): void {
    if (targetPopover.hidden) {
      return;
    }
    let tabChildren: unknown = null;
    try {
      tabChildren = (targetPopTabs as { readonly children?: unknown }).children;
    } catch {
      tabChildren = null;
    }
    let nextActiveTab: HTMLElement | null = null;
    if (tabChildren !== null && tabChildren !== undefined && typeof tabChildren === 'object') {
      const tabChildrenLen = safeGetCollectionLength(tabChildren as ArrayLike<unknown>);
      for (let i = 0; i < tabChildrenLen; i += 1) {
        const child = safeGetCollectionItem(tabChildren as ArrayLike<unknown>, i);
        if (
          child != null &&
          typeof child === 'object' &&
          hasHudCssClassSafe(child, 'nc-target-pop-tab--active')
        ) {
          nextActiveTab = child as HTMLElement;
          break;
        }
      }
    }
    if (nextActiveTab !== null) {
      focusSafe(nextActiveTab);
    }
  }

  const isTargetNavKey = (k: string): boolean =>
    k === 'ArrowLeft' ||
    k === 'ArrowRight' ||
    k === 'Home' ||
    k === 'End' ||
    k === 'ArrowUp' ||
    k === 'ArrowDown' ||
    k === 'PageUp' ||
    k === 'PageDown';

  function resolveTargetNavKey(event: KeyboardEvent): string {
    const rawKey = typeof event.key === 'string' ? event.key : '';
    if (isTargetNavKey(rawKey)) {
      return rawKey;
    }
    if (rawKey.length === 0) {
      const rawCode = typeof event.code === 'string' ? event.code : '';
      if (isTargetNavKey(rawCode)) {
        return rawCode;
      }
    }
    return '';
  }

  function handleTargetPopTabsKeyDown(
    event: KeyboardEvent,
    getOtherDialogOpen?: () => boolean,
    precomputed?: {
      readonly key?: string;
      readonly getActiveEl?: () => Element | null;
      readonly isEditable?: () => boolean;
    },
  ): boolean {
    if (
      destroyed ||
      mixerOpen ||
      event.defaultPrevented ||
      event.isComposing === true ||
      event.key === 'Process'
    ) {
      return false;
    }
    if (event.ctrlKey || event.metaKey || event.altKey) {
      return false;
    }
    if (targetPopover.hidden || !isTargetInspectorOpen() || !canToggleTargetInspector()) {
      return false;
    }
    const key =
      precomputed?.key !== undefined ? precomputed.key : resolveTargetNavKey(event);
    if (key.length === 0) {
      return false;
    }
    const activeEl =
      precomputed?.getActiveEl !== undefined ? precomputed.getActiveEl() : getActiveElementSafe();
    const focusInTabs = activeEl !== null && isTargetContainedIn(targetPopTabs, activeEl);
    const focusInTargetUi =
      focusInTabs ||
      (activeEl !== null &&
        (isTargetContainedIn(targetPopover, activeEl) ||
          isTargetContainedIn(targetInspectBtn, activeEl) ||
          isTargetContainedIn(targetBtn, activeEl)));
    const hasEditableTarget =
      precomputed?.isEditable !== undefined
        ? precomputed.isEditable()
        : isVisibleConnectedEditable(event.target) || isVisibleConnectedEditable(activeEl);
    if (hasEditableTarget) {
      return false;
    }
    if (!focusInTargetUi) {
      if (
        (activeEl !== null &&
          (isTargetContainedIn(battleLogDrawer, activeEl) ||
            isTargetContainedIn(mixerPopover, activeEl))) ||
        isExternalInteractiveFocusTarget(activeEl) ||
        isExternalInteractiveFocusTarget(event.target)
      ) {
        return false;
      }
    }
    if (hasVisibleBlockingModal() || (getOtherDialogOpen ? getOtherDialogOpen() : hasOtherVisibleDialog())) {
      return false;
    }

    const isVerticalScrollKey =
      key === 'ArrowUp' ||
      key === 'ArrowDown' ||
      key === 'PageUp' ||
      key === 'PageDown' ||
      ((key === 'Home' || key === 'End') && targetPopSwitcher.hidden);
    if (isVerticalScrollKey) {
      let sh = 0;
      let ch = 0;
      let st = 0;
      if (event.repeat && targetPopGeomCacheValid) {
        sh = targetPopGeomSh;
        ch = targetPopGeomCh;
        st = targetPopGeomSt;
      } else {
        try {
          sh = Number((targetPopover as { readonly scrollHeight?: unknown }).scrollHeight);
          ch = Number((targetPopover as { readonly clientHeight?: unknown }).clientHeight);
          st = Number((targetPopover as { readonly scrollTop?: unknown }).scrollTop);
        } catch {
          return false;
        }
      }
      if (!Number.isFinite(sh) || !Number.isFinite(ch) || !Number.isFinite(st) || ch <= 0) {
        return false;
      }
      if (sh - ch <= 2) {
        // @mon-core [AUD-10I-5][P2]: Populate geom cache even when non-overflowing so 30-60Hz key-repeat avoids repeated reflow reads
        targetPopGeomSh = sh;
        targetPopGeomCh = ch;
        targetPopGeomSt = st;
        targetPopGeomCacheValid = true;
        scheduleTargetPopoverGeomCacheInvalidate();
        return false;
      }
      const maxScroll = Math.max(0, Math.ceil(sh - ch));
      const curScroll = Math.min(maxScroll, Math.max(0, st));
      const lineStep = Math.max(36, Math.round(ch * 0.45));
      const pageStep = Math.max(56, Math.round(ch * 0.85));
      const nextScrollTop =
        key === 'Home'
          ? 0
          : key === 'End'
            ? maxScroll
            : key === 'ArrowDown'
              ? Math.min(maxScroll, curScroll + lineStep)
              : key === 'ArrowUp'
                ? Math.max(0, curScroll - lineStep)
                : key === 'PageDown'
                  ? Math.min(maxScroll, curScroll + pageStep)
                  : Math.max(0, curScroll - pageStep);
      event.preventDefault?.();
      event.stopPropagation?.();
      event.stopImmediatePropagation?.();
      clearTargetInspectorHoverCloseTimer();
      targetInspectorPinned = true;
      targetPopGeomSh = sh;
      targetPopGeomCh = ch;
      targetPopGeomSt = nextScrollTop;
      targetPopGeomCacheValid = true;
      scheduleTargetPopoverGeomCacheInvalidate();
      runBestEffort(() => {
        (targetPopover as { scrollTop: number }).scrollTop = nextScrollTop;
      });
      applyTargetPopoverScrollCue(computeTargetPopoverOverflowState(sh, ch, nextScrollTop));
      return true;
    }

    if (event.repeat || targetPopSwitcher.hidden) {
      return false;
    }
    const battle = currentInspectedBattle;
    const lockedFoe = resolveCurrentTargetFoe(battle);
    if (!battle || !lockedFoe) {
      return false;
    }
    const livingEntries = collectLivingFoeEntries(battle);
    if (livingEntries.length < 2) {
      return false;
    }
    const lockedEntry =
      livingEntries.find((entry) => entry.unit === lockedFoe) ?? livingEntries[0] ?? null;
    if (!lockedEntry) {
      return false;
    }
    const activeTab = focusInTabs ? findTargetTabButton(activeEl) : null;
    const activeKey =
      activeTab !== null && isTargetContainedIn(targetPopTabs, activeTab)
        ? (readHudDataAttrSafe(activeTab, 'targetKey', 'data-target-key') ?? '')
        : '';
    const inspectedKey = inspectedTargetOverrideKey ?? lockedEntry.key;
    let curIdx =
      activeKey.length > 0 ? livingEntries.findIndex((entry) => entry.key === activeKey) : -1;
    if (curIdx < 0) {
      curIdx = livingEntries.findIndex((entry) => entry.key === inspectedKey);
    }
    if (curIdx < 0) {
      curIdx = 0;
    }
    const count = livingEntries.length;
    const nextIdx =
      key === 'ArrowRight'
        ? (curIdx + 1) % count
        : key === 'ArrowLeft'
          ? (curIdx - 1 + count) % count
          : key === 'Home'
            ? 0
            : count - 1;
    const nextEntry = livingEntries[nextIdx];
    if (!nextEntry) {
      return false;
    }
    event.preventDefault?.();
    event.stopPropagation?.();
    event.stopImmediatePropagation?.();

    const wasPinned = targetInspectorPinned;
    const prevOverrideKey = inspectedTargetOverrideKey;
    const nextOverrideKey = nextEntry.key === lockedEntry.key ? null : nextEntry.key;
    clearTargetInspectorHoverCloseTimer();
    targetInspectorPinned = true;
    inspectedTargetOverrideKey = nextOverrideKey;
    syncTargetPopover({ preserveTabFocus: false });
    if (focusInTabs) {
      restoreFocusToActiveTargetTab();
    }
    if (prevOverrideKey !== nextOverrideKey || !wasPinned) {
      callHudHandler(handlers, 'onUiSound', 'focus');
    }
    return true;
  }

  function handlePactPopoverKeyDown(
    event: KeyboardEvent,
    getOtherDialogOpen?: () => boolean,
    precomputed?: {
      readonly key?: string;
      readonly getActiveEl?: () => Element | null;
      readonly isEditable?: () => boolean;
    },
  ): boolean {
    if (
      destroyed ||
      mixerOpen ||
      event.defaultPrevented ||
      event.isComposing === true ||
      event.key === 'Process'
    ) {
      return false;
    }
    if (event.ctrlKey || event.metaKey || event.altKey) {
      return false;
    }
    if (pactPopover.hidden || !isPactPopoverOpen() || !canShowPactPopover()) {
      return false;
    }
    const key =
      precomputed?.key !== undefined ? precomputed.key : resolveTargetNavKey(event);
    if (
      key !== 'ArrowUp' &&
      key !== 'ArrowDown' &&
      key !== 'PageUp' &&
      key !== 'PageDown' &&
      key !== 'Home' &&
      key !== 'End'
    ) {
      return false;
    }
    const activeEl =
      precomputed?.getActiveEl !== undefined ? precomputed.getActiveEl() : getActiveElementSafe();
    const hasEditableTarget =
      precomputed?.isEditable !== undefined
        ? precomputed.isEditable()
        : isVisibleConnectedEditable(event.target) || isVisibleConnectedEditable(activeEl);
    if (hasEditableTarget) {
      return false;
    }
    const focusInPactUi =
      activeEl !== null &&
      (isTargetContainedIn(pactPopover, activeEl) ||
        isTargetContainedIn(bindingFactors, activeEl) ||
        isTargetContainedIn(pactSlot, activeEl));
    if (!focusInPactUi) {
      if (
        (activeEl !== null &&
          (isTargetContainedIn(battleLogDrawer, activeEl) ||
            isTargetContainedIn(mixerPopover, activeEl))) ||
        isExternalInteractiveFocusTarget(activeEl) ||
        isExternalInteractiveFocusTarget(event.target)
      ) {
        return false;
      }
    }
    if (hasVisibleBlockingModal() || (getOtherDialogOpen ? getOtherDialogOpen() : hasOtherVisibleDialog())) {
      return false;
    }

    let sh = 0;
    let ch = 0;
    let st = 0;
    if (event.repeat && pactPopGeomCacheValid) {
      sh = pactPopGeomSh;
      ch = pactPopGeomCh;
      st = pactPopGeomSt;
    } else {
      try {
        sh = Number((pactPopover as { readonly scrollHeight?: unknown }).scrollHeight);
        ch = Number((pactPopover as { readonly clientHeight?: unknown }).clientHeight);
        st = Number((pactPopover as { readonly scrollTop?: unknown }).scrollTop);
      } catch {
        return false;
      }
    }
    if (!Number.isFinite(sh) || !Number.isFinite(ch) || !Number.isFinite(st) || ch <= 0) {
      return false;
    }
    if (sh - ch <= 2) {
      pactPopGeomSh = sh;
      pactPopGeomCh = ch;
      pactPopGeomSt = st;
      pactPopGeomCacheValid = true;
      schedulePactPopoverGeomCacheInvalidate();
      return false;
    }
    const maxScroll = Math.max(0, Math.ceil(sh - ch));
    const curScroll = Math.min(maxScroll, Math.max(0, st));
    const lineStep = Math.max(36, Math.round(ch * 0.45));
    const pageStep = Math.max(56, Math.round(ch * 0.85));
    const nextScrollTop =
      key === 'Home'
        ? 0
        : key === 'End'
          ? maxScroll
          : key === 'ArrowDown'
            ? Math.min(maxScroll, curScroll + lineStep)
            : key === 'ArrowUp'
              ? Math.max(0, curScroll - lineStep)
              : key === 'PageDown'
                ? Math.min(maxScroll, curScroll + pageStep)
                : Math.max(0, curScroll - pageStep);
    event.preventDefault?.();
    event.stopPropagation?.();
    event.stopImmediatePropagation?.();
    clearPactPopoverHoverCloseTimer();
    pactPopoverPinned = true;
    pactPopGeomSh = sh;
    pactPopGeomCh = ch;
    pactPopGeomSt = nextScrollTop;
    pactPopGeomCacheValid = true;
    schedulePactPopoverGeomCacheInvalidate();
    runBestEffort(() => {
      (pactPopover as { scrollTop: number }).scrollTop = nextScrollTop;
    });
    applyPactPopoverScrollCue(computeTargetPopoverOverflowState(sh, ch, nextScrollTop));
    return true;
  }

  const onTargetPopTabsKeyDown = (event: KeyboardEvent): void => {
    handleTargetPopTabsKeyDown(event);
  };

  const onTargetPopTabsClick = (event: MouseEvent): void => {
    if (destroyed || !canToggleTargetInspector()) {
      return;
    }
    const tabBtn = findTargetTabButton(event.target);
    if (tabBtn === null || !isTargetContainedIn(targetPopTabs, tabBtn)) {
      return;
    }
    const nextKey = readHudDataAttrSafe(tabBtn, 'targetKey', 'data-target-key') ?? '';
    if (nextKey.length === 0) {
      return;
    }
    const battle = currentInspectedBattle;
    const lockedFoe = resolveCurrentTargetFoe(battle);
    if (!battle || !lockedFoe) {
      return;
    }
    const livingEntries = collectLivingFoeEntries(battle);
    const lockedEntry =
      livingEntries.find((entry) => entry.unit === lockedFoe) ?? livingEntries[0] ?? null;
    if (!lockedEntry || !livingEntries.some((entry) => entry.key === nextKey)) {
      return;
    }
    const wasPinned = targetInspectorPinned;
    const prevOverrideKey = inspectedTargetOverrideKey;
    const nextOverrideKey = nextKey === lockedEntry.key ? null : nextKey;
    const isPointerClick = typeof event.detail === 'number' && event.detail > 0;
    const activeEl = getActiveElementSafe();
    const wasFocusInTabs = activeEl !== null && isTargetContainedIn(targetPopTabs, activeEl);
    const shouldRestoreTabFocus = !isPointerClick && wasFocusInTabs;

    clearTargetInspectorHoverCloseTimer();
    targetInspectorPinned = true;
    inspectedTargetOverrideKey = nextOverrideKey;
    syncTargetPopover({ preserveTabFocus: false });

    if (shouldRestoreTabFocus && !targetPopover.hidden) {
      restoreFocusToActiveTargetTab();
    } else {
      blurSafe(tabBtn);
      const postActiveEl = getActiveElementSafe();
      if (
        postActiveEl !== null &&
        postActiveEl !== tabBtn &&
        isTargetContainedIn(targetPopTabs, postActiveEl)
      ) {
        blurSafe(postActiveEl);
      }
    }
    if (prevOverrideKey !== nextOverrideKey || !wasPinned) {
      callHudHandler(handlers, 'onUiSound', 'focus');
    }
  };

  const onTargetInspectPointerOver = (): void => {
    if (destroyed || mixerOpen) {
      return;
    }
    clearTargetInspectorHoverCloseTimer();
    if (!canToggleTargetInspector()) {
      return;
    }
    targetInspectorHovered = true;
    syncTargetPopover();
  };

  const onTargetPopoverPointerOver = (): void => {
    if (destroyed || mixerOpen) {
      return;
    }
    clearTargetInspectorHoverCloseTimer();
    if (!canToggleTargetInspector() || targetPopover.hidden) {
      return;
    }
    targetInspectorHovered = true;
  };

  const onTargetInspectPointerOut = (event: MouseEvent): void => {
    if (destroyed) {
      return;
    }
    const related = event.relatedTarget;
    if (
      isTargetContainedIn(targetInspectBtn, related) ||
      isTargetContainedIn(targetPopover, related)
    ) {
      clearTargetInspectorHoverCloseTimer();
      return;
    }
    if (targetInspectorPinned) {
      clearTargetInspectorHoverCloseTimer();
      targetInspectorHovered = false;
      return;
    }
    if (!targetInspectorHovered) {
      return;
    }
    clearTargetInspectorHoverCloseTimer();
    targetInspectorHoverCloseTimer = globalThis.setTimeout(() => {
      targetInspectorHoverCloseTimer = null;
      if (destroyed) {
        return;
      }
      targetInspectorHovered = false;
      syncTargetPopover();
    }, TARGET_INSPECTOR_HOVER_CLOSE_MS);
  };

  const onTargetInspectFocusIn = (): void => {
    if (destroyed || mixerOpen) {
      return;
    }
    if (targetInspectorHoverCloseTimer !== null) {
      clearTargetInspectorHoverCloseTimer();
      targetInspectorHovered = false;
    }
    if (!canToggleTargetInspector()) {
      return;
    }
    targetInspectorFocused = true;
    syncTargetPopover();
  };

  const onTargetInspectFocusOut = (event: FocusEvent): void => {
    if (destroyed) {
      return;
    }
    const related = event.relatedTarget;
    if (
      isTargetContainedIn(targetInspectBtn, related) ||
      isTargetContainedIn(targetPopover, related)
    ) {
      return;
    }
    targetInspectorFocused = false;
    syncTargetPopover();
  };

  const onPactTriggerPointerOver = (): void => {
    if (destroyed || mixerOpen) {
      return;
    }
    clearPactPopoverHoverCloseTimer();
    if (!canShowPactPopover()) {
      return;
    }
    pactPopoverHovered = true;
    syncPactPopover();
  };

  const onPactPopoverPointerOver = (): void => {
    if (destroyed || mixerOpen) {
      return;
    }
    clearPactPopoverHoverCloseTimer();
    if (!canShowPactPopover() || pactPopover.hidden) {
      return;
    }
    pactPopoverHovered = true;
  };

  const onPactTriggerPointerOut = (event: MouseEvent): void => {
    if (destroyed) {
      return;
    }
    const related = event.relatedTarget;
    if (
      isTargetContainedIn(pactSlot, related) ||
      isTargetContainedIn(bindingChanceWrap, related) ||
      isTargetContainedIn(bindingFactors, related) ||
      isTargetContainedIn(pactPopover, related)
    ) {
      clearPactPopoverHoverCloseTimer();
      return;
    }
    if (!pactPopoverHovered) {
      return;
    }
    clearPactPopoverHoverCloseTimer();
    pactPopoverHoverCloseTimer = globalThis.setTimeout(() => {
      pactPopoverHoverCloseTimer = null;
      if (destroyed) {
        return;
      }
      pactPopoverHovered = false;
      syncPactPopover();
    }, TARGET_INSPECTOR_HOVER_CLOSE_MS);
  };

  const onPactTriggerFocusIn = (): void => {
    if (destroyed || mixerOpen) {
      return;
    }
    if (pactPopoverHoverCloseTimer !== null) {
      clearPactPopoverHoverCloseTimer();
      pactPopoverHovered = false;
    }
    if (!canShowPactPopover()) {
      return;
    }
    pactPopoverFocused = true;
    syncPactPopover();
  };

  const onPactTriggerFocusOut = (event: FocusEvent): void => {
    if (destroyed) {
      return;
    }
    const related = event.relatedTarget;
    if (
      isTargetContainedIn(pactSlot, related) ||
      isTargetContainedIn(bindingChanceWrap, related) ||
      isTargetContainedIn(bindingFactors, related) ||
      isTargetContainedIn(pactPopover, related)
    ) {
      return;
    }
    pactPopoverFocused = false;
    syncPactPopover();
  };

  function togglePactPopoverPinned(): void {
    if (destroyed) {
      return;
    }
    if (mixerOpen) {
      setMixerOpen(false);
    }
    clearPactPopoverHoverCloseTimer();
    if (!canShowPactPopover()) {
      closePactPopover();
      return;
    }
    if (pactPopoverPinned) {
      pactPopoverPinned = false;
      pactPopoverHovered = false;
      pactPopoverFocused = false;
    } else {
      pactPopoverPinned = true;
    }
    syncPactPopover();
    callHudHandler(handlers, 'onUiSound', 'focus');
  }

  const onFactorBonusChipClick = (event: MouseEvent): void => {
    if (destroyed || factorBonusChip.hidden) {
      return;
    }
    event?.stopPropagation?.();
    togglePactPopoverPinned();
  };

  const onFactorBonusChipKeyDown = (event: KeyboardEvent): void => {
    if (destroyed || factorBonusChip.hidden || event.defaultPrevented || event.repeat) {
      return;
    }
    if (event.ctrlKey || event.metaKey || event.altKey) {
      return;
    }
    const isActivate =
      event.key === 'Enter' ||
      event.key === ' ' ||
      event.code === 'Enter' ||
      event.code === 'NumpadEnter' ||
      event.code === 'Space';
    if (!isActivate) {
      return;
    }
    event.preventDefault();
    event.stopPropagation?.();
    togglePactPopoverPinned();
  };

  const onPactClick = (): void => {
    if (destroyed) {
      return;
    }
    pactBtn.blur();
    closeSkillPopover();
    closeTargetPopover();
    closePactPopover();
    callHudHandler(handlers, 'onAttemptPact');
  };

  const onFleeClick = (): void => {
    if (destroyed) {
      return;
    }
    fleeBtn.blur();
    closeSkillPopover();
    closeTargetPopover();
    closePactPopover();
    callHudHandler(handlers, 'onFlee');
  };

  const onCoachDismissClick = (): void => {
    if (destroyed) {
      return;
    }
    coachDismissBtn.blur();
    callHudHandler(handlers, 'onDismissOnboarding');
  };

  const onRelicToastDismissClick = (): void => {
    if (destroyed) {
      return;
    }
    relicToastDismissBtn.blur();
    callHudHandler(handlers, 'onDismissRelicToast');
  };

  const onDocumentPointerDown = (event: MouseEvent): void => {
    if (destroyed) {
      return;
    }
    if (battleLogOpen || !battleLogDrawer.hidden) {
      const insideBattleLogUi =
        isTargetContainedIn(battleLogBtn, event.target) ||
        isTargetContainedIn(battleLogDrawer, event.target);
      if (!insideBattleLogUi) {
        closeBattleLogDrawer();
      }
    }
    if (isTargetInspectorOpen()) {
      const insideTargetUi =
        isTargetContainedIn(targetInspectBtn, event.target) ||
        isTargetContainedIn(targetPopover, event.target) ||
        isTargetContainedIn(targetBtn, event.target);
      if (!insideTargetUi) {
        closeTargetPopover();
      }
    }
    if (isPactPopoverOpen() || !pactPopover.hidden) {
      const insidePactUi =
        isTargetContainedIn(pactSlot, event.target) ||
        isTargetContainedIn(bindingChanceWrap, event.target) ||
        isTargetContainedIn(bindingFactors, event.target) ||
        isTargetContainedIn(pactPopover, event.target);
      if (!insidePactUi) {
        closePactPopover();
      }
    }
    if (pinnedPartySlot !== null || !partyAffixPopover.hidden) {
      if (!isTargetContainedIn(partyStrip, event.target)) {
        closePartyAffixPopover();
      }
    }
    const hasPinnedRelicPopover =
      pinnedRelicId !== null || pinnedSynergyTag !== null || pinnedDownsideLedger;
    if (!mixerOpen && !hasPinnedRelicPopover) {
      return;
    }
    if (mixerOpen) {
      const clickedInsideMixer =
        isTargetContainedIn(mixerPopover, event.target) ||
        isTargetContainedIn(mixerToggleBtn, event.target);
      if (!clickedInsideMixer) {
        const clickedOwnSoundTopbarBtn =
          isTargetContainedIn(codexBtn, event.target) ||
          isTargetContainedIn(motionBtn, event.target) ||
          isTargetContainedIn(muteBtn, event.target) ||
          isTargetContainedIn(saveBtn, event.target) ||
          isTargetContainedIn(targetInspectBtn, event.target) ||
          isTargetContainedIn(skillInspectBtn, event.target);
        setMixerOpen(false, {
          playSound: !clickedOwnSoundTopbarBtn && !hasOtherVisibleDialog(),
        });
      }
    }
    if (!hasPinnedRelicPopover) {
      return;
    }
    if (isTargetContainedIn(relicPanel, event.target)) {
      return;
    }
    pinnedRelicId = null;
    hoveredRelicId = null;
    pinnedSynergyTag = null;
    hoveredSynergyTag = null;
    pinnedDownsideLedger = false;
    hoveredDownsideLedger = false;
    syncRelicPopover();
  };

  const onWindowKeyDown = (event: KeyboardEvent): void => {
    if (destroyed || event.defaultPrevented || event.isComposing === true || event.key === 'Process') {
      return;
    }
    if (event.ctrlKey || event.metaKey || event.altKey) {
      return;
    }
    let cachedOtherDialogOpen: boolean | null = null;
    const isOtherDialogOpen = (): boolean => {
      if (cachedOtherDialogOpen === null) {
        cachedOtherDialogOpen = hasOtherVisibleDialog();
      }
      return cachedOtherDialogOpen;
    };
    let activeElResolved = false;
    let cachedActiveEl: Element | null = null;
    const getActiveEl = (): Element | null => {
      if (!activeElResolved) {
        activeElResolved = true;
        cachedActiveEl = getActiveElementSafe();
      }
      return cachedActiveEl;
    };
    let cachedTargetEditable: boolean | null = null;
    const isTargetEditable = (): boolean => {
      if (cachedTargetEditable === null) {
        cachedTargetEditable = isVisibleConnectedEditable(event.target);
      }
      return cachedTargetEditable;
    };
    let cachedActiveEditable: boolean | null = null;
    const isActiveEditable = (): boolean => {
      if (cachedActiveEditable === null) {
        const active = getActiveEl();
        cachedActiveEditable =
          active === event.target ? isTargetEditable() : isVisibleConnectedEditable(active);
      }
      return cachedActiveEditable;
    };
    const isAnyEditable = (): boolean => isTargetEditable() || isActiveEditable();

    if (mixerOpen) {
      const isTabKey = event.key === 'Tab' || event.code === 'Tab';
      const keyLowerMixer = typeof event.key === 'string' ? event.key.toLowerCase() : '';
      const isSkillInspectMixerKey = keyLowerMixer === 'i' || event.code === 'KeyI';
      const isMixerActionKey =
        !event.repeat &&
        (event.key === 'Escape' ||
          keyLowerMixer === 'm' ||
          keyLowerMixer === 'c' ||
          isSkillInspectMixerKey);
      if (!isTabKey && !isMixerActionKey) {
        return;
      }
      const activeEl = getActiveEl();
      const targetInMixer = isTargetContainedIn(mixerPopover, event.target);
      const activeInMixer = isTargetContainedIn(mixerPopover, activeEl);
      const targetExternalEditable = !targetInMixer && isTargetEditable();
      const activeExternalEditable = !activeInMixer && isActiveEditable();
      if (
        isTabKey &&
        !targetExternalEditable &&
        !activeExternalEditable &&
        !isOtherDialogOpen() &&
        callHudHandler(handlers, 'isGlobalHotkeyBlocked', 'm') !== true
      ) {
        event.preventDefault();
        event.stopPropagation?.();
        event.stopImmediatePropagation?.();
        const docIdx =
          activeEl !== null ? mixerFocusables.indexOf(activeEl as HTMLElement) : -1;
        const curIdx =
          docIdx >= 0
            ? docIdx
            : event.target != null
              ? mixerFocusables.indexOf(event.target as HTMLElement)
              : -1;
        const curMixerEl = curIdx >= 0 ? mixerFocusables[curIdx] : null;
        const count = mixerFocusables.length;
        const nextIdx = event.shiftKey
          ? curIdx <= 0
            ? count - 1
            : curIdx - 1
          : curIdx < 0 || curIdx >= count - 1
            ? 0
            : curIdx + 1;
        const nextTarget = mixerFocusables[nextIdx];
        if (focusSafe(nextTarget)) {
          if (count > 1 || nextTarget !== curMixerEl) {
            callHudHandler(handlers, 'onUiSound', 'focus');
          }
        }
        return;
      }
      if (isMixerActionKey && !targetExternalEditable && !activeExternalEditable && !isOtherDialogOpen()) {
        if (event.key === 'Escape') {
          event.preventDefault();
          event.stopPropagation?.();
          event.stopImmediatePropagation?.();
          setMixerOpen(false, { playSound: true, restoreFocus: true });
          return;
        }
        if (keyLowerMixer === 'm') {
          if (callHudHandler(handlers, 'isGlobalHotkeyBlocked', 'm') === true) {
            return;
          }
          event.preventDefault();
          event.stopPropagation?.();
          event.stopImmediatePropagation?.();
          callHudHandler(handlers, 'onToggleMute');
          return;
        }
        if (keyLowerMixer === 'c') {
          if (callHudHandler(handlers, 'isGlobalHotkeyBlocked', 'c') === true) {
            return;
          }
          event.preventDefault();
          event.stopPropagation?.();
          event.stopImmediatePropagation?.();
          setMixerOpen(false);
          callHudHandler(handlers, 'onOpenCodex');
          return;
        }
        if (isSkillInspectMixerKey) {
          event.preventDefault();
          event.stopPropagation?.();
          event.stopImmediatePropagation?.();
          return;
        }
      }
      if (isAnyEditable()) {
        return;
      }
      if (event.repeat) {
        return;
      }
    } else {
      if (!targetPopover.hidden) {
        const navKey = resolveTargetNavKey(event);
        if (
          navKey.length > 0 &&
          handleTargetPopTabsKeyDown(event, isOtherDialogOpen, {
            key: navKey,
            getActiveEl,
            isEditable: isAnyEditable,
          })
        ) {
          return;
        }
      } else if (!pactPopover.hidden) {
        const navKey = resolveTargetNavKey(event);
        if (
          navKey.length > 0 &&
          handlePactPopoverKeyDown(event, isOtherDialogOpen, {
            key: navKey,
            getActiveEl,
            isEditable: isAnyEditable,
          })
        ) {
          return;
        }
      }
      if (event.repeat) {
        return;
      }
    }

    const keyLower = typeof event.key === 'string' ? event.key.toLowerCase() : '';
    const isTargetInspectKey =
      event.code === 'KeyT' ||
      ((typeof event.code !== 'string' || event.code.length === 0) && keyLower === 't');
    const isPactInspectKey =
      event.code === 'KeyB' ||
      ((typeof event.code !== 'string' || event.code.length === 0) && keyLower === 'b');
    const isEscapeKey = event.key === 'Escape';
    if (
      !isEscapeKey &&
      !isTargetInspectKey &&
      !isPactInspectKey &&
      keyLower !== 'h' &&
      keyLower !== 'c' &&
      keyLower !== 'm'
    ) {
      return;
    }
    if (isAnyEditable()) {
      return;
    }

    const hasOpenTargetInspector = isTargetInspectorOpen() || !targetPopover.hidden;
    const hasOpenBattleLog = battleLogOpen || !battleLogDrawer.hidden;
    const hasOpenPactPopover = isPactPopoverOpen() || !pactPopover.hidden;
    if (
      isEscapeKey &&
      (pinnedRelicId !== null ||
        hoveredRelicId !== null ||
        pinnedSynergyTag !== null ||
        hoveredSynergyTag !== null ||
        pinnedDownsideLedger ||
        hoveredDownsideLedger ||
        inspectedSkillSlot !== null ||
        inspectedPartySlot !== null ||
        hasOpenTargetInspector ||
        hasOpenBattleLog ||
        hasOpenPactPopover)
    ) {
      if (hasVisibleBlockingModal()) {
        return;
      }
      event.preventDefault();
      if (
        pinnedRelicId !== null ||
        hoveredRelicId !== null ||
        pinnedSynergyTag !== null ||
        hoveredSynergyTag !== null ||
        pinnedDownsideLedger ||
        hoveredDownsideLedger
      ) {
        pinnedRelicId = null;
        hoveredRelicId = null;
        pinnedSynergyTag = null;
        hoveredSynergyTag = null;
        pinnedDownsideLedger = false;
        hoveredDownsideLedger = false;
        syncRelicPopover();
      }
      if (inspectedSkillSlot !== null) {
        inspectedSkillSlot = null;
        syncSkillPopover();
      }
      if (inspectedPartySlot !== null) {
        closePartyAffixPopover();
      }
      if (hasOpenTargetInspector) {
        closeTargetPopover();
      }
      if (hasOpenBattleLog) {
        closeBattleLogDrawer();
      }
      if (hasOpenPactPopover) {
        closePactPopover();
      }
      return;
    }

    if (isTargetInspectKey) {
      if (
        mixerOpen ||
        hasVisibleBlockingModal() ||
        isOtherDialogOpen() ||
        callHudHandler(handlers, 'isGlobalHotkeyBlocked', 'm') === true ||
        !canToggleTargetInspector()
      ) {
        return;
      }
      event.preventDefault();
      toggleTargetInspectorPinned();
    } else if (keyLower === 'h') {
      if (mixerOpen || hasVisibleBlockingModal() || isOtherDialogOpen() || !canToggleBattleLog()) {
        return;
      }
      event.preventDefault();
      toggleBattleLogDrawer();
    } else if (isPactInspectKey) {
      if (
        mixerOpen ||
        hasVisibleBlockingModal() ||
        isOtherDialogOpen() ||
        callHudHandler(handlers, 'isGlobalHotkeyBlocked', 'm') === true ||
        !canShowPactPopover()
      ) {
        return;
      }
      event.preventDefault();
      togglePactPopoverPinned();
    } else if (keyLower === 'c') {
      if (isOtherDialogOpen() || callHudHandler(handlers, 'isGlobalHotkeyBlocked', 'c') === true) {
        return;
      }
      event.preventDefault();
      callHudHandler(handlers, 'onOpenCodex');
    } else if (keyLower === 'm') {
      if (isOtherDialogOpen() || callHudHandler(handlers, 'isGlobalHotkeyBlocked', 'm') === true) {
        return;
      }
      event.preventDefault();
      callHudHandler(handlers, 'onToggleMute');
    }
  };

  const matchesMinimapCache = (
    dungeon: DungeonView,
    cellsHash: number,
    hearthsHash: number,
    braziersHash: number,
    mmSize: { readonly w: number; readonly h: number },
    dpr: number,
    preChasing?: number,
    preExploredPct?: number | undefined,
    hasPreExploredPct = false,
  ): boolean => {
    if (!hasRenderedMinimap) {
      return false;
    }
    const safeFloor = safeInt(safeHudProp<number>(dungeon, 'floor', 1), 1);
    const safeWidth = safeHudProp<number>(dungeon, 'width', 1);
    const safeHeight = safeHudProp<number>(dungeon, 'height', 1);
    const safePlayerX = safeInt(safeHudProp<number>(dungeon, 'playerX', 0), 0);
    const safePlayerY = safeInt(safeHudProp<number>(dungeon, 'playerY', 0), 0);
    const safeChasing =
      preChasing !== undefined
        ? preChasing
        : (() => {
            const raw = safeHudProp<number | undefined>(dungeon, 'chasingCount', undefined);
            return raw !== undefined ? safeInt(raw, 0) : 0;
          })();
    const exploredPct = hasPreExploredPct
      ? preExploredPct
      : safeHudProp<number | undefined>(dungeon, 'exploredPct', undefined);
    const stairsFlag = safeHudProp<unknown>(dungeon, 'stairsUnlocked', true) === false ? 0 : 1;
    return (
      safeFloor === lastMinimapFloor &&
      Object.is(safeWidth, lastMinimapGridW) &&
      Object.is(safeHeight, lastMinimapGridH) &&
      safePlayerX === lastMinimapPlayerX &&
      safePlayerY === lastMinimapPlayerY &&
      Object.is(exploredPct, lastMinimapExploredPct) &&
      safeChasing === lastMinimapChasing &&
      stairsFlag === lastMinimapStairsUnlocked &&
      cellsHash === lastMinimapCellsHash &&
      hearthsHash === lastMinimapHearthsHash &&
      braziersHash === lastMinimapBraziersHash &&
      mmSize.w === lastMinimapW &&
      mmSize.h === lastMinimapH &&
      dpr === lastMinimapDpr
    );
  };

  const storeMinimapCache = (
    dungeon: DungeonView,
    cellsHash: number,
    hearthsHash: number,
    braziersHash: number,
    mmSize: { readonly w: number; readonly h: number },
    dpr: number,
    preChasing?: number,
    preExploredPct?: number | undefined,
    hasPreExploredPct = false,
  ): void => {
    hasRenderedMinimap = true;
    lastMinimapFloor = safeInt(safeHudProp<number>(dungeon, 'floor', 1), 1);
    lastMinimapGridW = safeHudProp<number>(dungeon, 'width', 1);
    lastMinimapGridH = safeHudProp<number>(dungeon, 'height', 1);
    lastMinimapPlayerX = safeInt(safeHudProp<number>(dungeon, 'playerX', 0), 0);
    lastMinimapPlayerY = safeInt(safeHudProp<number>(dungeon, 'playerY', 0), 0);
    lastMinimapExploredPct = hasPreExploredPct
      ? preExploredPct
      : safeHudProp<number | undefined>(dungeon, 'exploredPct', undefined);
    lastMinimapChasing =
      preChasing !== undefined
        ? preChasing
        : (() => {
            const raw = safeHudProp<number | undefined>(dungeon, 'chasingCount', undefined);
            return raw !== undefined ? safeInt(raw, 0) : 0;
          })();
    lastMinimapStairsUnlocked =
      safeHudProp<unknown>(dungeon, 'stairsUnlocked', true) === false ? 0 : 1;
    lastMinimapCellsHash = cellsHash;
    lastMinimapHearthsHash = hearthsHash;
    lastMinimapBraziersHash = braziersHash;
    lastMinimapW = mmSize.w;
    lastMinimapH = mmSize.h;
    lastMinimapDpr = dpr;
    lastMinimapDungeonRef = dungeon;
  };

  const syncPartySlots = (
    party: readonly UnitView[],
    dpr: number,
    activeMatchupCtx: ActiveBattleMatchupContext | null,
    suppressHitFeedback = lastSuppressHitFeedback,
    forceSyncTrail = false,
  ): void => {
    const safeParty: readonly UnitView[] = safeIsArray(party) ? (party as readonly UnitView[]) : [];
    const safePartyLen = safeBoundedLength(safeParty, PARTY_SLOT_COUNT);
    for (let i = 0; i < PARTY_SLOT_COUNT; i++) {
      const slot = partySlots[i];
      if (!slot) {
        continue;
      }
      const rawUnit =
        i < safePartyLen && safeHudHasIndex(safeParty, i)
          ? safeHudProp<unknown>(safeParty, String(i), undefined)
          : undefined;
      const unit = isSafeHudRecord(rawUnit) ? (rawUnit as unknown as UnitView) : undefined;
      const nextSlotSig = computePartySlotSignature(unit, i, dpr, activeMatchupCtx);
      if (lastPartySlotSigs[i] === nextSlotSig) {
        if ((suppressHitFeedback || forceSyncTrail) && hasPendingPartySlotHitFeedback(slot)) {
          resetPartySlotHitFeedback(slot);
        }
        continue;
      }
      lastPartySlotSigs[i] = nextSlotSig;
      updatePartySlot(slot, unit, i, dpr, activeMatchupCtx, {
        suppressHitFeedback,
        forceSyncTrail,
      });
    }
  };

  const applyMinimapResize = (): void => {
    pendingResizeRafId = null;
    if (destroyed) {
      return;
    }
    invalidateTargetPopoverGeomCache();
    invalidatePactPopoverGeomCache();
    const mmSize = getMinimapCssSize();
    const dpr = getHiDpiRatio();
    // Phase 1 (Pure Reads): measure party affix anchor & synergy strip overflow BEFORE any DPR redraw /
    // relic DOM writes so resize never causes Write -> Sync-Read forced synchronous layout.
    let premeasuredAffixAnchor: PartyAffixAnchorMeasurement | undefined;
    if (inspectedPartySlot !== null) {
      const inspectedUnit = readSafeLastPartyUnit(inspectedPartySlot);
      if (canInspectPartySlot(inspectedUnit, lastIsPartyBattlePhase, currentBattleHudAlpha >= 1)) {
        premeasuredAffixAnchor = measurePartyAffixAnchor(
          inspectedPartySlot,
          !bindingBar.hidden,
          true,
        );
      }
    }
    let premeasuredRelicOverflow: RelicListOverflowMeasurement | undefined;
    if (currentRelics.length > 0 && !relicList.hidden) {
      if (isSynergyStripAncestorHidden()) {
        lastRelicListWasUnmeasured = true;
      } else {
        premeasuredRelicOverflow = measureRelicListOverflow();
      }
    }
    let premeasuredDownsideOverflow: DownsideLedgerOverflowMeasurement | undefined;
    needsDownsideLedgerOverflowSync = false;
    if (lastRenderedDownsideLedger && !relicPopover.hidden && !popDownsideLedgerList.hidden) {
      if (isSynergyStripAncestorHidden()) {
        lastDownsideLedgerWasUnmeasured = true;
      } else {
        premeasuredDownsideOverflow = measureDownsideLedgerOverflow();
      }
    }
    let premeasuredPactPopoverOverflow: TargetPopoverOverflowState | undefined;
    if (!pactPopover.hidden) {
      premeasuredPactPopoverOverflow = measurePactPopoverOverflow();
    }
    // R69-B9R (@mon-core [R171-4][P1]): Run runway-aware target popover measurement strictly AFTER all Phase-1 pure reads
    // (including pactPopover) and BEFORE Phase-2 writes so 720p->1080p resize clears runway lock with zero Phase-1 FSL.
    let premeasuredTargetPopoverOverflow: TargetPopoverOverflowState | undefined;
    if (!targetPopover.hidden) {
      premeasuredTargetPopoverOverflow = measureTargetPopoverOverflow(true);
    }
    if (currentActiveSynergies.length > 0 && !synergyStrip.hidden) {
      if (isSynergyStripAncestorHidden()) {
        lastSynergyStripWasUnmeasured = true;
      } else {
        syncSynergyStripOverflow();
      }
    }
    if (premeasuredRelicOverflow !== undefined) {
      applyRelicListOverflow(premeasuredRelicOverflow);
    }
    if (premeasuredDownsideOverflow !== undefined) {
      applyDownsideLedgerOverflow(premeasuredDownsideOverflow);
    }
    if (premeasuredTargetPopoverOverflow !== undefined) {
      applyTargetPopoverScrollCue(premeasuredTargetPopoverOverflow);
    }
    if (premeasuredPactPopoverOverflow !== undefined) {
      applyPactPopoverScrollCue(premeasuredPactPopoverOverflow);
    }
    if (dpr !== lastRenderedDpr) {
      lastRenderedDpr = dpr;
      syncStaticDprIcons();
      if (hasRenderedRelics && currentRelics.length > 0) {
        renderRelics(currentRelics, dpr, true);
      }
      if (hasRenderedParty) {
        syncPartySlots(lastPartyUnits, dpr, lastActiveMatchupCtx);
      }
    }
    if (inspectedPartySlot !== null) {
      syncPartyAffixPopover(premeasuredAffixAnchor);
    }
    if (
      mmSize.w === lastMinimapW &&
      mmSize.h === lastMinimapH &&
      dpr === lastMinimapDpr &&
      hasRenderedMinimap
    ) {
      return;
    }
    if (lastDungeonView === null || minimapPanel.hidden) {
      hasRenderedMinimap = false;
      lastMinimapDungeonRef = null;
      return;
    }
    const resizeCols = safeInt(safeHudProp<number>(lastDungeonView, 'width', 1), 1);
    const resizeRows = safeInt(safeHudProp<number>(lastDungeonView, 'height', 1), 1);
    try {
      collectMinimapHearthSnapshots(
        lastDungeonView,
        resizeCols,
        resizeRows,
        minimapHearthsHashScratch,
      );
      collectMinimapBrazierSnapshots(
        lastDungeonView,
        resizeCols,
        resizeRows,
        minimapBraziersHashScratch,
      );
      let resizeCells: DungeonView['cells'];
      try {
        resizeCells = lastDungeonView.cells;
      } catch {
        resizeCells = [];
      }
      scanMinimapCellsInto(
        resizeCells,
        minimapCellsScanScratch,
        resizeCols,
        resizeRows,
        minimapHearthsHashScratch,
        minimapBraziersHashScratch,
      );
      storeMinimapCache(
        lastDungeonView,
        minimapCellsScanScratch.hash,
        minimapCellsScanScratch.hearthsHash,
        minimapCellsScanScratch.braziersHash,
        mmSize,
        dpr,
      );
      renderMinimap(
        minimapCanvas,
        lastDungeonView,
        minimapHearthsHashScratch,
        minimapBraziersHashScratch,
      );
    } finally {
      minimapHearthsHashScratch.length = 0;
      minimapBraziersHashScratch.length = 0;
    }
  };

  const onWindowResize = (): void => {
    if (destroyed) {
      return;
    }
    invalidateSteadyVisibleDialogCache();
    const synergyAncestorHidden =
      currentActiveSynergies.length > 0 &&
      !synergyStrip.hidden &&
      isSynergyStripAncestorHidden();
    if (synergyAncestorHidden) {
      lastSynergyStripWasUnmeasured = true;
    }
    const synergyNeedsOverflowCheck =
      currentActiveSynergies.length > 0 &&
      !synergyStrip.hidden &&
      !synergyAncestorHidden;
    const relicAncestorHidden =
      currentRelics.length > 0 &&
      !relicList.hidden &&
      isSynergyStripAncestorHidden();
    if (relicAncestorHidden) {
      lastRelicListWasUnmeasured = true;
    }
    const relicNeedsOverflowCheck =
      currentRelics.length > 0 &&
      !relicList.hidden &&
      !relicAncestorHidden;
    const partyPopoverNeedsReanchor = inspectedPartySlot !== null;
    const downsideAncestorHidden =
      lastRenderedDownsideLedger &&
      !relicPopover.hidden &&
      !popDownsideLedgerList.hidden &&
      isSynergyStripAncestorHidden();
    if (downsideAncestorHidden) {
      lastDownsideLedgerWasUnmeasured = true;
    }
    const downsideLedgerNeedsOverflowCheck =
      lastRenderedDownsideLedger &&
      !relicPopover.hidden &&
      !popDownsideLedgerList.hidden &&
      !downsideAncestorHidden;
    const targetPopoverNeedsOverflowCheck = !targetPopover.hidden;
    const pactPopoverNeedsOverflowCheck = !pactPopover.hidden;
    const mmSize = getMinimapCssSize();
    const dpr = getHiDpiRatio();
    const dprChanged = dpr !== lastRenderedDpr;
    const minimapNeedsResize =
      mmSize.w !== lastMinimapW ||
      mmSize.h !== lastMinimapH ||
      dpr !== lastMinimapDpr ||
      !hasRenderedMinimap;
    if (
      !dprChanged &&
      !minimapNeedsResize &&
      !synergyNeedsOverflowCheck &&
      !relicNeedsOverflowCheck &&
      !partyPopoverNeedsReanchor &&
      !downsideLedgerNeedsOverflowCheck &&
      !targetPopoverNeedsOverflowCheck &&
      !pactPopoverNeedsOverflowCheck
    ) {
      return;
    }
    if (
      !dprChanged &&
      !synergyNeedsOverflowCheck &&
      !relicNeedsOverflowCheck &&
      !partyPopoverNeedsReanchor &&
      !downsideLedgerNeedsOverflowCheck &&
      !targetPopoverNeedsOverflowCheck &&
      !pactPopoverNeedsOverflowCheck &&
      (lastDungeonView === null || minimapPanel.hidden)
    ) {
      hasRenderedMinimap = false;
      lastMinimapDungeonRef = null;
      return;
    }
    if (targetPopoverNeedsOverflowCheck) {
      cancelTargetPopoverScrollCueRaf();
    }
    if (pactPopoverNeedsOverflowCheck) {
      cancelPactPopoverScrollCueRaf();
    }
    if (
      synergyNeedsOverflowCheck ||
      relicNeedsOverflowCheck ||
      downsideLedgerNeedsOverflowCheck
    ) {
      if (synergyNeedsOverflowCheck) {
        lastMeasuredSynergyOverflowOrigin = null;
        lastAuthoritativeSynergyHiddenCount = 0;
      }
      if (relicNeedsOverflowCheck) {
        lastMeasuredRelicClientH = 0;
        lastMeasuredRelicScrollH = 0;
        lastAuthoritativeRelicHiddenCount = 0;
      }
      if (downsideLedgerNeedsOverflowCheck) {
        resetDownsideLedgerMeasureCache();
      }
      cancelPendingSynergyOverflowRaf();
    }
    if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
      if (pendingResizeRafId !== null) {
        return;
      }
      let completedSync = false;
      const rafId = window.requestAnimationFrame(() => {
        completedSync = true;
        applyMinimapResize();
      });
      if (!completedSync) {
        pendingResizeRafId = rafId;
      }
    } else {
      applyMinimapResize();
    }
  };

  const onMotionClick = (): void => {
    if (destroyed) {
      return;
    }
    blurSafe(motionBtn);
    callHudHandler(handlers, 'onToggleMotionMode');
  };

  const onEntranceSkipHintClick = (): void => {
    if (destroyed) {
      return;
    }
    try {
      if (typeof entranceSkipHintBtn.blur === 'function') {
        entranceSkipHintBtn.blur();
      }
    } catch {
      // Guard throwing blur() stubs
    }
    callHudHandler(handlers, 'onSkipBattleEntrance');
  };

  codexBtn.addEventListener('click', onCodexClick);
  saveBtn.addEventListener('click', onSaveClick);
  motionBtn.addEventListener('click', onMotionClick);
  entranceSkipHintBtn.addEventListener('click', onEntranceSkipHintClick);
  muteBtn.addEventListener('click', onMuteClick);
  mixerToggleBtn.addEventListener('click', onMixerToggleClick);
  mixerMuteBtn.addEventListener('click', onMixerMuteClick);
  mixerCloseBtn.addEventListener('click', onMixerCloseClick);
  masterSliderRow.input.addEventListener('input', onMasterSliderInput);
  masterSliderRow.input.addEventListener('change', onMixerSliderChange);
  sfxSliderRow.input.addEventListener('input', onSfxSliderInput);
  sfxSliderRow.input.addEventListener('change', onMixerSliderChange);
  ambienceSliderRow.input.addEventListener('input', onAmbienceSliderInput);
  ambienceSliderRow.input.addEventListener('change', onMixerSliderChange);
  skillBtn0.addEventListener('click', onSkill0Click);
  skillBtn1.addEventListener('click', onSkill1Click);
  skillBtn2.addEventListener('click', onSkill2Click);
  battleActions.addEventListener('mouseover', onSkillPointerOver);
  battleActions.addEventListener('mouseout', onSkillPointerOut);
  battleActions.addEventListener('focusin', onSkillFocusIn);
  battleActions.addEventListener('focusout', onSkillFocusOut);
  partyStrip.addEventListener('mouseover', onPartyPointerOver);
  partyStrip.addEventListener('mouseout', onPartyPointerOut);
  partyStrip.addEventListener('contextmenu', onPartyContextMenu);
  partyStrip.addEventListener('focusin', onPartyFocusIn);
  partyStrip.addEventListener('focusout', onPartyFocusOut);
  partyStrip.addEventListener('wheel', onPartyWheel, { passive: false });
  partyAffixPinBtn.addEventListener('click', onPartyAffixPinClick);
  targetBtn.addEventListener('click', onTargetClick);
  targetInspectBtn.addEventListener('click', onTargetInspectClick);
  targetInspectBtn.addEventListener('mouseover', onTargetInspectPointerOver);
  targetInspectBtn.addEventListener('mouseout', onTargetInspectPointerOut);
  targetInspectBtn.addEventListener('focusin', onTargetInspectFocusIn);
  targetInspectBtn.addEventListener('focusout', onTargetInspectFocusOut);
  targetPopover.addEventListener('mouseover', onTargetPopoverPointerOver);
  targetPopover.addEventListener('mouseout', onTargetInspectPointerOut);
  targetPopover.addEventListener('focusin', onTargetInspectFocusIn);
  targetPopover.addEventListener('focusout', onTargetInspectFocusOut);
  targetPopover.addEventListener('scroll', onTargetPopoverScroll, TARGET_POPOVER_SCROLL_OPTS);
  targetPopTabs.addEventListener('click', onTargetPopTabsClick);
  targetPopTabs.addEventListener('keydown', onTargetPopTabsKeyDown);
  skillInspectBtn.addEventListener('click', onSkillInspectClick);
  battleLogBtn.addEventListener('click', onBattleLogClick);
  battleLogFilterAllBtn.addEventListener('click', onBattleLogFilterAllClick);
  battleLogFilterKeyBtn.addEventListener('click', onBattleLogFilterKeyClick);
  pactBtn.addEventListener('click', onPactClick);
  pactSlot.addEventListener('mouseover', onPactTriggerPointerOver);
  pactSlot.addEventListener('mouseout', onPactTriggerPointerOut);
  pactSlot.addEventListener('focusin', onPactTriggerFocusIn);
  pactSlot.addEventListener('focusout', onPactTriggerFocusOut);
  bindingChanceWrap.addEventListener('mouseover', onPactTriggerPointerOver);
  bindingChanceWrap.addEventListener('mouseout', onPactTriggerPointerOut);
  bindingFactors.addEventListener('mouseover', onPactTriggerPointerOver);
  bindingFactors.addEventListener('mouseout', onPactTriggerPointerOut);
  bindingFactors.addEventListener('focusin', onPactTriggerFocusIn);
  bindingFactors.addEventListener('focusout', onPactTriggerFocusOut);
  factorBonusChip.addEventListener('click', onFactorBonusChipClick);
  factorBonusChip.addEventListener('keydown', onFactorBonusChipKeyDown);
  pactPopover.addEventListener('mouseover', onPactPopoverPointerOver);
  pactPopover.addEventListener('mouseout', onPactTriggerPointerOut);
  pactPopover.addEventListener('focusin', onPactTriggerFocusIn);
  pactPopover.addEventListener('focusout', onPactTriggerFocusOut);
  pactPopover.addEventListener('scroll', onPactPopoverScroll, TARGET_POPOVER_SCROLL_OPTS);
  fleeBtn.addEventListener('click', onFleeClick);
  coachDismissBtn.addEventListener('click', onCoachDismissClick);
  relicToastDismissBtn.addEventListener('click', onRelicToastDismissClick);
  // Core [R156-4][P1]: Append DOM & bind global listeners atomically; roll back on any failure.
  let appendedRoot = false;
  let appendedRelicToast = false;
  let attachedDocMouseDown = false;
  let attachedWinKeyDown = false;
  let attachedWinResize = false;
  try {
    container.appendChild(root);
    appendedRoot = true;
    container.appendChild(relicToastLayer);
    appendedRelicToast = true;
    document.addEventListener('mousedown', onDocumentPointerDown);
    attachedDocMouseDown = true;
    window.addEventListener('keydown', onWindowKeyDown);
    attachedWinKeyDown = true;
    window.addEventListener('resize', onWindowResize);
    attachedWinResize = true;
  } catch (err) {
    if (attachedWinResize) {
      try { window.removeEventListener('resize', onWindowResize); } catch { /* ignore */ }
    }
    if (attachedWinKeyDown) {
      try { window.removeEventListener('keydown', onWindowKeyDown); } catch { /* ignore */ }
    }
    if (attachedDocMouseDown) {
      try { document.removeEventListener('mousedown', onDocumentPointerDown); } catch { /* ignore */ }
    }
    if (appendedRelicToast) {
      try { relicToastLayer.remove(); } catch { /* ignore */ }
    }
    if (appendedRoot) {
      try { root.remove(); } catch { /* ignore */ }
    }
    throw err;
  }

  // =========================================================================
  // Controller API
  // =========================================================================
  let lastIsLiveBattlePhase = false;
  let lastInBattleOutro = false;
  let lastHasPartyBlockingModal = false;
  let lastBindingBaseVisible = false;
  let lastBattleCoachBaseVisible = false;
  let lastOnboardingHighlightAction: string | null = null;

  function applyBattleHudAlpha(
    rawAlpha: number | undefined,
    deferPartyAffixSync = false,
    preResolvedHasTarget?: boolean,
  ): void {
    const prevBindingHidden = bindingBar.hidden;
    const hudAlpha =
      lastIsLiveBattlePhase && rawAlpha !== undefined && Number.isFinite(rawAlpha)
        ? Math.max(0, Math.min(1, rawAlpha))
        : 1;
    const prevAlphaReady = currentBattleHudAlpha >= 1;
    currentBattleHudAlpha = hudAlpha;
    const nextAlphaReady = currentBattleHudAlpha >= 1;
    const nextBindingHidden = hudAlpha <= 0.01 ? true : !lastBindingBaseVisible;

    // Phase 1 (Pure Reads): measure party affix anchor BEFORE mutating bindingBar.hidden /
    // coachStrip / pulse classes so setBattleHudAlpha() never suffers Write -> Sync-Read reflow.
    let premeasuredAffixAnchor: PartyAffixAnchorMeasurement | undefined;
    if (
      !deferPartyAffixSync &&
      !(hudAlpha < 1 && (pinnedPartySlot !== null || partyAffixHoverCloseTimer !== null)) &&
      (nextBindingHidden !== prevBindingHidden || nextAlphaReady !== prevAlphaReady) &&
      inspectedPartySlot !== null
    ) {
      const inspectedUnit = readSafeLastPartyUnit(inspectedPartySlot);
      if (canInspectPartySlot(inspectedUnit, lastIsPartyBattlePhase, nextAlphaReady)) {
        premeasuredAffixAnchor = measurePartyAffixAnchor(inspectedPartySlot, !nextBindingHidden);
      }
    }

    if (hudAlpha <= 0.01) {
      setBindingBarHidden(true);
      if (bindingBar.style.opacity !== '') {
        bindingBar.style.opacity = '';
      }
      if (bindingBar.style.pointerEvents !== '') {
        bindingBar.style.pointerEvents = '';
      }
      if (inspectedSkillSlot !== null) {
        closeSkillPopover();
      }
      if (isTargetInspectorOpen() || !targetPopover.hidden) {
        closeTargetPopover();
      }
      if (battleLogOpen || !battleLogDrawer.hidden) {
        closeBattleLogDrawer();
      }
      if (isPactPopoverOpen() || !pactPopover.hidden) {
        closePactPopover();
      }
      if (pinnedPartySlot !== null || partyAffixHoverCloseTimer !== null) {
        closePartyAffixPopover();
      }
      if (lastBattleCoachBaseVisible && !coachStrip.hidden) {
        coachStrip.hidden = true;
      }
      if (coachStrip.style.opacity !== '') {
        coachStrip.style.opacity = '';
      }
      if (coachStrip.style.pointerEvents !== '') {
        coachStrip.style.pointerEvents = '';
      }
    } else if (hudAlpha < 1) {
      const alphaStr = hudAlpha.toFixed(3);
      const wantBindingHidden = !lastBindingBaseVisible;
      setBindingBarHidden(wantBindingHidden);
      if (!bindingBar.hidden) {
        if (bindingBar.style.opacity !== alphaStr) {
          bindingBar.style.opacity = alphaStr;
        }
        if (bindingBar.style.pointerEvents !== 'none') {
          bindingBar.style.pointerEvents = 'none';
        }
      } else {
        if (bindingBar.style.opacity !== '') {
          bindingBar.style.opacity = '';
        }
        if (bindingBar.style.pointerEvents !== '') {
          bindingBar.style.pointerEvents = '';
        }
      }
      if (inspectedSkillSlot !== null) {
        closeSkillPopover();
      }
      if (isTargetInspectorOpen() || !targetPopover.hidden) {
        closeTargetPopover();
      }
      if (battleLogOpen || !battleLogDrawer.hidden) {
        closeBattleLogDrawer();
      }
      if (isPactPopoverOpen() || !pactPopover.hidden) {
        closePactPopover();
      }
      if (pinnedPartySlot !== null || partyAffixHoverCloseTimer !== null) {
        closePartyAffixPopover();
      }
      if (lastBattleCoachBaseVisible) {
        if (coachStrip.hidden) {
          coachStrip.hidden = false;
        }
        if (coachStrip.style.opacity !== alphaStr) {
          coachStrip.style.opacity = alphaStr;
        }
        if (coachStrip.style.pointerEvents !== 'none') {
          coachStrip.style.pointerEvents = 'none';
        }
      } else {
        if (coachStrip.style.opacity !== '') {
          coachStrip.style.opacity = '';
        }
        if (coachStrip.style.pointerEvents !== '') {
          coachStrip.style.pointerEvents = '';
        }
      }
    } else {
      const wantBindingHidden = !lastBindingBaseVisible;
      setBindingBarHidden(wantBindingHidden);
      if (bindingBar.style.opacity !== '') {
        bindingBar.style.opacity = '';
      }
      if (bindingBar.style.pointerEvents !== '') {
        bindingBar.style.pointerEvents = '';
      }
      if (lastBattleCoachBaseVisible && coachStrip.hidden) {
        coachStrip.hidden = false;
      }
      if (coachStrip.style.opacity !== '') {
        coachStrip.style.opacity = '';
      }
      if (coachStrip.style.pointerEvents !== '') {
        coachStrip.style.pointerEvents = '';
      }
    }

    const actionsVisible = !bindingBar.hidden && !battleActions.hidden;
    if (!lastIsLiveBattlePhase || hudAlpha < 1 || !actionsVisible) {
      applyBattleCadenceLocked(false);
    }
    if (lastIsLiveBattlePhase && hudAlpha >= 1) {
      applyBattleEntranceSkipHint(false);
    }
    const highlightSkill0 =
      actionsVisible &&
      lastOnboardingHighlightAction === 'skill0' &&
      !skillBtn0.hidden &&
      !skillBtn0.disabled;
    const highlightSkill1 =
      actionsVisible &&
      lastOnboardingHighlightAction === 'skill1' &&
      !skillBtn1.hidden &&
      !skillBtn1.disabled;
    const highlightSkill2 =
      actionsVisible &&
      lastOnboardingHighlightAction === 'skill2' &&
      !skillBtn2.hidden &&
      !skillBtn2.disabled;
    const highlightPact =
      actionsVisible &&
      lastOnboardingHighlightAction === 'pact' &&
      !pactBtn.hidden &&
      !pactBtn.disabled;
    const nextCoachPulseMask =
      (highlightSkill0 ? 1 : 0) |
      (highlightSkill1 ? 2 : 0) |
      (highlightSkill2 ? 4 : 0) |
      (highlightPact ? 8 : 0);
    if (nextCoachPulseMask !== lastCoachPulseMask) {
      lastCoachPulseMask = nextCoachPulseMask;
      setElementClass(skillBtn0, 'nc-btn--coach-pulse', highlightSkill0);
      setElementClass(skillBtn1, 'nc-btn--coach-pulse', highlightSkill1);
      setElementClass(skillBtn2, 'nc-btn--coach-pulse', highlightSkill2);
      setElementClass(pactBtn, 'nc-btn--coach-pulse', highlightPact);
    }
    syncSkillInspectButtonState();
    syncTargetInspectButtonState(
      preResolvedHasTarget !== undefined
        ? preResolvedHasTarget
        : currentInspectedBattle !== null
          ? lastResolvedHasLockedTarget
          : false,
    );
    syncBattleLogButtonState();
    if (
      !deferPartyAffixSync &&
      (bindingBar.hidden !== prevBindingHidden || nextAlphaReady !== prevAlphaReady) &&
      inspectedPartySlot !== null
    ) {
      syncPartyAffixPopover(premeasuredAffixAnchor);
    }
  }

  function setBattleHudAlpha(alpha: number): void {
    if (destroyed || !lastIsLiveBattlePhase) {
      return;
    }
    applyBattleHudAlpha(alpha);
  }

  function setBattleCadenceLocked(
    locked: boolean,
    sweepParity?: BattleCadenceSweepParity,
  ): void {
    if (destroyed) {
      return;
    }
    applyBattleCadenceLocked(locked, sweepParity);
  }

  function setBattleEntranceSkipHint(visible: boolean, isBoss = false): void {
    if (destroyed) {
      return;
    }
    applyBattleEntranceSkipHint(visible, isBoss);
  }

  function clearSkillInspect(): void {
    if (destroyed) {
      return;
    }
    closeSkillPopover();
  }

  function cycleSkillInspect(): number | null {
    if (destroyed || mixerOpen) {
      return null;
    }
    if (
      bindingBar.hidden ||
      battleActions.hidden ||
      bindingBar.style.pointerEvents === 'none'
    ) {
      closeSkillPopover();
      return null;
    }
    const startIdx =
      inspectedSkillSlot === null || skillPopover.hidden || inspectedSkillSlot < 0
        ? 0
        : inspectedSkillSlot + 1;
    const nextSlot = findNextInspectableSkillSlot(startIdx);
    if (nextSlot === null) {
      closeSkillPopover();
      return null;
    }
    inspectedSkillSlot = nextSlot;
    inspectedSkillPinned = true;
    syncSkillPopover();
    return inspectedSkillSlot;
  }

  function update(vm: UiViewModel, options?: HudUpdateOptions): void {
    if (destroyed || !isSafeHudRecord(vm)) {
      return;
    }

    // Phase 1 (Pure Reads): pre-measure party affix anchor & external dialog visibility BEFORE any
    // update() DOM writes so neither check can trigger a Write→Read Forced Synchronous Layout (FSL).
    const rawParty = safeHudProp<unknown>(vm, 'party', null);
    const nextPartyUnits: readonly UnitView[] = safeIsArray(rawParty)
      ? (rawParty as readonly UnitView[])
      : [];
    const vmPhase = safeHudProp<UiViewModel['phase']>(vm, 'phase', 'explore');
    const rawBattle = safeHudProp<unknown>(vm, 'battle', null);
    const safeBattle = isSafeHudRecord(rawBattle) ? (rawBattle as unknown as BattleView) : null;
    const rawBattleBinding =
      safeBattle !== null ? safeHudProp<unknown>(safeBattle, 'binding', null) : null;
    const hasSafeBattleBinding = isSafeHudRecord(rawBattleBinding);
    // R69-B9N ([R168-2]): Snapshot all 6 options fields once via isSafeHudRecord + safeHudProp (0 TOCTOU / 0 revoked Proxy throws)
    const safeOpts = isSafeHudRecord(options) ? options : null;
    const optIsPreview =
      safeOpts !== null && safeHudProp<unknown>(safeOpts, 'isPreview', false) === true;
    const optInBattleOutro =
      safeOpts !== null && safeHudProp<unknown>(safeOpts, 'inBattleOutro', false) === true;
    const rawOptBattleHudAlpha =
      safeOpts !== null ? safeHudProp<unknown>(safeOpts, 'battleHudAlpha', undefined) : undefined;
    const optBattleHudAlpha =
      typeof rawOptBattleHudAlpha === 'number' && Number.isFinite(rawOptBattleHudAlpha)
        ? rawOptBattleHudAlpha
        : undefined;
    const rawOptMotionMode =
      safeOpts !== null ? safeHudProp<unknown>(safeOpts, 'motionMode', undefined) : undefined;
    const optMotionMode: 'full' | 'reduced' | undefined =
      rawOptMotionMode === 'full' || rawOptMotionMode === 'reduced' ? rawOptMotionMode : undefined;
    const rawOptReducedStimulus =
      safeOpts !== null ? safeHudProp<unknown>(safeOpts, 'reducedStimulus', undefined) : undefined;
    const optReducedStimulus: boolean | undefined =
      typeof rawOptReducedStimulus === 'boolean' ? rawOptReducedStimulus : undefined;
    const optOsReducedMotion =
      safeOpts !== null && safeHudProp<unknown>(safeOpts, 'osReducedMotion', false) === true;

    const nextIsLiveBattlePhase =
      vmPhase === 'battle' && !optIsPreview && !optInBattleOutro;
    const nextBindingBaseVisible = safeBattle !== null && hasSafeBattleBinding;
    const nextHudAlpha =
      nextIsLiveBattlePhase && optBattleHudAlpha !== undefined
        ? Math.max(0, Math.min(1, optBattleHudAlpha))
        : 1;
    const nextBindingHidden = nextHudAlpha <= 0.01 ? true : !nextBindingBaseVisible;
    const nextIsPartyBattlePhase =
      vmPhase === 'battle' && safeBattle !== null && !optInBattleOutro;
    const hasExploreBlockingModal =
      safeHudProp<unknown>(vm, 'shrineOffer', null) != null ||
      safeHudProp<unknown>(vm, 'sanctuaryPrompt', null) != null ||
      safeHudProp<unknown>(vm, 'pendingVault', null) != null ||
      safeHudProp<unknown>(vm, 'altarOffer', null) != null ||
      safeHudProp<unknown>(vm, 'eliteTrialOffer', null) != null;
    const vmSettlement = safeHudProp<unknown>(vm, 'settlement', null);
    const nextHasPartyBlockingModal =
      hasExploreBlockingModal ||
      vmSettlement != null ||
      vmPhase === 'victory' ||
      vmPhase === 'gameover' ||
      vmPhase === 'base_camp';
    const inBattleNow = vmPhase === 'battle' || safeBattle !== null;
    const inBattleChanged = lastInBattleForParty !== null && lastInBattleForParty !== inBattleNow;
    const nextInBattleOutro = optInBattleOutro;
    const rawSaveNotice = safeHudProp<unknown>(vm, 'saveNotice', null);
    const safeSaveNotice = isSafeHudRecord(rawSaveNotice)
      ? (rawSaveNotice as unknown as NonNullable<UiViewModel['saveNotice']>)
      : null;
    const rawSaveNoticeText =
      safeSaveNotice !== null ? safeHudProp<unknown>(safeSaveNotice, 'text', '') : '';
    const saveNoticeText = safeTrim(rawSaveNoticeText);
    const rawLatestEventLine = safeHudProp<unknown>(vm, 'latestEventLine', '');
    const latestEventText = safeTrim(rawLatestEventLine);
    const needsOtherDialogCheckForMixer = mixerOpen && !nextHasPartyBlockingModal;
    const needsOtherDialogCheckForPartyAffix =
      (pinnedPartySlot !== null || partyAffixHoverCloseTimer !== null) &&
      !(nextInBattleOutro || inBattleChanged || nextHasPartyBlockingModal);
    const needsOtherDialogCheckForWhisper =
      !nextHasPartyBlockingModal &&
      (lastWhisperKey !== 'hidden' || saveNoticeText.length > 0 || latestEventText.length > 0);
    const allowWhisperSteadyDialogCache =
      !needsOtherDialogCheckForMixer &&
      !needsOtherDialogCheckForPartyAffix &&
      needsOtherDialogCheckForWhisper;
    const needsAnyOtherDialogCheck =
      needsOtherDialogCheckForMixer ||
      needsOtherDialogCheckForPartyAffix ||
      needsOtherDialogCheckForWhisper;
    const premeasuredHasOtherVisibleDialog = needsAnyOtherDialogCheck
      ? hasOtherVisibleDialog(allowWhisperSteadyDialogCache)
      : false;
    if (!needsAnyOtherDialogCheck && cachedVisibleDialogEl !== null) {
      invalidateSteadyVisibleDialogCache();
    }
    let premeasuredAffixAnchor: PartyAffixAnchorMeasurement | undefined;
    if (inspectedPartySlot !== null) {
      const inspectedUnit = safeHudHasIndex(nextPartyUnits, inspectedPartySlot)
        ? safeHudProp<UnitView | undefined>(nextPartyUnits, String(inspectedPartySlot), undefined)
        : undefined;
      if (canInspectPartySlot(inspectedUnit, nextIsPartyBattlePhase, nextHudAlpha >= 1)) {
        premeasuredAffixAnchor = measurePartyAffixAnchor(inspectedPartySlot, !nextBindingHidden);
      }
    }

    const rawDungeon = safeHudProp<unknown>(vm, 'dungeon', null);
    const dungeon = isSafeHudRecord(rawDungeon) ? (rawDungeon as unknown as DungeonView) : null;
    const rawCodex = safeHudProp<unknown>(vm, 'codex', null);
    const codex = isSafeHudRecord(rawCodex) ? (rawCodex as unknown as CodexView) : null;
    const rawDungeonFloor = dungeon !== null ? safeHudProp<unknown>(dungeon, 'floor', 1) : 1;
    const safeFloor = safeInt(rawDungeonFloor as number, 1);
    const safeMaxFloor = dungeon !== null ? safeInt(safeHudProp<number>(dungeon, 'maxFloor', 1), 1) : 1;
    const safeTurn = dungeon !== null ? safeInt(safeHudProp<number>(dungeon, 'turn', 0), 0) : 0;
    const safePlayerX = dungeon !== null ? safeInt(safeHudProp<number>(dungeon, 'playerX', 0), 0) : 0;
    const safePlayerY = dungeon !== null ? safeInt(safeHudProp<number>(dungeon, 'playerY', 0), 0) : 0;
    const safeBoundCount = codex !== null ? safeInt(safeHudProp<number>(codex, 'boundSpeciesCount', 0), 0) : 0;
    const safeTotalSpecies = codex !== null ? safeInt(safeHudProp<number>(codex, 'totalSpecies', 0), 0) : 0;
    const safeCompletionPct = clampPct(
      codex !== null ? safeInt(safeHudProp<number>(codex, 'completionPct', 0), 0) : 0,
    );

    // Top bar (memoized so identical steady frames incur 0 redundant DOM writes)
    const rawHostility = dungeon !== null ? safeHudProp<unknown>(dungeon, 'floorHostility', undefined) : undefined;
    const safeHostility = rawHostility !== undefined ? safeInt(rawHostility as number, 0) : null;
    const rawChasing = dungeon !== null ? safeHudProp<unknown>(dungeon, 'chasingCount', undefined) : undefined;
    const safeChasing = rawChasing !== undefined ? safeInt(rawChasing as number, 0) : 0;
    const showChasing = vmPhase === 'explore' && safeChasing > 0;
    const isPreviewMode = optIsPreview;
    const rawSaveStatusLabel = safeHudProp<unknown>(vm, 'saveStatusLabel', '');
    const rawSaveLabel = typeof rawSaveStatusLabel === 'string' ? rawSaveStatusLabel : '';
    const rawSeedLabelVal = safeHudProp<unknown>(vm, 'seedLabel', '');
    const safeSeedLabel = typeof rawSeedLabelVal === 'string' ? rawSeedLabelVal : '';
    const rawSaveTone =
      safeSaveNotice !== null ? safeHudProp<unknown>(safeSaveNotice, 'tone', '') : '';
    const saveTone = typeof rawSaveTone === 'string' ? rawSaveTone : '';
    const hasExplicitMotion = optMotionMode !== undefined || optReducedStimulus !== undefined;
    const existingDatasetMotion =
      container.dataset?.ncMotion === 'reduced' || container.dataset?.ncMotion === 'full'
        ? container.dataset.ncMotion
        : undefined;
    let resolvedOsReduced = optOsReducedMotion;
    let motionMode: 'full' | 'reduced';
    if (optMotionMode !== undefined) {
      motionMode = optMotionMode;
    } else if (optReducedStimulus !== undefined) {
      motionMode = optReducedStimulus ? 'reduced' : 'full';
    } else if (existingDatasetMotion !== undefined) {
      motionMode = existingDatasetMotion;
    } else {
      resolvedOsReduced = optOsReducedMotion || detectOsReducedMotion();
      // Default always stays `'full'`; OS `prefers-reduced-motion` only lowers shake/flash stimuli.
      motionMode = 'full';
    }
    const isReducedMode = motionMode === 'reduced';
    if (safeTurn !== lastTopBarTurn) {
      lastTopBarTurn = safeTurn;
      turnValue.textContent = String(safeTurn);
    }
    const vmAudioMuted = Boolean(safeHudProp<unknown>(vm, 'audioMuted', false));
    const rawIsBossFloor = dungeon !== null ? safeHudProp<unknown>(dungeon, 'isBossFloor', undefined) : undefined;
    const isBossFloorFlag =
      typeof rawIsBossFloor === 'boolean' ? rawIsBossFloor : undefined;
    const rawFloorTitle = dungeon !== null ? safeHudProp<unknown>(dungeon, 'floorTitle', undefined) : undefined;
    const safeFloorTitle = typeof rawFloorTitle === 'string' ? rawFloorTitle : '';
    const nextTopBarKey =
      `${safeFloor}/${safeMaxFloor}/${isBossFloorFlag === true ? 1 : isBossFloorFlag === false ? 0 : 'u'}\u0000${safeFloorTitle}\u0000${safeHostility ?? 'n'}\u0000${showChasing ? safeChasing : 0}` +
      `\u0000${safeSeedLabel}\u0000${isPreviewMode ? 1 : 0}\u0000${rawSaveLabel}\u0000${saveTone}` +
      `\u0000${safeBoundCount}/${safeTotalSpecies}/${safeCompletionPct}` +
      `\u0000${isReducedMode ? 1 : 0}\u0000${resolvedOsReduced ? 1 : 0}\u0000${hasExplicitMotion ? 1 : 0}\u0000${vmAudioMuted ? 1 : 0}`;
    if (nextTopBarKey !== lastTopBarKey) {
      lastTopBarKey = nextTopBarKey;
      const isFinalFloor = safeMaxFloor > 1 && safeFloor >= safeMaxFloor;
      const isBossFinalFloor =
        isFinalFloor &&
        (isBossFloorFlag !== undefined
          ? isBossFloorFlag
          : safeFloor % 3 === 0 || (safeMaxFloor >= 5 && safeFloor === safeMaxFloor));
      floorBadge.textContent = isFinalFloor
        ? `第 ${safeFloor}/${safeMaxFloor} 层 · 终层`
        : `第 ${safeFloor}/${safeMaxFloor} 层`;
      floorBadge.title = isFinalFloor
        ? isBossFinalFloor
          ? `第 ${safeFloor}/${safeMaxFloor} 层（终层 · 镇渊首领）`
          : `第 ${safeFloor}/${safeMaxFloor} 层（终层）`
        : '';
      floorTitle.textContent = safeFloorTitle;
      if (safeHostility !== null) {
        const floorHostTip = formatFloorHostilityTooltip(safeHostility);
        hostilityPill.hidden = false;
        hostilityValue.textContent = String(safeHostility);
        hostilityPill.title = floorHostTip;
        hostilityPill.setAttribute('aria-label', floorHostTip);
      } else {
        hostilityPill.hidden = true;
      }
      chasingPill.hidden = !showChasing;
      if (showChasing) {
        chasingPill.textContent = `▲ 追击 ${safeChasing} 只`;
      }

      seedPill.textContent = safeSeedLabel;
      seedPill.hidden = safeTrim(safeSeedLabel).length === 0;

      previewBadge.hidden = !isPreviewMode;
      if (!isPreviewMode && safeTrim(rawSaveLabel).length > 0) {
        const normalizedSaveLabel = rawSaveLabel.replace(/^⚠[\uFE0E\uFE0F]?\s*/, '▲ ');
        saveBtn.hidden = false;
        saveBtn.textContent = normalizedSaveLabel;
        saveBtn.className =
          saveTone === 'warn' ||
          rawSaveLabel.startsWith('⚠') ||
          normalizedSaveLabel.startsWith('▲')
            ? 'nc-btn nc-save-pill nc-save-pill--warn'
            : 'nc-btn nc-save-pill';
      } else {
        saveBtn.hidden = true;
      }

      codexBtnText.textContent = `兽谱 (${safeBoundCount}/${safeTotalSpecies})`;
      codexBtnPct.textContent = `${safeCompletionPct}%`;
      codexBtn.setAttribute(
        'aria-label',
        `打开兽谱，已结契 ${safeBoundCount}/${safeTotalSpecies}，完成度 ${safeCompletionPct}%`,
      );

      motionBtn.textContent = isReducedMode ? '动画：精简' : '动画：完整';
      motionBtn.setAttribute('aria-pressed', String(isReducedMode));
      motionBtn.className = isReducedMode ? 'nc-btn nc-motion-btn nc-btn--active' : 'nc-btn nc-motion-btn';
      motionBtn.title = isReducedMode
        ? '当前：精简动画（0.34秒快速进场过渡与0.5秒回合横幅，已关闭震屏、受击暖闪与大片粒子；保留走路、游荡异兽滑移与战斗位移）。点击切换回完整。'
        : resolvedOsReduced
          ? '当前：完整动画（已配合系统「减少动画」降低震屏与受击暖闪；进场过场与五行特效照常播放）。点击可切换为精简模式。'
          : '当前：完整动画（含进场演出、震屏、受击暖闪与五行粒子特效）。点击切换为精简模式。';
      setElementClass(root, 'nc-hud--reduced-motion', isReducedMode);
      if (container.dataset && hasExplicitMotion) {
        container.dataset.ncMotion = isReducedMode ? 'reduced' : 'full';
        wroteDatasetMotion = true;
      }

      muteBtn.textContent = vmAudioMuted ? '✕ 静音 [M]' : '♪ 音效 [M]';
      muteBtn.setAttribute('aria-pressed', String(vmAudioMuted));
      muteBtn.className = vmAudioMuted ? 'nc-btn nc-btn--active' : 'nc-btn';
    }

    if (mixerOpen && (nextHasPartyBlockingModal || premeasuredHasOtherVisibleDialog)) {
      setMixerOpen(false);
    }

    // Audio Mixer Popover (memoized separately so steady frames incur 0 DOM writes)
    const rawAudioMixer = safeHudProp<unknown>(vm, 'audioMixer', null);
    const safeAudioMixer = isSafeHudRecord(rawAudioMixer) ? rawAudioMixer : null;
    const nextMasterPct = volumeToPct(
      safeAudioMixer !== null ? safeHudProp<number | undefined>(safeAudioMixer, 'masterVolume', undefined) : undefined,
      DEFAULT_MIXER_MASTER_VOLUME,
    );
    const nextSfxPct = volumeToPct(
      safeAudioMixer !== null ? safeHudProp<number | undefined>(safeAudioMixer, 'sfxVolume', undefined) : undefined,
      DEFAULT_MIXER_SFX_VOLUME,
    );
    const nextAmbiencePct = volumeToPct(
      safeAudioMixer !== null ? safeHudProp<number | undefined>(safeAudioMixer, 'ambienceVolume', undefined) : undefined,
      DEFAULT_MIXER_AMBIENCE_VOLUME,
    );
    const nextAudioMixerKey =
      `${vmAudioMuted ? 1 : 0}|${nextMasterPct}|${nextSfxPct}|${nextAmbiencePct}|${mixerOpen ? 1 : 0}`;
    if (nextAudioMixerKey !== lastAudioMixerKey) {
      lastAudioMixerKey = nextAudioMixerKey;
      syncAudioMixerDom(vmAudioMuted, nextMasterPct, nextSfxPct, nextAmbiencePct);
    }
    let unmaskedWhisperKey = 'hidden';
    let unmaskedWhisperText = '';
    let unmaskedWhisperClass = 'nc-whisper-bar';
    if (safeSaveNotice !== null && saveNoticeText.length > 0) {
      unmaskedWhisperText =
        typeof rawSaveNoticeText === 'string' ? rawSaveNoticeText : saveNoticeText;
      unmaskedWhisperClass =
        saveTone === 'warn'
          ? 'nc-whisper-bar nc-whisper-bar--warn'
          : 'nc-whisper-bar nc-whisper-bar--saved';
      unmaskedWhisperKey = `notice\u0000${saveTone}\u0000${unmaskedWhisperText}`;
    } else if (latestEventText.length > 0) {
      unmaskedWhisperText =
        typeof rawLatestEventLine === 'string' ? rawLatestEventLine : latestEventText;
      unmaskedWhisperKey = `event\u0000${unmaskedWhisperText}`;
    }
    lastHudBlockedWhisperByVm = hasExploreBlockingModal || nextHasPartyBlockingModal;
    lastUnmaskedWhisperKey = unmaskedWhisperKey;
    lastUnmaskedWhisperText = unmaskedWhisperText;
    lastUnmaskedWhisperClass = unmaskedWhisperClass;
    applyWhisperBarState(lastHudBlockedWhisperByVm || premeasuredHasOtherVisibleDialog);

    const dpr = getHiDpiRatio();
    if (dpr !== lastRenderedDpr) {
      lastRenderedDpr = dpr;
      syncStaticDprIcons();
    }

    // Auto-collapse top-right Minimap during combat, battle outro, and full-screen settlement so the
    // stage breathes cleanly and defeat/victory mount never redraws an invisible minimap behind the backdrop.
    const isBattleLayout = vmPhase === 'battle' || optInBattleOutro;
    const hideMinimapPanel =
      dungeon === null ||
      isBattleLayout ||
      vmPhase === 'gameover' ||
      vmPhase === 'victory' ||
      vmSettlement != null;
    if (lastBattleLayout !== isBattleLayout) {
      lastBattleLayout = isBattleLayout;
      setElementClass(root, 'nc-hud--battle', isBattleLayout);
      setElementClass(relicToastLayer, 'nc-relic-toast-layer--battle', isBattleLayout);
    }
    if (lastBattleOutroClass !== nextInBattleOutro) {
      lastBattleOutroClass = nextInBattleOutro;
      setElementClass(root, 'nc-hud--battle-outro', nextInBattleOutro);
      try {
        if (root.dataset != null) {
          if (nextInBattleOutro) {
            root.dataset.battleOutro = 'true';
          } else {
            delete root.dataset.battleOutro;
          }
        }
      } catch {
        // Ignore bare DOM stubs without writable dataset.
      }
    }
    if (lastMinimapHidden !== hideMinimapPanel) {
      lastMinimapHidden = hideMinimapPanel;
      minimapPanel.hidden = hideMinimapPanel;
    }
    const isVictoryRelicToast = vmPhase === 'victory';
    if (lastRelicToastVictory !== isVictoryRelicToast) {
      lastRelicToastVictory = isVictoryRelicToast;
      setElementClass(relicToastLayer, 'nc-relic-toast-layer--victory', isVictoryRelicToast);
    }
    lastDungeonView = dungeon;
    if (dungeon === null) {
      lastMinimapDungeonRef = null;
    }
    if (hideMinimapPanel || dungeon === null) {
      lastFloorTelemetryRef = undefined;
      lastFloorThemeRef = undefined;
    } else {
      const rawFloorTelemetryVal = safeHudProp<unknown>(dungeon, 'floorTelemetry', undefined);
      const rawFloorTelemetry = isSafeHudRecord(rawFloorTelemetryVal)
        ? (rawFloorTelemetryVal as unknown as DungeonView['floorTelemetry'])
        : undefined;
      const rawExploredPct =
        rawFloorTelemetry === undefined
          ? safeHudProp<number | undefined>(dungeon, 'exploredPct', undefined)
          : undefined;
      const nextCoordText =
        rawFloorTelemetry !== undefined
          ? `(${safePlayerX}, ${safePlayerY})`
          : rawExploredPct !== undefined
            ? `(${safePlayerX}, ${safePlayerY}) · ${clampPct(safeInt(rawExploredPct, 0))}%`
            : `(${safePlayerX}, ${safePlayerY})`;
      if (lastMinimapCoordText !== nextCoordText) {
        lastMinimapCoordText = nextCoordText;
        minimapCoord.textContent = nextCoordText;
      }
      const rawFloorThemeVal = safeHudProp<unknown>(dungeon, 'floorTheme', undefined);
      const safeFloorTheme = isSafeHudRecord(rawFloorThemeVal)
        ? (rawFloorThemeVal as unknown as DungeonView['floorTheme'])
        : undefined;
      renderFloorTelemetry(rawFloorTelemetry, safeFloorTheme);
      const mmSize = getMinimapCssSize();
      const sameRefAndViewport =
        dungeon === lastMinimapDungeonRef &&
        mmSize.w === lastMinimapW &&
        mmSize.h === lastMinimapH &&
        dpr === lastMinimapDpr &&
        hasRenderedMinimap;
      if (!sameRefAndViewport) {
        const mmCols = safeInt(safeHudProp<number>(dungeon, 'width', 1), 1);
        const mmRows = safeInt(safeHudProp<number>(dungeon, 'height', 1), 1);
        const resolvedMinimapFloor = resolveFloorNumber(rawDungeonFloor as number | undefined);
        try {
          // Single pass computes 32-bit FNV-1a cells hash, revealed 1F hearth / 2F brazier hashes, AND all 7 conditional legend flags (0 extra dungeon.cells reads)
          collectMinimapHearthSnapshots(
            dungeon,
            mmCols,
            mmRows,
            minimapHearthsHashScratch,
            resolvedMinimapFloor,
          );
          collectMinimapBrazierSnapshots(
            dungeon,
            mmCols,
            mmRows,
            minimapBraziersHashScratch,
            resolvedMinimapFloor,
          );
          let rawMinimapCells: DungeonView['cells'];
          try {
            rawMinimapCells = dungeon.cells;
          } catch {
            rawMinimapCells = [];
          }
          scanMinimapCellsInto(
            rawMinimapCells,
            minimapCellsScanScratch,
            mmCols,
            mmRows,
            minimapHearthsHashScratch,
            minimapBraziersHashScratch,
          );
          const cellsHash = minimapCellsScanScratch.hash;
          const hearthsHash = minimapCellsScanScratch.hearthsHash;
          const braziersHash = minimapCellsScanScratch.braziersHash;
          const legendFlags = minimapCellsScanScratch.legendFlags;
          const hasHearth = (legendFlags & MINIMAP_LEGEND_HEARTH) !== 0;
          if (hasHearth !== lastHearthLegendVisible) {
            lastHearthLegendVisible = hasHearth;
            if (hearthLegendItem !== null) {
              hearthLegendItem.hidden = !hasHearth;
            }
          }
          const hasBrazier = (legendFlags & MINIMAP_LEGEND_BRAZIER) !== 0;
          if (hasBrazier !== lastBrazierLegendVisible) {
            lastBrazierLegendVisible = hasBrazier;
            if (brazierLegendItem !== null) {
              brazierLegendItem.hidden = !hasBrazier;
            }
          }
          const hasVault = (legendFlags & MINIMAP_LEGEND_VAULT) !== 0;
          if (hasVault !== lastVaultLegendVisible) {
            lastVaultLegendVisible = hasVault;
            if (vaultLegendItem !== null) {
              vaultLegendItem.hidden = !hasVault;
            }
          }
          const hasTrap = (legendFlags & MINIMAP_LEGEND_TRAP) !== 0;
          if (hasTrap !== lastTrapLegendVisible) {
            lastTrapLegendVisible = hasTrap;
            if (trapLegendItem !== null) {
              trapLegendItem.hidden = !hasTrap;
            }
          }
          const hasAltar = (legendFlags & MINIMAP_LEGEND_ALTAR) !== 0;
          if (hasAltar !== lastAltarLegendVisible) {
            lastAltarLegendVisible = hasAltar;
            if (altarLegendItem !== null) {
              altarLegendItem.hidden = !hasAltar;
            }
          }
          const hasElite = (legendFlags & MINIMAP_LEGEND_ELITE) !== 0;
          if (hasElite !== lastEliteLegendVisible) {
            lastEliteLegendVisible = hasElite;
            if (eliteLegendItem !== null) {
              eliteLegendItem.hidden = !hasElite;
            }
          }
          const hasSecret = (legendFlags & MINIMAP_LEGEND_SECRET) !== 0;
          if (hasSecret !== lastSecretLegendVisible) {
            lastSecretLegendVisible = hasSecret;
            if (secretLegendItem !== null) {
              secretLegendItem.hidden = !hasSecret;
            }
          }
          const visibleLegendCount =
            6 +
            (hasHearth ? 1 : 0) +
            (hasBrazier ? 1 : 0) +
            (hasVault ? 1 : 0) +
            (hasTrap ? 1 : 0) +
            (hasAltar ? 1 : 0) +
            (hasElite ? 1 : 0) +
            (hasSecret ? 1 : 0);
          const isDenseLegend = visibleLegendCount > 6;
          if (isDenseLegend !== lastLegendDense) {
            lastLegendDense = isDenseLegend;
            setElementClass(minimapLegend, 'nc-minimap-legend--dense', isDenseLegend);
          }
          // R69-B9L (16781 R149 #3 + [R166-R2-3]) + R69-B9N (16781 R151 #3): Sync minimap legend 出口 icon with
          // unlocked jade beacon state, suppressing false unlocked ring while floorTelemetry reports 石阶·未寻 / 镇守锁.
          const legendStairsStatus =
            rawFloorTelemetry !== undefined && isSafeHudRecord(rawFloorTelemetry)
              ? safeHudProp<unknown>(rawFloorTelemetry, 'stairsStatus', undefined)
              : undefined;
          const exitLegendUnlocked =
            legendStairsStatus === 'undiscovered' || legendStairsStatus === 'locked_boss'
              ? false
              : safeHudProp<unknown>(dungeon, 'stairsUnlocked', true) !== false;
          redrawMinimapLegendIcons(exitLegendUnlocked);
          const minimapChanged = !matchesMinimapCache(
            dungeon,
            cellsHash,
            hearthsHash,
            braziersHash,
            mmSize,
            dpr,
            safeChasing,
            rawExploredPct,
            rawFloorTelemetry === undefined,
          );
          storeMinimapCache(
            dungeon,
            cellsHash,
            hearthsHash,
            braziersHash,
            mmSize,
            dpr,
            safeChasing,
            rawExploredPct,
            rawFloorTelemetry === undefined,
          );
          if (minimapChanged) {
            renderMinimap(
              minimapCanvas,
              dungeon,
              minimapHearthsHashScratch,
              minimapBraziersHashScratch,
            );
          }
        } finally {
          minimapHearthsHashScratch.length = 0;
          minimapBraziersHashScratch.length = 0;
        }
      }
    }

    // Party 3 fixed slots (per-slot signature memoization skips redundant DOM writes when unchanged)
    const suppressHitFeedback =
      isReducedMode ||
      optReducedStimulus === true ||
      (resolvedOsReduced && optReducedStimulus !== false);
    lastInBattleForParty = inBattleNow;
    lastSuppressHitFeedback = suppressHitFeedback;
    const activeMatchupCtx = resolveBattleMatchupContext(
      vmPhase,
      safeBattle,
      scratchBattleTargetPreRead,
    );
    hasRenderedParty = true;
    lastPartyUnits = nextPartyUnits;
    lastActiveMatchupCtx = activeMatchupCtx;
    syncPartySlots(lastPartyUnits, dpr, activeMatchupCtx, suppressHitFeedback, inBattleChanged);

    // Relics & Active Relic Synergy Pills
    renderRelics(safeHudProp<readonly RelicView[]>(vm, 'relics', []), dpr);
    renderRelicSynergies(safeHudProp<readonly RelicSynergyBadgeView[] | undefined>(vm, 'relicSynergies', undefined));

    // First-minute onboarding coach strip & action button pulse highlight
    const rawVmOnboarding = safeHudProp<unknown>(vm, 'onboarding', null);
    const safeVmOnboarding = isSafeHudRecord(rawVmOnboarding)
      ? (rawVmOnboarding as unknown as NonNullable<UiViewModel['onboarding']>)
      : null;
    const safeVmOnboardingMode =
      safeVmOnboarding !== null ? safeHudProp<unknown>(safeVmOnboarding, 'mode', '') : '';
    const rawOnboarding =
      optIsPreview ||
      (hasExploreBlockingModal && safeVmOnboarding !== null && safeVmOnboardingMode === 'explore')
        ? null
        : safeVmOnboarding;
    const onboardingText =
      rawOnboarding !== null ? safeTrim(safeHudProp<unknown>(rawOnboarding, 'text', '')) : '';
    const activeOnboarding =
      rawOnboarding !== null && onboardingText.length > 0 ? rawOnboarding : null;
    const isBattleCoach = activeOnboarding !== null && safeVmOnboardingMode !== 'explore';

    // Contextual Battle Binding Telemetry & Actions (suppress pact hint while Battle-1 coach is visible)
    lastIsBattlePhase =
      vmPhase === 'battle' &&
      safeBattle !== null &&
      hasSafeBattleBinding &&
      !optInBattleOutro;
    lastIsPartyBattlePhase = nextIsPartyBattlePhase;
    currentBattleHudAlpha = nextHudAlpha;
    if (vmPhase !== 'battle' || safeBattle === null) {
      resetBattleLogCache();
      closeBattleLogDrawer();
    }
    renderBinding(safeBattle, isBattleCoach, codex, scratchBattleTargetPreRead);

    // Shrine relic acquisition toast (non-blocking top-center banner; suppressed while explore blocking modals are open; memoized)
    const rawRelicToast = hasExploreBlockingModal ? null : safeHudProp<unknown>(vm, 'relicToast', null);
    const activeRelicToast = isSafeHudRecord(rawRelicToast)
      ? (rawRelicToast as unknown as NonNullable<UiViewModel['relicToast']>)
      : null;
    const relicToastNameText =
      activeRelicToast !== null ? safeTrim(safeHudProp<unknown>(activeRelicToast, 'name', '')) : '';
    const hasRelicToast = activeRelicToast !== null && relicToastNameText.length > 0;
    const safeRelicToastCategory = hasRelicToast
      ? getSafeRelicCategory(safeHudProp<unknown>(activeRelicToast, 'category', ''))
      : null;
    const relicToastUpsideText = hasRelicToast
      ? safeTrim(safeHudProp<unknown>(activeRelicToast, 'upside', ''))
      : '';
    const relicToastDownsideText = hasRelicToast
      ? safeTrim(safeHudProp<unknown>(activeRelicToast, 'downside', ''))
      : '';
    const relicToastTotal = hasRelicToast
      ? safeInt(safeHudProp<number>(activeRelicToast, 'totalRelics', 1), 1)
      : 1;
    const nextRelicToastKey = hasRelicToast
      ? `${safeRelicToastCategory ?? ''}\u0000${relicToastNameText}\u0000${relicToastTotal}\u0000${relicToastUpsideText}\u0000${relicToastDownsideText}`
      : 'hidden';
    if (nextRelicToastKey !== lastRelicToastKey) {
      lastRelicToastKey = nextRelicToastKey;
      if (hasRelicToast) {
        relicToastEl.hidden = false;
        relicToastEl.className =
          safeRelicToastCategory !== null
            ? `nc-relic-toast nc-relic-toast--${safeRelicToastCategory} nc-panel-frame`
            : 'nc-relic-toast nc-panel-frame';
        relicToastTag.textContent = `❖ 启封遗物 · ${getSafeRelicCategoryLabel(safeRelicToastCategory)}`;
        relicToastName.textContent = `「${relicToastNameText}」`;
        relicToastCount.textContent = `第 ${relicToastTotal} 件`;
        if (relicToastUpsideText.length > 0) {
          relicToastUpside.hidden = false;
          relicToastUpside.textContent = `▲ 增益：${relicToastUpsideText}`;
        } else {
          relicToastUpside.hidden = true;
          relicToastUpside.textContent = '';
        }
        if (relicToastDownsideText.length > 0) {
          relicToastDownside.hidden = false;
          relicToastDownside.textContent = `▼ 代价：${relicToastDownsideText}`;
        } else {
          relicToastDownside.hidden = true;
          relicToastDownside.textContent = '';
        }
      } else {
        relicToastEl.hidden = true;
      }
      setElementClass(root, 'nc-hud--relic-toast-open', hasRelicToast);
    }

    const rawOnboardingStepTag =
      activeOnboarding !== null ? safeHudProp<unknown>(activeOnboarding, 'stepTag', '') : '';
    const onboardingStepTag = typeof rawOnboardingStepTag === 'string' ? rawOnboardingStepTag : '';
    const safeOnboardingModeStr = typeof safeVmOnboardingMode === 'string' ? safeVmOnboardingMode : '';
    const nextCoachKey =
      activeOnboarding !== null
        ? `${safeOnboardingModeStr}\u0000${onboardingStepTag}\u0000${onboardingText}`
        : 'hidden';
    if (nextCoachKey !== lastCoachKey) {
      lastCoachKey = nextCoachKey;
      if (activeOnboarding !== null) {
        coachStrip.hidden = false;
        coachStrip.className =
          safeOnboardingModeStr === 'explore'
            ? 'nc-coach-strip nc-coach-strip--explore'
            : 'nc-coach-strip nc-coach-strip--battle';
        coachTag.textContent = onboardingStepTag;
        coachText.textContent = onboardingText;
      } else {
        coachStrip.hidden = true;
        coachStrip.className = 'nc-coach-strip';
        coachTag.textContent = '';
        coachText.textContent = '';
      }
      setElementClass(
        root,
        'nc-hud--explore-coach-open',
        activeOnboarding !== null && safeOnboardingModeStr === 'explore',
      );
    }

    // Sync BattleEntranceDirector hudAlpha so battle HUD never pops over the opaque ink-wash wipe
    // and stays non-interactive while fading in during entrance arrival.
    lastIsLiveBattlePhase = nextIsLiveBattlePhase;
    lastInBattleOutro = nextInBattleOutro;
    lastHasPartyBlockingModal = nextHasPartyBlockingModal;
    lastBindingBaseVisible = nextBindingBaseVisible;
    lastBattleCoachBaseVisible = isBattleCoach;
    lastOnboardingHighlightAction =
      activeOnboarding !== null
        ? (safeHudProp<NonNullable<UiViewModel['onboarding']>['highlightAction']>(
            activeOnboarding,
            'highlightAction',
            null,
          ) ?? null)
        : null;

    applyBattleHudAlpha(optBattleHudAlpha, true, lastResolvedHasLockedTarget);
    if (
      (pinnedPartySlot !== null || partyAffixHoverCloseTimer !== null) &&
      (lastInBattleOutro ||
        inBattleChanged ||
        lastHasPartyBlockingModal ||
        premeasuredHasOtherVisibleDialog)
    ) {
      closePartyAffixPopover();
    }
    if (
      optIsPreview ||
      optInBattleOutro ||
      vmPhase === 'victory' ||
      vmPhase === 'gameover' ||
      (vmPhase === 'explore' &&
        (optBattleHudAlpha === undefined || optBattleHudAlpha >= 1))
    ) {
      applyBattleEntranceSkipHint(false);
    }
    if (inspectedPartySlot !== null) {
      syncPartyAffixPopover(premeasuredAffixAnchor);
    }
  }

  function destroy(): void {
    if (destroyed) {
      return;
    }
    destroyed = true;
    // Detach global listeners & cancel pending RAFs FIRST inside per-call try/catch
    // so throwing child DOM stubs or document === null never leak globals or timers.
    try {
      if (
        typeof document !== 'undefined' &&
        document !== null &&
        typeof document.removeEventListener === 'function'
      ) {
        document.removeEventListener('mousedown', onDocumentPointerDown);
      }
    } catch {
      // Best-effort global listener teardown.
    }
    try {
      if (
        typeof window !== 'undefined' &&
        window !== null &&
        typeof window.removeEventListener === 'function'
      ) {
        window.removeEventListener('keydown', onWindowKeyDown);
      }
    } catch {
      // Best-effort global listener teardown.
    }
    try {
      if (
        typeof window !== 'undefined' &&
        window !== null &&
        typeof window.removeEventListener === 'function'
      ) {
        window.removeEventListener('resize', onWindowResize);
      }
    } catch {
      // Best-effort global listener teardown.
    }
    cancelPendingSynergyOverflowRaf();
    clearTargetInspectorHoverCloseTimer();
    clearPactPopoverHoverCloseTimer();
    clearPartyAffixHoverCloseTimer();
    const resizeRafId = pendingResizeRafId;
    pendingResizeRafId = null;
    if (resizeRafId !== null) {
      try {
        if (
          typeof window !== 'undefined' &&
          window !== null &&
          typeof window.cancelAnimationFrame === 'function'
        ) {
          window.cancelAnimationFrame(resizeRafId);
        }
      } catch {
        // Best-effort RAF teardown.
      }
    }
    for (const slot of partySlots) {
      runBestEffort(() => slot.button.removeEventListener?.('click', slot.onClick));
    }
    runBestEffort(() => codexBtn.removeEventListener?.('click', onCodexClick));
    runBestEffort(() => saveBtn.removeEventListener?.('click', onSaveClick));
    runBestEffort(() => motionBtn.removeEventListener?.('click', onMotionClick));
    runBestEffort(() => entranceSkipHintBtn.removeEventListener?.('click', onEntranceSkipHintClick));
    runBestEffort(() => muteBtn.removeEventListener?.('click', onMuteClick));
    runBestEffort(() => mixerToggleBtn.removeEventListener?.('click', onMixerToggleClick));
    runBestEffort(() => mixerMuteBtn.removeEventListener?.('click', onMixerMuteClick));
    runBestEffort(() => mixerCloseBtn.removeEventListener?.('click', onMixerCloseClick));
    runBestEffort(() => masterSliderRow.input.removeEventListener?.('input', onMasterSliderInput));
    runBestEffort(() => masterSliderRow.input.removeEventListener?.('change', onMixerSliderChange));
    runBestEffort(() => sfxSliderRow.input.removeEventListener?.('input', onSfxSliderInput));
    runBestEffort(() => sfxSliderRow.input.removeEventListener?.('change', onMixerSliderChange));
    runBestEffort(() =>
      ambienceSliderRow.input.removeEventListener?.('input', onAmbienceSliderInput),
    );
    runBestEffort(() =>
      ambienceSliderRow.input.removeEventListener?.('change', onMixerSliderChange),
    );
    runBestEffort(() => skillBtn0.removeEventListener?.('click', onSkill0Click));
    runBestEffort(() => skillBtn1.removeEventListener?.('click', onSkill1Click));
    runBestEffort(() => skillBtn2.removeEventListener?.('click', onSkill2Click));
    runBestEffort(() => battleActions.removeEventListener?.('mouseover', onSkillPointerOver));
    runBestEffort(() => battleActions.removeEventListener?.('mouseout', onSkillPointerOut));
    runBestEffort(() => battleActions.removeEventListener?.('focusin', onSkillFocusIn));
    runBestEffort(() => battleActions.removeEventListener?.('focusout', onSkillFocusOut));
    runBestEffort(() => partyStrip.removeEventListener?.('mouseover', onPartyPointerOver));
    runBestEffort(() => partyStrip.removeEventListener?.('mouseout', onPartyPointerOut));
    runBestEffort(() => partyStrip.removeEventListener?.('contextmenu', onPartyContextMenu));
    runBestEffort(() => partyStrip.removeEventListener?.('focusin', onPartyFocusIn));
    runBestEffort(() => partyStrip.removeEventListener?.('focusout', onPartyFocusOut));
    runBestEffort(() => partyStrip.removeEventListener?.('wheel', onPartyWheel));
    runBestEffort(() => partyAffixPinBtn.removeEventListener?.('click', onPartyAffixPinClick));
    runBestEffort(() => targetBtn.removeEventListener?.('click', onTargetClick));
    runBestEffort(() => targetInspectBtn.removeEventListener?.('click', onTargetInspectClick));
    runBestEffort(() =>
      targetInspectBtn.removeEventListener?.('mouseover', onTargetInspectPointerOver),
    );
    runBestEffort(() =>
      targetInspectBtn.removeEventListener?.('mouseout', onTargetInspectPointerOut),
    );
    runBestEffort(() => targetInspectBtn.removeEventListener?.('focusin', onTargetInspectFocusIn));
    runBestEffort(() =>
      targetInspectBtn.removeEventListener?.('focusout', onTargetInspectFocusOut),
    );
    runBestEffort(() =>
      targetPopover.removeEventListener?.('mouseover', onTargetPopoverPointerOver),
    );
    runBestEffort(() => targetPopover.removeEventListener?.('mouseout', onTargetInspectPointerOut));
    runBestEffort(() => targetPopover.removeEventListener?.('focusin', onTargetInspectFocusIn));
    runBestEffort(() => targetPopover.removeEventListener?.('focusout', onTargetInspectFocusOut));
    runBestEffort(() =>
      targetPopover.removeEventListener?.(
        'scroll',
        onTargetPopoverScroll,
        TARGET_POPOVER_SCROLL_OPTS,
      ),
    );
    cancelTargetPopoverScrollCueRaf();
    runBestEffort(() => {
      resetTargetPopoverScrollCue();
    });
    runBestEffort(() => targetPopTabs.removeEventListener?.('click', onTargetPopTabsClick));
    runBestEffort(() => targetPopTabs.removeEventListener?.('keydown', onTargetPopTabsKeyDown));
    runBestEffort(() => skillInspectBtn.removeEventListener?.('click', onSkillInspectClick));
    runBestEffort(() => battleLogBtn.removeEventListener?.('click', onBattleLogClick));
    runBestEffort(() =>
      battleLogFilterAllBtn.removeEventListener?.('click', onBattleLogFilterAllClick),
    );
    runBestEffort(() =>
      battleLogFilterKeyBtn.removeEventListener?.('click', onBattleLogFilterKeyClick),
    );
    runBestEffort(() => pactBtn.removeEventListener?.('click', onPactClick));
    runBestEffort(() => pactSlot.removeEventListener?.('mouseover', onPactTriggerPointerOver));
    runBestEffort(() => pactSlot.removeEventListener?.('mouseout', onPactTriggerPointerOut));
    runBestEffort(() => pactSlot.removeEventListener?.('focusin', onPactTriggerFocusIn));
    runBestEffort(() => pactSlot.removeEventListener?.('focusout', onPactTriggerFocusOut));
    runBestEffort(() =>
      bindingChanceWrap.removeEventListener?.('mouseover', onPactTriggerPointerOver),
    );
    runBestEffort(() =>
      bindingChanceWrap.removeEventListener?.('mouseout', onPactTriggerPointerOut),
    );
    runBestEffort(() =>
      bindingFactors.removeEventListener?.('mouseover', onPactTriggerPointerOver),
    );
    runBestEffort(() =>
      bindingFactors.removeEventListener?.('mouseout', onPactTriggerPointerOut),
    );
    runBestEffort(() => bindingFactors.removeEventListener?.('focusin', onPactTriggerFocusIn));
    runBestEffort(() => bindingFactors.removeEventListener?.('focusout', onPactTriggerFocusOut));
    runBestEffort(() => factorBonusChip.removeEventListener?.('click', onFactorBonusChipClick));
    runBestEffort(() => factorBonusChip.removeEventListener?.('keydown', onFactorBonusChipKeyDown));
    runBestEffort(() => setElementClass(root, 'nc-hud--synergies-active', false));
    runBestEffort(() => pactPopover.removeEventListener?.('mouseover', onPactPopoverPointerOver));
    runBestEffort(() => pactPopover.removeEventListener?.('mouseout', onPactTriggerPointerOut));
    runBestEffort(() => pactPopover.removeEventListener?.('focusin', onPactTriggerFocusIn));
    runBestEffort(() => pactPopover.removeEventListener?.('focusout', onPactTriggerFocusOut));
    runBestEffort(() =>
      pactPopover.removeEventListener?.(
        'scroll',
        onPactPopoverScroll,
        TARGET_POPOVER_SCROLL_OPTS,
      ),
    );
    cancelPactPopoverScrollCueRaf();
    invalidatePactPopoverGeomCache();
    invalidateSteadyVisibleDialogCache();
    runBestEffort(() => {
      resetPactPopoverScrollCue();
    });
    runBestEffort(() => fleeBtn.removeEventListener?.('click', onFleeClick));
    runBestEffort(() => coachDismissBtn.removeEventListener?.('click', onCoachDismissClick));
    runBestEffort(() =>
      relicToastDismissBtn.removeEventListener?.('click', onRelicToastDismissClick),
    );
    runBestEffort(() => relicList.removeEventListener?.('click', onRelicClick));
    runBestEffort(() => relicList.removeEventListener?.('mouseover', onRelicPointerOver));
    runBestEffort(() => relicList.removeEventListener?.('scroll', onRelicListScroll));
    runBestEffort(() =>
      popDownsideLedgerList.removeEventListener?.(
        'scroll',
        onDownsideLedgerScroll,
        TARGET_POPOVER_SCROLL_OPTS,
      ),
    );
    runBestEffort(() => setDownsideLedgerFadeBottom(false));
    runBestEffort(() => synergyStrip.removeEventListener?.('click', onSynergyClick));
    runBestEffort(() => synergyStrip.removeEventListener?.('mouseover', onSynergyPointerOver));
    runBestEffort(() => synergyStrip.removeEventListener?.('focusin', onSynergyFocusIn));
    runBestEffort(() => synergyStrip.removeEventListener?.('scroll', onSynergyStripScroll));
    runBestEffort(() => relicDownsideBadge.removeEventListener?.('click', onDownsideClick));
    runBestEffort(() =>
      relicDownsideBadge.removeEventListener?.('mouseover', onDownsidePointerOver),
    );
    runBestEffort(() => relicDownsideBadge.removeEventListener?.('focusin', onDownsideFocusIn));
    runBestEffort(() => relicPanel.removeEventListener?.('mouseout', onRelicPanelPointerOut));
    runBestEffort(() => relicList.removeEventListener?.('focusin', onRelicFocusIn));
    runBestEffort(() => relicPanel.removeEventListener?.('focusout', onRelicPanelFocusOut));
    runBestEffort(() => {
      if (wroteDatasetMotion && container.dataset) {
        delete container.dataset.ncMotion;
      }
    });
    clearRelicList();
    lastRelicSynergySignature = '';
    runBestEffort(() => {
      synergyStrip.hidden = true;
      setElementClass(synergyStrip, 'nc-synergy-strip--dense', false);
      setElementClass(synergyStrip, 'nc-synergy-strip--ultra-dense', false);
      setElementClass(synergyStrip, 'nc-synergy-strip--overflow', false);
    });
    clearChildrenSafe(synergyStrip);
    synergyButtonByTag.clear();
    currentActiveSynergies = [];
    currentActiveDownsides = [];
    lastRelicDownsideKey = 'hidden';
    runBestEffort(() => {
      relicDownsideBadge.hidden = true;
    });
    clearChildrenSafe(popDownsideLedgerList);
    runBestEffort(() => {
      popDownsideLedgerList.hidden = true;
    });
    runBestEffort(() => {
      setElementClass(relicPopover, 'nc-relic-popover--downside-ledger', false);
      setElementClass(relicPopover, 'nc-relic-popover--downside-grid', false);
    });
    runBestEffort(() => {
      setElementClass(relicPanel, 'nc-relic-panel--has-synergies', false);
      setElementClass(bottomDock, 'nc-bottom-dock--relic-synergies', false);
      setElementClass(bottomDock, 'nc-bottom-dock--relic-empty', false);
    });
    lastBottomDockRelicEmpty = null;
    pinnedRelicId = null;
    hoveredRelicId = null;
    lastRenderedRelicPopoverId = null;
    pinnedSynergyTag = null;
    hoveredSynergyTag = null;
    lastRenderedSynergyPopoverTag = null;
    pinnedDownsideLedger = false;
    hoveredDownsideLedger = false;
    lastRenderedDownsideLedger = false;
    lastRenderedRelicPopoverContentKey = '';
    lastRelicPanelHasSynergies = false;
    lastSynergyStripDense = false;
    lastSynergyStripUltraDense = false;
    lastSynergyStripOverflow = false;
    lastSynergyHiddenCount = 0;
    lastAuthoritativeSynergyHiddenCount = 0;
    lastSynergyStripWasUnmeasured = false;
    lastDownsideLedgerWasUnmeasured = false;
    lastRelicListOverflow = false;
    lastRelicListHiddenCount = 0;
    lastMeasuredRelicClientH = 0;
    lastMeasuredRelicScrollH = 0;
    resetDownsideLedgerMeasureCache();
    lastMeasuredSynergyOverflowOrigin = null;
    lastAuthoritativeRelicHiddenCount = 0;
    lastRelicListWasUnmeasured = false;
    runBestEffort(() => {
      synergyOverflowCue.hidden = true;
      synergyOverflowCue.textContent = '';
      synergyOverflowCue.title = '';
      synergyOverflowCue.removeAttribute?.('aria-label');
    });
    runBestEffort(() => {
      setElementClass(relicList, 'nc-relic-list--overflow', false);
    });
    runBestEffort(() => {
      relicOverflowCue.hidden = true;
      relicOverflowCue.textContent = '';
      relicOverflowCue.title = '';
      relicOverflowCue.removeAttribute?.('aria-label');
    });
    lastTopBarKey = '';
    lastAudioMixerKey = '';
    lastAudioMuted = false;
    mixerOpen = false;
    runBestEffort(() => {
      mixerPopover.hidden = true;
    });
    runBestEffort(() => {
      setElementClass(root, 'nc-hud--mixer-open', false);
    });
    lastTopBarTurn = Number.NaN;
    lastMinimapHidden = null;
    lastBattleLayout = null;
    lastMinimapCoordText = '';
    hasRenderedMinimap = false;
    lastMinimapFloor = -1;
    lastMinimapGridW = Number.NaN;
    lastMinimapGridH = Number.NaN;
    lastMinimapPlayerX = -1;
    lastMinimapPlayerY = -1;
    lastMinimapExploredPct = undefined;
    lastMinimapChasing = -1;
    lastMinimapStairsUnlocked = -1;
    lastMinimapCellsHash = 0;
    lastMinimapHearthsHash = 0;
    lastMinimapBraziersHash = 0;
    lastBindingCleared = false;
    lastBindingHeaderKey = '';
    lastBindingCodexKey = 'hidden';
    lastConditionPillKey = '';
    lastRelicToastKey = 'hidden';
    lastCoachKey = 'hidden';
    lastFloorTelemetryRef = undefined;
    lastFloorThemeRef = undefined;
    lastFloorTelemetrySignature = '';
    lastPactSetupHintKey = '';
    lastBindingFillTransform = '';
    lastBindingFactorsCompact = false;
    lastFactorBaseKey = 'hidden';
    lastFactorWeakKey = '';
    lastFactorClanKey = '';
    lastFactorHostKey = '';
    lastFactorBonusKey = '0|0';
    lastWhisperKey = 'hidden';
    lastUnmaskedWhisperKey = 'hidden';
    lastUnmaskedWhisperText = '';
    lastUnmaskedWhisperClass = 'nc-whisper-bar';
    lastHudBlockedWhisperByVm = false;
    lastSkillSlotKeys.fill('');
    lastTargetBtnKey = 'hidden';
    lastBattleActionsDense = false;
    runBestEffort(() => applyBattleCadenceLocked(false));
    runBestEffort(() => applyBattleEntranceSkipHint(false));
    lastPactBtnKey = '';
    lastFleeBtnKey = '';
    lastBattleActionHintKey = 'hidden';
    lastCoachPulseMask = 0;
    lastBattleTargetKey = '';
    lastDungeonView = null;
    lastMinimapDungeonRef = null;
    minimapHearthsHashScratch.length = 0;
    minimapHearthsRenderScratch.length = 0;
    minimapBraziersHashScratch.length = 0;
    minimapBraziersRenderScratch.length = 0;
    hasRenderedParty = false;
    lastPartyUnits = [];
    lastActiveMatchupCtx = null;
    lastHearthLegendVisible = false;
    lastBrazierLegendVisible = false;
    lastVaultLegendVisible = false;
    lastTrapLegendVisible = false;
    lastAltarLegendVisible = false;
    lastEliteLegendVisible = false;
    lastSecretLegendVisible = false;
    lastLegendDense = false;
    lastPartySlotSigs.fill('');
    lastInBattleForParty = null;
    lastSuppressHitFeedback = false;
    currentRelics = [];
    currentRelicCssCategories = [];
    scratchRelicSnaps.length = 0;
    scratchSynergySnaps.length = 0;
    scratchSkillRowTargets.length = 0;
    scratchSkillNames.length = 0;
    scratchSkillKeyHints.length = 0;
    scratchSkillCastables.length = 0;
    scratchSkillBlockedReasons.length = 0;
    scratchBattleTargetPreRead.hasPreRead = false;
    scratchBattleTargetPreRead.targetInstanceId = undefined;
    scratchBattleTargetPreRead.hasReadExplicitTarget = false;
    scratchBattleTargetPreRead.hasExplicitTarget = undefined;
    scratchBattleTargetPreRead.selectedTargetRow = undefined;
    scratchBattleTargetPreRead.selectedTargetName = undefined;
    scratchBattleTargetPreRead.hasSelectedTargetRow = false;
    scratchBattleTargetPreRead.hasSelectedTargetName = false;
    scratchResolveTargetPreRead.foes = undefined;
    scratchResolveTargetPreRead.binding = null;
    scratchResolveTargetPreRead.targetInstanceId = undefined;
    scratchResolveTargetPreRead.selectedTargetName = undefined;
    scratchResolveTargetPreRead.selectedTargetRow = undefined;
    scratchBackSnipeCachedSkills.count = 0;
    scratchBackSnipeCachedSkills.activeSkills = null;
    currentActiveSkills = [];
    currentActiveAllyElement = null;
    currentInspectedBattle = null;
    lastResolvedHasLockedTarget = false;
    lastTargetInspectBtnVisible = false;
    lastTargetInspectBtnActive = false;
    lastTargetMemoBattleRef = null;
    lastTargetMemoOverrideKey = null;
    inspectedTargetOverrideKey = null;
    lastTrackedLockedTargetSig = '';
    lastPartyAffixMemoSlot = null;
    lastPartyAffixMemoUnitRef = null;
    lastPartyAffixMemoBattlePhase = false;
    lastPartyAffixMemoAlphaReady = true;
    lastPactActiveAllyAlive = true;
    lastPactIsPartyFull = false;
    lastPactHasInteractiveActions = false;
    lastPactMemoBindingRef = null;
    lastPactMemoActiveAllyAlive = true;
    lastPactMemoIsPartyFull = false;
    lastPactMemoHasInteractiveActions = false;
    lastPactMemoBattleEnrage = undefined;
    lastBattleLogBtnVisible = false;
    lastBattleLogBtnActive = false;
    lastIsBattlePhase = false;
    lastIsPartyBattlePhase = false;
    lastInBattleOutro = false;
    lastHasPartyBlockingModal = false;
    currentBattleHudAlpha = 1;
    runBestEffort(() => resetBattleLogCache());
    lastLoggedBattleRef = null;
    battleLogVersion = 0;
    releaseCanvas(minimapCanvas);
    releaseCanvas(factorWeakCanvas);
    releaseCanvas(factorHostCanvas);
    for (const canvas of legendCanvases) {
      releaseCanvas(canvas);
    }
    for (const slot of partySlots) {
      clearPartySlotHitTimers(slot);
      slot.hitFlashActive = false;
      slot.lastUnitId = '';
      slot.lastHp = null;
      slot.lastHpRatio = 0;
      slot.hpTrailRatio = 0;
      slot.hpTrailHp = null;
      runBestEffort(() => clearPartySlotActiveMatchupBadge(slot));
      runBestEffort(() => clearPartySlotSwitchBadge(slot));
      runBestEffort(() => clearPartySlotEotBadge(slot));
      releaseCanvas(slot.portraitCanvas);
      releaseCanvas(slot.elementCanvas);
      releaseCanvas(slot.clanCanvas);
      releaseCanvas(slot.shieldCanvas);
      releaseCanvas(slot.weaknessCanvas);
      releaseCanvas(slot.chargeCanvas);
    }
    runBestEffort(() => closeSkillPopover(true));
    runBestEffort(() => closeTargetPopover());
    runBestEffort(() => closeBattleLogDrawer());
    runBestEffort(() => closePactPopover(true));
    runBestEffort(() => closePartyAffixPopover());
    removeElementSafe(relicToastLayer);
    removeElementSafe(root);
  }

  function applyWhisperBarState(blocked: boolean): void {
    const nextWhisperKey = blocked ? 'hidden' : lastUnmaskedWhisperKey;
    if (nextWhisperKey === lastWhisperKey) {
      return;
    }
    lastWhisperKey = nextWhisperKey;
    if (nextWhisperKey === 'hidden') {
      whisperBar.hidden = true;
      whisperBar.textContent = '';
      whisperBar.title = '';
      whisperBar.removeAttribute('aria-label');
      whisperBar.className = 'nc-whisper-bar';
    } else {
      whisperBar.hidden = false;
      whisperBar.textContent = lastUnmaskedWhisperText;
      whisperBar.title = lastUnmaskedWhisperText;
      whisperBar.setAttribute('aria-label', lastUnmaskedWhisperText);
      whisperBar.className = lastUnmaskedWhisperClass;
    }
  }

  function syncModalOverlayVisibility(modalOpen?: boolean): void {
    if (destroyed) {
      return;
    }
    const otherModalOpen =
      typeof modalOpen === 'boolean' ? modalOpen : hasOtherVisibleDialog();
    applyWhisperBarState(lastHudBlockedWhisperByVm || otherModalOpen);
    if (otherModalOpen) {
      if (mixerOpen) {
        setMixerOpen(false);
      }
      if (pinnedPartySlot !== null || partyAffixHoverCloseTimer !== null) {
        closePartyAffixPopover();
      }
    }
  }

  function closeTargetPopoverPublic(): void {
    if (destroyed) {
      return;
    }
    closeTargetPopover();
  }

  function canToggleBattlePopoverAfterEntranceSkip(kind: 'pact' | 'target'): boolean {
    if (
      destroyed ||
      mixerOpen ||
      hasVisibleBlockingModal() ||
      hasOtherVisibleDialog() ||
      !lastIsBattlePhase ||
      !lastBindingBaseVisible ||
      currentInspectedBattle === null
    ) {
      return false;
    }
    return kind === 'pact'
      ? isSafeHudRecord(currentInspectedBattle) &&
          isSafeHudRecord(safeHudProp<unknown>(currentInspectedBattle, 'binding', null))
      : lastResolvedHasLockedTarget;
  }

  function toggleTargetPopoverPublic(): boolean {
    if (
      destroyed ||
      mixerOpen ||
      hasVisibleBlockingModal() ||
      hasOtherVisibleDialog() ||
      callHudHandler(handlers, 'isGlobalHotkeyBlocked', 'm') === true ||
      !canToggleTargetInspector()
    ) {
      return false;
    }
    toggleTargetInspectorPinned();
    return true;
  }

  function togglePactPopoverPublic(): boolean {
    if (
      destroyed ||
      mixerOpen ||
      hasVisibleBlockingModal() ||
      hasOtherVisibleDialog() ||
      callHudHandler(handlers, 'isGlobalHotkeyBlocked', 'm') === true ||
      !canShowPactPopover()
    ) {
      return false;
    }
    togglePactPopoverPinned();
    return true;
  }

  function dismissBattleActionPopovers(): void {
    if (destroyed) {
      return;
    }
    closeSkillPopover(true);
    closeTargetPopover();
    closePactPopover(true);
  }

  function closeMixer(): void {
    setMixerOpen(false);
  }

  return {
    update,
    setBattleHudAlpha,
    setBattleCadenceLocked,
    setBattleEntranceSkipHint,
    cycleSkillInspect,
    clearSkillInspect,
    canToggleBattlePopoverAfterEntranceSkip,
    toggleTargetPopover: toggleTargetPopoverPublic,
    togglePactPopover: togglePactPopoverPublic,
    closeTargetPopover: closeTargetPopoverPublic,
    dismissBattleActionPopovers,
    closeMixer,
    syncModalOverlayVisibility,
    destroy,
  };
}

function readHudHandler<K extends keyof UiActionHandlers>(
  handlers: UiActionHandlers | null | undefined,
  key: K,
): UiActionHandlers[K] | undefined {
  try {
    const fn = handlers?.[key];
    return typeof fn === 'function' ? fn : undefined;
  } catch {
    return undefined;
  }
}

function callHudHandler<K extends keyof UiActionHandlers>(
  handlers: UiActionHandlers | null | undefined,
  key: K,
  ...args: Parameters<NonNullable<UiActionHandlers[K]>>
): ReturnType<NonNullable<UiActionHandlers[K]>> | undefined {
  const fn = readHudHandler(handlers, key);
  if (fn === undefined) {
    return undefined;
  }
  return Reflect.apply(
    fn as (...a: Parameters<NonNullable<UiActionHandlers[K]>>) => ReturnType<NonNullable<UiActionHandlers[K]>>,
    handlers,
    args,
  );
}

const MAX_HUD_TRIM_SCAN = 1024;

function isHudWsCode(code: number): boolean {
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

function boundedHudTrim(raw: unknown, maxLen: number): string {
  if (typeof raw !== 'string' || raw.length === 0) return '';
  const scanLimit = Math.min(raw.length, MAX_HUD_TRIM_SCAN);
  let start = 0;
  while (start < scanLimit && isHudWsCode(raw.charCodeAt(start))) {
    start += 1;
  }
  if (start >= scanLimit) return '';
  let end = Math.min(raw.length, start + maxLen);
  while (end > start && isHudWsCode(raw.charCodeAt(end - 1))) {
    end -= 1;
  }
  return end > start ? raw.slice(start, end) : '';
}
