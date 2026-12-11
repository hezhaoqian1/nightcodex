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
  SwitchBadgeTone,
  UiActionHandlers,
  UiViewModel,
  UnitEotWarningView,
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
const MINIMAP_SIZE_FHD = Object.freeze({ w: MINIMAP_FHD_W, h: MINIMAP_FHD_H });
const MINIMAP_SIZE_DESKTOP = Object.freeze({ w: MINIMAP_DESKTOP_W, h: MINIMAP_DESKTOP_H });
const MINIMAP_SIZE_COMPACT = Object.freeze({ w: MINIMAP_COMPACT_W, h: MINIMAP_COMPACT_H });
const PARTY_SLOT_COUNT = 3;
const EMPTY_SYNERGIES: readonly RelicSynergyBadgeView[] = Object.freeze([]);
const EMPTY_SKILLS: readonly SkillSlotView[] = Object.freeze([]);
const EMPTY_UNITS: readonly UnitView[] = Object.freeze([]);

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

const MAX_MINIMAP_GRID_CELLS = 65_536;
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

const canvasCssDimCache = new WeakMap<HTMLCanvasElement, { w: number; h: number }>();

function isWhitespaceCode(code: number): boolean {
  return (
    code <= 32 ||
    code === 0x00a0 ||
    code === 0x1680 ||
    (code >= 0x2000 && code <= 0x200a) ||
    code === 0x2028 ||
    code === 0x2029 ||
    code === 0x202f ||
    code === 0x205f ||
    code === 0x3000 ||
    code === 0xfeff
  );
}

