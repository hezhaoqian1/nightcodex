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
import { isVisibleConnectedEditable } from './dialogLayering';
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

export interface HudController {
  update(vm: UiViewModel, options?: HudUpdateOptions): void;
  setBattleHudAlpha?(alpha: number): void;
  cycleSkillInspect?(): number | null;
  clearSkillInspect?(): void;
  destroy(): void;
}

const MINIMAP_FHD_W = 208;
const MINIMAP_FHD_H = 160;
const MINIMAP_DESKTOP_W = 164;
const MINIMAP_DESKTOP_H = 126;
const MINIMAP_COMPACT_W = 152;
const MINIMAP_COMPACT_H = 112;
const PARTY_SLOT_COUNT = 3;
const PARTY_HP_TRAIL_DELAY_MS = 200;
const PARTY_HIT_FLASH_MS = 300;

const MINIMAP_GRID_FRAME_STROKE = withAlpha(PALETTE.borderStrong, 0.85);
const MINIMAP_CORNER_OUTER_STROKE = PALETTE.borderStrong;
const MINIMAP_SURVEY_AMBER_STROKE = withAlpha(PALETTE.amberPrimary, 0.62);
const MINIMAP_PLAYER_HALO_FILL = withAlpha(PALETTE.amberPrimary, 0.28);
const MINIMAP_PLAYER_BEACON_STROKE = withAlpha(PALETTE.amberBright, 0.50);
const MINIMAP_WALL_VISIBLE_STROKE = PALETTE.textMuted;
const MINIMAP_WALL_EXPLORED_STROKE = withAlpha(PALETTE.borderStrong, 1);
const MINIMAP_LANTERN_TINT_FILL = withAlpha(PALETTE.amberPrimary, 0.06);
const MINIMAP_CHASING_HALO_FILL = withAlpha(PALETTE.foeOchre, 0.28);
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
]);

let minimapWalkableGridScratch = new Uint8Array(0);
const minimapMarkedCellsScratch: MinimapCellView[] = [];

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
  const safeCharges = relic.charges === null ? null : safeInt(relic.charges, 0);
  if (!relic.active || (safeCharges !== null && safeCharges <= 0)) {
    return false;
  }
  const raw = typeof relic.downside === 'string' ? relic.downside.trim() : '';
  if (raw.length === 0) {
    return false;
  }
  return !NO_DOWNSIDE_MARKERS.has(raw.toLowerCase());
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
const BATTLE_LOG_MAX_ENTRIES = 12;
const BATTLE_LOG_EMPTY_TEXT = '尚无战报记录，出手后将在此留存最近 12 条回合流水。';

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
        return { tag: '▼ 阻抑', tone: 'disadvantage' };
      }
      return { tag: '◆ 伤害', tone: 'damage' };
    case 'heal':
      return { tag: '＋ 回复', tone: 'heal' };
    case 'bind_success':
      return { tag: '✦ 入谱', tone: 'pact' };
    case 'bind_fail_rage':
      return { tag: '▲ 激怒', tone: 'pact' };
    case 'bind_attempt':
      return { tag: '◇ 结契', tone: 'pact' };
    case 'swap':
      return { tag: '⇄ 换阵', tone: 'neutral' };
    case 'miss':
      return { tag: '○ 闪避', tone: 'neutral' };
    default:
      return { tag: '◇ 战报', tone: 'neutral' };
  }
}

function formatBattleLogFallbackLabel(kind: unknown, value: unknown): string {
  const hasFiniteValue = typeof value === 'number' && Number.isFinite(value);
  const safeVal = hasFiniteValue ? safeInt(value, 0) : null;
  switch (kind) {
    case 'hit':
      return safeVal !== null ? `命中 ${safeVal}` : '造成伤害';
    case 'crit':
      return safeVal !== null ? `暴击 ${safeVal}` : '触发暴击';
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
    default:
      return '战斗动态';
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
  if (Array.isArray(battle.allies)) {
    for (let i = 0; i < battle.allies.length; i += 1) {
      const unit = battle.allies[i];
      if (unit != null && unit.instanceId === targetId && typeof unit.name === 'string') {
        const trimmed = unit.name.trim();
        if (trimmed.length > 0) {
          return trimmed;
        }
      }
    }
  }
  if (Array.isArray(battle.foes)) {
    for (let i = 0; i < battle.foes.length; i += 1) {
      const unit = battle.foes[i];
      if (unit != null && unit.instanceId === targetId && typeof unit.name === 'string') {
        const trimmed = unit.name.trim();
        if (trimmed.length > 0) {
          return trimmed;
        }
      }
    }
  }
  return '';
}

function formatBattleLogEntryText(
  battle: BattleView,
  ev: BattleEventView,
  safeLabel: string,
): string {
  const sourceId = typeof ev.sourceId === 'string' ? ev.sourceId.trim() : '';
  const targetId = typeof ev.targetId === 'string' ? ev.targetId.trim() : '';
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

function resolveCurrentTargetFoe(battle: BattleView | null): UnitView | null {
  if (!battle || !Array.isArray(battle.foes) || battle.foes.length === 0) {
    return null;
  }

  const binding = battle.binding as
    | (NonNullable<BattleView['binding']> & { readonly targetId?: unknown })
    | null
    | undefined;
  const rawTargetId =
    typeof binding?.targetInstanceId === 'string' && binding.targetInstanceId.trim().length > 0
      ? binding.targetInstanceId.trim()
      : typeof binding?.targetId === 'string' && binding.targetId.trim().length > 0
        ? binding.targetId.trim()
        : '';
  const rawSelectedName =
    typeof battle.selectedTargetName === 'string' ? battle.selectedTargetName.trim() : '';
  const selectedRow =
    battle.selectedTargetRow === 'front' || battle.selectedTargetRow === 'back'
      ? battle.selectedTargetRow
      : null;

  let firstLiving: UnitView | null = null;
  let nameRowMatch: UnitView | null = null;
  let nameOnlyMatch: UnitView | null = null;

  for (let i = 0; i < battle.foes.length; i += 1) {
    const foe = battle.foes[i];
    if (foe == null || !Number.isFinite(foe.hp) || Math.round(foe.hp) <= 0) {
      continue;
    }
    if (rawTargetId.length > 0 && foe.instanceId === rawTargetId) {
      return foe;
    }
    if (firstLiving === null) {
      firstLiving = foe;
    }
    if (rawSelectedName.length > 0 && foe.name === rawSelectedName) {
      if (selectedRow !== null && foe.row === selectedRow && nameRowMatch === null) {
        nameRowMatch = foe;
      } else if (nameOnlyMatch === null) {
        nameOnlyMatch = foe;
      }
    }
  }

  return nameRowMatch ?? nameOnlyMatch ?? firstLiving;
}

function readOptionalUnitCombatStat(unit: UnitView, key: 'atk' | 'def'): number | null {
  const raw = (unit as UnitView & { readonly atk?: unknown; readonly def?: unknown })[key];
  return typeof raw === 'number' && Number.isFinite(raw) ? safeInt(raw, 0) : null;
}

function resolveTargetSpd(unit: UnitView, battle: BattleView): number | null {
  if (typeof unit.spd === 'number' && Number.isFinite(unit.spd)) {
    return safeInt(unit.spd, 0);
  }
  if (Array.isArray(battle.turnOrder)) {
    for (let i = 0; i < battle.turnOrder.length; i += 1) {
      const slot = battle.turnOrder[i];
      if (
        slot != null &&
        slot.instanceId === unit.instanceId &&
        typeof slot.spd === 'number' &&
        Number.isFinite(slot.spd)
      ) {
        return safeInt(slot.spd, 0);
      }
    }
  }
  return null;
}

function resolveTargetIntent(unit: UnitView, battle: BattleView): EnemyIntentView | null {
  if (!Array.isArray(battle.enemyIntents)) {
    return null;
  }
  for (let i = 0; i < battle.enemyIntents.length; i += 1) {
    const intent = battle.enemyIntents[i];
    if (intent != null && intent.actorUid === unit.instanceId) {
      return intent;
    }
  }
  return null;
}

function hasVisibleBlockingModal(): boolean {
  if (typeof document === 'undefined' || typeof document.querySelectorAll !== 'function') {
    return false;
  }
  const dialogs = document.querySelectorAll('[role="dialog"]');
  for (let i = 0; i < dialogs.length; i += 1) {
    const dlg = dialogs[i] as HTMLElement | undefined;
    if (!dlg || dlg.isConnected === false || dlg.hidden) {
      continue;
    }
    if (typeof dlg.closest === 'function' && dlg.closest('[hidden]') !== null) {
      continue;
    }
    return true;
  }
  return false;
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

function getSafeRelicCategoryLabel(category: unknown): string {
  if (
    typeof category === 'string' &&
    Object.prototype.hasOwnProperty.call(RELIC_CATEGORY_LABELS, category)
  ) {
    return RELIC_CATEGORY_LABELS[category as RelicView['category']];
  }
  return '遗物';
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
      return { w: MINIMAP_COMPACT_W, h: MINIMAP_COMPACT_H };
    }
    if (window.innerWidth >= 1680 && window.innerHeight >= 940) {
      return { w: MINIMAP_FHD_W, h: MINIMAP_FHD_H };
    }
  }
  return { w: MINIMAP_DESKTOP_W, h: MINIMAP_DESKTOP_H };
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

function isEditableEventTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) {
    return false;
  }
  const tag = target.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') {
    return true;
  }
  return target.isContentEditable;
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

