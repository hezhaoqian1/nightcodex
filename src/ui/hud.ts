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
  BattleView,
  CodexView,
  DungeonView,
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
const MAX_MINIMAP_CELLS = 65536;
const PARTY_SLOT_COUNT = 3;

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

function hasConcreteRelicDownside(relic: RelicView | NormalizedHudRelic): boolean {
  if (relic == null) {
    return false;
  }
  const safeCharges =
    relic.charges === null || relic.charges === undefined
      ? null
      : safeBoundedHudInt(relic.charges, 0, MAX_HUD_RELIC_CHARGES, 0);
  if (relic.active !== true || (safeCharges !== null && safeCharges <= 0)) {
    return false;
  }
  const raw = typeof relic.downside === 'string' ? sanitizeHudControlChars(relic.downside).trim() : '';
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
  if (canvas.style) {
    if (canvas.style.width !== cssWStr) {
      canvas.style.width = cssWStr;
    }
    if (canvas.style.height !== cssHStr) {
      canvas.style.height = cssHStr;
    }
  }

  const ctx = typeof canvas.getContext === 'function' ? canvas.getContext('2d') : null;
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

const MAX_HUD_SAFE_INT = 999_999;

function safeInt(
  value: unknown,
  min = 0,
  fallback = min,
  max = MAX_HUD_SAFE_INT,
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

function safeSignedInt(value: number, fallback = 0): number {
  if (!Number.isFinite(value)) {
    return fallback;
  }
  return Math.round(value);
}

function safeTrim(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

const HUD_SIG_FIELD = '\u001f';
const HUD_SIG_REC = '\u001e';
const HUD_SIG_SUB = '\u001d';
const EMPTY_FACTOR_BONUS_KEY = `0${HUD_SIG_FIELD}0`;
const MAX_BONUS_DETAIL_SCAN = 16;
const MAX_HUD_PCT = 999;
const MAX_HUD_HOSTILITY = 9999;
const MAX_HUD_CLAN_COUNT = 9;
const MAX_HUD_AFFIX_SCAN = 16;
const MAX_HUD_STATUS_SCAN = 16;
const MAX_HUD_STATUS_VAL = 999;
const MAX_HUD_BATTLE_UNIT_SCAN = 16;
const MAX_HUD_CODEX_SCAN = 256;
const MAX_HUD_RELIC_SCAN = 256;
const MAX_HUD_SYNERGY_SCAN = 32;
const MAX_HUD_SYNERGY_TAG_SCAN = 16;
const MAX_HUD_RELIC_CHARGES = 999;
const MAX_HUD_SYNERGY_COUNT = 99;
const DEFAULT_RELIC_UPSIDE_FALLBACK = '被动遗物效果生效中';
const DEFAULT_RELIC_DOWNSIDE_FALLBACK = '无额外代价';
const HUD_CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;
const HUD_CONTROL_CHAR_GLOBAL_RE = /[\u0000-\u001f\u007f]+/g;

type SafeAffixPolarity = UnitView['affixes'][number]['polarity'] | 'neutral';

interface NormalizedHudAffix {
  readonly id: string;
  readonly name: string;
  readonly summary: string;
  readonly polarity: SafeAffixPolarity;
}

interface NormalizedHudSwitchForecast {
  readonly matchup: 'advantage' | 'disadvantage' | 'neutral';
  readonly badgeTone: SwitchBadgeTone;
  readonly highRisk: boolean;
  readonly lethalRisk: boolean;
  readonly badgeLabel: string;
  readonly tooltip: string;
}

interface NormalizedHudEotWarning {
  readonly totalDamage: number;
  readonly netHpDamage: number;
  readonly lethalRisk: boolean;
  readonly badgeLabel: string;
  readonly tooltip: string;
}

interface NormalizedHudStatus {
  readonly id: string;
  readonly shortLabel: string;
  readonly label: string;
  readonly tooltip: string;
  readonly tone: StatusTone;
  readonly stacks: number;
  readonly duration: number;
}

interface NormalizedHudClanTelemetry {
  readonly corrodeDefShred: number;
  readonly corrodeEotDamage: number;
  readonly sealSlow: number;
  readonly emberBonusPct: number;
}

interface NormalizedHudRelicSynergyTag {
  readonly tag: string;
  readonly label: string;
}

interface NormalizedHudRelic {
  readonly id: string;
  readonly rawId: string;
  readonly name: string;
  readonly category: RelicView['category'] | null;
  readonly upside: string;
  readonly downside: string;
  readonly charges: number | null;
  readonly active: boolean;
  readonly synergyTags: readonly NormalizedHudRelicSynergyTag[];
}

interface NormalizedHudSynergy {
  readonly tag: string;
  readonly label: string;
  readonly count: number;
  readonly tier: 1 | 2;
  readonly pillLabel: string;
  readonly activeBonusSummary: string;
  readonly nextBonusSummary: string;
  readonly tooltip: string;
}

const EMPTY_NORMALIZED_AFFIXES: readonly NormalizedHudAffix[] = [];
const EMPTY_NORMALIZED_STATUSES: readonly NormalizedHudStatus[] = [];
const EMPTY_NORMALIZED_RELICS: readonly NormalizedHudRelic[] = [];
const EMPTY_NORMALIZED_SYNERGIES: readonly NormalizedHudSynergy[] = [];

function isPlainHudRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function getOwnHudProp(rec: Record<string, unknown>, key: string): unknown {
  return Object.prototype.hasOwnProperty.call(rec, key) ? rec[key] : undefined;
}

function sanitizeHudControlChars(raw: string): string {
  if (raw.length === 0 || !HUD_CONTROL_CHAR_RE.test(raw)) {
    return raw;
  }
  return raw.replace(HUD_CONTROL_CHAR_GLOBAL_RE, ' ');
}

function readOwnHudString(rec: Record<string, unknown>, key: string): string {
  const val = getOwnHudProp(rec, key);
  return typeof val === 'string' ? sanitizeHudControlChars(val).trim() : '';
}

function safeBoundedHudInt(value: unknown, min: number, max: number, fallback = min): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return fallback;
  }
  const rounded = Math.round(value);
  if (rounded < min) {
    return min;
  }
  if (rounded > max) {
    return max;
  }
  return rounded === 0 ? 0 : rounded;
}

function safeBoundedHudSignedInt(value: unknown, min: number, max: number, fallback = 0): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return fallback;
  }
  const rounded = Math.round(value);
  if (rounded < min) {
    return min;
  }
  if (rounded > max) {
    return max;
  }
  return rounded === 0 ? 0 : rounded;
}

function resolveSafeMatchupTone(tone: unknown): 'advantage' | 'disadvantage' | 'neutral' {
  if (tone === 'advantage' || tone === 'disadvantage' || tone === 'neutral') {
    return tone;
  }
  return 'neutral';
}

function resolveSafeSwitchBadgeTone(value: unknown): SwitchBadgeTone | null {
  if (
    value === 'advantage' ||
    value === 'disadvantage' ||
    value === 'risk' ||
    value === 'lethal'
  ) {
    return value;
  }
  return null;
}

function resolveSafeStatusTone(value: unknown): StatusTone {
  if (
    value === 'corrode' ||
    value === 'seal' ||
    value === 'echo' ||
    value === 'ember' ||
    value === 'debuff'
  ) {
    return value;
  }
  return 'debuff';
}

function resolveSafeAffixPolarity(value: unknown): SafeAffixPolarity {
  if (value === 'positive' || value === 'tradeoff' || value === 'cursed') {
    return value;
  }
  return 'neutral';
}

function resolveSafeRelicCategory(value: unknown): RelicView['category'] | null {
  return getSafeRelicCategory(value);
}

function normalizeSafeSwitchForecast(raw: unknown): NormalizedHudSwitchForecast | null {
  if (!isPlainHudRecord(raw)) {
    return null;
  }
  const badgeLabel = readOwnHudString(raw, 'badgeLabel');
  const tooltip = readOwnHudString(raw, 'tooltip');
  if (badgeLabel.length === 0 && tooltip.length === 0) {
    return null;
  }
  const matchup = resolveSafeMatchupTone(getOwnHudProp(raw, 'matchup'));
  const lethalRisk = getOwnHudProp(raw, 'lethalRisk') === true;
  const highRisk = getOwnHudProp(raw, 'highRisk') === true;
  const explicitTone = resolveSafeSwitchBadgeTone(getOwnHudProp(raw, 'badgeTone'));
  const badgeTone: SwitchBadgeTone =
    explicitTone ??
    (lethalRisk
      ? 'lethal'
      : matchup === 'disadvantage'
        ? 'disadvantage'
        : matchup === 'advantage'
          ? 'advantage'
          : 'risk');
  return {
    matchup,
    badgeTone,
    highRisk,
    lethalRisk,
    badgeLabel,
    tooltip,
  };
}

function normalizeSafeEotWarning(raw: unknown): NormalizedHudEotWarning | null {
  if (!isPlainHudRecord(raw)) {
    return null;
  }
  const totalDamage = safeBoundedHudInt(getOwnHudProp(raw, 'totalDamage'), 0, 999999, 0);
  const netHpDamage = safeBoundedHudInt(getOwnHudProp(raw, 'netHpDamage'), 0, 999999, 0);
  const lethalRisk = getOwnHudProp(raw, 'lethalRisk') === true;
  const badgeLabel = readOwnHudString(raw, 'badgeLabel');
  const tooltip = readOwnHudString(raw, 'tooltip');
  if (badgeLabel.length === 0 && tooltip.length === 0 && totalDamage <= 0) {
    return null;
  }
  return {
    totalDamage,
    netHpDamage,
    lethalRisk,
    badgeLabel,
    tooltip,
  };
}

function normalizeSafePartyStatuses(rawStatuses: unknown): readonly NormalizedHudStatus[] {
  if (!Array.isArray(rawStatuses) || rawStatuses.length === 0) {
    return EMPTY_NORMALIZED_STATUSES;
  }
  const out: NormalizedHudStatus[] = [];
  const scanLimit = Math.min(rawStatuses.length, MAX_HUD_STATUS_SCAN);
  for (let i = 0; i < scanLimit; i += 1) {
    if (!Object.prototype.hasOwnProperty.call(rawStatuses, i)) {
      continue;
    }
    const rawSt: unknown = rawStatuses[i];
    if (!isPlainHudRecord(rawSt)) {
      continue;
    }
    const id = readOwnHudString(rawSt, 'id');
    const shortLabel = readOwnHudString(rawSt, 'shortLabel');
    const label = readOwnHudString(rawSt, 'label');
    const tooltip = readOwnHudString(rawSt, 'tooltip');
    const resolvedShortLabel = shortLabel.length > 0 ? shortLabel : label;
    const stacks = safeBoundedHudInt(getOwnHudProp(rawSt, 'stacks'), 0, MAX_HUD_STATUS_VAL, 0);
    if (resolvedShortLabel.length === 0 || stacks <= 0) {
      continue;
    }
    const duration = safeBoundedHudInt(getOwnHudProp(rawSt, 'duration'), 0, MAX_HUD_STATUS_VAL, 0);
    const tone = resolveSafeStatusTone(getOwnHudProp(rawSt, 'tone'));
    out.push({
      id,
      shortLabel: resolvedShortLabel,
      label,
      tooltip,
      tone,
      stacks,
      duration,
    });
  }
  return out;
}

function normalizeSafeClanTelemetry(raw: unknown): NormalizedHudClanTelemetry | null {
  if (!isPlainHudRecord(raw)) {
    return null;
  }
  return {
    corrodeDefShred: safeBoundedHudInt(getOwnHudProp(raw, 'corrodeDefShred'), 0, 9999, 0),
    corrodeEotDamage: safeBoundedHudInt(getOwnHudProp(raw, 'corrodeEotDamage'), 0, 9999, 0),
    sealSlow: safeBoundedHudInt(getOwnHudProp(raw, 'sealSlow'), 0, 9999, 0),
    emberBonusPct: safeBoundedHudInt(getOwnHudProp(raw, 'emberBonusPct'), 0, MAX_HUD_PCT, 0),
  };
}

function normalizeSafePartyAffixes(rawAffixes: unknown): readonly NormalizedHudAffix[] {
  if (!Array.isArray(rawAffixes) || rawAffixes.length === 0) {
    return EMPTY_NORMALIZED_AFFIXES;
  }
  const out: NormalizedHudAffix[] = [];
  const scanLimit = Math.min(rawAffixes.length, MAX_HUD_AFFIX_SCAN);
  for (let i = 0; i < scanLimit; i += 1) {
    if (!Object.prototype.hasOwnProperty.call(rawAffixes, i)) {
      continue;
    }
    const raw: unknown = rawAffixes[i];
    if (!isPlainHudRecord(raw)) {
      continue;
    }
    const id = readOwnHudString(raw, 'id');
    const name = readOwnHudString(raw, 'name');
    const summary = readOwnHudString(raw, 'summary');
    const polarity = resolveSafeAffixPolarity(getOwnHudProp(raw, 'polarity'));
    if (id.length === 0 && name.length === 0 && summary.length === 0) {
      continue;
    }
    const safeName = name.length > 0 ? name : id.length > 0 ? id : '词条';
    const safeId = id.length > 0 ? id : `affix_${i}`;
    out.push({
      id: safeId,
      name: safeName,
      summary,
      polarity,
    });
  }
  return out;
}

function normalizeSafeRelics(rawRelics: unknown): readonly NormalizedHudRelic[] {
  if (!Array.isArray(rawRelics) || rawRelics.length === 0) {
    return EMPTY_NORMALIZED_RELICS;
  }
  const out: NormalizedHudRelic[] = [];
  let firstId: string | null = null;
  let seenIds: Set<string> | null = null;
  const scanLimit = Math.min(rawRelics.length, MAX_HUD_RELIC_SCAN);
  for (let i = 0; i < scanLimit; i += 1) {
    if (!Object.prototype.hasOwnProperty.call(rawRelics, i)) {
      continue;
    }
    const raw: unknown = rawRelics[i];
    if (!isPlainHudRecord(raw)) {
      continue;
    }
    const rawId = readOwnHudString(raw, 'id');
    const rawName = readOwnHudString(raw, 'name');
    const upside = readOwnHudString(raw, 'upside');
    const downside = readOwnHudString(raw, 'downside');
    if (rawId.length === 0 && rawName.length === 0 && upside.length === 0 && downside.length === 0) {
      continue;
    }
    const baseId = rawId.length > 0 ? rawId : `relic_${i}`;
    let safeId = baseId;
    if (out.length === 0) {
      firstId = safeId;
    } else {
      if (seenIds === null) {
        seenIds = new Set<string>();
        if (firstId !== null) {
          seenIds.add(firstId);
        }
      }
      if (seenIds.has(safeId)) {
        let suffix = i;
        safeId = `${baseId}#${suffix}`;
        while (seenIds.has(safeId)) {
          suffix += 1;
          safeId = `${baseId}#${suffix}`;
        }
      }
      seenIds.add(safeId);
    }
    const safeName = rawName.length > 0 ? rawName : rawId.length > 0 ? rawId : '无名遗物';
    const category = resolveSafeRelicCategory(getOwnHudProp(raw, 'category'));
    const rawCharges = getOwnHudProp(raw, 'charges');
    const charges =
      rawCharges === null || rawCharges === undefined
        ? null
        : safeBoundedHudInt(rawCharges, 0, MAX_HUD_RELIC_CHARGES, 0);
    const active = getOwnHudProp(raw, 'active') === true;

    const rawTags = getOwnHudProp(raw, 'synergyTags');
    const synergyTags: NormalizedHudRelicSynergyTag[] = [];
    if (Array.isArray(rawTags)) {
      const tagLimit = Math.min(rawTags.length, MAX_HUD_SYNERGY_TAG_SCAN);
      for (let j = 0; j < tagLimit; j += 1) {
        if (!Object.prototype.hasOwnProperty.call(rawTags, j)) {
          continue;
        }
        const rawTag: unknown = rawTags[j];
        if (!isPlainHudRecord(rawTag)) {
          continue;
        }
        const tag = readOwnHudString(rawTag, 'tag');
        const label = readOwnHudString(rawTag, 'label');
        if (tag.length === 0 && label.length === 0) {
          continue;
        }
        synergyTags.push({
          tag: tag.length > 0 ? tag : label,
          label: label.length > 0 ? label : tag,
        });
      }
    }

    out.push({
      id: safeId,
      rawId,
      name: safeName,
      category,
      upside,
      downside,
      charges,
      active,
      synergyTags,
    });
  }
  return out;
}

function normalizeSafeSynergies(rawSynergies: unknown): readonly NormalizedHudSynergy[] {
  if (!Array.isArray(rawSynergies) || rawSynergies.length === 0) {
    return EMPTY_NORMALIZED_SYNERGIES;
  }
  const out: NormalizedHudSynergy[] = [];
  let firstTag: string | null = null;
  let seenTags: Set<string> | null = null;
  const scanLimit = Math.min(rawSynergies.length, MAX_HUD_SYNERGY_SCAN);
  for (let i = 0; i < scanLimit; i += 1) {
    if (!Object.prototype.hasOwnProperty.call(rawSynergies, i)) {
      continue;
    }
    const raw: unknown = rawSynergies[i];
    if (!isPlainHudRecord(raw)) {
      continue;
    }
    const rawTier = getOwnHudProp(raw, 'tier');
    if (rawTier !== 1 && rawTier !== 2) {
      continue;
    }
    const rawTag = readOwnHudString(raw, 'tag');
    const rawLabel = readOwnHudString(raw, 'label');
    const pillLabel = readOwnHudString(raw, 'pillLabel');
    const tooltip = readOwnHudString(raw, 'tooltip');
    const activeBonusSummary = readOwnHudString(raw, 'activeBonusSummary');
    const nextBonusSummary = readOwnHudString(raw, 'nextBonusSummary');
    if (rawTag.length === 0 && rawLabel.length === 0 && pillLabel.length === 0) {
      continue;
    }
    const baseTag = rawTag.length > 0 ? rawTag : `synergy_${i}`;
    let safeTag = baseTag;
    if (out.length === 0) {
      firstTag = safeTag;
    } else {
      if (seenTags === null) {
        seenTags = new Set<string>();
        if (firstTag !== null) {
          seenTags.add(firstTag);
        }
      }
      if (seenTags.has(safeTag)) {
        let suffix = i;
        safeTag = `${baseTag}#${suffix}`;
        while (seenTags.has(safeTag)) {
          suffix += 1;
          safeTag = `${baseTag}#${suffix}`;
        }
      }
      seenTags.add(safeTag);
    }
    const label = rawLabel.length > 0 ? rawLabel : rawTag.length > 0 ? rawTag : '共鸣';
    const fallbackCount = rawTier === 2 ? 3 : 2;
    const count = safeBoundedHudInt(
      getOwnHudProp(raw, 'count'),
      fallbackCount,
      MAX_HUD_SYNERGY_COUNT,
      fallbackCount,
    );
    out.push({
      tag: safeTag,
      label,
      count,
      tier: rawTier,
      pillLabel,
      activeBonusSummary,
      nextBonusSummary,
      tooltip,
    });
  }
  return out;
}