function hasNonWhitespaceChar(value: string): boolean {
  const len = value.length;
  if (len === 0) {
    return false;
  }
  if (!isWhitespaceCode(value.charCodeAt(0))) {
    return true;
  }
  if (!isWhitespaceCode(value.charCodeAt(len - 1))) {
    return true;
  }
  for (let i = 1; i < len - 1; i += 1) {
    if (!isWhitespaceCode(value.charCodeAt(i))) {
      return true;
    }
  }
  return false;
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
  const cachedCss = canvasCssDimCache.get(canvas);
  if (
    cachedCss === undefined ||
    !Object.is(cachedCss.w, cssWidth) ||
    !Object.is(cachedCss.h, cssHeight)
  ) {
    if (cachedCss === undefined) {
      canvasCssDimCache.set(canvas, { w: cssWidth, h: cssHeight });
    } else {
      cachedCss.w = cssWidth;
      cachedCss.h = cssHeight;
    }
    canvas.style.width = `${cssWidth}px`;
    canvas.style.height = `${cssHeight}px`;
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

  // Single-pass index into the reusable scratch grid (packs fillKind, lantern bit & walkableFog into 1 Uint8Array).
  // Bound allocation strictly to MAX_MINIMAP_GRID_CELLS so malformed/extreme dimensions fall back cleanly without OOM/RangeError.
  const totalCells = cols * rows;
  const canUseDenseGrid =
    Number.isSafeInteger(totalCells) && totalCells > 0 && totalCells <= MAX_MINIMAP_GRID_CELLS;

  // Pass 1: Index floor/wall/lantern/walkable state & collect markers in 1 scan, then batch terrain fills
  minimapMarkedCellsScratch.length = 0;
  try {
    const cells = dungeon.cells;
    if (canUseDenseGrid) {
      if (minimapWalkableGridScratch.length < totalCells) {
        minimapWalkableGridScratch = new Uint8Array(totalCells);
      } else {
        minimapWalkableGridScratch.fill(0, 0, totalCells);
      }
      const cellGrid = minimapWalkableGridScratch;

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

      for (let i = 0, len = cells.length; i < len; i += 1) {
        const cell = cells[i];
        if (!cell) {
          continue;
        }
        const cx = cell.x;
        const cy = cell.y;
        if (
          !Number.isInteger(cx) ||
          !Number.isInteger(cy) ||
          cx < 0 ||
          cx >= cols ||
          cy < 0 ||
          cy >= rows
        ) {
          continue;
        }
        const idx = cy * cols + cx;

        if (cell.fog === 'hidden') {
          // Hidden cell stays bgFill (already painted over full minimap) and clears any prior duplicate-coord fill/lantern
          cellGrid[idx] = (cellGrid[idx] ?? 0) & MINIMAP_WALK_MASK;
          continue;
        }

        if (cy < minPaintedRow) minPaintedRow = cy;
        if (cy > maxPaintedRow) maxPaintedRow = cy;

        if (cell.marker !== undefined && cell.marker !== 'none') {
          minimapMarkedCellsScratch.push(cell);
        }

        if (!cell.walkable) {
          const fillKind =
            cell.fog === 'visible' ? MINIMAP_FILL_WALL_VISIBLE : MINIMAP_FILL_WALL_EXPLORED;
          cellGrid[idx] = ((cellGrid[idx] ?? 0) & MINIMAP_WALK_MASK) | fillKind;
          presentFillMask |= 1 << fillKind;
          continue;
        }

        if (cy < minWalkableRow) minWalkableRow = cy;
        if (cy > maxWalkableRow) maxWalkableRow = cy;
        if (cx < minWalkableCol) minWalkableCol = cx;
        if (cx > maxWalkableCol) maxWalkableCol = cx;

        if (cell.fog === 'visible') {
          hasVisibleWalkable = true;
          let packed = MINIMAP_WALK_VISIBLE | MINIMAP_FILL_FLOOR_VISIBLE;
          presentFillMask |= 1 << MINIMAP_FILL_FLOOR_VISIBLE;
          if (cell.hasLantern) {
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
    } else if (cells.length > 0) {
      // Sparse fallback for extreme/malformed dungeon dimensions (> MAX_MINIMAP_GRID_CELLS)
      const sparseStateByCoord = new Map<string, { readonly x: number; readonly y: number; packed: number }>();
      for (let i = 0, len = cells.length; i < len; i += 1) {
        const cell = cells[i];
        if (!cell) {
          continue;
        }
        const cx = cell.x;
        const cy = cell.y;
        if (
          !Number.isInteger(cx) ||
          !Number.isInteger(cy) ||
          cx < 0 ||
          cx >= cols ||
          cy < 0 ||
          cy >= rows
        ) {
          continue;
        }
        const key = `${cx},${cy}`;
        const prev = sparseStateByCoord.get(key);
        const prevWalk = (prev?.packed ?? 0) & MINIMAP_WALK_MASK;
        if (cell.fog === 'hidden') {
          if (prev !== undefined) {
            prev.packed = prevWalk;
          }
          continue;
        }
        if (cell.marker !== undefined && cell.marker !== 'none') {
          minimapMarkedCellsScratch.push(cell);
        }
        let packed: number;
        if (!cell.walkable) {
          const fillKind =
            cell.fog === 'visible' ? MINIMAP_FILL_WALL_VISIBLE : MINIMAP_FILL_WALL_EXPLORED;
          packed = prevWalk | fillKind;
        } else if (cell.fog === 'visible') {
          packed =
            MINIMAP_WALK_VISIBLE |
            MINIMAP_FILL_FLOOR_VISIBLE |
            (cell.hasLantern ? MINIMAP_LANTERN_BIT : 0);
        } else {
          packed = MINIMAP_WALK_EXPLORED | MINIMAP_FILL_FLOOR_EXPLORED;
        }
        if (prev !== undefined) {
          prev.packed = packed;
        } else {
          sparseStateByCoord.set(key, { x: cx, y: cy, packed });
        }
      }
      const paintSparseBucket = (targetKind: number, fillStyle: string): void => {
        let styleApplied = false;
        for (const entry of sparseStateByCoord.values()) {
          if ((entry.packed & MINIMAP_FILL_KIND_MASK) !== targetKind) {
            continue;
          }
          if (!styleApplied) {
            styleApplied = true;
            ctx.fillStyle = fillStyle;
          }
          ctx.fillRect(offsetX + entry.x * cellSize, offsetY + entry.y * cellSize, cellSize, cellSize);
        }
      };
      paintSparseBucket(MINIMAP_FILL_WALL_EXPLORED, wallExploredFill);
      paintSparseBucket(MINIMAP_FILL_WALL_VISIBLE, wallVisibleFill);
      paintSparseBucket(MINIMAP_FILL_FLOOR_EXPLORED, floorExploredFill);
      paintSparseBucket(MINIMAP_FILL_FLOOR_VISIBLE, floorVisibleFill);

      let lanternStyleApplied = false;
      for (const entry of sparseStateByCoord.values()) {
        if ((entry.packed & MINIMAP_LANTERN_BIT) === 0) {
          continue;
        }
        if (!lanternStyleApplied) {
          lanternStyleApplied = true;
          ctx.fillStyle = lanternTintFill;
        }
        ctx.fillRect(offsetX + entry.x * cellSize, offsetY + entry.y * cellSize, cellSize, cellSize);
      }

      const strokeSparseWallLayer = (targetWalkBits: number, strokeStyle: string): void => {
        let started = false;
        for (const entry of sparseStateByCoord.values()) {
          if ((entry.packed & MINIMAP_WALK_MASK) !== targetWalkBits) {
            continue;
          }
          const x = entry.x;
          const y = entry.y;
          const nWalk = y > 0 && ((sparseStateByCoord.get(`${x},${y - 1}`)?.packed ?? 0) & MINIMAP_WALK_MASK) !== 0;
          const sWalk = y + 1 < rows && ((sparseStateByCoord.get(`${x},${y + 1}`)?.packed ?? 0) & MINIMAP_WALK_MASK) !== 0;
          const wWalk = x > 0 && ((sparseStateByCoord.get(`${x - 1},${y}`)?.packed ?? 0) & MINIMAP_WALK_MASK) !== 0;
          const eWalk = x + 1 < cols && ((sparseStateByCoord.get(`${x + 1},${y}`)?.packed ?? 0) & MINIMAP_WALK_MASK) !== 0;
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
          const py = offsetY + y * cellSize;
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
        if (started) {
          ctx.stroke();
        }
      };
      strokeSparseWallLayer(MINIMAP_WALK_EXPLORED, wallExploredStroke);
      strokeSparseWallLayer(MINIMAP_WALK_VISIBLE, wallVisibleStroke);
    }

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

interface PartySlotSnapshot {
  initialized: boolean;
  empty: boolean;
  dpr: number;
  instanceId: string;
  speciesId: string;
  name: string;
  clan: string;
  element: string;
  row: string;
  isActive: boolean;
  isBoss: boolean;
  hp: number;
  maxHp: number;
  shield: number;
  charge: number;
  maxCharge: number;
  affixCount: number;
  readonly affixIds: string[];
  readonly affixPolarities: string[];
  readonly affixNames: string[];
  readonly affixSummaries: string[];
  hasForecast: boolean;
  fcMatchup: string;
  fcBadgeTone: string;
  fcLethalRisk: boolean;
  fcHighRisk: boolean;
  fcBadgeLabel: string;
  fcTooltip: string;
  hasEot: boolean;
  eotTotalDamage: number;
  eotNetHpDamage: number;
  eotLethalRisk: boolean;
  eotBadgeLabel: string;
  eotTooltip: string;
  statusCount: number;
  readonly statusIds: string[];
  readonly statusTones: string[];
  readonly statusLabels: string[];
  readonly statusStacks: number[];
  readonly statusDurations: number[];
  hasTelemetry: boolean;
  telCorrodeDefShred: number;
  telCorrodeEotDamage: number;
  telSealSlow: number;
  telEmberBonusPct: number;
}

interface PartySlotDomState {
  wrapClassName: string;
  wrapTitle: string;
  wrapTabIndex: number;
  wrapHasTabAttr: boolean;
  wrapAriaLabel: string | null;
  btnClassName: string;
  btnDisabled: boolean;
  btnAriaPressed: string | null;
  btnAriaLabel: string | null;
  btnTitle: string;
  activeSealHidden: boolean;
  emptyLabelHidden: boolean;
  contentDisplay: string;
  portraitSpeciesId: string;
  portraitClan: string;
  portraitElement: string;
  portraitIsBoss: boolean;
  portraitDpr: number;
  portraitAffixVer: number;
  affixVer: number;
  affixInitialized: boolean;
  affixCount: number;
  readonly affixIds: string[];
  readonly affixPolarities: string[];
  readonly affixNames: string[];
  readonly affixSummaries: string[];
  affixDetails: string;
  affixWrapHidden: boolean;
  renderedName: string;
  renderedRow: string;
  renderedElementLabel: string;
  renderedClanLabel: string;
  hpTextValue: string;
  hpBarLow: boolean;
  shieldVisible: boolean;
  shieldVal: number;
  shieldBarHidden: boolean;
  weaknessCleared: boolean;
  chargeHidden: boolean;
  chargeInitialized: boolean;
  chargeVal: number;
  chargeMaxVal: number;
  chargeFull: boolean;
  switchBadgeHidden: boolean;
  eotBadgeHidden: boolean;
  lastRawFcTooltip: string | undefined;
  lastTrimmedFcTooltip: string;
  lastRawEotTooltip: string | undefined;
  lastTrimmedEotTooltip: string;
  titleUnitName: string;
  titleIsActive: boolean;
  titleAffixVer: number;
  titleFcTooltip: string;
  titleEotTooltip: string;
  statusPillsHidden: boolean;
  statusRenderedMode: number; // 0 = empty, 1 = fainted, 2 = active
  statusRenderedActive: boolean;
  statusRenderedMaxChips: number;
  statusRenderedEmberBonus: number;
  statusRenderedTelShred: number;
  statusRenderedTelEot: number;
  statusRenderedTelSlow: number;
  statusRenderedCount: number;
  readonly statusRenderedIds: string[];
  readonly statusRenderedTones: string[];
  readonly statusRenderedLabels: string[];
  readonly statusRenderedStacks: number[];
  readonly statusRenderedDurations: number[];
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
  readonly snap: PartySlotSnapshot;
  readonly dom: PartySlotDomState;
  elementKey: string;
  clanKey: string;
  shieldDpr: number;
  weakDrawn: boolean;
  chargeKey: string;
  switchForecastKey: string;
  eotWarningKey: string;
  hpBarTransform: string;
  shieldBarTransform: string;
}

function createPartySlotSnapshot(): PartySlotSnapshot {
  return {
    initialized: false,
    empty: true,
    dpr: 0,
    instanceId: '',
    speciesId: '',
    name: '',
    clan: '',
    element: '',
    row: '',
    isActive: false,
    isBoss: false,
    hp: 0,
    maxHp: 1,
    shield: 0,
    charge: 0,
    maxCharge: -1,
    affixCount: 0,
    affixIds: [],
    affixPolarities: [],
    affixNames: [],
    affixSummaries: [],
    hasForecast: false,
    fcMatchup: '',
    fcBadgeTone: '',
    fcLethalRisk: false,
    fcHighRisk: false,
    fcBadgeLabel: '',
    fcTooltip: '',
    hasEot: false,
    eotTotalDamage: 0,
    eotNetHpDamage: 0,
    eotLethalRisk: false,
    eotBadgeLabel: '',
    eotTooltip: '',
    statusCount: 0,
    statusIds: [],
    statusTones: [],
    statusLabels: [],
    statusStacks: [],
    statusDurations: [],
    hasTelemetry: false,
    telCorrodeDefShred: 0,
    telCorrodeEotDamage: 0,
    telSealSlow: 0,
    telEmberBonusPct: 0,
  };
}

function createPartySlotDomState(): PartySlotDomState {
  return {
    wrapClassName: 'nc-party-slot-wrap nc-party-slot-wrap--empty',
    wrapTitle: '',
    wrapTabIndex: -1,
    wrapHasTabAttr: false,
    wrapAriaLabel: null,
    btnClassName: 'nc-party-slot nc-party-slot--empty',
    btnDisabled: true,
    btnAriaPressed: null,
    btnAriaLabel: null,
    btnTitle: '',
    activeSealHidden: true,
    emptyLabelHidden: false,
    contentDisplay: 'none',
    portraitSpeciesId: '',
    portraitClan: '',
    portraitElement: '',
    portraitIsBoss: false,
    portraitDpr: 0,
    portraitAffixVer: -1,
    affixVer: 0,
    affixInitialized: false,
    affixCount: 0,
    affixIds: [],
    affixPolarities: [],
    affixNames: [],
    affixSummaries: [],
    affixDetails: '',
    affixWrapHidden: true,
    renderedName: '',
    renderedRow: '',
    renderedElementLabel: '',
    renderedClanLabel: '',
    hpTextValue: '',
    hpBarLow: false,
    shieldVisible: false,
    shieldVal: 0,
    shieldBarHidden: true,
    weaknessCleared: true,
    chargeHidden: false,
    chargeInitialized: false,
    chargeVal: -1,
    chargeMaxVal: -2,
    chargeFull: false,
    switchBadgeHidden: true,
    eotBadgeHidden: true,
    lastRawFcTooltip: undefined,
    lastTrimmedFcTooltip: '',
    lastRawEotTooltip: undefined,
    lastTrimmedEotTooltip: '',
    titleUnitName: '',
    titleIsActive: false,
    titleAffixVer: -1,
    titleFcTooltip: '',
    titleEotTooltip: '',
    statusPillsHidden: true,
    statusRenderedMode: 0,
    statusRenderedActive: false,
    statusRenderedMaxChips: 0,
    statusRenderedEmberBonus: 0,
    statusRenderedTelShred: 0,
    statusRenderedTelEot: 0,
    statusRenderedTelSlow: 0,
    statusRenderedCount: 0,
    statusRenderedIds: [],
    statusRenderedTones: [],
    statusRenderedLabels: [],
    statusRenderedStacks: [],
    statusRenderedDurations: [],
  };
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
  const hpBar = createEl('div', 'nc-bar-hp');
  const shieldBar = createEl('div', 'nc-bar-shield');
  hpBar.style.transform = 'scaleX(0)';
  shieldBar.style.transform = 'translateX(0%) scaleX(0)';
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
    snap: createPartySlotSnapshot(),
    dom: createPartySlotDomState(),
    elementKey: '',
    clanKey: '',
    shieldDpr: 0,
    weakDrawn: false,
    chargeKey: '',
    switchForecastKey: '',
    eotWarningKey: '',
    hpBarTransform: 'scaleX(0)',
    shieldBarTransform: 'translateX(0%) scaleX(0)',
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

function clearPartySlotSwitchBadge(slot: PartySlotRefs): void {
  if (slot.switchForecastKey === '' && slot.dom.switchBadgeHidden) {
    return;
  }
  slot.switchForecastKey = '';
  slot.dom.switchBadgeHidden = true;
  slot.switchBadge.hidden = true;
  slot.switchBadge.textContent = '';
  slot.switchBadge.title = '';
  slot.switchBadge.removeAttribute('aria-label');
  slot.switchBadge.className = 'nc-switch-badge nc-num';
}

function clearPartySlotEotBadge(slot: PartySlotRefs): void {
  if (slot.eotWarningKey === '' && slot.dom.eotBadgeHidden) {
    return;
  }
  slot.eotWarningKey = '';
  slot.dom.eotBadgeHidden = true;
  slot.eotBadge.hidden = true;
  slot.eotBadge.textContent = '';
  slot.eotBadge.title = '';
  slot.eotBadge.removeAttribute('aria-label');
  slot.eotBadge.className = 'nc-eot-badge nc-num';
}

function isPartySlotUnchanged(
  snap: PartySlotSnapshot,
  unit: UnitView | undefined,
  dpr: number,
): boolean {
  if (!snap.initialized) {
    return false;
  }
  if (!unit) {
    return snap.empty;
  }
  if (
    snap.empty ||
    snap.dpr !== dpr ||
    snap.instanceId !== unit.instanceId ||
    snap.speciesId !== unit.speciesId ||
    snap.name !== unit.name ||
    snap.clan !== unit.clan ||
    snap.element !== unit.element ||
    snap.row !== unit.row ||
    snap.isActive !== unit.isActive ||
    snap.isBoss !== unit.isBoss ||
    snap.hp !== safeInt(unit.hp, 0) ||
    snap.maxHp !== safeInt(unit.maxHp, 1) ||
    snap.shield !== safeInt(unit.shield, 0) ||
    snap.charge !== safeInt(unit.charge, 0) ||
    snap.maxCharge !== (unit.maxCharge !== null ? safeInt(unit.maxCharge, 1) : -1)
  ) {
    return false;
  }
  const affixes = unit.affixes;
  if (affixes.length !== snap.affixCount) {
    return false;
  }
  for (let i = 0; i < affixes.length; i += 1) {
    const a = affixes[i]!;
    if (
      a.id !== snap.affixIds[i] ||
      a.polarity !== snap.affixPolarities[i] ||
      a.name !== snap.affixNames[i] ||
      a.summary !== snap.affixSummaries[i]
    ) {
      return false;
    }
  }
  const fc = unit.switchForecast;
  if (fc === undefined) {
    if (snap.hasForecast) return false;
  } else if (
    !snap.hasForecast ||
    fc.matchup !== snap.fcMatchup ||
    (fc.badgeTone ?? '') !== snap.fcBadgeTone ||
    Boolean(fc.lethalRisk) !== snap.fcLethalRisk ||
    Boolean(fc.highRisk) !== snap.fcHighRisk ||
    (fc.badgeLabel ?? '') !== snap.fcBadgeLabel ||
    fc.tooltip !== snap.fcTooltip
  ) {
    return false;
  }
  const eot = unit.eotWarning;
  if (eot === undefined) {
    if (snap.hasEot) return false;
  } else {
    const eotTotal = Number.isFinite(eot.totalDamage) ? eot.totalDamage : 0;
    const eotNet = Number.isFinite(eot.netHpDamage) ? eot.netHpDamage : 0;
    if (
      !snap.hasEot ||
      eotTotal !== snap.eotTotalDamage ||
      eotNet !== snap.eotNetHpDamage ||
      Boolean(eot.lethalRisk) !== snap.eotLethalRisk ||
      eot.badgeLabel !== snap.eotBadgeLabel ||
      eot.tooltip !== snap.eotTooltip
    ) {
      return false;
    }
  }
  const statuses = unit.statuses;
  const statusLen = statuses !== undefined ? statuses.length : 0;
  if (statusLen !== snap.statusCount) {
    return false;
  }
  if (statuses !== undefined) {
    for (let i = 0; i < statusLen; i += 1) {
      const st = statuses[i]!;
      const stacks = Number.isFinite(st.stacks) ? Math.floor(st.stacks) : 0;
      const duration = Number.isFinite(st.duration) ? Math.floor(st.duration) : 0;
      if (
        st.id !== snap.statusIds[i] ||
        st.tone !== snap.statusTones[i] ||
        st.shortLabel !== snap.statusLabels[i] ||
        stacks !== snap.statusStacks[i] ||
        duration !== snap.statusDurations[i]
      ) {
        return false;
      }
    }
  }
  const tel = unit.clanTelemetry;
  if (tel === undefined) {
    if (snap.hasTelemetry) return false;
  } else {
    const corrodeDefShred = Number.isFinite(tel.corrodeDefShred) ? tel.corrodeDefShred : 0;
    const corrodeEotDamage = Number.isFinite(tel.corrodeEotDamage) ? tel.corrodeEotDamage : 0;
    const sealSlow = Number.isFinite(tel.sealSlow) ? tel.sealSlow : 0;
    const emberPct = Number.isFinite(tel.emberBonusPct) ? Math.floor(tel.emberBonusPct) : 0;
    if (
      !snap.hasTelemetry ||
      corrodeDefShred !== snap.telCorrodeDefShred ||
      corrodeEotDamage !== snap.telCorrodeEotDamage ||
      sealSlow !== snap.telSealSlow ||
      emberPct !== snap.telEmberBonusPct
    ) {
      return false;
    }
  }
  return true;
}

function storePartySlotSnapshot(
  snap: PartySlotSnapshot,
  unit: UnitView | undefined,
  dpr: number,
): void {
  snap.initialized = true;
  if (!unit) {
    snap.empty = true;
    snap.dpr = dpr;
    return;
  }
  snap.empty = false;
  snap.dpr = dpr;
  snap.instanceId = unit.instanceId;
  snap.speciesId = unit.speciesId;
  snap.name = unit.name;
  snap.clan = unit.clan;
  snap.element = unit.element;
  snap.row = unit.row;
  snap.isActive = unit.isActive;
  snap.isBoss = unit.isBoss;
  snap.hp = safeInt(unit.hp, 0);
  snap.maxHp = safeInt(unit.maxHp, 1);
  snap.shield = safeInt(unit.shield, 0);
  snap.charge = safeInt(unit.charge, 0);
  snap.maxCharge = unit.maxCharge !== null ? safeInt(unit.maxCharge, 1) : -1;

  const affixes = unit.affixes;
  snap.affixCount = affixes.length;
  for (let i = 0; i < affixes.length; i += 1) {
    const a = affixes[i]!;
    snap.affixIds[i] = a.id;
    snap.affixPolarities[i] = a.polarity;
    snap.affixNames[i] = a.name;
    snap.affixSummaries[i] = a.summary;
  }

  const fc = unit.switchForecast;
  if (fc !== undefined) {
    snap.hasForecast = true;
    snap.fcMatchup = fc.matchup;
    snap.fcBadgeTone = fc.badgeTone ?? '';
    snap.fcLethalRisk = Boolean(fc.lethalRisk);
    snap.fcHighRisk = Boolean(fc.highRisk);
    snap.fcBadgeLabel = fc.badgeLabel ?? '';
    snap.fcTooltip = fc.tooltip;
  } else {
    snap.hasForecast = false;
  }

  const eot = unit.eotWarning;
  if (eot !== undefined) {
    snap.hasEot = true;
    snap.eotTotalDamage = Number.isFinite(eot.totalDamage) ? eot.totalDamage : 0;
    snap.eotNetHpDamage = Number.isFinite(eot.netHpDamage) ? eot.netHpDamage : 0;
    snap.eotLethalRisk = Boolean(eot.lethalRisk);
    snap.eotBadgeLabel = eot.badgeLabel;
    snap.eotTooltip = eot.tooltip;
  } else {
    snap.hasEot = false;
  }

  const statuses = unit.statuses;
  const statusLen = statuses !== undefined ? statuses.length : 0;
  snap.statusCount = statusLen;
  if (statuses !== undefined) {
    for (let i = 0; i < statusLen; i += 1) {
      const st = statuses[i]!;
      snap.statusIds[i] = st.id;
      snap.statusTones[i] = st.tone;
      snap.statusLabels[i] = st.shortLabel;
      snap.statusStacks[i] = Number.isFinite(st.stacks) ? Math.floor(st.stacks) : 0;
      snap.statusDurations[i] = Number.isFinite(st.duration) ? Math.floor(st.duration) : 0;
    }
  }

  const tel = unit.clanTelemetry;
  if (tel !== undefined) {
    snap.hasTelemetry = true;
    snap.telCorrodeDefShred = Number.isFinite(tel.corrodeDefShred) ? tel.corrodeDefShred : 0;
    snap.telCorrodeEotDamage = Number.isFinite(tel.corrodeEotDamage) ? tel.corrodeEotDamage : 0;
    snap.telSealSlow = Number.isFinite(tel.sealSlow) ? tel.sealSlow : 0;
    snap.telEmberBonusPct = Number.isFinite(tel.emberBonusPct) ? Math.floor(tel.emberBonusPct) : 0;
  } else {
    snap.hasTelemetry = false;
  }
}

function updatePartySlot(
  slot: PartySlotRefs,
  unit: UnitView | undefined,
  index: number,
  dpr = getHiDpiRatio(),
): void {
  const dom = slot.dom;
  if (!unit) {
    const emptyWrapClass = 'nc-party-slot-wrap nc-party-slot-wrap--empty';
    if (dom.wrapClassName !== emptyWrapClass) {
      dom.wrapClassName = emptyWrapClass;
      slot.wrap.className = emptyWrapClass;
    }
    if (dom.wrapTitle !== '') {
      dom.wrapTitle = '';
      slot.wrap.title = '';
    }
    if (dom.wrapTabIndex !== -1 || dom.wrapHasTabAttr) {
      dom.wrapTabIndex = -1;
      dom.wrapHasTabAttr = false;
      slot.wrap.tabIndex = -1;
      slot.wrap.removeAttribute('tabindex');
    }
    if (dom.wrapAriaLabel !== null) {
      dom.wrapAriaLabel = null;
      slot.wrap.removeAttribute('aria-label');
    }
    const emptyBtnClass = 'nc-party-slot nc-party-slot--empty';
    if (dom.btnClassName !== emptyBtnClass) {
      dom.btnClassName = emptyBtnClass;
      slot.button.className = emptyBtnClass;
    }
    if (!dom.btnDisabled) {
      dom.btnDisabled = true;
      slot.button.disabled = true;
    }
    if (dom.btnAriaPressed !== null) {
      dom.btnAriaPressed = null;
      slot.button.removeAttribute('aria-pressed');
    }
    const emptyLabelText = `空位 ${index + 1}`;
    if (dom.btnAriaLabel !== emptyLabelText) {
      dom.btnAriaLabel = emptyLabelText;
      slot.button.setAttribute('aria-label', emptyLabelText);
    }
    if (dom.btnTitle !== '') {
      dom.btnTitle = '';
      slot.button.title = '';
    }
    if (!dom.activeSealHidden) {
      dom.activeSealHidden = true;
      slot.activeSeal.hidden = true;
    }
    if (dom.emptyLabelHidden) {
      dom.emptyLabelHidden = false;
      slot.emptyLabel.hidden = false;
    }
    if (dom.contentDisplay !== 'none') {
      dom.contentDisplay = 'none';
      slot.contentWrap.style.display = 'none';
    }
    if (dom.shieldVisible) {
      dom.shieldVisible = false;
      dom.shieldVal = 0;
      slot.shieldWrap.hidden = true;
      slot.shieldText.textContent = '';
      slot.shieldWrap.title = '';
      slot.shieldWrap.removeAttribute('aria-label');
    }
    if (dom.chargeInitialized) {
      dom.chargeInitialized = false;
      dom.chargeVal = -1;
      dom.chargeMaxVal = -2;
      slot.chargeBadge.title = '';
      slot.chargeBadge.removeAttribute('aria-label');
    }
    if (slot.hpBarTransform !== 'scaleX(0)') {
      slot.hpBarTransform = 'scaleX(0)';
      slot.hpBar.style.transform = 'scaleX(0)';
    }
    if (slot.shieldBarTransform !== 'translateX(0%) scaleX(0)') {
      slot.shieldBarTransform = 'translateX(0%) scaleX(0)';
      slot.shieldBar.style.transform = 'translateX(0%) scaleX(0)';
    }
    if (!dom.shieldBarHidden) {
      dom.shieldBarHidden = true;
      slot.shieldBar.hidden = true;
    }
    if (!dom.weaknessCleared) {
      dom.weaknessCleared = true;
      slot.weaknessBadge.hidden = true;
      slot.weaknessText.textContent = '';
    }
    clearPartySlotSwitchBadge(slot);
    clearPartySlotEotBadge(slot);
    if (dom.statusRenderedMode !== 0) {
      dom.statusRenderedMode = 0;
      dom.statusRenderedCount = 0;
      slot.statusPillsWrap.replaceChildren();
    }
    if (!dom.statusPillsHidden) {
      dom.statusPillsHidden = true;
      slot.statusPillsWrap.hidden = true;
    }
    if (dom.affixCount > 0 || dom.affixInitialized) {
      if (dom.affixCount > 0) {
        slot.affixWrap.replaceChildren();
      }
      dom.affixCount = 0;
      dom.affixDetails = '';
      dom.affixInitialized = false;
      dom.affixVer += 1;
    }
    if (!dom.affixWrapHidden) {
      dom.affixWrapHidden = true;
      slot.affixWrap.hidden = true;
    }
    dom.portraitSpeciesId = '';
    dom.portraitDpr = 0;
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

  // Check if affixes changed (zero-alloc loop comparison)
  const affixes = unit.affixes;
  let affixesChanged = !dom.affixInitialized || affixes.length !== dom.affixCount;
  if (!affixesChanged) {
    for (let i = 0; i < affixes.length; i += 1) {
      const a = affixes[i]!;
      if (
        a.id !== dom.affixIds[i] ||
        a.polarity !== dom.affixPolarities[i] ||
        a.name !== dom.affixNames[i] ||
        a.summary !== dom.affixSummaries[i]
      ) {
        affixesChanged = true;
        break;
      }
    }
  }
  if (affixesChanged) {
    dom.affixInitialized = true;
    dom.affixCount = affixes.length;
    dom.affixVer += 1;
    let details = '';
    for (let i = 0; i < affixes.length; i += 1) {
      const a = affixes[i]!;
      dom.affixIds[i] = a.id;
      dom.affixPolarities[i] = a.polarity;
      dom.affixNames[i] = a.name;
      dom.affixSummaries[i] = a.summary;
      const item = `${getSafeAffixPolarityGlyph(a.polarity)}${a.name}（${getSafeAffixPolarityLabel(a.polarity)}：${a.summary}）`;
      details = i === 0 ? item : `${details}；${item}`;
    }
    dom.affixDetails = details;
  }
  const affixDetails = dom.affixDetails;

  const forecast = !isFainted && !unit.isActive ? unit.switchForecast : undefined;
  let forecastTooltip = '';
  if (forecast !== undefined) {
    if (forecast.tooltip !== dom.lastRawFcTooltip) {
      dom.lastRawFcTooltip = forecast.tooltip;
      dom.lastTrimmedFcTooltip = forecast.tooltip.trim();
    }
    forecastTooltip = dom.lastTrimmedFcTooltip;
  }

  const eotWarning = !isFainted ? unit.eotWarning : undefined;
  let eotTooltip = '';
  if (eotWarning !== undefined) {
    if (eotWarning.tooltip !== dom.lastRawEotTooltip) {
      dom.lastRawEotTooltip = eotWarning.tooltip;
      dom.lastTrimmedEotTooltip = eotWarning.tooltip.trim();
    }
    eotTooltip = dom.lastTrimmedEotTooltip;
  }

  if (dom.btnDisabled !== isFainted) {
    dom.btnDisabled = isFainted;
    slot.button.disabled = isFainted;
  }
  const nextBtnClass = unit.isActive
    ? 'nc-party-slot nc-party-slot--active'
    : 'nc-party-slot';
  if (dom.btnClassName !== nextBtnClass) {
    dom.btnClassName = nextBtnClass;
    slot.button.className = nextBtnClass;
  }
  const nextAriaPressed = unit.isActive ? 'true' : 'false';
  if (dom.btnAriaPressed !== nextAriaPressed) {
    dom.btnAriaPressed = nextAriaPressed;
    slot.button.setAttribute('aria-pressed', nextAriaPressed);
  }

  if (
    dom.titleUnitName !== unit.name ||
    dom.titleIsActive !== unit.isActive ||
    dom.titleAffixVer !== dom.affixVer ||
    dom.titleFcTooltip !== forecastTooltip ||
    dom.titleEotTooltip !== eotTooltip
  ) {
    dom.titleUnitName = unit.name;
    dom.titleIsActive = unit.isActive;
    dom.titleAffixVer = dom.affixVer;
    dom.titleFcTooltip = forecastTooltip;
    dom.titleEotTooltip = eotTooltip;
    let nextTitle =
      affixDetails.length > 0
        ? `${unit.name}（[${index + 1}] ${unit.isActive ? '主战' : '切换上阵'}）· 词条：${affixDetails}`
        : `${unit.name}（[${index + 1}] ${unit.isActive ? '主战' : '切换上阵'}）`;
    if (forecastTooltip.length > 0) {
      nextTitle = `${nextTitle} · ${forecastTooltip}`;
    }
    if (eotTooltip.length > 0) {
      nextTitle = `${nextTitle} · ${eotTooltip}`;
    }
    if (dom.btnTitle !== nextTitle) {
      dom.btnTitle = nextTitle;
      slot.button.title = nextTitle;
    }
  }

  const affixSummaryAria = affixDetails.length > 0 ? `，词条：${affixDetails}` : '';
  const forecastSummaryAria = forecastTooltip.length > 0 ? `，${forecastTooltip}` : '';
  const eotSummaryAria = eotTooltip.length > 0 ? `，${eotTooltip}` : '';
  const nextAriaLabel = `${unit.name}，${unit.isActive ? '主战' : '替补'}，${unit.row === 'front' ? '前排' : '后排'}，生命 ${safeHp}/${safeMaxHp}，护盾 ${safeShield}${affixSummaryAria}${forecastSummaryAria}${eotSummaryAria}`;
  if (dom.btnAriaLabel !== nextAriaLabel) {
    dom.btnAriaLabel = nextAriaLabel;
    slot.button.setAttribute('aria-label', nextAriaLabel);
  }

  const nextWrapClass = isFainted
    ? 'nc-party-slot-wrap nc-party-slot-wrap--fainted'
    : 'nc-party-slot-wrap';
  if (dom.wrapClassName !== nextWrapClass) {
    dom.wrapClassName = nextWrapClass;
    slot.wrap.className = nextWrapClass;
  }
  if (isFainted) {
    if (dom.wrapTitle !== dom.btnTitle) {
      dom.wrapTitle = dom.btnTitle;
      slot.wrap.title = dom.btnTitle;
    }
    if (affixes.length > 0) {
      if (dom.wrapTabIndex !== 0) {
        dom.wrapTabIndex = 0;
        slot.wrap.tabIndex = 0;
      }
      if (!dom.wrapHasTabAttr) {
        dom.wrapHasTabAttr = true;
        slot.wrap.setAttribute('tabindex', '0');
      }
      const faintedWrapAria = `${unit.name}（已退场，查看全部词条）${affixSummaryAria}`;
      if (dom.wrapAriaLabel !== faintedWrapAria) {
        dom.wrapAriaLabel = faintedWrapAria;
        slot.wrap.setAttribute('aria-label', faintedWrapAria);
      }
    } else {
      if (dom.wrapTabIndex !== -1 || dom.wrapHasTabAttr) {
        dom.wrapTabIndex = -1;
        dom.wrapHasTabAttr = false;
        slot.wrap.tabIndex = -1;
        slot.wrap.removeAttribute('tabindex');
      }
      if (dom.wrapAriaLabel !== null) {
        dom.wrapAriaLabel = null;
        slot.wrap.removeAttribute('aria-label');
      }
    }
  } else {
    if (dom.wrapTitle !== '') {
      dom.wrapTitle = '';
      slot.wrap.title = '';
    }
    if (dom.wrapTabIndex !== -1 || dom.wrapHasTabAttr) {
      dom.wrapTabIndex = -1;
      dom.wrapHasTabAttr = false;
      slot.wrap.tabIndex = -1;
      slot.wrap.removeAttribute('tabindex');
    }
    if (dom.wrapAriaLabel !== null) {
      dom.wrapAriaLabel = null;
      slot.wrap.removeAttribute('aria-label');
    }
  }

  const nextActiveSealHidden = !unit.isActive;
  if (dom.activeSealHidden !== nextActiveSealHidden) {
    dom.activeSealHidden = nextActiveSealHidden;
    slot.activeSeal.hidden = nextActiveSealHidden;
  }
  if (!dom.emptyLabelHidden) {
    dom.emptyLabelHidden = true;
    slot.emptyLabel.hidden = true;
  }
  if (dom.contentDisplay !== 'flex') {
    dom.contentDisplay = 'flex';
    slot.contentWrap.style.display = 'flex';
  }

  // 32x32 live procedural creature portrait (memoized to avoid redundant per-step canvas redraws)
  if (
    dom.portraitSpeciesId !== unit.speciesId ||
    dom.portraitClan !== unit.clan ||
    dom.portraitElement !== unit.element ||
    dom.portraitIsBoss !== unit.isBoss ||
    dom.portraitDpr !== dpr ||
    dom.portraitAffixVer !== dom.affixVer
  ) {
    dom.portraitSpeciesId = unit.speciesId;
    dom.portraitClan = unit.clan;
    dom.portraitElement = unit.element;
    dom.portraitIsBoss = unit.isBoss;
    dom.portraitDpr = dpr;
    dom.portraitAffixVer = dom.affixVer;
    const iconSize = SPRITE_SIZES.icon;
    const pCtx = prepareCanvas(slot.portraitCanvas, iconSize, iconSize);
    if (pCtx) {
      const affixIds: string[] = [];
      for (let i = 0; i < affixes.length; i += 1) {
        affixIds.push(affixes[i]!.id);
      }
      drawCreature(
        pCtx,
        {
          speciesId: unit.speciesId,
          clan: unit.clan,
          element: unit.element,
          affixes: affixIds,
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

  if (dom.renderedName !== unit.name) {
    dom.renderedName = unit.name;
    slot.nameEl.textContent = unit.name;
  }
  if (dom.renderedRow !== unit.row) {
    dom.renderedRow = unit.row;
    slot.rowChip.textContent = unit.row === 'front' ? '前排' : '后排';
    slot.rowChip.className =
      unit.row === 'front' ? 'nc-row-chip nc-row-chip--front' : 'nc-row-chip';
  }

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
  const nextElLabel = getSafeElementLabel(unit.element);
  if (dom.renderedElementLabel !== nextElLabel) {
    dom.renderedElementLabel = nextElLabel;
    slot.elementLabel.textContent = nextElLabel;
  }

  const safeUnitClan = isValidClanId(unit.clan) ? unit.clan : null;
  const nextClanKey = `${safeUnitClan ?? ''}@${dpr}`;
  if (slot.clanKey !== nextClanKey) {
    slot.clanKey = nextClanKey;
    const clanCtx = prepareCanvas(slot.clanCanvas, embSize, embSize);
    if (clanCtx && safeUnitClan !== null) {
      drawClanEmblem(clanCtx, safeUnitClan, embSize / 2, embSize / 2, embSize);
    }
  }
  const nextClanLabel = getSafeClanShortLabel(unit.clan);
  if (dom.renderedClanLabel !== nextClanLabel) {
    dom.renderedClanLabel = nextClanLabel;
    slot.clanLabel.textContent = nextClanLabel;
  }

  // Compact rolled affix short tag(s) in emblems row (0px extra card height; non-color polarity glyph + full tooltip)
  if (affixesChanged) {
    slot.affixWrap.replaceChildren();
    if (affixes.length > 0) {
      if (dom.affixWrapHidden) {
        dom.affixWrapHidden = false;
        slot.affixWrap.hidden = false;
      }
      let affixListText = '';
      for (let i = 0; i < affixes.length; i += 1) {
        const a = affixes[i]!;
        const part = `${getSafeAffixPolarityGlyph(a.polarity)} ${a.name}（${getSafeAffixPolarityLabel(a.polarity)}）：${a.summary}`;
        affixListText = i === 0 ? part : `${affixListText}；${part}`;
      }
      const fullTooltip =
        affixes.length > 1 ? `共 ${affixes.length} 条词条：${affixListText}` : affixListText;
      const first = affixes[0]!;
      const primaryChip = createEl(
        'span',
        `nc-affix-chip nc-affix-chip--${first.polarity}`,
        `${getSafeAffixPolarityGlyph(first.polarity)}${first.name}`,
      );
      primaryChip.title = fullTooltip;
      primaryChip.setAttribute('aria-label', fullTooltip);
      slot.affixWrap.appendChild(primaryChip);
      if (affixes.length > 1) {
        const extraCount = affixes.length - 1;
        let hasHiddenCursed = false;
        for (let i = 1; i < affixes.length; i += 1) {
          if (affixes[i]!.polarity === 'cursed') {
            hasHiddenCursed = true;
            break;
          }
        }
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
    } else if (!dom.affixWrapHidden) {
      dom.affixWrapHidden = true;
      slot.affixWrap.hidden = true;
    }
  }

  // Dual HP + Shield bars & tabular readout
  const isLowHp = safeHp > 0 && safeHp / safeMaxHp <= 0.3;
  const nextHpText = isFainted
    ? `${safeHp}/${safeMaxHp} · 已退场`
    : isLowHp
      ? `${safeHp}/${safeMaxHp} · 危`
      : `${safeHp}/${safeMaxHp}`;
  if (dom.hpTextValue !== nextHpText) {
    dom.hpTextValue = nextHpText;
    slot.hpText.textContent = nextHpText;
  }

  if (!isFainted && safeShield > 0) {
    if (!dom.shieldVisible) {
      dom.shieldVisible = true;
      slot.shieldWrap.hidden = false;
    }
    if (dom.shieldVal !== safeShield) {
      dom.shieldVal = safeShield;
      slot.shieldText.textContent = `+${safeShield}`;
      const shieldTip = `当前护盾 ${safeShield}：优先抵挡敌方直接伤害与回合末侵蚀`;
      slot.shieldWrap.title = shieldTip;
      slot.shieldWrap.setAttribute('aria-label', shieldTip);
    }
    if (slot.shieldDpr !== dpr) {
      slot.shieldDpr = dpr;
      const shCtx = prepareCanvas(slot.shieldCanvas, 12, 12);
      if (shCtx) {
        drawStatusGlyph(shCtx, 'shield', 6, 6, 12, { color: PALETTE.jadeBright });
      }
    }
  } else if (dom.shieldVisible) {
    dom.shieldVisible = false;
    dom.shieldVal = 0;
    slot.shieldWrap.hidden = true;
    slot.shieldText.textContent = '';
    slot.shieldWrap.title = '';
    slot.shieldWrap.removeAttribute('aria-label');
  }

  const denom = Math.max(safeMaxHp, safeHp + safeShield);
  const hpPct = clampPct((safeHp / denom) * 100);
  const shieldPct = isFainted ? 0 : clampPct(Math.min(100 - hpPct, (safeShield / denom) * 100));
  const hpRatio = formatScaleRatio(hpPct / 100);
  const shieldRatio = formatScaleRatio(Math.min(1 - hpRatio, shieldPct / 100));

  const nextHpTransform = `scaleX(${hpRatio})`;
  if (slot.hpBarTransform !== nextHpTransform) {
    slot.hpBarTransform = nextHpTransform;
    slot.hpBar.style.transform = nextHpTransform;
  }
  if (dom.hpBarLow !== isLowHp) {
    dom.hpBarLow = isLowHp;
    slot.hpBar.className = isLowHp ? 'nc-bar-hp nc-bar-hp--low' : 'nc-bar-hp';
  }

  const hpOffsetPct = Number((hpRatio * 100).toFixed(2));
  const nextShieldTransform = `translateX(${hpOffsetPct}%) scaleX(${shieldRatio})`;
  if (slot.shieldBarTransform !== nextShieldTransform) {
    slot.shieldBarTransform = nextShieldTransform;
    slot.shieldBar.style.transform = nextShieldTransform;
  }
  const nextShieldBarHidden = isFainted || safeShield <= 0;
  if (dom.shieldBarHidden !== nextShieldBarHidden) {
    dom.shieldBarHidden = nextShieldBarHidden;
    slot.shieldBar.hidden = nextShieldBarHidden;
  }

  if (isFainted) {
    if (!dom.weaknessCleared) {
      dom.weaknessCleared = true;
      slot.weaknessBadge.hidden = true;
      slot.weaknessText.textContent = '';
    }
    if (!dom.chargeHidden) {
      dom.chargeHidden = true;
      slot.chargeBadge.hidden = true;
    }
    if (dom.chargeInitialized) {
      dom.chargeInitialized = false;
      dom.chargeVal = -1;
      dom.chargeMaxVal = -2;
      slot.chargeBadge.title = '';
      slot.chargeBadge.removeAttribute('aria-label');
    }
    clearPartySlotSwitchBadge(slot);
    clearPartySlotEotBadge(slot);
    if (dom.statusRenderedMode !== 1) {
      dom.statusRenderedMode = 1;
      dom.statusRenderedCount = 0;
      slot.statusPillsWrap.replaceChildren();
    }
    if (!dom.statusPillsHidden) {
      dom.statusPillsHidden = true;
      slot.statusPillsWrap.hidden = true;
    }
    return;
  }

  // Weakness is strictly an enemy-side pact stat; never display a misleading 虚弱 badge on player party cards.
  if (!dom.weaknessCleared) {
    dom.weaknessCleared = true;
    slot.weaknessBadge.hidden = true;
    slot.weaknessText.textContent = '';
  }

  // Charge badge (supports null maxCharge when live sim does not expose charge cap yet)
  if (dom.chargeHidden) {
    dom.chargeHidden = false;
    slot.chargeBadge.hidden = false;
  }
  const safeCharge = safeInt(unit.charge, 0);
  const safeMaxCharge = unit.maxCharge !== null ? safeInt(unit.maxCharge, 1) : null;
  const safeMaxChargeNum = safeMaxCharge !== null ? safeMaxCharge : -1;
  const isChargeFull = safeMaxCharge !== null && safeCharge >= safeMaxCharge;
  if (
    !dom.chargeInitialized ||
    dom.chargeVal !== safeCharge ||
    dom.chargeMaxVal !== safeMaxChargeNum
  ) {
    dom.chargeInitialized = true;
    dom.chargeVal = safeCharge;
    dom.chargeMaxVal = safeMaxChargeNum;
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
    if (dom.chargeFull !== isChargeFull) {
      dom.chargeFull = isChargeFull;
      slot.chargeBadge.className = isChargeFull
        ? 'nc-status-badge nc-status-badge--charge-full nc-num'
        : 'nc-status-badge nc-num';
    }
  }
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
  const rawBadgeLabel = forecast?.badgeLabel?.trim() ?? '';
  if (forecast !== undefined && rawBadgeLabel.length > 0) {
    const tone =
      forecast.badgeTone ??
      (forecast.lethalRisk
        ? 'lethal'
        : forecast.matchup === 'disadvantage'
          ? 'disadvantage'
          : forecast.matchup === 'advantage'
            ? 'advantage'
            : 'risk');
    const isAdvantageHighRisk = tone === 'advantage' && forecast.highRisk === true;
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
    const nextSwitchKey = `${tone}|${isAdvantageHighRisk ? '1' : '0'}|${displayBadgeLabel}|${resolvedSwitchTip}`;
    if (slot.switchForecastKey !== nextSwitchKey) {
      slot.switchForecastKey = nextSwitchKey;
      dom.switchBadgeHidden = false;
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
  const rawEotLabel = eotWarning?.badgeLabel?.trim() ?? '';
  if (eotWarning !== undefined && rawEotLabel.length > 0 && eotWarning.totalDamage > 0) {
    const isEotLethal = eotWarning.lethalRisk === true;
    const resolvedEotTip = formatEotBadgeTooltip(eotWarning, eotTooltip);
    const nextEotKey = `${isEotLethal ? '1' : '0'}|${rawEotLabel}|${resolvedEotTip}`;
    if (slot.eotWarningKey !== nextEotKey) {
      slot.eotWarningKey = nextEotKey;
      dom.eotBadgeHidden = false;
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

  const hasSwitchAndEot = !dom.switchBadgeHidden && !dom.eotBadgeHidden;
  const maxVisibleStatusChips = hasSwitchAndEot ? 1 : 2;

  // Compact clan/combat status pills (zero-alloc equality check; strictly single-row with live clan telemetry & tooltips)
  const rawStatuses = unit.statuses;
  const clanTelemetry = unit.clanTelemetry;
  const emberBonusPct =
    unit.clan === 'ember' &&
    clanTelemetry !== undefined &&
    Number.isFinite(clanTelemetry.emberBonusPct) &&
    clanTelemetry.emberBonusPct > 0
      ? Math.floor(clanTelemetry.emberBonusPct)
      : 0;
  const telShred =
    clanTelemetry !== undefined && Number.isFinite(clanTelemetry.corrodeDefShred)
      ? clanTelemetry.corrodeDefShred
      : 0;
  const telEot =
    clanTelemetry !== undefined && Number.isFinite(clanTelemetry.corrodeEotDamage)
      ? clanTelemetry.corrodeEotDamage
      : 0;
  const telSlow =
    clanTelemetry !== undefined && Number.isFinite(clanTelemetry.sealSlow)
      ? clanTelemetry.sealSlow
      : 0;

  let statusChanged =
    dom.statusRenderedMode !== 2 ||
    dom.statusRenderedActive !== unit.isActive ||
    dom.statusRenderedMaxChips !== maxVisibleStatusChips ||
    dom.statusRenderedEmberBonus !== emberBonusPct ||
    dom.statusRenderedTelShred !== telShred ||
    dom.statusRenderedTelEot !== telEot ||
    dom.statusRenderedTelSlow !== telSlow;

  if (!statusChanged) {
    let validIdx = 0;
    if (rawStatuses !== undefined) {
      for (let i = 0; i < rawStatuses.length; i += 1) {
        const st = rawStatuses[i]!;
        if (
          !hasNonWhitespaceChar(st.shortLabel) ||
          !Number.isFinite(st.stacks) ||
          Math.floor(st.stacks) <= 0
        ) {
          continue;
        }
        const stacks = Math.floor(st.stacks);
        const dur = Number.isFinite(st.duration) ? Math.floor(st.duration) : 0;
        if (
          validIdx >= dom.statusRenderedCount ||
          st.id !== dom.statusRenderedIds[validIdx] ||
          st.tone !== dom.statusRenderedTones[validIdx] ||
          st.shortLabel !== dom.statusRenderedLabels[validIdx] ||
          stacks !== dom.statusRenderedStacks[validIdx] ||
          dur !== dom.statusRenderedDurations[validIdx]
        ) {
          statusChanged = true;
          break;
        }
        validIdx += 1;
      }
    }
    if (!statusChanged && validIdx !== dom.statusRenderedCount) {
      statusChanged = true;
    }
  }

  if (statusChanged) {
    dom.statusRenderedMode = 2;
    dom.statusRenderedActive = unit.isActive;
    dom.statusRenderedMaxChips = maxVisibleStatusChips;
    dom.statusRenderedEmberBonus = emberBonusPct;
    dom.statusRenderedTelShred = telShred;
    dom.statusRenderedTelEot = telEot;
    dom.statusRenderedTelSlow = telSlow;

    const validStatuses: NonNullable<UnitView['statuses']>[number][] = [];
    let hasEmberStatus = false;
    if (rawStatuses !== undefined) {
      for (let i = 0; i < rawStatuses.length; i += 1) {
        const st = rawStatuses[i]!;
        if (
          hasNonWhitespaceChar(st.shortLabel) &&
          Number.isFinite(st.stacks) &&
          Math.floor(st.stacks) > 0
        ) {
          validStatuses.push(st);
          if (st.id === 'ember') {
            hasEmberStatus = true;
          }
        }
      }
    }
    dom.statusRenderedCount = validStatuses.length;
    for (let i = 0; i < validStatuses.length; i += 1) {
      const st = validStatuses[i]!;
      dom.statusRenderedIds[i] = st.id;
      dom.statusRenderedTones[i] = st.tone;
      dom.statusRenderedLabels[i] = st.shortLabel;
      dom.statusRenderedStacks[i] = Math.floor(st.stacks);
      dom.statusRenderedDurations[i] = Number.isFinite(st.duration) ? Math.floor(st.duration) : 0;
    }

    const formatChipText = (st: (typeof validStatuses)[number]): string => {
      const label = st.shortLabel.trim();
      const stacks = Math.floor(st.stacks);
      if (st.id === 'seal' && telSlow > 0) {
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
          const detail =
            telEot > 0
              ? `回合末侵蚀 -${telEot} 气血${telShred > 0 ? `并破甲 -${telShred}` : ''}（前/后排均会发作）`
              : '回合末持续侵蚀损血并削弱护甲（前/后排均会发作）';
          return `${label}×${stacks}${durSuffix}：${detail}`;
        }
        case 'seal': {
          return telSlow > 0
            ? `刻印 ${stacks} 层${durSuffix}：速度降低 ${telSlow}（最高 -4），敌方技能可引爆`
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
    }> = [];
    for (let i = 0; i < validStatuses.length; i += 1) {
      const st = validStatuses[i]!;
      displayChips.push({
        id: st.id,
        tone: st.tone,
        text: formatChipText(st),
        title: describeStatus(st),
      });
    }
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
      let corrodeIdx = -1;
      for (let i = 0; i < displayChips.length; i += 1) {
        if (displayChips[i]!.id === 'corrode') {
          corrodeIdx = i;
          break;
        }
      }
      if (corrodeIdx > 0) {
        const [corrodeItem] = displayChips.splice(corrodeIdx, 1);
        if (corrodeItem !== undefined) {
          displayChips.unshift(corrodeItem);
        }
      }
    }
    slot.statusPillsWrap.replaceChildren();
    if (displayChips.length > 0) {
      if (dom.statusPillsHidden) {
        dom.statusPillsHidden = false;
        slot.statusPillsWrap.hidden = false;
      }
      const visibleLimit = Math.min(displayChips.length, maxVisibleStatusChips);
      for (let i = 0; i < visibleLimit; i += 1) {
        const item = displayChips[i]!;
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
        const hiddenCount = displayChips.length - maxVisibleStatusChips;
        let overflowTitle = '';
        for (let i = maxVisibleStatusChips; i < displayChips.length; i += 1) {
          overflowTitle =
            i === maxVisibleStatusChips
              ? displayChips[i]!.title
              : `${overflowTitle}；${displayChips[i]!.title}`;
        }
        const overflowChip = createEl(
          'span',
          'nc-status-badge nc-num',
          `+${hiddenCount}`,
        );
        overflowChip.title = overflowTitle;
        overflowChip.setAttribute(
          'aria-label',
          `另有 ${hiddenCount} 项战斗状态：${overflowTitle}`,
        );
        slot.statusPillsWrap.appendChild(overflowChip);
      }
    } else if (!dom.statusPillsHidden) {
      dom.statusPillsHidden = true;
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

interface MinimapCellsScanScratch {
  hash: number;
  legendFlags: number;
}

const minimapCellsScanScratch: MinimapCellsScanScratch = { hash: 0, legendFlags: 0 };

export function hashMinimapCells(cells: readonly DungeonView['cells'][number][]): number {
  scanMinimapCellsInto(cells, minimapCellsScanScratch);
  return minimapCellsScanScratch.hash;
}

function scanMinimapCellsInto(
  cells: readonly DungeonView['cells'][number][],
  out: MinimapCellsScanScratch,
): void {
  let h = 0x811c9dc5;
  let legendFlags = 0;
  for (let i = 0, len = cells.length; i < len; i += 1) {
    const c = cells[i];
    if (!c) continue;
    const fog = c.fog;
    const fogCode = fog === 'visible' ? 2 : fog === 'explored' ? 1 : 0;
    const marker: string | undefined = c.marker;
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
  out.hash = h >>> 0;
  out.legendFlags = legendFlags;
}

// Preserved as the structural end-marker for the R55 hashMinimapCells zero-allocation static contract test.
function dungeonHasVault(dungeon: DungeonView): boolean {
  for (let i = 0; i < dungeon.cells.length; i += 1) {
    const cell = dungeon.cells[i];
    if (
      cell !== undefined &&
      (cell.fog === 'explored' || cell.fog === 'visible') &&
      (cell.marker as string) === 'vault'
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
  let relicRenderVersion = 0;
  let synergyRenderVersion = 0;
  let hasRenderedRelics = false;
  let lastRelicsDpr = 0;
  interface RelicSnap {
    readonly id: string;
    readonly category: RelicView['category'];
    readonly charges: number | null;
    readonly active: boolean;
    readonly name: string;
    readonly upside: string;
    readonly downside: string;
    readonly tags: readonly { readonly tag: string; readonly label: string }[];
  }
  let lastRelicsSnap: RelicSnap[] = [];
  interface SynergySnap {
    readonly tag: string;
    readonly tier: number;
    readonly count: number;
    readonly label: string;
    readonly pillLabel: string;
    readonly tooltip: string;
    readonly activeBonusSummary: string;
    readonly nextBonusSummary: string | null | undefined;
  }
  let hasRenderedSynergies = false;
  let lastSynergySnap: SynergySnap[] = [];
  let synergyStripHidden = true;
  let relicPopoverHidden = true;
  let hasRenderedParty = false;
  let lastPartyUnits: readonly UnitView[] = [];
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
  let lastFtMode = -1; // -1 = uninit, 0 = none, bit0 = telemetry, bit1 = theme
  let lastFtExploredPct = -1;
  let lastFtRoamers = -1;
  let lastFtRelics = -1;
  let lastFtSanctuaries = -1;
  let lastFtVaults = -1;
  let lastFtTraps = -1;
  let lastFtAltars = -1;
  let lastFtEliteTrials = -1;
  let lastFtSecretRooms = -1;
  let lastFtStairsStatus: FloorStairsStatus = 'undiscovered';
  let lastFtRawStairsLabel: string | undefined = undefined;
  let lastFtStairsLabel = '';
  let lastFtThemeRuleId = '';
  let lastFtThemeTurn = -1;
  let lastFtRawThemeChipLabel = '';
  let lastFtThemeChipLabel = '';
  let lastFtThemeTone: FloorThemeTone = 'neutral';
  let lastFtRawThemeTitle = '';
  let lastFtThemeTitle = '';
  let lastFtRawThemeDetail = '';
  let lastFtThemeDetail = '';
  let lastFtThemeTidePhase = '';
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
  let pendingSynergyOverflowRafId: number | null = null;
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
  let lastSynergyStripOverflow = false;
  let currentActiveDownsides: readonly RelicView[] = [];
  let lastRelicDownsideKey = 'hidden';
  let hoveredDownsideLedger = false;
  let pinnedDownsideLedger = false;
  let lastRenderedDownsideLedger = false;
  let lastRenderedRelicPopoverContentKey = '';
  // Fine-grained topbar scalar caches
  let lastTopFloor = -1;
  let lastTopMaxFloor = -1;
  let lastTopFloorTitle: string | null = null;
  let lastTopBarTurn = Number.NaN;
  let lastTopHostility: number | null | undefined = undefined;
  let lastTopHostilityHidden = true;
  let lastTopChasing = -1;
  let lastTopChasingHidden = true;
  let lastTopSeed: string | null = null;
  let lastTopSeedHidden = false;
  let lastTopPreview: boolean | null = null;
  let lastTopSaveInit = false;
  let lastTopSavePreview = false;
  let lastTopSaveLabel = '';
  let lastTopSaveTone = '';
  let lastTopSaveHidden = true;
  let lastTopSaveClassName = 'nc-btn nc-save-pill';
  let lastTopCodexBound = -1;
  let lastTopCodexTotal = -1;
  let lastTopCodexPct = -1;
  let lastTopMotionInit = false;
  let lastTopMotionReduced = false;
  let lastTopMotionOsReduced = false;
  let lastTopMotionExplicit = false;
  let lastTopAudioMuted: boolean | null = null;
  // Whisper scalar caches
  let lastWhisperKind = 0; // 0 = hidden, 1 = notice, 2 = event
  let lastWhisperText = '';
  let lastWhisperTone = '';
  let lastWhisperHidden = true;
  let lastWhisperClassName = 'nc-whisper-bar';
  // Minimap & coord scalar caches
  let lastMinimapHidden: boolean | null = null;
  let lastRelicToastVictory = false;
  let lastMinimapCoordHasTelemetry: boolean | null = null;
  let lastMinimapCoordX = Number.NaN;
  let lastMinimapCoordY = Number.NaN;
  let lastMinimapCoordExploredPct: number | null = null;
  // Relic toast & onboarding coach scalar caches
  let lastRelicToastVisible = false;
  let lastRelicToastCategory = '';
  let lastRelicToastRawName = '';
  let lastRelicToastTotal = -1;
  let lastRelicToastUpside = '';
  let lastRelicToastDownside = '';
  let lastCoachVisible = false;
  let lastCoachMode = '';
  let lastCoachStepTag = '';
  let lastCoachRawText = '';
  let coachStripHidden = true;
  let coachStripOpacity = '';
  let coachStripPointerEvents = '';
  // Binding bar & battle action mirrors
  let lastBindingCleared = false;
  let bindingBarHidden = true;
  let bindingBarOpacity = '';
  let bindingBarPointerEvents = '';
  let battleActionsHidden = false;
  let skillPopoverHidden = true;
  let inspectedPartySlot: number | null = null;
  let lastPartyAffixPopoverKey = '';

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
    if (
      telemetry === lastFloorTelemetryRef &&
      floorTheme === lastFloorThemeRef &&
      lastFtMode !== -1 &&
      (lastFtMode === 0 || telemetry !== undefined || floorTheme !== undefined)
    ) {
      return;
    }

    let validTheme: FloorThemeView | undefined;
    let themeChipLabel = '';
    if (floorTheme !== undefined && typeof floorTheme.chipLabel === 'string' && floorTheme.chipLabel.length > 0) {
      if (floorTheme.chipLabel === lastFtRawThemeChipLabel && lastFtThemeChipLabel.length > 0) {
        validTheme = floorTheme;
        themeChipLabel = lastFtThemeChipLabel;
      } else {
        const trimmedChip = floorTheme.chipLabel.trim();
        if (trimmedChip.length > 0) {
          validTheme = floorTheme;
          themeChipLabel = trimmedChip;
        }
      }
    }

    if (!telemetry && !validTheme) {
      if (lastFtMode !== 0 || lastFloorTelemetryRef !== undefined || lastFloorThemeRef !== undefined) {
        lastFtMode = 0;
        lastFloorTelemetryRef = undefined;
        lastFloorThemeRef = undefined;
        resetFloorThemeChip();
        floorTelemetryEl.hidden = true;
        floorTelemetryEl.replaceChildren();
      }
      return;
    }

    const nextMode = (telemetry !== undefined ? 1 : 0) | (validTheme !== undefined ? 2 : 0);

    let themeTitle = '';
    let themeDetail = '';
    let themeTone: FloorThemeTone = 'neutral';
    let themeRuleId = '';
    let themeTidePhase = '';
    let themeTurn = 0;
    if (validTheme !== undefined) {
      themeRuleId = validTheme.ruleId ?? '';
      themeTurn = safeInt(validTheme.turn, 0);
      themeTone = Object.prototype.hasOwnProperty.call(FLOOR_THEME_TONE_CLASSES, validTheme.tone)
        ? validTheme.tone
        : 'neutral';
      themeTidePhase = validTheme.tidePhase ?? '';
      themeTitle =
        validTheme.title === lastFtRawThemeTitle ? lastFtThemeTitle : validTheme.title.trim();
      themeDetail =
        validTheme.detail === lastFtRawThemeDetail ? lastFtThemeDetail : validTheme.detail.trim();
    }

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
    const safeSecretRooms = rawSecretRooms !== undefined ? safeInt(rawSecretRooms, 0) : 0;
    const stairsStatus: FloorStairsStatus =
      telemetry?.stairsStatus === 'locked_boss' || telemetry?.stairsStatus === 'unlocked'
        ? telemetry.stairsStatus
        : 'undiscovered';
    const rawStairsLabel = telemetry?.stairsLabel;
    let safeStairsLabel: string;
    if (
      telemetry !== undefined &&
      rawStairsLabel === lastFtRawStairsLabel &&
      stairsStatus === lastFtStairsStatus &&
      (lastFtMode & 1) !== 0
    ) {
      safeStairsLabel = lastFtStairsLabel;
    } else {
      const fallbackStairsLabel =
        stairsStatus === 'unlocked'
          ? '石阶·已启'
          : stairsStatus === 'locked_boss'
            ? '石阶·镇守锁'
            : '石阶·未寻';
      const trimmedStairs = rawStairsLabel !== undefined ? rawStairsLabel.trim() : '';
      safeStairsLabel = trimmedStairs.length > 0 ? trimmedStairs : fallbackStairsLabel;
    }

    lastFloorTelemetryRef = telemetry;
    lastFloorThemeRef = floorTheme;

    const unchanged =
      nextMode === lastFtMode &&
      ((nextMode & 1) === 0 ||
        (safeExploredPct === lastFtExploredPct &&
          safeRoamers === lastFtRoamers &&
          safeRelics === lastFtRelics &&
          safeSanctuaries === lastFtSanctuaries &&
          safeVaults === lastFtVaults &&
          safeTraps === lastFtTraps &&
          safeAltars === lastFtAltars &&
          safeEliteTrials === lastFtEliteTrials &&
          safeSecretRooms === lastFtSecretRooms &&
          stairsStatus === lastFtStairsStatus &&
          safeStairsLabel === lastFtStairsLabel)) &&
      ((nextMode & 2) === 0 ||
        (themeRuleId === lastFtThemeRuleId &&
          themeTurn === lastFtThemeTurn &&
          themeChipLabel === lastFtThemeChipLabel &&
          themeTone === lastFtThemeTone &&
          themeTitle === lastFtThemeTitle &&
          themeDetail === lastFtThemeDetail &&
          themeTidePhase === lastFtThemeTidePhase));
    if (unchanged) {
      return;
    }

    lastFtMode = nextMode;
    lastFtExploredPct = safeExploredPct;
    lastFtRoamers = safeRoamers;
    lastFtRelics = safeRelics;
    lastFtSanctuaries = safeSanctuaries;
    lastFtVaults = safeVaults;
    lastFtTraps = safeTraps;
    lastFtAltars = safeAltars;
    lastFtEliteTrials = safeEliteTrials;
    lastFtSecretRooms = safeSecretRooms;
    lastFtStairsStatus = stairsStatus;
    lastFtRawStairsLabel = rawStairsLabel;
    lastFtStairsLabel = safeStairsLabel;
    lastFtThemeRuleId = themeRuleId;
    lastFtThemeTurn = themeTurn;
    lastFtRawThemeChipLabel = validTheme?.chipLabel ?? '';
    lastFtThemeChipLabel = themeChipLabel;
    lastFtThemeTone = themeTone;
    lastFtRawThemeTitle = validTheme?.title ?? '';
    lastFtThemeTitle = themeTitle;
    lastFtRawThemeDetail = validTheme?.detail ?? '';
    lastFtThemeDetail = themeDetail;
    lastFtThemeTidePhase = themeTidePhase;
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

  const bindingChanceWrap = createEl('div', 'nc-binding-chance');
  const bindingChanceLabel = createEl('span', undefined, '结契成功率');
  const bindingChanceVal = createEl('span', 'nc-binding-chance-value nc-num', '0%');
  bindingChanceWrap.appendChild(bindingChanceLabel);
  bindingChanceWrap.appendChild(bindingChanceVal);

  bindingTop.appendChild(bindingTargetWrap);
  bindingTop.appendChild(skillInspectBtn);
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

  interface SkillSlotCache {
    initialized: boolean;
    visible: boolean;
    skillId: string;
    keyHint: string | undefined;
    name: string | undefined;
    activeAllyElement: ElementId | null;
    multiFoe: boolean;
    rowTarget: string | undefined;
    costTag: string | null | undefined;
    castable: boolean | undefined;
    skillIndex: number | undefined;
    description: string | undefined;
    blockedReason: string | undefined;
    hasImpact: boolean;
    impactTarget: string;
    impactMatchup: string;
    impactEffect: string;
    hasFallback: boolean;
    btnHidden: boolean;
    btnDisabled: boolean;
  }

  const createSkillSlotCache = (initiallyHidden: boolean): SkillSlotCache => ({
    initialized: false,
    visible: !initiallyHidden,
    skillId: '',
    keyHint: undefined,
    name: undefined,
    activeAllyElement: null,
    multiFoe: false,
    rowTarget: undefined,
    costTag: undefined,
    castable: undefined,
    skillIndex: undefined,
    description: undefined,
    blockedReason: undefined,
    hasImpact: false,
    impactTarget: '',
    impactMatchup: '',
    impactEffect: '',
    hasFallback: false,
    btnHidden: initiallyHidden,
    btnDisabled: false,
  });

  const skillSlotRefs = [skillSlot0, skillSlot1, skillSlot2] as const;
  const skillSlotCaches = [
    createSkillSlotCache(false),
    createSkillSlotCache(false),
    createSkillSlotCache(true),
  ] as const;
  let currentActiveSkills: readonly (SkillSlotView | null | undefined)[] = [];
  let currentActiveAllyElement: ElementId | null = null;
  let currentBattleLivingFoeCount = 0;
  let inspectedSkillSlot: number | null = null;
  let inspectedSkillPinned = false;
  let lastHighlightedSkillSlot: number | null = null;
  let lastSkillInspectBtnVisible = false;
  let lastSkillInspectBtnActive = false;
  let lastSkillPopoverKey = '';
  // Binding target / header / codex / meta / factors / actions scalar caches
  let hasBattleTarget = false;
  let lastTargetSelName: string | null | undefined = undefined;
  let lastTargetSelRow: string | null | undefined = undefined;
  let lastTargetInstId = '';
  let lastTargetName = '';
  let lastCodexMatchIdx = -1;
  let lastCodexBoundCount = -2;
  let lastCodexTargetName = '';
  let lastMetaInit = false;
  let lastMetaHidden = true;
  let lastMetaText = '';
  let lastMetaClassName = 'nc-binding-target-meta nc-num';
  let lastMetaTargetName = '';
  let lastMetaElLabel = '';
  let lastMetaRow: string | undefined = undefined;
  let lastMetaFrontCleared = false;
  let lastMetaBackSnipeKeys = '';
  let lastMetaShield: number | undefined = undefined;
  let lastMetaHp: number | undefined = undefined;
  let lastMetaMaxHp: number | undefined = undefined;
  let lastHdrTargetName: string | null = null;
  let lastHdrTurn = -1;
  let lastHdrEnrage = -1;
  let lastHdrEnrageHidden = true;
  let lastHdrAttemptsRem: number | undefined = undefined;
  let lastHdrMaxAttempts: number | undefined = undefined;
  let lastHdrAttemptsInit = false;
  let lastHdrChance = -1;
  let lastBindingFillRatio = 0;
  let lastBindingFactorsCompact = false;
  let lastFactorBaseVal: number | null | undefined = undefined;
  let lastFactorBaseCompact = false;
  let lastFactorBaseHidden = true;
  let lastFactorWeakInit = false;
  let lastFactorWeakBonus = 0;
  let lastFactorWeakCompact = false;
  let lastFactorClanInit = false;
  let lastFactorClanCount = 0;
  let lastFactorClanBonus = 0;
  let lastFactorClanCompact = false;
  let lastFactorHostInit = false;
  let lastFactorHostPenalty = 0;
  let lastFactorHostCompact = false;
  let lastFactorHostDetailed = false;
  let lastFactorHostEff: number | null = null;
  let lastFactorHostFloor: number | null = null;
  let lastFactorHostTarget: number | null = null;
  let lastFactorBonusActive = false;
  let lastFactorBonusPct = 0;
  let lastFactorBonusCompact = false;
  let lastFactorBonusDetailsRef: readonly string[] | undefined = undefined;
  let lastFactorBonusDetails: string[] = [];
  let lastCondInit = false;
  let lastCondRawLabel: string | null | undefined = undefined;
  let lastCondRawProgress: string | null | undefined = undefined;
  let lastCondMet = false;
  let lastCondAllyAlive = false;
  let lastCondAttemptsExhausted = false;
  let lastCondHasLabel = false;
  let lastCondHasProgress = false;
  let lastCondText = '';
  let lastCondHidden = true;
  let lastCondClassName = 'nc-condition-pill';
  let lastPactHintInit = false;
  let lastPactHintSuppress = false;
  let lastPactHintRaw: string | null | undefined = undefined;
  let lastPactHintInteractive = false;
  let lastPactHintPartyFull = false;
  let lastPactHintCanPact = false;
  let lastPactHintVisible = false;
  let lastTargetBtnVisible = false;
  let lastTargetBtnLabel = '';
  let lastTargetBtnRowTag = '';
  let targetBtnTitleSet = false;
  let lastBattleActionsDense = false;
  let lastPactBtnInit = false;
  let lastPactBtnCanPact = false;
  let lastPactBtnExhausted = false;
  let lastPactBtnAllyAlive = false;
  let lastPactBtnCondMet = false;
  let lastPactBtnTargetDiffers = false;
  let lastPactBtnDense = false;
  let lastPactBtnPartyFull = false;
  let lastPactBtnChance = -1;
  let lastPactBtnTargetName = '';
  let lastPactBtnCondLabel = '';
  let pactBtnDisabled = false;
  let lastFleeBtnInit = false;
  let lastFleeBtnCanFlee = false;
  let lastFleeBtnShowTargetCycle = false;
  let lastFleeBtnDelta = -1;
  let lastFleeBtnElite = false;
  let lastFleeBtnBoss = false;
  let lastActionHintVisible = false;
  let lastActionHintCanFlee = false;
  let lastActionHintDelta = -1;
  let lastActionHintBoss = false;
  let lastActionHintElite = false;
  let lastActionHintPartyFull = false;
  let lastActionHintCanPact = false;
  let lastCoachPulseMask = 0;

  function hasInspectableActiveSkill(): boolean {
    const limit = Math.min(currentActiveSkills.length, skillSlotRefs.length);
    for (let i = 0; i < limit; i += 1) {
      if (currentActiveSkills[i] != null) {
        return true;
      }
    }
    return false;
  }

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
    const nextVisible = !bindingBarHidden && !battleActionsHidden && hasInspectableActiveSkill();
    if (nextVisible !== lastSkillInspectBtnVisible) {
      lastSkillInspectBtnVisible = nextVisible;
      skillInspectBtn.hidden = !nextVisible;
    }
    const nextActive = nextVisible && !skillPopoverHidden && inspectedSkillSlot !== null;
    if (nextActive !== lastSkillInspectBtnActive) {
      lastSkillInspectBtnActive = nextActive;
      skillInspectBtn.classList.toggle('nc-btn--active', nextActive);
      skillInspectBtn.setAttribute('aria-expanded', nextActive ? 'true' : 'false');
    }
  }

  function closeSkillPopover(): void {
    inspectedSkillSlot = null;
    inspectedSkillPinned = false;
    syncInspectedSkillHighlight(null);
    if (!skillPopoverHidden || lastSkillPopoverKey !== '') {
      lastSkillPopoverKey = '';
      skillPopoverHidden = true;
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
    if (bindingBarHidden || battleActionsHidden || inspectedSkillSlot === null) {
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
    const nextPopKey =
      `${sk.id}|${sk.keyHint}|${sk.name}|${skillEl ?? ''}|${isCrossEl ? 1 : 0}|${currentActiveAllyElement ?? ''}|${sk.rowTarget ?? ''}|${sk.costTag ?? ''}|${sk.castable === false ? 0 : 1}|${sk.blockedReason ?? ''}|${sk.description ?? ''}|${currentBattleLivingFoeCount >= 2 ? 2 : 1}|${inspectableCount > 1 ? 1 : 0}|` +
      `${impact?.targetSummary ?? ''}|${impact?.matchupTag ?? ''}|${impact?.matchupTone ?? ''}|${impact?.effectSummary ?? ''}`;
    if (lastSkillPopoverKey !== nextPopKey) {
      lastSkillPopoverKey = nextPopKey;
      skillPopTitle.textContent = `[${sk.keyHint}] ${sk.name}`;
      skillPopBadges.replaceChildren();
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
    if (skillPopoverHidden) {
      skillPopoverHidden = false;
      skillPopover.hidden = false;
      root.classList.add('nc-hud--skill-open');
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
    if (!unit || unit.affixes.length === 0) {
      closePartyAffixPopover();
      return;
    }
    const isFainted = safeInt(unit.hp, 0) <= 0;
    const nextPopKey =
      `${inspectedPartySlot}\u0000${unit.instanceId}\u0000${unit.name}\u0000${isFainted ? 1 : 0}\u0000` +
      unit.affixes.map((a) => `${a.id}:${a.polarity}:${a.name}:${a.summary}`).join('|');
    if (lastPartyAffixPopoverKey !== nextPopKey) {
      lastPartyAffixPopoverKey = nextPopKey;
      partyAffixPopTitle.textContent = isFainted ? `${unit.name} · 已退场` : unit.name;
      partyAffixPopCount.textContent = `共 ${unit.affixes.length} 条词条`;
      const rows: HTMLDivElement[] = [];
      for (let i = 0; i < unit.affixes.length; i += 1) {
        const a = unit.affixes[i]!;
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
      relicPopoverHidden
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
      ? `relic:${relic.id}|${relicRenderVersion}`
      : synergy
        ? `synergy:${synergy.tag}|${synergyRenderVersion}`
        : showDownside
          ? `downside:${lastRelicDownsideKey}`
          : '';
    if (
      nextContentKey !== '' &&
      nextContentKey === lastRenderedRelicPopoverContentKey &&
      !relicPopoverHidden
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
      if (inspectedSkillSlot !== null) {
        closeSkillPopover();
      }
      if (inspectedPartySlot !== null) {
        closePartyAffixPopover();
      }
      relicPopoverHidden = false;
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
      if (inspectedSkillSlot !== null) {
        closeSkillPopover();
      }
      if (inspectedPartySlot !== null) {
        closePartyAffixPopover();
      }
      relicPopoverHidden = false;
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
      if (inspectedSkillSlot !== null) {
        closeSkillPopover();
      }
      if (inspectedPartySlot !== null) {
        closePartyAffixPopover();
      }
      relicPopoverHidden = false;
      relicPopover.hidden = false;
      root.classList.add('nc-hud--relic-open');
      lastRenderedRelicPopoverId = null;
      lastRenderedSynergyPopoverTag = null;
      lastRenderedDownsideLedger = true;
      lastRenderedRelicPopoverContentKey = nextContentKey;
      return;
    }

    popUpsideRow.hidden = false;
    relicPopoverHidden = true;
    relicPopover.hidden = true;
    root.classList.remove('nc-hud--relic-open');
    lastRenderedRelicPopoverId = null;
    lastRenderedSynergyPopoverTag = null;
    lastRenderedDownsideLedger = false;
    lastRenderedRelicPopoverContentKey = '';
  }

  function relicsMatchCache(relics: readonly RelicView[], dpr: number): boolean {
    if (!hasRenderedRelics || dpr !== lastRelicsDpr || relics.length !== lastRelicsSnap.length) {
      return false;
    }
    for (let i = 0; i < relics.length; i += 1) {
      const r = relics[i]!;
      const s = lastRelicsSnap[i]!;
      if (
        r.id !== s.id ||
        r.category !== s.category ||
        r.charges !== s.charges ||
        r.active !== s.active ||
        r.name !== s.name ||
        r.upside !== s.upside ||
        r.downside !== s.downside
      ) {
        return false;
      }
      const tags = r.synergyTags;
      const tagLen = Array.isArray(tags) ? tags.length : 0;
      if (tagLen !== s.tags.length) {
        return false;
      }
      for (let j = 0; j < tagLen; j += 1) {
        const t = tags![j];
        const st = s.tags[j]!;
        if ((t?.tag ?? '') !== st.tag || (t?.label ?? '') !== st.label) {
          return false;
        }
      }
    }
    return true;
  }

  function storeRelicsCache(relics: readonly RelicView[], dpr: number): void {
    lastRelicsDpr = dpr;
    const snap: RelicSnap[] = [];
    for (let i = 0; i < relics.length; i += 1) {
      const r = relics[i]!;
      const tags: Array<{ readonly tag: string; readonly label: string }> = [];
      if (Array.isArray(r.synergyTags)) {
        for (let j = 0; j < r.synergyTags.length; j += 1) {
          const t = r.synergyTags[j];
          tags.push({ tag: t?.tag ?? '', label: t?.label ?? '' });
        }
      }
      snap.push({
        id: r.id,
        category: r.category,
        charges: r.charges,
        active: r.active,
        name: r.name,
        upside: r.upside,
        downside: r.downside,
        tags,
      });
    }
    lastRelicsSnap = snap;
  }

  const SYNERGY_OVERFLOW_PAD_RIGHT_PX = 20;

  function cancelPendingSynergyOverflowRaf(): void {
    if (pendingSynergyOverflowRafId !== null) {
      if (typeof window !== 'undefined' && typeof window.cancelAnimationFrame === 'function') {
        window.cancelAnimationFrame(pendingSynergyOverflowRafId);
      }
      pendingSynergyOverflowRafId = null;
    }
  }

  function syncSynergyStripOverflow(): void {
    if (destroyed) {
      return;
    }
    cancelPendingSynergyOverflowRaf();
    if (currentActiveSynergies.length === 0 || synergyStrip.hidden) {
      if (lastSynergyStripOverflow) {
        lastSynergyStripOverflow = false;
        synergyStrip.classList.toggle('nc-synergy-strip--overflow', false);
      }
      return;
    }
    let hasRightOverflow: boolean | null = null;
    // Prefer direct child-to-container rect geometry when available in real browsers:
    // `lastPill.right - strip.right` is immune to Chromium vs Firefox/Safari `scrollWidth`
    // differences with `.nc-synergy-strip--overflow { padding-right: 20px }`, avoiding both
    // the 20px stuck-overflow band and Firefox/Safari early-clear drift.
    const lastPill = synergyStrip.lastElementChild;
    if (
      lastPill != null &&
      typeof synergyStrip.getBoundingClientRect === 'function' &&
      typeof lastPill.getBoundingClientRect === 'function'
    ) {
      const stripRect = synergyStrip.getBoundingClientRect();
      const pillRect = lastPill.getBoundingClientRect();
      if (
        Number.isFinite(stripRect.right) &&
        Number.isFinite(stripRect.width) &&
        stripRect.width > 0 &&
        Number.isFinite(pillRect.right) &&
        Number.isFinite(pillRect.width) &&
        pillRect.width > 0
      ) {
        hasRightOverflow = pillRect.right - stripRect.right > 2;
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
      // Fallback for scrollWidth-only mocks without pill rects: discount active overflow padding.
      const activePadRight = lastSynergyStripOverflow ? SYNERGY_OVERFLOW_PAD_RIGHT_PX : 0;
      const effectiveScrollW = Math.max(0, scrollW - activePadRight);
      hasRightOverflow = isHeadlessUnmeasured
        ? currentActiveSynergies.length >= 5
        : effectiveScrollW - clientW - scrollL > 2;
    }
    if (lastSynergyStripOverflow !== hasRightOverflow) {
      lastSynergyStripOverflow = hasRightOverflow;
      synergyStrip.classList.toggle('nc-synergy-strip--overflow', hasRightOverflow);
    }
  }

  function scheduleSynergyStripOverflowSync(): void {
    if (destroyed) {
      return;
    }
    if (currentActiveSynergies.length === 0 || synergyStrip.hidden) {
      syncSynergyStripOverflow();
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
    if (pendingSynergyOverflowRafId !== null || pendingResizeRafId !== null) {
      return;
    }
    let completedSync = false;
    const rafId = window.requestAnimationFrame(() => {
      completedSync = true;
      pendingSynergyOverflowRafId = null;
      syncSynergyStripOverflow();
    });
    if (!completedSync) {
      pendingSynergyOverflowRafId = rafId;
    }
  }

  function renderRelicSynergies(synergies: readonly RelicSynergyBadgeView[] | undefined): void {
    // Zero-alloc single-pass check against cached active synergies
    let activeCount = 0;
    let allMatch = hasRenderedSynergies;
    if (Array.isArray(synergies) && synergies.length > 0) {
      for (let i = 0; i < synergies.length; i += 1) {
        const badge = synergies[i];
        if (badge !== undefined && badge !== null && (badge.tier === 1 || badge.tier === 2)) {
          if (allMatch) {
            const prev = lastSynergySnap[activeCount];
            if (
              prev === undefined ||
              badge.tag !== prev.tag ||
              badge.tier !== prev.tier ||
              safeInt(badge.count, 2) !== prev.count ||
              badge.label !== prev.label ||
              badge.pillLabel !== prev.pillLabel ||
              badge.tooltip !== prev.tooltip ||
              badge.activeBonusSummary !== prev.activeBonusSummary ||
              badge.nextBonusSummary !== prev.nextBonusSummary
            ) {
              allMatch = false;
            }
          }
          activeCount += 1;
        }
      }
    }
    if (allMatch && activeCount === lastSynergySnap.length) {
      return;
    }

    hasRenderedSynergies = true;
    let active: readonly RelicSynergyBadgeView[] = EMPTY_SYNERGIES;
    const nextSnap: SynergySnap[] = [];
    if (activeCount > 0 && Array.isArray(synergies)) {
      const mutableActive: RelicSynergyBadgeView[] = [];
      for (let i = 0; i < synergies.length; i += 1) {
        const badge = synergies[i];
        if (badge !== undefined && badge !== null && (badge.tier === 1 || badge.tier === 2)) {
          mutableActive.push(badge);
          nextSnap.push({
            tag: badge.tag,
            tier: badge.tier,
            count: safeInt(badge.count, 2),
            label: badge.label,
            pillLabel: badge.pillLabel,
            tooltip: badge.tooltip,
            activeBonusSummary: badge.activeBonusSummary,
            nextBonusSummary: badge.nextBonusSummary,
          });
        }
      }
      active = mutableActive;
    }
    lastSynergySnap = nextSnap;
    currentActiveSynergies = active;
    synergyRenderVersion += 1;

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
      if (!synergyStripHidden) {
        synergyStripHidden = true;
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

    if (synergyStripHidden) {
      synergyStripHidden = false;
      synergyStrip.hidden = false;
    }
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
    scheduleSynergyStripOverflowSync();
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

    if (relicsMatchCache(relics, dpr)) {
      if (
        pinnedRelicId !== null ||
        hoveredRelicId !== null ||
        pinnedSynergyTag !== null ||
        hoveredSynergyTag !== null ||
        pinnedDownsideLedger ||
        hoveredDownsideLedger ||
        !relicPopoverHidden
      ) {
        syncRelicPopover();
      }
      return;
    }

    if (pinnedRelicId && !relics.some((r) => r.id === pinnedRelicId)) {
      pinnedRelicId = null;
    }
    if (hoveredRelicId && !relics.some((r) => r.id === hoveredRelicId)) {
      hoveredRelicId = null;
    }

    hasRenderedRelics = true;
    relicRenderVersion += 1;
    storeRelicsCache(relics, dpr);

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
      if (
        lastBindingCleared &&
        bindingBarHidden &&
        inspectedSkillSlot === null &&
        skillPopoverHidden
      ) {
        return;
      }
      if (!bindingBarHidden) {
        bindingBarHidden = true;
        bindingBar.hidden = true;
      }
      currentActiveSkills = EMPTY_SKILLS;
      currentActiveAllyElement = null;
      currentBattleLivingFoeCount = 0;
      hasBattleTarget = false;
      lastHdrTargetName = null;
      lastHdrTurn = -1;
      lastHdrEnrage = -1;
      lastHdrAttemptsInit = false;
      lastHdrChance = -1;
      lastCondInit = false;
      if (lastCodexBoundCount !== -2) {
        lastCodexBoundCount = -2;
        lastCodexTargetName = '';
        bindingCodexPill.hidden = true;
        bindingCodexPill.textContent = '';
        bindingCodexPill.title = '';
        bindingCodexPill.removeAttribute('aria-label');
        bindingCodexPill.className = 'nc-binding-codex-pill';
      }
      if (lastMetaInit) {
        lastMetaInit = false;
        lastMetaHidden = true;
        lastMetaText = '';
        lastMetaClassName = 'nc-binding-target-meta nc-num';
        bindingTargetMeta.hidden = true;
        bindingTargetMeta.textContent = '';
        bindingTargetMeta.title = '';
        bindingTargetMeta.removeAttribute('aria-label');
        bindingTargetMeta.className = 'nc-binding-target-meta nc-num';
      }
      if (lastPactHintVisible || lastPactHintInit) {
        lastPactHintInit = false;
        if (lastPactHintVisible) {
          lastPactHintVisible = false;
          pactHintStrip.hidden = true;
          pactHintStrip.textContent = '';
          pactHintStrip.title = '';
          pactHintStrip.removeAttribute('aria-label');
          delete pactHintStrip.dataset.shiftPactTag;
          pactHintStrip.className = 'nc-pact-hint-strip nc-num';
        }
      }
      if (lastBindingFillRatio !== 0) {
        lastBindingFillRatio = 0;
        bindingFill.style.transform = 'scaleX(0)';
      }
      if (lastBindingFactorsCompact) {
        lastBindingFactorsCompact = false;
        bindingFactors.classList.remove('nc-binding-factors--compact');
      }
      if (lastFactorBonusActive) {
        lastFactorBonusActive = false;
        lastFactorBonusPct = 0;
        lastFactorBonusDetailsRef = undefined;
        lastFactorBonusDetails = [];
        factorBonusChip.hidden = true;
        factorBonusChip.textContent = '';
        factorBonusChip.title = '';
        factorBonusChip.removeAttribute('aria-label');
        factorBonusChip.className = 'nc-factor-chip nc-num';
      }
      skillSlotCaches[0].initialized = false;
      skillSlotCaches[1].initialized = false;
      skillSlotCaches[2].initialized = false;
      lastPactBtnInit = false;
      lastFleeBtnInit = false;
      if (lastTargetBtnVisible) {
        lastTargetBtnVisible = false;
        targetBtn.hidden = true;
      }
      if (lastBattleActionsDense) {
        lastBattleActionsDense = false;
        battleActions.classList.remove('nc-battle-actions--dense');
      }
      if (lastActionHintVisible) {
        lastActionHintVisible = false;
        battleActionHint.hidden = true;
        battleActionHint.title = '';
      }
      closeSkillPopover();
      lastBindingCleared = true;
      return;
    }
    lastBindingCleared = false;

    const targetChanged =
      hasBattleTarget &&
      (lastTargetSelName !== battle.selectedTargetName ||
        lastTargetSelRow !== battle.selectedTargetRow ||
        lastTargetInstId !== binding.targetInstanceId ||
        lastTargetName !== binding.targetName);
    hasBattleTarget = true;
    lastTargetSelName = battle.selectedTargetName;
    lastTargetSelRow = battle.selectedTargetRow;
    lastTargetInstId = binding.targetInstanceId;
    lastTargetName = binding.targetName;

    if (bindingBarHidden) {
      bindingBarHidden = false;
      bindingBar.hidden = false;
    }
    const foesList = Array.isArray(battle.foes) ? battle.foes : EMPTY_UNITS;
    const alliesList = Array.isArray(battle.allies) ? battle.allies : EMPTY_UNITS;
    const activeSkillsList = Array.isArray(battle.activeSkills) ? battle.activeSkills : null;
    currentActiveSkills = activeSkillsList ?? EMPTY_SKILLS;

    // Single zero-alloc pass over foesList for living count, front-cleared check, fallback foe & target speciesId
    const rawTargetSpeciesId = typeof binding.targetSpeciesId === 'string' ? binding.targetSpeciesId : '';
    let resolvedTargetSpeciesId =
      rawTargetSpeciesId.length > 0
        ? rawTargetSpeciesId.charCodeAt(0) <= 32 ||
          rawTargetSpeciesId.charCodeAt(rawTargetSpeciesId.length - 1) <= 32
          ? rawTargetSpeciesId.trim()
          : rawTargetSpeciesId
        : '';
    let scannedLivingFoeCount = 0;
    let hasLivingFrontFoe = false;
    let firstLivingFoe: UnitView | undefined;
    for (let i = 0; i < foesList.length; i += 1) {
      const foe = foesList[i];
      if (foe == null) {
        continue;
      }
      if (foe.hp > 0) {
        scannedLivingFoeCount += 1;
        if (firstLivingFoe === undefined) {
          firstLivingFoe = foe;
        }
        if (foe.row === 'front') {
          hasLivingFrontFoe = true;
        }
      }
      if (resolvedTargetSpeciesId.length === 0 && foe.instanceId === binding.targetInstanceId) {
        const foeSp = typeof foe.speciesId === 'string' ? foe.speciesId : '';
        if (foeSp.length > 0) {
          resolvedTargetSpeciesId =
            foeSp.charCodeAt(0) <= 32 || foeSp.charCodeAt(foeSp.length - 1) <= 32
              ? foeSp.trim()
              : foeSp;
        }
      }
    }
    const livingFoeCount = battle.livingFoeCount ?? scannedLivingFoeCount;
    currentBattleLivingFoeCount = livingFoeCount;

    // Compact in-battle target Codex status pill (✦ 新种 / ✓ 已入谱), O(1) cached index + 0 string allocs
    let matchedCodexBoundCount = -1;
    const codexEntries = codex?.entries;
    if (resolvedTargetSpeciesId.length > 0 && Array.isArray(codexEntries)) {
      if (
        lastCodexMatchIdx >= 0 &&
        lastCodexMatchIdx < codexEntries.length &&
        codexEntries[lastCodexMatchIdx]?.speciesId === resolvedTargetSpeciesId
      ) {
        matchedCodexBoundCount = safeInt(codexEntries[lastCodexMatchIdx]!.boundCount, 0);
      } else {
        for (let i = 0; i < codexEntries.length; i += 1) {
          const entry = codexEntries[i];
          if (entry != null && entry.speciesId === resolvedTargetSpeciesId) {
            lastCodexMatchIdx = i;
            matchedCodexBoundCount = safeInt(entry.boundCount, 0);
            break;
          }
        }
      }
    }
    if (
      matchedCodexBoundCount !== lastCodexBoundCount ||
      (matchedCodexBoundCount >= 0 && binding.targetName !== lastCodexTargetName)
    ) {
      lastCodexBoundCount = matchedCodexBoundCount;
      lastCodexTargetName = matchedCodexBoundCount >= 0 ? binding.targetName : '';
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
    const frontCleared = scannedLivingFoeCount > 0 && !hasLivingFrontFoe;
    let backSnipeCount = 0;
    let firstBackSnipeKey = '';
    let backSnipeKeysLabel = '';
    if (metaRow === 'back' && !frontCleared && activeSkillsList !== null) {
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
    const safeMetaElLabel = getSafeElementLabel(metaEl);
    if (
      !lastMetaInit ||
      lastMetaTargetName !== binding.targetName ||
      lastMetaElLabel !== safeMetaElLabel ||
      lastMetaRow !== metaRow ||
      (metaRow === 'back' &&
        (lastMetaFrontCleared !== frontCleared || lastMetaBackSnipeKeys !== backSnipeKeysLabel)) ||
      lastMetaShield !== metaShield ||
      lastMetaHp !== metaHp ||
      lastMetaMaxHp !== metaMaxHp
    ) {
      lastMetaInit = true;
      lastMetaTargetName = binding.targetName;
      lastMetaElLabel = safeMetaElLabel;
      lastMetaRow = metaRow;
      lastMetaFrontCleared = frontCleared;
      lastMetaBackSnipeKeys = backSnipeKeysLabel;
      lastMetaShield = metaShield;
      lastMetaHp = metaHp;
      lastMetaMaxHp = metaMaxHp;

      const backSnipePhrase = hasBackSnipe ? `${backSnipeKeysLabel} 越排满伤` : '';
      const isPrimaryOnlyBackSnipe = backSnipeCount === 1 && firstBackSnipeKey === '[J]';
      let metaText = '';
      if (safeMetaElLabel.length > 0) {
        metaText = `${safeMetaElLabel}行`;
      }
      if (metaRow !== undefined) {
        const rowPart =
          metaRow === 'back'
            ? frontCleared
              ? '后100%'
              : hasBackSnipe
                ? isPrimaryOnlyBackSnipe
                  ? '后60%·越排满'
                  : `后60%·${backSnipePhrase}`
                : '后60%'
            : '前排';
        metaText = metaText.length > 0 ? `${metaText} · ${rowPart}` : rowPart;
      }
      if (metaShield !== undefined && metaShield > 0) {
        const shPart = `盾${metaShield}`;
        metaText = metaText.length > 0 ? `${metaText} · ${shPart}` : shPart;
      }
      if (metaText.length > 0) {
        if (lastMetaHidden) {
          lastMetaHidden = false;
          bindingTargetMeta.hidden = false;
        }
        if (lastMetaText !== metaText) {
          lastMetaText = metaText;
          bindingTargetMeta.textContent = metaText;
        }
        const nextMetaClass =
          metaRow === 'back'
            ? 'nc-binding-target-meta nc-binding-target-meta--back nc-num'
            : 'nc-binding-target-meta nc-num';
        if (lastMetaClassName !== nextMetaClass) {
          lastMetaClassName = nextMetaClass;
          bindingTargetMeta.className = nextMetaClass;
        }
        let fullMetaTip = binding.targetName;
        if (safeMetaElLabel.length > 0) fullMetaTip += ` · ${safeMetaElLabel}行`;
        if (metaRow !== undefined) {
          fullMetaTip +=
            metaRow === 'back'
              ? frontCleared
                ? ' · 后排（单攻60% / 群攻85% / 越排100% · 前排已清当前满伤100%）'
                : ' · 后排（单攻60% / 群攻85% / 越排100%）'
              : ' · 前排';
          if (metaRow === 'back' && !frontCleared && hasBackSnipe) {
            fullMetaTip += ` · ${backSnipePhrase}`;
          }
        }
        if (metaHp !== undefined && metaMaxHp !== undefined) {
          fullMetaTip += ` · 气血 ${metaHp}/${metaMaxHp}`;
        }
        if (metaShield !== undefined && metaShield > 0) {
          fullMetaTip += ` · 护盾 ${metaShield}`;
        }
        bindingTargetMeta.title = fullMetaTip;
        bindingTargetMeta.setAttribute('aria-label', fullMetaTip);
      } else {
        if (!lastMetaHidden) {
          lastMetaHidden = true;
          bindingTargetMeta.hidden = true;
        }
        if (lastMetaText !== '') {
          lastMetaText = '';
          bindingTargetMeta.textContent = '';
        }
        bindingTargetMeta.title = '';
        bindingTargetMeta.removeAttribute('aria-label');
        if (lastMetaClassName !== 'nc-binding-target-meta nc-num') {
          lastMetaClassName = 'nc-binding-target-meta nc-num';
          bindingTargetMeta.className = 'nc-binding-target-meta nc-num';
        }
      }
    }

    const safeBattleTurn = safeInt(battle.turn, 1);
    const enrageStacks = safeInt(battle.enemyEnrageStacks ?? binding.enrageStacks ?? 0, 0);
    const chance = clampPct(safeInt(binding.chancePct, 0));
    const attemptsRem = binding.attemptsRemaining;
    const maxAttempts = binding.maxAttempts;
    const safeAttRem =
      attemptsRem !== undefined && maxAttempts !== undefined ? safeInt(attemptsRem, 0) : undefined;
    const safeMaxAtt =
      attemptsRem !== undefined && maxAttempts !== undefined ? safeInt(maxAttempts, 1) : undefined;

    if (binding.targetName !== lastHdrTargetName) {
      lastHdrTargetName = binding.targetName;
      bindingTargetName.textContent = binding.targetName;
    }
    if (safeBattleTurn !== lastHdrTurn) {
      lastHdrTurn = safeBattleTurn;
      bindingTurnTag.textContent = `第 ${safeBattleTurn} 回合`;
    }
    if (enrageStacks !== lastHdrEnrage) {
      lastHdrEnrage = enrageStacks;
      if (enrageStacks > 0) {
        if (lastHdrEnrageHidden) {
          lastHdrEnrageHidden = false;
          bindingEnragePill.hidden = false;
        }
        bindingEnragePill.textContent = `▲ 激怒×${enrageStacks}`;
      } else if (!lastHdrEnrageHidden) {
        lastHdrEnrageHidden = true;
        bindingEnragePill.hidden = true;
      }
    }
    if (
      !lastHdrAttemptsInit ||
      safeAttRem !== lastHdrAttemptsRem ||
      safeMaxAtt !== lastHdrMaxAttempts
    ) {
      lastHdrAttemptsInit = true;
      lastHdrAttemptsRem = safeAttRem;
      lastHdrMaxAttempts = safeMaxAtt;
      bindingChanceLabel.textContent =
        safeAttRem !== undefined && safeMaxAtt !== undefined
          ? `结契率（余 ${safeAttRem}/${safeMaxAtt}）`
          : '结契成功率';
    }
    if (chance !== lastHdrChance) {
      lastHdrChance = chance;
      bindingChanceVal.textContent = `${chance}%`;
      bindingTrack.setAttribute('aria-valuenow', String(chance));
      const chanceRatio = formatScaleRatio(chance / 100);
      if (lastBindingFillRatio !== chanceRatio) {
        lastBindingFillRatio = chanceRatio;
        bindingFill.style.transform = `scaleX(${chanceRatio})`;
      }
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

    if (
      !lastCondInit ||
      lastCondRawLabel !== binding.bondConditionLabel ||
      lastCondRawProgress !== binding.bondConditionProgress ||
      lastCondMet !== binding.conditionMet ||
      lastCondAllyAlive !== activeAllyAlive ||
      lastCondAttemptsExhausted !== attemptsExhausted
    ) {
      lastCondInit = true;
      lastCondRawLabel = binding.bondConditionLabel;
      lastCondRawProgress = binding.bondConditionProgress;
      lastCondMet = binding.conditionMet;
      lastCondAllyAlive = activeAllyAlive;
      lastCondAttemptsExhausted = attemptsExhausted;

      const rawBondConditionLabel = binding.bondConditionLabel?.trim() ?? '';
      lastCondHasLabel = rawBondConditionLabel.length > 0;
      const progressText = binding.bondConditionProgress?.trim() ?? '';
      lastCondHasProgress = progressText.length > 0;
      const progressSuffix = lastCondHasProgress ? `（${progressText}）` : '';
      lastCondText = lastCondHasLabel
        ? binding.conditionMet
          ? activeAllyAlive || attemptsExhausted
            ? `✓ 条件达成：${binding.bondConditionLabel}${progressSuffix}`
            : `✓ 条件达成：${binding.bondConditionLabel}${progressSuffix}（需先换存活主战）`
          : `✕ 未满足：${binding.bondConditionLabel}${progressSuffix}`
        : '';

      if (lastCondHasLabel) {
        if (lastCondHidden) {
          lastCondHidden = false;
          conditionPill.hidden = false;
        }
        const nextCondClass = binding.conditionMet
          ? 'nc-condition-pill nc-condition-pill--met'
          : 'nc-condition-pill nc-condition-pill--unmet';
        if (lastCondClassName !== nextCondClass) {
          lastCondClassName = nextCondClass;
          conditionPill.className = nextCondClass;
        }
        conditionPill.textContent = lastCondText;
        conditionPill.title = lastCondText;
      } else if (!lastCondHidden) {
        lastCondHidden = true;
        conditionPill.hidden = true;
        conditionPill.textContent = '';
        conditionPill.title = '';
      }
    }
    const hasBondCondition = lastCondHasLabel;
    const hasBondProgress = lastCondHasProgress;
    const conditionText = lastCondText;

    const { breakdown } = binding;
    const bonusPct =
      breakdown.relicAffixBonusPct !== undefined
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
      breakdown.basePct !== undefined ? safeInt(breakdown.basePct, 0) : null;
    if (basePctVal !== lastFactorBaseVal || (basePctVal !== null && useCompactLabels !== lastFactorBaseCompact)) {
      lastFactorBaseVal = basePctVal;
      lastFactorBaseCompact = useCompactLabels;
      if (basePctVal !== null) {
        if (lastFactorBaseHidden) {
          lastFactorBaseHidden = false;
          factorBaseChip.hidden = false;
        }
        factorBaseChip.textContent = useCompactLabels
          ? `基础${basePctVal}%`
          : `基础 ${basePctVal}%`;
        const baseTip = `基础结契率 ${basePctVal}%`;
        factorBaseChip.title = baseTip;
        factorBaseChip.setAttribute('aria-label', baseTip);
      } else if (!lastFactorBaseHidden) {
        lastFactorBaseHidden = true;
        factorBaseChip.hidden = true;
        factorBaseChip.textContent = '';
        factorBaseChip.title = '';
        factorBaseChip.removeAttribute('aria-label');
      }
    }

    const weakBonus = safeSignedInt(breakdown.weaknessBonusPct, 0);
    const sameClanCount = safeInt(breakdown.sameClanCount, 0);
    const sameClanBonus = safeSignedInt(breakdown.sameClanBonusPct, 0);
    const hostilityPenalty = Math.abs(safeSignedInt(breakdown.hostilityPenaltyPct, 0));

    if (!lastFactorWeakInit || weakBonus !== lastFactorWeakBonus || useCompactLabels !== lastFactorWeakCompact) {
      lastFactorWeakInit = true;
      lastFactorWeakBonus = weakBonus;
      lastFactorWeakCompact = useCompactLabels;
      const weakSigned = weakBonus >= 0 ? `+${weakBonus}` : String(weakBonus);
      factorWeakText.textContent = useCompactLabels
        ? `▲弱${weakSigned}%`
        : `▲ 虚弱 ${weakSigned}%`;
      const weakTip = `目标虚弱结契加成（${weakSigned}%）`;
      factorWeakChip.title = weakTip;
      factorWeakChip.setAttribute('aria-label', weakTip);
    }

    if (
      !lastFactorClanInit ||
      sameClanCount !== lastFactorClanCount ||
      sameClanBonus !== lastFactorClanBonus ||
      useCompactLabels !== lastFactorClanCompact
    ) {
      lastFactorClanInit = true;
      lastFactorClanCount = sameClanCount;
      lastFactorClanBonus = sameClanBonus;
      lastFactorClanCompact = useCompactLabels;
      const clanSigned = sameClanBonus >= 0 ? `+${sameClanBonus}` : String(sameClanBonus);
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
    if (
      !lastFactorHostInit ||
      hostilityPenalty !== lastFactorHostPenalty ||
      useCompactLabels !== lastFactorHostCompact ||
      hasDetailedHostility !== lastFactorHostDetailed ||
      (hasDetailedHostility &&
        (safeEffectiveH !== lastFactorHostEff ||
          safeFloorH !== lastFactorHostFloor ||
          safeTargetH !== lastFactorHostTarget))
    ) {
      lastFactorHostInit = true;
      lastFactorHostPenalty = hostilityPenalty;
      lastFactorHostCompact = useCompactLabels;
      lastFactorHostDetailed = hasDetailedHostility;
      lastFactorHostEff = safeEffectiveH;
      lastFactorHostFloor = safeFloorH;
      lastFactorHostTarget = safeTargetH;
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

    const rawBonusDetails = (
      breakdown as typeof breakdown & { readonly relicAffixBonusDetails?: readonly string[] }
    ).relicAffixBonusDetails;
    if (!hasBonus) {
      if (lastFactorBonusActive) {
        lastFactorBonusActive = false;
        lastFactorBonusPct = 0;
        lastFactorBonusDetailsRef = undefined;
        lastFactorBonusDetails = [];
        factorBonusChip.hidden = true;
        factorBonusChip.className = 'nc-factor-chip nc-num';
        factorBonusChip.textContent = '';
        factorBonusChip.title = '';
        factorBonusChip.removeAttribute('aria-label');
      }
    } else {
      let detailsChanged = false;
      let validDetailIdx = 0;
      if (Array.isArray(rawBonusDetails)) {
        for (let i = 0; i < rawBonusDetails.length; i += 1) {
          const entry = rawBonusDetails[i];
          if (typeof entry !== 'string' || !hasNonWhitespaceChar(entry)) {
            continue;
          }
          if (
            validDetailIdx >= lastFactorBonusDetails.length ||
            entry !== lastFactorBonusDetails[validDetailIdx]
          ) {
            detailsChanged = true;
            break;
          }
          validDetailIdx += 1;
        }
      }
      if (!detailsChanged && validDetailIdx !== lastFactorBonusDetails.length) {
        detailsChanged = true;
      }
      if (
        !lastFactorBonusActive ||
        bonusPct !== lastFactorBonusPct ||
        useCompactLabels !== lastFactorBonusCompact ||
        detailsChanged
      ) {
        lastFactorBonusActive = true;
        lastFactorBonusPct = bonusPct;
        lastFactorBonusCompact = useCompactLabels;
        lastFactorBonusDetailsRef = rawBonusDetails;
        const cleanedDetails: string[] = [];
        let detailsJoined = '';
        if (Array.isArray(rawBonusDetails)) {
          for (let i = 0; i < rawBonusDetails.length; i += 1) {
            const entry = rawBonusDetails[i];
            if (typeof entry === 'string') {
              const trimmed = entry.trim();
              if (trimmed.length > 0) {
                cleanedDetails.push(entry);
                detailsJoined =
                  detailsJoined.length === 0 ? trimmed : `${detailsJoined}、${trimmed}`;
              }
            }
          }
        }
        lastFactorBonusDetails = cleanedDetails;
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
          detailsJoined.length > 0
            ? `遗物与当前主战词条净结契修正（${signedBonusPct}%）：${detailsJoined}`
            : `遗物与当前主战词条净结契修正（${signedBonusPct}%）`;
        factorBonusChip.title = bonusTip;
        factorBonusChip.setAttribute('aria-label', bonusTip);
      }
    }

    const hasInteractiveActions =
      handlers?.onUseSkill !== undefined || handlers?.onAttemptPact !== undefined;
    const canPact = activeAllyAlive && binding.conditionMet && !attemptsExhausted;
    const isPartyFull = validAllyCount >= 3;

    if (
      !lastPactHintInit ||
      lastPactHintSuppress !== suppressPactHint ||
      lastPactHintRaw !== binding.pactSetupHint ||
      lastPactHintInteractive !== hasInteractiveActions ||
      lastPactHintPartyFull !== isPartyFull ||
      lastPactHintCanPact !== canPact
    ) {
      lastPactHintInit = true;
      lastPactHintSuppress = suppressPactHint;
      lastPactHintRaw = binding.pactSetupHint;
      lastPactHintInteractive = hasInteractiveActions;
      lastPactHintPartyFull = isPartyFull;
      lastPactHintCanPact = canPact;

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

      if (effectivePactHint.length > 0) {
        const hasCaution = effectivePactHint.includes('遭克慎入');
        lastPactHintVisible = true;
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
      } else if (lastPactHintVisible) {
        lastPactHintVisible = false;
        pactHintStrip.hidden = true;
        pactHintStrip.className = 'nc-pact-hint-strip nc-num';
        pactHintStrip.textContent = '';
        pactHintStrip.title = '';
        pactHintStrip.removeAttribute('aria-label');
        delete pactHintStrip.dataset.shiftPactTag;
      }
    }

    const wantBattleActionsHidden = !hasInteractiveActions;
    if (battleActionsHidden !== wantBattleActionsHidden) {
      battleActionsHidden = wantBattleActionsHidden;
      battleActions.hidden = wantBattleActionsHidden;
    }
    if (hasInteractiveActions) {
      const hasExplicitSkills = activeSkillsList !== null;
      const isMultiFoe = livingFoeCount >= 2;
      let visibleSkillCount = 0;
      for (let i = 0; i < skillSlotRefs.length; i++) {
        const slot = skillSlotRefs[i];
        const cache = skillSlotCaches[i];
        if (!slot || !cache) continue;
        const { wrap, btn } = slot;
        const sk = activeSkillsList !== null ? activeSkillsList[i] : undefined;
        const fallback = hasExplicitSkills ? undefined : DEFAULT_SKILL_FALLBACKS[i];
        if (!sk && !fallback) {
          if (!cache.initialized || cache.visible) {
            cache.initialized = true;
            cache.visible = false;
            cache.btnHidden = true;
            cache.btnDisabled = true;
            wrap.hidden = true;
            wrap.classList.remove('nc-skill-slot--disabled');
            wrap.title = '';
            btn.hidden = true;
            btn.disabled = true;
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
        const impact = sk?.impactPreview;
        const hasImpact = impact !== undefined;
        const impactTarget = impact?.targetSummary ?? '';
        const impactMatchup = impact?.matchupTag ?? '';
        const impactEffect = impact?.effectSummary ?? '';
        const nextSkillId = sk?.id ?? '';
        const hasFallback = sk === undefined && fallback !== undefined;
        if (
          cache.initialized &&
          cache.visible &&
          cache.hasFallback === hasFallback &&
          cache.skillId === nextSkillId &&
          cache.keyHint === sk?.keyHint &&
          cache.name === sk?.name &&
          cache.activeAllyElement === activeAllyElement &&
          cache.multiFoe === isMultiFoe &&
          cache.rowTarget === sk?.rowTarget &&
          cache.costTag === sk?.costTag &&
          cache.castable === sk?.castable &&
          cache.skillIndex === sk?.skillIndex &&
          cache.description === sk?.description &&
          cache.blockedReason === sk?.blockedReason &&
          cache.hasImpact === hasImpact &&
          cache.impactTarget === impactTarget &&
          cache.impactMatchup === impactMatchup &&
          cache.impactEffect === impactEffect
        ) {
          continue;
        }

        cache.initialized = true;
        cache.visible = true;
        cache.hasFallback = hasFallback;
        cache.skillId = nextSkillId;
        cache.keyHint = sk?.keyHint;
        cache.name = sk?.name;
        cache.activeAllyElement = activeAllyElement;
        cache.multiFoe = isMultiFoe;
        cache.rowTarget = sk?.rowTarget;
        cache.costTag = sk?.costTag;
        cache.castable = sk?.castable;
        cache.skillIndex = sk?.skillIndex;
        cache.description = sk?.description;
        cache.blockedReason = sk?.blockedReason;
        cache.hasImpact = hasImpact;
        cache.impactTarget = impactTarget;
        cache.impactMatchup = impactMatchup;
        cache.impactEffect = impactEffect;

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
        const backSuffix = sk?.rowTarget === 'back' && isMultiFoe ? '·后' : '';
        const costSuffix =
          sk?.costTag !== undefined && sk.costTag !== null && sk.costTag.length > 0
            ? `·${sk.costTag}`
            : '';
        const blocked = sk?.castable === false;
        const skillDesc = sk?.description?.trim() ?? '';
        const blockedMsg = sk?.blockedReason?.trim() ?? '';
        const rowTarget = sk?.rowTarget ?? '';
        const skillIndexStr = String(sk?.skillIndex ?? i);

        cache.btnHidden = false;
        cache.btnDisabled = blocked;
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
        wrap.classList.toggle('nc-skill-slot--disabled', blocked);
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
        btn.setAttribute('aria-description', tipText);
        wrap.title = blocked ? tipText : '';
        btn.dataset.skillIndex = skillIndexStr;
      }

      const showTargetCycle = handlers?.onCycleTarget !== undefined && isMultiFoe;
      if (showTargetCycle) {
        const targetLabel = battle.selectedTargetName ?? firstLivingFoe?.name ?? '目标';
        const rowTag = (battle.selectedTargetRow ?? firstLivingFoe?.row) === 'back' ? '·后' : '·前';
        if (
          !lastTargetBtnVisible ||
          lastTargetBtnLabel !== targetLabel ||
          lastTargetBtnRowTag !== rowTag
        ) {
          if (!lastTargetBtnVisible) {
            lastTargetBtnVisible = true;
            targetBtn.hidden = false;
          }
          lastTargetBtnLabel = targetLabel;
          lastTargetBtnRowTag = rowTag;
          targetBtn.textContent = `[Tab] ◎${targetLabel}${rowTag}`;
          if (!targetBtnTitleSet) {
            targetBtnTitleSet = true;
            targetBtn.title = '按 [Tab] 或 [Q] 切换攻击与结契目标（后排目标单攻受 60%、群攻受 85%、越排技受 100% 伤害；[P] 对当前选中目标结契）';
          }
        }
      } else if (lastTargetBtnVisible) {
        lastTargetBtnVisible = false;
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
      const densePactLabel = visibleSkillCount >= 3;
      const condLabelForTip = binding.bondConditionLabel ?? '';
      if (
        !lastPactBtnInit ||
        lastPactBtnCanPact !== canPact ||
        lastPactBtnExhausted !== attemptsExhausted ||
        lastPactBtnAllyAlive !== activeAllyAlive ||
        lastPactBtnCondMet !== binding.conditionMet ||
        lastPactBtnTargetDiffers !== targetDiffersFromPact ||
        lastPactBtnDense !== densePactLabel ||
        lastPactBtnPartyFull !== isPartyFull ||
        lastPactBtnChance !== chance ||
        lastPactBtnTargetName !== binding.targetName ||
        lastPactBtnCondLabel !== condLabelForTip
      ) {
        const prevCanPact = lastPactBtnCanPact;
        const wasInit = lastPactBtnInit;
        lastPactBtnInit = true;
        lastPactBtnCanPact = canPact;
        lastPactBtnExhausted = attemptsExhausted;
        lastPactBtnAllyAlive = activeAllyAlive;
        lastPactBtnCondMet = binding.conditionMet;
        lastPactBtnTargetDiffers = targetDiffersFromPact;
        lastPactBtnDense = densePactLabel;
        lastPactBtnPartyFull = isPartyFull;
        lastPactBtnChance = chance;
        lastPactBtnTargetName = binding.targetName;
        lastPactBtnCondLabel = condLabelForTip;

        const wantDisabled = !canPact;
        if (!wasInit || pactBtnDisabled !== wantDisabled) {
          pactBtnDisabled = wantDisabled;
          pactBtn.disabled = wantDisabled;
        }
        if (!wasInit || prevCanPact !== canPact) {
          pactSlot.classList.toggle('nc-pact-slot--disabled', wantDisabled);
        }
        const lockSuffix = !binding.conditionMet ? ' ✕' : '';
        pactBtn.textContent = attemptsExhausted
          ? '[P] 结契次数耗尽'
          : !activeAllyAlive
            ? '[P] 需先换阵'
            : targetDiffersFromPact
              ? densePactLabel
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
          if (!wasInit || !prevCanPact) {
            pactSlot.title = '';
            pactSlot.removeAttribute('aria-label');
            delete pactBtn.dataset.pactLockReason;
          }
        } else {
          pactSlot.title = pactTooltip;
          pactSlot.setAttribute('aria-label', pactTooltip);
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
      if (
        !lastFleeBtnInit ||
        lastFleeBtnCanFlee !== canFlee ||
        lastFleeBtnShowTargetCycle !== showTargetCycle ||
        lastFleeBtnDelta !== fleeDelta ||
        lastFleeBtnElite !== isEliteTrial ||
        lastFleeBtnBoss !== isBossBattle
      ) {
        lastFleeBtnInit = true;
        lastFleeBtnCanFlee = canFlee;
        lastFleeBtnShowTargetCycle = showTargetCycle;
        lastFleeBtnDelta = fleeDelta;
        lastFleeBtnElite = isEliteTrial;
        lastFleeBtnBoss = isBossBattle;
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

      if (lastActionHintVisible) {
        lastActionHintVisible = false;
        battleActionHint.hidden = true;
        battleActionHint.title = '';
      }
    } else if (battle.canFlee !== undefined) {
      const fleeDelta = safeInt(battle.fleeHostilityDelta ?? 10, 0);
      const isBossBattle = battle.isBoss === true;
      const isEliteTrial = battle.isEliteTrial === true;
      const canFleeNonInteractive = battle.canFlee !== false && !isBossBattle && !isEliteTrial;
      if (
        !lastActionHintVisible ||
        lastActionHintCanFlee !== canFleeNonInteractive ||
        lastActionHintDelta !== fleeDelta ||
        lastActionHintBoss !== isBossBattle ||
        lastActionHintElite !== isEliteTrial ||
        lastActionHintPartyFull !== isPartyFull ||
        lastActionHintCanPact !== canPact
      ) {
        lastActionHintVisible = true;
        lastActionHintCanFlee = canFleeNonInteractive;
        lastActionHintDelta = fleeDelta;
        lastActionHintBoss = isBossBattle;
        lastActionHintElite = isEliteTrial;
        lastActionHintPartyFull = isPartyFull;
        lastActionHintCanPact = canPact;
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
    } else if (lastActionHintVisible) {
      lastActionHintVisible = false;
      battleActionHint.hidden = true;
      battleActionHint.title = '';
    }
    if (targetChanged && inspectedSkillSlot !== null && !inspectedSkillPinned) {
      closeSkillPopover();
    }
    if (inspectedSkillSlot !== null || !skillPopoverHidden || lastHighlightedSkillSlot !== null) {
      syncSkillPopover();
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

  const onPactClick = (): void => {
    pactBtn.blur();
    closeSkillPopover();
    handlers?.onAttemptPact?.();
  };

  const onFleeClick = (): void => {
    fleeBtn.blur();
    closeSkillPopover();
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

  const matchesMinimapCache = (
    dungeon: DungeonView,
    cellsHash: number,
    mmSize: { readonly w: number; readonly h: number },
    dpr: number,
  ): boolean => {
    if (!hasRenderedMinimap) {
      return false;
    }
    const safeFloor = safeInt(dungeon.floor, 1);
    const safePlayerX = safeInt(dungeon.playerX, 0);
    const safePlayerY = safeInt(dungeon.playerY, 0);
    const safeChasing =
      dungeon.chasingCount !== undefined ? safeInt(dungeon.chasingCount, 0) : 0;
    const stairsFlag = dungeon.stairsUnlocked === false ? 0 : 1;
    return (
      safeFloor === lastMinimapFloor &&
      Object.is(dungeon.width, lastMinimapGridW) &&
      Object.is(dungeon.height, lastMinimapGridH) &&
      safePlayerX === lastMinimapPlayerX &&
      safePlayerY === lastMinimapPlayerY &&
      Object.is(dungeon.exploredPct, lastMinimapExploredPct) &&
      safeChasing === lastMinimapChasing &&
      stairsFlag === lastMinimapStairsUnlocked &&
      cellsHash === lastMinimapCellsHash &&
      mmSize.w === lastMinimapW &&
      mmSize.h === lastMinimapH &&
      dpr === lastMinimapDpr
    );
  };

  const storeMinimapCache = (
    dungeon: DungeonView,
    cellsHash: number,
    mmSize: { readonly w: number; readonly h: number },
    dpr: number,
  ): void => {
    hasRenderedMinimap = true;
    lastMinimapFloor = safeInt(dungeon.floor, 1);
    lastMinimapGridW = dungeon.width;
    lastMinimapGridH = dungeon.height;
    lastMinimapPlayerX = safeInt(dungeon.playerX, 0);
    lastMinimapPlayerY = safeInt(dungeon.playerY, 0);
    lastMinimapExploredPct = dungeon.exploredPct;
    lastMinimapChasing =
      dungeon.chasingCount !== undefined ? safeInt(dungeon.chasingCount, 0) : 0;
    lastMinimapStairsUnlocked = dungeon.stairsUnlocked === false ? 0 : 1;
    lastMinimapCellsHash = cellsHash;
    lastMinimapW = mmSize.w;
    lastMinimapH = mmSize.h;
    lastMinimapDpr = dpr;
    lastMinimapDungeonRef = dungeon;
  };

  const syncPartySlots = (party: readonly UnitView[], dpr: number): void => {
    for (let i = 0; i < PARTY_SLOT_COUNT; i++) {
      const slot = partySlots[i];
      if (!slot) {
        continue;
      }
      const unit = party[i];
      if (isPartySlotUnchanged(slot.snap, unit, dpr)) {
        continue;
      }
      storePartySlotSnapshot(slot.snap, unit, dpr);
      updatePartySlot(slot, unit, i, dpr);
    }
  };

  const applyMinimapResize = (): void => {
    pendingResizeRafId = null;
    if (destroyed) {
      return;
    }
    if (currentActiveSynergies.length > 0 && !synergyStrip.hidden) {
      syncSynergyStripOverflow();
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
      hasRenderedMinimap
    ) {
      return;
    }
    if (lastDungeonView === null || minimapPanel.hidden) {
      hasRenderedMinimap = false;
      lastMinimapDungeonRef = null;
      return;
    }
    scanMinimapCellsInto(lastDungeonView.cells, minimapCellsScanScratch);
    storeMinimapCache(lastDungeonView, minimapCellsScanScratch.hash, mmSize, dpr);
    renderMinimap(minimapCanvas, lastDungeonView);
  };

  const onWindowResize = (): void => {
    if (destroyed) {
      return;
    }
    const synergyNeedsOverflowCheck = currentActiveSynergies.length > 0 && !synergyStrip.hidden;
    const mmSize = getMinimapCssSize();
    const dpr = getHiDpiRatio();
    const dprChanged = dpr !== lastRenderedDpr;
    const minimapNeedsResize =
      mmSize.w !== lastMinimapW ||
      mmSize.h !== lastMinimapH ||
      dpr !== lastMinimapDpr ||
      !hasRenderedMinimap;
    if (!dprChanged && !minimapNeedsResize && !synergyNeedsOverflowCheck) {
      return;
    }
    if (
      !dprChanged &&
      !synergyNeedsOverflowCheck &&
      (lastDungeonView === null || minimapPanel.hidden)
    ) {
      hasRenderedMinimap = false;
      lastMinimapDungeonRef = null;
      return;
    }
    if (synergyNeedsOverflowCheck) {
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
  skillInspectBtn.addEventListener('click', onSkillInspectClick);
  pactBtn.addEventListener('click', onPactClick);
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

    if (hudAlpha <= 0.01) {
      if (!bindingBarHidden) {
        bindingBarHidden = true;
        bindingBar.hidden = true;
      }
      if (bindingBarOpacity !== '') {
        bindingBarOpacity = '';
        bindingBar.style.opacity = '';
      }
      if (bindingBarPointerEvents !== '') {
        bindingBarPointerEvents = '';
        bindingBar.style.pointerEvents = '';
      }
      if (inspectedSkillSlot !== null) {
        closeSkillPopover();
      }
      if (lastBattleCoachBaseVisible && !coachStripHidden) {
        coachStripHidden = true;
        coachStrip.hidden = true;
      }
      if (coachStripOpacity !== '') {
        coachStripOpacity = '';
        coachStrip.style.opacity = '';
      }
      if (coachStripPointerEvents !== '') {
        coachStripPointerEvents = '';
        coachStrip.style.pointerEvents = '';
      }
    } else if (hudAlpha < 1) {
      const alphaStr = hudAlpha.toFixed(3);
      const wantBindingHidden = !lastBindingBaseVisible;
      if (bindingBarHidden !== wantBindingHidden) {
        bindingBarHidden = wantBindingHidden;
        bindingBar.hidden = wantBindingHidden;
      }
      if (!bindingBarHidden) {
        if (bindingBarOpacity !== alphaStr) {
          bindingBarOpacity = alphaStr;
          bindingBar.style.opacity = alphaStr;
        }
        if (bindingBarPointerEvents !== 'none') {
          bindingBarPointerEvents = 'none';
          bindingBar.style.pointerEvents = 'none';
        }
      } else {
        if (bindingBarOpacity !== '') {
          bindingBarOpacity = '';
          bindingBar.style.opacity = '';
        }
        if (bindingBarPointerEvents !== '') {
          bindingBarPointerEvents = '';
          bindingBar.style.pointerEvents = '';
        }
      }
      if (inspectedSkillSlot !== null) {
        closeSkillPopover();
      }
      if (lastBattleCoachBaseVisible) {
        if (coachStripHidden) {
          coachStripHidden = false;
          coachStrip.hidden = false;
        }
        if (coachStripOpacity !== alphaStr) {
          coachStripOpacity = alphaStr;
          coachStrip.style.opacity = alphaStr;
        }
        if (coachStripPointerEvents !== 'none') {
          coachStripPointerEvents = 'none';
          coachStrip.style.pointerEvents = 'none';
        }
      } else {
        if (coachStripOpacity !== '') {
          coachStripOpacity = '';
          coachStrip.style.opacity = '';
        }
        if (coachStripPointerEvents !== '') {
          coachStripPointerEvents = '';
          coachStrip.style.pointerEvents = '';
        }
      }
    } else {
      const wantBindingHidden = !lastBindingBaseVisible;
      if (bindingBarHidden !== wantBindingHidden) {
        bindingBarHidden = wantBindingHidden;
        bindingBar.hidden = wantBindingHidden;
      }
      if (bindingBarOpacity !== '') {
        bindingBarOpacity = '';
        bindingBar.style.opacity = '';
      }
      if (bindingBarPointerEvents !== '') {
        bindingBarPointerEvents = '';
        bindingBar.style.pointerEvents = '';
      }
      if (lastBattleCoachBaseVisible && coachStripHidden) {
        coachStripHidden = false;
        coachStrip.hidden = false;
      }
      if (coachStripOpacity !== '') {
        coachStripOpacity = '';
        coachStrip.style.opacity = '';
      }
      if (coachStripPointerEvents !== '') {
        coachStripPointerEvents = '';
        coachStrip.style.pointerEvents = '';
      }
    }

    const actionsVisible = !bindingBarHidden && !battleActionsHidden;
    const highlightAction = lastOnboardingHighlightAction;
    const highlightSkill0 =
      actionsVisible &&
      highlightAction === 'skill0' &&
      !skillSlotCaches[0].btnHidden &&
      !skillSlotCaches[0].btnDisabled;
    const highlightSkill1 =
      actionsVisible &&
      highlightAction === 'skill1' &&
      !skillSlotCaches[1].btnHidden &&
      !skillSlotCaches[1].btnDisabled;
    const highlightSkill2 =
      actionsVisible &&
      highlightAction === 'skill2' &&
      !skillSlotCaches[2].btnHidden &&
      !skillSlotCaches[2].btnDisabled;
    const highlightPact = actionsVisible && highlightAction === 'pact' && !pactBtnDisabled;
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
      bindingBarHidden ||
      battleActionsHidden ||
      bindingBarPointerEvents === 'none'
    ) {
      closeSkillPopover();
      return null;
    }
    const startIdx =
      inspectedSkillSlot === null || skillPopoverHidden || inspectedSkillSlot < 0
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

    // Top bar (fine-grained per-element scalar checks: 0 string allocs on steady frames,
    // and only touches the exact top-bar element whose value actually mutated)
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
    let resolvedOsReduced = options?.osReducedMotion === true;
    let motionMode: 'full' | 'reduced';
    if (options?.motionMode !== undefined) {
      motionMode = options.motionMode;
    } else if (options?.reducedStimulus !== undefined) {
      motionMode = options.reducedStimulus ? 'reduced' : 'full';
    } else {
      const rawDatasetMotion = container.dataset?.ncMotion;
      if (rawDatasetMotion === 'reduced' || rawDatasetMotion === 'full') {
        motionMode = rawDatasetMotion;
      } else {
        resolvedOsReduced = options?.osReducedMotion === true || detectOsReducedMotion();
        // Default always stays `'full'`; OS `prefers-reduced-motion` only lowers shake/flash stimuli.
        motionMode = 'full';
      }
    }
    const isReducedMode = motionMode === 'reduced';

    if (safeFloor !== lastTopFloor || safeMaxFloor !== lastTopMaxFloor) {
      lastTopFloor = safeFloor;
      lastTopMaxFloor = safeMaxFloor;
      floorBadge.textContent = `第 ${safeFloor}/${safeMaxFloor} 层`;
    }
    if (vm.dungeon.floorTitle !== lastTopFloorTitle) {
      lastTopFloorTitle = vm.dungeon.floorTitle;
      floorTitle.textContent = vm.dungeon.floorTitle;
    }
    if (safeTurn !== lastTopBarTurn) {
      lastTopBarTurn = safeTurn;
      turnValue.textContent = String(safeTurn);
    }
    if (safeHostility !== lastTopHostility) {
      lastTopHostility = safeHostility;
      if (safeHostility !== null) {
        const floorHostTip = formatFloorHostilityTooltip(safeHostility);
        if (lastTopHostilityHidden) {
          lastTopHostilityHidden = false;
          hostilityPill.hidden = false;
        }
        hostilityValue.textContent = String(safeHostility);
        hostilityPill.title = floorHostTip;
        hostilityPill.setAttribute('aria-label', floorHostTip);
      } else if (!lastTopHostilityHidden) {
        lastTopHostilityHidden = true;
        hostilityPill.hidden = true;
      }
    }
    const effectiveChasing = showChasing ? safeChasing : 0;
    if (effectiveChasing !== lastTopChasing) {
      lastTopChasing = effectiveChasing;
      const wantChasingHidden = effectiveChasing <= 0;
      if (lastTopChasingHidden !== wantChasingHidden) {
        lastTopChasingHidden = wantChasingHidden;
        chasingPill.hidden = wantChasingHidden;
      }
      if (!wantChasingHidden) {
        chasingPill.textContent = `▲ 追击 ${effectiveChasing} 只`;
      }
    }
    if (vm.seedLabel !== lastTopSeed) {
      lastTopSeed = vm.seedLabel;
      seedPill.textContent = vm.seedLabel;
      const wantSeedHidden = vm.seedLabel.trim().length === 0;
      if (lastTopSeedHidden !== wantSeedHidden) {
        lastTopSeedHidden = wantSeedHidden;
        seedPill.hidden = wantSeedHidden;
      }
    }
    if (isPreviewMode !== lastTopPreview) {
      lastTopPreview = isPreviewMode;
      previewBadge.hidden = !isPreviewMode;
    }
    if (
      !lastTopSaveInit ||
      isPreviewMode !== lastTopSavePreview ||
      rawSaveLabel !== lastTopSaveLabel ||
      saveTone !== lastTopSaveTone
    ) {
      lastTopSaveInit = true;
      lastTopSavePreview = isPreviewMode;
      lastTopSaveLabel = rawSaveLabel;
      lastTopSaveTone = saveTone;
      if (!isPreviewMode && rawSaveLabel.trim().length > 0) {
        const normalizedSaveLabel = rawSaveLabel.replace(/^⚠[\uFE0E\uFE0F]?\s*/, '▲ ');
        if (lastTopSaveHidden) {
          lastTopSaveHidden = false;
          saveBtn.hidden = false;
        }
        saveBtn.textContent = normalizedSaveLabel;
        const nextSaveClass =
          saveTone === 'warn' ||
          rawSaveLabel.startsWith('⚠') ||
          normalizedSaveLabel.startsWith('▲')
            ? 'nc-btn nc-save-pill nc-save-pill--warn'
            : 'nc-btn nc-save-pill';
        if (lastTopSaveClassName !== nextSaveClass) {
          lastTopSaveClassName = nextSaveClass;
          saveBtn.className = nextSaveClass;
        }
      } else if (!lastTopSaveHidden) {
        lastTopSaveHidden = true;
        saveBtn.hidden = true;
      }
    }
    if (
      safeBoundCount !== lastTopCodexBound ||
      safeTotalSpecies !== lastTopCodexTotal ||
      safeCompletionPct !== lastTopCodexPct
    ) {
      lastTopCodexBound = safeBoundCount;
      lastTopCodexTotal = safeTotalSpecies;
      lastTopCodexPct = safeCompletionPct;
      codexBtnText.textContent = `兽谱 (${safeBoundCount}/${safeTotalSpecies})`;
      codexBtnPct.textContent = `${safeCompletionPct}%`;
      codexBtn.setAttribute(
        'aria-label',
        `打开兽谱，已结契 ${safeBoundCount}/${safeTotalSpecies}，完成度 ${safeCompletionPct}%`,
      );
    }
    if (
      !lastTopMotionInit ||
      isReducedMode !== lastTopMotionReduced ||
      resolvedOsReduced !== lastTopMotionOsReduced ||
      hasExplicitMotion !== lastTopMotionExplicit
    ) {
      lastTopMotionInit = true;
      lastTopMotionReduced = isReducedMode;
      lastTopMotionOsReduced = resolvedOsReduced;
      lastTopMotionExplicit = hasExplicitMotion;
      motionBtn.textContent = isReducedMode ? '动画：精简' : '动画：完整';
      motionBtn.setAttribute('aria-pressed', isReducedMode ? 'true' : 'false');
      motionBtn.className = isReducedMode
        ? 'nc-btn nc-motion-btn nc-btn--active'
        : 'nc-btn nc-motion-btn';
      motionBtn.title = isReducedMode
        ? '当前：精简动画（0.34秒快速进场过渡与0.5秒回合横幅，已关闭震屏、受击暖闪与大片粒子；保留走路、游荡异兽滑移与战斗位移）。点击切换回完整。'
        : resolvedOsReduced
          ? '当前：完整动画（已配合系统「减少动画」降低震屏与受击暖闪；进场过场与五行特效照常播放）。点击可切换为精简模式。'
          : '当前：完整动画（含进场演出、震屏、受击暖闪与五行粒子特效）。点击切换为精简模式。';
      root.classList.toggle('nc-hud--reduced-motion', isReducedMode);
      if (hasExplicitMotion && container.dataset) {
        container.dataset.ncMotion = isReducedMode ? 'reduced' : 'full';
        wroteDatasetMotion = true;
      }
    }
    if (vm.audioMuted !== lastTopAudioMuted) {
      lastTopAudioMuted = vm.audioMuted;
      muteBtn.textContent = vm.audioMuted ? '✕ 静音 [M]' : '♪ 音效 [M]';
      muteBtn.setAttribute('aria-pressed', vm.audioMuted ? 'true' : 'false');
      muteBtn.className = vm.audioMuted ? 'nc-btn nc-btn--active' : 'nc-btn';
    }

    const hasExploreBlockingModal =
      vm.shrineOffer != null ||
      vm.sanctuaryPrompt != null ||
      vm.pendingVault != null ||
      vm.altarOffer != null ||
      vm.eliteTrialOffer != null;
    let nextWhisperKind = 0; // 0 = hidden, 1 = notice, 2 = event
    let nextWhisperText = '';
    let nextWhisperTone = '';
    if (!hasExploreBlockingModal) {
      const saveNotice = vm.saveNotice;
      if (saveNotice != null && saveNotice.text.length > 0) {
        const noticeTone = saveNotice.tone ?? '';
        if (
          lastWhisperKind === 1 &&
          saveNotice.text === lastWhisperText &&
          noticeTone === lastWhisperTone
        ) {
          nextWhisperKind = 1;
          nextWhisperText = saveNotice.text;
          nextWhisperTone = noticeTone;
        } else if (saveNotice.text.trim().length > 0) {
          nextWhisperKind = 1;
          nextWhisperText = saveNotice.text;
          nextWhisperTone = noticeTone;
        }
      }
      if (nextWhisperKind === 0) {
        const latestEvent = vm.latestEventLine;
        if (latestEvent != null && latestEvent.length > 0) {
          if (lastWhisperKind === 2 && latestEvent === lastWhisperText) {
            nextWhisperKind = 2;
            nextWhisperText = latestEvent;
          } else if (latestEvent.trim().length > 0) {
            nextWhisperKind = 2;
            nextWhisperText = latestEvent;
          }
        }
      }
    }
    if (
      nextWhisperKind !== lastWhisperKind ||
      nextWhisperText !== lastWhisperText ||
      nextWhisperTone !== lastWhisperTone
    ) {
      lastWhisperKind = nextWhisperKind;
      lastWhisperText = nextWhisperText;
      lastWhisperTone = nextWhisperTone;
      if (nextWhisperKind === 0) {
        if (!lastWhisperHidden) {
          lastWhisperHidden = true;
          whisperBar.hidden = true;
        }
        whisperBar.title = '';
        whisperBar.removeAttribute('aria-label');
        if (lastWhisperClassName !== 'nc-whisper-bar') {
          lastWhisperClassName = 'nc-whisper-bar';
          whisperBar.className = 'nc-whisper-bar';
        }
      } else {
        if (lastWhisperHidden) {
          lastWhisperHidden = false;
          whisperBar.hidden = false;
        }
        whisperBar.textContent = nextWhisperText;
        whisperBar.title = nextWhisperText;
        whisperBar.setAttribute('aria-label', nextWhisperText);
        const nextWhisperClass =
          nextWhisperKind === 1
            ? nextWhisperTone === 'warn'
              ? 'nc-whisper-bar nc-whisper-bar--warn'
              : 'nc-whisper-bar nc-whisper-bar--saved'
            : 'nc-whisper-bar';
        if (lastWhisperClassName !== nextWhisperClass) {
          lastWhisperClassName = nextWhisperClass;
          whisperBar.className = nextWhisperClass;
        }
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
      const coordHasTelemetry = vm.dungeon.floorTelemetry !== undefined;
      const coordExploredPct =
        !coordHasTelemetry && vm.dungeon.exploredPct !== undefined
          ? clampPct(safeInt(vm.dungeon.exploredPct, 0))
          : null;
      if (
        coordHasTelemetry !== lastMinimapCoordHasTelemetry ||
        safePlayerX !== lastMinimapCoordX ||
        safePlayerY !== lastMinimapCoordY ||
        coordExploredPct !== lastMinimapCoordExploredPct
      ) {
        lastMinimapCoordHasTelemetry = coordHasTelemetry;
        lastMinimapCoordX = safePlayerX;
        lastMinimapCoordY = safePlayerY;
        lastMinimapCoordExploredPct = coordExploredPct;
        minimapCoord.textContent =
          coordExploredPct !== null
            ? `(${safePlayerX}, ${safePlayerY}) · ${coordExploredPct}%`
            : `(${safePlayerX}, ${safePlayerY})`;
      }
      renderFloorTelemetry(vm.dungeon.floorTelemetry, vm.dungeon.floorTheme);
      const mmSize = getMinimapCssSize();
      const sameRefAndViewport =
        vm.dungeon === lastMinimapDungeonRef &&
        mmSize.w === lastMinimapW &&
        mmSize.h === lastMinimapH &&
        dpr === lastMinimapDpr &&
        hasRenderedMinimap;
      if (!sameRefAndViewport) {
        // Single pass computes both the 32-bit FNV-1a cells hash AND all 5 conditional legend flags
        scanMinimapCellsInto(vm.dungeon.cells, minimapCellsScanScratch);
        const cellsHash = minimapCellsScanScratch.hash;
        const legendFlags = minimapCellsScanScratch.legendFlags;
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
        const minimapChanged = !matchesMinimapCache(vm.dungeon, cellsHash, mmSize, dpr);
        storeMinimapCache(vm.dungeon, cellsHash, mmSize, dpr);
        if (minimapChanged) {
          renderMinimap(minimapCanvas, vm.dungeon);
        }
      }
    }

    // Party 3 fixed slots (zero-alloc per-slot snapshot diff + fine-grained DOM diffing)
    hasRenderedParty = true;
    lastPartyUnits = vm.party;
    syncPartySlots(vm.party, dpr);
    if (inspectedPartySlot !== null) {
      syncPartyAffixPopover();
    }

    // Relics & Active Relic Synergy Pills
    renderRelics(vm.relics, dpr);
    renderRelicSynergies(vm.relicSynergies);

    // First-minute onboarding coach strip & action button pulse highlight
    const rawOnboarding = options?.isPreview === true ? null : (vm.onboarding ?? null);
    let activeOnboarding: NonNullable<UiViewModel['onboarding']> | null = null;
    if (rawOnboarding !== null && rawOnboarding.text.length > 0) {
      if (lastCoachVisible && rawOnboarding.text === lastCoachRawText) {
        activeOnboarding = rawOnboarding;
      } else if (rawOnboarding.text.trim().length > 0) {
        activeOnboarding = rawOnboarding;
      }
    }
    const isBattleCoach = activeOnboarding !== null && activeOnboarding.mode !== 'explore';

    // Contextual Battle Binding Telemetry & Actions (suppress pact hint while Battle-1 coach is visible)
    renderBinding(vm.battle, isBattleCoach, vm.codex);

    // Shrine relic acquisition toast (non-blocking top-center banner; suppressed while explore blocking modals are open; zero-alloc scalar diff)
    const activeRelicToast = hasExploreBlockingModal ? null : (vm.relicToast ?? null);
    let hasRelicToast = false;
    if (activeRelicToast !== null && activeRelicToast.name.length > 0) {
      if (lastRelicToastVisible && activeRelicToast.name === lastRelicToastRawName) {
        hasRelicToast = true;
      } else if (activeRelicToast.name.trim().length > 0) {
        hasRelicToast = true;
      }
    }
    if (hasRelicToast && activeRelicToast !== null) {
      const safeTotalRelics = safeInt(activeRelicToast.totalRelics, 1);
      if (
        !lastRelicToastVisible ||
        activeRelicToast.category !== lastRelicToastCategory ||
        activeRelicToast.name !== lastRelicToastRawName ||
        safeTotalRelics !== lastRelicToastTotal ||
        activeRelicToast.upside !== lastRelicToastUpside ||
        activeRelicToast.downside !== lastRelicToastDownside
      ) {
        const wasVisible = lastRelicToastVisible;
        lastRelicToastVisible = true;
        lastRelicToastCategory = activeRelicToast.category;
        lastRelicToastRawName = activeRelicToast.name;
        lastRelicToastTotal = safeTotalRelics;
        lastRelicToastUpside = activeRelicToast.upside;
        lastRelicToastDownside = activeRelicToast.downside;
        const trimmedName = activeRelicToast.name.trim();
        relicToastEl.hidden = false;
        relicToastEl.className = `nc-relic-toast nc-relic-toast--${activeRelicToast.category} nc-panel-frame`;
        relicToastTag.textContent = `❖ 启封遗物 · ${getSafeRelicCategoryLabel(activeRelicToast.category)}`;
        relicToastName.textContent = `「${trimmedName}」`;
        relicToastCount.textContent = `第 ${safeTotalRelics} 件`;
        relicToastUpside.textContent = `▲ 增益：${activeRelicToast.upside}`;
        relicToastDownside.textContent = `▼ 代价：${activeRelicToast.downside}`;
        if (!wasVisible) {
          root.classList.toggle('nc-hud--relic-toast-open', true);
        }
      }
    } else if (lastRelicToastVisible) {
      lastRelicToastVisible = false;
      lastRelicToastCategory = '';
      lastRelicToastRawName = '';
      lastRelicToastTotal = -1;
      lastRelicToastUpside = '';
      lastRelicToastDownside = '';
      relicToastEl.hidden = true;
      root.classList.toggle('nc-hud--relic-toast-open', false);
    }

    if (activeOnboarding !== null) {
      if (
        !lastCoachVisible ||
        activeOnboarding.mode !== lastCoachMode ||
        activeOnboarding.stepTag !== lastCoachStepTag ||
        activeOnboarding.text !== lastCoachRawText
      ) {
        const prevExploreCoach = lastCoachVisible && lastCoachMode === 'explore';
        const nextExploreCoach = activeOnboarding.mode === 'explore';
        lastCoachVisible = true;
        lastCoachMode = activeOnboarding.mode;
        lastCoachStepTag = activeOnboarding.stepTag;
        lastCoachRawText = activeOnboarding.text;
        coachStripHidden = false;
        coachStrip.hidden = false;
        coachStrip.className = nextExploreCoach
          ? 'nc-coach-strip nc-coach-strip--explore'
          : 'nc-coach-strip nc-coach-strip--battle';
        coachTag.textContent = activeOnboarding.stepTag;
        coachText.textContent = activeOnboarding.text.trim();
        if (prevExploreCoach !== nextExploreCoach) {
          root.classList.toggle('nc-hud--explore-coach-open', nextExploreCoach);
        }
      }
    } else if (lastCoachVisible) {
      const prevExploreCoach = lastCoachMode === 'explore';
      lastCoachVisible = false;
      lastCoachMode = '';
      lastCoachStepTag = '';
      lastCoachRawText = '';
      coachStripHidden = true;
      coachStrip.hidden = true;
      if (prevExploreCoach) {
        root.classList.toggle('nc-hud--explore-coach-open', false);
      }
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
    document.removeEventListener('mousedown', onDocumentPointerDown);
    window.removeEventListener('keydown', onWindowKeyDown);
    cancelPendingSynergyOverflowRaf();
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
    hasRenderedRelics = false;
    lastRelicsDpr = 0;
    lastRelicsSnap = [];
    hasRenderedSynergies = false;
    lastSynergySnap = [];
    synergyStripHidden = true;
    relicPopoverHidden = true;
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
    lastTopFloor = -1;
    lastTopMaxFloor = -1;
    lastTopFloorTitle = null;
    lastTopBarTurn = Number.NaN;
    lastTopHostility = undefined;
    lastTopHostilityHidden = true;
    lastTopChasing = -1;
    lastTopChasingHidden = true;
    lastTopSeed = null;
    lastTopSeedHidden = false;
    lastTopPreview = null;
    lastTopSaveInit = false;
    lastTopSavePreview = false;
    lastTopSaveLabel = '';
    lastTopSaveTone = '';
    lastTopSaveHidden = true;
    lastTopSaveClassName = 'nc-btn nc-save-pill';
    lastTopCodexBound = -1;
    lastTopCodexTotal = -1;
    lastTopCodexPct = -1;
    lastTopMotionInit = false;
    lastTopMotionReduced = false;
    lastTopMotionOsReduced = false;
    lastTopMotionExplicit = false;
    lastTopAudioMuted = null;
    lastWhisperKind = 0;
    lastWhisperText = '';
    lastWhisperTone = '';
    lastWhisperHidden = true;
    lastWhisperClassName = 'nc-whisper-bar';
    lastMinimapHidden = null;
    lastMinimapCoordHasTelemetry = null;
    lastMinimapCoordX = Number.NaN;
    lastMinimapCoordY = Number.NaN;
    lastMinimapCoordExploredPct = null;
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
    lastBindingCleared = false;
    bindingBarHidden = true;
    bindingBarOpacity = '';
    bindingBarPointerEvents = '';
    battleActionsHidden = false;
    skillPopoverHidden = true;
    hasBattleTarget = false;
    lastCodexMatchIdx = -1;
    lastCodexBoundCount = -2;
    lastCodexTargetName = '';
    lastMetaInit = false;
    lastMetaHidden = true;
    lastMetaText = '';
    lastMetaClassName = 'nc-binding-target-meta nc-num';
    lastHdrTargetName = null;
    lastHdrTurn = -1;
    lastHdrEnrage = -1;
    lastHdrEnrageHidden = true;
    lastHdrAttemptsInit = false;
    lastHdrChance = -1;
    lastBindingFillRatio = 0;
    lastBindingFactorsCompact = false;
    lastFactorBaseVal = undefined;
    lastFactorBaseHidden = true;
    lastFactorWeakInit = false;
    lastFactorClanInit = false;
    lastFactorHostInit = false;
    lastFactorBonusActive = false;
    lastFactorBonusDetailsRef = undefined;
    lastFactorBonusDetails = [];
    lastCondInit = false;
    lastCondHidden = true;
    lastCondClassName = 'nc-condition-pill';
    lastPactHintInit = false;
    lastPactHintVisible = false;
    lastRelicToastVisible = false;
    lastRelicToastRawName = '';
    lastCoachVisible = false;
    lastCoachRawText = '';
    coachStripHidden = true;
    coachStripOpacity = '';
    coachStripPointerEvents = '';
    lastFloorTelemetryRef = undefined;
    lastFloorThemeRef = undefined;
    lastFtMode = -1;
    skillSlotCaches[0].initialized = false;
    skillSlotCaches[1].initialized = false;
    skillSlotCaches[2].initialized = false;
    lastTargetBtnVisible = false;
    lastBattleActionsDense = false;
    lastPactBtnInit = false;
    pactBtnDisabled = false;
    lastFleeBtnInit = false;
    lastActionHintVisible = false;
    lastCoachPulseMask = 0;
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
    for (const slot of partySlots) {
      slot.snap.initialized = false;
    }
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
    relicToastLayer.remove();
    root.remove();
  }

  return { update, setBattleHudAlpha, cycleSkillInspect, clearSkillInspect, destroy };
}