function renderMinimap(canvas: HTMLCanvasElement, dungeon: DungeonView): void {
  const { w: minimapW, h: minimapH } = getMinimapCssSize();
  const ctx = prepareCanvas(canvas, minimapW, minimapH);
  if (!ctx) {
    return;
  }

  const resolvedFloor = resolveFloorNumber(dungeon.floor);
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

  const cols = safeInt(dungeon.width, 1);
  const rows = safeInt(dungeon.height, 1);
  const pad = 6;
  const rawCellSize = Math.min((minimapW - pad * 2) / cols, (minimapH - pad * 2) / rows);
  const cellSize = rawCellSize >= 4 ? Math.floor(rawCellSize) : Math.max(1, rawCellSize);
  const gridW = cols * cellSize;
  const gridH = rows * cellSize;
  const offsetX = Math.floor((minimapW - gridW) / 2);
  const offsetY = Math.floor((minimapH - gridH) / 2);

  // Sumi-ink architectural viewport corner brackets, cardinal survey ticks & grid border
  drawMinimapSurveyFrame(ctx, minimapW, minimapH, offsetX, offsetY, gridW, gridH);

  // Pre-index walkable state into a reusable scratch grid (zero per-redraw Uint8Array churn)
  const totalCells = cols * rows;
  if (minimapWalkableGridScratch.length < totalCells) {
    minimapWalkableGridScratch = new Uint8Array(totalCells);
  } else {
    minimapWalkableGridScratch.fill(0, 0, totalCells);
  }
  const walkableGrid = minimapWalkableGridScratch;
  for (const cell of dungeon.cells) {
    if (
      !Number.isFinite(cell.x) ||
      !Number.isFinite(cell.y) ||
      cell.x < 0 ||
      cell.x >= cols ||
      cell.y < 0 ||
      cell.y >= rows
    ) {
      continue;
    }
    if (cell.fog !== 'hidden' && cell.walkable) {
      walkableGrid[cell.y * cols + cell.x] = cell.fog === 'visible' ? 2 : 1;
    }
  }

  // Pass 1: Draw all floor/wall fills & lantern glow, collecting marked cells into reusable scratch (zero per-frame alloc)
  minimapMarkedCellsScratch.length = 0;
  try {
    for (const cell of dungeon.cells) {
      if (
        !Number.isFinite(cell.x) ||
        !Number.isFinite(cell.y) ||
        cell.x < 0 ||
        cell.x >= cols ||
        cell.y < 0 ||
        cell.y >= rows
      ) {
        continue;
      }
      const px = offsetX + cell.x * cellSize;
      const py = offsetY + cell.y * cellSize;

      if (cell.fog === 'hidden') {
        ctx.fillStyle = bgFill;
        ctx.fillRect(px, py, cellSize, cellSize);
        continue;
      }

      if (!cell.walkable) {
        ctx.fillStyle = cell.fog === 'visible' ? wallVisibleFill : wallExploredFill;
        ctx.fillRect(px, py, cellSize, cellSize);
        if (cell.marker !== undefined && cell.marker !== 'none') {
          minimapMarkedCellsScratch.push(cell);
        }
        continue;
      }

      // Walkable chamber / corridor cell with clear contrast over floor abyss
      if (cell.fog === 'visible') {
        ctx.fillStyle = floorVisibleFill;
      } else {
        ctx.fillStyle = floorExploredFill;
      }
      ctx.fillRect(px, py, cellSize, cellSize);

      if (cell.fog === 'visible' && cell.hasLantern) {
        ctx.fillStyle = lanternTintFill;
        ctx.fillRect(px, py, cellSize, cellSize);
      }

      if (cell.marker !== undefined && cell.marker !== 'none') {
        minimapMarkedCellsScratch.push(cell);
      }
    }

    // Batch all wall-to-floor perimeter boundary segments into <= 2 ctx.stroke() calls
    // (1 for explored walkable cells, 1 for visible walkable cells) with pixel-identical coordinates.
    const strokeWallFogLayer = (targetFog: 1 | 2, strokeStyle: string): void => {
      let started = false;
      for (let y = 0; y < rows; y += 1) {
        const rowOffset = y * cols;
        const py = offsetY + y * cellSize;
        for (let x = 0; x < cols; x += 1) {
          if (walkableGrid[rowOffset + x] !== targetFog) {
            continue;
          }
          const nWalk = y > 0 && walkableGrid[rowOffset - cols + x] !== 0;
          const sWalk = y + 1 < rows && walkableGrid[rowOffset + cols + x] !== 0;
          const wWalk = x > 0 && walkableGrid[rowOffset + x - 1] !== 0;
          const eWalk = x + 1 < cols && walkableGrid[rowOffset + x + 1] !== 0;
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
    strokeWallFogLayer(1, wallExploredStroke);
    strokeWallFogLayer(2, wallVisibleStroke);

    const markerBackingFill = withAlpha(mm.bg, 0.88);
    // Pass 2: Draw all collected room markers & chasing rings cleanly ON TOP of all terrain & wall rims
    for (let i = 0; i < minimapMarkedCellsScratch.length; i += 1) {
      const cell = minimapMarkedCellsScratch[i]!;
      const px = offsetX + cell.x * cellSize;
      const py = offsetY + cell.y * cellSize;
      const cx = px + cellSize / 2;
      const cy = py + cellSize / 2;
      const markerSize = Math.min(Math.max(9, cellSize * 1.6), 14);
      ctx.save();
      try {
        if (cell.chasing === true && cell.fog === 'visible') {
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
        if (MINIMAP_BACKING_DISC_MARKERS.has(cell.marker)) {
          ctx.fillStyle = markerBackingFill;
          ctx.beginPath();
          ctx.arc(cx, cy, markerSize * 0.54, 0, Math.PI * 2);
          ctx.fill();
        }
        if (cell.fog === 'explored' && cell.marker === 'encounter') {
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
        if ((cell.marker as string) === 'vault') {
          drawVaultMarker(ctx, cx, cy, markerSize);
        } else if ((cell.marker as string) === 'elite_trial') {
          drawRoomMarker(ctx, 'elite', cx, cy, markerSize);
        } else if ((cell.marker as string) === 'secret' || (cell.marker as string) === 'secret_room') {
          drawRoomMarker(ctx, 'secret', cx, cy, markerSize);
        } else {
          drawRoomMarker(ctx, cell.marker, cx, cy, markerSize);
        }
      } finally {
        ctx.restore();
      }
    }

    // Pass 3: Player lantern diamond indicator (always crisp ON TOP of all markers)
    if (
      Number.isFinite(dungeon.playerX) &&
      Number.isFinite(dungeon.playerY) &&
      dungeon.playerX >= 0 &&
      dungeon.playerX < cols &&
      dungeon.playerY >= 0 &&
      dungeon.playerY < rows
    ) {
      const playerCx = offsetX + dungeon.playerX * cellSize + cellSize / 2;
      const playerCy = offsetY + dungeon.playerY * cellSize + cellSize / 2;
      drawPlayerDiamond(ctx, playerCx, playerCy, Math.max(2.5, Math.min(4.8, cellSize * 0.34)), true);
    }
  } finally {
    minimapMarkedCellsScratch.length = 0;
  }
}

interface PartySlotRefs {
  readonly wrap: HTMLDivElement;
  readonly button: HTMLButtonElement;
  readonly activeSeal: HTMLSpanElement;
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
  readonly weaknessBadge: HTMLSpanElement;
  readonly weaknessCanvas: HTMLCanvasElement;
  readonly weaknessText: HTMLSpanElement;
  readonly chargeBadge: HTMLSpanElement;
  readonly chargeCanvas: HTMLCanvasElement;
  readonly chargeText: HTMLSpanElement;
  readonly switchBadge: HTMLSpanElement;
  readonly eotBadge: HTMLSpanElement;
  readonly statusPillsWrap: HTMLSpanElement;
  readonly onClick: () => void;
  portraitKey: string;
  elementKey: string;
  clanKey: string;
  affixKey: string;
  shieldDpr: number;
  weakDrawn: boolean;
  chargeKey: string;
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

  const emptyLabel = createEl('span', undefined, `空位 ${index + 1}`);
  button.appendChild(emptyLabel);

  const contentWrap = createEl('div', 'nc-slot-content');
  contentWrap.style.display = 'none';

  // Header: 32px creature canvas + identity
  const header = createEl('div', 'nc-slot-header');
  const portraitWrap = createEl('div', 'nc-slot-portrait');
  const portraitCanvas = createEl('canvas', 'nc-canvas-icon');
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
  const elementLabel = createEl('span');
  elTag.appendChild(elementCanvas);
  elTag.appendChild(elementLabel);

  const clanTag = createEl('span', 'nc-emblem-tag');
  const clanCanvas = createEl('canvas', 'nc-canvas-icon');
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
  const weaknessText = createEl('span');
  weaknessBadge.appendChild(weaknessCanvas);
  weaknessBadge.appendChild(weaknessText);

  const chargeBadge = createEl('span', 'nc-status-badge nc-num');
  const chargeCanvas = createEl('canvas', 'nc-canvas-icon');
  const chargeText = createEl('span');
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
    weaknessBadge,
    weaknessCanvas,
    weaknessText,
    chargeBadge,
    chargeCanvas,
    chargeText,
    switchBadge,
    eotBadge,
    statusPillsWrap,
    onClick,
    portraitKey: '',
    elementKey: '',
    clanKey: '',
    affixKey: '',
    shieldDpr: 0,
    weakDrawn: false,
    chargeKey: '',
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

function formatEotBadgeTooltip(eot: UnitEotWarningView, rawTooltip: string): string {
  if (rawTooltip.length > 0) {
    return rawTooltip;
  }
  const total = safeInt(eot.totalDamage, 0);
  const net = safeInt(eot.netHpDamage, 0);
  return `回合末持续伤害预计受创 ${total}，净损 ${net} 气血${eot.lethalRisk ? '（致死风险）' : ''}`;
}

function getSafeUnitAffixes(rawAffixes: unknown): readonly AffixView[] {
  if (!Array.isArray(rawAffixes) || rawAffixes.length === 0) {
    return [];
  }
  const safe: AffixView[] = [];
  for (let i = 0; i < rawAffixes.length; i += 1) {
    const raw = rawAffixes[i];
    if (raw == null || typeof raw !== 'object') {
      continue;
    }
    const candidate = raw as Partial<Record<keyof AffixView, unknown>>;
    const id = typeof candidate.id === 'string' ? candidate.id.trim() : '';
    const name = typeof candidate.name === 'string' ? candidate.name.trim() : '';
    const summary = typeof candidate.summary === 'string' ? candidate.summary.trim() : '';
    if (id.length === 0 && name.length === 0 && summary.length === 0) {
      continue;
    }
    safe.push({
      id: id.length > 0 ? id : `affix_${i}`,
      name: name.length > 0 ? name : id,
      summary: summary.length > 0 ? summary : name || id,
      polarity: getSafeAffixPolarity(candidate.polarity),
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
  const lethalRisk = forecast.lethalRisk === true;
  const highRisk = forecast.highRisk === true;
  const interruptsBossCharge = forecast.interruptsBossCharge === true;
  const isForcedSwitch = forecast.isForcedSwitch === true;
  const matchup =
    forecast.matchup === 'advantage' || forecast.matchup === 'disadvantage'
      ? forecast.matchup
      : 'neutral';

  const tone: SafeAffixPolarity = lethalRisk
    ? 'cursed'
    : interruptsBossCharge
      ? 'tradeoff'
      : matchup === 'advantage' && !highRisk
        ? 'positive'
        : 'tradeoff';

  const rawInterruptReason = sanitizePopoverCopy(forecast.interruptReason)
    .replace(/^✦\s*/, '')
    .trim();
  const rawBadgeLabel = sanitizePopoverCopy(forecast.badgeLabel);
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

  const inDmg =
    typeof forecast.estimatedIncomingDamage === 'number' &&
    Number.isFinite(forecast.estimatedIncomingDamage)
      ? safeInt(forecast.estimatedIncomingDamage, 0)
      : 0;
  const netDmg =
    typeof forecast.estimatedNetDamage === 'number' &&
    Number.isFinite(forecast.estimatedNetDamage)
      ? safeInt(forecast.estimatedNetDamage, 0)
      : inDmg;
  const rawTooltip = sanitizePopoverCopy(forecast.tooltip);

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
  if (typeof eot.totalDamage !== 'number' || !Number.isFinite(eot.totalDamage)) {
    return null;
  }
  const totalDmg = safeInt(eot.totalDamage, 0);
  if (totalDmg <= 0) {
    return null;
  }

  const lethalRisk = eot.lethalRisk === true;
  const tone: SafeAffixPolarity = lethalRisk ? 'cursed' : 'tradeoff';
  const rawBadgeLabel = sanitizePopoverCopy(eot.badgeLabel);
  const badgePart = rawBadgeLabel.length > 0 ? rawBadgeLabel : '蚀/鸣损血';
  const tag =
    lethalRisk && !badgePart.includes('致死')
      ? `◆ 回合末预警 · ${badgePart} · 致死`
      : `◆ 回合末预警 · ${badgePart}`;

  const corrodeDmg =
    typeof eot.corrodeDamage === 'number' && Number.isFinite(eot.corrodeDamage)
      ? safeInt(eot.corrodeDamage, 0)
      : 0;
  const echoDmg =
    typeof eot.echoDamage === 'number' && Number.isFinite(eot.echoDamage)
      ? safeInt(eot.echoDamage, 0)
      : 0;
  const netHpDmg =
    typeof eot.netHpDamage === 'number' && Number.isFinite(eot.netHpDamage)
      ? safeInt(eot.netHpDamage, 0)
      : totalDmg;

  const sourceParts: string[] = [];
  if (corrodeDmg > 0) {
    sourceParts.push(`侵蚀 ${corrodeDmg}`);
  }
  if (echoDmg > 0) {
    sourceParts.push(`余响 ${echoDmg}`);
  }
  const sourceClause = sourceParts.length > 0 ? `（${sourceParts.join(' + ')}）` : '';
  const breakdown = `预计受创 ${totalDmg}${sourceClause}，净损血 ${netHpDmg}`;

  const rawTooltip = sanitizePopoverCopy(eot.tooltip);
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
    slot.button.classList.remove('nc-party-slot--hit');
  }
}

function computePartySlotSignature(
  unit: UnitView | undefined,
  index: number,
  dpr = getHiDpiRatio(),
): string {
  if (!unit) {
    return `empty\u001f${index}`;
  }
  const safeHp = safeInt(unit.hp, 0);
  const safeMaxHp = safeInt(unit.maxHp, 1);
  const safeShield = safeInt(unit.shield, 0);
  const safeCharge = safeInt(unit.charge, 0);
  const safeMaxCharge = unit.maxCharge !== null ? safeInt(unit.maxCharge, 1) : -1;

  let affixSig = '';
  const rawAffixes: unknown = unit.affixes;
  if (Array.isArray(rawAffixes)) {
    for (let i = 0; i < rawAffixes.length; i += 1) {
      const raw: unknown = rawAffixes[i];
      if (raw == null || typeof raw !== 'object') {
        continue;
      }
      const candidate = raw as Partial<Record<keyof AffixView, unknown>>;
      const rawId = typeof candidate.id === 'string' ? candidate.id.trim() : '';
      const rawName = typeof candidate.name === 'string' ? candidate.name.trim() : '';
      const rawSummary = typeof candidate.summary === 'string' ? candidate.summary.trim() : '';
      if (rawId.length === 0 && rawName.length === 0 && rawSummary.length === 0) {
        continue;
      }
      const id = rawId.length > 0 ? rawId : `affix_${i}`;
      const name = rawName.length > 0 ? rawName : rawId;
      const summary = rawSummary.length > 0 ? rawSummary : rawName || rawId;
      const polarity = getSafeAffixPolarity(candidate.polarity);
      affixSig += `\u001e${id}\u001d${polarity}\u001d${name}\u001d${summary}`;
    }
  }

  const fc =
    unit.switchForecast != null && typeof unit.switchForecast === 'object'
      ? unit.switchForecast
      : null;
  const fcSig = fc
    ? `${fc.matchup}\u001d${fc.badgeTone ?? ''}\u001d${fc.lethalRisk ? 1 : 0}\u001d${fc.highRisk ? 1 : 0}\u001d${sanitizePopoverCopy(fc.badgeLabel)}\u001d${sanitizePopoverCopy(fc.tooltip)}\u001d${fc.interruptsBossCharge ? 1 : 0}\u001d${sanitizePopoverCopy(fc.interruptReason)}`
    : '';

  const eot =
    unit.eotWarning != null && typeof unit.eotWarning === 'object' ? unit.eotWarning : null;
  const eotSig = eot
    ? `${safeInt(eot.totalDamage, 0)}\u001d${safeInt(eot.netHpDamage, 0)}\u001d${eot.lethalRisk ? 1 : 0}\u001d${sanitizePopoverCopy(eot.badgeLabel)}\u001d${sanitizePopoverCopy(eot.tooltip)}`
    : '';

  let statusSig = '';
  const statuses = Array.isArray(unit.statuses) ? unit.statuses : undefined;
  if (statuses !== undefined) {
    for (let i = 0; i < statuses.length; i += 1) {
      const st = statuses[i];
      if (st == null || typeof st !== 'object') {
        continue;
      }
      const stacks = Number.isFinite(st.stacks) ? Math.floor(st.stacks) : 0;
      const duration = Number.isFinite(st.duration) ? Math.floor(st.duration) : 0;
      statusSig += `\u001e${st.id}\u001d${st.tone}\u001d${sanitizePopoverCopy(st.shortLabel)}\u001d${stacks}\u001d${duration}`;
    }
  }

  const tel = unit.clanTelemetry;
  const telSig = tel
    ? `${tel.corrodeDefShred}\u001d${tel.corrodeEotDamage}\u001d${tel.sealSlow}\u001d${Number.isFinite(tel.emberBonusPct) ? Math.floor(tel.emberBonusPct) : 0}`
    : '';

  return (
    `${index}\u001f${dpr}\u001f${unit.instanceId}\u001f${unit.speciesId}\u001f${unit.name}\u001f${unit.clan}\u001f${unit.element}\u001f${unit.row}` +
    `\u001f${unit.isActive ? 1 : 0}\u001f${unit.isBoss ? 1 : 0}` +
    `\u001f${safeHp}/${safeMaxHp}+${safeShield}\u001f${safeCharge}/${safeMaxCharge}` +
    `\u001f${affixSig}\u001f${fcSig}\u001f${eotSig}\u001f${statusSig}\u001f${telSig}`
  );
}

function updatePartySlot(
  slot: PartySlotRefs,
  unit: UnitView | undefined,
  index: number,
  dpr = getHiDpiRatio(),
  updateOpts?: PartySlotUpdateOptions,
): void {
  if (!unit) {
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
    slot.shieldBar.hidden = true;
    slot.weaknessBadge.hidden = true;
    slot.weaknessText.textContent = '';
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

  const safeHp = safeInt(unit.hp, 0);
  const safeMaxHp = safeInt(unit.maxHp, 1);
  const safeShield = safeInt(unit.shield, 0);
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
  const sameUnit = prevUnitId !== '' && prevUnitId === unit.instanceId && prevHp !== null;
  const isFullHp = safeHp >= safeMaxHp;
  const isHealed = sameUnit && safeHp > prevHp;
  const isDamaged = sameUnit && safeHp < prevHp;
  const shouldTriggerHit = isDamaged && !isFullHp && !suppressHitFeedback && !forceSyncTrail;
  const shouldResetHit =
    !sameUnit || isHealed || isFullHp || suppressHitFeedback || forceSyncTrail;

  slot.lastUnitId = unit.instanceId;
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
        slot.button.classList.remove('nc-party-slot--hit');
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
  const baseSlotClass = unit.isActive
    ? 'nc-party-slot nc-party-slot--active'
    : 'nc-party-slot';
  slot.button.className = slot.hitFlashActive
    ? `${baseSlotClass} nc-party-slot--hit`
    : baseSlotClass;
  slot.button.setAttribute('aria-pressed', String(unit.isActive));
  const safeAffixes = getSafeUnitAffixes(unit.affixes);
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
  const forecast =
    !isFainted &&
    !unit.isActive &&
    unit.switchForecast != null &&
    typeof unit.switchForecast === 'object'
      ? unit.switchForecast
      : undefined;
  const forecastTooltip =
    forecast !== undefined ? sanitizePopoverCopy(forecast.tooltip) : '';
  const forecastInterruptReason =
    forecast !== undefined ? sanitizePopoverCopy(forecast.interruptReason) : '';
  const forecastInterruptTip =
    forecast?.interruptsBossCharge === true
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
  const eotWarning =
    !isFainted && unit.eotWarning != null && typeof unit.eotWarning === 'object'
      ? unit.eotWarning
      : undefined;
  const eotTooltip = eotWarning !== undefined ? sanitizePopoverCopy(eotWarning.tooltip) : '';
  const eotSummaryAria = eotTooltip.length > 0 ? `，${eotTooltip}` : '';
  const baseTitle =
    affixDetails.length > 0
      ? `${unit.name}（[${index + 1}] ${unit.isActive ? '主战' : '切换上阵'}）· 词条：${affixDetails}`
      : `${unit.name}（[${index + 1}] ${unit.isActive ? '主战' : '切换上阵'}）`;
  const titleParts: string[] = [baseTitle];
  if (combinedForecastTip.length > 0) {
    titleParts.push(combinedForecastTip);
  }
  if (eotTooltip.length > 0) {
    titleParts.push(eotTooltip);
  }
  slot.button.setAttribute(
    'aria-label',
    `${unit.name}，${unit.isActive ? '主战' : '替补'}，${unit.row === 'front' ? '前排' : '后排'}，生命 ${safeHp}/${safeMaxHp}，护盾 ${safeShield}${affixSummaryAria}${forecastSummaryAria}${eotSummaryAria}`,
  );
  slot.button.title = titleParts.join(' · ');
  slot.wrap.className = isFainted
    ? 'nc-party-slot-wrap nc-party-slot-wrap--fainted'
    : 'nc-party-slot-wrap';
  if (isFainted) {
    slot.wrap.title = slot.button.title;
    if (safeAffixes.length > 0) {
      slot.wrap.tabIndex = 0;
      slot.wrap.setAttribute('tabindex', '0');
      slot.wrap.setAttribute('aria-label', `${unit.name}（已退场，查看全部词条）${affixSummaryAria}`);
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
  slot.activeSeal.hidden = !unit.isActive;
  slot.emptyLabel.hidden = true;
  slot.contentWrap.style.display = 'flex';

  // 32x32 live procedural creature portrait (memoized to avoid redundant per-step canvas redraws)
  const affixKey = safeAffixes.map((a) => a.id).join(',');
  const nextPortraitKey = `${unit.speciesId}|${unit.clan}|${unit.element}|${affixKey}|${unit.isBoss ? 1 : 0}@${dpr}`;
  if (slot.portraitKey !== nextPortraitKey) {
    slot.portraitKey = nextPortraitKey;
    const iconSize = SPRITE_SIZES.icon;
    const pCtx = prepareCanvas(slot.portraitCanvas, iconSize, iconSize);
    if (pCtx) {
      drawCreature(
        pCtx,
        {
          speciesId: unit.speciesId,
          clan: unit.clan,
          element: unit.element,
          affixes: safeAffixes.map((a) => a.id),
          isBoss: unit.isBoss,
          facing: 'right',
        },
        iconSize / 2,
        iconSize / 2,
        iconSize,
        0,
      );
    }
  }

  slot.nameEl.textContent = unit.name;
  slot.rowChip.textContent = unit.row === 'front' ? '前排' : '后排';
  slot.rowChip.className =
    unit.row === 'front' ? 'nc-row-chip nc-row-chip--front' : 'nc-row-chip';

  // 16px WuXing & Clan emblems (memoized with DPR invalidation & own-property prototype-key guard)
  const embSize = SPRITE_SIZES.emblemSmall;
  const safeUnitElement = isValidElementId(unit.element) ? unit.element : null;
  const nextElementKey = `${safeUnitElement ?? ''}@${dpr}`;
  if (slot.elementKey !== nextElementKey) {
    slot.elementKey = nextElementKey;
    const elCtx = prepareCanvas(slot.elementCanvas, embSize, embSize);
    if (elCtx && safeUnitElement !== null) {
      drawElementEmblem(elCtx, safeUnitElement, embSize / 2, embSize / 2, embSize);
    }
  }
  slot.elementLabel.textContent = getSafeElementLabel(unit.element);

  const safeUnitClan = isValidClanId(unit.clan) ? unit.clan : null;
  const nextClanKey = `${safeUnitClan ?? ''}@${dpr}`;
  if (slot.clanKey !== nextClanKey) {
    slot.clanKey = nextClanKey;
    const clanCtx = prepareCanvas(slot.clanCanvas, embSize, embSize);
    if (clanCtx && safeUnitClan !== null) {
      drawClanEmblem(clanCtx, safeUnitClan, embSize / 2, embSize / 2, embSize);
    }
  }
  slot.clanLabel.textContent = getSafeClanShortLabel(unit.clan);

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
    return;
  }

  // Weakness is strictly an enemy-side pact stat; never display a misleading 虚弱 badge on player party cards.
  slot.weaknessBadge.hidden = true;
  slot.weaknessText.textContent = '';

  // Charge badge (supports null maxCharge when live sim does not expose charge cap yet)
  slot.chargeBadge.hidden = false;
  const safeCharge = safeInt(unit.charge, 0);
  const safeMaxCharge = unit.maxCharge !== null ? safeInt(unit.maxCharge, 1) : null;
  const isChargeFull = safeMaxCharge !== null && safeCharge >= safeMaxCharge;
  slot.chargeText.textContent =
    safeMaxCharge !== null ? `充能 ${safeCharge}/${safeMaxCharge}` : `充能 ${safeCharge}`;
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
  const rawBadgeLabel = forecast !== undefined ? sanitizePopoverCopy(forecast.badgeLabel) : '';
  const isInterruptSwitch = forecast?.interruptsBossCharge === true;
  if (forecast !== undefined && (rawBadgeLabel.length > 0 || isInterruptSwitch)) {
    const tone =
      forecast.badgeTone ??
      (forecast.lethalRisk
        ? 'lethal'
        : forecast.matchup === 'disadvantage'
          ? 'disadvantage'
          : forecast.matchup === 'advantage'
            ? 'advantage'
            : 'risk');
    const isAdvantageHighRisk =
      !isInterruptSwitch && tone === 'advantage' && forecast.highRisk === true;
    const displayBadgeLabel = isInterruptSwitch
      ? forecast.lethalRisk
        ? '✦可打断·危'
        : '✦ 可打断'
      : isAdvantageHighRisk
        ? '克·承压!'
        : rawBadgeLabel;
    const badgeClassName = isInterruptSwitch
      ? forecast.lethalRisk
        ? 'nc-switch-badge nc-switch-badge--lethal nc-switch-badge--interrupt nc-num'
        : 'nc-switch-badge nc-switch-badge--interrupt nc-num'
      : isAdvantageHighRisk
        ? 'nc-switch-badge nc-switch-badge--advantage nc-switch-badge--high-risk nc-num'
        : `nc-switch-badge nc-switch-badge--${tone} nc-num`;
    const baseSwitchTip =
      isInterruptSwitch &&
      forecastTooltip.length === 0 &&
      rawBadgeLabel.length === 0 &&
      !forecast.lethalRisk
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
      `${tone}|${isAdvantageHighRisk ? '1' : '0'}|${isInterruptSwitch ? '1' : '0'}|${forecast.lethalRisk ? '1' : '0'}|${forecastInterruptReason}|${displayBadgeLabel}|${resolvedSwitchTip}`;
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
  const rawEotLabel = eotWarning !== undefined ? sanitizePopoverCopy(eotWarning.badgeLabel) : '';
  if (
    eotWarning !== undefined &&
    rawEotLabel.length > 0 &&
    typeof eotWarning.totalDamage === 'number' &&
    Number.isFinite(eotWarning.totalDamage) &&
    safeInt(eotWarning.totalDamage, 0) > 0
  ) {
    const isEotLethal = eotWarning.lethalRisk === true;
    const resolvedEotTip = formatEotBadgeTooltip(eotWarning, eotTooltip);
    const nextEotKey = `${isEotLethal ? '1' : '0'}|${rawEotLabel}|${resolvedEotTip}`;
    if (slot.eotWarningKey !== nextEotKey) {
      slot.eotWarningKey = nextEotKey;
      slot.eotBadge.hidden = false;
      slot.eotBadge.className = isEotLethal
        ? 'nc-eot-badge nc-eot-badge--lethal nc-num'
        : 'nc-eot-badge nc-num';
      slot.eotBadge.textContent = rawEotLabel;
      slot.eotBadge.title = resolvedEotTip;
      slot.eotBadge.setAttribute('aria-label', resolvedEotTip);
    }
  } else {
    clearPartySlotEotBadge(slot);
  }

  const hasSwitchAndEot = !slot.switchBadge.hidden && !slot.eotBadge.hidden;
  const maxVisibleStatusChips = hasSwitchAndEot ? 1 : 2;

  // Compact clan/combat status pills (memoized, strictly single-row with live clan telemetry & explanatory tooltips)
  const validStatuses = (Array.isArray(unit.statuses) ? unit.statuses : []).filter(
    (st) =>
      st != null &&
      typeof st === 'object' &&
      typeof st.shortLabel === 'string' &&
      st.shortLabel.trim().length > 0 &&
      typeof st.stacks === 'number' &&
      Number.isFinite(st.stacks) &&
      Math.floor(st.stacks) > 0,
  );
  const clanTelemetry = unit.clanTelemetry;
  const emberBonusPct =
    unit.clan === 'ember' &&
    clanTelemetry !== undefined &&
    Number.isFinite(clanTelemetry.emberBonusPct) &&
    clanTelemetry.emberBonusPct > 0
      ? Math.floor(clanTelemetry.emberBonusPct)
      : 0;
  const hasEmberStatus = validStatuses.some((st) => st.id === 'ember');
  const nextStatusKey =
    validStatuses
      .map(
        (st) =>
          `${st.id}:${st.tone}:${st.shortLabel.trim()}:${Math.floor(st.stacks)}:${Number.isFinite(st.duration) ? Math.floor(st.duration) : 0}`,
      )
      .join('|') +
    `|t:${clanTelemetry?.corrodeDefShred ?? 0}:${clanTelemetry?.corrodeEotDamage ?? 0}:${clanTelemetry?.sealSlow ?? 0}:${emberBonusPct}|a:${unit.isActive ? 1 : 0}|m:${maxVisibleStatusChips}`;
  if (slot.statusKey !== nextStatusKey) {
    slot.statusKey = nextStatusKey;
    const formatChipText = (st: (typeof validStatuses)[number]): string => {
      const label = st.shortLabel.trim();
      const stacks = Math.floor(st.stacks);
      if (st.id === 'seal' && (clanTelemetry?.sealSlow ?? 0) > 0) {
        return `${label}${stacks}↓`;
      }
      if (st.id === 'ember' && emberBonusPct > 0) {
        return `${label}${stacks}+${emberBonusPct}%`;
      }
      return `${label}${stacks}`;
    };
    const describeStatus = (st: (typeof validStatuses)[number]): string => {
      const label = st.shortLabel.trim();
      const stacks = Math.floor(st.stacks);
      const durSuffix =
        Number.isFinite(st.duration) && Math.floor(st.duration) > 0
          ? `（余 ${Math.floor(st.duration)} 回合）`
          : '';
      switch (st.id) {
        case 'corrode': {
          const shred = clanTelemetry?.corrodeDefShred ?? 0;
          const eot = clanTelemetry?.corrodeEotDamage ?? 0;
          const detail =
            eot > 0
              ? `回合末侵蚀 -${eot} 气血${shred > 0 ? `并破甲 -${shred}` : ''}（前/后排均会发作）`
              : '回合末持续侵蚀损血并削弱护甲（前/后排均会发作）';
          return `${label}×${stacks}${durSuffix}：${detail}`;
        }
        case 'seal': {
          const slow = clanTelemetry?.sealSlow ?? 0;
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
      readonly title: string;
    }> = validStatuses.map((st) => ({
      id: st.id,
      tone: st.tone,
      text: formatChipText(st),
      title: describeStatus(st),
    }));
    if (!hasEmberStatus && emberBonusPct > 0) {
      displayChips.unshift({
        id: 'ember_bonus',
        tone: 'ember',
        text: `燃+${emberBonusPct}%`,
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
          item.text,
        );
        chip.title = item.title;
        chip.setAttribute('aria-label', item.title);
        slot.statusPillsWrap.appendChild(chip);
      }
      if (displayChips.length > maxVisibleStatusChips) {
        const hiddenItems = displayChips.slice(maxVisibleStatusChips);
        const overflowTitle = hiddenItems.map((it) => it.title).join('；');
        const overflowChip = createEl(
          'span',
          'nc-status-badge nc-num',
          `+${hiddenItems.length}`,
        );
        overflowChip.title = overflowTitle;
        overflowChip.setAttribute(
          'aria-label',
          `另有 ${hiddenItems.length} 项战斗状态：${overflowTitle}`,
        );
        slot.statusPillsWrap.appendChild(overflowChip);
      }
    } else {
      slot.statusPillsWrap.hidden = true;
    }
  }
}

interface LegendEntry {
  readonly label: string;
  readonly marker: RoomMarker | 'player' | 'vault';
  readonly conditionalVault?: boolean;
  readonly conditionalTrap?: boolean;
  readonly conditionalAltar?: boolean;
  readonly conditionalElite?: boolean;
  readonly conditionalSecret?: boolean;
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

export function hashMinimapCells(cells: readonly DungeonView['cells'][number][]): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < cells.length; i += 1) {
    const c = cells[i];
    if (!c) continue;
    const fogCode = c.fog === 'visible' ? 2 : c.fog === 'explored' ? 1 : 0;
    const markerCode = encodeMinimapMarkerCode(c.marker);
    // 26-bit non-overlapping packing (zero allocation, fits positive 31-bit Smi):
    // bit 0: chasing, bit 1: walkable, bits 2..6: marker (5-bit, 0..31),
    // bits 7..8: fog (2-bit), bit 9: hasLantern, bits 10..17: y, bits 18..25: x
    const packed =
      ((c.x & 255) << 18) |
      ((c.y & 255) << 10) |
      (c.hasLantern ? 512 : 0) |
      (fogCode << 7) |
      ((markerCode & 31) << 2) |
      (c.walkable ? 2 : 0) |
      (c.chasing ? 1 : 0);
    h ^= packed;
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

function dungeonHasVault(dungeon: DungeonView): boolean {
  for (let i = 0; i < dungeon.cells.length; i += 1) {
    const cell = dungeon.cells[i]!;
    if (
      (cell.fog === 'explored' || cell.fog === 'visible') &&
      (cell.marker as string) === 'vault'
    ) {
      return true;
    }
  }
  return false;
}

function dungeonHasTrap(dungeon: DungeonView): boolean {
  for (let i = 0; i < dungeon.cells.length; i += 1) {
    const cell = dungeon.cells[i];
    if (
      cell !== undefined &&
      (cell.fog === 'explored' || cell.fog === 'visible') &&
      (cell.marker as string) === 'trap'
    ) {
      return true;
    }
  }
  return false;
}

function dungeonHasAltar(dungeon: DungeonView): boolean {
  for (let i = 0; i < dungeon.cells.length; i += 1) {
    const cell = dungeon.cells[i];
    if (
      cell !== undefined &&
      (cell.fog === 'explored' || cell.fog === 'visible') &&
      (cell.marker as string) === 'altar'
    ) {
      return true;
    }
  }
  return false;
}

function dungeonHasElite(dungeon: DungeonView): boolean {
  for (let i = 0; i < dungeon.cells.length; i += 1) {
    const cell = dungeon.cells[i];
    if (
      cell !== undefined &&
      (cell.fog === 'explored' || cell.fog === 'visible') &&
      ((cell.marker as string) === 'elite' || (cell.marker as string) === 'elite_trial')
    ) {
      return true;
    }
  }
  return false;
}

function dungeonHasSecret(dungeon: DungeonView): boolean {
  for (let i = 0; i < dungeon.cells.length; i += 1) {
    const cell = dungeon.cells[i];
    if (
      cell !== undefined &&
      (cell.fog === 'explored' || cell.fog === 'visible') &&
      ((cell.marker as string) === 'secret' || (cell.marker as string) === 'secret_room')
    ) {
      return true;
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
  { label: '宝库', marker: 'vault', conditionalVault: true },
  { label: '机关', marker: 'trap', conditionalTrap: true },
  { label: '血契', marker: 'altar', conditionalAltar: true },
  { label: '试炼', marker: 'elite', conditionalElite: true },
  { label: '暗室', marker: 'secret', conditionalSecret: true },
];

function releaseCanvas(canvas: HTMLCanvasElement): void {
  canvas.width = 0;
  canvas.height = 0;
}

function buildMinimapLegend(): {
  readonly element: HTMLDivElement;
  readonly canvases: readonly HTMLCanvasElement[];
  readonly vaultItem: HTMLSpanElement | null;
  readonly trapItem: HTMLSpanElement | null;
  readonly altarItem: HTMLSpanElement | null;
  readonly eliteItem: HTMLSpanElement | null;
  readonly secretItem: HTMLSpanElement | null;
  readonly redrawIcons: () => void;
} {
  const legend = createEl('div', 'nc-minimap-legend');
  const canvases: HTMLCanvasElement[] = [];
  const entriesWithCanvas: Array<{
    readonly marker: LegendEntry['marker'];
    readonly canvas: HTMLCanvasElement;
  }> = [];
  let vaultItem: HTMLSpanElement | null = null;
  let trapItem: HTMLSpanElement | null = null;
  let altarItem: HTMLSpanElement | null = null;
  let eliteItem: HTMLSpanElement | null = null;
  let secretItem: HTMLSpanElement | null = null;

  for (const entry of MINIMAP_LEGEND_ENTRIES) {
    const item = createEl('span', 'nc-legend-item');
    item.dataset.legendMarker = entry.marker;
    if (entry.conditionalVault) {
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

  const redrawIcons = (): void => {
    for (let i = 0; i < entriesWithCanvas.length; i += 1) {
      const pair = entriesWithCanvas[i]!;
      const ctx = prepareCanvas(pair.canvas, 12, 12);
      if (!ctx) {
        continue;
      }
      if (pair.marker === 'player') {
        drawPlayerDiamond(ctx, 6, 6, 4.5, false);
      } else if (pair.marker === 'vault') {
        drawVaultMarker(ctx, 6, 6, 11);
      } else {
        drawRoomMarker(ctx, pair.marker, 6, 6, 11);
      }
    }
  };
  redrawIcons();

  return {
    element: legend,
    canvases,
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
  let lastRelicSignature = '';
  let lastRelicSynergySignature = '';
  let hasRenderedRelics = false;
  let hasRenderedParty = false;
  let lastPartyUnits: readonly UnitView[] = [];
  let lastMinimapSignature = '';
  let lastFloorTelemetrySignature = '';
  let lastFloorTelemetryRef: FloorTelemetryView | undefined;
  let lastFloorThemeRef: FloorThemeView | undefined;
  let lastMinimapDungeonRef: DungeonView | null = null;
  let lastMinimapW = 0;
  let lastMinimapH = 0;
  let lastMinimapDpr = 0;
  let lastRenderedDpr = getHiDpiRatio();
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
  let currentActiveSynergies: readonly RelicSynergyBadgeView[] = [];
  const synergyButtonByTag = new Map<string, HTMLButtonElement>();
  let hoveredSynergyTag: string | null = null;
  let pinnedSynergyTag: string | null = null;
  let lastRenderedSynergyPopoverTag: string | null = null;
  let lastRelicPanelHasSynergies = false;
  let lastSynergyStripDense = false;
  let lastSynergyStripOverflow = false;
  let currentActiveDownsides: readonly RelicView[] = [];
  let lastRelicDownsideKey = 'hidden';
  let hoveredDownsideLedger = false;
  let pinnedDownsideLedger = false;
  let lastRenderedDownsideLedger = false;
  let lastRenderedRelicPopoverContentKey = '';
  let lastTopBarKey = '';
  let lastMinimapHidden: boolean | null = null;
  let lastRelicToastVictory = false;
  let lastMinimapCoordText = '';
  let lastBindingHeaderKey = '';
  let lastBindingCodexKey = 'hidden';
  let lastConditionPillKey = '';
  let lastRelicToastKey = 'hidden';
  let lastCoachKey = 'hidden';
  let inspectedPartySlot: number | null = null;
  let lastPartyAffixPopoverKey = '';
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

  topRight.appendChild(previewBadge);
  topRight.appendChild(saveBtn);
  topRight.appendChild(codexBtn);
  topRight.appendChild(motionBtn);
  topRight.appendChild(muteBtn);

  topBar.appendChild(topLeft);
  topBar.appendChild(topRight);
  root.appendChild(topBar);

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
    const validTheme =
      floorTheme !== undefined &&
      typeof floorTheme.chipLabel === 'string' &&
      floorTheme.chipLabel.trim().length > 0
        ? floorTheme
        : undefined;

    if (!telemetry && !validTheme) {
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
      telemetry === lastFloorTelemetryRef &&
      validTheme === lastFloorThemeRef &&
      lastFloorTelemetrySignature !== ''
    ) {
      return;
    }

    const themeChipLabel = validTheme?.chipLabel.trim() ?? '';
    const themeTitle = validTheme?.title.trim() ?? '';
    const themeDetail = validTheme?.detail.trim() ?? '';
    const themeTone: FloorThemeTone =
      validTheme !== undefined &&
      Object.prototype.hasOwnProperty.call(FLOOR_THEME_TONE_CLASSES, validTheme.tone)
        ? validTheme.tone
        : 'neutral';
    const themeRuleId = validTheme?.ruleId ?? '';
    const themeTidePhase = validTheme?.tidePhase ?? '';
    const themeSig =
      validTheme !== undefined
        ? `${themeRuleId}|${safeInt(validTheme.turn, 0)}|${themeChipLabel}|${themeTone}|${themeTitle}|${themeDetail}|${themeTidePhase}`
        : 'none';

    const safeExploredPct = telemetry ? clampPct(safeInt(telemetry.exploredPct, 0)) : 0;
    const safeRoamers = telemetry ? safeInt(telemetry.remainingRoamers, 0) : 0;
    const safeRelics = telemetry ? safeInt(telemetry.discoveredUnclaimedRelics, 0) : 0;
    const safeSanctuaries = telemetry ? safeInt(telemetry.discoveredUnclaimedSanctuaries, 0) : 0;
    const safeVaults =
      telemetry?.discoveredUnopenedVaults !== undefined
        ? safeInt(telemetry.discoveredUnopenedVaults, 0)
        : 0;
    const safeTraps =
      telemetry?.discoveredActiveTraps !== undefined
        ? safeInt(telemetry.discoveredActiveTraps, 0)
        : 0;
    const safeAltars =
      telemetry?.altarUnspent !== undefined ? safeInt(telemetry.altarUnspent, 0) : 0;
    const safeEliteTrials =
      telemetry?.eliteTrialUnresolved !== undefined
        ? safeInt(telemetry.eliteTrialUnresolved, 0)
        : 0;
    const rawSecretRooms = (
      telemetry as (FloorTelemetryView & { readonly secretRoomUnclaimed?: number }) | undefined
    )?.secretRoomUnclaimed;
    const safeSecretRooms =
      rawSecretRooms !== undefined ? safeInt(rawSecretRooms, 0) : 0;
    const stairsStatus: FloorStairsStatus =
      telemetry?.stairsStatus === 'locked_boss' || telemetry?.stairsStatus === 'unlocked'
        ? telemetry.stairsStatus
        : 'undiscovered';
    const fallbackStairsLabel =
      stairsStatus === 'unlocked'
        ? '石阶·已启'
        : stairsStatus === 'locked_boss'
          ? '石阶·镇守锁'
          : '石阶·未寻';
    const rawLabel = telemetry?.stairsLabel?.trim() ?? '';
    const safeStairsLabel = rawLabel.length > 0 ? rawLabel : fallbackStairsLabel;

    const telemetrySig = telemetry
      ? `${safeExploredPct}|${safeRoamers}|${safeRelics}|${safeSanctuaries}|${safeVaults}|${safeTraps}|${safeAltars}|${safeEliteTrials}|${safeSecretRooms}|${stairsStatus}|${safeStairsLabel}`
      : 'no_telemetry';
    const nextSig = `${telemetrySig}||${themeSig}`;
    lastFloorTelemetryRef = telemetry;
    lastFloorThemeRef = validTheme;
    if (nextSig === lastFloorTelemetrySignature) {
      return;
    }
    lastFloorTelemetrySignature = nextSig;
    floorTelemetryEl.hidden = false;

    const summaryParts: string[] = [];
    const chips: HTMLSpanElement[] = [];

    if (telemetry) {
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
    '✦ 敌情',
  );
  targetInspectBtn.type = 'button';
  targetInspectBtn.hidden = true;
  targetInspectBtn.setAttribute('aria-expanded', 'false');
  targetInspectBtn.setAttribute('aria-controls', 'nc-target-popover');
  targetInspectBtn.setAttribute(
    'aria-label',
    '查看当前锁定目标详情（悬停预览，点击固定，按 [Esc] 关闭）',
  );
  targetInspectBtn.title = '查看当前锁定目标详情（悬停预览，点击固定，按 [Esc] 关闭）';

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
    '按 [H] 或点击展开或折叠最近 12 条战斗战报（按 [Esc] 关闭）',
  );
  battleLogBtn.title = '按 [H] 或点击展开/折叠最近 12 条战斗战报（按 [Esc] 关闭）';

  const bindingChanceWrap = createEl('div', 'nc-binding-chance');
  const bindingChanceLabel = createEl('span', undefined, '结契成功率');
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
  const factorWeakText = createEl('span');
  factorWeakChip.appendChild(factorWeakCanvas);
  factorWeakChip.appendChild(factorWeakText);

  const factorClanChip = createEl('span', 'nc-factor-chip nc-factor-chip--clan nc-num');
  const factorClanText = createEl('span');
  factorClanChip.appendChild(factorClanText);

  const factorHostChip = createEl('span', 'nc-factor-chip nc-factor-chip--neg nc-num');
  const factorHostCanvas = createEl('canvas', 'nc-canvas-icon');
  const factorHostText = createEl('span');
  factorHostChip.appendChild(factorHostCanvas);
  factorHostChip.appendChild(factorHostText);

  const factorBonusChip = createEl('span', 'nc-factor-chip nc-num');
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

  const targetPopHead = createEl('div', 'nc-target-pop-head');
  const targetPopTitle = createEl('strong', 'nc-target-pop-title', '');
  const targetPopBadges = createEl('div', 'nc-target-pop-badges');
  targetPopHead.appendChild(targetPopTitle);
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

  targetPopover.appendChild(targetPopHead);
  targetPopover.appendChild(targetPopStats);
  targetPopover.appendChild(targetPopIntent);
  targetPopover.appendChild(targetPopStatuses);
  targetPopover.appendChild(targetPopClan);
  targetPopover.appendChild(targetPopAffixes);
  targetPopover.appendChild(targetPopBoss);

  // On-demand Collapsible Battle Combat Log Drawer (collapsed by default, responsive via styles.css)
  const battleLogDrawer = createEl('div', 'nc-battle-log-drawer nc-panel-frame');
  battleLogDrawer.id = 'nc-battle-log-drawer';
  battleLogDrawer.setAttribute('role', 'region');
  battleLogDrawer.setAttribute('aria-label', '战斗战报记录');
  battleLogDrawer.tabIndex = 0;
  battleLogDrawer.hidden = true;

  const battleLogHead = createEl('div', 'nc-battle-log-head');
  const battleLogTitle = createEl('strong', 'nc-battle-log-title', '战斗战报');
  const battleLogCount = createEl('span', 'nc-battle-log-count nc-num', '0/12 条 · [Esc] 关闭');
  battleLogHead.appendChild(battleLogTitle);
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
  const pactPopTitle = createEl('strong', 'nc-pact-pop-title', '');
  const pactPopMeta = createEl('div', 'nc-pact-pop-meta nc-num');
  const pactPopChance = createEl('span', 'nc-pact-pop-chance nc-num', '0%');
  const pactPopAttempts = createEl('span', 'nc-pact-pop-attempts nc-num', '');
  pactPopAttempts.hidden = true;
  pactPopMeta.appendChild(pactPopChance);
  pactPopMeta.appendChild(pactPopAttempts);
  pactPopHead.appendChild(pactPopTitle);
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
  let lastTargetMemoBattleRef: BattleView | null = null;
  let lastPartyAffixMemoSlot: number | null = null;
  let lastPartyAffixMemoUnitRef: UnitView | null = null;
  let lastPartyAffixMemoBattlePhase = false;
  let lastPartyAffixMemoAlphaReady = true;
  let pactPopoverHovered = false;
  let pactPopoverFocused = false;
  let pactPopoverHoverCloseTimer: ReturnType<typeof globalThis.setTimeout> | null = null;
  let lastPactPopoverKey = '';
  let lastPactActiveAllyAlive = true;
  let lastPactIsPartyFull = false;
  let lastPactHasInteractiveActions = false;
  let lastPactMemoBindingRef: BattleView['binding'] | null = null;
  let lastPactMemoActiveAllyAlive = true;
  let lastPactMemoIsPartyFull = false;
  let lastPactMemoHasInteractiveActions = false;
  let lastPactMemoBattleEnrage: number | undefined = undefined;
  let battleLogOpen = false;
  let lastBattleLogBtnVisible = false;
  let lastBattleLogBtnActive = false;
  let lastBattleLogDrawerKey = '';
  const battleLogEntries: BattleLogEntry[] = [];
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
  let lastSkillPopoverKey = '';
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
  const lastSkillSlotKeys: string[] = ['', '', ''];
  let lastTargetBtnKey = 'hidden';
  let lastBattleActionsDense = false;
  let lastPactBtnKey = '';
  let lastFleeBtnKey = '';
  let lastBattleActionHintKey = 'hidden';
  let lastCoachPulseMask = 0;

  function countInspectableActiveSkills(): number {
    const limit = Math.min(currentActiveSkills.length, skillSlotRefs.length);
    let count = 0;
    for (let i = 0; i < limit; i += 1) {
      if (currentActiveSkills[i] != null) {
        count += 1;
      }
    }
    return count;
  }

  function findNextInspectableSkillSlot(afterSlot: number): number | null {
    const limit = Math.min(currentActiveSkills.length, skillSlotRefs.length);
    for (let i = Math.max(0, afterSlot); i < limit; i += 1) {
      if (currentActiveSkills[i] != null) {
        return i;
      }
    }
    return null;
  }

  function syncInspectedSkillHighlight(activeSlot: number | null): void {
    if (lastHighlightedSkillSlot === activeSlot) {
      return;
    }
    if (lastHighlightedSkillSlot !== null) {
      skillSlotRefs[lastHighlightedSkillSlot]?.wrap.classList.remove('nc-skill-slot--inspected');
    }
    lastHighlightedSkillSlot = activeSlot;
    if (activeSlot !== null) {
      skillSlotRefs[activeSlot]?.wrap.classList.add('nc-skill-slot--inspected');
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
      skillInspectBtn.classList.toggle('nc-btn--active', nextActive);
      skillInspectBtn.setAttribute('aria-expanded', nextActive ? 'true' : 'false');
    }
  }

  function isTargetInspectorOpen(): boolean {
    return targetInspectorPinned || targetInspectorHovered || targetInspectorFocused;
  }

  function syncTargetInspectButtonState(): void {
    const hasTarget = resolveCurrentTargetFoe(currentInspectedBattle) !== null;
    const nextVisible = !bindingBar.hidden && hasTarget;
    if (nextVisible !== lastTargetInspectBtnVisible) {
      lastTargetInspectBtnVisible = nextVisible;
      targetInspectBtn.hidden = !nextVisible;
    }
    const nextActive = nextVisible && !targetPopover.hidden && isTargetInspectorOpen();
    if (nextActive !== lastTargetInspectBtnActive) {
      lastTargetInspectBtnActive = nextActive;
      targetInspectBtn.classList.toggle('nc-btn--active', nextActive);
      targetInspectBtn.setAttribute('aria-expanded', nextActive ? 'true' : 'false');
    }
  }

  function clearTargetInspectorHoverCloseTimer(): void {
    if (targetInspectorHoverCloseTimer !== null) {
      globalThis.clearTimeout(targetInspectorHoverCloseTimer);
      targetInspectorHoverCloseTimer = null;
    }
  }

  function closeTargetPopover(): void {
    clearTargetInspectorHoverCloseTimer();
    targetInspectorPinned = false;
    targetInspectorHovered = false;
    targetInspectorFocused = false;
    lastTargetMemoBattleRef = null;
    if (!targetPopover.hidden || lastTargetPopoverKey !== '') {
      lastTargetPopoverKey = '';
      targetPopover.hidden = true;
      root.classList.remove('nc-hud--target-open');
    }
    syncTargetInspectButtonState();
  }

  function buildTargetPopoverKey(
    unit: UnitView,
    battle: BattleView,
    intent: EnemyIntentView | null,
    atk: number | null,
    def: number | null,
    spd: number | null,
  ): string {
    const safeHp = safeInt(unit.hp, 0);
    const safeMaxHp = safeInt(unit.maxHp, 1);
    const safeShield = safeInt(unit.shield, 0);
    const safeWeak = safeInt(unit.weakness, 0);
    const intentSig = intent
      ? `${intent.actorUid}|${intent.label}|${intent.skillName ?? ''}|${intent.shortLabel ?? ''}|${intent.actsFirst === true ? 1 : 0}|${intent.remainingTurns ?? ''}|${intent.targetRow}|${intent.estimatedDamage}`
      : 'none';
    const statuses = Array.isArray(unit.statuses) ? unit.statuses : [];
    let statusSig = '';
    for (let i = 0; i < statuses.length; i += 1) {
      const st = statuses[i];
      if (st != null) {
        statusSig += `\u001e${st.id}\u001d${st.shortLabel}\u001d${st.stacks}\u001d${st.duration}\u001d${st.tone}`;
      }
    }
    const tel = unit.clanTelemetry;
    const telSig = tel
      ? `${tel.corrodeStacks}|${tel.corrodeDefShred}|${tel.corrodeEotDamage}|${tel.sealStacks}|${tel.sealSlow}|${tel.echoStacks}|${tel.pendingEcho}|${tel.emberStacks}|${tel.emberBonusPct}`
      : '';
    const affixes = Array.isArray(unit.affixes) ? unit.affixes : [];
    let affixSig = '';
    for (let i = 0; i < affixes.length; i += 1) {
      const a = affixes[i];
      if (a != null) {
        const safePol = getSafeAffixPolarity(a.polarity);
        const safeId = typeof a.id === 'string' ? a.id : '';
        const safeName = typeof a.name === 'string' ? a.name : '';
        const safeSum = typeof a.summary === 'string' ? a.summary : '';
        affixSig += `\u001e${safeId}\u001d${safePol}\u001d${safeName}\u001d${safeSum}`;
      }
    }
    const boss = unit.isBoss ? battle.bossStage : undefined;
    const bossThresholdsSig =
      boss != null && Array.isArray(boss.phaseThresholdsBp)
        ? boss.phaseThresholdsBp.join(',')
        : '';
    const bossSig = boss
      ? `${boss.phase}/${boss.maxPhases}|${boss.phaseTitle}|${bossThresholdsSig}|${boss.intentSummary ?? ''}|${
          boss.charge
            ? `${boss.charge.ultimateName}|${boss.charge.remainingTurns}|${boss.charge.targetSummary}|${boss.charge.interruptLabel}|${boss.charge.pierceShield === true ? 1 : 0}`
            : ''
        }`
      : '';
    const safeName =
      typeof unit.name === 'string' && unit.name.trim().length > 0 ? unit.name.trim() : '未知目标';
    return (
      `${unit.instanceId}\u001f${safeName}\u001f${unit.element}\u001f${unit.clan}\u001f${unit.row}\u001f${unit.isBoss ? 1 : 0}` +
      `\u001f${safeHp}/${safeMaxHp}+${safeShield}|w${safeWeak}|a${atk ?? ''}|d${def ?? ''}|s${spd ?? ''}` +
      `\u001f${intentSig}\u001f${statusSig}\u001f${telSig}\u001f${affixSig}\u001f${bossSig}`
    );
  }

  function syncTargetPopover(): void {
    if (
      bindingBar.hidden ||
      bindingBar.style.pointerEvents === 'none' ||
      !isTargetInspectorOpen()
    ) {
      closeTargetPopover();
      return;
    }
    const battle = currentInspectedBattle;
    const unit = resolveCurrentTargetFoe(battle);
    if (!battle || !unit) {
      closeTargetPopover();
      return;
    }
    if (
      !targetPopover.hidden &&
      lastTargetPopoverKey !== '' &&
      lastTargetMemoBattleRef === battle
    ) {
      syncTargetInspectButtonState();
      return;
    }

    const intent = resolveTargetIntent(unit, battle);
    const atk = readOptionalUnitCombatStat(unit, 'atk');
    const def = readOptionalUnitCombatStat(unit, 'def');
    const spd = resolveTargetSpd(unit, battle);
    const nextKey = buildTargetPopoverKey(unit, battle, intent, atk, def, spd);

    if (lastTargetPopoverKey !== nextKey) {
      lastTargetPopoverKey = nextKey;

      // 1. Header: Name + Element / Clan / Row / Boss badges
      const safeTargetName =
        typeof unit.name === 'string' && unit.name.trim().length > 0
          ? unit.name.trim()
          : '未知目标';
      targetPopTitle.textContent = safeTargetName;
      const headBadges: HTMLSpanElement[] = [];
      if (unit.isBoss) {
        headBadges.push(
          createEl('span', 'nc-skill-pop-badge nc-skill-pop-badge--cost', '✦ 镇守'),
        );
      }
      if (isValidElementId(unit.element)) {
        headBadges.push(
          createEl(
            'span',
            `nc-skill-pop-badge nc-skill-pop-badge--el nc-skill-pop-badge--el-${unit.element}`,
            `${ELEMENT_LABELS[unit.element]}行`,
          ),
        );
      }
      const clanName = getSafeClanFullLabel(unit.clan);
      if (clanName.length > 0) {
        headBadges.push(createEl('span', 'nc-skill-pop-badge', clanName));
      }
      headBadges.push(
        createEl(
          'span',
          unit.row === 'back' ? 'nc-skill-pop-badge nc-skill-pop-badge--back' : 'nc-skill-pop-badge',
          unit.row === 'back' ? '后排' : '前排',
        ),
      );
      targetPopBadges.replaceChildren(...headBadges);

      // 1b. Vitals & Combat Stats (only show stats present on UnitView/turnOrder; never fabricate)
      const safeHp = safeInt(unit.hp, 0);
      const safeMaxHp = safeInt(unit.maxHp, 1);
      const safeShield = safeInt(unit.shield, 0);
      const safeWeakness = safeInt(unit.weakness, 0);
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
      const intentChildren: HTMLElement[] = [];
      const intentHead = createEl('div', 'nc-target-pop-intent-head');
      const intentLabelEl = createEl('span', 'nc-target-pop-section-label', '本回合意图');
      intentHead.appendChild(intentLabelEl);

      if (intent !== null) {
        if (intent.actsFirst === true) {
          const firstBadge = createEl(
            'span',
            'nc-skill-pop-badge nc-skill-pop-badge--cost',
            '▲ 先手',
          );
          intentHead.appendChild(firstBadge);
        }
        const rawSkillName = typeof intent.skillName === 'string' ? intent.skillName.trim() : '';
        if (rawSkillName.length > 0) {
          intentHead.appendChild(createEl('span', 'nc-skill-pop-badge', `「${rawSkillName}」`));
        }
        if (
          typeof intent.remainingTurns === 'number' &&
          Number.isFinite(intent.remainingTurns) &&
          Math.floor(intent.remainingTurns) > 0
        ) {
          const remTurns = Math.floor(intent.remainingTurns);
          intentHead.appendChild(
            createEl(
              'span',
              'nc-skill-pop-badge nc-skill-pop-badge--cost nc-num',
              `蓄力余 ${remTurns} 回合`,
            ),
          );
        }
        intentChildren.push(intentHead);

        const rawIntentText =
          typeof intent.label === 'string' && intent.label.trim().length > 0
            ? intent.label.trim()
            : typeof intent.shortLabel === 'string' && intent.shortLabel.trim().length > 0
              ? intent.shortLabel.trim()
              : rawSkillName || '蓄势待发';
        const intentDesc = createEl('p', 'nc-target-pop-intent-text', rawIntentText);
        intentChildren.push(intentDesc);
      } else {
        intentChildren.push(intentHead);
        const bossFallback =
          unit.isBoss && typeof battle.bossStage?.intentSummary === 'string'
            ? battle.bossStage.intentSummary.trim()
            : '';
        const intentEmpty = createEl(
          'p',
          'nc-target-pop-intent-text nc-target-pop-intent-text--empty',
          bossFallback.length > 0 ? bossFallback : '暂无明确意图',
        );
        intentChildren.push(intentEmpty);
      }
      targetPopIntent.replaceChildren(...intentChildren);

      // 3. Statuses section
      const statusSectionChildren: HTMLElement[] = [];
      const statusHeading = createEl('span', 'nc-target-pop-section-label', '当前状态');
      statusSectionChildren.push(statusHeading);

      const validStatuses = (Array.isArray(unit.statuses) ? unit.statuses : []).filter(
        (st) =>
          st != null &&
          typeof st.shortLabel === 'string' &&
          st.shortLabel.trim().length > 0 &&
          Number.isFinite(st.stacks) &&
          Math.floor(st.stacks) > 0,
      );
      const statusList = createEl('div', 'nc-target-pop-status-list');
      if (validStatuses.length === 0) {
        const emptyStatus = createEl('span', 'nc-target-pop-empty', '无异常状态');
        statusList.appendChild(emptyStatus);
      } else {
        for (let i = 0; i < validStatuses.length; i += 1) {
          const st = validStatuses[i]!;
          const shortLbl = st.shortLabel.trim();
          const fullName = Object.prototype.hasOwnProperty.call(TARGET_STATUS_FULL_NAMES, st.id)
            ? TARGET_STATUS_FULL_NAMES[st.id]!
            : shortLbl;
          const displayName =
            fullName !== shortLbl && !fullName.includes(shortLbl)
              ? `${fullName}（${shortLbl}）`
              : fullName;
          const stacks = Math.floor(st.stacks);
          const dur = Number.isFinite(st.duration) ? Math.floor(st.duration) : 0;
          const durText = dur > 0 ? ` · 余 ${dur} 回合` : '';
          const tone = getSafeStatusTone(st.tone);
          const chip = createEl(
            'span',
            `nc-status-badge nc-status-badge--${tone} nc-target-pop-status-item nc-num`,
            `${displayName}×${stacks}${durText}`,
          );
          statusList.appendChild(chip);
        }
      }
      statusSectionChildren.push(statusList);
      targetPopStatuses.replaceChildren(...statusSectionChildren);

      // 4a. Clan telemetry section (only if any active telemetry values > 0)
      const tel = unit.clanTelemetry;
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
      } else if (!targetPopClan.hidden || targetPopClan.children.length > 0) {
        targetPopClan.hidden = true;
        targetPopClan.replaceChildren();
      }

      // 4b. Affixes section (defensive Array.isArray + null/string/polarity normalization)
      const rawAffixes = Array.isArray(unit.affixes) ? unit.affixes : [];
      const affixRows: HTMLDivElement[] = [];
      for (let i = 0; i < rawAffixes.length; i += 1) {
        const a = rawAffixes[i];
        if (a == null) {
          continue;
        }
        const safeName = typeof a.name === 'string' ? a.name.trim() : '';
        const safeSummary = typeof a.summary === 'string' ? a.summary.trim() : '';
        if (safeName.length === 0 && safeSummary.length === 0) {
          continue;
        }
        const safePolarity = getSafeAffixPolarity(a.polarity);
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
      } else if (!targetPopAffixes.hidden || targetPopAffixes.children.length > 0) {
        targetPopAffixes.hidden = true;
        targetPopAffixes.replaceChildren();
      }

      // 4c. Boss stage section (only when locked target is Boss and battle.bossStage is present)
      const bossStage = unit.isBoss ? battle.bossStage : undefined;
      if (bossStage != null) {
        targetPopBoss.hidden = false;
        const bossChildren: HTMLElement[] = [];
        const safePhase = safeInt(bossStage.phase, 1);
        const safeMaxPhases = safeInt(bossStage.maxPhases, 1, 2);
        const phaseTitle =
          typeof bossStage.phaseTitle === 'string' && bossStage.phaseTitle.trim().length > 0
            ? ` · ${bossStage.phaseTitle.trim()}`
            : '';
        bossChildren.push(
          createEl(
            'div',
            'nc-target-pop-boss-phase',
            `✦ 镇守阶段 P${safePhase}/${safeMaxPhases}${phaseTitle}`,
          ),
        );

        if (
          safePhase < safeMaxPhases &&
          Array.isArray(bossStage.phaseThresholdsBp) &&
          bossStage.phaseThresholdsBp.length > 0
        ) {
          const thresholds = bossStage.phaseThresholdsBp
            .slice(Math.max(0, safePhase - 1))
            .filter((bp): bp is number => typeof bp === 'number' && Number.isFinite(bp) && bp > 0)
            .map((bp) => `${Math.round(bp / 100)}%`);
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

        const charge = bossStage.charge;
        if (charge != null) {
          const rem = safeInt(charge.remainingTurns, 0);
          const ultName =
            typeof charge.ultimateName === 'string' && charge.ultimateName.trim().length > 0
              ? charge.ultimateName.trim()
              : '镇守绝技';
          const targetSum =
            typeof charge.targetSummary === 'string' && charge.targetSummary.trim().length > 0
              ? ` · 目标 ${charge.targetSummary.trim()}`
              : '';
          const pierceTag = charge.pierceShield === true ? '（穿盾）' : '';
          bossChildren.push(
            createEl(
              'div',
              'nc-target-pop-boss-charge',
              `蓄力绝技「${ultName}」· 余 ${rem} 回合${targetSum}${pierceTag}`,
            ),
          );

          const rawInterrupt =
            typeof charge.interruptLabel === 'string' ? charge.interruptLabel.trim() : '';
          if (rawInterrupt.length > 0) {
            bossChildren.push(
              createEl('div', 'nc-target-pop-boss-interrupt', `破招要点：${rawInterrupt}`),
            );
          }
        }
        targetPopBoss.replaceChildren(...bossChildren);
      } else if (!targetPopBoss.hidden || targetPopBoss.children.length > 0) {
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
    if (targetPopover.hidden) {
      targetPopover.hidden = false;
      root.classList.add('nc-hud--target-open');
    }
    lastTargetMemoBattleRef = battle;
    syncTargetInspectButtonState();
  }

  function closeSkillPopover(): void {
    inspectedSkillSlot = null;
    inspectedSkillPinned = false;
    syncInspectedSkillHighlight(null);
    if (!skillPopover.hidden || lastSkillPopoverKey !== '') {
      lastSkillPopoverKey = '';
      skillPopover.hidden = true;
      skillPopover.classList.remove('nc-skill-popover--has-impact');
      skillPopover.classList.remove('nc-skill-popover--blocked');
      skillPopover.classList.remove('nc-skill-popover--impact-compact');
      skillPopImpact.hidden = true;
      root.classList.remove('nc-hud--skill-open');
    }
    syncSkillInspectButtonState();
  }

  function syncSkillPopover(): void {
    if (bindingBar.hidden || battleActions.hidden || inspectedSkillSlot === null) {
      closeSkillPopover();
      return;
    }
    const sk = currentActiveSkills[inspectedSkillSlot];
    if (!sk) {
      closeSkillPopover();
      return;
    }
    const inspectableCount = countInspectableActiveSkills();
    const impact = sk.impactPreview;
    const skillEl = SKILL_ELEMENT_BY_ID.get(sk.id);
    const isCrossEl =
      skillEl !== undefined &&
      SKILL_IS_OFFENSIVE_BY_ID.get(sk.id) === true &&
      currentActiveAllyElement !== null &&
      skillEl !== currentActiveAllyElement;
    const interruptsBossCharge = sk.interruptsBossCharge === true;
    const rawInterruptReason =
      interruptsBossCharge && typeof sk.interruptReason === 'string'
        ? sk.interruptReason.trim()
        : '';
    const nextPopKey =
      `${sk.id}|${sk.keyHint}|${sk.name}|${skillEl ?? ''}|${isCrossEl ? 1 : 0}|${currentActiveAllyElement ?? ''}|${sk.rowTarget ?? ''}|${sk.costTag ?? ''}|${sk.castable === false ? 0 : 1}|${sk.blockedReason ?? ''}|${sk.description ?? ''}|${interruptsBossCharge ? 1 : 0}|${rawInterruptReason}|${currentBattleLivingFoeCount >= 2 ? 2 : 1}|${inspectableCount > 1 ? 1 : 0}|` +
      `${impact?.targetSummary ?? ''}|${impact?.matchupTag ?? ''}|${impact?.matchupTone ?? ''}|${impact?.effectSummary ?? ''}`;
    if (lastSkillPopoverKey !== nextPopKey) {
      lastSkillPopoverKey = nextPopKey;
      skillPopTitle.textContent = `[${sk.keyHint}] ${sk.name}`;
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
      const hasCostTag = Boolean(sk.costTag && sk.costTag.trim().length > 0);
      if (sk.rowTarget === 'back') {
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
      if (hasCostTag && sk.costTag) {
        skillPopBadges.appendChild(
          createEl('span', 'nc-skill-pop-badge nc-skill-pop-badge--cost nc-num', sk.costTag),
        );
      }
      if (inspectableCount > 1) {
        const inspectKeyBadge = createEl('span', 'nc-skill-pop-badge nc-num', '[I] 切招');
        inspectKeyBadge.title = '按 [I] 切换招式预览，按 [Esc] 关闭';
        skillPopBadges.appendChild(inspectKeyBadge);
      }
      const isBlockedSkill =
        sk.castable === false &&
        sk.blockedReason !== undefined &&
        sk.blockedReason !== null &&
        sk.blockedReason.trim().length > 0;
      skillPopover.classList.toggle('nc-skill-popover--blocked', isBlockedSkill);
      if (isBlockedSkill && sk.blockedReason) {
        const statusText = `✕ 当前不可施放：${sk.blockedReason.trim()}`;
        skillPopStatus.hidden = false;
        skillPopStatus.textContent = statusText;
        skillPopStatus.title = statusText;
      } else {
        skillPopStatus.hidden = true;
        skillPopStatus.textContent = '';
        skillPopStatus.title = '';
      }
      if (impact !== undefined) {
        skillPopover.classList.add('nc-skill-popover--has-impact');
        skillPopImpact.hidden = false;
        skillPopImpactTarget.textContent = impact.targetSummary;
        const rawMatchup = impact.matchupTag?.trim() ?? '';
        const impactTextLen =
          `${impact.targetSummary}${rawMatchup}${impact.effectSummary}`.replace(/\s+/g, '').length;
        const impactCompact = impactTextLen <= 26;
        skillPopover.classList.toggle('nc-skill-popover--impact-compact', impactCompact);
        if (rawMatchup.length > 0) {
          const matchupGlyph =
            impact.matchupTone === 'advantage'
              ? '▲'
              : impact.matchupTone === 'disadvantage'
                ? '▼'
                : '◆';
          skillPopImpactMatchup.hidden = false;
          skillPopImpactMatchup.className = `nc-skill-impact-matchup nc-skill-impact-matchup--${impact.matchupTone}`;
          skillPopImpactMatchup.textContent = `${matchupGlyph} ${rawMatchup}`;
        } else {
          skillPopImpactMatchup.hidden = true;
          skillPopImpactMatchup.className = 'nc-skill-impact-matchup';
          skillPopImpactMatchup.textContent = '';
        }
        skillPopImpactEffect.textContent = impact.effectSummary;
        skillPopImpactEffect.title = impact.effectSummary;
      } else {
        skillPopover.classList.remove('nc-skill-popover--has-impact');
        skillPopover.classList.remove('nc-skill-popover--impact-compact');
        skillPopImpact.hidden = true;
        skillPopImpactTarget.textContent = '';
        skillPopImpactMatchup.hidden = true;
        skillPopImpactMatchup.className = 'nc-skill-impact-matchup';
        skillPopImpactMatchup.textContent = '';
        skillPopImpactEffect.textContent = '';
        skillPopImpactEffect.title = '';
      }
      const desc = sk.description?.trim() ?? '';
      skillPopDesc.textContent =
        desc.length > 0
          ? desc
          : sk.rowTarget === 'back'
            ? '默认越过前锋直击后排敌兽；按 [Tab] 或点击敌兽可手动指定目标。'
            : '施放当前主战夜兽的主动技。';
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
      root.classList.add('nc-hud--skill-open');
    }
    syncInspectedSkillHighlight(inspectedSkillSlot);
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
      battleLogBtn.classList.toggle('nc-btn--active', nextActive);
      battleLogBtn.setAttribute('aria-expanded', nextActive ? 'true' : 'false');
    }
  }

  function resetBattleLogCache(): void {
    const hadState =
      battleLogEntries.length > 0 ||
      battleLogSeenIds.size > 0 ||
      battleLogFoeIds.size > 0 ||
      battleLogAllyIds.size > 0 ||
      lastLoggedBattleTurn !== null ||
      lastBattleLogDrawerKey !== '';
    battleLogEntries.length = 0;
    battleLogSeenIds.clear();
    battleLogFoeIds.clear();
    battleLogAllyIds.clear();
    lastLoggedBattleTurn = null;
    lastLoggedBattleRef = null;
    if (hadState) {
      battleLogVersion += 1;
    }
    if (lastBattleLogDrawerKey !== '') {
      lastBattleLogDrawerKey = '';
      if (battleLogBody.children.length > 0) {
        battleLogBody.replaceChildren();
      }
    }
  }

  function closeBattleLogDrawer(): void {
    battleLogOpen = false;
    if (!battleLogDrawer.hidden) {
      battleLogDrawer.hidden = true;
      root.classList.remove('nc-hud--log-open');
    }
    syncBattleLogButtonState();
  }

  function collectBattleLogEvents(battle: BattleView): void {
    if (battle === lastLoggedBattleRef) {
      return;
    }
    const safeTurn = safeInt(battle.turn, 1);
    if (lastLoggedBattleTurn !== null && safeTurn < lastLoggedBattleTurn) {
      resetBattleLogCache();
    }

    const currentFoeIds: string[] = [];
    if (Array.isArray(battle.foes)) {
      for (let i = 0; i < battle.foes.length; i += 1) {
        const foe = battle.foes[i];
        if (foe != null && typeof foe.instanceId === 'string') {
          const id = foe.instanceId.trim();
          if (id.length > 0) {
            currentFoeIds.push(id);
          }
        }
      }
    }
    const currentAllyIds: string[] = [];
    if (Array.isArray(battle.allies)) {
      for (let i = 0; i < battle.allies.length; i += 1) {
        const ally = battle.allies[i];
        if (ally != null && typeof ally.instanceId === 'string') {
          const id = ally.instanceId.trim();
          if (id.length > 0) {
            currentAllyIds.push(id);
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
    } else if (
      currentAllyIds.length > 0 &&
      battleLogAllyIds.size > 0 &&
      !currentAllyIds.some((id) => battleLogAllyIds.has(id))
    ) {
      resetBattleLogCache();
    }

    lastLoggedBattleTurn = safeTurn;
    lastLoggedBattleRef = battle;
    for (let i = 0; i < currentFoeIds.length; i += 1) {
      battleLogFoeIds.add(currentFoeIds[i]!);
    }
    for (let i = 0; i < currentAllyIds.length; i += 1) {
      battleLogAllyIds.add(currentAllyIds[i]!);
    }

    const logEvents = Array.isArray(battle.combatLogEvents)
      ? battle.combatLogEvents
      : battle.recentEvents;
    if (!Array.isArray(logEvents)) {
      return;
    }

    let added = false;
    for (let i = 0; i < logEvents.length; i += 1) {
      const ev = logEvents[i];
      if (ev == null || typeof ev !== 'object') {
        continue;
      }
      const rawId = typeof ev.id === 'string' ? ev.id.trim() : '';
      if (rawId.length === 0 || battleLogSeenIds.has(rawId)) {
        continue;
      }
      battleLogSeenIds.add(rawId);

      const rawLabel = typeof ev.label === 'string' ? ev.label.trim() : '';
      let safeLabel =
        rawLabel.length > 0 ? rawLabel : formatBattleLogFallbackLabel(ev.kind, ev.value);
      if (
        ev.kind === 'bind_attempt' &&
        safeLabel === '结契' &&
        typeof ev.value === 'number' &&
        Number.isFinite(ev.value)
      ) {
        safeLabel = `结契 ${clampPct(safeInt(ev.value, 0))}%`;
      }

      const badge = resolveBattleLogBadge(ev.kind, ev.effectiveness, safeLabel);
      const text = formatBattleLogEntryText(battle, ev, safeLabel);
      const entryTurn =
        typeof ev.turn === 'number' && Number.isFinite(ev.turn)
          ? safeInt(ev.turn, 1, safeTurn)
          : safeTurn;
      battleLogEntries.push({
        id: rawId,
        turn: entryTurn,
        badgeTag: badge.tag,
        badgeTone: badge.tone,
        text,
      });
      added = true;
    }

    if (battleLogEntries.length > BATTLE_LOG_MAX_ENTRIES) {
      battleLogEntries.splice(0, battleLogEntries.length - BATTLE_LOG_MAX_ENTRIES);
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

    const nextKey = String(battleLogVersion);
    if (lastBattleLogDrawerKey !== nextKey) {
      lastBattleLogDrawerKey = nextKey;
      battleLogCount.textContent =
        battleLogEntries.length > 0
          ? `最近 ${battleLogEntries.length}/${BATTLE_LOG_MAX_ENTRIES} 条 · [Esc] 关闭`
          : `0/${BATTLE_LOG_MAX_ENTRIES} 条 · [Esc] 关闭`;

      if (battleLogEntries.length === 0) {
        battleLogBody.replaceChildren(
          createEl('div', 'nc-battle-log-empty', BATTLE_LOG_EMPTY_TEXT),
        );
      } else {
        const turnOrder: number[] = [];
        const entriesByTurn = new Map<number, BattleLogEntry[]>();
        for (let i = 0; i < battleLogEntries.length; i += 1) {
          const entry = battleLogEntries[i]!;
          let bucket = entriesByTurn.get(entry.turn);
          if (!bucket) {
            bucket = [];
            entriesByTurn.set(entry.turn, bucket);
            turnOrder.push(entry.turn);
          }
          bucket.push(entry);
        }

        const groupNodes: HTMLElement[] = [];
        for (let t = turnOrder.length - 1; t >= 0; t -= 1) {
          const turnNum = turnOrder[t]!;
          const bucket = entriesByTurn.get(turnNum);
          if (!bucket || bucket.length === 0) {
            continue;
          }
          const groupEl = createEl('section', 'nc-battle-log-group');
          groupEl.dataset.turn = String(turnNum);
          groupEl.appendChild(createEl('div', 'nc-battle-log-turn nc-num', `第 ${turnNum} 回合`));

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
      root.classList.add('nc-hud--log-open');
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
      syncBattleLogDrawer();
    } else {
      closeBattleLogDrawer();
    }
  }

  function clearPactPopoverHoverCloseTimer(): void {
    if (pactPopoverHoverCloseTimer !== null) {
      globalThis.clearTimeout(pactPopoverHoverCloseTimer);
      pactPopoverHoverCloseTimer = null;
    }
  }

  function isPactPopoverOpen(): boolean {
    return pactPopoverHovered || pactPopoverFocused;
  }

  function canShowPactPopover(): boolean {
    return (
      lastIsBattlePhase &&
      currentBattleHudAlpha >= 1 &&
      !bindingBar.hidden &&
      bindingBar.style.pointerEvents !== 'none' &&
      currentInspectedBattle !== null &&
      currentInspectedBattle.binding !== null
    );
  }

  function closePactPopover(): void {
    clearPactPopoverHoverCloseTimer();
    pactPopoverHovered = false;
    pactPopoverFocused = false;
    lastPactMemoBindingRef = null;
    if (!pactPopover.hidden || lastPactPopoverKey !== '') {
      lastPactPopoverKey = '';
      pactPopover.hidden = true;
      pactPopBody.replaceChildren();
      root.classList.remove('nc-hud--pact-open');
    }
  }

  function syncPactPopover(): void {
    if (!isPactPopoverOpen() || !canShowPactPopover()) {
      closePactPopover();
      return;
    }
    const battle = currentInspectedBattle;
    const binding = battle?.binding ?? null;
    if (binding === null) {
      closePactPopover();
      return;
    }
    const battleEnrage = battle?.enemyEnrageStacks;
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

    const safeTargetName =
      typeof binding.targetName === 'string' && binding.targetName.trim().length > 0
        ? binding.targetName.trim()
        : '未知目标';
    const chance = clampPct(safeInt(binding.chancePct, 0));
    const hasRem =
      binding.attemptsRemaining !== undefined &&
      Number.isFinite(binding.attemptsRemaining);
    const hasMax =
      binding.maxAttempts !== undefined &&
      Number.isFinite(binding.maxAttempts) &&
      binding.maxAttempts > 0;
    const safeRem = hasRem ? safeInt(binding.attemptsRemaining, 0) : null;
    const safeMax = hasRem && hasMax ? safeInt(binding.maxAttempts, 1) : null;
    const attemptsExhausted = safeRem !== null && safeRem <= 0;
    const conditionMet = binding.conditionMet === true;
    const canPactNow = lastPactActiveAllyAlive && conditionMet && !attemptsExhausted;

    const rawCondLabel =
      typeof binding.bondConditionLabel === 'string' ? binding.bondConditionLabel.trim() : '';
    const rawCondProgress =
      typeof binding.bondConditionProgress === 'string' ? binding.bondConditionProgress.trim() : '';
    const progressSuffix = rawCondProgress.length > 0 ? `（${rawCondProgress}）` : '';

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

    const breakdown = binding.breakdown;
    const basePct =
      breakdown != null &&
      typeof breakdown.basePct === 'number' &&
      Number.isFinite(breakdown.basePct)
        ? safeInt(breakdown.basePct, 0)
        : null;
    const weakBonus =
      breakdown != null &&
      typeof breakdown.weaknessBonusPct === 'number' &&
      Number.isFinite(breakdown.weaknessBonusPct)
        ? safeSignedInt(breakdown.weaknessBonusPct, 0)
        : 0;
    const sameClanCount =
      breakdown != null &&
      typeof breakdown.sameClanCount === 'number' &&
      Number.isFinite(breakdown.sameClanCount)
        ? safeInt(breakdown.sameClanCount, 0)
        : 0;
    const sameClanBonus =
      breakdown != null &&
      typeof breakdown.sameClanBonusPct === 'number' &&
      Number.isFinite(breakdown.sameClanBonusPct)
        ? safeSignedInt(breakdown.sameClanBonusPct, 0)
        : 0;
    const hostilityPenalty =
      breakdown != null &&
      typeof breakdown.hostilityPenaltyPct === 'number' &&
      Number.isFinite(breakdown.hostilityPenaltyPct)
        ? Math.abs(safeSignedInt(breakdown.hostilityPenaltyPct, 0))
        : 0;
    const safeFloorH =
      breakdown != null &&
      typeof breakdown.floorHostility === 'number' &&
      Number.isFinite(breakdown.floorHostility)
        ? safeInt(breakdown.floorHostility, 0)
        : null;
    const safeTargetH =
      breakdown != null &&
      typeof breakdown.targetHostility === 'number' &&
      Number.isFinite(breakdown.targetHostility)
        ? safeInt(breakdown.targetHostility, 0)
        : null;
    const rawEnrage = battleEnrage ?? binding.enrageStacks;
    const safeEnrage =
      typeof rawEnrage === 'number' && Number.isFinite(rawEnrage)
        ? safeInt(rawEnrage, 0)
        : 0;
    const bonusPct =
      breakdown != null &&
      typeof breakdown.relicAffixBonusPct === 'number' &&
      Number.isFinite(breakdown.relicAffixBonusPct)
        ? safeSignedInt(breakdown.relicAffixBonusPct, 0)
        : 0;
    const bonusDetails: string[] = [];
    if (breakdown != null && Array.isArray(breakdown.relicAffixBonusDetails)) {
      for (let i = 0; i < breakdown.relicAffixBonusDetails.length; i += 1) {
        const d = breakdown.relicAffixBonusDetails[i];
        if (typeof d === 'string') {
          const trimmed = d.trim();
          if (trimmed.length > 0) {
            bonusDetails.push(trimmed);
          }
        }
      }
    }
    const rawHint =
      typeof binding.pactSetupHint === 'string' ? binding.pactSetupHint.trim() : '';
    const showShiftPNote = lastPactHasInteractiveActions && lastPactIsPartyFull && canPactNow;

    const hasBreakdown = breakdown != null;
    const nextKey =
      `${safeTargetName}\u0000${chance}\u0000${safeRem ?? ''}/${safeMax ?? ''}\u0000${statusLocked ? 1 : 0}\u0000${statusText}\u0000` +
      `${hasBreakdown ? 1 : 0}|${basePct ?? ''}|${weakBonus}|${sameClanCount}|${sameClanBonus}|${hostilityPenalty}|${safeTargetH ?? ''}|${safeFloorH ?? ''}|${safeEnrage}|${bonusPct}\u0000` +
      `${bonusDetails.join('|')}\u0000${rawHint}\u0000${showShiftPNote ? 1 : 0}`;

    if (lastPactPopoverKey !== nextKey) {
      lastPactPopoverKey = nextKey;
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
          factorsWrap.appendChild(
            createEl(
              'span',
              bonusPct > 0 ? 'nc-pact-pop-chip nc-pact-pop-chip--pos' : 'nc-pact-pop-chip nc-pact-pop-chip--neg',
              `契修 ${signedBonus}%`,
            ),
          );
        }
        bodyNodes.push(factorsWrap);
      }

      const detailParts: string[] = [];
      if (safeTargetH !== null && safeFloorH !== null) {
        detailParts.push(`敌意来源：单体 ${safeTargetH} + 本层 ${safeFloorH}`);
      } else if (safeTargetH !== null) {
        detailParts.push(`敌意来源：单体 ${safeTargetH}`);
      } else if (safeFloorH !== null) {
        detailParts.push(`敌意来源：本层 ${safeFloorH}`);
      }
      if (safeEnrage > 0) {
        detailParts.push(`激怒×${safeEnrage}`);
      }
      if (bonusDetails.length > 0) {
        detailParts.push(`修正明细：${bonusDetails.join('、')}`);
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

    if (pactPopover.hidden) {
      pactPopover.hidden = false;
      root.classList.add('nc-hud--pact-open');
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
  const partyAffixPopCount = createEl('span', 'nc-party-affix-pop-count nc-num', '');
  partyAffixPopHead.appendChild(partyAffixPopTitle);
  partyAffixPopHead.appendChild(partyAffixPopCount);
  const partyAffixPopList = createEl('div', 'nc-party-affix-pop-list');
  partyAffixPopover.appendChild(partyAffixPopHead);
  partyAffixPopover.appendChild(partyAffixPopList);
  partyStrip.appendChild(partyAffixPopover);

  const partySlots: PartySlotRefs[] = [];
  for (let i = 0; i < PARTY_SLOT_COUNT; i++) {
    const slot = buildPartySlot(i, (idx) => {
      slot.button.blur();
      handlers?.onSelectPartySlot?.(idx);
    });
    partySlots.push(slot);
    partyStrip.appendChild(slot.wrap);
  }

  function closePartyAffixPopover(): void {
    inspectedPartySlot = null;
    lastPartyAffixMemoSlot = null;
    lastPartyAffixMemoUnitRef = null;
    if (!partyAffixPopover.hidden || lastPartyAffixPopoverKey !== '') {
      lastPartyAffixPopoverKey = '';
      partyAffixPopover.hidden = true;
      partyAffixPopList.replaceChildren();
      root.classList.remove('nc-hud--party-affix-open');
    }
  }

  function syncPartyAffixPopover(): void {
    if (inspectedPartySlot === null) {
      closePartyAffixPopover();
      return;
    }
    const unit = lastPartyUnits[inspectedPartySlot];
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
      return;
    }
    const safeAffixes = getSafeUnitAffixes(unit.affixes);
    const isFainted = safeInt(unit.hp, 0) <= 0;
    const showBattleTactical =
      lastIsPartyBattlePhase && alphaReady && !isFainted;

    const switchRow =
      showBattleTactical &&
      !unit.isActive &&
      unit.switchForecast != null &&
      typeof unit.switchForecast === 'object'
        ? buildPartySwitchForecastRow(unit.switchForecast)
        : null;
    const eotRow =
      showBattleTactical &&
      unit.eotWarning != null &&
      typeof unit.eotWarning === 'object'
        ? buildPartyEotWarningRow(unit.eotWarning)
        : null;

    const hasSwitchForecast = switchRow !== null;
    const hasEotWarning = eotRow !== null;
    const hasTacticalRows = hasSwitchForecast || hasEotWarning;

    if (safeAffixes.length === 0 && !hasTacticalRows) {
      closePartyAffixPopover();
      return;
    }

    const safeUnitId = typeof unit.instanceId === 'string' ? unit.instanceId : '';
    const safeUnitName =
      typeof unit.name === 'string' && unit.name.trim().length > 0
        ? unit.name.trim()
        : `夜兽 ${inspectedPartySlot + 1}`;
    const nextPopKey =
      `${inspectedPartySlot}\u0000${safeUnitId}\u0000${safeUnitName}\u0000${isFainted ? 1 : 0}\u0000${unit.isActive ? 1 : 0}\u0000${lastIsPartyBattlePhase ? 1 : 0}\u0000${currentBattleHudAlpha >= 1 ? 1 : 0}\u0000` +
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
        partyAffixPopCount.textContent = '换阵 · 回合末预警';
      } else {
        partyAffixPopCount.textContent = hasSwitchForecast ? '换阵预判' : '回合末预警';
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
        const desc = createEl('span', 'nc-party-affix-pop-desc', a.summary.trim() || a.name);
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
      root.classList.add('nc-hud--party-affix-open');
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
  relicHeader.appendChild(relicTitle);
  relicHeader.appendChild(relicDownsideBadge);
  relicHeader.appendChild(relicCount);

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

  const popFoot = createEl('div', 'nc-relic-pop-foot nc-num');
  const popChargeInfo = createEl('span');
  const popStateInfo = createEl('span');
  popFoot.appendChild(popChargeInfo);
  popFoot.appendChild(popStateInfo);

  relicPopover.appendChild(popHead);
  relicPopover.appendChild(popUpsideRow);
  relicPopover.appendChild(popDownsideRow);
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
    const relic = activeId ? currentRelics.find((r) => r.id === activeId) : undefined;
    const synergy =
      relic === undefined && activeSynTag !== null
        ? currentActiveSynergies.find((b) => b.tag === activeSynTag)
        : undefined;
    const showDownside = relic === undefined && synergy === undefined && activeDownside;
    const prevSelectedId = lastRenderedRelicPopoverId;
    const nextSelectedId = relic?.id ?? null;
    const prevSelectedSyn = lastRenderedSynergyPopoverTag;
    const nextSelectedSyn = synergy?.tag ?? null;

    if (prevSelectedId !== null && prevSelectedId !== nextSelectedId) {
      const prevBtn = relicButtonById.get(prevSelectedId);
      if (prevBtn) {
        prevBtn.classList.remove('nc-relic-slot--selected');
        prevBtn.setAttribute('aria-expanded', 'false');
      }
    }
    if (nextSelectedId !== null && prevSelectedId !== nextSelectedId) {
      const nextBtn = relicButtonById.get(nextSelectedId);
      if (nextBtn) {
        nextBtn.classList.add('nc-relic-slot--selected');
        nextBtn.setAttribute('aria-expanded', 'true');
      }
    }

    if (prevSelectedSyn !== null && prevSelectedSyn !== nextSelectedSyn) {
      const prevSynBtn = synergyButtonByTag.get(prevSelectedSyn);
      if (prevSynBtn) {
        prevSynBtn.classList.remove('nc-synergy-pill--selected');
        prevSynBtn.setAttribute('aria-expanded', 'false');
      }
    }
    if (nextSelectedSyn !== null && prevSelectedSyn !== nextSelectedSyn) {
      const nextSynBtn = synergyButtonByTag.get(nextSelectedSyn);
      if (nextSynBtn) {
        nextSynBtn.classList.add('nc-synergy-pill--selected');
        nextSynBtn.setAttribute('aria-expanded', 'true');
      }
    }

    if (lastRenderedDownsideLedger !== showDownside) {
      relicDownsideBadge.classList.toggle('nc-relic-downside-badge--selected', showDownside);
      relicDownsideBadge.setAttribute('aria-expanded', showDownside ? 'true' : 'false');
    }

    const nextContentKey = relic
      ? `relic:${relic.id}|${lastRelicSignature}`
      : synergy
        ? `synergy:${synergy.tag}|${lastRelicSynergySignature}`
        : showDownside
          ? `downside:${lastRelicDownsideKey}`
          : '';
    if (
      nextContentKey !== '' &&
      nextContentKey === lastRenderedRelicPopoverContentKey &&
      !relicPopover.hidden
    ) {
      return;
    }

    if (relic) {
      popName.textContent = relic.name;
      popCat.textContent = getSafeRelicCategoryLabel(relic.category);
      popUpsideRow.hidden = false;
      popUpsideTag.textContent = '▲ 增益';
      popUpsideDesc.textContent = relic.upside;
      popDownsideTag.textContent = '▼ 代价';
      popDownsideDesc.textContent = relic.downside;
      const safeCharges = relic.charges === null ? null : safeInt(relic.charges, 0);
      const isDepleted = !relic.active || (safeCharges !== null && safeCharges <= 0);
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
      root.classList.add('nc-hud--relic-open');
      lastRenderedRelicPopoverId = relic.id;
      lastRenderedSynergyPopoverTag = null;
      lastRenderedDownsideLedger = false;
      lastRenderedRelicPopoverContentKey = nextContentKey;
      return;
    }

    if (synergy) {
      const isTier2 = synergy.tier === 2;
      const safeCount = safeInt(synergy.count, isTier2 ? 3 : 2);
      popName.textContent = `${isTier2 ? '❖ ' : '✦ '}${synergy.label}共鸣（${safeCount}件）`;
      popCat.textContent = isTier2 ? '3件 · 极鸣' : '2件 · 共鸣';
      popUpsideRow.hidden = false;
      popUpsideTag.textContent = '▲ 生效加成';
      popUpsideDesc.textContent =
        typeof synergy.activeBonusSummary === 'string' && synergy.activeBonusSummary.trim().length > 0
          ? synergy.activeBonusSummary.trim()
          : synergy.tooltip;
      popDownsideTag.textContent = isTier2 ? '✦ 满阶' : '◇ 下阶';
      popDownsideDesc.textContent =
        !isTier2 && typeof synergy.nextBonusSummary === 'string' && synergy.nextBonusSummary.trim().length > 0
          ? `再携 1 件升格极鸣：${synergy.nextBonusSummary.trim()}`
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
      root.classList.add('nc-hud--relic-open');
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
      popDownsideTag.textContent = '▼ 累计代价';
      popDownsideDesc.textContent = currentActiveDownsides
        .map((r) => `「${r.name}」${r.downside.trim()}`)
        .join('；');
      popChargeInfo.textContent = `已生效双刃遗物：${count} 件`;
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
      root.classList.add('nc-hud--relic-open');
      lastRenderedRelicPopoverId = null;
      lastRenderedSynergyPopoverTag = null;
      lastRenderedDownsideLedger = true;
      lastRenderedRelicPopoverContentKey = nextContentKey;
      return;
    }

    popUpsideRow.hidden = false;
    relicPopover.hidden = true;
    root.classList.remove('nc-hud--relic-open');
    lastRenderedRelicPopoverId = null;
    lastRenderedSynergyPopoverTag = null;
    lastRenderedDownsideLedger = false;
    lastRenderedRelicPopoverContentKey = '';
  }

  function computeRelicSignature(relics: readonly RelicView[], dpr = getHiDpiRatio()): string {
    if (relics.length === 0) return 'empty';
    let sig = `${relics.length}@${dpr}`;
    for (const r of relics) {
      let tagSig = '';
      if (Array.isArray(r.synergyTags) && r.synergyTags.length > 0) {
        for (let i = 0; i < r.synergyTags.length; i += 1) {
          const t = r.synergyTags[i];
          if (t !== undefined) {
            tagSig += `,${t.tag}:${t.label}`;
          }
        }
      }
      sig += `|${r.id}:${r.category}:${r.charges ?? 'p'}:${r.active ? '1' : '0'}:${r.name}:${r.upside}:${r.downside}:${tagSig}`;
    }
    return sig;
  }

  function syncSynergyStripOverflow(): void {
    if (currentActiveSynergies.length === 0) {
      if (lastSynergyStripOverflow) {
        lastSynergyStripOverflow = false;
        synergyStrip.classList.toggle('nc-synergy-strip--overflow', false);
      }
      return;
    }
    const clientW = typeof synergyStrip.clientWidth === 'number' ? synergyStrip.clientWidth : 0;
    const scrollW = typeof synergyStrip.scrollWidth === 'number' ? synergyStrip.scrollWidth : 0;
    const scrollL = typeof synergyStrip.scrollLeft === 'number' ? synergyStrip.scrollLeft : 0;
    const isHeadlessUnmeasured = clientW === 0 && scrollW === 0;
    const hasRightOverflow = isHeadlessUnmeasured
      ? currentActiveSynergies.length >= 5
      : scrollW - clientW - scrollL > 2;
    if (lastSynergyStripOverflow !== hasRightOverflow) {
      lastSynergyStripOverflow = hasRightOverflow;
      synergyStrip.classList.toggle('nc-synergy-strip--overflow', hasRightOverflow);
    }
  }

  function renderRelicSynergies(synergies: readonly RelicSynergyBadgeView[] | undefined): void {
    const active: RelicSynergyBadgeView[] = [];
    if (Array.isArray(synergies)) {
      for (let i = 0; i < synergies.length; i += 1) {
        const badge = synergies[i];
        if (badge !== undefined && badge !== null && (badge.tier === 1 || badge.tier === 2)) {
          active.push(badge);
        }
      }
    }
    currentActiveSynergies = active;
    const hasSynergies = active.length > 0;
    if (lastRelicPanelHasSynergies !== hasSynergies) {
      lastRelicPanelHasSynergies = hasSynergies;
      relicPanel.classList.toggle('nc-relic-panel--has-synergies', hasSynergies);
    }
    const isDenseSynergies = active.length >= 4;
    if (lastSynergyStripDense !== isDenseSynergies) {
      lastSynergyStripDense = isDenseSynergies;
      synergyStrip.classList.toggle('nc-synergy-strip--dense', isDenseSynergies);
    }
    if (active.length === 0) {
      syncSynergyStripOverflow();
      synergyButtonByTag.clear();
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
    if (pinnedSynergyTag !== null && !active.some((b) => b.tag === pinnedSynergyTag)) {
      pinnedSynergyTag = null;
      clearedStaleSynergy = true;
    }
    if (hoveredSynergyTag !== null && !active.some((b) => b.tag === hoveredSynergyTag)) {
      hoveredSynergyTag = null;
      clearedStaleSynergy = true;
    }

    let nextSig = String(active.length);
    for (let i = 0; i < active.length; i += 1) {
      const b = active[i]!;
      nextSig += `\u001e${b.tag}\u001f${b.tier}\u001f${safeInt(b.count, 2)}\u001f${b.pillLabel}\u001f${b.tooltip}`;
    }
    if (nextSig === lastRelicSynergySignature) {
      if (clearedStaleSynergy) {
        syncRelicPopover();
      }
      return;
    }
    lastRelicSynergySignature = nextSig;
    synergyStrip.hidden = false;
    synergyButtonByTag.clear();

    const pills: HTMLButtonElement[] = [];
    for (let i = 0; i < active.length; i += 1) {
      const badge = active[i]!;
      const isTier2 = badge.tier === 2;
      const safeCount = safeInt(badge.count, isTier2 ? 3 : 2);
      const fallbackLabel = isTier2
        ? `❖ ${badge.label} ${safeCount}件·极鸣`
        : `✦ ${badge.label} ${safeCount}件`;
      const labelText =
        typeof badge.pillLabel === 'string' && badge.pillLabel.trim().length > 0
          ? badge.pillLabel.trim()
          : fallbackLabel;
      const pill = createEl(
        'button',
        isTier2 ? 'nc-synergy-pill nc-synergy-pill--tier2 nc-num' : 'nc-synergy-pill nc-num',
        labelText,
      );
      pill.type = 'button';
      pill.dataset.synergyTag = badge.tag;
      pill.dataset.synergyTier = String(badge.tier);
      pill.setAttribute('aria-expanded', 'false');
      const tipText =
        typeof badge.tooltip === 'string' && badge.tooltip.trim().length > 0
          ? badge.tooltip.trim()
          : `${badge.label} ${safeCount}件：${badge.activeBonusSummary}`;
      pill.title = tipText;
      pill.setAttribute('aria-label', tipText);
      synergyButtonByTag.set(badge.tag, pill);
      pills.push(pill);
    }
    synergyStrip.replaceChildren(...pills);
    syncSynergyStripOverflow();
    lastRenderedSynergyPopoverTag = null;
    lastRenderedRelicPopoverContentKey = '';
    if (clearedStaleSynergy || hoveredSynergyTag !== null || pinnedSynergyTag !== null) {
      syncRelicPopover();
    }
  }

  function clearRelicList(): void {
    for (const canvas of relicCanvases) {
      releaseCanvas(canvas);
    }
    relicCanvases.length = 0;
    relicButtonById.clear();
    relicList.replaceChildren();
    lastRenderedRelicPopoverId = null;
    lastRenderedRelicPopoverContentKey = '';
  }

  function renderRelics(relics: readonly RelicView[], dpr = getHiDpiRatio()): void {
    currentRelics = relics;

    if (pinnedRelicId && !relics.some((r) => r.id === pinnedRelicId)) {
      pinnedRelicId = null;
    }
    if (hoveredRelicId && !relics.some((r) => r.id === hoveredRelicId)) {
      hoveredRelicId = null;
    }

    const nextSig = computeRelicSignature(relics, dpr);
    if (hasRenderedRelics && nextSig === lastRelicSignature) {
      syncRelicPopover();
      return;
    }
    hasRenderedRelics = true;
    lastRelicSignature = nextSig;

    const isEmpty = relics.length === 0;
    relicCount.textContent = isEmpty ? EMPTY_RELIC_COUNT_LABEL : `${relics.length} 件`;
    relicPanel.title = isEmpty ? EMPTY_RELIC_TOOLTIP : '';
    relicPanel.setAttribute(
      'aria-label',
      isEmpty ? EMPTY_RELIC_ARIA_LABEL : `遗物栏，已持有 ${relics.length} 件`,
    );

    const activeDownsides: RelicView[] = [];
    for (let i = 0; i < relics.length; i += 1) {
      const r = relics[i]!;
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
        nextDownsideKey += `\u001e${r.id}\u001f${r.name}\u001f${r.downside.trim()}`;
      }
    }
    if (nextDownsideKey !== lastRelicDownsideKey) {
      lastRelicDownsideKey = nextDownsideKey;
      if (activeDownsides.length === 0) {
        relicDownsideBadge.hidden = true;
        relicDownsideBadge.classList.remove(
          'nc-relic-downside-badge--stacked',
          'nc-relic-downside-badge--selected',
        );
        relicDownsideBadge.textContent = '';
        relicDownsideBadge.title = '';
        relicDownsideBadge.removeAttribute('aria-label');
        relicDownsideBadge.setAttribute('aria-expanded', 'false');
      } else {
        const count = activeDownsides.length;
        const ledgerParts: string[] = [];
        for (let i = 0; i < count; i += 1) {
          const r = activeDownsides[i]!;
          ledgerParts.push(`「${r.name}」${r.downside.trim()}`);
        }
        const ledgerTip = `生效遗物代价总览（共 ${count} 项）：${ledgerParts.join('；')}`;
        relicDownsideBadge.hidden = false;
        relicDownsideBadge.classList.toggle('nc-relic-downside-badge--stacked', count >= 2);
        relicDownsideBadge.textContent = `▼ 代价 ×${count}`;
        relicDownsideBadge.title = ledgerTip;
        relicDownsideBadge.setAttribute('aria-label', ledgerTip);
      }
    }

    clearRelicList();
    relicPanel.classList.toggle('nc-relic-panel--empty', isEmpty);

    if (isEmpty) {
      relicList.hidden = true;
      syncRelicPopover();
      return;
    }

    relicList.hidden = false;

    for (const relic of relics) {
      const safeCharges = relic.charges === null ? null : safeInt(relic.charges, 0);
      const isDepleted = !relic.active || (safeCharges !== null && safeCharges <= 0);
      const btn = createEl(
        'button',
        `nc-relic-slot nc-relic-slot--${relic.category}${isDepleted ? ' nc-relic-slot--inactive' : ''}`,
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
      const synergySuffix =
        Array.isArray(relic.synergyTags) && relic.synergyTags.length > 0
          ? `，共鸣：${relic.synergyTags.map((t) => t.label).join('/')}`
          : '';
      const ariaDesc = `${relic.name}（${getSafeRelicCategoryLabel(relic.category)} · ${stateDesc}），增益：${relic.upside}，代价：${relic.downside}${synergySuffix}`;
      btn.setAttribute('aria-label', ariaDesc);
      btn.title = ariaDesc;

      const iconCanvas = createEl('canvas', 'nc-relic-canvas');
      const iconCtx = prepareCanvas(iconCanvas, 16, 16);
      if (iconCtx) {
        drawRelicCategoryEmblem(iconCtx, relic.category, 8, 8, 15, {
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

    syncRelicPopover();
  }

  function findRelicButton(target: EventTarget | null): HTMLButtonElement | null {
    if (!(target instanceof Element)) {
      return null;
    }
    const found = target.closest('button[data-relic-id]');
    return found instanceof HTMLButtonElement ? found : null;
  }

  function findSynergyButton(target: EventTarget | null): HTMLButtonElement | null {
    if (!(target instanceof Element)) {
      return null;
    }
    const found = target.closest('button[data-synergy-tag]');
    return found instanceof HTMLButtonElement ? found : null;
  }

  const onRelicClick = (event: MouseEvent): void => {
    const btn = findRelicButton(event.target);
    if (!btn) {
      return;
    }
    const relicId = btn.dataset.relicId ?? null;
    if (!relicId) {
      return;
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
    handlers?.onSelectRelic?.(relicId);
  };

  const onRelicPointerOver = (event: MouseEvent): void => {
    const btn = findRelicButton(event.target);
    if (!btn) {
      return;
    }
    hoveredSynergyTag = null;
    hoveredDownsideLedger = false;
    hoveredRelicId = btn.dataset.relicId ?? null;
    syncRelicPopover();
  };

  const onSynergyClick = (event: MouseEvent): void => {
    const btn = findSynergyButton(event.target);
    if (!btn) {
      return;
    }
    const tag = btn.dataset.synergyTag ?? null;
    if (!tag) {
      return;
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
  };

  const onSynergyPointerOver = (event: MouseEvent): void => {
    const btn = findSynergyButton(event.target);
    if (!btn) {
      return;
    }
    hoveredRelicId = null;
    hoveredDownsideLedger = false;
    hoveredSynergyTag = btn.dataset.synergyTag ?? null;
    syncRelicPopover();
  };

  const onSynergyFocusIn = (event: FocusEvent): void => {
    const btn = findSynergyButton(event.target);
    if (!btn) {
      return;
    }
    hoveredRelicId = null;
    hoveredDownsideLedger = false;
    hoveredSynergyTag = btn.dataset.synergyTag ?? null;
    syncRelicPopover();
  };

  const onDownsideClick = (): void => {
    if (currentActiveDownsides.length === 0) {
      return;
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
  };

  const onDownsidePointerOver = (): void => {
    if (currentActiveDownsides.length === 0) {
      return;
    }
    hoveredRelicId = null;
    hoveredSynergyTag = null;
    hoveredDownsideLedger = true;
    syncRelicPopover();
  };

  const onDownsideFocusIn = (): void => {
    if (currentActiveDownsides.length === 0) {
      return;
    }
    hoveredRelicId = null;
    hoveredSynergyTag = null;
    hoveredDownsideLedger = true;
    syncRelicPopover();
  };

  const onRelicPanelPointerOut = (event: MouseEvent): void => {
    const related = event.relatedTarget;
    if (related instanceof Node && relicPanel.contains(related)) {
      return;
    }
    hoveredRelicId = null;
    hoveredSynergyTag = null;
    hoveredDownsideLedger = false;
    syncRelicPopover();
  };

  const onRelicFocusIn = (event: FocusEvent): void => {
    const btn = findRelicButton(event.target);
    if (!btn) {
      return;
    }
    hoveredSynergyTag = null;
    hoveredDownsideLedger = false;
    hoveredRelicId = btn.dataset.relicId ?? null;
    syncRelicPopover();
  };

  const onRelicPanelFocusOut = (event: FocusEvent): void => {
    const related = event.relatedTarget;
    if (related instanceof Node && relicPanel.contains(related)) {
      return;
    }
    hoveredRelicId = null;
    hoveredSynergyTag = null;
    hoveredDownsideLedger = false;
    syncRelicPopover();
  };

  relicList.addEventListener('click', onRelicClick);
  relicList.addEventListener('mouseover', onRelicPointerOver);
  synergyStrip.addEventListener('click', onSynergyClick);
  synergyStrip.addEventListener('mouseover', onSynergyPointerOver);
  synergyStrip.addEventListener('focusin', onSynergyFocusIn);
  synergyStrip.addEventListener('scroll', syncSynergyStripOverflow, { passive: true });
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
  ): void {
    const binding = battle?.binding ?? null;
    if (!battle || !binding) {
      if (!bindingBar.hidden) {
        bindingBar.hidden = true;
      }
      currentActiveSkills = [];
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
        bindingFactors.classList.remove('nc-binding-factors--compact');
      }
      if (lastFactorBonusKey !== '0|0') {
        lastFactorBonusKey = '0|0';
        factorBonusChip.hidden = true;
        factorBonusChip.textContent = '';
        factorBonusChip.title = '';
        factorBonusChip.removeAttribute('aria-label');
        factorBonusChip.className = 'nc-factor-chip nc-num';
      }
      for (let i = 0; i < skillSlotRefs.length; i += 1) {
        if (lastSkillSlotKeys[i] !== '') {
          lastSkillSlotKeys[i] = '';
          const slot = skillSlotRefs[i];
          if (slot) {
            slot.wrap.classList.remove('nc-skill-slot--interrupt');
            slot.wrap.classList.remove('nc-skill-slot--disabled');
            slot.wrap.title = '';
            slot.btn.classList.remove('nc-battle-action-btn--has-badge');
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
      if (lastTargetBtnKey !== 'hidden') {
        lastTargetBtnKey = 'hidden';
        targetBtn.hidden = true;
      }
      if (lastBattleActionsDense) {
        lastBattleActionsDense = false;
        battleActions.classList.remove('nc-battle-actions--dense');
      }
      if (lastBattleActionHintKey !== 'hidden') {
        lastBattleActionHintKey = 'hidden';
        battleActionHint.hidden = true;
        battleActionHint.title = '';
      }
      currentInspectedBattle = null;
      closeSkillPopover();
      closeTargetPopover();
      resetBattleLogCache();
      closeBattleLogDrawer();
      closePactPopover();
      return;
    }

    const nextBattleTargetKey = `${battle.selectedTargetName ?? ''}|${battle.selectedTargetRow ?? ''}|${binding.targetInstanceId}|${binding.targetName}`;
    const targetChanged =
      lastBattleTargetKey !== '' && lastBattleTargetKey !== nextBattleTargetKey;
    lastBattleTargetKey = nextBattleTargetKey;

    if (bindingBar.hidden) {
      bindingBar.hidden = false;
    }
    const foesList = Array.isArray(battle.foes) ? battle.foes : [];
    const alliesList = Array.isArray(battle.allies) ? battle.allies : [];
    const activeSkillsList = Array.isArray(battle.activeSkills) ? battle.activeSkills : null;
    currentActiveSkills = activeSkillsList ?? [];
    const livingFoeCount =
      battle.livingFoeCount ?? foesList.filter((f) => f != null && f.hp > 0).length;
    currentBattleLivingFoeCount = livingFoeCount;

    // Compact in-battle target Codex status pill (✦ 新种 / ✓ 已入谱), memoized for 0 steady-frame writes
    let resolvedTargetSpeciesId =
      typeof binding.targetSpeciesId === 'string' ? binding.targetSpeciesId.trim() : '';
    if (resolvedTargetSpeciesId.length === 0) {
      for (let i = 0; i < foesList.length; i += 1) {
        const foe = foesList[i];
        if (foe != null && foe.instanceId === binding.targetInstanceId) {
          resolvedTargetSpeciesId = typeof foe.speciesId === 'string' ? foe.speciesId.trim() : '';
          break;
        }
      }
    }
    let matchedCodexBoundCount = -1;
    const codexEntries = codex?.entries;
    if (resolvedTargetSpeciesId.length > 0 && Array.isArray(codexEntries)) {
      for (let i = 0; i < codexEntries.length; i += 1) {
        const entry = codexEntries[i];
        if (entry != null && entry.speciesId === resolvedTargetSpeciesId) {
          matchedCodexBoundCount = safeInt(entry.boundCount, 0);
          break;
        }
      }
    }
    const nextBindingCodexKey =
      matchedCodexBoundCount < 0
        ? 'hidden'
        : matchedCodexBoundCount > 0
          ? `b\u0000${binding.targetName}\u0000${matchedCodexBoundCount}`
          : `n\u0000${binding.targetName}`;
    if (nextBindingCodexKey !== lastBindingCodexKey) {
      lastBindingCodexKey = nextBindingCodexKey;
      if (matchedCodexBoundCount < 0) {
        bindingCodexPill.hidden = true;
        bindingCodexPill.textContent = '';
        bindingCodexPill.title = '';
        bindingCodexPill.removeAttribute('aria-label');
        bindingCodexPill.className = 'nc-binding-codex-pill';
      } else if (matchedCodexBoundCount === 0) {
        const newTip = `未入兽谱新种「${binding.targetName}」· 成功结契可收录入谱并永久提升兽谱共鸣`;
        bindingCodexPill.hidden = false;
        bindingCodexPill.className = 'nc-binding-codex-pill nc-binding-codex-pill--new';
        bindingCodexPill.textContent = '✦ 新种';
        bindingCodexPill.title = newTip;
        bindingCodexPill.setAttribute('aria-label', newTip);
      } else {
        const boundTip = `「${binding.targetName}」已收录入兽谱（已结契 ${matchedCodexBoundCount} 次）`;
        bindingCodexPill.hidden = false;
        bindingCodexPill.className = 'nc-binding-codex-pill nc-binding-codex-pill--bound';
        bindingCodexPill.textContent = '✓ 已入谱';
        bindingCodexPill.title = boundTip;
        bindingCodexPill.setAttribute('aria-label', boundTip);
      }
    }

    const metaEl = binding.targetElement;
    const metaRow = binding.targetRow;
    const metaShield =
      binding.targetShield !== undefined ? safeInt(binding.targetShield, 0) : undefined;
    const metaHp = binding.targetHp !== undefined ? safeInt(binding.targetHp, 0) : undefined;
    const metaMaxHp =
      binding.targetMaxHp !== undefined ? safeInt(binding.targetMaxHp, 1) : undefined;
    const hasLivingFoe = foesList.some((f) => f != null && f.hp > 0);
    const frontCleared =
      hasLivingFoe && !foesList.some((f) => f != null && f.hp > 0 && f.row === 'front');
    let backSnipeCount = 0;
    let firstBackSnipeKey = '';
    let backSnipeKeysLabel = '';
    if (activeSkillsList !== null) {
      for (let i = 0; i < activeSkillsList.length; i += 1) {
        const sk = activeSkillsList[i];
        if (
          sk != null &&
          (sk.rowTarget === 'back' || (typeof sk.name === 'string' && sk.name.endsWith('·后')))
        ) {
          const rawHint = sk.keyHint?.trim();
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
    const nextTargetMetaKey = `${binding.targetName}|${safeMetaElLabel}|${metaRow ?? ''}|${backMetaMode}|${metaShield ?? ''}|${metaHp ?? ''}|${metaMaxHp ?? ''}`;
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
        const tipParts: string[] = [binding.targetName];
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
    const safeBattleTurn = safeInt(battle.turn, 1);
    const enrageStacks = safeInt(battle.enemyEnrageStacks ?? binding.enrageStacks ?? 0, 0);
    const chance = clampPct(safeInt(binding.chancePct, 0));
    const attemptsRem = binding.attemptsRemaining;
    const maxAttempts = binding.maxAttempts;
    const attemptsHeaderKey =
      attemptsRem !== undefined && maxAttempts !== undefined
        ? `${safeInt(attemptsRem, 0)}/${safeInt(maxAttempts, 1)}`
        : 'none';
    const nextBindingHeaderKey =
      `${binding.targetName}\u0000${safeBattleTurn}\u0000${enrageStacks}\u0000${chance}\u0000${attemptsHeaderKey}`;
    if (nextBindingHeaderKey !== lastBindingHeaderKey) {
      lastBindingHeaderKey = nextBindingHeaderKey;
      bindingTargetName.textContent = binding.targetName;
      bindingTurnTag.textContent = `第 ${safeBattleTurn} 回合`;
      bindingTurnTag.hidden = false;
      if (enrageStacks > 0) {
        bindingEnragePill.hidden = false;
        bindingEnragePill.textContent = `▲ 激怒×${enrageStacks}`;
      } else {
        bindingEnragePill.hidden = true;
      }
      bindingChanceLabel.textContent =
        attemptsRem !== undefined && maxAttempts !== undefined
          ? `结契率（余 ${safeInt(attemptsRem, 0)}/${safeInt(maxAttempts, 1)}）`
          : '结契成功率';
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
    for (let i = 0; i < alliesList.length; i += 1) {
      const ally = alliesList[i];
      if (ally != null) {
        validAllyCount += 1;
        if (activeAllyUnit === undefined && ally.isActive) {
          activeAllyUnit = ally;
        }
      }
    }
    const activeAllyElement: ElementId | null =
      activeAllyUnit !== undefined && isValidElementId(activeAllyUnit.element)
        ? activeAllyUnit.element
        : null;
    currentActiveAllyElement = activeAllyElement;
    const activeAllyAlive =
      validAllyCount === 0 ? false : activeAllyUnit === undefined || activeAllyUnit.hp > 0;
    const attemptsExhausted = attemptsRem !== undefined && attemptsRem <= 0;

    const rawBondConditionLabel = binding.bondConditionLabel?.trim() ?? '';
    const hasBondCondition = rawBondConditionLabel.length > 0;
    const progressText = binding.bondConditionProgress?.trim() ?? '';
    const hasBondProgress = progressText.length > 0;
    const progressSuffix = hasBondProgress ? `（${progressText}）` : '';
    const conditionText = hasBondCondition
      ? binding.conditionMet
        ? activeAllyAlive || attemptsExhausted
          ? `✓ 条件达成：${binding.bondConditionLabel}${progressSuffix}`
          : `✓ 条件达成：${binding.bondConditionLabel}${progressSuffix}（需先换存活主战）`
        : `✕ 未满足：${binding.bondConditionLabel}${progressSuffix}`
      : '';

    const breakdown = binding.breakdown ?? null;
    const bonusPct =
      breakdown !== null && breakdown.relicAffixBonusPct !== undefined
        ? safeSignedInt(breakdown.relicAffixBonusPct, 0)
        : 0;
    const hasBonus = bonusPct !== 0;
    const useCompactContainer = hasBonus && hasBondCondition;
    const useCompactLabels =
      useCompactContainer && (conditionText.length >= 16 || hasBondProgress);

    if (useCompactContainer !== lastBindingFactorsCompact) {
      lastBindingFactorsCompact = useCompactContainer;
      bindingFactors.classList.toggle('nc-binding-factors--compact', useCompactContainer);
    }

    const basePctVal =
      breakdown !== null && breakdown.basePct !== undefined ? safeInt(breakdown.basePct, 0) : null;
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
      const weakBonus = safeSignedInt(breakdown.weaknessBonusPct, 0);
      const sameClanCount = safeInt(breakdown.sameClanCount, 0);
      const sameClanBonus = safeSignedInt(breakdown.sameClanBonusPct, 0);
      const hostilityPenalty = Math.abs(safeSignedInt(breakdown.hostilityPenaltyPct, 0));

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

      const rawFloorHostility = breakdown.floorHostility;
      const rawTargetHostility = breakdown.targetHostility;
      const hasDetailedHostility =
        (rawFloorHostility !== undefined && Number.isFinite(rawFloorHostility)) ||
        (rawTargetHostility !== undefined && Number.isFinite(rawTargetHostility));
      const safeFloorH =
        rawFloorHostility !== undefined && Number.isFinite(rawFloorHostility)
          ? safeInt(rawFloorHostility, 0)
          : null;
      const safeTargetH =
        rawTargetHostility !== undefined && Number.isFinite(rawTargetHostility)
          ? safeInt(rawTargetHostility, 0)
          : null;
      const safeEffectiveH =
        binding.effectiveHostility !== undefined && Number.isFinite(binding.effectiveHostility)
          ? safeInt(binding.effectiveHostility, 0)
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
              ? `目标单体敌意 ${safeTargetH} + 本层敌意 ${safeFloorH}，含初始敌意与战中激怒`
              : safeTargetH !== null
                ? `目标单体敌意 ${safeTargetH}，含初始敌意与战中激怒`
                : `含本层敌意 ${safeFloorH} 与目标自身敌意`;
          hostTip = `综合敌意 ${safeEffectiveH}（${sourceDetail}），压低结契率 -${hostilityPenalty}%（约每 2 点敌意 -1%）；结契失败会推高敌意，可通过安抚技缓和目标敌意或于憩息火盆敛息降低本层敌意`;
        } else {
          hostTip = `综合敌意（本层敌意 + 目标自身敌意）带来的结契减益（-${hostilityPenalty}%；结契失败会推高敌意，可通过安抚技或火盆敛息降低）`;
        }
        factorHostChip.title = hostTip;
        factorHostChip.setAttribute('aria-label', hostTip);
      }
    }

    const rawBonusDetails =
      breakdown !== null
        ? (
            breakdown as typeof breakdown & { readonly relicAffixBonusDetails?: readonly string[] }
          ).relicAffixBonusDetails
        : undefined;
    const bonusDetails: string[] = [];
    if (Array.isArray(rawBonusDetails)) {
      for (let i = 0; i < rawBonusDetails.length; i += 1) {
        const entry = rawBonusDetails[i];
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
            ? 'nc-factor-chip nc-factor-chip--pos nc-num'
            : 'nc-factor-chip nc-factor-chip--neg nc-num';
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
        factorBonusChip.textContent = '';
        factorBonusChip.title = '';
        factorBonusChip.removeAttribute('aria-label');
      }
    }

    const nextConditionPillKey = hasBondCondition
      ? `${binding.conditionMet ? 1 : 0}\u0000${conditionText}`
      : 'hidden';
    if (nextConditionPillKey !== lastConditionPillKey) {
      lastConditionPillKey = nextConditionPillKey;
      if (hasBondCondition) {
        conditionPill.hidden = false;
        conditionPill.className = binding.conditionMet
          ? 'nc-condition-pill nc-condition-pill--met'
          : 'nc-condition-pill nc-condition-pill--unmet';
        conditionPill.textContent = conditionText;
        conditionPill.title = conditionText;
      } else {
        conditionPill.hidden = true;
        conditionPill.textContent = '';
        conditionPill.title = '';
      }
    }

    const hasInteractiveActions =
      handlers?.onUseSkill !== undefined || handlers?.onAttemptPact !== undefined;
    const canPact = activeAllyAlive && binding.conditionMet && !attemptsExhausted;
    const isPartyFull = validAllyCount >= 3;
    lastPactActiveAllyAlive = activeAllyAlive;
    lastPactIsPartyFull = isPartyFull;
    lastPactHasInteractiveActions = hasInteractiveActions;

    const rawPactHint = suppressPactHint ? '' : (binding.pactSetupHint?.trim() ?? '');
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

    if (battleActions.hidden !== !hasInteractiveActions) {
      battleActions.hidden = !hasInteractiveActions;
    }
    if (hasInteractiveActions) {
      const hasExplicitSkills = activeSkillsList !== null;
      let visibleSkillCount = 0;
      for (let i = 0; i < skillSlotRefs.length; i++) {
        const slot = skillSlotRefs[i];
        if (!slot) continue;
        const { wrap, btn } = slot;
        const sk = activeSkillsList !== null ? activeSkillsList[i] : undefined;
        const fallback = hasExplicitSkills ? undefined : DEFAULT_SKILL_FALLBACKS[i];
        if (!sk && !fallback) {
          if (lastSkillSlotKeys[i] !== 'hidden') {
            lastSkillSlotKeys[i] = 'hidden';
            wrap.hidden = true;
            wrap.classList.remove('nc-skill-slot--disabled');
            wrap.classList.remove('nc-skill-slot--interrupt');
            wrap.title = '';
            btn.hidden = true;
            btn.disabled = true;
            btn.classList.remove('nc-battle-action-btn--has-badge');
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
        const keyLabel = sk?.keyHint ?? fallback?.key ?? String(i + 1);
        const nameLabel = sk?.name ?? fallback?.name ?? '秘技';
        const skillEl = sk !== undefined ? SKILL_ELEMENT_BY_ID.get(sk.id) : undefined;
        const isOffensiveSkill = sk !== undefined && SKILL_IS_OFFENSIVE_BY_ID.get(sk.id) === true;
        const crossEl: ElementId | null =
          skillEl !== undefined &&
          isOffensiveSkill &&
          activeAllyElement !== null &&
          skillEl !== activeAllyElement
            ? skillEl
            : null;
        const backSuffix =
          sk?.rowTarget === 'back' && livingFoeCount >= 2 ? '·后' : '';
        const costSuffix =
          sk?.costTag !== undefined && sk.costTag !== null && sk.costTag.length > 0
            ? `·${sk.costTag}`
            : '';
        const blocked = sk?.castable === false;
        const interruptsBossCharge = sk?.interruptsBossCharge === true;
        const interruptReason = sk?.interruptReason?.trim() ?? '';
        const skillDesc = sk?.description?.trim() ?? '';
        const blockedMsg = sk?.blockedReason?.trim() ?? '';
        const impact = sk?.impactPreview;
        const impactTarget = impact?.targetSummary ?? '';
        const impactMatchup = impact?.matchupTag ?? '';
        const impactEffect = impact?.effectSummary ?? '';
        const rowTarget = sk?.rowTarget ?? '';
        const skillIndexStr = String(sk?.skillIndex ?? i);
        const nextSlotKey =
          `v\u0000${keyLabel}\u0000${nameLabel}\u0000${skillEl ?? ''}\u0000${crossEl ?? ''}\u0000${activeAllyElement ?? ''}\u0000${backSuffix}\u0000${costSuffix}\u0000${blocked ? 1 : 0}\u0000${interruptsBossCharge ? 1 : 0}\u0000${interruptReason}\u0000${skillIndexStr}\u0000${rowTarget}\u0000${blockedMsg}\u0000${impact !== undefined ? 1 : 0}\u0000${impactTarget}\u0000${impactMatchup}\u0000${impactEffect}\u0000${skillDesc}`;
        if (lastSkillSlotKeys[i] !== nextSlotKey) {
          lastSkillSlotKeys[i] = nextSlotKey;
          wrap.hidden = false;
          btn.hidden = false;
          if (btn.children.length > 0) {
            btn.replaceChildren();
          }
          const hasTrailingSpans = crossEl !== null || interruptsBossCharge;
          btn.classList.toggle('nc-battle-action-btn--has-badge', interruptsBossCharge);
          if (interruptsBossCharge) {
            btn.textContent = '';
            btn.appendChild(
              createEl(
                'span',
                'nc-skill-btn-label',
                `[${keyLabel}] ${nameLabel}${backSuffix}${costSuffix}`,
              ),
            );
          } else {
            btn.textContent = hasTrailingSpans
              ? `[${keyLabel}] ${nameLabel}${backSuffix}${costSuffix}`
              : `[${keyLabel}] ${nameLabel}${backSuffix}${costSuffix}${blocked ? ' ✕' : ''}`;
          }
          btn.disabled = blocked;
          if (skillEl !== undefined) {
            btn.dataset.skillElement = skillEl;
          } else {
            delete btn.dataset.skillElement;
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
          if (interruptsBossCharge) {
            btn.appendChild(createEl('span', 'nc-skill-interrupt-badge', '✦ 可打断'));
          }
          if (hasTrailingSpans && blocked) {
            btn.appendChild(createEl('span', 'nc-skill-blocked-mark', ' ✕'));
          }
          wrap.classList.toggle('nc-skill-slot--disabled', blocked);
          wrap.classList.toggle('nc-skill-slot--interrupt', interruptsBossCharge);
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

      const showTargetCycle = handlers?.onCycleTarget !== undefined && livingFoeCount >= 2;
      if (showTargetCycle) {
        const fallbackFoe = foesList.find((f) => f != null && f.hp > 0);
        const targetLabel = battle.selectedTargetName ?? fallbackFoe?.name ?? '目标';
        const rowTag = (battle.selectedTargetRow ?? fallbackFoe?.row) === 'back' ? '·后' : '·前';
        const nextTargetBtnKey = `v\u0000${targetLabel}\u0000${rowTag}`;
        if (lastTargetBtnKey !== nextTargetBtnKey) {
          lastTargetBtnKey = nextTargetBtnKey;
          targetBtn.hidden = false;
          targetBtn.textContent = `[Tab] ◎${targetLabel}${rowTag}`;
          targetBtn.title = '按 [Tab] 或 [Q] 切换攻击与结契目标（后排目标单攻受 60%、群攻受 85%、越排技受 100% 伤害；[P] 对当前选中目标结契）';
        }
      } else if (lastTargetBtnKey !== 'hidden') {
        lastTargetBtnKey = 'hidden';
        targetBtn.hidden = true;
      }

      const nextDense = visibleSkillCount >= 3 && showTargetCycle;
      if (nextDense !== lastBattleActionsDense) {
        lastBattleActionsDense = nextDense;
        battleActions.classList.toggle('nc-battle-actions--dense', nextDense);
      }

      const targetDiffersFromPact =
        showTargetCycle &&
        battle.selectedTargetName !== undefined &&
        battle.selectedTargetName !== null &&
        battle.selectedTargetName !== binding.targetName;
      const densePactLabel = visibleSkillCount >= 3 ? 1 : 0;
      const condLabelForTip = binding.bondConditionLabel ?? '';
      const nextPactBtnKey = `${canPact ? 1 : 0}\u0000${attemptsExhausted ? 1 : 0}\u0000${activeAllyAlive ? 1 : 0}\u0000${binding.conditionMet ? 1 : 0}\u0000${targetDiffersFromPact ? 1 : 0}\u0000${densePactLabel}\u0000${isPartyFull ? 1 : 0}\u0000${chance}\u0000${binding.targetName}\u0000${condLabelForTip}`;
      if (lastPactBtnKey !== nextPactBtnKey) {
        lastPactBtnKey = nextPactBtnKey;
        pactBtn.disabled = !canPact;
        pactSlot.classList.toggle('nc-pact-slot--disabled', !canPact);
        const lockSuffix = !binding.conditionMet ? ' ✕' : '';
        pactBtn.textContent = attemptsExhausted
          ? '[P] 结契次数耗尽'
          : !activeAllyAlive
            ? '[P] 需先换阵'
            : targetDiffersFromPact
              ? visibleSkillCount >= 3
                ? `[P] 契·${binding.targetName} ${chance}%${lockSuffix}`
                : `[P] 结契·${binding.targetName} ${chance}%${lockSuffix}`
              : `[P] 结契 ${chance}%${lockSuffix}`;
        const pactTooltip = canPact
          ? isPartyFull
            ? `按 [P] 对「${binding.targetName}」尝试结契（当前成功率 ${chance}%；满编按 [P] 选替换槽位，按 [Shift+P] 直接仅入谱（跳过换位弹窗））`
            : `按 [P] 对「${binding.targetName}」尝试结契（当前成功率 ${chance}%）`
          : attemptsExhausted
            ? '本战结契次数已耗尽，无法再次尝试结契'
            : !activeAllyAlive
              ? '当前主战已倒下，请先按 [1]/[2]/[3] 切换存活夜兽后再结契'
              : `尚未满足结契条件：${binding.bondConditionLabel ?? '请先达成目标结契条件'}`;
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

      const isBossBattle = battle.isBoss === true;
      const isEliteTrial = battle.isEliteTrial === true;
      const canFlee = battle.canFlee !== false && !isBossBattle && !isEliteTrial;
      const fleeDelta = safeInt(battle.fleeHostilityDelta ?? 10, 0);
      const nextFleeBtnKey = `${canFlee ? 1 : 0}|${showTargetCycle ? 1 : 0}|${fleeDelta}|${isEliteTrial ? 1 : 0}|${isBossBattle ? 1 : 0}`;
      if (lastFleeBtnKey !== nextFleeBtnKey) {
        lastFleeBtnKey = nextFleeBtnKey;
        fleeBtn.disabled = !canFlee;
        fleeBtn.textContent = canFlee
          ? showTargetCycle
            ? '[F] 撤退'
            : `[F] 撤退 (+${fleeDelta}敌意)`
          : showTargetCycle
            ? '不可撤退'
            : isEliteTrial
              ? '试炼不可撤退'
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
    } else if (battle.canFlee !== undefined) {
      const fleeDelta = safeInt(battle.fleeHostilityDelta ?? 10, 0);
      const isBossBattle = battle.isBoss === true;
      const isEliteTrial = battle.isEliteTrial === true;
      const canFleeNonInteractive = battle.canFlee !== false && !isBossBattle && !isEliteTrial;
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
    if (targetChanged && inspectedSkillSlot !== null && !inspectedSkillPinned) {
      closeSkillPopover();
    }
    syncSkillPopover();
    currentInspectedBattle = battle;
    if (resolveCurrentTargetFoe(battle) === null) {
      closeTargetPopover();
    } else if (isTargetInspectorOpen()) {
      syncTargetPopover();
    } else {
      syncTargetInspectButtonState();
    }
    if (lastIsBattlePhase) {
      collectBattleLogEvents(battle);
      syncBattleLogButtonState();
      if (battleLogOpen) {
        syncBattleLogDrawer();
      }
      if (isPactPopoverOpen()) {
        syncPactPopover();
      }
    } else {
      closeBattleLogDrawer();
      closePactPopover();
    }
  }

  // =========================================================================
  // Topbar, Battle Action & Global Listeners (cleaned up on destroy)
  // =========================================================================
  const onCodexClick = (): void => {
    codexBtn.blur();
    handlers?.onOpenCodex?.();
  };

  const onSaveClick = (): void => {
    saveBtn.blur();
    handlers?.onManualSave?.();
  };

  const onMuteClick = (): void => {
    muteBtn.blur();
    handlers?.onToggleMute?.();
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
    const el =
      target instanceof Element
        ? target
        : target instanceof Node
          ? target.parentElement
          : null;
    if (!el) {
      return null;
    }
    const slotEl = el.closest('[data-skill-slot]');
    if (!(slotEl instanceof HTMLElement)) {
      return null;
    }
    const parsed = Number.parseInt(slotEl.dataset.skillSlot ?? '', 10);
    return Number.isInteger(parsed) && parsed >= 0 ? parsed : null;
  };

  const onSkillPointerOver = (event: MouseEvent): void => {
    const slot = readInspectedSkillSlot(event.target);
    if (slot === null) {
      return;
    }
    inspectedSkillSlot = slot;
    inspectedSkillPinned = false;
    syncSkillPopover();
  };

  const onSkillPointerOut = (event: MouseEvent): void => {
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
    const slot = readInspectedSkillSlot(event.target);
    if (slot === null) {
      return;
    }
    inspectedSkillSlot = slot;
    inspectedSkillPinned = false;
    syncSkillPopover();
  };

  const readInspectedPartySlot = (target: EventTarget | null): number | null => {
    const el =
      target instanceof Element
        ? target
        : target instanceof Node
          ? target.parentElement
          : null;
    if (!el) {
      return null;
    }
    const slotEl = el.closest('[data-slot-index]');
    if (!(slotEl instanceof HTMLElement)) {
      return null;
    }
    const parsed = Number.parseInt(slotEl.dataset.slotIndex ?? '', 10);
    return Number.isInteger(parsed) && parsed >= 0 && parsed < PARTY_SLOT_COUNT ? parsed : null;
  };

  const isInsidePartyAffixPopover = (target: EventTarget | null): boolean => {
    if (target === null) {
      return false;
    }
    const isNode =
      target instanceof Element || (typeof Node !== 'undefined' && target instanceof Node);
    return isNode && partyAffixPopover.contains(target as Node);
  };

  const onPartyPointerOver = (event: MouseEvent): void => {
    const slotIdx = readInspectedPartySlot(event.target);
    if (slotIdx === null) {
      return;
    }
    inspectedPartySlot = slotIdx;
    syncPartyAffixPopover();
  };

  const onPartyPointerOut = (event: MouseEvent): void => {
    const related = event.relatedTarget;
    if (
      related !== null &&
      (related instanceof Element || (typeof Node !== 'undefined' && related instanceof Node)) &&
      partyStrip.contains(related as Node)
    ) {
      return;
    }
    closePartyAffixPopover();
  };

  const onPartyFocusIn = (event: FocusEvent): void => {
    const slotIdx = readInspectedPartySlot(event.target);
    if (slotIdx === null) {
      return;
    }
    inspectedPartySlot = slotIdx;
    syncPartyAffixPopover();
  };

  const onPartyFocusOut = (event: FocusEvent): void => {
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
    if (partyAffixPopover.hidden) {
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
    skillBtn0.blur();
    inspectedSkillSlot = null;
    syncSkillPopover();
    handlers?.onUseSkill?.(readBtnSkillIndex(skillBtn0, 0));
  };

  const onSkill1Click = (): void => {
    skillBtn1.blur();
    inspectedSkillSlot = null;
    syncSkillPopover();
    handlers?.onUseSkill?.(readBtnSkillIndex(skillBtn1, 1));
  };

  const onSkill2Click = (): void => {
    skillBtn2.blur();
    inspectedSkillSlot = null;
    syncSkillPopover();
    handlers?.onUseSkill?.(readBtnSkillIndex(skillBtn2, 2));
  };

  const onTargetClick = (): void => {
    targetBtn.blur();
    handlers?.onCycleTarget?.();
  };

  const onSkillInspectClick = (): void => {
    skillInspectBtn.blur();
    cycleSkillInspect();
  };

  const onBattleLogClick = (): void => {
    battleLogBtn.blur();
    toggleBattleLogDrawer();
  };

  const onTargetInspectClick = (): void => {
    clearTargetInspectorHoverCloseTimer();
    if (
      bindingBar.hidden ||
      bindingBar.style.pointerEvents === 'none' ||
      targetInspectBtn.hidden
    ) {
      closeTargetPopover();
      targetInspectBtn.blur();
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
    targetInspectBtn.blur();
  };

  const onTargetInspectPointerOver = (): void => {
    clearTargetInspectorHoverCloseTimer();
    if (
      bindingBar.hidden ||
      bindingBar.style.pointerEvents === 'none' ||
      targetInspectBtn.hidden
    ) {
      return;
    }
    targetInspectorHovered = true;
    syncTargetPopover();
  };

  const onTargetPopoverPointerOver = (): void => {
    clearTargetInspectorHoverCloseTimer();
    if (
      bindingBar.hidden ||
      bindingBar.style.pointerEvents === 'none' ||
      targetInspectBtn.hidden ||
      targetPopover.hidden
    ) {
      return;
    }
    targetInspectorHovered = true;
  };

  const onTargetInspectPointerOut = (event: MouseEvent): void => {
    const related = event.relatedTarget;
    if (
      related instanceof Node &&
      (targetInspectBtn.contains(related) || targetPopover.contains(related))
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
      targetInspectorHovered = false;
      syncTargetPopover();
    }, TARGET_INSPECTOR_HOVER_CLOSE_MS);
  };

  const onTargetInspectFocusIn = (): void => {
    if (targetInspectorHoverCloseTimer !== null) {
      clearTargetInspectorHoverCloseTimer();
      targetInspectorHovered = false;
    }
    if (
      bindingBar.hidden ||
      bindingBar.style.pointerEvents === 'none' ||
      targetInspectBtn.hidden
    ) {
      return;
    }
    targetInspectorFocused = true;
    syncTargetPopover();
  };

  const onTargetInspectFocusOut = (event: FocusEvent): void => {
    const related = event.relatedTarget;
    if (
      related instanceof Node &&
      (targetInspectBtn.contains(related) || targetPopover.contains(related))
    ) {
      return;
    }
    targetInspectorFocused = false;
    syncTargetPopover();
  };

  const onPactTriggerPointerOver = (): void => {
    clearPactPopoverHoverCloseTimer();
    if (!canShowPactPopover()) {
      return;
    }
    pactPopoverHovered = true;
    syncPactPopover();
  };

  const onPactPopoverPointerOver = (): void => {
    clearPactPopoverHoverCloseTimer();
    if (!canShowPactPopover() || pactPopover.hidden) {
      return;
    }
    pactPopoverHovered = true;
  };

  const onPactTriggerPointerOut = (event: MouseEvent): void => {
    const related = event.relatedTarget;
    if (
      related instanceof Node &&
      (pactSlot.contains(related) ||
        bindingChanceWrap.contains(related) ||
        pactPopover.contains(related))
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
      pactPopoverHovered = false;
      syncPactPopover();
    }, TARGET_INSPECTOR_HOVER_CLOSE_MS);
  };

  const onPactTriggerFocusIn = (): void => {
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
    const related = event.relatedTarget;
    if (
      related instanceof Node &&
      (pactSlot.contains(related) ||
        bindingChanceWrap.contains(related) ||
        pactPopover.contains(related))
    ) {
      return;
    }
    pactPopoverFocused = false;
    syncPactPopover();
  };

  const onPactClick = (): void => {
    pactBtn.blur();
    closeSkillPopover();
    closeTargetPopover();
    closePactPopover();
    handlers?.onAttemptPact?.();
  };

  const onFleeClick = (): void => {
    fleeBtn.blur();
    closeSkillPopover();
    closeTargetPopover();
    closePactPopover();
    handlers?.onFlee?.();
  };

  const onCoachDismissClick = (): void => {
    coachDismissBtn.blur();
    handlers?.onDismissOnboarding?.();
  };

  const onRelicToastDismissClick = (): void => {
    relicToastDismissBtn.blur();
    handlers?.onDismissRelicToast?.();
  };

  const onDocumentPointerDown = (event: MouseEvent): void => {
    if (battleLogOpen || !battleLogDrawer.hidden) {
      const insideBattleLogUi =
        event.target instanceof Node &&
        (battleLogBtn.contains(event.target) || battleLogDrawer.contains(event.target));
      if (!insideBattleLogUi) {
        closeBattleLogDrawer();
      }
    }
    if (isTargetInspectorOpen()) {
      const insideTargetUi =
        event.target instanceof Node &&
        (targetInspectBtn.contains(event.target) ||
          targetPopover.contains(event.target) ||
          targetBtn.contains(event.target));
      if (!insideTargetUi) {
        closeTargetPopover();
      }
    }
    if (isPactPopoverOpen() || !pactPopover.hidden) {
      const insidePactUi =
        event.target instanceof Node &&
        (pactSlot.contains(event.target) ||
          bindingChanceWrap.contains(event.target) ||
          pactPopover.contains(event.target));
      if (!insidePactUi) {
        closePactPopover();
      }
    }
    if (!pinnedRelicId && !pinnedSynergyTag && !pinnedDownsideLedger) {
      return;
    }
    if (event.target instanceof Node && relicPanel.contains(event.target)) {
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
    if (event.defaultPrevented || event.repeat || event.isComposing === true || event.key === 'Process') {
      return;
    }
    if (event.ctrlKey || event.metaKey || event.altKey) {
      return;
    }
    const activeEl = typeof document !== 'undefined' ? (document.activeElement ?? null) : null;
    if (
      isEditableEventTarget(event.target) ||
      isVisibleConnectedEditable(event.target) ||
      isVisibleConnectedEditable(activeEl)
    ) {
      return;
    }

    const hasOpenTargetInspector = isTargetInspectorOpen() || !targetPopover.hidden;
    const hasOpenBattleLog = battleLogOpen || !battleLogDrawer.hidden;
    const hasOpenPactPopover = isPactPopoverOpen() || !pactPopover.hidden;
    if (
      event.key === 'Escape' &&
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

    const keyLower = event.key.toLowerCase();
    if (keyLower === 'h') {
      if (hasVisibleBlockingModal() || !canToggleBattleLog()) {
        return;
      }
      event.preventDefault();
      toggleBattleLogDrawer();
    } else if (keyLower === 'c') {
      event.preventDefault();
      handlers?.onOpenCodex?.();
    } else if (keyLower === 'm') {
      event.preventDefault();
      handlers?.onToggleMute?.();
    }
  };

  const buildMinimapSig = (
    dungeon: DungeonView,
    mmSize: { readonly w: number; readonly h: number },
    dpr: number,
  ): string => {
    const safeFloor = safeInt(dungeon.floor, 1);
    const safePlayerX = safeInt(dungeon.playerX, 0);
    const safePlayerY = safeInt(dungeon.playerY, 0);
    const safeChasing =
      dungeon.chasingCount !== undefined ? safeInt(dungeon.chasingCount, 0) : 0;
    const cellsHash = hashMinimapCells(dungeon.cells);
    return `${safeFloor}|${dungeon.width}x${dungeon.height}|${safePlayerX},${safePlayerY}|${dungeon.exploredPct ?? ''}|${safeChasing}|${dungeon.stairsUnlocked === false ? 0 : 1}|${cellsHash}|${mmSize.w}x${mmSize.h}@${dpr}`;
  };

  const syncPartySlots = (
    party: readonly UnitView[],
    dpr: number,
    suppressHitFeedback = lastSuppressHitFeedback,
    forceSyncTrail = false,
  ): void => {
    for (let i = 0; i < PARTY_SLOT_COUNT; i++) {
      const slot = partySlots[i];
      if (!slot) {
        continue;
      }
      const unit = party[i];
      const nextSlotSig = computePartySlotSignature(unit, i, dpr);
      if (lastPartySlotSigs[i] === nextSlotSig) {
        if ((suppressHitFeedback || forceSyncTrail) && hasPendingPartySlotHitFeedback(slot)) {
          resetPartySlotHitFeedback(slot);
        }
        continue;
      }
      lastPartySlotSigs[i] = nextSlotSig;
      updatePartySlot(slot, unit, i, dpr, {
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
    const mmSize = getMinimapCssSize();
    const dpr = getHiDpiRatio();
    if (dpr !== lastRenderedDpr) {
      lastRenderedDpr = dpr;
      syncStaticDprIcons();
      if (hasRenderedRelics && currentRelics.length > 0) {
        renderRelics(currentRelics, dpr);
      }
      if (hasRenderedParty) {
        syncPartySlots(lastPartyUnits, dpr);
      }
    }
    if (
      mmSize.w === lastMinimapW &&
      mmSize.h === lastMinimapH &&
      dpr === lastMinimapDpr &&
      lastMinimapSignature !== ''
    ) {
      return;
    }
    if (lastDungeonView === null || minimapPanel.hidden) {
      lastMinimapSignature = '';
      lastMinimapDungeonRef = null;
      return;
    }
    lastMinimapW = mmSize.w;
    lastMinimapH = mmSize.h;
    lastMinimapDpr = dpr;
    lastMinimapDungeonRef = lastDungeonView;
    lastMinimapSignature = buildMinimapSig(lastDungeonView, mmSize, dpr);
    renderMinimap(minimapCanvas, lastDungeonView);
  };

  const onWindowResize = (): void => {
    if (destroyed) {
      return;
    }
    if (currentActiveSynergies.length > 0 && !synergyStrip.hidden) {
      syncSynergyStripOverflow();
    }
    const mmSize = getMinimapCssSize();
    const dpr = getHiDpiRatio();
    const dprChanged = dpr !== lastRenderedDpr;
    const minimapNeedsResize =
      mmSize.w !== lastMinimapW ||
      mmSize.h !== lastMinimapH ||
      dpr !== lastMinimapDpr ||
      lastMinimapSignature === '';
    if (!dprChanged && !minimapNeedsResize) {
      return;
    }
    if (!dprChanged && (lastDungeonView === null || minimapPanel.hidden)) {
      lastMinimapSignature = '';
      lastMinimapDungeonRef = null;
      return;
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
    motionBtn.blur();
    handlers?.onToggleMotionMode?.();
  };

  codexBtn.addEventListener('click', onCodexClick);
  saveBtn.addEventListener('click', onSaveClick);
  motionBtn.addEventListener('click', onMotionClick);
  muteBtn.addEventListener('click', onMuteClick);
  skillBtn0.addEventListener('click', onSkill0Click);
  skillBtn1.addEventListener('click', onSkill1Click);
  skillBtn2.addEventListener('click', onSkill2Click);
  battleActions.addEventListener('mouseover', onSkillPointerOver);
  battleActions.addEventListener('mouseout', onSkillPointerOut);
  battleActions.addEventListener('focusin', onSkillFocusIn);
  battleActions.addEventListener('focusout', onSkillFocusOut);
  partyStrip.addEventListener('mouseover', onPartyPointerOver);
  partyStrip.addEventListener('mouseout', onPartyPointerOut);
  partyStrip.addEventListener('focusin', onPartyFocusIn);
  partyStrip.addEventListener('focusout', onPartyFocusOut);
  partyStrip.addEventListener('wheel', onPartyWheel, { passive: false });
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
  skillInspectBtn.addEventListener('click', onSkillInspectClick);
  battleLogBtn.addEventListener('click', onBattleLogClick);
  pactBtn.addEventListener('click', onPactClick);
  pactSlot.addEventListener('mouseover', onPactTriggerPointerOver);
  pactSlot.addEventListener('mouseout', onPactTriggerPointerOut);
  pactSlot.addEventListener('focusin', onPactTriggerFocusIn);
  pactSlot.addEventListener('focusout', onPactTriggerFocusOut);
  bindingChanceWrap.addEventListener('mouseover', onPactTriggerPointerOver);
  bindingChanceWrap.addEventListener('mouseout', onPactTriggerPointerOut);
  pactPopover.addEventListener('mouseover', onPactPopoverPointerOver);
  pactPopover.addEventListener('mouseout', onPactTriggerPointerOut);
  pactPopover.addEventListener('focusin', onPactTriggerFocusIn);
  pactPopover.addEventListener('focusout', onPactTriggerFocusOut);
  fleeBtn.addEventListener('click', onFleeClick);
  coachDismissBtn.addEventListener('click', onCoachDismissClick);
  relicToastDismissBtn.addEventListener('click', onRelicToastDismissClick);
  document.addEventListener('mousedown', onDocumentPointerDown);
  window.addEventListener('keydown', onWindowKeyDown);
  window.addEventListener('resize', onWindowResize);

  container.appendChild(root);
  container.appendChild(relicToastLayer);

  // =========================================================================
  // Controller API
  // =========================================================================
  let lastIsLiveBattlePhase = false;
  let lastBindingBaseVisible = false;
  let lastBattleCoachBaseVisible = false;
  let lastOnboardingHighlightAction: string | null = null;

  function applyBattleHudAlpha(rawAlpha: number | undefined): void {
    const hudAlpha =
      lastIsLiveBattlePhase && rawAlpha !== undefined && Number.isFinite(rawAlpha)
        ? Math.max(0, Math.min(1, rawAlpha))
        : 1;
    currentBattleHudAlpha = hudAlpha;

    if (hudAlpha <= 0.01) {
      if (!bindingBar.hidden) {
        bindingBar.hidden = true;
      }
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
      if (bindingBar.hidden !== wantBindingHidden) {
        bindingBar.hidden = wantBindingHidden;
      }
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
      if (bindingBar.hidden !== wantBindingHidden) {
        bindingBar.hidden = wantBindingHidden;
      }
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
      skillBtn0.classList.toggle('nc-btn--coach-pulse', highlightSkill0);
      skillBtn1.classList.toggle('nc-btn--coach-pulse', highlightSkill1);
      skillBtn2.classList.toggle('nc-btn--coach-pulse', highlightSkill2);
      pactBtn.classList.toggle('nc-btn--coach-pulse', highlightPact);
    }
    syncSkillInspectButtonState();
    syncTargetInspectButtonState();
    syncBattleLogButtonState();
    if (inspectedPartySlot !== null) {
      syncPartyAffixPopover();
    }
  }

  function setBattleHudAlpha(alpha: number): void {
    if (destroyed || !lastIsLiveBattlePhase) {
      return;
    }
    applyBattleHudAlpha(alpha);
  }

  function clearSkillInspect(): void {
    if (destroyed) {
      return;
    }
    closeSkillPopover();
  }

  function cycleSkillInspect(): number | null {
    if (
      destroyed ||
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
    if (destroyed) {
      return;
    }

    const safeFloor = safeInt(vm.dungeon.floor, 1);
    const safeMaxFloor = safeInt(vm.dungeon.maxFloor, 1);
    const safeTurn = safeInt(vm.dungeon.turn, 0);
    const safePlayerX = safeInt(vm.dungeon.playerX, 0);
    const safePlayerY = safeInt(vm.dungeon.playerY, 0);
    const safeBoundCount = safeInt(vm.codex.boundSpeciesCount, 0);
    const safeTotalSpecies = safeInt(vm.codex.totalSpecies, 0);
    const safeCompletionPct = clampPct(safeInt(vm.codex.completionPct, 0));

    // Top bar (memoized so identical steady frames incur 0 redundant DOM writes)
    const safeHostility =
      vm.dungeon.floorHostility !== undefined ? safeInt(vm.dungeon.floorHostility, 0) : null;
    const safeChasing =
      vm.dungeon.chasingCount !== undefined ? safeInt(vm.dungeon.chasingCount, 0) : 0;
    const showChasing = vm.phase === 'explore' && safeChasing > 0;
    const isPreviewMode = options?.isPreview === true;
    const rawSaveLabel = vm.saveStatusLabel ?? '';
    const saveTone = vm.saveNotice?.tone ?? '';
    const hasExplicitMotion =
      options?.motionMode !== undefined || options?.reducedStimulus !== undefined;
    const existingDatasetMotion =
      container.dataset?.ncMotion === 'reduced' || container.dataset?.ncMotion === 'full'
        ? container.dataset.ncMotion
        : undefined;
    let resolvedOsReduced = options?.osReducedMotion === true;
    let motionMode: 'full' | 'reduced';
    if (options?.motionMode !== undefined) {
      motionMode = options.motionMode;
    } else if (options?.reducedStimulus !== undefined) {
      motionMode = options.reducedStimulus ? 'reduced' : 'full';
    } else if (existingDatasetMotion !== undefined) {
      motionMode = existingDatasetMotion;
    } else {
      resolvedOsReduced = options?.osReducedMotion === true || detectOsReducedMotion();
      // Default always stays `'full'`; OS `prefers-reduced-motion` only lowers shake/flash stimuli.
      motionMode = 'full';
    }
    const isReducedMode = motionMode === 'reduced';
    const nextTopBarKey =
      `${safeFloor}/${safeMaxFloor}\u0000${vm.dungeon.floorTitle}\u0000${safeTurn}\u0000${safeHostility ?? 'n'}\u0000${showChasing ? safeChasing : 0}` +
      `\u0000${vm.seedLabel}\u0000${isPreviewMode ? 1 : 0}\u0000${rawSaveLabel}\u0000${saveTone}` +
      `\u0000${safeBoundCount}/${safeTotalSpecies}/${safeCompletionPct}` +
      `\u0000${isReducedMode ? 1 : 0}\u0000${resolvedOsReduced ? 1 : 0}\u0000${hasExplicitMotion ? 1 : 0}\u0000${vm.audioMuted ? 1 : 0}`;
    if (nextTopBarKey !== lastTopBarKey) {
      lastTopBarKey = nextTopBarKey;
      floorBadge.textContent = `第 ${safeFloor}/${safeMaxFloor} 层`;
      floorTitle.textContent = vm.dungeon.floorTitle;
      turnValue.textContent = String(safeTurn);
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

      seedPill.textContent = vm.seedLabel;
      seedPill.hidden = vm.seedLabel.trim().length === 0;

      previewBadge.hidden = !isPreviewMode;
      if (!isPreviewMode && rawSaveLabel.trim().length > 0) {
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
      root.classList.toggle('nc-hud--reduced-motion', isReducedMode);
      if (container.dataset && hasExplicitMotion) {
        container.dataset.ncMotion = isReducedMode ? 'reduced' : 'full';
        wroteDatasetMotion = true;
      }

      muteBtn.textContent = vm.audioMuted ? '✕ 静音 [M]' : '♪ 音效 [M]';
      muteBtn.setAttribute('aria-pressed', String(vm.audioMuted));
      muteBtn.className = vm.audioMuted ? 'nc-btn nc-btn--active' : 'nc-btn';
    }

    const hasExploreBlockingModal =
      vm.shrineOffer != null ||
      vm.sanctuaryPrompt != null ||
      vm.pendingVault != null ||
      vm.altarOffer != null ||
      vm.eliteTrialOffer != null;
    let nextWhisperKey: string;
    let nextWhisperText = '';
    let nextWhisperClass = 'nc-whisper-bar';
    if (hasExploreBlockingModal) {
      nextWhisperKey = 'hidden';
    } else if (vm.saveNotice && vm.saveNotice.text.trim().length > 0) {
      nextWhisperText = vm.saveNotice.text;
      nextWhisperClass =
        vm.saveNotice.tone === 'warn'
          ? 'nc-whisper-bar nc-whisper-bar--warn'
          : 'nc-whisper-bar nc-whisper-bar--saved';
      nextWhisperKey = `notice\u0000${vm.saveNotice.tone ?? ''}\u0000${nextWhisperText}`;
    } else if (vm.latestEventLine && vm.latestEventLine.trim().length > 0) {
      nextWhisperText = vm.latestEventLine;
      nextWhisperKey = `event\u0000${nextWhisperText}`;
    } else {
      nextWhisperKey = 'hidden';
    }
    if (nextWhisperKey !== lastWhisperKey) {
      lastWhisperKey = nextWhisperKey;
      if (nextWhisperKey === 'hidden') {
        whisperBar.hidden = true;
        whisperBar.title = '';
        whisperBar.removeAttribute('aria-label');
        whisperBar.className = 'nc-whisper-bar';
      } else {
        whisperBar.hidden = false;
        whisperBar.textContent = nextWhisperText;
        whisperBar.title = nextWhisperText;
        whisperBar.setAttribute('aria-label', nextWhisperText);
        whisperBar.className = nextWhisperClass;
      }
    }

    const dpr = getHiDpiRatio();
    if (dpr !== lastRenderedDpr) {
      lastRenderedDpr = dpr;
      syncStaticDprIcons();
    }

    // Auto-collapse top-right Minimap during combat & active battle outro so the stage breathes cleanly
    const hideMinimapInBattle = vm.phase === 'battle' || options?.inBattleOutro === true;
    if (lastMinimapHidden !== hideMinimapInBattle) {
      lastMinimapHidden = hideMinimapInBattle;
      minimapPanel.hidden = hideMinimapInBattle;
      root.classList.toggle('nc-hud--battle', hideMinimapInBattle);
      relicToastLayer.classList.toggle('nc-relic-toast-layer--battle', hideMinimapInBattle);
    }
    const isVictoryRelicToast = vm.phase === 'victory';
    if (lastRelicToastVictory !== isVictoryRelicToast) {
      lastRelicToastVictory = isVictoryRelicToast;
      relicToastLayer.classList.toggle('nc-relic-toast-layer--victory', isVictoryRelicToast);
    }
    lastDungeonView = vm.dungeon;
    if (hideMinimapInBattle) {
      lastFloorTelemetryRef = undefined;
      lastFloorThemeRef = undefined;
    } else {
      const nextCoordText =
        vm.dungeon.floorTelemetry !== undefined
          ? `(${safePlayerX}, ${safePlayerY})`
          : vm.dungeon.exploredPct !== undefined
            ? `(${safePlayerX}, ${safePlayerY}) · ${clampPct(safeInt(vm.dungeon.exploredPct, 0))}%`
            : `(${safePlayerX}, ${safePlayerY})`;
      if (lastMinimapCoordText !== nextCoordText) {
        lastMinimapCoordText = nextCoordText;
        minimapCoord.textContent = nextCoordText;
      }
      renderFloorTelemetry(vm.dungeon.floorTelemetry, vm.dungeon.floorTheme);
      const mmSize = getMinimapCssSize();
      const sameRefAndViewport =
        vm.dungeon === lastMinimapDungeonRef &&
        mmSize.w === lastMinimapW &&
        mmSize.h === lastMinimapH &&
        dpr === lastMinimapDpr &&
        lastMinimapSignature !== '';
      if (!sameRefAndViewport) {
        const hasVault = dungeonHasVault(vm.dungeon);
        if (hasVault !== lastVaultLegendVisible) {
          lastVaultLegendVisible = hasVault;
          if (vaultLegendItem !== null) {
            vaultLegendItem.hidden = !hasVault;
          }
        }
        const hasTrap = dungeonHasTrap(vm.dungeon);
        if (hasTrap !== lastTrapLegendVisible) {
          lastTrapLegendVisible = hasTrap;
          if (trapLegendItem !== null) {
            trapLegendItem.hidden = !hasTrap;
          }
        }
        const hasAltar = dungeonHasAltar(vm.dungeon);
        if (hasAltar !== lastAltarLegendVisible) {
          lastAltarLegendVisible = hasAltar;
          if (altarLegendItem !== null) {
            altarLegendItem.hidden = !hasAltar;
          }
        }
        const hasElite = dungeonHasElite(vm.dungeon);
        if (hasElite !== lastEliteLegendVisible) {
          lastEliteLegendVisible = hasElite;
          if (eliteLegendItem !== null) {
            eliteLegendItem.hidden = !hasElite;
          }
        }
        const hasSecret = dungeonHasSecret(vm.dungeon);
        if (hasSecret !== lastSecretLegendVisible) {
          lastSecretLegendVisible = hasSecret;
          if (secretLegendItem !== null) {
            secretLegendItem.hidden = !hasSecret;
          }
        }
        const visibleLegendCount =
          6 +
          (hasVault ? 1 : 0) +
          (hasTrap ? 1 : 0) +
          (hasAltar ? 1 : 0) +
          (hasElite ? 1 : 0) +
          (hasSecret ? 1 : 0);
        const isDenseLegend = visibleLegendCount > 6;
        if (isDenseLegend !== lastLegendDense) {
          lastLegendDense = isDenseLegend;
          minimapLegend.classList.toggle('nc-minimap-legend--dense', isDenseLegend);
        }
        const minimapSig = buildMinimapSig(vm.dungeon, mmSize, dpr);
        lastMinimapW = mmSize.w;
        lastMinimapH = mmSize.h;
        lastMinimapDpr = dpr;
        lastMinimapDungeonRef = vm.dungeon;
        if (minimapSig !== lastMinimapSignature) {
          lastMinimapSignature = minimapSig;
          renderMinimap(minimapCanvas, vm.dungeon);
        }
      }
    }

    // Party 3 fixed slots (per-slot signature memoization skips redundant DOM writes when unchanged)
    const suppressHitFeedback =
      isReducedMode ||
      options?.reducedStimulus === true ||
      (resolvedOsReduced && options?.reducedStimulus !== false);
    const inBattleNow = vm.phase === 'battle' || vm.battle !== null;
    const inBattleChanged = lastInBattleForParty !== null && lastInBattleForParty !== inBattleNow;
    lastInBattleForParty = inBattleNow;
    lastSuppressHitFeedback = suppressHitFeedback;
    hasRenderedParty = true;
    lastPartyUnits = vm.party;
    syncPartySlots(vm.party, dpr, suppressHitFeedback, inBattleChanged);

    // Relics & Active Relic Synergy Pills
    renderRelics(vm.relics, dpr);
    renderRelicSynergies(vm.relicSynergies);

    // First-minute onboarding coach strip & action button pulse highlight
    const rawOnboarding = options?.isPreview === true ? null : (vm.onboarding ?? null);
    const activeOnboarding =
      rawOnboarding !== null && rawOnboarding.text.trim().length > 0 ? rawOnboarding : null;
    const isBattleCoach = activeOnboarding !== null && activeOnboarding.mode !== 'explore';

    // Contextual Battle Binding Telemetry & Actions (suppress pact hint while Battle-1 coach is visible)
    lastIsBattlePhase =
      vm.phase === 'battle' &&
      vm.battle !== null &&
      vm.battle.binding !== null &&
      options?.inBattleOutro !== true;
    lastIsPartyBattlePhase =
      vm.phase === 'battle' && vm.battle !== null && options?.inBattleOutro !== true;
    const nextIsLiveBattlePhase =
      vm.phase === 'battle' && options?.isPreview !== true && options?.inBattleOutro !== true;
    currentBattleHudAlpha =
      nextIsLiveBattlePhase &&
      options?.battleHudAlpha !== undefined &&
      Number.isFinite(options.battleHudAlpha)
        ? Math.max(0, Math.min(1, options.battleHudAlpha))
        : 1;
    if (vm.phase !== 'battle' || vm.battle === null) {
      resetBattleLogCache();
      closeBattleLogDrawer();
    }
    renderBinding(vm.battle, isBattleCoach, vm.codex);

    // Shrine relic acquisition toast (non-blocking top-center banner; suppressed while explore blocking modals are open; memoized)
    const activeRelicToast = hasExploreBlockingModal ? null : (vm.relicToast ?? null);
    const hasRelicToast = activeRelicToast !== null && activeRelicToast.name.trim().length > 0;
    const nextRelicToastKey = hasRelicToast
      ? `${activeRelicToast.category}\u0000${activeRelicToast.name.trim()}\u0000${safeInt(activeRelicToast.totalRelics, 1)}\u0000${activeRelicToast.upside}\u0000${activeRelicToast.downside}`
      : 'hidden';
    if (nextRelicToastKey !== lastRelicToastKey) {
      lastRelicToastKey = nextRelicToastKey;
      if (hasRelicToast) {
        relicToastEl.hidden = false;
        relicToastEl.className = `nc-relic-toast nc-relic-toast--${activeRelicToast.category} nc-panel-frame`;
        relicToastTag.textContent = `❖ 启封遗物 · ${getSafeRelicCategoryLabel(activeRelicToast.category)}`;
        relicToastName.textContent = `「${activeRelicToast.name.trim()}」`;
        relicToastCount.textContent = `第 ${safeInt(activeRelicToast.totalRelics, 1)} 件`;
        relicToastUpside.textContent = `▲ 增益：${activeRelicToast.upside}`;
        relicToastDownside.textContent = `▼ 代价：${activeRelicToast.downside}`;
      } else {
        relicToastEl.hidden = true;
      }
      root.classList.toggle('nc-hud--relic-toast-open', hasRelicToast);
    }

    const nextCoachKey =
      activeOnboarding !== null
        ? `${activeOnboarding.mode}\u0000${activeOnboarding.stepTag}\u0000${activeOnboarding.text.trim()}`
        : 'hidden';
    if (nextCoachKey !== lastCoachKey) {
      lastCoachKey = nextCoachKey;
      if (activeOnboarding !== null) {
        coachStrip.hidden = false;
        coachStrip.className =
          activeOnboarding.mode === 'explore'
            ? 'nc-coach-strip nc-coach-strip--explore'
            : 'nc-coach-strip nc-coach-strip--battle';
        coachTag.textContent = activeOnboarding.stepTag;
        coachText.textContent = activeOnboarding.text.trim();
      } else {
        coachStrip.hidden = true;
      }
      root.classList.toggle(
        'nc-hud--explore-coach-open',
        activeOnboarding !== null && activeOnboarding.mode === 'explore',
      );
    }

    // Sync BattleEntranceDirector hudAlpha so battle HUD never pops over the opaque ink-wash wipe
    // and stays non-interactive while fading in during entrance arrival.
    lastIsLiveBattlePhase =
      vm.phase === 'battle' && options?.isPreview !== true && options?.inBattleOutro !== true;
    lastBindingBaseVisible = vm.battle != null && vm.battle.binding != null;
    lastBattleCoachBaseVisible = isBattleCoach;
    lastOnboardingHighlightAction = activeOnboarding?.highlightAction ?? null;

    applyBattleHudAlpha(options?.battleHudAlpha);
  }

  function destroy(): void {
    if (destroyed) {
      return;
    }
    destroyed = true;
    for (const slot of partySlots) {
      slot.button.removeEventListener('click', slot.onClick);
    }
    codexBtn.removeEventListener('click', onCodexClick);
    saveBtn.removeEventListener('click', onSaveClick);
    motionBtn.removeEventListener('click', onMotionClick);
    muteBtn.removeEventListener('click', onMuteClick);
    skillBtn0.removeEventListener('click', onSkill0Click);
    skillBtn1.removeEventListener('click', onSkill1Click);
    skillBtn2.removeEventListener('click', onSkill2Click);
    battleActions.removeEventListener('mouseover', onSkillPointerOver);
    battleActions.removeEventListener('mouseout', onSkillPointerOut);
    battleActions.removeEventListener('focusin', onSkillFocusIn);
    battleActions.removeEventListener('focusout', onSkillFocusOut);
    partyStrip.removeEventListener('mouseover', onPartyPointerOver);
    partyStrip.removeEventListener('mouseout', onPartyPointerOut);
    partyStrip.removeEventListener('focusin', onPartyFocusIn);
    partyStrip.removeEventListener('focusout', onPartyFocusOut);
    partyStrip.removeEventListener('wheel', onPartyWheel);
    targetBtn.removeEventListener('click', onTargetClick);
    targetInspectBtn.removeEventListener('click', onTargetInspectClick);
    targetInspectBtn.removeEventListener('mouseover', onTargetInspectPointerOver);
    targetInspectBtn.removeEventListener('mouseout', onTargetInspectPointerOut);
    targetInspectBtn.removeEventListener('focusin', onTargetInspectFocusIn);
    targetInspectBtn.removeEventListener('focusout', onTargetInspectFocusOut);
    targetPopover.removeEventListener('mouseover', onTargetPopoverPointerOver);
    targetPopover.removeEventListener('mouseout', onTargetInspectPointerOut);
    targetPopover.removeEventListener('focusin', onTargetInspectFocusIn);
    targetPopover.removeEventListener('focusout', onTargetInspectFocusOut);
    clearTargetInspectorHoverCloseTimer();
    skillInspectBtn.removeEventListener('click', onSkillInspectClick);
    battleLogBtn.removeEventListener('click', onBattleLogClick);
    pactBtn.removeEventListener('click', onPactClick);
    pactSlot.removeEventListener('mouseover', onPactTriggerPointerOver);
    pactSlot.removeEventListener('mouseout', onPactTriggerPointerOut);
    pactSlot.removeEventListener('focusin', onPactTriggerFocusIn);
    pactSlot.removeEventListener('focusout', onPactTriggerFocusOut);
    bindingChanceWrap.removeEventListener('mouseover', onPactTriggerPointerOver);
    bindingChanceWrap.removeEventListener('mouseout', onPactTriggerPointerOut);
    pactPopover.removeEventListener('mouseover', onPactPopoverPointerOver);
    pactPopover.removeEventListener('mouseout', onPactTriggerPointerOut);
    pactPopover.removeEventListener('focusin', onPactTriggerFocusIn);
    pactPopover.removeEventListener('focusout', onPactTriggerFocusOut);
    clearPactPopoverHoverCloseTimer();
    fleeBtn.removeEventListener('click', onFleeClick);
    coachDismissBtn.removeEventListener('click', onCoachDismissClick);
    relicToastDismissBtn.removeEventListener('click', onRelicToastDismissClick);
    relicList.removeEventListener('click', onRelicClick);
    relicList.removeEventListener('mouseover', onRelicPointerOver);
    synergyStrip.removeEventListener('click', onSynergyClick);
    synergyStrip.removeEventListener('mouseover', onSynergyPointerOver);
    synergyStrip.removeEventListener('focusin', onSynergyFocusIn);
    synergyStrip.removeEventListener('scroll', syncSynergyStripOverflow);
    relicDownsideBadge.removeEventListener('click', onDownsideClick);
    relicDownsideBadge.removeEventListener('mouseover', onDownsidePointerOver);
    relicDownsideBadge.removeEventListener('focusin', onDownsideFocusIn);
    relicPanel.removeEventListener('mouseout', onRelicPanelPointerOut);
    relicList.removeEventListener('focusin', onRelicFocusIn);
    relicPanel.removeEventListener('focusout', onRelicPanelFocusOut);
    document.removeEventListener('mousedown', onDocumentPointerDown);
    window.removeEventListener('keydown', onWindowKeyDown);
    if (pendingResizeRafId !== null) {
      if (typeof window !== 'undefined' && typeof window.cancelAnimationFrame === 'function') {
        window.cancelAnimationFrame(pendingResizeRafId);
      }
      pendingResizeRafId = null;
    }
    window.removeEventListener('resize', onWindowResize);
    if (wroteDatasetMotion && container.dataset) {
      delete container.dataset.ncMotion;
    }
    clearRelicList();
    lastRelicSynergySignature = '';
    synergyStrip.hidden = true;
    synergyStrip.classList.remove('nc-synergy-strip--dense');
    synergyStrip.classList.remove('nc-synergy-strip--overflow');
    synergyStrip.replaceChildren();
    synergyButtonByTag.clear();
    currentActiveSynergies = [];
    currentActiveDownsides = [];
    lastRelicDownsideKey = 'hidden';
    relicDownsideBadge.hidden = true;
    relicPanel.classList.remove('nc-relic-panel--has-synergies');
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
    lastSynergyStripOverflow = false;
    lastTopBarKey = '';
    lastMinimapHidden = null;
    lastMinimapCoordText = '';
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
    lastSkillSlotKeys.fill('');
    lastTargetBtnKey = 'hidden';
    lastBattleActionsDense = false;
    lastPactBtnKey = '';
    lastFleeBtnKey = '';
    lastBattleActionHintKey = 'hidden';
    lastCoachPulseMask = 0;
    lastBattleTargetKey = '';
    lastDungeonView = null;
    lastMinimapDungeonRef = null;
    hasRenderedParty = false;
    lastPartyUnits = [];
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
    currentActiveSkills = [];
    currentActiveAllyElement = null;
    currentInspectedBattle = null;
    lastTargetInspectBtnVisible = false;
    lastTargetInspectBtnActive = false;
    lastTargetMemoBattleRef = null;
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
    currentBattleHudAlpha = 1;
    resetBattleLogCache();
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
      clearPartySlotSwitchBadge(slot);
      clearPartySlotEotBadge(slot);
      releaseCanvas(slot.portraitCanvas);
      releaseCanvas(slot.elementCanvas);
      releaseCanvas(slot.clanCanvas);
      releaseCanvas(slot.shieldCanvas);
      releaseCanvas(slot.weaknessCanvas);
      releaseCanvas(slot.chargeCanvas);
    }
    closeSkillPopover();
    closeTargetPopover();
    closeBattleLogDrawer();
    closePactPopover();
    closePartyAffixPopover();
    relicToastLayer.remove();
    root.remove();
  }

  return { update, setBattleHudAlpha, cycleSkillInspect, clearSkillInspect, destroy };
}