function isEditableEventTarget(target: EventTarget | null): boolean {
  if (!isDomHtmlElement(target)) {
    return false;
  }
  const tag = target.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') {
    return true;
  }
  return target.isContentEditable === true;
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
  if (!isPlainHudRecord(dungeon)) {
    return;
  }
  const { w: minimapW, h: minimapH } = getMinimapCssSize();
  const ctx = prepareCanvas(canvas, minimapW, minimapH);
  if (!ctx) {
    return;
  }

  const dungeonRec = dungeon as unknown as Record<string, unknown>;
  const resolvedFloor = resolveFloorNumber(
    typeof getOwnHudProp(dungeonRec, 'floor') === 'number' ? dungeon.floor : 1,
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

  const cols = safeInt(getOwnHudProp(dungeonRec, 'width'), 1);
  const rows = safeInt(getOwnHudProp(dungeonRec, 'height'), 1);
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

  // Pre-index walkable state into a reusable scratch grid (zero per-redraw Uint8Array churn)
  if (minimapWalkableGridScratch.length < totalCells) {
    minimapWalkableGridScratch = new Uint8Array(totalCells);
  } else {
    minimapWalkableGridScratch.fill(0, 0, totalCells);
  }
  const walkableGrid = minimapWalkableGridScratch;
  const rawCells = getOwnHudProp(dungeonRec, 'cells');
  const cells = Array.isArray(rawCells) ? (rawCells as readonly DungeonView['cells'][number][]) : [];
  const cellScanLimit = Math.min(cells.length, MAX_MINIMAP_CELLS);
  for (let i = 0; i < cellScanLimit; i += 1) {
    if (!Object.prototype.hasOwnProperty.call(cells, i)) {
      continue;
    }
    const cell = cells[i];
    if (
      !isPlainHudRecord(cell) ||
      !Number.isInteger(cell.x) ||
      !Number.isInteger(cell.y) ||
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
    for (let i = 0; i < cellScanLimit; i += 1) {
      if (!Object.prototype.hasOwnProperty.call(cells, i)) {
        continue;
      }
      const cell = cells[i];
      if (
        !isPlainHudRecord(cell) ||
        !Number.isInteger(cell.x) ||
        !Number.isInteger(cell.y) ||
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
  shieldBarTransform: string;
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
  if (contentWrap.style) {
    contentWrap.style.display = 'none';
  }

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
  const hpBar = createEl('div', 'nc-bar-hp');
  const shieldBar = createEl('div', 'nc-bar-shield');
  if (hpBar.style) {
    hpBar.style.transform = 'scaleX(0)';
  }
  if (shieldBar.style) {
    shieldBar.style.transform = 'translateX(0%) scaleX(0)';
  }
  shieldBar.hidden = true;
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
    shieldBarTransform: 'translateX(0%) scaleX(0)',
  };
}

function safeSetAttr(el: Element | null | undefined, name: string, value: string): void {
  if (el && typeof el.setAttribute === 'function') {
    el.setAttribute(name, value);
  }
}

function safeRemoveAttr(el: HTMLElement, name: string): void {
  if (typeof el.removeAttribute === 'function') {
    el.removeAttribute(name);
  }
}

function safeAddClass(el: HTMLElement, token: string): void {
  if (!token) {
    return;
  }
  if (el.classList && typeof el.classList.add === 'function') {
    el.classList.add(token);
    return;
  }
  const tokens = typeof el.className === 'string' ? el.className.split(/\s+/).filter(Boolean) : [];
  if (!tokens.includes(token)) {
    tokens.push(token);
    el.className = tokens.join(' ');
  }
}

function safeRemoveClass(el: HTMLElement, token: string): void {
  if (!token) {
    return;
  }
  if (el.classList && typeof el.classList.remove === 'function') {
    el.classList.remove(token);
    return;
  }
  const tokens = typeof el.className === 'string' ? el.className.split(/\s+/).filter(Boolean) : [];
  if (tokens.includes(token)) {
    el.className = tokens.filter((t) => t !== token).join(' ');
  }
}

function safeToggleClass(el: HTMLElement, token: string, force: boolean): void {
  if (!token) {
    return;
  }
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

function safeReplaceChildren(el: HTMLElement, nodes: readonly Node[]): void {
  if (typeof el.replaceChildren === 'function') {
    el.replaceChildren(...nodes);
    return;
  }
  safeClearChildren(el);
  for (let i = 0; i < nodes.length; i += 1) {
    el.appendChild(nodes[i]!);
  }
}

function safeRemoveNode(el: HTMLElement): void {
  if (typeof el.remove === 'function') {
    el.remove();
  } else if (el.parentNode && typeof el.parentNode.removeChild === 'function') {
    el.parentNode.removeChild(el);
  }
}

function isDomElement(value: unknown): value is Element {
  if (value === null || typeof value !== 'object') {
    return false;
  }
  if (typeof (value as { readonly closest?: unknown }).closest !== 'function') {
    return false;
  }
  if (typeof Element === 'function') {
    return value instanceof Element;
  }
  return true;
}

function isDomHtmlElement(value: unknown): value is HTMLElement {
  if (value === null || typeof value !== 'object') {
    return false;
  }
  if (typeof HTMLElement === 'function') {
    return value instanceof HTMLElement;
  }
  return typeof (value as { readonly tagName?: unknown }).tagName === 'string';
}

function isDomButtonElement(value: unknown): value is HTMLButtonElement {
  if (value === null || typeof value !== 'object') {
    return false;
  }
  if (typeof HTMLButtonElement === 'function') {
    return value instanceof HTMLButtonElement;
  }
  return (value as { readonly tagName?: unknown }).tagName === 'BUTTON';
}

function isDomNode(value: unknown): value is Node {
  if (value === null || typeof value !== 'object') {
    return false;
  }
  if (typeof Node === 'function') {
    return value instanceof Node;
  }
  return isDomElement(value) || isDomHtmlElement(value);
}

function safeContains(container: HTMLElement, target: unknown): boolean {
  if (!isDomNode(target)) {
    return false;
  }
  if (typeof container.contains === 'function') {
    return container.contains(target);
  }
  let cur: unknown = target;
  let hops = 0;
  while (cur !== null && typeof cur === 'object' && hops < 64) {
    if (cur === container) {
      return true;
    }
    cur = (cur as { readonly parentNode?: unknown }).parentNode ?? null;
    hops += 1;
  }
  return false;
}

function resolveEventElement(target: EventTarget | null): Element | null {
  if (isDomElement(target)) {
    return target;
  }
  if (isDomNode(target)) {
    const parent = (target as { readonly parentElement?: unknown }).parentElement ?? null;
    return isDomElement(parent) ? parent : null;
  }
  return null;
}

const MAX_FLOOR_TITLE_TOOLTIP_LEN = 24;
const MAX_SEED_LABEL_TOOLTIP_LEN = 32;
const DEFAULT_SAVE_BTN_ARIA_LABEL = '立即确认保存本地进度';
const PREVIEW_BADGE_TOOLTIP =
  '当前为只读预览态：仅用于展示界面与演出效果，不改写正式本地存档与兽谱进度。';
const TARGET_BTN_TOOLTIP =
  '按 [Tab] 或 [Q] 切换攻击与结契目标（后排目标单攻受 60%、群攻受 85%、越排技受 100% 伤害；[P] 对当前选中目标结契）';

function boundHudTooltipSegment(raw: unknown, maxCodePoints: number): string {
  const cleaned = typeof raw === 'string' ? sanitizeHudControlChars(raw).trim() : '';
  if (cleaned.length <= maxCodePoints) {
    return cleaned;
  }
  const chars = Array.from(cleaned.slice(0, maxCodePoints * 2 + 2));
  return chars.length > maxCodePoints ? `${chars.slice(0, maxCodePoints).join('')}…` : cleaned;
}

export function formatFloorProgressTooltip(
  floor: number,
  maxFloor: number,
  floorTitle: string,
): string {
  const safeFloor = safeInt(floor, 1);
  const safeMaxFloor = safeInt(maxFloor, 1);
  const boundedTitle = boundHudTooltipSegment(floorTitle, MAX_FLOOR_TITLE_TOOLTIP_LEN);
  const header =
    boundedTitle.length > 0
      ? `当前进度：第 ${safeFloor}/${safeMaxFloor} 层 · ${boundedTitle}`
      : `当前进度：第 ${safeFloor}/${safeMaxFloor} 层`;
  const isFinalFloor = safeFloor >= safeMaxFloor;
  const isBossFloor =
    safeFloor <= safeMaxFloor &&
    (safeFloor % 3 === 0 || (safeMaxFloor >= 5 && safeFloor === safeMaxFloor));

  if (isBossFloor) {
    const goal = isFinalFloor ? '开启终层石阶并站上按 [E] 通关' : '开启石阶并站上按 [E] 深入下层';
    return `${header}（本层为镇守层，需先击败或结契镇守方可${goal}）。`;
  }

  const stairsAction = isFinalFloor
    ? '寻得终层石阶站上按 [E] 即可通关'
    : '寻得石阶站上按 [E] 即可直接下潜并获全队休整成长';

  if (safeMaxFloor < 3) {
    return `${header}（普通层：${stairsAction}，本局无镇守封阶）。`;
  }
  const bossSchedule =
    safeMaxFloor < 5
      ? '第 3 层为镇守层，需先击败或结契镇守方启石阶'
      : safeMaxFloor === 5
        ? '第 3、5 层为镇守层，需先击败或结契镇守方启石阶'
        : safeMaxFloor % 3 === 0
          ? '每 3 层为镇守层，需先击败或结契镇守方启石阶'
          : `每 3 层及第 ${safeMaxFloor} 层为镇守层，需先击败或结契镇守方启石阶`;
  return `${header}（普通层：${stairsAction}；${bossSchedule}）。`;
}

function formatSeedPillTooltip(seedLabel: string): string {
  const bounded = boundHudTooltipSegment(seedLabel, MAX_SEED_LABEL_TOOLTIP_LEN);
  const prefix = bounded.length > 0 ? `当前局内标识：${bounded}。` : '';
  return `${prefix}同种子对应的夜墟地形、遗物与遭遇完全一致；可在网址末尾附加 ?seed=数字 隔离复盘或对照同一局，且不改写正式本地存档。`;
}

function formatSaveButtonTooltip(isSaveWarn: boolean): string {
  if (isSaveWarn) {
    return '本地存储写入或校验异常，当前进度可能未落盘；点击可重试保存，或前往据点按 [H] 打开夜行志导出备份码。';
  }
  return '局内进度与兽谱会自动保存至本地浏览器；点击可立即确认并刷新本地存档。';
}

function formatMuteButtonTooltip(audioMuted: boolean): string {
  return audioMuted
    ? '当前已静音；点击或按 [M] 恢复音效'
    : '当前已开启音效；点击或按 [M] 静音';
}

function formatMinimapCoordTooltip(
  playerX: number,
  playerY: number,
  exploredPct: number | null,
): string {
  const safeX = safeInt(playerX, 0);
  const safeY = safeInt(playerY, 0);
  const pctPart =
    exploredPct !== null ? `（已探索 ${clampPct(safeInt(exploredPct, 0))}%）` : '';
  return `当前方格坐标 (${safeX}, ${safeY})${pctPart}：方向键或 WASD 探索迷雾并定位遗物与石阶；靠近视野内游荡夜兽可自动侦察其五行克制，便于战前按 [1/2/3] 换领队。`;
}

function formatFloorHostilityTooltip(floorHostility: number): string {
  return `本层敌意 ${floorHostility}（全局警戒）：撤退脱战、破印宝库、燃灯疗伤或结契失败会抬高此值，直接叠加入战中每只夜兽的综合敌意（不等同于单只目标自身敌意；约每 2 点压低 1% 结契率，可在憩息火盆敛息降低）`;
}

function formatTurnPillTooltip(
  turn: number,
  phaseKind: 'battle' | 'settled' | 'explore',
): string {
  if (phaseKind === 'battle') {
    return `当前步数 ${turn}（战斗中：按 [J/K/L] 施技、[1/2/3] 换阵、[P] 结契、[Tab] 切目标）`;
  }
  if (phaseKind === 'settled') {
    return `本局共行 ${turn} 步（本局已结案，可查战果或开启新局）`;
  }
  return `本局已行 ${turn} 步（方向键或 WASD 探索夜墟，按 [C] 查兽谱、[1/2/3] 换领队、[E] 交互）`;
}

function formatChasingPillTooltip(chasingCount: number): string {
  return `当前有 ${chasingCount} 处游荡夜兽正主动追击，贴近即入战；可先按 [1/2/3] 换领队迎战或拉开距离脱战。`;
}

function formatCodexButtonTooltip(
  boundCount: number,
  totalSpecies: number,
  completionPct: number,
): string {
  if (boundCount > 0) {
    return `打开兽谱 [C]：已收录 ${boundCount}/${totalSpecies} 种（${completionPct}%），收录夜兽永久提供下局全队共鸣并解锁更多首发、开局遗物与难度。`;
  }
  return `打开兽谱 [C]：已收录 0/${totalSpecies} 种；战斗中叠虚弱按 [P] 结契即可永久入谱，提供下局全队共鸣并解锁新首发与开局遗物。`;
}

function formatBindingTurnTooltip(battleTurn: number): string {
  return `当前战斗第 ${battleTurn} 回合（速度高者先手，同速我方先动；按 [J/K/L] 施技、[I] 查招式详解、[1/2/3] 换阵）`;
}

function formatBindingEnrageTooltip(enrageStacks: number, attemptsExhausted: boolean): string {
  const tail = attemptsExhausted
    ? '本战结契次数已耗尽，请优先应对激怒攻势并击败敌兽。'
    : '建议先叠虚弱再按 [P]。';
  return `本战已触发激怒 ×${enrageStacks}：每次结契失败会激怒受契敌兽，使其攻击 +25%（至少 +2）、防御 +15%（至少 +1）、自身敌意 +15、本层敌意 +5；${tail}`;
}

function formatBindingChanceTooltip(
  chance: number,
  attemptsRem: number | undefined,
  maxAttempts: number | undefined,
): string {
  if (attemptsRem !== undefined && attemptsRem <= 0) {
    const quotaSuffix = maxAttempts !== undefined ? `（0/${maxAttempts}）` : '';
    return `当前结契成功率 ${chance}%；本战结契次数已耗尽${quotaSuffix}，请专注击败敌兽结束本战。`;
  }
  if (attemptsRem !== undefined && maxAttempts !== undefined) {
    return `当前结契成功率 ${chance}%（本战剩余 ${attemptsRem}/${maxAttempts} 次）；失败会激怒受契敌兽（攻防提升、自身敌意 +15、本层敌意 +5），建议先叠虚弱再按 [P]。`;
  }
  return `当前结契成功率 ${chance}%；叠虚弱（每层 +8%）与存活同族（每名 +8%）可稳步拉高结契率，失败会激怒受契敌兽。`;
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
    default:
      return `换阵提示（${displayBadgeLabel}）：换入后请留意敌方属性与本回合承伤`;
  }
}

function formatEotBadgeTooltip(eot: NormalizedHudEotWarning): string {
  if (eot.tooltip.length > 0) {
    return eot.tooltip;
  }
  return `回合末持续伤害预计受创 ${eot.totalDamage}，净损 ${eot.netHpDamage} 气血${eot.lethalRisk ? '（致死风险）' : ''}`;
}

function clearPartySlotSwitchBadge(slot: PartySlotRefs): void {
  if (slot.switchForecastKey === '' && slot.switchBadge.hidden) {
    return;
  }
  slot.switchForecastKey = '';
  slot.switchBadge.hidden = true;
  slot.switchBadge.textContent = '';
  slot.switchBadge.title = '';
  safeRemoveAttr(slot.switchBadge, 'aria-label');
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
  safeRemoveAttr(slot.eotBadge, 'aria-label');
  slot.eotBadge.className = 'nc-eot-badge nc-num';
}

function computePartySlotSignature(
  unit: UnitView | undefined,
  index: number,
  dpr = getHiDpiRatio(),
): string {
  if (!isPlainHudRecord(unit)) {
    return `empty${HUD_SIG_FIELD}${index}`;
  }
  const unitRec = unit as unknown as Record<string, unknown>;
  const safeInstanceId = readOwnHudString(unitRec, 'instanceId');
  const safeSpeciesId = readOwnHudString(unitRec, 'speciesId');
  const rawName = readOwnHudString(unitRec, 'name');
  const safeName = rawName.length > 0 ? rawName : '夜兽';
  const rawClan = getOwnHudProp(unitRec, 'clan');
  const safeClan = isValidClanId(rawClan) ? rawClan : '';
  const rawElement = getOwnHudProp(unitRec, 'element');
  const safeElement = isValidElementId(rawElement) ? rawElement : '';
  const safeRow = getOwnHudProp(unitRec, 'row') === 'front' ? 'front' : 'back';
  const isActive = getOwnHudProp(unitRec, 'isActive') === true;
  const isBoss = getOwnHudProp(unitRec, 'isBoss') === true;
  const safeHp = safeBoundedHudInt(getOwnHudProp(unitRec, 'hp'), 0, 999999, 0);
  const safeMaxHp = safeBoundedHudInt(getOwnHudProp(unitRec, 'maxHp'), 1, 999999, 1);
  const safeShield = safeBoundedHudInt(getOwnHudProp(unitRec, 'shield'), 0, 999999, 0);
  const safeCharge = safeBoundedHudInt(getOwnHudProp(unitRec, 'charge'), 0, 999999, 0);
  const rawMaxCharge = getOwnHudProp(unitRec, 'maxCharge');
  const safeMaxCharge =
    rawMaxCharge !== null && rawMaxCharge !== undefined
      ? safeBoundedHudInt(rawMaxCharge, 1, 999999, 1)
      : -1;

  let affixSig = '';
  const validAffixes = normalizeSafePartyAffixes(getOwnHudProp(unitRec, 'affixes'));
  for (let i = 0; i < validAffixes.length; i += 1) {
    const a = validAffixes[i]!;
    affixSig += `${HUD_SIG_REC}${a.id}${HUD_SIG_SUB}${a.polarity}${HUD_SIG_SUB}${a.name}${HUD_SIG_SUB}${a.summary}`;
  }

  const isFainted = safeHp <= 0;
  const fc = !isFainted && !isActive
    ? normalizeSafeSwitchForecast(getOwnHudProp(unitRec, 'switchForecast'))
    : null;
  const fcSig =
    fc !== null
      ? `${fc.matchup}${HUD_SIG_SUB}${fc.badgeTone}${HUD_SIG_SUB}${fc.lethalRisk ? 1 : 0}${HUD_SIG_SUB}${fc.highRisk ? 1 : 0}${HUD_SIG_SUB}${fc.badgeLabel}${HUD_SIG_SUB}${fc.tooltip}`
      : '';

  const eot = !isFainted ? normalizeSafeEotWarning(getOwnHudProp(unitRec, 'eotWarning')) : null;
  const eotSig =
    eot !== null
      ? `${eot.totalDamage}${HUD_SIG_SUB}${eot.netHpDamage}${HUD_SIG_SUB}${eot.lethalRisk ? 1 : 0}${HUD_SIG_SUB}${eot.badgeLabel}${HUD_SIG_SUB}${eot.tooltip}`
      : '';

  let statusSig = '';
  const validStatuses = !isFainted
    ? normalizeSafePartyStatuses(getOwnHudProp(unitRec, 'statuses'))
    : EMPTY_NORMALIZED_STATUSES;
  for (let i = 0; i < validStatuses.length; i += 1) {
    const st = validStatuses[i]!;
    statusSig += `${HUD_SIG_REC}${st.id}${HUD_SIG_SUB}${st.tone}${HUD_SIG_SUB}${st.shortLabel}${HUD_SIG_SUB}${st.stacks}${HUD_SIG_SUB}${st.duration}${HUD_SIG_SUB}${st.tooltip}`;
  }

  const tel = !isFainted
    ? normalizeSafeClanTelemetry(getOwnHudProp(unitRec, 'clanTelemetry'))
    : null;
  const telSig =
    tel !== null
      ? `${tel.corrodeDefShred}${HUD_SIG_SUB}${tel.corrodeEotDamage}${HUD_SIG_SUB}${tel.sealSlow}${HUD_SIG_SUB}${safeClan === 'ember' ? tel.emberBonusPct : 0}`
      : '';

  return (
    `${index}${HUD_SIG_FIELD}${dpr}${HUD_SIG_FIELD}${safeInstanceId}${HUD_SIG_FIELD}${safeSpeciesId}${HUD_SIG_FIELD}${safeName}${HUD_SIG_FIELD}${safeClan}${HUD_SIG_FIELD}${safeElement}${HUD_SIG_FIELD}${safeRow}` +
    `${HUD_SIG_FIELD}${isActive ? 1 : 0}${HUD_SIG_FIELD}${isBoss ? 1 : 0}` +
    `${HUD_SIG_FIELD}${safeHp}/${safeMaxHp}+${safeShield}${HUD_SIG_FIELD}${safeCharge}/${safeMaxCharge}` +
    `${HUD_SIG_FIELD}${affixSig}${HUD_SIG_FIELD}${fcSig}${HUD_SIG_FIELD}${eotSig}${HUD_SIG_FIELD}${statusSig}${HUD_SIG_FIELD}${telSig}`
  );
}

function updatePartySlot(
  slot: PartySlotRefs,
  unit: UnitView | undefined,
  index: number,
  dpr = getHiDpiRatio(),
): void {
  if (!isPlainHudRecord(unit)) {
    slot.wrap.className = 'nc-party-slot-wrap nc-party-slot-wrap--empty';
    slot.wrap.title = '';
    slot.wrap.tabIndex = -1;
    safeRemoveAttr(slot.wrap, 'tabindex');
    safeRemoveAttr(slot.wrap, 'aria-label');
    slot.button.className = 'nc-party-slot nc-party-slot--empty';
    slot.button.disabled = true;
    safeRemoveAttr(slot.button, 'aria-pressed');
    safeSetAttr(slot.button, 'aria-label', `空位 ${index + 1}`);
    slot.button.title = '';
    slot.activeSeal.hidden = true;
    slot.emptyLabel.hidden = false;
    if (slot.contentWrap.style) {
      slot.contentWrap.style.display = 'none';
    }
    slot.shieldWrap.hidden = true;
    slot.shieldText.textContent = '';
    slot.shieldWrap.title = '';
    safeRemoveAttr(slot.shieldWrap, 'aria-label');
    slot.chargeBadge.title = '';
    safeRemoveAttr(slot.chargeBadge, 'aria-label');
    if (slot.hpBarTransform !== 'scaleX(0)') {
      slot.hpBarTransform = 'scaleX(0)';
      if (slot.hpBar.style) {
        slot.hpBar.style.transform = 'scaleX(0)';
      }
    }
    if (slot.shieldBarTransform !== 'translateX(0%) scaleX(0)') {
      slot.shieldBarTransform = 'translateX(0%) scaleX(0)';
      if (slot.shieldBar.style) {
        slot.shieldBar.style.transform = 'translateX(0%) scaleX(0)';
      }
    }
    slot.shieldBar.hidden = true;
    slot.weaknessBadge.hidden = true;
    slot.weaknessText.textContent = '';
    clearPartySlotSwitchBadge(slot);
    clearPartySlotEotBadge(slot);
    if (slot.statusKey !== '') {
      safeClearChildren(slot.statusPillsWrap);
      slot.statusKey = '';
    }
    slot.statusPillsWrap.hidden = true;
    if (slot.affixKey !== '') {
      safeClearChildren(slot.affixWrap);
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

  const unitRec = unit as unknown as Record<string, unknown>;
  const rawUnitName = readOwnHudString(unitRec, 'name');
  const safeUnitName = rawUnitName.length > 0 ? rawUnitName : '夜兽';
  const safeSpeciesId = readOwnHudString(unitRec, 'speciesId');
  const rawUnitClan = getOwnHudProp(unitRec, 'clan');
  const rawUnitElement = getOwnHudProp(unitRec, 'element');
  const safeUnitRow = getOwnHudProp(unitRec, 'row') === 'front' ? 'front' : 'back';
  const isUnitActive = getOwnHudProp(unitRec, 'isActive') === true;
  const isUnitBoss = getOwnHudProp(unitRec, 'isBoss') === true;
  const safeHp = safeBoundedHudInt(getOwnHudProp(unitRec, 'hp'), 0, 999999, 0);
  const safeMaxHp = safeBoundedHudInt(getOwnHudProp(unitRec, 'maxHp'), 1, 999999, 1);
  const safeShield = safeBoundedHudInt(getOwnHudProp(unitRec, 'shield'), 0, 999999, 0);
  const isFainted = safeHp <= 0;

  slot.button.disabled = isFainted;
  slot.button.className = isUnitActive
    ? 'nc-party-slot nc-party-slot--active'
    : 'nc-party-slot';
  safeSetAttr(slot.button, 'aria-pressed', String(isUnitActive));
  const validAffixes = normalizeSafePartyAffixes(getOwnHudProp(unitRec, 'affixes'));
  const affixDetails =
    validAffixes.length > 0
      ? validAffixes
          .map(
            (a) =>
              `${getSafeAffixPolarityGlyph(a.polarity)}${a.name}（${getSafeAffixPolarityLabel(a.polarity)}：${a.summary || a.name || '词条'}）`,
          )
          .join('；')
      : '';
  const affixSummaryAria = affixDetails.length > 0 ? `，词条：${affixDetails}` : '';
  const forecast =
    !isFainted && !isUnitActive
      ? normalizeSafeSwitchForecast(getOwnHudProp(unitRec, 'switchForecast'))
      : null;
  const forecastTooltip = forecast !== null ? forecast.tooltip : '';
  const forecastSummaryAria = forecastTooltip.length > 0 ? `，${forecastTooltip}` : '';
  const eotWarning = !isFainted
    ? normalizeSafeEotWarning(getOwnHudProp(unitRec, 'eotWarning'))
    : null;
  const eotTooltip = eotWarning !== null ? eotWarning.tooltip : '';
  const eotSummaryAria = eotTooltip.length > 0 ? `，${eotTooltip}` : '';
  const baseTitle =
    affixDetails.length > 0
      ? `${safeUnitName}（[${index + 1}] ${isUnitActive ? '主战' : '切换上阵'}）· 词条：${affixDetails}`
      : `${safeUnitName}（[${index + 1}] ${isUnitActive ? '主战' : '切换上阵'}）`;
  const titleParts: string[] = [baseTitle];
  if (forecastTooltip.length > 0) {
    titleParts.push(forecastTooltip);
  }
  if (eotTooltip.length > 0) {
    titleParts.push(eotTooltip);
  }
  safeSetAttr(slot.button, 
    'aria-label',
    `${safeUnitName}，${isUnitActive ? '主战' : '替补'}，${safeUnitRow === 'front' ? '前排' : '后排'}，生命 ${safeHp}/${safeMaxHp}，护盾 ${safeShield}${affixSummaryAria}${forecastSummaryAria}${eotSummaryAria}`,
  );
  slot.button.title = titleParts.join(' · ');
  slot.wrap.className = isFainted
    ? 'nc-party-slot-wrap nc-party-slot-wrap--fainted'
    : 'nc-party-slot-wrap';
  if (isFainted) {
    slot.wrap.title = slot.button.title;
    if (validAffixes.length > 0) {
      slot.wrap.tabIndex = 0;
      safeSetAttr(slot.wrap, 'tabindex', '0');
      safeSetAttr(slot.wrap, 'aria-label', `${safeUnitName}（已退场，查看全部词条）${affixSummaryAria}`);
    } else {
      slot.wrap.tabIndex = -1;
      safeRemoveAttr(slot.wrap, 'tabindex');
      safeRemoveAttr(slot.wrap, 'aria-label');
    }
  } else {
    slot.wrap.title = '';
    slot.wrap.tabIndex = -1;
    safeRemoveAttr(slot.wrap, 'tabindex');
    safeRemoveAttr(slot.wrap, 'aria-label');
  }
  slot.activeSeal.hidden = !isUnitActive;
  slot.emptyLabel.hidden = true;
  if (slot.contentWrap.style) {
    slot.contentWrap.style.display = 'flex';
  }

  // 32x32 live procedural creature portrait (memoized to avoid redundant per-step canvas redraws)
  const safeUnitElement = isValidElementId(rawUnitElement) ? rawUnitElement : null;
  const safeUnitClan = isValidClanId(rawUnitClan) ? rawUnitClan : null;
  const affixIds = validAffixes.map((a) => a.id);
  const affixKey = affixIds.join(HUD_SIG_SUB);
  const nextPortraitKey = `${safeSpeciesId}${HUD_SIG_FIELD}${safeUnitClan ?? ''}${HUD_SIG_FIELD}${safeUnitElement ?? ''}${HUD_SIG_FIELD}${affixKey}${HUD_SIG_FIELD}${isUnitBoss ? 1 : 0}@${dpr}`;
  if (slot.portraitKey !== nextPortraitKey) {
    slot.portraitKey = nextPortraitKey;
    const iconSize = SPRITE_SIZES.icon;
    const pCtx = prepareCanvas(slot.portraitCanvas, iconSize, iconSize);
    if (pCtx) {
      drawCreature(
        pCtx,
        {
          speciesId: safeSpeciesId,
          clan: (safeUnitClan ?? '') as ClanId,
          element: (safeUnitElement ?? '') as ElementId,
          affixes: affixIds,
          isBoss: isUnitBoss,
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
  slot.elementLabel.textContent = getSafeElementLabel(safeUnitElement);

  const nextClanKey = `${safeUnitClan ?? ''}@${dpr}`;
  if (slot.clanKey !== nextClanKey) {
    slot.clanKey = nextClanKey;
    const clanCtx = prepareCanvas(slot.clanCanvas, embSize, embSize);
    if (clanCtx && safeUnitClan !== null) {
      drawClanEmblem(clanCtx, safeUnitClan, embSize / 2, embSize / 2, embSize);
    }
  }
  slot.clanLabel.textContent = getSafeClanShortLabel(safeUnitClan);

  // Compact rolled affix short tag(s) in emblems row (0px extra card height; non-color polarity glyph + full tooltip)
  const nextAffixKey = validAffixes
    .map((a) => `${a.id}${HUD_SIG_SUB}${a.polarity}${HUD_SIG_SUB}${a.name}${HUD_SIG_SUB}${a.summary}`)
    .join(HUD_SIG_REC);
  if (slot.affixKey !== nextAffixKey) {
    slot.affixKey = nextAffixKey;
    safeClearChildren(slot.affixWrap);
    if (validAffixes.length > 0) {
      slot.affixWrap.hidden = false;
      const affixListText = validAffixes
        .map(
          (a) =>
            `${getSafeAffixPolarityGlyph(a.polarity)} ${a.name}（${getSafeAffixPolarityLabel(a.polarity)}）：${a.summary || a.name || '词条'}`,
        )
        .join('；');
      const fullTooltip =
        validAffixes.length > 1 ? `共 ${validAffixes.length} 条词条：${affixListText}` : affixListText;
      const first = validAffixes[0]!;
      const primaryChip = createEl(
        'span',
        `nc-affix-chip nc-affix-chip--${first.polarity}`,
        `${getSafeAffixPolarityGlyph(first.polarity)}${first.name}`,
      );
      primaryChip.title = fullTooltip;
      safeSetAttr(primaryChip, 'aria-label', fullTooltip);
      slot.affixWrap.appendChild(primaryChip);
      if (validAffixes.length > 1) {
        const extraCount = validAffixes.length - 1;
        const hasHiddenCursed = validAffixes.slice(1).some((a) => a.polarity === 'cursed');
        const moreChip = createEl(
          'span',
          hasHiddenCursed
            ? 'nc-affix-chip nc-affix-chip--more nc-affix-chip--more-cursed nc-num'
            : 'nc-affix-chip nc-affix-chip--more nc-num',
          `+${extraCount}词`,
        );
        moreChip.title = fullTooltip;
        safeSetAttr(moreChip, 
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
    safeSetAttr(slot.shieldWrap, 'aria-label', shieldTip);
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
    safeRemoveAttr(slot.shieldWrap, 'aria-label');
  }

  const denom = Math.max(safeMaxHp, safeHp + safeShield);
  const hpPct = clampPct((safeHp / denom) * 100);
  const shieldPct = isFainted ? 0 : clampPct(Math.min(100 - hpPct, (safeShield / denom) * 100));
  const hpRatio = formatScaleRatio(hpPct / 100);
  const shieldRatio = formatScaleRatio(Math.min(1 - hpRatio, shieldPct / 100));

  const nextHpTransform = `scaleX(${hpRatio})`;
  if (slot.hpBarTransform !== nextHpTransform) {
    slot.hpBarTransform = nextHpTransform;
    if (slot.hpBar.style) {
      slot.hpBar.style.transform = nextHpTransform;
    }
  }
  slot.hpBar.className = isLowHp ? 'nc-bar-hp nc-bar-hp--low' : 'nc-bar-hp';

  const hpOffsetPct = Number((hpRatio * 100).toFixed(2));
  const nextShieldTransform = `translateX(${hpOffsetPct}%) scaleX(${shieldRatio})`;
  if (slot.shieldBarTransform !== nextShieldTransform) {
    slot.shieldBarTransform = nextShieldTransform;
    if (slot.shieldBar.style) {
      slot.shieldBar.style.transform = nextShieldTransform;
    }
  }
  slot.shieldBar.hidden = isFainted || safeShield <= 0;

  if (isFainted) {
    slot.weaknessBadge.hidden = true;
    slot.chargeBadge.hidden = true;
    slot.chargeBadge.title = '';
    safeRemoveAttr(slot.chargeBadge, 'aria-label');
    clearPartySlotSwitchBadge(slot);
    clearPartySlotEotBadge(slot);
    if (slot.statusKey !== 'fainted') {
      slot.statusKey = 'fainted';
      safeClearChildren(slot.statusPillsWrap);
    }
    slot.statusPillsWrap.hidden = true;
    return;
  }

  // Weakness is strictly an enemy-side pact stat; never display a misleading 虚弱 badge on player party cards.
  slot.weaknessBadge.hidden = true;
  slot.weaknessText.textContent = '';

  // Charge badge (supports null maxCharge when live sim does not expose charge cap yet)
  slot.chargeBadge.hidden = false;
  const safeCharge = safeBoundedHudInt(getOwnHudProp(unitRec, 'charge'), 0, 999999, 0);
  const rawMaxCharge = getOwnHudProp(unitRec, 'maxCharge');
  const safeMaxCharge =
    rawMaxCharge !== null && rawMaxCharge !== undefined
      ? safeBoundedHudInt(rawMaxCharge, 1, 999999, 1)
      : null;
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
  safeSetAttr(slot.chargeBadge, 'aria-label', chargeTip);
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
  const rawBadgeLabel = forecast !== null ? forecast.badgeLabel : '';
  if (forecast !== null && rawBadgeLabel.length > 0) {
    const tone = forecast.badgeTone;
    const isAdvantageHighRisk = tone === 'advantage' && forecast.highRisk;
    const displayBadgeLabel = isAdvantageHighRisk ? '克·承压!' : rawBadgeLabel;
    const badgeClassName = isAdvantageHighRisk
      ? 'nc-switch-badge nc-switch-badge--advantage nc-switch-badge--high-risk nc-num'
      : `nc-switch-badge nc-switch-badge--${tone} nc-num`;
    const resolvedSwitchTip = formatSwitchBadgeTooltip(
      displayBadgeLabel,
      tone,
      isAdvantageHighRisk,
      forecastTooltip,
    );
    const nextSwitchKey = `${tone}${HUD_SIG_FIELD}${isAdvantageHighRisk ? '1' : '0'}${HUD_SIG_FIELD}${displayBadgeLabel}${HUD_SIG_FIELD}${resolvedSwitchTip}`;
    if (slot.switchForecastKey !== nextSwitchKey) {
      slot.switchForecastKey = nextSwitchKey;
      slot.switchBadge.hidden = false;
      slot.switchBadge.className = badgeClassName;
      slot.switchBadge.textContent = displayBadgeLabel;
      slot.switchBadge.title = resolvedSwitchTip;
      safeSetAttr(slot.switchBadge, 'aria-label', resolvedSwitchTip);
    }
  } else {
    clearPartySlotSwitchBadge(slot);
  }

  // Compact End-of-Turn corrode / pending_echo damage & lethal warning badge (memoized, zero canvases)
  const rawEotLabel = eotWarning !== null ? eotWarning.badgeLabel : '';
  if (eotWarning !== null && rawEotLabel.length > 0 && eotWarning.totalDamage > 0) {
    const isEotLethal = eotWarning.lethalRisk;
    const resolvedEotTip = formatEotBadgeTooltip(eotWarning);
    const nextEotKey = `${isEotLethal ? '1' : '0'}${HUD_SIG_FIELD}${rawEotLabel}${HUD_SIG_FIELD}${resolvedEotTip}`;
    if (slot.eotWarningKey !== nextEotKey) {
      slot.eotWarningKey = nextEotKey;
      slot.eotBadge.hidden = false;
      slot.eotBadge.className = isEotLethal
        ? 'nc-eot-badge nc-eot-badge--lethal nc-num'
        : 'nc-eot-badge nc-num';
      slot.eotBadge.textContent = rawEotLabel;
      slot.eotBadge.title = resolvedEotTip;
      safeSetAttr(slot.eotBadge, 'aria-label', resolvedEotTip);
    }
  } else {
    clearPartySlotEotBadge(slot);
  }

  const hasSwitchAndEot = !slot.switchBadge.hidden && !slot.eotBadge.hidden;
  const maxVisibleStatusChips = hasSwitchAndEot ? 1 : 2;

  // Compact clan/combat status pills (memoized, strictly single-row with live clan telemetry & explanatory tooltips)
  const validStatuses = normalizeSafePartyStatuses(getOwnHudProp(unitRec, 'statuses'));
  const clanTelemetry = normalizeSafeClanTelemetry(getOwnHudProp(unitRec, 'clanTelemetry'));
  const emberBonusPct =
    safeUnitClan === 'ember' && clanTelemetry !== null ? clanTelemetry.emberBonusPct : 0;
  const hasEmberStatus = validStatuses.some((st) => st.id === 'ember');
  let statusItemsKey = '';
  for (let i = 0; i < validStatuses.length; i += 1) {
    const st = validStatuses[i]!;
    statusItemsKey += `${HUD_SIG_REC}${st.id}${HUD_SIG_SUB}${st.tone}${HUD_SIG_SUB}${st.shortLabel}${HUD_SIG_SUB}${st.stacks}${HUD_SIG_SUB}${st.duration}${HUD_SIG_SUB}${st.tooltip}`;
  }
  const nextStatusKey =
    `${statusItemsKey}${HUD_SIG_FIELD}${clanTelemetry?.corrodeDefShred ?? 0}${HUD_SIG_SUB}${clanTelemetry?.corrodeEotDamage ?? 0}${HUD_SIG_SUB}${clanTelemetry?.sealSlow ?? 0}${HUD_SIG_SUB}${emberBonusPct}${HUD_SIG_FIELD}${isUnitActive ? 1 : 0}${HUD_SIG_FIELD}${maxVisibleStatusChips}`;
  if (slot.statusKey !== nextStatusKey) {
    slot.statusKey = nextStatusKey;
    const formatChipText = (st: NormalizedHudStatus): string => {
      const label = st.shortLabel;
      const stacks = st.stacks;
      if (st.id === 'seal' && (clanTelemetry?.sealSlow ?? 0) > 0) {
        return `${label}${stacks}↓`;
      }
      if (st.id === 'ember' && emberBonusPct > 0) {
        return `${label}${stacks}+${emberBonusPct}%`;
      }
      return `${label}${stacks}`;
    };
    const describeStatus = (st: NormalizedHudStatus): string => {
      if (st.tooltip.length > 0) {
        return st.tooltip;
      }
      const label = st.shortLabel;
      const stacks = st.stacks;
      const durSuffix = st.duration > 0 ? `（余 ${st.duration} 回合）` : '';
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
      readonly tone: StatusTone;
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
    safeClearChildren(slot.statusPillsWrap);
    if (displayChips.length > 0) {
      slot.statusPillsWrap.hidden = false;
      for (const item of displayChips.slice(0, maxVisibleStatusChips)) {
        const chip = createEl(
          'span',
          `nc-status-badge nc-status-badge--${item.tone} nc-num`,
          item.text,
        );
        chip.title = item.title;
        safeSetAttr(chip, 'aria-label', item.title);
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
        safeSetAttr(overflowChip, 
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
  readonly tooltip: string;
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

export function hashMinimapCells(
  cells: readonly DungeonView['cells'][number][],
  width?: number,
  height?: number,
): number {
  let h = 0x811c9dc5;
  if (!Array.isArray(cells)) {
    return h >>> 0;
  }
  const hasCols = width !== undefined;
  const hasRows = height !== undefined;
  const cols = hasCols ? safeInt(width, 1) : 0;
  const rows = hasRows ? safeInt(height, 1) : 0;
  if (hasCols && hasRows) {
    const totalCells = cols * rows;
    if (!Number.isFinite(totalCells) || totalCells <= 0 || totalCells > MAX_MINIMAP_CELLS) {
      return h >>> 0;
    }
  }
  // When bounded by cols * rows <= MAX_MINIMAP_CELLS (65536) with cols, rows >= 1,
  // every valid integer cell satisfies 0 <= c.x, c.y <= 65535, so (c.x << 16) | c.y
  // packs both coordinates losslessly into one 32-bit FNV-1a mix.
  const bounded16 = hasCols && hasRows && cols <= 65536 && rows <= 65536;
  const cellScanLimit = Math.min(cells.length, MAX_MINIMAP_CELLS);
  for (let i = 0; i < cellScanLimit; i += 1) {
    if (!Object.prototype.hasOwnProperty.call(cells, i)) {
      continue;
    }
    const c = cells[i];
    if (
      c == null ||
      typeof c !== 'object' ||
      !Number.isInteger(c.x) ||
      !Number.isInteger(c.y) ||
      c.x < 0 ||
      c.y < 0 ||
      (hasCols && c.x >= cols) ||
      (hasRows && c.y >= rows)
    ) {
      continue;
    }
    const fogCode = c.fog === 'visible' ? 2 : c.fog === 'explored' ? 1 : 0;
    const markerCode = encodeMinimapMarkerCode(c.marker);
    // Zero-allocation FNV-1a over full integer x/y (no & 255 aliasing) + 10-bit flags:
    // bit 0: chasing, bit 1: walkable, bits 2..6: marker (5-bit, 0..31),
    // bits 7..8: fog (2-bit), bit 9: hasLantern
    const flags =
      (c.hasLantern ? 512 : 0) |
      (fogCode << 7) |
      ((markerCode & 31) << 2) |
      (c.walkable ? 2 : 0) |
      (c.chasing ? 1 : 0);
    if (bounded16) {
      h ^= (c.x << 16) | c.y;
      h = Math.imul(h, 0x01000193);
    } else {
      const xLo = c.x | 0;
      const yLo = c.y | 0;
      h ^= xLo;
      h = Math.imul(h, 0x01000193);
      if (c.x !== xLo) {
        h ^= Math.floor(c.x / 0x100000000) | 0;
        h = Math.imul(h, 0x01000193);
      }
      h ^= yLo;
      h = Math.imul(h, 0x01000193);
      if (c.y !== yLo) {
        h ^= Math.floor(c.y / 0x100000000) | 0;
        h = Math.imul(h, 0x01000193);
      }
    }
    h ^= flags;
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

function dungeonHasVault(dungeon: DungeonView): boolean {
  if (!isPlainHudRecord(dungeon)) {
    return false;
  }
  const cells = getOwnHudProp(dungeon as unknown as Record<string, unknown>, 'cells');
  if (!Array.isArray(cells)) {
    return false;
  }
  const scanLimit = Math.min(cells.length, MAX_MINIMAP_CELLS);
  for (let i = 0; i < scanLimit; i += 1) {
    if (!Object.prototype.hasOwnProperty.call(cells, i)) {
      continue;
    }
    const cell = cells[i];
    if (
      isPlainHudRecord(cell) &&
      (getOwnHudProp(cell, 'fog') === 'explored' || getOwnHudProp(cell, 'fog') === 'visible') &&
      getOwnHudProp(cell, 'marker') === 'vault'
    ) {
      return true;
    }
  }
  return false;
}

function dungeonHasTrap(dungeon: DungeonView): boolean {
  if (!isPlainHudRecord(dungeon)) {
    return false;
  }
  const cells = getOwnHudProp(dungeon as unknown as Record<string, unknown>, 'cells');
  if (!Array.isArray(cells)) {
    return false;
  }
  const scanLimit = Math.min(cells.length, MAX_MINIMAP_CELLS);
  for (let i = 0; i < scanLimit; i += 1) {
    if (!Object.prototype.hasOwnProperty.call(cells, i)) {
      continue;
    }
    const cell = cells[i];
    if (
      isPlainHudRecord(cell) &&
      (getOwnHudProp(cell, 'fog') === 'explored' || getOwnHudProp(cell, 'fog') === 'visible') &&
      getOwnHudProp(cell, 'marker') === 'trap'
    ) {
      return true;
    }
  }
  return false;
}

function dungeonHasAltar(dungeon: DungeonView): boolean {
  if (!isPlainHudRecord(dungeon)) {
    return false;
  }
  const cells = getOwnHudProp(dungeon as unknown as Record<string, unknown>, 'cells');
  if (!Array.isArray(cells)) {
    return false;
  }
  const scanLimit = Math.min(cells.length, MAX_MINIMAP_CELLS);
  for (let i = 0; i < scanLimit; i += 1) {
    if (!Object.prototype.hasOwnProperty.call(cells, i)) {
      continue;
    }
    const cell = cells[i];
    if (
      isPlainHudRecord(cell) &&
      (getOwnHudProp(cell, 'fog') === 'explored' || getOwnHudProp(cell, 'fog') === 'visible') &&
      getOwnHudProp(cell, 'marker') === 'altar'
    ) {
      return true;
    }
  }
  return false;
}

function dungeonHasElite(dungeon: DungeonView): boolean {
  if (!isPlainHudRecord(dungeon)) {
    return false;
  }
  const cells = getOwnHudProp(dungeon as unknown as Record<string, unknown>, 'cells');
  if (!Array.isArray(cells)) {
    return false;
  }
  const scanLimit = Math.min(cells.length, MAX_MINIMAP_CELLS);
  for (let i = 0; i < scanLimit; i += 1) {
    if (!Object.prototype.hasOwnProperty.call(cells, i)) {
      continue;
    }
    const cell = cells[i];
    if (
      isPlainHudRecord(cell) &&
      (getOwnHudProp(cell, 'fog') === 'explored' || getOwnHudProp(cell, 'fog') === 'visible') &&
      (getOwnHudProp(cell, 'marker') === 'elite' || getOwnHudProp(cell, 'marker') === 'elite_trial')
    ) {
      return true;
    }
  }
  return false;
}

function dungeonHasSecret(dungeon: DungeonView): boolean {
  if (!isPlainHudRecord(dungeon)) {
    return false;
  }
  const cells = getOwnHudProp(dungeon as unknown as Record<string, unknown>, 'cells');
  if (!Array.isArray(cells)) {
    return false;
  }
  const scanLimit = Math.min(cells.length, MAX_MINIMAP_CELLS);
  for (let i = 0; i < scanLimit; i += 1) {
    if (!Object.prototype.hasOwnProperty.call(cells, i)) {
      continue;
    }
    const cell = cells[i];
    if (
      isPlainHudRecord(cell) &&
      (getOwnHudProp(cell, 'fog') === 'explored' || getOwnHudProp(cell, 'fog') === 'visible') &&
      (getOwnHudProp(cell, 'marker') === 'secret' || getOwnHudProp(cell, 'marker') === 'secret_room')
    ) {
      return true;
    }
  }
  return false;
}

const MINIMAP_LEGEND_ENTRIES: readonly LegendEntry[] = [
  {
    label: '我方',
    marker: 'player',
    tooltip: '我方位置：方向键或 WASD 移动探索夜墟，走近裂墙可撞破或按 [E] 探入。',
  },
  {
    label: '遭遇',
    marker: 'encounter',
    tooltip: '游荡夜兽：触碰入战，可用克制技击破或叠虚弱后按 [P] 结契入谱。',
  },
  {
    label: '遗物',
    marker: 'relic',
    tooltip: '古坛遗物：踏入可择一获取遗物，选前先核对增益与「▼ 代价」，亦可按 [0] 跳过。',
  },
  {
    label: '憩息',
    marker: 'sanctuary',
    tooltip: '憩息火盆：燃灯大幅回复全队并复苏倒地成员（增敌意），或敛息降敌意并小幅回复。',
  },
  {
    label: '出口',
    marker: 'exit',
    tooltip: '下层石阶：站上按 [E] 深入下一层（终层通关）；首领层需先击败或结契镇守方可开启。',
  },
  {
    label: '首领',
    marker: 'boss',
    tooltip: '镇守强敌：第 3/5 层守关夜兽，入战前宜备足遗物并善用破盾与五行克制。',
  },
  {
    label: '宝库',
    marker: 'vault',
    tooltip: '藏器宝库：破印取稀珍遗物会惊动周边异兽，或慎启偏匣零惊动取遗物。',
    conditionalVault: true,
  },
  {
    label: '机关',
    marker: 'trap',
    tooltip: '暗藏机关：踩踏损耗主战气血（最低留 1 点），部分会增敌意或充能；可绕行规避。',
    conditionalTrap: true,
  },
  {
    label: '血契',
    marker: 'altar',
    tooltip: '血契古坛：献存活全队气血换命脉增幅（上限与攻击）、满充能赠高阶遗物或本层视野；可按 [2] 暂留稍后再返。',
    conditionalAltar: true,
  },
  {
    label: '试炼',
    marker: 'elite',
    tooltip: '精锐试炼坛：迎战强化双敌且不可撤退，胜出得稀珍遗物或高契符印；可按 [2] 暂退。',
    conditionalElite: true,
  },
  {
    label: '暗室',
    marker: 'secret',
    tooltip: '隐藏暗室：撞破或按 [E] 启裂墙后踏入，零惊动直获遗物、全队回血或降敌意秘藏。',
    conditionalSecret: true,
  },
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
    item.title = entry.tooltip;
    safeSetAttr(item, 'aria-label', entry.tooltip);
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
  let currentRelics: readonly NormalizedHudRelic[] = [];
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
  let currentActiveSynergies: readonly NormalizedHudSynergy[] = [];
  const synergyButtonByTag = new Map<string, HTMLButtonElement>();
  let hoveredSynergyTag: string | null = null;
  let pinnedSynergyTag: string | null = null;
  let lastRenderedSynergyPopoverTag: string | null = null;
  let lastRelicPanelHasSynergies = false;
  let lastSynergyStripDense = false;
  let lastSynergyStripOverflow = false;
  let currentActiveDownsides: readonly NormalizedHudRelic[] = [];
  let lastRelicDownsideKey = 'hidden';
  let hoveredDownsideLedger = false;
  let pinnedDownsideLedger = false;
  let lastRenderedDownsideLedger = false;
  let lastRenderedRelicPopoverContentKey = '';
  let lastTopBarKey = '';
  let chasingPillHasTooltip = false;
  let seedPillHasTooltip = false;
  let saveBtnHasTooltip = false;
  let bindingEnrageHasTooltip = false;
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

  const root = createEl('div', 'nc-hud');
  safeSetAttr(root, 'aria-label', '夜谱常驻状态栏');

  // =========================================================================
  // 1. Top Bar
  // =========================================================================
  const topBar = createEl('header', 'nc-topbar');

  const topLeft = createEl('div', 'nc-topbar-left');
  const floorBadge = createEl('span', 'nc-floor-badge nc-num', '第 1/5 层');
  const floorTitle = createEl('span', 'nc-floor-title', '');
  const initialFloorTip = formatFloorProgressTooltip(1, 5, '');
  floorBadge.title = initialFloorTip;
  safeSetAttr(floorBadge, 'aria-label', initialFloorTip);
  floorTitle.title = initialFloorTip;
  safeSetAttr(floorTitle, 'aria-label', initialFloorTip);
  const turnPill = createEl('span', 'nc-meta-pill');
  const turnLabel = createEl('span', undefined, '步数');
  const turnValue = createEl('strong', 'nc-num', '0');
  const initialTurnTip = formatTurnPillTooltip(0, 'explore');
  turnPill.title = initialTurnTip;
  safeSetAttr(turnPill, 'aria-label', initialTurnTip);
  turnPill.appendChild(turnLabel);
  turnPill.appendChild(turnValue);

  const hostilityPill = createEl('span', 'nc-meta-pill nc-hostility-pill');
  const hostilityLabel = createEl('span', undefined, '本层敌意');
  const hostilityValue = createEl('strong', 'nc-num', '0');
  const initialHostilityTip = formatFloorHostilityTooltip(0);
  hostilityPill.title = initialHostilityTip;
  safeSetAttr(hostilityPill, 'aria-label', initialHostilityTip);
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
  previewBadge.title = PREVIEW_BADGE_TOOLTIP;
  safeSetAttr(previewBadge, 'aria-label', PREVIEW_BADGE_TOOLTIP);

  const saveBtn = createEl('button', 'nc-btn nc-save-pill', '✓ 进度已保存');
  saveBtn.type = 'button';
  saveBtn.hidden = true;
  safeSetAttr(saveBtn, 'aria-label', DEFAULT_SAVE_BTN_ARIA_LABEL);

  const codexBtn = createEl('button', 'nc-btn nc-btn--amber nc-codex-btn');
  codexBtn.type = 'button';
  codexBtn.title = formatCodexButtonTooltip(0, 0, 0);
  const codexBtnText = createEl('span', undefined, '兽谱 (0/0)');
  const codexBtnPct = createEl('span', 'nc-codex-btn-pct nc-num', '0%');
  const codexBtnKey = createEl('span', 'nc-num', '[C]');
  codexBtn.appendChild(codexBtnText);
  codexBtn.appendChild(codexBtnPct);
  codexBtn.appendChild(codexBtnKey);

  const motionBtn = createEl('button', 'nc-btn nc-motion-btn', '动画：完整');
  motionBtn.type = 'button';
  safeSetAttr(motionBtn, 'aria-pressed', 'false');
  safeSetAttr(motionBtn, 'aria-label', '切换动画模式：完整或精简');

  const muteBtn = createEl('button', 'nc-btn');
  muteBtn.type = 'button';
  safeSetAttr(muteBtn, 'aria-pressed', 'false');
  muteBtn.textContent = '♪ 音效 [M]';
  const initialMuteTip = formatMuteButtonTooltip(false);
  muteBtn.title = initialMuteTip;
  safeSetAttr(muteBtn, 'aria-label', initialMuteTip);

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
  safeSetAttr(coachStrip, 'aria-label', '初入夜墟指引');
  const coachTag = createEl('span', 'nc-coach-tag', '');
  const coachText = createEl('span', 'nc-coach-text', '');
  const coachDismissBtn = createEl('button', 'nc-btn nc-coach-dismiss', '知道了');
  coachDismissBtn.type = 'button';
  safeSetAttr(coachDismissBtn, 'aria-label', '关闭新手指引');
  coachStrip.appendChild(coachTag);
  coachStrip.appendChild(coachText);
  coachStrip.appendChild(coachDismissBtn);
  root.appendChild(coachStrip);

  // =========================================================================
  // 2. Top-Right Minimap Panel
  // =========================================================================
  const minimapPanel = createEl('section', 'nc-minimap-panel nc-panel-frame');
  safeSetAttr(minimapPanel, 'aria-label', '夜墟小地图');

  const minimapHeader = createEl('div', 'nc-minimap-header');
  const minimapTitle = createEl('span', 'nc-minimap-title', '小地图');
  const minimapCoord = createEl('span', 'nc-minimap-coord nc-num', '(0, 0)');
  const initialCoordTip = formatMinimapCoordTooltip(0, 0, null);
  minimapCoord.title = initialCoordTip;
  safeSetAttr(minimapCoord, 'aria-label', initialCoordTip);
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
  safeSetAttr(floorTelemetryEl, 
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
    safeRemoveAttr(floorThemeChip, 'aria-label');
    delete floorThemeChip.dataset.ruleId;
    delete floorThemeChip.dataset.tidePhase;
  }

  function renderFloorTelemetry(
    telemetry: FloorTelemetryView | undefined,
    floorTheme: FloorThemeView | undefined,
  ): void {
    const safeTelemetryRec = isPlainHudRecord(telemetry) ? telemetry : null;
    const safeTelemetry = safeTelemetryRec as unknown as FloorTelemetryView | undefined;
    const safeThemeRec = isPlainHudRecord(floorTheme) ? floorTheme : null;
    const themeChipLabel = safeThemeRec !== null ? readOwnHudString(safeThemeRec, 'chipLabel') : '';
    const validTheme =
      safeThemeRec !== null && themeChipLabel.length > 0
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
        safeClearChildren(floorTelemetryEl);
      }
      return;
    }

    if (
      safeTelemetry === lastFloorTelemetryRef &&
      validTheme === lastFloorThemeRef &&
      lastFloorTelemetrySignature !== ''
    ) {
      return;
    }

    const themeTitle = validTheme !== undefined && safeThemeRec !== null ? readOwnHudString(safeThemeRec, 'title') : '';
    const themeDetail = validTheme !== undefined && safeThemeRec !== null ? readOwnHudString(safeThemeRec, 'detail') : '';
    const rawThemeTone = validTheme !== undefined && safeThemeRec !== null ? getOwnHudProp(safeThemeRec, 'tone') : undefined;
    const themeTone: FloorThemeTone =
      typeof rawThemeTone === 'string' &&
      Object.prototype.hasOwnProperty.call(FLOOR_THEME_TONE_CLASSES, rawThemeTone)
        ? (rawThemeTone as FloorThemeTone)
        : 'neutral';
    const themeRuleId = validTheme !== undefined && safeThemeRec !== null ? readOwnHudString(safeThemeRec, 'ruleId') : '';
    const themeTidePhase = validTheme !== undefined && safeThemeRec !== null ? readOwnHudString(safeThemeRec, 'tidePhase') : '';
    const themeSig =
      validTheme !== undefined && safeThemeRec !== null
        ? `${themeRuleId}|${safeInt(getOwnHudProp(safeThemeRec, 'turn'), 0)}|${themeChipLabel}|${themeTone}|${themeTitle}|${themeDetail}|${themeTidePhase}`
        : 'none';

    const safeExploredPct = safeTelemetryRec ? clampPct(safeInt(getOwnHudProp(safeTelemetryRec, 'exploredPct'), 0)) : 0;
    const safeRoamers = safeTelemetryRec ? safeInt(getOwnHudProp(safeTelemetryRec, 'remainingRoamers'), 0) : 0;
    const safeRelics = safeTelemetryRec ? safeInt(getOwnHudProp(safeTelemetryRec, 'discoveredUnclaimedRelics'), 0) : 0;
    const safeSanctuaries = safeTelemetryRec ? safeInt(getOwnHudProp(safeTelemetryRec, 'discoveredUnclaimedSanctuaries'), 0) : 0;
    const rawVaults = safeTelemetryRec ? getOwnHudProp(safeTelemetryRec, 'discoveredUnopenedVaults') : undefined;
    const safeVaults = rawVaults !== undefined ? safeInt(rawVaults, 0) : 0;
    const rawTraps = safeTelemetryRec ? getOwnHudProp(safeTelemetryRec, 'discoveredActiveTraps') : undefined;
    const safeTraps = rawTraps !== undefined ? safeInt(rawTraps, 0) : 0;
    const rawAltars = safeTelemetryRec ? getOwnHudProp(safeTelemetryRec, 'altarUnspent') : undefined;
    const safeAltars = rawAltars !== undefined ? safeInt(rawAltars, 0) : 0;
    const rawEliteTrials = safeTelemetryRec ? getOwnHudProp(safeTelemetryRec, 'eliteTrialUnresolved') : undefined;
    const safeEliteTrials = rawEliteTrials !== undefined ? safeInt(rawEliteTrials, 0) : 0;
    const rawSecretRooms = safeTelemetryRec ? getOwnHudProp(safeTelemetryRec, 'secretRoomUnclaimed') : undefined;
    const safeSecretRooms = rawSecretRooms !== undefined ? safeInt(rawSecretRooms, 0) : 0;
    const rawStairsStatus = safeTelemetryRec ? getOwnHudProp(safeTelemetryRec, 'stairsStatus') : undefined;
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
    const rawLabel = safeTelemetryRec ? readOwnHudString(safeTelemetryRec, 'stairsLabel') : '';
    const safeStairsLabel = rawLabel.length > 0 ? rawLabel : fallbackStairsLabel;

    const telemetrySig = safeTelemetry
      ? `${safeExploredPct}|${safeRoamers}|${safeRelics}|${safeSanctuaries}|${safeVaults}|${safeTraps}|${safeAltars}|${safeEliteTrials}|${safeSecretRooms}|${stairsStatus}|${safeStairsLabel}`
      : 'no_telemetry';
    const nextSig = `${telemetrySig}||${themeSig}`;
    lastFloorTelemetryRef = safeTelemetry;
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
      safeSetAttr(floorThemeChip, 'aria-label', themeTooltip);
      chips.push(floorThemeChip);
      summaryParts.push(themeTitle.length > 0 ? `${themeTitle}（${themeChipLabel}）` : themeChipLabel);
    } else {
      resetFloorThemeChip();
    }

    const summaryText = `本层目标状态（仅统计已探明区域）：${summaryParts.join(' · ')}`;
    safeSetAttr(floorTelemetryEl, 'aria-label', summaryText);
    floorTelemetryEl.title = summaryText;
    safeReplaceChildren(floorTelemetryEl, chips);
  }

  // =========================================================================
  // 2b. Non-Blocking Shrine Relic Acquisition Toast (top-center)
  // =========================================================================
  const relicToastEl = createEl('aside', 'nc-relic-toast nc-panel-frame');
  safeSetAttr(relicToastEl, 'role', 'status');
  safeSetAttr(relicToastEl, 'aria-live', 'polite');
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
  safeSetAttr(relicToastDismissBtn, 'aria-label', '关闭遗物拾取提示');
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
  safeSetAttr(bindingBar, 'aria-label', '结契概率明细');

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

  const skillInspectBtn = createEl(
    'button',
    'nc-btn nc-skill-inspect-btn nc-num',
    '[I] 详解',
  );
  skillInspectBtn.type = 'button';
  skillInspectBtn.hidden = true;
  safeSetAttr(skillInspectBtn, 'aria-expanded', 'false');
  safeSetAttr(skillInspectBtn, 'aria-label', '按 [I] 或点击查看与切换招式详解');
  skillInspectBtn.title = '按 [I] 或点击查看并轮切招式详解与克制预估（按 [Esc] 关闭）';

  const bindingChanceWrap = createEl('div', 'nc-binding-chance');
  const bindingChanceLabel = createEl('span', undefined, '结契成功率');
  const bindingChanceVal = createEl('span', 'nc-binding-chance-value nc-num', '0%');
  bindingChanceWrap.appendChild(bindingChanceLabel);
  bindingChanceWrap.appendChild(bindingChanceVal);

  bindingTop.appendChild(bindingTargetWrap);
  bindingTop.appendChild(skillInspectBtn);
  bindingTop.appendChild(bindingChanceWrap);

  const bindingTrack = createEl('div', 'nc-binding-meter-track');
  safeSetAttr(bindingTrack, 'role', 'progressbar');
  safeSetAttr(bindingTrack, 'aria-valuemin', '0');
  safeSetAttr(bindingTrack, 'aria-valuemax', '100');
  safeSetAttr(bindingTrack, 'aria-valuenow', '0');
  const bindingFill = createEl('div', 'nc-binding-meter-fill');
  if (bindingFill.style) {
    bindingFill.style.transform = 'scaleX(0)';
  }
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
  safeSetAttr(skillPopover, 'role', 'tooltip');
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

  const skillSlotRefs = [skillSlot0, skillSlot1, skillSlot2] as const;
  let currentActiveSkills: readonly (SkillSlotView | null | undefined)[] = [];
  let currentActiveAllyElement: ElementId | null = null;
  let currentBattleLivingFoeCount = 0;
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
  let lastFactorBonusKey = EMPTY_FACTOR_BONUS_KEY;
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
      if (
        Object.prototype.hasOwnProperty.call(currentActiveSkills, i) &&
        isPlainHudRecord(currentActiveSkills[i])
      ) {
        count += 1;
      }
    }
    return count;
  }

  function findNextInspectableSkillSlot(afterSlot: number): number | null {
    const limit = Math.min(currentActiveSkills.length, skillSlotRefs.length);
    for (let i = Math.max(0, afterSlot); i < limit; i += 1) {
      if (
        Object.prototype.hasOwnProperty.call(currentActiveSkills, i) &&
        isPlainHudRecord(currentActiveSkills[i])
      ) {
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
      if (skillSlotRefs[lastHighlightedSkillSlot]?.wrap) { safeRemoveClass(skillSlotRefs[lastHighlightedSkillSlot]!.wrap, 'nc-skill-slot--inspected'); }
    }
    lastHighlightedSkillSlot = activeSlot;
    if (activeSlot !== null) {
      if (skillSlotRefs[activeSlot]?.wrap) { safeAddClass(skillSlotRefs[activeSlot]!.wrap, 'nc-skill-slot--inspected'); }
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
      safeToggleClass(skillInspectBtn, 'nc-btn--active', nextActive);
      safeSetAttr(skillInspectBtn, 'aria-expanded', nextActive ? 'true' : 'false');
    }
  }

  function closeSkillPopover(): void {
    inspectedSkillSlot = null;
    inspectedSkillPinned = false;
    syncInspectedSkillHighlight(null);
    if (!skillPopover.hidden || lastSkillPopoverKey !== '') {
      lastSkillPopoverKey = '';
      skillPopover.hidden = true;
      safeRemoveClass(skillPopover, 'nc-skill-popover--has-impact');
      safeRemoveClass(skillPopover, 'nc-skill-popover--blocked');
      safeRemoveClass(skillPopover, 'nc-skill-popover--impact-compact');
      skillPopImpact.hidden = true;
      safeRemoveClass(root, 'nc-hud--skill-open');
    }
    syncSkillInspectButtonState();
  }

  function syncSkillPopover(): void {
    if (bindingBar.hidden || battleActions.hidden || inspectedSkillSlot === null) {
      closeSkillPopover();
      return;
    }
    const rawSk: unknown =
      inspectedSkillSlot >= 0 &&
      inspectedSkillSlot < currentActiveSkills.length &&
      Object.prototype.hasOwnProperty.call(currentActiveSkills, inspectedSkillSlot)
        ? currentActiveSkills[inspectedSkillSlot]
        : undefined;
    if (!isPlainHudRecord(rawSk)) {
      closeSkillPopover();
      return;
    }
    const sk = rawSk;
    const inspectableCount = countInspectableActiveSkills();
    const rawImpact = getOwnHudProp(sk, 'impactPreview');
    const impact = isPlainHudRecord(rawImpact) ? rawImpact : null;
    const skId = readOwnHudString(sk, 'id');
    const rawKeyHint = readOwnHudString(sk, 'keyHint');
    const skKeyHint =
      rawKeyHint.length > 0
        ? rawKeyHint
        : inspectedSkillSlot >= 0 && inspectedSkillSlot < DEFAULT_SKILL_KEYS.length
          ? DEFAULT_SKILL_KEYS[inspectedSkillSlot]!
          : String(inspectedSkillSlot + 1);
    const rawName = readOwnHudString(sk, 'name');
    const skName = rawName.length > 0 ? rawName : '秘技';
    const rawRowTarget = getOwnHudProp(sk, 'rowTarget');
    const skRowTarget = rawRowTarget === 'front' || rawRowTarget === 'back' ? rawRowTarget : '';
    const skCostTag = readOwnHudString(sk, 'costTag');
    const isCastable = getOwnHudProp(sk, 'castable') !== false;
    const skBlockedReason = readOwnHudString(sk, 'blockedReason');
    const skDesc = readOwnHudString(sk, 'description');

    const impactTargetSummary = impact !== null ? readOwnHudString(impact, 'targetSummary') : '';
    const impactMatchupTag = impact !== null ? readOwnHudString(impact, 'matchupTag') : '';
    const impactMatchupTone =
      impact !== null ? resolveSafeMatchupTone(getOwnHudProp(impact, 'matchupTone')) : 'neutral';
    const impactEffectSummary = impact !== null ? readOwnHudString(impact, 'effectSummary') : '';
    const hasImpactContent =
      impact !== null &&
      (impactTargetSummary.length > 0 ||
        impactMatchupTag.length > 0 ||
        impactEffectSummary.length > 0);

    const skillEl = skId.length > 0 ? SKILL_ELEMENT_BY_ID.get(skId) : undefined;
    const isCrossEl =
      skillEl !== undefined &&
      SKILL_IS_OFFENSIVE_BY_ID.get(skId) === true &&
      currentActiveAllyElement !== null &&
      skillEl !== currentActiveAllyElement;
    const nextPopKey =
      `${skId}${HUD_SIG_FIELD}${skKeyHint}${HUD_SIG_FIELD}${skName}${HUD_SIG_FIELD}${skillEl ?? ''}${HUD_SIG_FIELD}${isCrossEl ? 1 : 0}${HUD_SIG_FIELD}${currentActiveAllyElement ?? ''}${HUD_SIG_FIELD}${skRowTarget}${HUD_SIG_FIELD}${skCostTag}${HUD_SIG_FIELD}${isCastable ? 1 : 0}${HUD_SIG_FIELD}${skBlockedReason}${HUD_SIG_FIELD}${skDesc}${HUD_SIG_FIELD}${currentBattleLivingFoeCount >= 2 ? 2 : 1}${HUD_SIG_FIELD}${inspectableCount > 1 ? 1 : 0}${HUD_SIG_FIELD}${hasImpactContent ? 1 : 0}${HUD_SIG_FIELD}${impactTargetSummary}${HUD_SIG_FIELD}${impactMatchupTag}${HUD_SIG_FIELD}${impactMatchupTone}${HUD_SIG_FIELD}${impactEffectSummary}`;
    if (lastSkillPopoverKey !== nextPopKey) {
      lastSkillPopoverKey = nextPopKey;
      skillPopTitle.textContent = `[${skKeyHint}] ${skName}`;
      safeClearChildren(skillPopBadges);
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
      const hasCostTag = skCostTag.length > 0;
      if (skRowTarget === 'back') {
        const backLabel =
          currentBattleLivingFoeCount >= 2
            ? skillEl !== undefined && hasCostTag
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
          createEl('span', 'nc-skill-pop-badge nc-skill-pop-badge--cost nc-num', skCostTag),
        );
      }
      if (inspectableCount > 1) {
        const inspectKeyBadge = createEl('span', 'nc-skill-pop-badge nc-num', '[I] 切招');
        inspectKeyBadge.title = '按 [I] 切换招式预览，按 [Esc] 关闭';
        skillPopBadges.appendChild(inspectKeyBadge);
      }
      const isBlockedSkill = !isCastable && skBlockedReason.length > 0;
      safeToggleClass(skillPopover, 'nc-skill-popover--blocked', isBlockedSkill);
      if (isBlockedSkill) {
        const statusText = `✕ 当前不可施放：${skBlockedReason}`;
        skillPopStatus.hidden = false;
        skillPopStatus.textContent = statusText;
        skillPopStatus.title = statusText;
      } else {
        skillPopStatus.hidden = true;
        skillPopStatus.textContent = '';
        skillPopStatus.title = '';
      }
      if (hasImpactContent) {
        safeAddClass(skillPopover, 'nc-skill-popover--has-impact');
        skillPopImpact.hidden = false;
        skillPopImpactTarget.textContent = impactTargetSummary;
        const impactTextLen =
          `${impactTargetSummary}${impactMatchupTag}${impactEffectSummary}`.replace(/\s+/g, '').length;
        const impactCompact = impactTextLen <= 26;
        safeToggleClass(skillPopover, 'nc-skill-popover--impact-compact', impactCompact);
        if (impactMatchupTag.length > 0) {
          const matchupGlyph =
            impactMatchupTone === 'advantage'
              ? '▲'
              : impactMatchupTone === 'disadvantage'
                ? '▼'
                : '◆';
          skillPopImpactMatchup.hidden = false;
          skillPopImpactMatchup.className = `nc-skill-impact-matchup nc-skill-impact-matchup--${impactMatchupTone}`;
          skillPopImpactMatchup.textContent = `${matchupGlyph} ${impactMatchupTag}`;
        } else {
          skillPopImpactMatchup.hidden = true;
          skillPopImpactMatchup.className = 'nc-skill-impact-matchup';
          skillPopImpactMatchup.textContent = '';
        }
        skillPopImpactEffect.textContent = impactEffectSummary;
        skillPopImpactEffect.title = impactEffectSummary;
      } else {
        safeRemoveClass(skillPopover, 'nc-skill-popover--has-impact');
        safeRemoveClass(skillPopover, 'nc-skill-popover--impact-compact');
        skillPopImpact.hidden = true;
        skillPopImpactTarget.textContent = '';
        skillPopImpactMatchup.hidden = true;
        skillPopImpactMatchup.className = 'nc-skill-impact-matchup';
        skillPopImpactMatchup.textContent = '';
        skillPopImpactEffect.textContent = '';
        skillPopImpactEffect.title = '';
      }
      skillPopDesc.textContent =
        skDesc.length > 0
          ? skDesc
          : skRowTarget === 'back'
            ? !isCastable
              ? '越排直击后排敌兽；当前受限暂不可施放，可改用其他可用招式或按 [Tab] 切换目标。'
              : '默认越过前锋直击后排敌兽；按 [Tab] 或点击敌兽可手动指定目标。'
            : !isCastable
              ? '当前招式受限暂不可施放；请等待冷却或充能就绪，或改用其他可用招式。'
              : '施放当前主战夜兽的主动技。';
    }
    // Mutually exclusive with relic, synergy & party affix popovers so they never stack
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
      safeAddClass(root, 'nc-hud--skill-open');
    }
    syncInspectedSkillHighlight(inspectedSkillSlot);
    syncSkillInspectButtonState();
  }

  bindingBar.appendChild(skillPopover);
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
  safeSetAttr(partyStrip, 'aria-label', '队伍栏');

  // Lightweight hover/focus Party Affix Popover anchored cleanly above the party strip
  const partyAffixPopover = createEl('div', 'nc-party-affix-popover nc-panel-frame');
  safeSetAttr(partyAffixPopover, 'role', 'tooltip');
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
      slot.button.blur?.();
      handlers?.onSelectPartySlot?.(idx);
    });
    partySlots.push(slot);
    partyStrip.appendChild(slot.wrap);
  }

  function closePartyAffixPopover(): void {
    inspectedPartySlot = null;
    if (!partyAffixPopover.hidden || lastPartyAffixPopoverKey !== '') {
      lastPartyAffixPopoverKey = '';
      if (!partyAffixPopover.hidden) {
        partyAffixPopover.hidden = true;
      }
      safeClearChildren(partyAffixPopList);
      safeRemoveClass(root, 'nc-hud--party-affix-open');
    }
  }

  function syncPartyAffixPopover(): void {
    if (inspectedPartySlot === null) {
      closePartyAffixPopover();
      return;
    }
    const rawUnit: unknown =
      Array.isArray(lastPartyUnits) &&
      inspectedPartySlot >= 0 &&
      inspectedPartySlot < lastPartyUnits.length &&
      Object.prototype.hasOwnProperty.call(lastPartyUnits, inspectedPartySlot)
        ? lastPartyUnits[inspectedPartySlot]
        : undefined;
    if (!isPlainHudRecord(rawUnit)) {
      closePartyAffixPopover();
      return;
    }
    const validAffixes = normalizeSafePartyAffixes(getOwnHudProp(rawUnit, 'affixes'));
    if (validAffixes.length === 0) {
      closePartyAffixPopover();
      return;
    }
    const safeInstanceId = readOwnHudString(rawUnit, 'instanceId');
    const rawUnitName = readOwnHudString(rawUnit, 'name');
    const safeUnitName = rawUnitName.length > 0 ? rawUnitName : '夜兽';
    const isFainted = safeBoundedHudInt(getOwnHudProp(rawUnit, 'hp'), 0, 999999, 0) <= 0;
    let affixesSig = '';
    for (let i = 0; i < validAffixes.length; i += 1) {
      const a = validAffixes[i]!;
      affixesSig += `${HUD_SIG_REC}${a.id}${HUD_SIG_SUB}${a.polarity}${HUD_SIG_SUB}${a.name}${HUD_SIG_SUB}${a.summary}`;
    }
    const nextPopKey =
      `${inspectedPartySlot}${HUD_SIG_FIELD}${safeInstanceId}${HUD_SIG_FIELD}${safeUnitName}${HUD_SIG_FIELD}${isFainted ? 1 : 0}${HUD_SIG_FIELD}${validAffixes.length}${affixesSig}`;
    if (lastPartyAffixPopoverKey !== nextPopKey) {
      lastPartyAffixPopoverKey = nextPopKey;
      partyAffixPopTitle.textContent = isFainted ? `${safeUnitName} · 已退场` : safeUnitName;
      partyAffixPopCount.textContent = `共 ${validAffixes.length} 条词条`;
      const rows: HTMLDivElement[] = [];
      for (let i = 0; i < validAffixes.length; i += 1) {
        const a = validAffixes[i]!;
        const safePolarity = a.polarity;
        const row = createEl('div', `nc-party-affix-pop-row nc-party-affix-pop-row--${safePolarity}`);
        const tag = createEl(
          'span',
          `nc-party-affix-pop-tag nc-party-affix-pop-tag--${safePolarity}`,
          `${getSafeAffixPolarityGlyph(safePolarity)} ${a.name} · ${getSafeAffixPolarityLabel(safePolarity)}`,
        );
        const desc = createEl('span', 'nc-party-affix-pop-desc', a.summary || a.name || '词条');
        row.appendChild(tag);
        row.appendChild(desc);
        rows.push(row);
      }
      safeReplaceChildren(partyAffixPopList, rows);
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
      safeAddClass(root, 'nc-hud--party-affix-open');
    }
  }

  const relicPanel = createEl('section', 'nc-relic-panel nc-panel-frame');
  safeSetAttr(relicPanel, 'aria-label', EMPTY_RELIC_ARIA_LABEL);
  relicPanel.title = EMPTY_RELIC_TOOLTIP;

  const relicHeader = createEl('div', 'nc-relic-header');
  const relicTitle = createEl('span', 'nc-relic-title', '遗物栏');
  const relicDownsideBadge = createEl('button', 'nc-relic-downside-badge nc-num', '');
  relicDownsideBadge.type = 'button';
  relicDownsideBadge.hidden = true;
  safeSetAttr(relicDownsideBadge, 'aria-expanded', 'false');
  const relicCount = createEl('span', 'nc-relic-count nc-num', EMPTY_RELIC_COUNT_LABEL);
  relicHeader.appendChild(relicTitle);
  relicHeader.appendChild(relicDownsideBadge);
  relicHeader.appendChild(relicCount);

  const synergyStrip = createEl('div', 'nc-synergy-strip');
  synergyStrip.hidden = true;
  safeSetAttr(synergyStrip, 'aria-label', '已激活遗物共鸣');

  const relicList = createEl('div', 'nc-relic-list');

  // Accessible Relic Popover anchored above the relic panel
  const relicPopover = createEl('div', 'nc-relic-popover');
  safeSetAttr(relicPopover, 'role', 'tooltip');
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
    const relic: NormalizedHudRelic | undefined =
      activeId !== null ? currentRelics.find((r) => r.id === activeId) : undefined;
    const synergy: NormalizedHudSynergy | undefined =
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
        safeRemoveClass(prevBtn, 'nc-relic-slot--selected');
        safeSetAttr(prevBtn, 'aria-expanded', 'false');
      }
    }
    if (nextSelectedId !== null && prevSelectedId !== nextSelectedId) {
      const nextBtn = relicButtonById.get(nextSelectedId);
      if (nextBtn) {
        safeAddClass(nextBtn, 'nc-relic-slot--selected');
        safeSetAttr(nextBtn, 'aria-expanded', 'true');
      }
    }

    if (prevSelectedSyn !== null && prevSelectedSyn !== nextSelectedSyn) {
      const prevSynBtn = synergyButtonByTag.get(prevSelectedSyn);
      if (prevSynBtn) {
        safeRemoveClass(prevSynBtn, 'nc-synergy-pill--selected');
        safeSetAttr(prevSynBtn, 'aria-expanded', 'false');
      }
    }
    if (nextSelectedSyn !== null && prevSelectedSyn !== nextSelectedSyn) {
      const nextSynBtn = synergyButtonByTag.get(nextSelectedSyn);
      if (nextSynBtn) {
        safeAddClass(nextSynBtn, 'nc-synergy-pill--selected');
        safeSetAttr(nextSynBtn, 'aria-expanded', 'true');
      }
    }

    if (lastRenderedDownsideLedger !== showDownside) {
      safeToggleClass(relicDownsideBadge, 'nc-relic-downside-badge--selected', showDownside);
      safeSetAttr(relicDownsideBadge, 'aria-expanded', showDownside ? 'true' : 'false');
    }

    const nextContentKey = relic
      ? `relic${HUD_SIG_FIELD}${relic.id}${HUD_SIG_FIELD}${lastRelicSignature}`
      : synergy
        ? `synergy${HUD_SIG_FIELD}${synergy.tag}${HUD_SIG_FIELD}${lastRelicSynergySignature}`
        : showDownside
          ? `downside${HUD_SIG_FIELD}${lastRelicDownsideKey}`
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
      if (popUpsideRow.hidden) {
        popUpsideRow.hidden = false;
      }
      popUpsideTag.textContent = '▲ 增益';
      popUpsideDesc.textContent =
        relic.upside.length > 0 ? relic.upside : DEFAULT_RELIC_UPSIDE_FALLBACK;
      popDownsideTag.textContent = '▼ 代价';
      popDownsideDesc.textContent =
        relic.downside.length > 0 ? relic.downside : DEFAULT_RELIC_DOWNSIDE_FALLBACK;
      const safeCharges = relic.charges;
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
      if (inspectedSkillSlot !== null) {
        closeSkillPopover();
      }
      if (inspectedPartySlot !== null) {
        closePartyAffixPopover();
      }
      if (relicPopover.hidden) {
        relicPopover.hidden = false;
        safeAddClass(root, 'nc-hud--relic-open');
      }
      lastRenderedRelicPopoverId = relic.id;
      lastRenderedSynergyPopoverTag = null;
      lastRenderedDownsideLedger = false;
      lastRenderedRelicPopoverContentKey = nextContentKey;
      return;
    }

    if (synergy) {
      const isTier2 = synergy.tier === 2;
      const safeCount = synergy.count;
      popName.textContent = `${isTier2 ? '❖ ' : '✦ '}${synergy.label}共鸣（${safeCount}件）`;
      popCat.textContent = isTier2 ? '3件 · 极鸣' : '2件 · 共鸣';
      if (popUpsideRow.hidden) {
        popUpsideRow.hidden = false;
      }
      popUpsideTag.textContent = '▲ 生效加成';
      popUpsideDesc.textContent =
        synergy.activeBonusSummary.length > 0
          ? synergy.activeBonusSummary
          : synergy.tooltip.length > 0
            ? synergy.tooltip
            : `${synergy.label}共鸣生效中`;
      popDownsideTag.textContent = isTier2 ? '✦ 满阶' : '◇ 下阶';
      popDownsideDesc.textContent = isTier2
        ? '已达满阶极鸣，全部共鸣加成常驻生效'
        : synergy.nextBonusSummary.length > 0
          ? `再携 1 件升格极鸣：${synergy.nextBonusSummary}`
          : '再携 1 件同类词条遗物可升格 3 件极鸣';
      popChargeInfo.textContent = `同类词条：${safeCount} 件（同名遗物不叠）`;
      popStateInfo.textContent = isTier2 ? '❖ 极鸣生效中' : '● 共鸣生效中';
      if (inspectedSkillSlot !== null) {
        closeSkillPopover();
      }
      if (inspectedPartySlot !== null) {
        closePartyAffixPopover();
      }
      if (relicPopover.hidden) {
        relicPopover.hidden = false;
        safeAddClass(root, 'nc-hud--relic-open');
      }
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
      if (!popUpsideRow.hidden) {
        popUpsideRow.hidden = true;
      }
      popDownsideTag.textContent = '▼ 累计代价';
      popDownsideDesc.textContent = currentActiveDownsides
        .map(
          (r) =>
            `「${r.name}」${r.downside.length > 0 ? r.downside : DEFAULT_RELIC_DOWNSIDE_FALLBACK}`,
        )
        .join('；');
      popChargeInfo.textContent = `已生效双刃遗物：${count} 件`;
      popStateInfo.textContent = '按 [Esc] 或点击别处关闭';
      if (inspectedSkillSlot !== null) {
        closeSkillPopover();
      }
      if (inspectedPartySlot !== null) {
        closePartyAffixPopover();
      }
      if (relicPopover.hidden) {
        relicPopover.hidden = false;
        safeAddClass(root, 'nc-hud--relic-open');
      }
      lastRenderedRelicPopoverId = null;
      lastRenderedSynergyPopoverTag = null;
      lastRenderedDownsideLedger = true;
      lastRenderedRelicPopoverContentKey = nextContentKey;
      return;
    }

    if (popUpsideRow.hidden) {
      popUpsideRow.hidden = false;
    }
    if (!relicPopover.hidden) {
      relicPopover.hidden = true;
      safeRemoveClass(root, 'nc-hud--relic-open');
    }
    lastRenderedRelicPopoverId = null;
    lastRenderedSynergyPopoverTag = null;
    lastRenderedDownsideLedger = false;
    lastRenderedRelicPopoverContentKey = '';
  }

  function computeRelicSignature(
    relics: readonly NormalizedHudRelic[],
    dpr = getHiDpiRatio(),
  ): string {
    if (!Array.isArray(relics) || relics.length === 0) return 'empty';
    let itemsSig = '';
    for (let i = 0; i < relics.length; i += 1) {
      const r = relics[i]!;
      let tagSig = String(r.synergyTags.length);
      for (let j = 0; j < r.synergyTags.length; j += 1) {
        const t = r.synergyTags[j]!;
        tagSig += `${HUD_SIG_SUB}${t.tag}${HUD_SIG_SUB}${t.label}`;
      }
      itemsSig +=
        `${HUD_SIG_REC}${r.id}${HUD_SIG_FIELD}${r.category ?? ''}${HUD_SIG_FIELD}${r.charges ?? 'p'}` +
        `${HUD_SIG_FIELD}${r.active ? '1' : '0'}${HUD_SIG_FIELD}${r.name}${HUD_SIG_FIELD}${r.upside}` +
        `${HUD_SIG_FIELD}${r.downside}${HUD_SIG_FIELD}${tagSig}`;
    }
    return `${relics.length}${HUD_SIG_FIELD}${dpr}${itemsSig}`;
  }

  function syncSynergyStripOverflow(): void {
    if (currentActiveSynergies.length === 0) {
      if (lastSynergyStripOverflow) {
        lastSynergyStripOverflow = false;
        safeToggleClass(synergyStrip, 'nc-synergy-strip--overflow', false);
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
      safeToggleClass(synergyStrip, 'nc-synergy-strip--overflow', hasRightOverflow);
    }
  }

  function renderRelicSynergies(
    synergies: readonly RelicSynergyBadgeView[] | undefined,
    deferPopoverSync = false,
  ): void {
    const active = normalizeSafeSynergies(synergies);
    currentActiveSynergies = active;
    const hasSynergies = active.length > 0;
    if (lastRelicPanelHasSynergies !== hasSynergies) {
      lastRelicPanelHasSynergies = hasSynergies;
      safeToggleClass(relicPanel, 'nc-relic-panel--has-synergies', hasSynergies);
    }
    const isDenseSynergies = active.length >= 4;
    if (lastSynergyStripDense !== isDenseSynergies) {
      lastSynergyStripDense = isDenseSynergies;
      safeToggleClass(synergyStrip, 'nc-synergy-strip--dense', isDenseSynergies);
    }
    if (active.length === 0) {
      syncSynergyStripOverflow();
      synergyButtonByTag.clear();
      if (hoveredSynergyTag !== null || pinnedSynergyTag !== null) {
        hoveredSynergyTag = null;
        pinnedSynergyTag = null;
        if (!deferPopoverSync) {
          syncRelicPopover();
        }
      }
      if (lastRelicSynergySignature !== 'none' || !synergyStrip.hidden) {
        lastRelicSynergySignature = 'none';
        if (!synergyStrip.hidden) {
          synergyStrip.hidden = true;
        }
        safeClearChildren(synergyStrip);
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
      nextSig +=
        `${HUD_SIG_REC}${b.tag}${HUD_SIG_FIELD}${b.label}${HUD_SIG_FIELD}${b.tier}` +
        `${HUD_SIG_FIELD}${b.count}${HUD_SIG_FIELD}${b.pillLabel}${HUD_SIG_FIELD}${b.tooltip}` +
        `${HUD_SIG_FIELD}${b.activeBonusSummary}${HUD_SIG_FIELD}${b.nextBonusSummary}`;
    }
    if (nextSig === lastRelicSynergySignature) {
      if (clearedStaleSynergy && !deferPopoverSync) {
        syncRelicPopover();
      }
      return;
    }
    lastRelicSynergySignature = nextSig;
    if (synergyStrip.hidden) {
      synergyStrip.hidden = false;
    }
    synergyButtonByTag.clear();

    const pills: HTMLButtonElement[] = [];
    for (let i = 0; i < active.length; i += 1) {
      const badge = active[i]!;
      const isTier2 = badge.tier === 2;
      const safeCount = badge.count;
      const fallbackLabel = isTier2
        ? `❖ ${badge.label} ${safeCount}件·极鸣`
        : `✦ ${badge.label} ${safeCount}件`;
      const labelText = badge.pillLabel.length > 0 ? badge.pillLabel : fallbackLabel;
      const pill = createEl(
        'button',
        isTier2 ? 'nc-synergy-pill nc-synergy-pill--tier2 nc-num' : 'nc-synergy-pill nc-num',
        labelText,
      );
      pill.type = 'button';
      pill.dataset.synergyTag = badge.tag;
      pill.dataset.synergyTier = String(badge.tier);
      safeSetAttr(pill, 'aria-expanded', 'false');
      const tipText =
        badge.tooltip.length > 0
          ? badge.tooltip
          : badge.activeBonusSummary.length > 0
            ? `${badge.label} ${safeCount}件：${badge.activeBonusSummary}`
            : `${badge.label}共鸣（${safeCount}件）`;
      pill.title = tipText;
      safeSetAttr(pill, 'aria-label', tipText);
      synergyButtonByTag.set(badge.tag, pill);
      pills.push(pill);
    }
    safeReplaceChildren(synergyStrip, pills);
    syncSynergyStripOverflow();
    if (lastRenderedSynergyPopoverTag !== null) {
      lastRenderedSynergyPopoverTag = null;
      lastRenderedRelicPopoverContentKey = '';
    }
    if (
      !deferPopoverSync &&
      (clearedStaleSynergy || hoveredSynergyTag !== null || pinnedSynergyTag !== null)
    ) {
      syncRelicPopover();
    }
  }

  function clearRelicList(): void {
    for (const canvas of relicCanvases) {
      releaseCanvas(canvas);
    }
    relicCanvases.length = 0;
    relicButtonById.clear();
    safeClearChildren(relicList);
    if (lastRenderedRelicPopoverId !== null) {
      lastRenderedRelicPopoverId = null;
      lastRenderedRelicPopoverContentKey = '';
    }
  }

  function renderRelics(
    relics: readonly (RelicView | NormalizedHudRelic)[] | undefined,
    dpr = getHiDpiRatio(),
    deferPopoverSync = false,
    alreadyNormalized = false,
  ): void {
    const safeRelics =
      alreadyNormalized && Array.isArray(relics)
        ? (relics as readonly NormalizedHudRelic[])
        : normalizeSafeRelics(relics);
    currentRelics = safeRelics;

    if (pinnedRelicId !== null && !safeRelics.some((r) => r.id === pinnedRelicId)) {
      pinnedRelicId = null;
    }
    if (hoveredRelicId !== null && !safeRelics.some((r) => r.id === hoveredRelicId)) {
      hoveredRelicId = null;
    }

    const nextSig = computeRelicSignature(safeRelics, dpr);
    if (hasRenderedRelics && nextSig === lastRelicSignature) {
      if (!deferPopoverSync) {
        syncRelicPopover();
      }
      return;
    }
    hasRenderedRelics = true;
    lastRelicSignature = nextSig;

    const isEmpty = safeRelics.length === 0;
    relicCount.textContent = isEmpty ? EMPTY_RELIC_COUNT_LABEL : `${safeRelics.length} 件`;
    relicPanel.title = isEmpty ? EMPTY_RELIC_TOOLTIP : '';
    safeSetAttr(relicPanel, 
      'aria-label',
      isEmpty ? EMPTY_RELIC_ARIA_LABEL : `遗物栏，已持有 ${safeRelics.length} 件`,
    );

    const activeDownsides: NormalizedHudRelic[] = [];
    for (let i = 0; i < safeRelics.length; i += 1) {
      const r = safeRelics[i]!;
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
        nextDownsideKey += `${HUD_SIG_REC}${r.id}${HUD_SIG_FIELD}${r.name}${HUD_SIG_FIELD}${r.downside}`;
      }
    }
    if (nextDownsideKey !== lastRelicDownsideKey) {
      lastRelicDownsideKey = nextDownsideKey;
      if (activeDownsides.length === 0) {
        if (!relicDownsideBadge.hidden) {
          relicDownsideBadge.hidden = true;
        }
        safeRemoveClass(relicDownsideBadge, 'nc-relic-downside-badge--stacked');
        safeRemoveClass(relicDownsideBadge, 'nc-relic-downside-badge--selected');
        relicDownsideBadge.textContent = '';
        relicDownsideBadge.title = '';
        safeRemoveAttr(relicDownsideBadge, 'aria-label');
        safeSetAttr(relicDownsideBadge, 'aria-expanded', 'false');
      } else {
        const count = activeDownsides.length;
        const ledgerParts: string[] = [];
        for (let i = 0; i < count; i += 1) {
          const r = activeDownsides[i]!;
          ledgerParts.push(
            `「${r.name}」${r.downside.length > 0 ? r.downside : DEFAULT_RELIC_DOWNSIDE_FALLBACK}`,
          );
        }
        const ledgerTip = `生效遗物代价总览（共 ${count} 项）：${ledgerParts.join('；')}`;
        if (relicDownsideBadge.hidden) {
          relicDownsideBadge.hidden = false;
        }
        safeToggleClass(relicDownsideBadge, 'nc-relic-downside-badge--stacked', count >= 2);
        relicDownsideBadge.textContent = `▼ 代价 ×${count}`;
        relicDownsideBadge.title = ledgerTip;
        safeSetAttr(relicDownsideBadge, 'aria-label', ledgerTip);
      }
    }

    clearRelicList();
    safeToggleClass(relicPanel, 'nc-relic-panel--empty', isEmpty);

    if (isEmpty) {
      if (!relicList.hidden) {
        relicList.hidden = true;
      }
      if (!deferPopoverSync) {
        syncRelicPopover();
      }
      return;
    }

    if (relicList.hidden) {
      relicList.hidden = false;
    }

    for (let i = 0; i < safeRelics.length; i += 1) {
      const relic = safeRelics[i]!;
      const safeCharges = relic.charges;
      const isDepleted = !relic.active || (safeCharges !== null && safeCharges <= 0);
      const categoryClass = relic.category !== null ? ` nc-relic-slot--${relic.category}` : '';
      const btn = createEl(
        'button',
        `nc-relic-slot${categoryClass}${isDepleted ? ' nc-relic-slot--inactive' : ''}`,
      );
      btn.type = 'button';
      btn.dataset.relicId = relic.id;
      safeSetAttr(btn, 'aria-expanded', 'false');
      const stateDesc =
        safeCharges === null
          ? isDepleted
            ? '未生效'
            : '被动常驻'
          : safeCharges > 0 && relic.active
            ? `限次可用，余 ${safeCharges} 次`
            : '本局次数已耗尽';
      const synergySuffix =
        relic.synergyTags.length > 0
          ? `，共鸣：${relic.synergyTags.map((t) => t.label).join('/')}`
          : '';
      const displayUpside =
        relic.upside.length > 0 ? relic.upside : DEFAULT_RELIC_UPSIDE_FALLBACK;
      const displayDownside =
        relic.downside.length > 0 ? relic.downside : DEFAULT_RELIC_DOWNSIDE_FALLBACK;
      const ariaDesc = `${relic.name}（${getSafeRelicCategoryLabel(relic.category)} · ${stateDesc}），增益：${displayUpside}，代价：${displayDownside}${synergySuffix}`;
      safeSetAttr(btn, 'aria-label', ariaDesc);
      btn.title = ariaDesc;

      const iconCanvas = createEl('canvas', 'nc-relic-canvas');
      const iconCtx = prepareCanvas(iconCanvas, 16, 16);
      if (iconCtx && relic.category !== null) {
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

    if (!deferPopoverSync) {
      syncRelicPopover();
    }
  }

  function findRelicButton(target: EventTarget | null): HTMLButtonElement | null {
    if (!isDomElement(target)) {
      return null;
    }
    const found = target.closest('button[data-relic-id]');
    return isDomButtonElement(found) ? found : null;
  }

  function findSynergyButton(target: EventTarget | null): HTMLButtonElement | null {
    if (!isDomElement(target)) {
      return null;
    }
    const found = target.closest('button[data-synergy-tag]');
    return isDomButtonElement(found) ? found : null;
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
    const rawRelicId = currentRelics.find((r) => r.id === relicId)?.rawId ?? '';
    if (rawRelicId.length > 0) {
      handlers?.onSelectRelic?.(rawRelicId);
    }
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
    if (safeContains(relicPanel, related)) {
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
    if (safeContains(relicPanel, related)) {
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
    const battleRec = isPlainHudRecord(battle)
      ? (battle as unknown as Record<string, unknown>)
      : null;
    const rawBinding = battleRec !== null ? getOwnHudProp(battleRec, 'binding') : undefined;
    const bindingRec = isPlainHudRecord(rawBinding) ? rawBinding : null;
    if (battleRec === null || bindingRec === null) {
      if (!bindingBar.hidden) {
        bindingBar.hidden = true;
      }
      currentActiveSkills = [];
      currentActiveAllyElement = null;
      currentBattleLivingFoeCount = 0;
      lastBattleTargetKey = '';
      lastBindingHeaderKey = '';
      lastConditionPillKey = '';
      if (!bindingEnragePill.hidden || bindingEnrageHasTooltip) {
        bindingEnragePill.hidden = true;
        bindingEnragePill.textContent = '';
        bindingEnragePill.title = '';
        safeRemoveAttr(bindingEnragePill, 'aria-label');
        bindingEnrageHasTooltip = false;
      }
      if (lastBindingCodexKey !== 'hidden') {
        lastBindingCodexKey = 'hidden';
        bindingCodexPill.hidden = true;
        bindingCodexPill.textContent = '';
        bindingCodexPill.title = '';
        safeRemoveAttr(bindingCodexPill, 'aria-label');
        bindingCodexPill.className = 'nc-binding-codex-pill';
      }
      if (lastBindingTargetMetaKey !== '') {
        lastBindingTargetMetaKey = '';
        bindingTargetMeta.hidden = true;
        bindingTargetMeta.textContent = '';
        bindingTargetMeta.title = '';
        safeRemoveAttr(bindingTargetMeta, 'aria-label');
        bindingTargetMeta.className = 'nc-binding-target-meta nc-num';
      }
      if (lastPactSetupHintKey !== '') {
        lastPactSetupHintKey = '';
        pactHintStrip.hidden = true;
        pactHintStrip.textContent = '';
        pactHintStrip.title = '';
        safeRemoveAttr(pactHintStrip, 'aria-label');
        delete pactHintStrip.dataset.shiftPactTag;
        pactHintStrip.className = 'nc-pact-hint-strip nc-num';
      }
      if (lastBindingFillTransform !== 'scaleX(0)') {
        lastBindingFillTransform = 'scaleX(0)';
        if (bindingFill.style) {
          bindingFill.style.transform = 'scaleX(0)';
        }
      }
      if (lastBindingFactorsCompact) {
        lastBindingFactorsCompact = false;
        safeRemoveClass(bindingFactors, 'nc-binding-factors--compact');
      }
      if (lastFactorBonusKey !== EMPTY_FACTOR_BONUS_KEY) {
        lastFactorBonusKey = EMPTY_FACTOR_BONUS_KEY;
        factorBonusChip.hidden = true;
        factorBonusChip.textContent = '';
        factorBonusChip.title = '';
        safeRemoveAttr(factorBonusChip, 'aria-label');
        factorBonusChip.className = 'nc-factor-chip nc-num';
      }
      lastSkillSlotKeys[0] = '';
      lastSkillSlotKeys[1] = '';
      lastSkillSlotKeys[2] = '';
      lastPactBtnKey = '';
      lastFleeBtnKey = '';
      if (lastTargetBtnKey !== 'hidden') {
        lastTargetBtnKey = 'hidden';
        targetBtn.hidden = true;
      }
      if (lastBattleActionsDense) {
        lastBattleActionsDense = false;
        safeRemoveClass(battleActions, 'nc-battle-actions--dense');
      }
      if (lastBattleActionHintKey !== 'hidden') {
        lastBattleActionHintKey = 'hidden';
        battleActionHint.hidden = true;
        battleActionHint.title = '';
      }
      closeSkillPopover();
      return;
    }

    const rawSelectedTargetName = readOwnHudString(battleRec, 'selectedTargetName');
    const rawSelectedTargetRow = getOwnHudProp(battleRec, 'selectedTargetRow');
    const safeSelectedTargetRow: 'front' | 'back' | '' =
      rawSelectedTargetRow === 'front' || rawSelectedTargetRow === 'back'
        ? rawSelectedTargetRow
        : '';
    const safeTargetInstanceId = readOwnHudString(bindingRec, 'targetInstanceId');
    const rawTargetName = readOwnHudString(bindingRec, 'targetName');
    const safeTargetName = rawTargetName.length > 0 ? rawTargetName : '敌兽';

    const nextBattleTargetKey = `${rawSelectedTargetName}${HUD_SIG_FIELD}${safeSelectedTargetRow}${HUD_SIG_FIELD}${safeTargetInstanceId}${HUD_SIG_FIELD}${safeTargetName}`;
    const targetChanged =
      lastBattleTargetKey !== '' && lastBattleTargetKey !== nextBattleTargetKey;
    lastBattleTargetKey = nextBattleTargetKey;

    if (bindingBar.hidden) {
      bindingBar.hidden = false;
    }
    const rawFoes = getOwnHudProp(battleRec, 'foes');
    const foesList = Array.isArray(rawFoes) ? rawFoes : [];
    const rawAllies = getOwnHudProp(battleRec, 'allies');
    const alliesList = Array.isArray(rawAllies) ? rawAllies : [];
    const rawActiveSkills = getOwnHudProp(battleRec, 'activeSkills');
    const activeSkillsList = Array.isArray(rawActiveSkills) ? rawActiveSkills : null;
    currentActiveSkills = (activeSkillsList as readonly SkillSlotView[] | null) ?? [];

    let resolvedTargetSpeciesId = readOwnHudString(bindingRec, 'targetSpeciesId');
    let computedLivingFoeCount = 0;
    let hasLivingFoe = false;
    let hasLivingFrontFoe = false;
    let firstLivingFoeName = '';
    let firstLivingFoeRow: 'front' | 'back' | '' = '';
    const foeScanLimit = Math.min(foesList.length, MAX_HUD_BATTLE_UNIT_SCAN);
    for (let i = 0; i < foeScanLimit; i += 1) {
      if (!Object.prototype.hasOwnProperty.call(foesList, i)) {
        continue;
      }
      const rawFoe: unknown = foesList[i];
      if (!isPlainHudRecord(rawFoe)) {
        continue;
      }
      const foeHp = safeBoundedHudInt(getOwnHudProp(rawFoe, 'hp'), 0, 999999, 0);
      const rawFoeRow = getOwnHudProp(rawFoe, 'row');
      const foeRow: 'front' | 'back' | '' =
        rawFoeRow === 'front' || rawFoeRow === 'back' ? rawFoeRow : '';
      if (foeHp > 0) {
        computedLivingFoeCount += 1;
        hasLivingFoe = true;
        if (foeRow === 'front') {
          hasLivingFrontFoe = true;
        }
        if (firstLivingFoeName.length === 0 && firstLivingFoeRow.length === 0) {
          firstLivingFoeName = readOwnHudString(rawFoe, 'name');
          firstLivingFoeRow = foeRow;
        }
      }
      if (
        resolvedTargetSpeciesId.length === 0 &&
        safeTargetInstanceId.length > 0 &&
        readOwnHudString(rawFoe, 'instanceId') === safeTargetInstanceId
      ) {
        resolvedTargetSpeciesId = readOwnHudString(rawFoe, 'speciesId');
      }
    }

    const rawLivingFoeCount = getOwnHudProp(battleRec, 'livingFoeCount');
    const livingFoeCount =
      rawLivingFoeCount !== undefined && rawLivingFoeCount !== null
        ? safeBoundedHudInt(
            rawLivingFoeCount,
            0,
            MAX_HUD_BATTLE_UNIT_SCAN,
            computedLivingFoeCount,
          )
        : computedLivingFoeCount;
    currentBattleLivingFoeCount = livingFoeCount;

    // Compact in-battle target Codex status pill (✦ 新种 / ✓ 已入谱), memoized for 0 steady-frame writes
    let matchedCodexBoundCount = -1;
    const codexRec = isPlainHudRecord(codex)
      ? (codex as unknown as Record<string, unknown>)
      : null;
    const rawCodexEntries = codexRec !== null ? getOwnHudProp(codexRec, 'entries') : undefined;
    if (resolvedTargetSpeciesId.length > 0 && Array.isArray(rawCodexEntries)) {
      const codexScanLimit = Math.min(rawCodexEntries.length, MAX_HUD_CODEX_SCAN);
      for (let i = 0; i < codexScanLimit; i += 1) {
        if (!Object.prototype.hasOwnProperty.call(rawCodexEntries, i)) {
          continue;
        }
        const rawEntry: unknown = rawCodexEntries[i];
        if (!isPlainHudRecord(rawEntry)) {
          continue;
        }
        if (readOwnHudString(rawEntry, 'speciesId') === resolvedTargetSpeciesId) {
          matchedCodexBoundCount = safeBoundedHudInt(
            getOwnHudProp(rawEntry, 'boundCount'),
            0,
            999999,
            0,
          );
          break;
        }
      }
    }
    const nextBindingCodexKey =
      matchedCodexBoundCount < 0
        ? 'hidden'
        : matchedCodexBoundCount > 0
          ? `b${HUD_SIG_FIELD}${safeTargetName}${HUD_SIG_FIELD}${matchedCodexBoundCount}`
          : `n${HUD_SIG_FIELD}${safeTargetName}`;
    if (nextBindingCodexKey !== lastBindingCodexKey) {
      lastBindingCodexKey = nextBindingCodexKey;
      if (matchedCodexBoundCount < 0) {
        bindingCodexPill.hidden = true;
        bindingCodexPill.textContent = '';
        bindingCodexPill.title = '';
        safeRemoveAttr(bindingCodexPill, 'aria-label');
        bindingCodexPill.className = 'nc-binding-codex-pill';
      } else if (matchedCodexBoundCount === 0) {
        const newTip = `未入兽谱新种「${safeTargetName}」· 成功结契可收录入谱并永久提升兽谱共鸣`;
        bindingCodexPill.hidden = false;
        bindingCodexPill.className = 'nc-binding-codex-pill nc-binding-codex-pill--new';
        bindingCodexPill.textContent = '✦ 新种';
        bindingCodexPill.title = newTip;
        safeSetAttr(bindingCodexPill, 'aria-label', newTip);
      } else {
        const boundTip = `「${safeTargetName}」已收录入兽谱（已结契 ${matchedCodexBoundCount} 次）`;
        bindingCodexPill.hidden = false;
        bindingCodexPill.className = 'nc-binding-codex-pill nc-binding-codex-pill--bound';
        bindingCodexPill.textContent = '✓ 已入谱';
        bindingCodexPill.title = boundTip;
        safeSetAttr(bindingCodexPill, 'aria-label', boundTip);
      }
    }

    const metaEl = getOwnHudProp(bindingRec, 'targetElement');
    const rawMetaRow = getOwnHudProp(bindingRec, 'targetRow');
    const metaRow: 'front' | 'back' | undefined =
      rawMetaRow === 'front' || rawMetaRow === 'back' ? rawMetaRow : undefined;
    const rawMetaShield = getOwnHudProp(bindingRec, 'targetShield');
    const metaShield =
      rawMetaShield !== undefined && rawMetaShield !== null
        ? safeBoundedHudInt(rawMetaShield, 0, 999999, 0)
        : undefined;
    const rawMetaHp = getOwnHudProp(bindingRec, 'targetHp');
    const metaHp =
      rawMetaHp !== undefined && rawMetaHp !== null
        ? safeBoundedHudInt(rawMetaHp, 0, 999999, 0)
        : undefined;
    const rawMetaMaxHp = getOwnHudProp(bindingRec, 'targetMaxHp');
    const metaMaxHp =
      rawMetaMaxHp !== undefined && rawMetaMaxHp !== null
        ? safeBoundedHudInt(rawMetaMaxHp, 1, 999999, 1)
        : undefined;
    const frontCleared = hasLivingFoe && !hasLivingFrontFoe;
    let backSnipeCount = 0;
    let firstBackSnipeKey = '';
    let backSnipeKeysLabel = '';
    if (activeSkillsList !== null) {
      const scanLimit = Math.min(activeSkillsList.length, skillSlotRefs.length);
      for (let i = 0; i < scanLimit; i += 1) {
        if (!Object.prototype.hasOwnProperty.call(activeSkillsList, i)) {
          continue;
        }
        const rawSk: unknown = activeSkillsList[i];
        if (!isPlainHudRecord(rawSk)) {
          continue;
        }
        const skRowTarget = getOwnHudProp(rawSk, 'rowTarget');
        const skName = readOwnHudString(rawSk, 'name');
        if (skRowTarget === 'back' || skName.endsWith('·后')) {
          const rawHint = readOwnHudString(rawSk, 'keyHint');
          const hint =
            rawHint.length > 0
              ? rawHint
              : i >= 0 && i < DEFAULT_SKILL_KEYS.length
                ? DEFAULT_SKILL_KEYS[i]!
                : String(i + 1);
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
    const nextTargetMetaKey = `${safeTargetName}${HUD_SIG_FIELD}${safeMetaElLabel}${HUD_SIG_FIELD}${metaRow ?? ''}${HUD_SIG_FIELD}${backMetaMode}${HUD_SIG_FIELD}${metaShield ?? ''}${HUD_SIG_FIELD}${metaHp ?? ''}${HUD_SIG_FIELD}${metaMaxHp ?? ''}`;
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
        const tipParts: string[] = [safeTargetName];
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
        safeSetAttr(bindingTargetMeta, 'aria-label', fullMetaTip);
      } else {
        bindingTargetMeta.hidden = true;
        bindingTargetMeta.textContent = '';
        bindingTargetMeta.title = '';
        safeRemoveAttr(bindingTargetMeta, 'aria-label');
        bindingTargetMeta.className = 'nc-binding-target-meta nc-num';
      }
    }
    const safeBattleTurn = safeBoundedHudInt(getOwnHudProp(battleRec, 'turn'), 1, 9999, 1);
    const rawBattleEnrage = getOwnHudProp(battleRec, 'enemyEnrageStacks');
    const rawBindingEnrage = getOwnHudProp(bindingRec, 'enrageStacks');
    const enrageSource =
      typeof rawBattleEnrage === 'number' && Number.isFinite(rawBattleEnrage)
        ? rawBattleEnrage
        : rawBindingEnrage;
    const enrageStacks = safeBoundedHudInt(enrageSource, 0, MAX_HUD_PCT, 0);
    const chance = safeBoundedHudInt(getOwnHudProp(bindingRec, 'chancePct'), 0, 100, 0);
    const rawAttemptsRem = getOwnHudProp(bindingRec, 'attemptsRemaining');
    const rawMaxAttempts = getOwnHudProp(bindingRec, 'maxAttempts');
    const safeAttemptsRem =
      typeof rawAttemptsRem === 'number' && Number.isFinite(rawAttemptsRem)
        ? safeBoundedHudInt(rawAttemptsRem, 0, MAX_HUD_PCT, 0)
        : undefined;
    const safeMaxAttempts =
      typeof rawMaxAttempts === 'number' && Number.isFinite(rawMaxAttempts)
        ? safeBoundedHudInt(rawMaxAttempts, 1, MAX_HUD_PCT, 1)
        : undefined;
    const attemptsExhausted = safeAttemptsRem !== undefined && safeAttemptsRem <= 0;
    const attemptsHeaderKey = `${safeAttemptsRem ?? 'n'}/${safeMaxAttempts ?? 'n'}`;
    const nextBindingHeaderKey =
      `${safeTargetName}${HUD_SIG_FIELD}${safeBattleTurn}${HUD_SIG_FIELD}${enrageStacks}${HUD_SIG_FIELD}${chance}${HUD_SIG_FIELD}${attemptsHeaderKey}`;
    if (nextBindingHeaderKey !== lastBindingHeaderKey) {
      lastBindingHeaderKey = nextBindingHeaderKey;
      bindingTargetName.textContent = safeTargetName;
      bindingTurnTag.textContent = `第 ${safeBattleTurn} 回合`;
      bindingTurnTag.hidden = false;
      const battleTurnTip = formatBindingTurnTooltip(safeBattleTurn);
      bindingTurnTag.title = battleTurnTip;
      safeSetAttr(bindingTurnTag, 'aria-label', battleTurnTip);
      if (enrageStacks > 0) {
        const enrageTip = formatBindingEnrageTooltip(enrageStacks, attemptsExhausted);
        bindingEnragePill.hidden = false;
        bindingEnragePill.textContent = `▲ 激怒×${enrageStacks}`;
        bindingEnragePill.title = enrageTip;
        safeSetAttr(bindingEnragePill, 'aria-label', enrageTip);
        bindingEnrageHasTooltip = true;
      } else {
        bindingEnragePill.hidden = true;
        if (bindingEnrageHasTooltip) {
          bindingEnragePill.title = '';
          safeRemoveAttr(bindingEnragePill, 'aria-label');
          bindingEnrageHasTooltip = false;
        }
      }
      bindingChanceLabel.textContent =
        safeAttemptsRem !== undefined && safeMaxAttempts !== undefined
          ? `结契率（余 ${safeAttemptsRem}/${safeMaxAttempts}）`
          : '结契成功率';
      bindingChanceVal.textContent = `${chance}%`;
      const chanceTip = formatBindingChanceTooltip(chance, safeAttemptsRem, safeMaxAttempts);
      bindingChanceWrap.title = chanceTip;
      safeSetAttr(bindingChanceWrap, 'aria-label', chanceTip);
      safeSetAttr(bindingTrack, 'aria-valuenow', String(chance));
    }
    const chanceRatio = formatScaleRatio(chance / 100);
    const nextBindingFillTransform = `scaleX(${chanceRatio})`;
    if (lastBindingFillTransform !== nextBindingFillTransform) {
      lastBindingFillTransform = nextBindingFillTransform;
      if (bindingFill.style) {
        bindingFill.style.transform = nextBindingFillTransform;
      }
    }

    let validAllyCount = 0;
    let activeAllyRec: Record<string, unknown> | undefined;
    const allyScanLimit = Math.min(alliesList.length, MAX_HUD_BATTLE_UNIT_SCAN);
    for (let i = 0; i < allyScanLimit; i += 1) {
      if (!Object.prototype.hasOwnProperty.call(alliesList, i)) {
        continue;
      }
      const rawAlly: unknown = alliesList[i];
      if (!isPlainHudRecord(rawAlly)) {
        continue;
      }
      validAllyCount += 1;
      if (activeAllyRec === undefined && getOwnHudProp(rawAlly, 'isActive') === true) {
        activeAllyRec = rawAlly;
      }
    }
    const rawActiveAllyElement =
      activeAllyRec !== undefined ? getOwnHudProp(activeAllyRec, 'element') : undefined;
    const activeAllyElement: ElementId | null = isValidElementId(rawActiveAllyElement)
      ? rawActiveAllyElement
      : null;
    currentActiveAllyElement = activeAllyElement;
    const activeAllyHp =
      activeAllyRec !== undefined
        ? safeBoundedHudInt(getOwnHudProp(activeAllyRec, 'hp'), 0, 999999, 0)
        : 1;
    const activeAllyAlive = validAllyCount === 0 ? false : activeAllyHp > 0;

    const conditionMet = getOwnHudProp(bindingRec, 'conditionMet') === true;
    const rawBondConditionLabel = readOwnHudString(bindingRec, 'bondConditionLabel');
    const hasBondCondition = rawBondConditionLabel.length > 0;
    const progressText = readOwnHudString(bindingRec, 'bondConditionProgress');
    const hasBondProgress = progressText.length > 0;
    const progressSuffix = hasBondProgress ? `（${progressText}）` : '';
    const conditionText = hasBondCondition
      ? conditionMet
        ? activeAllyAlive || attemptsExhausted
          ? `✓ 条件达成：${rawBondConditionLabel}${progressSuffix}`
          : `✓ 条件达成：${rawBondConditionLabel}${progressSuffix}（需先换存活主战）`
        : `✕ 未满足：${rawBondConditionLabel}${progressSuffix}`
      : '';

    const rawBreakdown = getOwnHudProp(bindingRec, 'breakdown');
    const breakdownRec = isPlainHudRecord(rawBreakdown) ? rawBreakdown : null;
    const rawBonusPct =
      breakdownRec !== null ? getOwnHudProp(breakdownRec, 'relicAffixBonusPct') : undefined;
    const bonusPct =
      rawBonusPct !== undefined
        ? safeBoundedHudSignedInt(rawBonusPct, -MAX_HUD_PCT, MAX_HUD_PCT, 0)
        : 0;
    const hasBonus = bonusPct !== 0;
    const useCompactContainer = hasBonus && hasBondCondition;
    const useCompactLabels =
      useCompactContainer && (conditionText.length >= 16 || hasBondProgress);

    if (useCompactContainer !== lastBindingFactorsCompact) {
      lastBindingFactorsCompact = useCompactContainer;
      safeToggleClass(bindingFactors, 'nc-binding-factors--compact', useCompactContainer);
    }

    const rawBasePct =
      breakdownRec !== null ? getOwnHudProp(breakdownRec, 'basePct') : undefined;
    const basePctVal =
      typeof rawBasePct === 'number' && Number.isFinite(rawBasePct)
        ? safeBoundedHudInt(rawBasePct, 0, MAX_HUD_PCT, 0)
        : null;
    const nextFactorBaseKey =
      basePctVal !== null ? `${basePctVal}${HUD_SIG_FIELD}${useCompactLabels ? 1 : 0}` : 'hidden';
    if (nextFactorBaseKey !== lastFactorBaseKey) {
      lastFactorBaseKey = nextFactorBaseKey;
      if (basePctVal !== null) {
        factorBaseChip.hidden = false;
        factorBaseChip.textContent = useCompactLabels
          ? `基础${basePctVal}%`
          : `基础 ${basePctVal}%`;
        const baseTip = `基础结契率 ${basePctVal}%`;
        factorBaseChip.title = baseTip;
        safeSetAttr(factorBaseChip, 'aria-label', baseTip);
      } else {
        factorBaseChip.hidden = true;
        factorBaseChip.textContent = '';
        factorBaseChip.title = '';
        safeRemoveAttr(factorBaseChip, 'aria-label');
      }
    }

    const rawWeakBonus =
      breakdownRec !== null ? getOwnHudProp(breakdownRec, 'weaknessBonusPct') : undefined;
    const weakBonus = safeBoundedHudSignedInt(rawWeakBonus, -MAX_HUD_PCT, MAX_HUD_PCT, 0);
    const rawSameClanCount =
      breakdownRec !== null ? getOwnHudProp(breakdownRec, 'sameClanCount') : undefined;
    const sameClanCount = safeBoundedHudInt(rawSameClanCount, 0, MAX_HUD_CLAN_COUNT, 0);
    const rawSameClanBonus =
      breakdownRec !== null ? getOwnHudProp(breakdownRec, 'sameClanBonusPct') : undefined;
    const sameClanBonus = safeBoundedHudSignedInt(rawSameClanBonus, -MAX_HUD_PCT, MAX_HUD_PCT, 0);
    const rawHostilityPenalty =
      breakdownRec !== null ? getOwnHudProp(breakdownRec, 'hostilityPenaltyPct') : undefined;
    const hostilityPenalty = Math.abs(
      safeBoundedHudSignedInt(rawHostilityPenalty, -MAX_HUD_PCT, MAX_HUD_PCT, 0),
    );

    const weakSigned = weakBonus >= 0 ? `+${weakBonus}` : String(weakBonus);
    const nextFactorWeakKey = `${weakBonus}${HUD_SIG_FIELD}${useCompactLabels ? 1 : 0}${HUD_SIG_FIELD}${attemptsExhausted ? 1 : 0}`;
    if (nextFactorWeakKey !== lastFactorWeakKey) {
      lastFactorWeakKey = nextFactorWeakKey;
      factorWeakText.textContent = useCompactLabels
        ? `▲弱${weakSigned}%`
        : `▲ 虚弱 ${weakSigned}%`;
      const weakTip = attemptsExhausted
        ? weakBonus >= 40
          ? `目标虚弱已满 5 层（结契加成 ${weakSigned}%）；本战结契次数已耗尽，但虚弱仍压低敌兽出伤（每层 -7%、上限 -35%），请专注击败敌兽`
          : weakBonus > 0
            ? `目标虚弱结契加成（${weakSigned}%）；本战结契次数已耗尽，继续叠虚弱仍可压低敌兽出伤（每层 -7%、上限 -35%），助于稳步击败敌兽`
            : `目标虚弱结契加成（${weakSigned}%）；本战结契次数已耗尽，施放挂弱技仍可压低敌兽出伤（每层 -7%、上限 -35%），助于稳步击败敌兽`
        : weakBonus >= 40
          ? `目标虚弱结契加成已达上限（${weakSigned}%，满 5 层，每层 +8%）；可直接按 [P] 尝试结契，或借同族与降敌意进一步提契`
          : weakBonus > 0
            ? `目标虚弱结契加成（${weakSigned}%，每层 +8%）；继续施放挂弱技或借破盾遗物叠层可进一步提高 [P] 结契成功率`
            : weakBonus === 0
              ? `目标虚弱结契加成（${weakSigned}%）：当前未挂虚弱，战中切出挂弱夜兽或借破盾遗物叠层（每层 +8%）可显著提高 [P] 结契成功率`
              : `目标虚弱结契修正（${weakSigned}%，每层虚弱 +8%）：战中切出挂弱夜兽或借破盾遗物叠层可提高 [P] 结契成功率`;
      factorWeakChip.title = weakTip;
      safeSetAttr(factorWeakChip, 'aria-label', weakTip);
    }

    const clanSigned = sameClanBonus >= 0 ? `+${sameClanBonus}` : String(sameClanBonus);
    const nextFactorClanKey = `${sameClanCount}${HUD_SIG_FIELD}${sameClanBonus}${HUD_SIG_FIELD}${useCompactLabels ? 1 : 0}`;
    if (nextFactorClanKey !== lastFactorClanKey) {
      lastFactorClanKey = nextFactorClanKey;
      factorClanText.textContent = useCompactLabels
        ? `▲同×${sameClanCount}${clanSigned}%`
        : `▲ 同族×${sameClanCount} ${clanSigned}%`;
      const clanTip =
        sameClanCount > 0
          ? `队伍同族结契加成（同族×${sameClanCount}，${clanSigned}%，每名存活同族 +8%；携同族夜兽出征可共鸣提契）`
          : `队伍同族结契加成（${clanSigned}%，每名存活同族 +8%）：携与目标同族夜兽入阵可获得额外结契加成`;
      factorClanChip.title = clanTip;
      safeSetAttr(factorClanChip, 'aria-label', clanTip);
    }

    const rawFloorHostility =
      breakdownRec !== null ? getOwnHudProp(breakdownRec, 'floorHostility') : undefined;
    const rawTargetHostility =
      breakdownRec !== null ? getOwnHudProp(breakdownRec, 'targetHostility') : undefined;
    const rawEffectiveHostility = getOwnHudProp(bindingRec, 'effectiveHostility');
    const safeFloorH =
      typeof rawFloorHostility === 'number' && Number.isFinite(rawFloorHostility)
        ? safeBoundedHudInt(rawFloorHostility, 0, MAX_HUD_HOSTILITY, 0)
        : null;
    const safeTargetH =
      typeof rawTargetHostility === 'number' && Number.isFinite(rawTargetHostility)
        ? safeBoundedHudInt(rawTargetHostility, 0, MAX_HUD_HOSTILITY, 0)
        : null;
    const hasDetailedHostility = safeFloorH !== null || safeTargetH !== null;
    const safeEffectiveH =
      typeof rawEffectiveHostility === 'number' && Number.isFinite(rawEffectiveHostility)
        ? safeBoundedHudInt(rawEffectiveHostility, 0, MAX_HUD_HOSTILITY, 0)
        : hasDetailedHostility
          ? safeBoundedHudInt((safeFloorH ?? 0) + (safeTargetH ?? 0), 0, MAX_HUD_HOSTILITY, 0)
          : null;
    const nextFactorHostKey = hasDetailedHostility
      ? `${hostilityPenalty}${HUD_SIG_FIELD}${useCompactLabels ? 1 : 0}${HUD_SIG_FIELD}d${HUD_SIG_FIELD}${safeEffectiveH ?? 'n'}${HUD_SIG_FIELD}${safeFloorH ?? 'n'}${HUD_SIG_FIELD}${safeTargetH ?? 'n'}`
      : `${hostilityPenalty}${HUD_SIG_FIELD}${useCompactLabels ? 1 : 0}`;
    if (nextFactorHostKey !== lastFactorHostKey) {
      lastFactorHostKey = nextFactorHostKey;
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
      safeSetAttr(factorHostChip, 'aria-label', hostTip);
    }

    let bonusDetails: string[] | null = null;
    let nextFactorBonusKey = EMPTY_FACTOR_BONUS_KEY;
    if (hasBonus) {
      const rawBonusDetails =
        breakdownRec !== null ? getOwnHudProp(breakdownRec, 'relicAffixBonusDetails') : undefined;
      if (Array.isArray(rawBonusDetails)) {
        const scanLimit = Math.min(rawBonusDetails.length, MAX_BONUS_DETAIL_SCAN);
        for (let i = 0; i < scanLimit; i += 1) {
          if (!Object.prototype.hasOwnProperty.call(rawBonusDetails, i)) {
            continue;
          }
          const entry: unknown = rawBonusDetails[i];
          if (typeof entry === 'string') {
            const cleaned = sanitizeHudControlChars(entry).trim();
            if (cleaned.length > 0) {
              if (bonusDetails === null) {
                bonusDetails = [];
              }
              bonusDetails.push(cleaned);
            }
          }
        }
      }
      const bonusDetailsKey = bonusDetails !== null ? bonusDetails.join(HUD_SIG_FIELD) : '';
      nextFactorBonusKey = `${bonusPct}${HUD_SIG_FIELD}${useCompactLabels ? 1 : 0}${HUD_SIG_FIELD}${bonusDetailsKey}`;
    }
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
          bonusDetails !== null && bonusDetails.length > 0
            ? `遗物与当前主战词条净结契修正（${signedBonusPct}%）：${bonusDetails.join('、')}`
            : `遗物与当前主战词条净结契修正（${signedBonusPct}%）`;
        factorBonusChip.title = bonusTip;
        safeSetAttr(factorBonusChip, 'aria-label', bonusTip);
      } else {
        factorBonusChip.hidden = true;
        factorBonusChip.className = 'nc-factor-chip nc-num';
        factorBonusChip.textContent = '';
        factorBonusChip.title = '';
        safeRemoveAttr(factorBonusChip, 'aria-label');
      }
    }

    const nextConditionPillKey = hasBondCondition
      ? `${conditionMet ? 1 : 0}${HUD_SIG_FIELD}${conditionText}`
      : 'hidden';
    if (nextConditionPillKey !== lastConditionPillKey) {
      lastConditionPillKey = nextConditionPillKey;
      if (hasBondCondition) {
        conditionPill.hidden = false;
        conditionPill.className = conditionMet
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
    const canPact = activeAllyAlive && conditionMet && !attemptsExhausted;
    const isPartyFull = validAllyCount >= 3;

    const rawPactHint = suppressPactHint ? '' : readOwnHudString(bindingRec, 'pactSetupHint');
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
      effectivePactHint.length > 0
        ? `${effectivePactHint}${HUD_SIG_FIELD}${showShiftPactTag ? 1 : 0}`
        : '';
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
          safeSetAttr(pactHintStrip, 
            'aria-label',
            `${effectivePactHint}，满编按 Shift+P 跳过换位直接仅入谱`,
          );
        } else {
          delete pactHintStrip.dataset.shiftPactTag;
          pactHintStrip.title = effectivePactHint;
          safeSetAttr(pactHintStrip, 'aria-label', effectivePactHint);
        }
      } else {
        pactHintStrip.hidden = true;
        pactHintStrip.className = 'nc-pact-hint-strip nc-num';
        pactHintStrip.textContent = '';
        pactHintStrip.title = '';
        safeRemoveAttr(pactHintStrip, 'aria-label');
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
        const rawSk: unknown =
          activeSkillsList !== null && Object.prototype.hasOwnProperty.call(activeSkillsList, i)
            ? activeSkillsList[i]
            : undefined;
        const sk = isPlainHudRecord(rawSk) ? rawSk : undefined;
        const fallback =
          !hasExplicitSkills && i >= 0 && i < DEFAULT_SKILL_FALLBACKS.length
            ? DEFAULT_SKILL_FALLBACKS[i]
            : undefined;
        if (!sk && !fallback) {
          if (lastSkillSlotKeys[i] !== 'hidden') {
            lastSkillSlotKeys[i] = 'hidden';
            wrap.hidden = true;
            safeRemoveClass(wrap, 'nc-skill-slot--disabled');
            wrap.title = '';
            btn.hidden = true;
            btn.disabled = true;
            btn.textContent = '';
            btn.title = '';
            safeRemoveAttr(btn, 'aria-description');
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
        const rawKeyHint = sk !== undefined ? readOwnHudString(sk, 'keyHint') : '';
        const rawName = sk !== undefined ? readOwnHudString(sk, 'name') : '';
        const keyLabel =
          rawKeyHint.length > 0
            ? rawKeyHint
            : (fallback?.key ??
              (i >= 0 && i < DEFAULT_SKILL_KEYS.length ? DEFAULT_SKILL_KEYS[i]! : String(i + 1)));
        const nameLabel = rawName.length > 0 ? rawName : (fallback?.name ?? '秘技');
        const skId = sk !== undefined ? readOwnHudString(sk, 'id') : '';
        const skillEl = skId.length > 0 ? SKILL_ELEMENT_BY_ID.get(skId) : undefined;
        const isOffensiveSkill = skId.length > 0 && SKILL_IS_OFFENSIVE_BY_ID.get(skId) === true;
        const crossEl: ElementId | null =
          skillEl !== undefined &&
          isOffensiveSkill &&
          activeAllyElement !== null &&
          skillEl !== activeAllyElement
            ? skillEl
            : null;
        const rawRowTarget = sk !== undefined ? getOwnHudProp(sk, 'rowTarget') : undefined;
        const rowTarget = rawRowTarget === 'front' || rawRowTarget === 'back' ? rawRowTarget : '';
        const backSuffix = rowTarget === 'back' && livingFoeCount >= 2 ? '·后' : '';
        const rawCostTag = sk !== undefined ? readOwnHudString(sk, 'costTag') : '';
        const costSuffix = rawCostTag.length > 0 ? `·${rawCostTag}` : '';
        const blocked = sk !== undefined && getOwnHudProp(sk, 'castable') === false;
        const skillDesc = sk !== undefined ? readOwnHudString(sk, 'description') : '';
        const blockedMsg = sk !== undefined ? readOwnHudString(sk, 'blockedReason') : '';
        const rawImpact = sk !== undefined ? getOwnHudProp(sk, 'impactPreview') : undefined;
        const impact = isPlainHudRecord(rawImpact) ? rawImpact : null;
        const impactTarget = impact !== null ? readOwnHudString(impact, 'targetSummary') : '';
        const impactMatchup = impact !== null ? readOwnHudString(impact, 'matchupTag') : '';
        const impactEffect = impact !== null ? readOwnHudString(impact, 'effectSummary') : '';
        const rawSkillIndex = sk !== undefined ? getOwnHudProp(sk, 'skillIndex') : undefined;
        const safeSkillIndex =
          typeof rawSkillIndex === 'number' &&
          Number.isSafeInteger(rawSkillIndex) &&
          rawSkillIndex >= 0 &&
          rawSkillIndex <= MAX_HUD_PCT
            ? rawSkillIndex
            : i;
        const skillIndexStr = String(safeSkillIndex);
        const nextSlotKey =
          `v${HUD_SIG_FIELD}${keyLabel}${HUD_SIG_FIELD}${nameLabel}${HUD_SIG_FIELD}${skillEl ?? ''}${HUD_SIG_FIELD}${crossEl ?? ''}${HUD_SIG_FIELD}${activeAllyElement ?? ''}${HUD_SIG_FIELD}${backSuffix}${HUD_SIG_FIELD}${costSuffix}${HUD_SIG_FIELD}${blocked ? 1 : 0}${HUD_SIG_FIELD}${skillIndexStr}${HUD_SIG_FIELD}${rowTarget}${HUD_SIG_FIELD}${blockedMsg}${HUD_SIG_FIELD}${impact !== null ? 1 : 0}${HUD_SIG_FIELD}${impactTarget}${HUD_SIG_FIELD}${impactMatchup}${HUD_SIG_FIELD}${impactEffect}${HUD_SIG_FIELD}${skillDesc}`;
        if (lastSkillSlotKeys[i] !== nextSlotKey) {
          lastSkillSlotKeys[i] = nextSlotKey;
          wrap.hidden = false;
          btn.hidden = false;
          btn.textContent =
            crossEl !== null
              ? `[${keyLabel}] ${nameLabel}${backSuffix}${costSuffix}`
              : `[${keyLabel}] ${nameLabel}${backSuffix}${costSuffix}${blocked ? ' ✕' : ''}`;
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
            if (blocked) {
              btn.appendChild(createEl('span', 'nc-skill-blocked-mark', ' ✕'));
            }
          } else {
            delete btn.dataset.crossElement;
          }
          safeToggleClass(wrap, 'nc-skill-slot--disabled', blocked);
          let impactTip = '';
          if (impact !== null) {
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
          safeSetAttr(btn, 'aria-description', tipText);
          wrap.title = blocked ? tipText : '';
          btn.dataset.skillIndex = skillIndexStr;
        }
      }

      const showTargetCycle = handlers?.onCycleTarget !== undefined && livingFoeCount >= 2;
      if (showTargetCycle) {
        const targetLabel =
          rawSelectedTargetName.length > 0
            ? rawSelectedTargetName
            : firstLivingFoeName.length > 0
              ? firstLivingFoeName
              : '目标';
        const rowTag = (safeSelectedTargetRow || firstLivingFoeRow) === 'back' ? '·后' : '·前';
        const nextTargetBtnKey = `v${HUD_SIG_FIELD}${targetLabel}${HUD_SIG_FIELD}${rowTag}`;
        if (lastTargetBtnKey !== nextTargetBtnKey) {
          lastTargetBtnKey = nextTargetBtnKey;
          targetBtn.hidden = false;
          targetBtn.textContent = `[Tab] ◎${targetLabel}${rowTag}`;
          targetBtn.title = TARGET_BTN_TOOLTIP;
          safeSetAttr(targetBtn, 'aria-label', TARGET_BTN_TOOLTIP);
        }
      } else if (lastTargetBtnKey !== 'hidden') {
        lastTargetBtnKey = 'hidden';
        targetBtn.hidden = true;
      }

      const nextDense = visibleSkillCount >= 3 && showTargetCycle;
      if (nextDense !== lastBattleActionsDense) {
        lastBattleActionsDense = nextDense;
        safeToggleClass(battleActions, 'nc-battle-actions--dense', nextDense);
      }

      const targetDiffersFromPact =
        showTargetCycle &&
        rawSelectedTargetName.length > 0 &&
        rawSelectedTargetName !== safeTargetName;
      const densePactLabel = visibleSkillCount >= 3 ? 1 : 0;
      const condLabelForTip = rawBondConditionLabel;
      const nextPactBtnKey = `${canPact ? 1 : 0}${HUD_SIG_FIELD}${attemptsExhausted ? 1 : 0}${HUD_SIG_FIELD}${activeAllyAlive ? 1 : 0}${HUD_SIG_FIELD}${conditionMet ? 1 : 0}${HUD_SIG_FIELD}${targetDiffersFromPact ? 1 : 0}${HUD_SIG_FIELD}${densePactLabel}${HUD_SIG_FIELD}${isPartyFull ? 1 : 0}${HUD_SIG_FIELD}${chance}${HUD_SIG_FIELD}${safeTargetName}${HUD_SIG_FIELD}${condLabelForTip}`;
      if (lastPactBtnKey !== nextPactBtnKey) {
        lastPactBtnKey = nextPactBtnKey;
        pactBtn.disabled = !canPact;
        safeToggleClass(pactSlot, 'nc-pact-slot--disabled', !canPact);
        const lockSuffix = !conditionMet ? ' ✕' : '';
        pactBtn.textContent = attemptsExhausted
          ? '[P] 结契次数耗尽'
          : !activeAllyAlive
            ? '[P] 需先换阵'
            : targetDiffersFromPact
              ? visibleSkillCount >= 3
                ? `[P] 契·${safeTargetName} ${chance}%${lockSuffix}`
                : `[P] 结契·${safeTargetName} ${chance}%${lockSuffix}`
              : `[P] 结契 ${chance}%${lockSuffix}`;
        const pactTooltip = canPact
          ? isPartyFull
            ? `按 [P] 对「${safeTargetName}」尝试结契（当前成功率 ${chance}%；满编按 [P] 选替换槽位，按 [Shift+P] 直接仅入谱（跳过换位弹窗））`
            : `按 [P] 对「${safeTargetName}」尝试结契（当前成功率 ${chance}%）`
          : attemptsExhausted
            ? '本战结契次数已耗尽，无法再次尝试结契'
            : !activeAllyAlive
              ? '当前主战已倒下，请先按 [1]/[2]/[3] 切换存活夜兽后再结契'
              : `尚未满足结契条件：${rawBondConditionLabel.length > 0 ? rawBondConditionLabel : '请先达成目标结契条件'}`;
        pactBtn.title = pactTooltip;
        safeSetAttr(pactBtn, 'aria-label', pactTooltip);
        safeSetAttr(pactBtn, 'aria-description', pactTooltip);
        if (canPact) {
          pactSlot.title = '';
          safeRemoveAttr(pactSlot, 'aria-label');
          delete pactBtn.dataset.pactLockReason;
        } else {
          pactSlot.title = pactTooltip;
          safeSetAttr(pactSlot, 'aria-label', pactTooltip);
          pactBtn.dataset.pactLockReason = attemptsExhausted
            ? 'exhausted'
            : !activeAllyAlive
              ? 'ally_fainted'
              : 'condition_unmet';
        }
      }

      const isBossBattle = getOwnHudProp(battleRec, 'isBoss') === true;
      const isEliteTrial = getOwnHudProp(battleRec, 'isEliteTrial') === true;
      const canFlee = getOwnHudProp(battleRec, 'canFlee') !== false && !isBossBattle && !isEliteTrial;
      const rawFleeDelta = getOwnHudProp(battleRec, 'fleeHostilityDelta');
      const fleeDelta = safeBoundedHudInt(rawFleeDelta, 0, MAX_HUD_HOSTILITY, 10);
      const nextFleeBtnKey = `${canFlee ? 1 : 0}${HUD_SIG_FIELD}${showTargetCycle ? 1 : 0}${HUD_SIG_FIELD}${fleeDelta}${HUD_SIG_FIELD}${isEliteTrial ? 1 : 0}${HUD_SIG_FIELD}${isBossBattle ? 1 : 0}`;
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
    } else if (getOwnHudProp(battleRec, 'canFlee') !== undefined) {
      const rawFleeDelta = getOwnHudProp(battleRec, 'fleeHostilityDelta');
      const fleeDelta = safeBoundedHudInt(rawFleeDelta, 0, MAX_HUD_HOSTILITY, 10);
      const isBossBattle = getOwnHudProp(battleRec, 'isBoss') === true;
      const isEliteTrial = getOwnHudProp(battleRec, 'isEliteTrial') === true;
      const canFleeNonInteractive =
        getOwnHudProp(battleRec, 'canFlee') !== false && !isBossBattle && !isEliteTrial;
      const nextHintKey = `v${HUD_SIG_FIELD}${canFleeNonInteractive ? 1 : 0}${HUD_SIG_FIELD}${fleeDelta}${HUD_SIG_FIELD}${isBossBattle ? 1 : 0}${HUD_SIG_FIELD}${isEliteTrial ? 1 : 0}${HUD_SIG_FIELD}${isPartyFull ? 1 : 0}${HUD_SIG_FIELD}${canPact ? 1 : 0}`;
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
  }

  // =========================================================================
  // Topbar, Battle Action & Global Listeners (cleaned up on destroy)
  // =========================================================================
  const onCodexClick = (): void => {
    codexBtn.blur?.();
    handlers?.onOpenCodex?.();
  };

  const onSaveClick = (): void => {
    saveBtn.blur?.();
    handlers?.onManualSave?.();
  };

  const onMuteClick = (): void => {
    muteBtn.blur?.();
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
    const el = resolveEventElement(target);
    if (!el) {
      return null;
    }
    const slotEl = el.closest('[data-skill-slot]');
    if (!isDomHtmlElement(slotEl)) {
      return null;
    }
    const parsed = Number.parseInt(slotEl.dataset.skillSlot ?? '', 10);
    return Number.isInteger(parsed) && parsed >= 0 && parsed < skillSlotRefs.length
      ? parsed
      : null;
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
    const el = resolveEventElement(target);
    if (!el) {
      return null;
    }
    const slotEl = el.closest('[data-slot-index]');
    if (!isDomHtmlElement(slotEl)) {
      return null;
    }
    const parsed = Number.parseInt(slotEl.dataset.slotIndex ?? '', 10);
    return Number.isInteger(parsed) && parsed >= 0 && parsed < PARTY_SLOT_COUNT ? parsed : null;
  };

  const isInsidePartyAffixPopover = (target: EventTarget | null): boolean => {
    if (target === null) {
      return false;
    }
    return safeContains(partyAffixPopover, target);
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
    if (safeContains(partyStrip, related)) {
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
    skillBtn0.blur?.();
    inspectedSkillSlot = null;
    syncSkillPopover();
    handlers?.onUseSkill?.(readBtnSkillIndex(skillBtn0, 0));
  };

  const onSkill1Click = (): void => {
    skillBtn1.blur?.();
    inspectedSkillSlot = null;
    syncSkillPopover();
    handlers?.onUseSkill?.(readBtnSkillIndex(skillBtn1, 1));
  };

  const onSkill2Click = (): void => {
    skillBtn2.blur?.();
    inspectedSkillSlot = null;
    syncSkillPopover();
    handlers?.onUseSkill?.(readBtnSkillIndex(skillBtn2, 2));
  };

  const onTargetClick = (): void => {
    targetBtn.blur?.();
    handlers?.onCycleTarget?.();
  };

  const onSkillInspectClick = (): void => {
    skillInspectBtn.blur?.();
    cycleSkillInspect();
  };

  const onPactClick = (): void => {
    pactBtn.blur?.();
    closeSkillPopover();
    handlers?.onAttemptPact?.();
  };

  const onFleeClick = (): void => {
    fleeBtn.blur?.();
    closeSkillPopover();
    handlers?.onFlee?.();
  };

  const onCoachDismissClick = (): void => {
    coachDismissBtn.blur?.();
    handlers?.onDismissOnboarding?.();
  };

  const onRelicToastDismissClick = (): void => {
    relicToastDismissBtn.blur?.();
    handlers?.onDismissRelicToast?.();
  };

  const onDocumentPointerDown = (event: MouseEvent): void => {
    if (!pinnedRelicId && !pinnedSynergyTag && !pinnedDownsideLedger) {
      return;
    }
    if (safeContains(relicPanel, event.target)) {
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
    if (isEditableEventTarget(event.target)) {
      return;
    }

    if (
      event.key === 'Escape' &&
      (pinnedRelicId !== null ||
        hoveredRelicId !== null ||
        pinnedSynergyTag !== null ||
        hoveredSynergyTag !== null ||
        pinnedDownsideLedger ||
        hoveredDownsideLedger ||
        inspectedSkillSlot !== null ||
        inspectedPartySlot !== null)
    ) {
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
      return;
    }

    const keyLower = event.key.toLowerCase();
    if (keyLower === 'c') {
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
    const dRec = dungeon as unknown as Record<string, unknown>;
    const safeFloor = safeInt(getOwnHudProp(dRec, 'floor'), 1);
    const safeW = safeInt(getOwnHudProp(dRec, 'width'), 1);
    const safeH = safeInt(getOwnHudProp(dRec, 'height'), 1);
    const safePlayerX = safeInt(getOwnHudProp(dRec, 'playerX'), 0);
    const safePlayerY = safeInt(getOwnHudProp(dRec, 'playerY'), 0);
    const rawChasing = getOwnHudProp(dRec, 'chasingCount');
    const safeChasing = rawChasing !== undefined ? safeInt(rawChasing, 0) : 0;
    const rawExploredPct = getOwnHudProp(dRec, 'exploredPct');
    const safeExploredPct =
      rawExploredPct !== undefined ? clampPct(safeInt(rawExploredPct, 0)) : '';
    const rawCells = getOwnHudProp(dRec, 'cells');
    const cellsHash = hashMinimapCells(
      Array.isArray(rawCells) ? (rawCells as readonly DungeonView['cells'][number][]) : [],
      safeW,
      safeH,
    );
    const stairsUnlockedFlag = getOwnHudProp(dRec, 'stairsUnlocked') === false ? 0 : 1;
    return `${safeFloor}|${safeW}x${safeH}|${safePlayerX},${safePlayerY}|${safeExploredPct}|${safeChasing}|${stairsUnlockedFlag}|${cellsHash}|${mmSize.w}x${mmSize.h}@${dpr}`;
  };

  const syncPartySlots = (party: readonly UnitView[], dpr: number): void => {
    const safeParty: readonly UnitView[] = Array.isArray(party) ? party : [];
    for (let i = 0; i < PARTY_SLOT_COUNT; i++) {
      const slot = partySlots[i];
      if (!slot) {
        continue;
      }
      const rawUnit: unknown =
        i < safeParty.length && Object.prototype.hasOwnProperty.call(safeParty, i)
          ? safeParty[i]
          : undefined;
      const unit = isPlainHudRecord(rawUnit) ? (rawUnit as unknown as UnitView) : undefined;
      const nextSlotSig = computePartySlotSignature(unit, i, dpr);
      if (lastPartySlotSigs[i] === nextSlotSig) {
        continue;
      }
      lastPartySlotSigs[i] = nextSlotSig;
      updatePartySlot(slot, unit, i, dpr);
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
        renderRelics(currentRelics, dpr, false, true);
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
    motionBtn.blur?.();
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
  skillInspectBtn.addEventListener('click', onSkillInspectClick);
  pactBtn.addEventListener('click', onPactClick);
  fleeBtn.addEventListener('click', onFleeClick);
  coachDismissBtn.addEventListener('click', onCoachDismissClick);
  relicToastDismissBtn.addEventListener('click', onRelicToastDismissClick);
  if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
    document.addEventListener('mousedown', onDocumentPointerDown);
  }
  const hasWindowListeners =
    typeof window !== 'undefined' && typeof window.addEventListener === 'function';
  if (hasWindowListeners) {
    window.addEventListener('keydown', onWindowKeyDown);
    window.addEventListener('resize', onWindowResize);
  }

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

    if (hudAlpha <= 0.01) {
      if (!bindingBar.hidden) {
        bindingBar.hidden = true;
      }
      if (bindingBar.style) {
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
      if (lastBattleCoachBaseVisible && !coachStrip.hidden) {
        coachStrip.hidden = true;
      }
      if (coachStrip.style) {
        if (coachStrip.style.opacity !== '') {
          coachStrip.style.opacity = '';
        }
        if (coachStrip.style.pointerEvents !== '') {
          coachStrip.style.pointerEvents = '';
        }
      }
    } else if (hudAlpha < 1) {
      const alphaStr = hudAlpha.toFixed(3);
      const wantBindingHidden = !lastBindingBaseVisible;
      if (bindingBar.hidden !== wantBindingHidden) {
        bindingBar.hidden = wantBindingHidden;
      }
      if (bindingBar.style) {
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
      }
      if (inspectedSkillSlot !== null) {
        closeSkillPopover();
      }
      if (lastBattleCoachBaseVisible) {
        if (coachStrip.hidden) {
          coachStrip.hidden = false;
        }
        if (coachStrip.style) {
          if (coachStrip.style.opacity !== alphaStr) {
            coachStrip.style.opacity = alphaStr;
          }
          if (coachStrip.style.pointerEvents !== 'none') {
            coachStrip.style.pointerEvents = 'none';
          }
        }
      } else if (coachStrip.style) {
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
      if (bindingBar.style) {
        if (bindingBar.style.opacity !== '') {
          bindingBar.style.opacity = '';
        }
        if (bindingBar.style.pointerEvents !== '') {
          bindingBar.style.pointerEvents = '';
        }
      }
      if (lastBattleCoachBaseVisible && coachStrip.hidden) {
        coachStrip.hidden = false;
      }
      if (coachStrip.style) {
        if (coachStrip.style.opacity !== '') {
          coachStrip.style.opacity = '';
        }
        if (coachStrip.style.pointerEvents !== '') {
          coachStrip.style.pointerEvents = '';
        }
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
      safeToggleClass(skillBtn0, 'nc-btn--coach-pulse', highlightSkill0);
      safeToggleClass(skillBtn1, 'nc-btn--coach-pulse', highlightSkill1);
      safeToggleClass(skillBtn2, 'nc-btn--coach-pulse', highlightSkill2);
      safeToggleClass(pactBtn, 'nc-btn--coach-pulse', highlightPact);
    }
    syncSkillInspectButtonState();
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
      bindingBar.style?.pointerEvents === 'none'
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
    if (destroyed || !isPlainHudRecord(vm)) {
      return;
    }

    const vmRec = vm as unknown as Record<string, unknown>;
    const rawDungeonVal = getOwnHudProp(vmRec, 'dungeon');
    const safeDungeonRec = isPlainHudRecord(rawDungeonVal) ? rawDungeonVal : null;
    const safeDungeon = safeDungeonRec as unknown as DungeonView | null;
    const rawCodexVal = getOwnHudProp(vmRec, 'codex');
    const safeCodexRec = isPlainHudRecord(rawCodexVal) ? rawCodexVal : null;
    const safeCodex = safeCodexRec as unknown as CodexView | null;
    const rawPhase = getOwnHudProp(vmRec, 'phase');
    const safePhase = typeof rawPhase === 'string' ? rawPhase : '';

    const safeFloor = safeDungeonRec !== null ? safeInt(getOwnHudProp(safeDungeonRec, 'floor'), 1) : 1;
    const safeMaxFloor = safeDungeonRec !== null ? safeInt(getOwnHudProp(safeDungeonRec, 'maxFloor'), 1) : 1;
    const safeTurn = safeDungeonRec !== null ? safeInt(getOwnHudProp(safeDungeonRec, 'turn'), 0) : 0;
    const safePlayerX = safeDungeonRec !== null ? safeInt(getOwnHudProp(safeDungeonRec, 'playerX'), 0) : 0;
    const safePlayerY = safeDungeonRec !== null ? safeInt(getOwnHudProp(safeDungeonRec, 'playerY'), 0) : 0;
    const safeFloorTitle = safeDungeonRec !== null ? readOwnHudString(safeDungeonRec, 'floorTitle') : '';
    const safeBoundCount = safeCodexRec !== null ? safeInt(getOwnHudProp(safeCodexRec, 'boundSpeciesCount'), 0) : 0;
    const safeTotalSpecies = safeCodexRec !== null ? safeInt(getOwnHudProp(safeCodexRec, 'totalSpecies'), 0) : 0;
    const safeCompletionPct =
      safeCodexRec !== null ? clampPct(safeInt(getOwnHudProp(safeCodexRec, 'completionPct'), 0)) : 0;

    // Top bar (memoized so identical steady frames incur 0 redundant DOM writes)
    const rawHostilityVal = safeDungeonRec !== null ? getOwnHudProp(safeDungeonRec, 'floorHostility') : undefined;
    const safeHostility = rawHostilityVal !== undefined ? safeInt(rawHostilityVal, 0) : null;
    const rawChasingVal = safeDungeonRec !== null ? getOwnHudProp(safeDungeonRec, 'chasingCount') : undefined;
    const safeChasing = rawChasingVal !== undefined ? safeInt(rawChasingVal, 0) : 0;
    const showChasing = safePhase === 'explore' && safeChasing > 0;
    const isPreviewMode = options?.isPreview === true;
    const rawSaveLabelVal = getOwnHudProp(vmRec, 'saveStatusLabel');
    const rawSaveLabel =
      typeof rawSaveLabelVal === 'string' ? sanitizeHudControlChars(rawSaveLabelVal) : '';
    const safeSeedLabel = readOwnHudString(vmRec, 'seedLabel');
    const rawSaveNoticeVal = getOwnHudProp(vmRec, 'saveNotice');
    const safeSaveNoticeRec = isPlainHudRecord(rawSaveNoticeVal) ? rawSaveNoticeVal : null;
    const rawSaveToneVal = safeSaveNoticeRec !== null ? getOwnHudProp(safeSaveNoticeRec, 'tone') : undefined;
    const saveTone = rawSaveToneVal === 'warn' ? 'warn' : rawSaveToneVal === 'saved' ? 'saved' : '';
    const safeAudioMuted = getOwnHudProp(vmRec, 'audioMuted') === true;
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
    const turnPhaseKind: 'battle' | 'settled' | 'explore' =
      safePhase === 'battle'
        ? 'battle'
        : safePhase === 'victory' || safePhase === 'gameover'
          ? 'settled'
          : 'explore';
    const isReducedMode = motionMode === 'reduced';
    const nextTopBarKey =
      `${safeFloor}/${safeMaxFloor}\u0000${safeFloorTitle}\u0000${safeTurn}\u0000${turnPhaseKind}\u0000${safeHostility ?? 'n'}\u0000${showChasing ? safeChasing : 0}` +
      `\u0000${safeSeedLabel}\u0000${isPreviewMode ? 1 : 0}\u0000${rawSaveLabel}\u0000${saveTone}` +
      `\u0000${safeBoundCount}/${safeTotalSpecies}/${safeCompletionPct}` +
      `\u0000${isReducedMode ? 1 : 0}\u0000${resolvedOsReduced ? 1 : 0}\u0000${hasExplicitMotion ? 1 : 0}\u0000${safeAudioMuted ? 1 : 0}`;
    if (nextTopBarKey !== lastTopBarKey) {
      lastTopBarKey = nextTopBarKey;
      floorBadge.textContent = `第 ${safeFloor}/${safeMaxFloor} 层`;
      floorTitle.textContent = safeFloorTitle;
      const floorTip = formatFloorProgressTooltip(safeFloor, safeMaxFloor, safeFloorTitle);
      floorBadge.title = floorTip;
      safeSetAttr(floorBadge, 'aria-label', floorTip);
      floorTitle.title = floorTip;
      safeSetAttr(floorTitle, 'aria-label', floorTip);
      turnValue.textContent = String(safeTurn);
      const turnTip = formatTurnPillTooltip(safeTurn, turnPhaseKind);
      turnPill.title = turnTip;
      safeSetAttr(turnPill, 'aria-label', turnTip);
      if (safeHostility !== null) {
        const floorHostTip = formatFloorHostilityTooltip(safeHostility);
        hostilityPill.hidden = false;
        hostilityValue.textContent = String(safeHostility);
        hostilityPill.title = floorHostTip;
        safeSetAttr(hostilityPill, 'aria-label', floorHostTip);
      } else {
        hostilityPill.hidden = true;
      }
      chasingPill.hidden = !showChasing;
      if (showChasing) {
        const chasingTip = formatChasingPillTooltip(safeChasing);
        chasingPill.textContent = `▲ 追击 ${safeChasing} 只`;
        chasingPill.title = chasingTip;
        safeSetAttr(chasingPill, 'aria-label', chasingTip);
        chasingPillHasTooltip = true;
      } else if (chasingPillHasTooltip) {
        chasingPill.title = '';
        safeRemoveAttr(chasingPill, 'aria-label');
        chasingPillHasTooltip = false;
      }

      const showSeedPill = safeTrim(safeSeedLabel).length > 0;
      seedPill.textContent = safeSeedLabel;
      seedPill.hidden = !showSeedPill;
      if (showSeedPill) {
        const seedTip = formatSeedPillTooltip(safeSeedLabel);
        seedPill.title = seedTip;
        safeSetAttr(seedPill, 'aria-label', seedTip);
        seedPillHasTooltip = true;
      } else if (seedPillHasTooltip) {
        seedPill.title = '';
        safeRemoveAttr(seedPill, 'aria-label');
        seedPillHasTooltip = false;
      }

      previewBadge.hidden = !isPreviewMode;
      const trimmedSaveLabel = safeTrim(rawSaveLabel);
      if (!isPreviewMode && trimmedSaveLabel.length > 0) {
        const normalizedSaveLabel = trimmedSaveLabel.replace(/^⚠[\uFE0E\uFE0F]?\s*/, '▲ ');
        const isSaveWarn =
          saveTone === 'warn' ||
          trimmedSaveLabel.startsWith('⚠') ||
          normalizedSaveLabel.startsWith('▲');
        const saveTip = formatSaveButtonTooltip(isSaveWarn);
        saveBtn.hidden = false;
        saveBtn.textContent = normalizedSaveLabel;
        saveBtn.className = isSaveWarn
          ? 'nc-btn nc-save-pill nc-save-pill--warn'
          : 'nc-btn nc-save-pill';
        saveBtn.title = saveTip;
        safeSetAttr(saveBtn, 'aria-label', saveTip);
        saveBtnHasTooltip = true;
      } else {
        saveBtn.hidden = true;
        if (saveBtnHasTooltip) {
          saveBtn.title = '';
          safeSetAttr(saveBtn, 'aria-label', DEFAULT_SAVE_BTN_ARIA_LABEL);
          saveBtnHasTooltip = false;
        }
      }

      codexBtnText.textContent = `兽谱 (${safeBoundCount}/${safeTotalSpecies})`;
      codexBtnPct.textContent = `${safeCompletionPct}%`;
      codexBtn.title = formatCodexButtonTooltip(safeBoundCount, safeTotalSpecies, safeCompletionPct);
      safeSetAttr(codexBtn, 
        'aria-label',
        `打开兽谱，已结契 ${safeBoundCount}/${safeTotalSpecies}，完成度 ${safeCompletionPct}%`,
      );

      motionBtn.textContent = isReducedMode ? '动画：精简' : '动画：完整';
      safeSetAttr(motionBtn, 'aria-pressed', String(isReducedMode));
      motionBtn.className = isReducedMode ? 'nc-btn nc-motion-btn nc-btn--active' : 'nc-btn nc-motion-btn';
      motionBtn.title = isReducedMode
        ? '当前：精简动画（0.34秒快速进场过渡与0.5秒回合横幅，已关闭震屏、受击暖闪与大片粒子；保留走路、游荡异兽滑移与战斗位移）。点击切换回完整。'
        : resolvedOsReduced
          ? '当前：完整动画（已配合系统「减少动画」降低震屏与受击暖闪；进场过场与五行特效照常播放）。点击可切换为精简模式。'
          : '当前：完整动画（含进场演出、震屏、受击暖闪与五行粒子特效）。点击切换为精简模式。';
      safeToggleClass(root, 'nc-hud--reduced-motion', isReducedMode);
      if (container.dataset && hasExplicitMotion) {
        container.dataset.ncMotion = isReducedMode ? 'reduced' : 'full';
        wroteDatasetMotion = true;
      }

      muteBtn.textContent = safeAudioMuted ? '✕ 静音 [M]' : '♪ 音效 [M]';
      safeSetAttr(muteBtn, 'aria-pressed', String(safeAudioMuted));
      muteBtn.className = safeAudioMuted ? 'nc-btn nc-btn--active' : 'nc-btn';
      const muteTip = formatMuteButtonTooltip(safeAudioMuted);
      muteBtn.title = muteTip;
      safeSetAttr(muteBtn, 'aria-label', muteTip);
    }

    const hasExploreBlockingModal =
      getOwnHudProp(vmRec, 'shrineOffer') != null ||
      getOwnHudProp(vmRec, 'sanctuaryPrompt') != null ||
      getOwnHudProp(vmRec, 'pendingVault') != null ||
      getOwnHudProp(vmRec, 'altarOffer') != null ||
      getOwnHudProp(vmRec, 'eliteTrialOffer') != null;
    let nextWhisperKey: string;
    let nextWhisperText = '';
    let nextWhisperClass = 'nc-whisper-bar';
    const rawSaveNoticeTextVal =
      safeSaveNoticeRec !== null ? getOwnHudProp(safeSaveNoticeRec, 'text') : undefined;
    const rawSaveNoticeText =
      typeof rawSaveNoticeTextVal === 'string' ? sanitizeHudControlChars(rawSaveNoticeTextVal) : '';
    const saveNoticeText = rawSaveNoticeText.trim();
    const rawLatestEventVal = getOwnHudProp(vmRec, 'latestEventLine');
    const rawLatestEventText =
      typeof rawLatestEventVal === 'string' ? sanitizeHudControlChars(rawLatestEventVal) : '';
    const latestEventText = rawLatestEventText.trim();
    if (hasExploreBlockingModal) {
      nextWhisperKey = 'hidden';
    } else if (safeSaveNoticeRec !== null && saveNoticeText.length > 0) {
      nextWhisperText = rawSaveNoticeText;
      nextWhisperClass =
        saveTone === 'warn'
          ? 'nc-whisper-bar nc-whisper-bar--warn'
          : 'nc-whisper-bar nc-whisper-bar--saved';
      nextWhisperKey = `notice\u0000${saveTone}\u0000${nextWhisperText}`;
    } else if (latestEventText.length > 0) {
      nextWhisperText = rawLatestEventText;
      nextWhisperKey = `event\u0000${nextWhisperText}`;
    } else {
      nextWhisperKey = 'hidden';
    }
    if (nextWhisperKey !== lastWhisperKey) {
      lastWhisperKey = nextWhisperKey;
      if (nextWhisperKey === 'hidden') {
        whisperBar.hidden = true;
        whisperBar.title = '';
        safeRemoveAttr(whisperBar, 'aria-label');
        whisperBar.className = 'nc-whisper-bar';
      } else {
        whisperBar.hidden = false;
        whisperBar.textContent = nextWhisperText;
        whisperBar.title = nextWhisperText;
        safeSetAttr(whisperBar, 'aria-label', nextWhisperText);
        whisperBar.className = nextWhisperClass;
      }
    }

    const dpr = getHiDpiRatio();
    if (dpr !== lastRenderedDpr) {
      lastRenderedDpr = dpr;
      syncStaticDprIcons();
    }

    // Auto-collapse top-right Minimap during combat & active battle outro so the stage breathes cleanly
    const hideMinimapInBattle =
      safeDungeon === null || safePhase === 'battle' || options?.inBattleOutro === true;
    if (lastMinimapHidden !== hideMinimapInBattle) {
      lastMinimapHidden = hideMinimapInBattle;
      minimapPanel.hidden = hideMinimapInBattle;
      safeToggleClass(root, 'nc-hud--battle', hideMinimapInBattle);
      safeToggleClass(relicToastLayer, 'nc-relic-toast-layer--battle', hideMinimapInBattle);
    }
    const isVictoryRelicToast = safePhase === 'victory';
    if (lastRelicToastVictory !== isVictoryRelicToast) {
      lastRelicToastVictory = isVictoryRelicToast;
      safeToggleClass(relicToastLayer, 'nc-relic-toast-layer--victory', isVictoryRelicToast);
    }
    lastDungeonView = safeDungeon;
    if (hideMinimapInBattle || safeDungeon === null || safeDungeonRec === null) {
      lastFloorTelemetryRef = undefined;
      lastFloorThemeRef = undefined;
    } else {
      const rawFloorTelemetry = getOwnHudProp(safeDungeonRec, 'floorTelemetry');
      const rawFloorTheme = getOwnHudProp(safeDungeonRec, 'floorTheme');
      const rawExploredPctVal = getOwnHudProp(safeDungeonRec, 'exploredPct');
      const coordExploredPct =
        rawFloorTelemetry === undefined && rawExploredPctVal !== undefined
          ? clampPct(safeInt(rawExploredPctVal, 0))
          : null;
      const nextCoordText =
        coordExploredPct !== null
          ? `(${safePlayerX}, ${safePlayerY}) · ${coordExploredPct}%`
          : `(${safePlayerX}, ${safePlayerY})`;
      if (lastMinimapCoordText !== nextCoordText) {
        lastMinimapCoordText = nextCoordText;
        minimapCoord.textContent = nextCoordText;
        const coordTip = formatMinimapCoordTooltip(safePlayerX, safePlayerY, coordExploredPct);
        minimapCoord.title = coordTip;
        safeSetAttr(minimapCoord, 'aria-label', coordTip);
      }
      renderFloorTelemetry(
        rawFloorTelemetry as FloorTelemetryView | undefined,
        rawFloorTheme as FloorThemeView | undefined,
      );
      const mmSize = getMinimapCssSize();
      const sameRefAndViewport =
        safeDungeon === lastMinimapDungeonRef &&
        mmSize.w === lastMinimapW &&
        mmSize.h === lastMinimapH &&
        dpr === lastMinimapDpr &&
        lastMinimapSignature !== '';
      if (!sameRefAndViewport) {
        const hasVault = dungeonHasVault(safeDungeon);
        if (hasVault !== lastVaultLegendVisible) {
          lastVaultLegendVisible = hasVault;
          if (vaultLegendItem !== null) {
            vaultLegendItem.hidden = !hasVault;
          }
        }
        const hasTrap = dungeonHasTrap(safeDungeon);
        if (hasTrap !== lastTrapLegendVisible) {
          lastTrapLegendVisible = hasTrap;
          if (trapLegendItem !== null) {
            trapLegendItem.hidden = !hasTrap;
          }
        }
        const hasAltar = dungeonHasAltar(safeDungeon);
        if (hasAltar !== lastAltarLegendVisible) {
          lastAltarLegendVisible = hasAltar;
          if (altarLegendItem !== null) {
            altarLegendItem.hidden = !hasAltar;
          }
        }
        const hasElite = dungeonHasElite(safeDungeon);
        if (hasElite !== lastEliteLegendVisible) {
          lastEliteLegendVisible = hasElite;
          if (eliteLegendItem !== null) {
            eliteLegendItem.hidden = !hasElite;
          }
        }
        const hasSecret = dungeonHasSecret(safeDungeon);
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
          safeToggleClass(minimapLegend, 'nc-minimap-legend--dense', isDenseLegend);
        }
        const minimapSig = buildMinimapSig(safeDungeon, mmSize, dpr);
        lastMinimapW = mmSize.w;
        lastMinimapH = mmSize.h;
        lastMinimapDpr = dpr;
        lastMinimapDungeonRef = safeDungeon;
        if (minimapSig !== lastMinimapSignature) {
          lastMinimapSignature = minimapSig;
          renderMinimap(minimapCanvas, safeDungeon);
        }
      }
    }

    // Party 3 fixed slots (per-slot signature memoization skips redundant DOM writes when unchanged)
    hasRenderedParty = true;
    const rawPartyVal = getOwnHudProp(vmRec, 'party');
    lastPartyUnits = Array.isArray(rawPartyVal) ? (rawPartyVal as readonly UnitView[]) : [];
    syncPartySlots(lastPartyUnits, dpr);
    if (inspectedPartySlot !== null) {
      syncPartyAffixPopover();
    }

    // Relics & Active Relic Synergy Pills (defer popover sync so both finish before a single popover update)
    const rawRelicsVal = getOwnHudProp(vmRec, 'relics');
    const rawSynergiesVal = getOwnHudProp(vmRec, 'relicSynergies');
    renderRelics(
      Array.isArray(rawRelicsVal) ? (rawRelicsVal as readonly RelicView[]) : undefined,
      dpr,
      true,
    );
    renderRelicSynergies(
      Array.isArray(rawSynergiesVal) ? (rawSynergiesVal as readonly RelicSynergyBadgeView[]) : undefined,
      true,
    );
    syncRelicPopover();

    // First-minute onboarding coach strip & action button pulse highlight
    const rawOnboardingVal = getOwnHudProp(vmRec, 'onboarding');
    const safeOnboardingRec = isPlainHudRecord(rawOnboardingVal) ? rawOnboardingVal : null;
    const rawOnboardingMode =
      safeOnboardingRec !== null ? getOwnHudProp(safeOnboardingRec, 'mode') : undefined;
    const safeOnboardingMode: 'explore' | 'battle' =
      rawOnboardingMode === 'explore' ? 'explore' : 'battle';
    const rawOnboarding =
      options?.isPreview === true ||
      safeOnboardingRec === null ||
      (hasExploreBlockingModal && safeOnboardingMode === 'explore')
        ? null
        : safeOnboardingRec;
    const onboardingText = rawOnboarding !== null ? readOwnHudString(rawOnboarding, 'text') : '';
    const activeOnboarding =
      rawOnboarding !== null && onboardingText.length > 0 ? rawOnboarding : null;
    const isBattleCoach = activeOnboarding !== null && safeOnboardingMode !== 'explore';

    // Contextual Battle Binding Telemetry & Actions (suppress pact hint while Battle-1 coach is visible)
    const rawBattleVal = getOwnHudProp(vmRec, 'battle');
    renderBinding(
      isPlainHudRecord(rawBattleVal) ? (rawBattleVal as unknown as BattleView) : null,
      isBattleCoach,
      safeCodex,
    );

    // Shrine relic acquisition toast (non-blocking top-center banner; suppressed while explore blocking modals are open; memoized)
    const rawRelicToastVal = hasExploreBlockingModal ? null : getOwnHudProp(vmRec, 'relicToast');
    const activeRelicToast = isPlainHudRecord(rawRelicToastVal) ? rawRelicToastVal : null;
    const relicToastNameText =
      activeRelicToast !== null ? readOwnHudString(activeRelicToast, 'name') : '';
    const hasRelicToast = activeRelicToast !== null && relicToastNameText.length > 0;
    const safeRelicToastCategory = hasRelicToast
      ? getSafeRelicCategory(getOwnHudProp(activeRelicToast, 'category'))
      : null;
    const relicToastUpsideText =
      hasRelicToast ? readOwnHudString(activeRelicToast, 'upside') : '';
    const relicToastDownsideText =
      hasRelicToast ? readOwnHudString(activeRelicToast, 'downside') : '';
    const safeRelicToastTotal =
      hasRelicToast ? safeInt(getOwnHudProp(activeRelicToast, 'totalRelics'), 1) : 1;
    const nextRelicToastKey = hasRelicToast
      ? `${safeRelicToastCategory ?? ''}\u0000${relicToastNameText}\u0000${safeRelicToastTotal}\u0000${relicToastUpsideText}\u0000${relicToastDownsideText}`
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
        relicToastCount.textContent = `第 ${safeRelicToastTotal} 件`;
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
      safeToggleClass(root, 'nc-hud--relic-toast-open', hasRelicToast);
    }

    const onboardingStepTag =
      activeOnboarding !== null ? readOwnHudString(activeOnboarding, 'stepTag') : '';
    const nextCoachKey =
      activeOnboarding !== null
        ? `${safeOnboardingMode}\u0000${onboardingStepTag}\u0000${onboardingText}`
        : 'hidden';
    if (nextCoachKey !== lastCoachKey) {
      lastCoachKey = nextCoachKey;
      if (activeOnboarding !== null) {
        coachStrip.hidden = false;
        coachStrip.className =
          safeOnboardingMode === 'explore'
            ? 'nc-coach-strip nc-coach-strip--explore'
            : 'nc-coach-strip nc-coach-strip--battle';
        coachTag.textContent = onboardingStepTag;
        coachText.textContent = onboardingText;
      } else {
        coachStrip.hidden = true;
      }
      safeToggleClass(root, 'nc-hud--explore-coach-open', activeOnboarding !== null && safeOnboardingMode === 'explore',);
    }

    // Sync BattleEntranceDirector hudAlpha so battle HUD never pops over the opaque ink-wash wipe
    // and stays non-interactive while fading in during entrance arrival.
    lastIsLiveBattlePhase =
      safePhase === 'battle' && options?.isPreview !== true && options?.inBattleOutro !== true;
    lastBindingBaseVisible =
      isPlainHudRecord(rawBattleVal) &&
      isPlainHudRecord(getOwnHudProp(rawBattleVal, 'binding'));
    lastBattleCoachBaseVisible = isBattleCoach;
    const rawHighlightAction =
      activeOnboarding !== null ? getOwnHudProp(activeOnboarding, 'highlightAction') : null;
    lastOnboardingHighlightAction =
      typeof rawHighlightAction === 'string' ? rawHighlightAction : null;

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
    skillInspectBtn.removeEventListener('click', onSkillInspectClick);
    pactBtn.removeEventListener('click', onPactClick);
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
    if (typeof document !== 'undefined' && typeof document.removeEventListener === 'function') {
      document.removeEventListener('mousedown', onDocumentPointerDown);
    }
    if (
      hasWindowListeners &&
      typeof window !== 'undefined' &&
      typeof window.removeEventListener === 'function'
    ) {
      window.removeEventListener('keydown', onWindowKeyDown);
    }
    if (pendingResizeRafId !== null) {
      if (typeof window !== 'undefined' && typeof window.cancelAnimationFrame === 'function') {
        window.cancelAnimationFrame(pendingResizeRafId);
      }
      pendingResizeRafId = null;
    }
    if (
      hasWindowListeners &&
      typeof window !== 'undefined' &&
      typeof window.removeEventListener === 'function'
    ) {
      window.removeEventListener('resize', onWindowResize);
    }
    if (wroteDatasetMotion && container.dataset) {
      delete container.dataset.ncMotion;
    }
    clearRelicList();
    lastRelicSynergySignature = '';
    synergyStrip.hidden = true;
    safeRemoveClass(synergyStrip, 'nc-synergy-strip--dense');
    safeRemoveClass(synergyStrip, 'nc-synergy-strip--overflow');
    safeClearChildren(synergyStrip);
    synergyButtonByTag.clear();
    currentActiveSynergies = [];
    currentActiveDownsides = [];
    lastRelicDownsideKey = 'hidden';
    relicDownsideBadge.hidden = true;
    safeRemoveClass(relicPanel, 'nc-relic-panel--has-synergies');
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
    chasingPillHasTooltip = false;
    seedPillHasTooltip = false;
    saveBtnHasTooltip = false;
    bindingEnrageHasTooltip = false;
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
    lastFactorBonusKey = EMPTY_FACTOR_BONUS_KEY;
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
    currentRelics = [];
    currentActiveSkills = [];
    currentActiveAllyElement = null;
    releaseCanvas(minimapCanvas);
    releaseCanvas(factorWeakCanvas);
    releaseCanvas(factorHostCanvas);
    for (const canvas of legendCanvases) {
      releaseCanvas(canvas);
    }
    for (const slot of partySlots) {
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
    closePartyAffixPopover();
    safeRemoveNode(relicToastLayer);
    safeRemoveNode(root);
  }

  return { update, setBattleHudAlpha, cycleSkillInspect, clearSkillInspect, destroy };
}
