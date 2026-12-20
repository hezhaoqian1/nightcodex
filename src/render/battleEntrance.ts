/**
 * Procedural Canvas2D Battle Entrance Staging Director for Nightcodex (夜谱).
 *
 * Orchestrates the multi-beat explore-to-battle transition:
 *   1. `alert`  — Eastern seal-diamond `!` indicator above the triggered foe + explore camera push/focus.
 *   2. `wipe`   — 7-band calligraphic ink-wash & swirling ember-ash curtain sealing 100% opaque at
 *                 `wipeProgress === 0.5`, where `renderScene` flips seamlessly from `'explore'` to `'battle'`.
 *   3. `arrive` — Staggered ally/foe slide-ins, top status plate drop-in, HUD fade-in, and ceremonial
 *                 "第 1 回合" / "镇守遭遇 · 第 1 回合" carved dark-ink seal tablet.
 *
 * Design & performance redlines:
 * - Zero per-frame heap array allocations during `update()`, `drawExploreAlert()`, and `drawOverlay()`.
 * - Deterministic visual randomness via `createVisualRng` from `./coords` (non-deterministic RNG forbidden).
 * - Photosensitivity safe: never emits pure white full-screen or accent fills.
 * - Every rendered Canvas2D text uses `>= VIEWPORT.minFontPx` (12px) with dark ink outline halo.
 * - Balanced `ctx.save()` / `ctx.restore()` and strict finiteness guards on all numeric inputs.
 */

import { VIEWPORT, createVisualRng, hashVisualSeed, type Point2D } from './coords';
import { PALETTE, withAlpha } from './palette';

export const BATTLE_ENTRANCE_MS = Object.freeze({
  normalTotal: 1020,
  bossTotal: 1560,
  reducedTotal: 840,
} as const);

export const BATTLE_ENTRANCE_FAST_NON_BOSS_MS = Object.freeze({
  totalMs: 420,
  unlockMs: 280,
} as const);

export const BATTLE_ENTRANCE_FAST_REDUCED_NON_BOSS_MS = Object.freeze({
  totalMs: 360,
  unlockMs: 200,
} as const);

export type BattleEntranceMode = 'normal' | 'boss' | 'reduced';
export type BattleEntrancePhase = 'idle' | 'alert' | 'wipe' | 'arrive';
export type BattleEntranceFloor = 1 | 2 | 3 | 4 | 5;

export interface BattleEntranceStartOptions {
  readonly isBoss: boolean;
  readonly reducedMotion: boolean;
  readonly fastNonBoss?: boolean;
  readonly enemyWorldPos: Point2D;
  readonly playerWorldPos: Point2D;
  readonly enemyName?: string;
  readonly roundLabel?: string;
  readonly seed?: number;
  readonly floor?: number;
}

export interface FloorEntranceTheme {
  readonly floor: BattleEntranceFloor;
  readonly alertInnerLine: string;
  readonly bandRimPrimary: string;
  readonly bandRimSecondary: string;
  readonly seamPrimaryHex: string;
  readonly seamSecondaryHex: string;
  readonly motePrimaryHex: string;
  readonly moteSecondaryHex: string;
  readonly moteAshHex: string;
  readonly moteGlintHex: string;
  readonly bannerSecondaryRim: string;
  readonly bannerInnerHairline: string;
  readonly bannerDividerStroke: string;
}

export interface BattleEntranceSnapshot {
  readonly active: boolean;
  readonly mode: BattleEntranceMode;
  readonly phase: BattleEntrancePhase;
  readonly renderScene: 'explore' | 'battle';
  readonly inputLocked: boolean;
  readonly elapsedMs: number;
  readonly totalMs: number;
  readonly cameraZoom: number;
  readonly cameraFocusX: number;
  readonly cameraFocusY: number;
  readonly enemyWorldPos: Point2D;
  readonly alertProgress: number;
  readonly wipeProgress: number;
  readonly allySlideX: number;
  readonly allyBackSlideX: number;
  readonly foeSlideX: number;
  readonly foeBackSlideX: number;
  readonly unitAlpha: number;
  readonly plateOffsetY: number;
  readonly plateAlpha: number;
  readonly bannerAlpha: number;
  readonly bannerScale: number;
  readonly hudAlpha: number;
}

interface MutablePoint2D {
  x: number;
  y: number;
}

interface MutableBattleEntranceSnapshot {
  active: boolean;
  mode: BattleEntranceMode;
  phase: BattleEntrancePhase;
  renderScene: 'explore' | 'battle';
  inputLocked: boolean;
  elapsedMs: number;
  totalMs: number;
  cameraZoom: number;
  cameraFocusX: number;
  cameraFocusY: number;
  enemyWorldPos: Point2D;
  alertProgress: number;
  wipeProgress: number;
  allySlideX: number;
  allyBackSlideX: number;
  foeSlideX: number;
  foeBackSlideX: number;
  unitAlpha: number;
  plateOffsetY: number;
  plateAlpha: number;
  bannerAlpha: number;
  bannerScale: number;
  hudAlpha: number;
}

interface ModeTimings {
  readonly totalMs: number;
  readonly alertEndMs: number;
  readonly wipeEndMs: number;
  readonly wipeMidMs: number;
  readonly zoomMax: number;
  readonly slideDistPx: number;
  readonly slideDurationMs: number;
  readonly staggerMs: number;
  readonly unitFadeMs: number;
  readonly plateDurationMs: number;
  readonly hudFadeMs: number;
  readonly bannerInMs: number;
  readonly bannerFadeOutStartMs: number;
  readonly bannerOutMs: number;
}

interface InkBrushBand {
  direction: 1 | -1;
  staggerIn: number;
  staggerOut: number;
  tooth0: number;
  tooth1: number;
  tooth2: number;
  tooth3: number;
  tooth4: number;
  useAbyss: boolean;
  rimTone: 0 | 1 | 2;
}

interface AshMote {
  baseX: number;
  baseY: number;
  driftX: number;
  swirlAmpY: number;
  swirlFreq: number;
  swirlPhase: number;
  size: number;
  stretch: number;
  angle: number;
  spin: number;
  toneIndex: 0 | 1 | 2 | 3;
  peakAlpha: number;
  lifeOffset: number;
}

const BAND_COUNT = 7;
const MAX_ASH_MOTES = 28;
const NORMAL_ASH_MOTES = 26;
const PLATE_DROP_OFFSET_PX = -36;
const CAMERA_FOCUS_BLEND_MAX = 0.55;
const BANNER_START_SCALE = 1.18;

const DEFAULT_ROUND_LABEL = '第 1 回合';
const DEFAULT_BOSS_ROUND_LABEL = '镇守遭遇 · 第 1 回合';
const PREWARM_BOSS_SUBTITLE = '镇碑兽尊';

const FONT_SERIF = '"Noto Serif SC", "Source Han Serif SC", "Songti SC", "Microsoft YaHei", serif';
const FONT_SANS = '"Noto Sans SC", "PingFang SC", "Microsoft YaHei", sans-serif';
const EMPTY_DASH: number[] = [];

const MODE_TIMINGS: Readonly<Record<BattleEntranceMode, ModeTimings>> = {
  normal: {
    totalMs: BATTLE_ENTRANCE_MS.normalTotal,
    alertEndMs: 200,
    wipeEndMs: 560,
    wipeMidMs: 380,
    zoomMax: 1.14,
    slideDistPx: 220,
    slideDurationMs: 250,
    staggerMs: 55,
    unitFadeMs: 190,
    plateDurationMs: 250,
    hudFadeMs: 260,
    bannerInMs: 110,
    bannerFadeOutStartMs: 340,
    bannerOutMs: 120,
  },
  boss: {
    totalMs: BATTLE_ENTRANCE_MS.bossTotal,
    alertEndMs: 340,
    wipeEndMs: 880,
    wipeMidMs: 610,
    zoomMax: 1.2,
    slideDistPx: 280,
    slideDurationMs: 320,
    staggerMs: 55,
    unitFadeMs: 240,
    plateDurationMs: 320,
    hudFadeMs: 320,
    bannerInMs: 160,
    bannerFadeOutStartMs: 500,
    bannerOutMs: 180,
  },
  reduced: {
    totalMs: BATTLE_ENTRANCE_MS.reducedTotal,
    alertEndMs: 120,
    wipeEndMs: 340,
    wipeMidMs: 230,
    zoomMax: 1.0,
    slideDistPx: 0,
    slideDurationMs: 1,
    staggerMs: 0,
    unitFadeMs: 1,
    plateDurationMs: 1,
    hudFadeMs: 1,
    bannerInMs: 50,
    bannerFadeOutStartMs: 400,
    bannerOutMs: 100,
  },
};

const FAST_NON_BOSS_TIMINGS: ModeTimings = {
  totalMs: BATTLE_ENTRANCE_FAST_NON_BOSS_MS.totalMs,
  alertEndMs: 70,
  wipeEndMs: 200,
  wipeMidMs: 135,
  zoomMax: 1.14,
  slideDistPx: 180,
  slideDurationMs: 100,
  staggerMs: 25,
  unitFadeMs: 75,
  plateDurationMs: 90,
  hudFadeMs: BATTLE_ENTRANCE_FAST_NON_BOSS_MS.unlockMs - 200,
  bannerInMs: 55,
  bannerFadeOutStartMs: 140,
  bannerOutMs: 80,
};

const FAST_REDUCED_NON_BOSS_TIMINGS: ModeTimings = {
  totalMs: BATTLE_ENTRANCE_FAST_REDUCED_NON_BOSS_MS.totalMs,
  alertEndMs: 60,
  wipeEndMs: BATTLE_ENTRANCE_FAST_REDUCED_NON_BOSS_MS.unlockMs,
  wipeMidMs: 130,
  zoomMax: 1.0,
  slideDistPx: 0,
  slideDurationMs: 1,
  staggerMs: 0,
  unitFadeMs: 1,
  plateDurationMs: 1,
  hudFadeMs: 1,
  bannerInMs: 40,
  bannerFadeOutStartMs: 110,
  bannerOutMs: 50,
};

const BANNER_BG_TOP = withAlpha(PALETTE.inkDeep, 0.96);
const BANNER_BG_BOTTOM = withAlpha(PALETTE.bgAbyss, 0.94);
const SHADOW_ABYSS_72 = withAlpha(PALETTE.bgAbyss, 0.72);
const INK_WASH_SEAM = withAlpha(PALETTE.inkWash, 0.45);
const ALERT_INNER_LINE_BOSS = withAlpha(PALETTE.amberBright, 0.8);
const ALERT_INNER_LINE_DEFAULT = withAlpha(PALETTE.jadeMid, 0.7);
const DEFAULT_BAND_RIM_PRIMARY = withAlpha(PALETTE.amberPrimary, 0.72);
const DEFAULT_BAND_RIM_SECONDARY = withAlpha(PALETTE.jadeDark, 0.85);
const BOSS_BAND_RIM_CRIMSON = withAlpha(PALETTE.dangerCoral, 0.76);
const BANNER_INNER_HAIRLINE_BOSS = withAlpha(PALETTE.amberBright, 0.78);
const BANNER_INNER_HAIRLINE_DEFAULT = withAlpha(PALETTE.jadeMid, 0.74);
const BANNER_DIVIDER_BOSS = withAlpha(PALETTE.dangerCoral, 0.55);
const BANNER_DIVIDER_DEFAULT = withAlpha(PALETTE.jadeMid, 0.55);

/**
 * Precomputed frozen 1F–5F floor-themed battle entrance palettes backed exclusively by
 * locked `PALETTE` tokens (zero per-frame allocations, zero runtime `withAlpha` churn).
 */
const FLOOR_ENTRANCE_THEMES: Readonly<Record<BattleEntranceFloor, FloorEntranceTheme>> = Object.freeze({
  // 1F 残灯外庭: warm lantern amber + lichen-jade + lantern-ember motes
  1: Object.freeze({
    floor: 1,
    alertInnerLine: ALERT_INNER_LINE_DEFAULT,
    bandRimPrimary: DEFAULT_BAND_RIM_PRIMARY,
    bandRimSecondary: DEFAULT_BAND_RIM_SECONDARY,
    seamPrimaryHex: PALETTE.amberPrimary,
    seamSecondaryHex: PALETTE.jadeMid,
    motePrimaryHex: PALETTE.amberBright,
    moteSecondaryHex: PALETTE.clanEmber,
    moteAshHex: PALETTE.textMuted,
    moteGlintHex: PALETTE.jadeBright,
    bannerSecondaryRim: PALETTE.jadeMid,
    bannerInnerHairline: BANNER_INNER_HAIRLINE_DEFAULT,
    bannerDividerStroke: BANNER_DIVIDER_DEFAULT,
  }),
  // 2F 残碑回廊: carved celadon-jade + weathered slate-ivory + stone-dust/jade motes
  2: Object.freeze({
    floor: 2,
    alertInnerLine: withAlpha(PALETTE.jadeBright, 0.7),
    bandRimPrimary: withAlpha(PALETTE.jadeMid, 0.78),
    bandRimSecondary: withAlpha(PALETTE.textSecondary, 0.66),
    seamPrimaryHex: PALETTE.jadeBright,
    seamSecondaryHex: PALETTE.textSecondary,
    motePrimaryHex: PALETTE.jadeBright,
    moteSecondaryHex: PALETTE.textSecondary,
    moteAshHex: PALETTE.textMuted,
    moteGlintHex: PALETTE.textSecondary,
    bannerSecondaryRim: PALETTE.jadeBright,
    bannerInnerHairline: withAlpha(PALETTE.textSecondary, 0.7),
    bannerDividerStroke: withAlpha(PALETTE.jadeBright, 0.55),
  }),
  // 3F 镇碑古庭 (seal_court): ceremonial bronze-earth + warm ochre seal + incense-dust motes
  3: Object.freeze({
    floor: 3,
    alertInnerLine: withAlpha(PALETTE.elEarth, 0.74),
    bandRimPrimary: withAlpha(PALETTE.elEarth, 0.78),
    bandRimSecondary: withAlpha(PALETTE.foeOchre, 0.74),
    seamPrimaryHex: PALETTE.elEarth,
    seamSecondaryHex: PALETTE.foeOchre,
    motePrimaryHex: PALETTE.elEarth,
    moteSecondaryHex: PALETTE.foeOchre,
    moteAshHex: PALETTE.amberMuted,
    moteGlintHex: PALETTE.elEarth,
    bannerSecondaryRim: PALETTE.elEarth,
    bannerInnerHairline: withAlpha(PALETTE.amberMuted, 0.78),
    bannerDividerStroke: withAlpha(PALETTE.foeOchre, 0.55),
  }),
  // 4F 蚀渊暗渠 (aqueduct): damp corrode-verdigris + aqueduct caustic water + mist-spore motes
  4: Object.freeze({
    floor: 4,
    alertInnerLine: withAlpha(PALETTE.clanCorrode, 0.74),
    bandRimPrimary: withAlpha(PALETTE.clanCorrode, 0.78),
    bandRimSecondary: withAlpha(PALETTE.elWater, 0.76),
    seamPrimaryHex: PALETTE.clanCorrode,
    seamSecondaryHex: PALETTE.elWater,
    motePrimaryHex: PALETTE.clanCorrode,
    moteSecondaryHex: PALETTE.elWater,
    moteAshHex: PALETTE.elWood,
    moteGlintHex: PALETTE.clanCorrode,
    bannerSecondaryRim: PALETTE.clanCorrode,
    bannerInnerHairline: withAlpha(PALETTE.elWater, 0.74),
    bannerDividerStroke: withAlpha(PALETTE.clanCorrode, 0.55),
  }),
  // 5F 幽鸣钟廊 (bell_gallery): nocturnal amethyst-violet + resonant echo + harmonic motes
  5: Object.freeze({
    floor: 5,
    alertInnerLine: withAlpha(PALETTE.weaknessViolet, 0.74),
    bandRimPrimary: withAlpha(PALETTE.weaknessViolet, 0.78),
    bandRimSecondary: withAlpha(PALETTE.clanEcho, 0.76),
    seamPrimaryHex: PALETTE.weaknessViolet,
    seamSecondaryHex: PALETTE.clanEcho,
    motePrimaryHex: PALETTE.weaknessViolet,
    moteSecondaryHex: PALETTE.clanEcho,
    moteAshHex: PALETTE.textSecondary,
    moteGlintHex: PALETTE.weaknessViolet,
    bannerSecondaryRim: PALETTE.weaknessViolet,
    bannerInnerHairline: withAlpha(PALETTE.clanEcho, 0.74),
    bannerDividerStroke: withAlpha(PALETTE.weaknessViolet, 0.55),
  }),
});

/**
 * Sanitizes an optional dungeon floor into `1..5`, preserving `null` when `floor === undefined`
 * so legacy callers retain bit-exact default entrance palettes and seeds.
 */
export function resolveEntranceFloor(floor: number | undefined): BattleEntranceFloor | null {
  if (floor === undefined) {
    return null;
  }
  if (typeof floor !== 'number' || !Number.isFinite(floor)) {
    return 1;
  }
  const floored = Math.floor(floor);
  if (floored <= 1) {
    return 1;
  }
  if (floored >= 5) {
    return 5;
  }
  return floored as BattleEntranceFloor;
}

/**
 * Returns the frozen 1F–5F entrance theme for the sanitized dungeon floor (fallback `1`).
 */
export function getBattleEntranceFloorTheme(floor: number): FloorEntranceTheme {
  return FLOOR_ENTRANCE_THEMES[resolveEntranceFloor(floor) ?? 1];
}

const MAX_CACHED_BANNER_GRADIENTS_PER_CTX = 32;
const MAX_CONSECUTIVE_BANNER_GRADIENT_FAILURES = 5;
let bannerGradientCacheByCtx = new WeakMap<
  CanvasRenderingContext2D,
  Map<string, CanvasGradient>
>();
let bannerGradientFailuresByCtx = new WeakMap<CanvasRenderingContext2D, number>();
let battleEntranceCacheEpoch = 0;
let battleEntranceGlobalDisposeEpoch = 0;
let battleEntranceCtxDisposeEpoch = new WeakMap<CanvasRenderingContext2D, number>();

function readCtxDisposeEpochSafe(ctx: CanvasRenderingContext2D): number {
  try {
    return battleEntranceCtxDisposeEpoch.get(ctx) ?? 0;
  } catch {
    return 0;
  }
}

function recordBannerGradientFailure(ctx: CanvasRenderingContext2D): void {
  const next = (bannerGradientFailuresByCtx.get(ctx) ?? 0) + 1;
  bannerGradientFailuresByCtx.set(ctx, next);
}

function resetBannerGradientFailures(ctx: CanvasRenderingContext2D): void {
  if (bannerGradientFailuresByCtx.has(ctx)) {
    bannerGradientFailuresByCtx.delete(ctx);
  }
}

function getCachedBannerBgGradient(
  ctx: CanvasRenderingContext2D,
  halfH: number,
): CanvasGradient | null {
  const qHalfH = Math.round(halfH * 2) / 2;
  const key = `banner:${qHalfH}`;
  const existingCache = bannerGradientCacheByCtx.get(ctx);
  if (existingCache !== undefined) {
    const existing = existingCache.get(key);
    if (existing !== undefined) {
      return existing;
    }
  }
  if (
    (bannerGradientFailuresByCtx.get(ctx) ?? 0) >=
    MAX_CONSECUTIVE_BANNER_GRADIENT_FAILURES
  ) {
    return null;
  }
  const epoch = battleEntranceCacheEpoch;
  let grad: CanvasGradient | null | undefined;
  try {
    const createLinearGradient = ctx.createLinearGradient;
    if (typeof createLinearGradient !== 'function') {
      return null;
    }
    grad = createLinearGradient.call(ctx, 0, -qHalfH, 0, qHalfH) as
      | CanvasGradient
      | null
      | undefined;
    if (grad == null) {
      if (epoch === battleEntranceCacheEpoch) {
        recordBannerGradientFailure(ctx);
      }
      return null;
    }
    const addColorStop = grad.addColorStop;
    if (typeof addColorStop !== 'function') {
      if (epoch === battleEntranceCacheEpoch) {
        recordBannerGradientFailure(ctx);
      }
      return null;
    }
    addColorStop.call(grad, 0, BANNER_BG_TOP);
    addColorStop.call(grad, 1, BANNER_BG_BOTTOM);
  } catch {
    if (epoch === battleEntranceCacheEpoch) {
      recordBannerGradientFailure(ctx);
    }
    return null;
  }
  if (epoch === battleEntranceCacheEpoch) {
    let cache = bannerGradientCacheByCtx.get(ctx);
    if (cache === undefined) {
      cache = new Map<string, CanvasGradient>();
      bannerGradientCacheByCtx.set(ctx, cache);
    }
    if (cache.size >= MAX_CACHED_BANNER_GRADIENTS_PER_CTX) {
      cache.clear();
    }
    cache.set(key, grad);
    resetBannerGradientFailures(ctx);
  }
  return grad;
}

/**
 * Releases cached Canvas2D banner gradients, circuit-breaker failure latches, and active
 * `BattleEntranceDirector` banner text measurement caches.
 *
 * - When `ctx` is provided (non-null object), clears only that context's inner gradient map,
 *   removes `ctx` from gradient/failure WeakMaps, and advances `ctx`'s disposal epoch so active
 *   directors bound to `ctx` re-measure text without affecting other live contexts (e.g., on
 *   direct-canvas `contextrestored`).
 * - When `ctx` is omitted (`undefined` or `null`), replaces all WeakMaps with fresh instances
 *   and advances the global disposal epoch so all cached gradients, failure latches, and active
 *   director text measurement caches across all contexts are released (e.g., on scene teardown).
 * - Never throws on `null`, `undefined`, primitives, or hostile/revoked proxies.
 */
export function disposeBattleEntranceCaches(ctx?: CanvasRenderingContext2D | null): void {
  if (ctx === undefined || ctx === null) {
    battleEntranceCacheEpoch += 1;
    battleEntranceGlobalDisposeEpoch += 1;
    bannerGradientCacheByCtx = new WeakMap<
      CanvasRenderingContext2D,
      Map<string, CanvasGradient>
    >();
    bannerGradientFailuresByCtx = new WeakMap<CanvasRenderingContext2D, number>();
    battleEntranceCtxDisposeEpoch = new WeakMap<CanvasRenderingContext2D, number>();
    return;
  }
  if (typeof ctx !== 'object' && typeof ctx !== 'function') {
    return;
  }
  battleEntranceCacheEpoch += 1;
  try {
    const existingCache = bannerGradientCacheByCtx.get(ctx);
    if (existingCache !== undefined) {
      existingCache.clear();
    }
    bannerGradientCacheByCtx.delete(ctx);
    bannerGradientFailuresByCtx.delete(ctx);
    battleEntranceCtxDisposeEpoch.set(ctx, battleEntranceCacheEpoch);
  } catch {
    // Degrade cleanly on hostile/revoked proxies or invalid WeakMap keys.
  }
}

function clamp(value: number, min: number, max: number): number {
  if (value < min) return min;
  if (value > max) return max;
  return value;
}

function normalizeZero(value: number): number {
  return value === 0 ? 0 : value;
}

function finiteOr(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function easeOutQuad(t: number): number {
  const u = 1 - clamp(t, 0, 1);
  return 1 - u * u;
}

function easeOutCubic(t: number): number {
  const u = 1 - clamp(t, 0, 1);
  return 1 - u * u * u;
}

function easeInOutQuad(t: number): number {
  const c = clamp(t, 0, 1);
  return c < 0.5 ? 2 * c * c : 1 - (-2 * c + 2) * (-2 * c + 2) * 0.5;
}

function safeFontSize(sizePx: number): number {
  if (!Number.isFinite(sizePx)) {
    return VIEWPORT.minFontPx;
  }
  return Math.max(VIEWPORT.minFontPx, Math.round(sizePx));
}

function measureTextWidthSafe(
  ctx: CanvasRenderingContext2D,
  text: string,
  fontPx: number,
): number {
  try {
    const measureText = ctx.measureText;
    if (typeof measureText === 'function') {
      const metrics = measureText.call(ctx, text) as { readonly width?: unknown } | null | undefined;
      const rawWidth = metrics !== null && metrics !== undefined ? metrics.width : Number.NaN;
      const measured = typeof rawWidth === 'number' ? rawWidth : Number.NaN;
      if (Number.isFinite(measured) && measured > 0) {
        return measured;
      }
    }
  } catch {
    // Degrade cleanly on restricted/mock Canvas2D contexts (including throwing getters).
  }
  return text.length * fontPx * 0.72;
}

function traceDiamond(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  halfW: number,
  halfH: number,
): void {
  ctx.moveTo(cx, cy - halfH);
  ctx.lineTo(cx + halfW, cy);
  ctx.lineTo(cx, cy + halfH);
  ctx.lineTo(cx - halfW, cy);
  ctx.closePath();
}

function traceChamferedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  chamfer: number,
): void {
  const c = Math.min(chamfer, w * 0.25, h * 0.45);
  ctx.moveTo(x + c, y);
  ctx.lineTo(x + w - c, y);
  ctx.lineTo(x + w, y + c);
  ctx.lineTo(x + w, y + h - c);
  ctx.lineTo(x + w - c, y + h);
  ctx.lineTo(x + c, y + h);
  ctx.lineTo(x, y + h - c);
  ctx.lineTo(x, y + c);
  ctx.closePath();
}

function readBaseAlphaSafe(ctx: CanvasRenderingContext2D): number {
  try {
    const alpha = ctx.globalAlpha;
    return typeof alpha === 'number' && Number.isFinite(alpha) ? clamp(alpha, 0, 1) : 1;
  } catch {
    return 1;
  }
}

function writeGlobalAlphaSafe(ctx: CanvasRenderingContext2D, alpha: number): void {
  const safeAlpha = Number.isFinite(alpha) ? clamp(alpha, 0, 1) : 1;
  try {
    ctx.globalAlpha = safeAlpha;
  } catch {
    // Degrade cleanly on getter-only or throwing Canvas2D mocks without leaking ctx.save().
  }
}

function setLineDashSafe(ctx: CanvasRenderingContext2D, segments: number[]): void {
  try {
    const setLineDash = ctx.setLineDash;
    if (typeof setLineDash === 'function') {
      setLineDash.call(ctx, segments);
    }
  } catch {
    // Degrade cleanly on minimal/strict canvas mocks whose setLineDash getter or method throws.
  }
}

function setLineCapSafe(ctx: CanvasRenderingContext2D, cap: CanvasLineCap): void {
  try {
    ctx.lineCap = cap;
  } catch {
    // Degrade cleanly on getter-only or throwing Canvas2D mocks.
  }
}

function setLineJoinSafe(ctx: CanvasRenderingContext2D, join: CanvasLineJoin): void {
  try {
    ctx.lineJoin = join;
  } catch {
    // Degrade cleanly on getter-only or throwing Canvas2D mocks.
  }
}

function setMiterLimitSafe(ctx: CanvasRenderingContext2D, limit: number): void {
  const safeLimit = Number.isFinite(limit) && limit > 0 ? limit : 2;
  try {
    ctx.miterLimit = safeLimit;
  } catch {
    // Degrade cleanly on getter-only or throwing Canvas2D mocks.
  }
}

function setFontSafe(ctx: CanvasRenderingContext2D, font: string): void {
  try {
    ctx.font = font;
  } catch {
    // Degrade cleanly on getter-only or throwing Canvas2D mocks.
  }
}

function setTextAlignSafe(ctx: CanvasRenderingContext2D, align: CanvasTextAlign): void {
  try {
    ctx.textAlign = align;
  } catch {
    // Degrade cleanly on getter-only or throwing Canvas2D mocks.
  }
}

function setTextBaselineSafe(ctx: CanvasRenderingContext2D, baseline: CanvasTextBaseline): void {
  try {
    ctx.textBaseline = baseline;
  } catch {
    // Degrade cleanly on getter-only or throwing Canvas2D mocks.
  }
}

/**
 * Traces a circular arc onto the current path using `ctx.arc` when available and non-throwing,
 * falling back cleanly to deterministic `moveTo`/`lineTo` polygonal segments (zero heap allocations).
 */
function traceArcSafe(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  radius: number,
  startAngle: number,
  endAngle: number,
  counterclockwise = false,
  moveFirst = true,
  fallbackSteps = 8,
): void {
  if (
    !Number.isFinite(cx) ||
    !Number.isFinite(cy) ||
    !Number.isFinite(radius) ||
    radius <= 0 ||
    !Number.isFinite(startAngle) ||
    !Number.isFinite(endAngle)
  ) {
    return;
  }
  const startX = cx + Math.cos(startAngle) * radius;
  const startY = cy + Math.sin(startAngle) * radius;
  if (moveFirst) {
    ctx.moveTo(startX, startY);
  }
  let usedNativeArc = false;
  try {
    const arcFn = ctx.arc;
    if (typeof arcFn === 'function') {
      arcFn.call(ctx, cx, cy, radius, startAngle, endAngle, counterclockwise);
      usedNativeArc = true;
    }
  } catch {
    // Degrade cleanly when ctx.arc getter or call throws.
  }
  if (!usedNativeArc) {
    let delta = endAngle - startAngle;
    if (counterclockwise) {
      if (delta >= 0) {
        delta -= Math.PI * 2;
      }
    } else if (delta <= 0) {
      delta += Math.PI * 2;
    }
    const steps = Math.max(4, fallbackSteps);
    for (let i = 1; i <= steps; i += 1) {
      const a = startAngle + (delta * i) / steps;
      ctx.lineTo(cx + Math.cos(a) * radius, cy + Math.sin(a) * radius);
    }
  }
}

/**
 * Traces a clockwise Eastern sovereign crown pedestal seated flush on `topY` (`-halfH`)
 * so it can either render standalone or combine cleanly with `traceChamferedRect` under non-zero winding.
 */
function traceBossCrownPedestal(
  ctx: CanvasRenderingContext2D,
  topY: number,
  halfW: number,
  crownH: number,
): void {
  ctx.moveTo(-halfW, topY);
  ctx.lineTo(-halfW * 0.72, topY - crownH * 0.42);
  ctx.lineTo(-halfW * 0.46, topY - crownH * 0.28);
  ctx.lineTo(-halfW * 0.24, topY - crownH * 0.72);
  ctx.lineTo(0, topY - crownH);
  ctx.lineTo(halfW * 0.24, topY - crownH * 0.72);
  ctx.lineTo(halfW * 0.46, topY - crownH * 0.28);
  ctx.lineTo(halfW * 0.72, topY - crownH * 0.42);
  ctx.lineTo(halfW, topY);
  ctx.closePath();
}

/**
 * Classic amber-coral triad inner crown ornament subpath used when `isBoss && floor === null`.
 */
function traceBossClassicTriadFinial(
  ctx: CanvasRenderingContext2D,
  topY: number,
  halfW: number,
  crownH: number,
): void {
  ctx.moveTo(-halfW * 0.44, topY - crownH * 0.16);
  ctx.lineTo(0, topY - crownH * 0.78);
  ctx.lineTo(halfW * 0.44, topY - crownH * 0.16);

  ctx.moveTo(-halfW * 0.68, topY - crownH * 0.26);
  ctx.lineTo(-halfW * 0.48, topY - crownH * 0.54);
  ctx.moveTo(halfW * 0.68, topY - crownH * 0.26);
  ctx.lineTo(halfW * 0.48, topY - crownH * 0.54);

  const jewelR = Math.max(2, crownH * 0.16);
  traceDiamond(ctx, 0, topY - crownH * 0.42, jewelR, jewelR);
}

/**
 * Renders the concentric outer corner-bracket diamond crest and optional 1F–5F floor-distinct
 * cardinal notches for Boss explore alerts, strictly within the alert bounding envelope.
 */
function drawBossAlertCornerCrest(
  ctx: CanvasRenderingContext2D,
  baseR: number,
  outerR: number,
  floorTheme: FloorEntranceTheme | null,
): void {
  const bracketR = baseR * 1.38;
  const arm = baseR * 0.24;

  // Concentric outer corner-bracket diamond crest at all four cardinal apices
  setLineCapSafe(ctx, 'round');
  setLineJoinSafe(ctx, 'miter');
  setMiterLimitSafe(ctx, 2.5);
  ctx.beginPath();
  // Top apex chevron bracket
  ctx.moveTo(-arm, -bracketR + arm);
  ctx.lineTo(0, -bracketR);
  ctx.lineTo(arm, -bracketR + arm);
  // Right apex chevron bracket
  ctx.moveTo(bracketR - arm, -arm);
  ctx.lineTo(bracketR, 0);
  ctx.lineTo(bracketR - arm, arm);
  // Bottom apex chevron bracket
  ctx.moveTo(arm, bracketR - arm);
  ctx.lineTo(0, bracketR);
  ctx.lineTo(-arm, bracketR - arm);
  // Left apex chevron bracket
  ctx.moveTo(-bracketR + arm, arm);
  ctx.lineTo(-bracketR, 0);
  ctx.lineTo(-bracketR + arm, -arm);

  // Subtle mid-edge diagonal bevel corner ticks framing the outer diamond
  const midOff = bracketR * 0.54;
  const bevel = baseR * 0.11;
  ctx.moveTo(-midOff - bevel, -midOff + bevel);
  ctx.lineTo(-midOff, -midOff);
  ctx.lineTo(-midOff + bevel, -midOff - bevel);

  ctx.moveTo(midOff - bevel, -midOff - bevel);
  ctx.lineTo(midOff, -midOff);
  ctx.lineTo(midOff + bevel, -midOff + bevel);

  ctx.moveTo(midOff + bevel, midOff - bevel);
  ctx.lineTo(midOff, midOff);
  ctx.lineTo(midOff - bevel, midOff + bevel);

  ctx.moveTo(-midOff + bevel, midOff + bevel);
  ctx.lineTo(-midOff, midOff);
  ctx.lineTo(-midOff - bevel, midOff - bevel);

  ctx.strokeStyle = PALETTE.dangerCoral;
  ctx.lineWidth = 1.55;
  ctx.stroke();

  if (floorTheme === null) {
    return;
  }

  // Floor-distinct cardinal notches seated strictly within prongOut (<= 1.50 * baseR)
  const tipR = outerR * 1.15;
  const nw = baseR * 0.22;
  const nh = baseR * 0.13;
  ctx.beginPath();
  if (floorTheme.floor === 1) {
    // 1F 残灯外庭: Upturned courtyard eave hooks flanking top & bottom cardinal tips
    for (let dir = -1; dir <= 1; dir += 2) {
      const yBase = dir * (tipR - nh * 0.45);
      const yTip = dir * tipR;
      ctx.moveTo(-nw * 1.1, yBase);
      ctx.lineTo(-nw * 0.45, yTip);
      ctx.lineTo(nw * 0.45, yTip);
      ctx.lineTo(nw * 1.1, yBase);
    }
  } else if (floorTheme.floor === 2) {
    // 2F 残碑回廊: Asymmetric chiseled broken-stele cap bars
    for (let dir = -1; dir <= 1; dir += 2) {
      const yCap = dir * (tipR - nh * 0.2);
      ctx.moveTo(-nw * 1.15, yCap);
      ctx.lineTo(-nw * 0.25, yCap);
      ctx.lineTo(nw * 0.15, dir * (tipR - nh * 0.85));
      ctx.lineTo(nw * 0.85, yCap);
    }
  } else if (floorTheme.floor === 3) {
    // 3F 镇碑古庭: Rectilinear bronze hui-wen key-fret caps
    for (let dir = -1; dir <= 1; dir += 2) {
      const yIn = dir * (tipR - nh * 0.9);
      const yOut = dir * tipR;
      ctx.moveTo(-nw * 0.9, yIn);
      ctx.lineTo(-nw * 0.9, yOut);
      ctx.lineTo(nw * 0.9, yOut);
      ctx.lineTo(nw * 0.9, yIn);
      ctx.lineTo(nw * 0.4, yIn);
    }
  } else if (floorTheme.floor === 4) {
    // 4F 蚀渊暗渠: Aqueduct sluice-grate louver cap + 3 vertical weir teeth
    for (let dir = -1; dir <= 1; dir += 2) {
      const yBar = dir * (tipR - nh * 0.22);
      const yInner = dir * (tipR - nh * 0.95);
      const yOuter = dir * (tipR + nh * 0.08);
      ctx.moveTo(-nw * 1.0, yBar);
      ctx.lineTo(nw * 1.0, yBar);
      ctx.moveTo(-nw * 0.64, yInner);
      ctx.lineTo(-nw * 0.64, yOuter);
      ctx.moveTo(0, yInner);
      ctx.lineTo(0, yOuter);
      ctx.moveTo(nw * 0.64, yInner);
      ctx.lineTo(nw * 0.64, yOuter);
    }
  } else {
    // 5F 幽鸣钟廊: Resonant bell-gallery crescent-moon chalices cradling top & bottom cardinal prongs
    const arcR = baseR * 0.24;
    traceArcSafe(ctx, 0, -(tipR + arcR * 0.25), arcR, Math.PI * 0.18, Math.PI * 0.82, false, true, 6);
    traceArcSafe(ctx, 0, tipR + arcR * 0.25, arcR, Math.PI * 1.18, Math.PI * 1.82, false, true, 6);
  }
  ctx.strokeStyle = floorTheme.bannerSecondaryRim;
  ctx.lineWidth = 1.35;
  ctx.stroke();
}

/**
 * Renders restrained, CVD/monochrome-legible 1F–5F Eastern architectural seal accents tightly
 * framing the dark-ink diamond of normal explore alerts (`!isBoss && floorTheme !== null`).
 *
 * Geometry invariants across all `baseR in [15, 28]`:
 * - Outer stroke-expanded radius strictly `<= baseR * 1.24` (distinctly tighter than Boss double-rim crest).
 * - Inner stroke clearance from origin strictly `>= baseR * 0.80` (never crowds the central `!` glyph).
 * - Zero heap allocations, zero runtime `withAlpha()`, zero `globalAlpha` mutation, 100% hostile-ctx safe.
 */
function drawNormalAlertFloorAccent(
  ctx: CanvasRenderingContext2D,
  baseR: number,
  floorTheme: FloorEntranceTheme,
): void {
  if (!Number.isFinite(baseR) || baseR <= 0) {
    return;
  }

  const r = baseR;
  setLineJoinSafe(ctx, 'miter');
  setMiterLimitSafe(ctx, 2.5);

  if (floorTheme.floor === 1) {
    // 1F 残灯外庭 (courtyard): bilateral short upturned lantern eave hooks + bottom hanging warm lantern diamond bead
    setLineCapSafe(ctx, 'round');
    ctx.beginPath();
    for (let side = -1; side <= 1; side += 2) {
      ctx.moveTo(side * r * 0.9, r * 0.14);
      ctx.lineTo(side * r * 1.06, r * 0.14);
      ctx.lineTo(side * r * 1.15, r * 0.01);
      ctx.moveTo(side * r * 1.04, r * 0.14);
      ctx.lineTo(side * r * 1.04, r * 0.25);
    }
    ctx.strokeStyle = floorTheme.bannerSecondaryRim;
    ctx.lineWidth = 1.3;
    ctx.stroke();

    // Bottom lantern suspension stem & finial collar
    ctx.beginPath();
    ctx.moveTo(0, r * 0.93);
    ctx.lineTo(0, r * 0.99);
    ctx.moveTo(-r * 0.07, r * 0.98);
    ctx.lineTo(r * 0.07, r * 0.98);
    ctx.strokeStyle = floorTheme.seamPrimaryHex;
    ctx.lineWidth = 1.2;
    ctx.stroke();

    // Warm micro-lantern diamond bead suspended below bottom apex
    ctx.beginPath();
    traceDiamond(ctx, 0, r * 1.09, r * 0.1, r * 0.105);
    ctx.fillStyle = floorTheme.seamPrimaryHex;
    ctx.fill();
    return;
  }

  if (floorTheme.floor === 2) {
    // 2F 残碑回廊 (cloister): asymmetric chipped stepped stele brackets flanking upper & lower diagonal shoulders
    setLineCapSafe(ctx, 'round');
    ctx.beginPath();
    // Upper-left stepped broken-stele shoulder
    ctx.moveTo(-r * 0.24, -r * 0.92);
    ctx.lineTo(-r * 0.44, -r * 0.78);
    ctx.lineTo(-r * 0.52, -r * 0.86);
    ctx.lineTo(-r * 0.68, -r * 0.64);
    ctx.lineTo(-r * 0.76, -r * 0.46);
    // Upper-right fractured stele shoulder (deliberate broken-slab asymmetry)
    ctx.moveTo(r * 0.26, -r * 0.94);
    ctx.lineTo(r * 0.48, -r * 0.88);
    ctx.lineTo(r * 0.52, -r * 0.74);
    ctx.lineTo(r * 0.68, -r * 0.62);
    // Lower-left chipped stele foot
    ctx.moveTo(-r * 0.84, r * 0.34);
    ctx.lineTo(-r * 0.66, r * 0.6);
    ctx.lineTo(-r * 0.56, r * 0.78);
    ctx.lineTo(-r * 0.34, r * 0.88);
    ctx.lineTo(-r * 0.24, r * 0.98);
    // Lower-right notched broken-stele slab
    ctx.moveTo(r * 0.88, r * 0.28);
    ctx.lineTo(r * 0.76, r * 0.5);
    ctx.lineTo(r * 0.84, r * 0.6);
    ctx.lineTo(r * 0.56, r * 0.84);
    ctx.lineTo(r * 0.46, r * 0.78);
    ctx.lineTo(r * 0.22, r * 0.98);
    ctx.strokeStyle = floorTheme.bannerSecondaryRim;
    ctx.lineWidth = 1.3;
    ctx.stroke();

    // Secondary weathered-slate chisel fracture ticks
    ctx.beginPath();
    ctx.moveTo(-r * 0.52, -r * 0.86);
    ctx.lineTo(-r * 0.46, -r * 0.96);
    ctx.moveTo(r * 0.84, r * 0.6);
    ctx.lineTo(r * 0.94, r * 0.56);
    ctx.strokeStyle = floorTheme.seamSecondaryHex;
    ctx.lineWidth = 1.1;
    ctx.stroke();
    return;
  }

  if (floorTheme.floor === 3) {
    // 3F 镇碑古庭 (seal_court): 4-cardinal rectilinear bronze hui-wen square corner clamps embracing the diamond
    const innerR = r * 0.95;
    const outerR = r * 1.11;
    const halfW = r * 0.2;
    const hookW = r * 0.1;
    const hookR = r * 1.03;

    setLineCapSafe(ctx, 'square');
    ctx.beginPath();
    // Top & bottom hui-wen square corner clamps
    for (let dir = -1; dir <= 1; dir += 2) {
      ctx.moveTo(-hookW, dir * hookR);
      ctx.lineTo(-hookW, dir * innerR);
      ctx.lineTo(-halfW, dir * innerR);
      ctx.lineTo(-halfW, dir * outerR);
      ctx.lineTo(halfW, dir * outerR);
      ctx.lineTo(halfW, dir * innerR);
      ctx.lineTo(hookW, dir * innerR);
      ctx.lineTo(hookW, dir * hookR);
    }
    // Left & right hui-wen square corner clamps
    for (let side = -1; side <= 1; side += 2) {
      ctx.moveTo(side * hookR, -hookW);
      ctx.lineTo(side * innerR, -hookW);
      ctx.lineTo(side * innerR, -halfW);
      ctx.lineTo(side * outerR, -halfW);
      ctx.lineTo(side * outerR, halfW);
      ctx.lineTo(side * innerR, halfW);
      ctx.lineTo(side * innerR, hookW);
      ctx.lineTo(side * hookR, hookW);
    }
    ctx.strokeStyle = floorTheme.bannerSecondaryRim;
    ctx.lineWidth = 1.25;
    ctx.stroke();

    // Recessed warm ochre bronze seal pins centered on each cardinal clamp
    const pinPos = r * 1.06;
    const pinSpan = r * 0.04;
    ctx.beginPath();
    ctx.moveTo(-pinSpan, -pinPos);
    ctx.lineTo(pinSpan, -pinPos);
    ctx.moveTo(-pinSpan, pinPos);
    ctx.lineTo(pinSpan, pinPos);
    ctx.moveTo(-pinPos, -pinSpan);
    ctx.lineTo(-pinPos, pinSpan);
    ctx.moveTo(pinPos, -pinSpan);
    ctx.lineTo(pinPos, pinSpan);
    ctx.strokeStyle = floorTheme.seamSecondaryHex;
    ctx.lineWidth = 1.15;
    ctx.stroke();
    return;
  }

  if (floorTheme.floor === 4) {
    // 4F 蚀渊暗渠 (aqueduct): bottom sluice-grate bar + 3 vertical weir teeth & bilateral side louver grates
    setLineCapSafe(ctx, 'round');
    ctx.beginPath();
    // Bottom horizontal sluice-grate bar
    ctx.moveTo(-r * 0.34, r * 1.05);
    ctx.lineTo(r * 0.34, r * 1.05);
    // 3 vertical weir teeth crossing the bottom sluice bar
    ctx.moveTo(-r * 0.22, r * 0.93);
    ctx.lineTo(-r * 0.22, r * 1.14);
    ctx.moveTo(0, r * 0.97);
    ctx.lineTo(0, r * 1.17);
    ctx.moveTo(r * 0.22, r * 0.93);
    ctx.lineTo(r * 0.22, r * 1.14);
    ctx.strokeStyle = floorTheme.bannerSecondaryRim;
    ctx.lineWidth = 1.3;
    ctx.stroke();

    // Bilateral side aqueduct culvert grates (vertical rail + 3 short horizontal louver teeth per side)
    ctx.beginPath();
    for (let side = -1; side <= 1; side += 2) {
      ctx.moveTo(side * r * 1.04, -r * 0.08);
      ctx.lineTo(side * r * 1.04, r * 0.34);
      ctx.moveTo(side * r * 0.96, -r * 0.02);
      ctx.lineTo(side * r * 1.12, -r * 0.02);
      ctx.moveTo(side * r * 0.96, r * 0.13);
      ctx.lineTo(side * r * 1.12, r * 0.13);
      ctx.moveTo(side * r * 0.96, r * 0.28);
      ctx.lineTo(side * r * 1.12, r * 0.28);
    }
    ctx.strokeStyle = floorTheme.seamSecondaryHex;
    ctx.lineWidth = 1.15;
    ctx.stroke();
    return;
  }

  // 5F 幽鸣钟廊 (bell_gallery): bilateral symmetric twin crescent-moon bell resonance arcs (zero-alloc polyline fallback via traceArcSafe)
  const arcShift = r * 0.52;
  const rOuter = r * 0.65;
  const rInner = r * 0.52;

  setLineCapSafe(ctx, 'round');
  ctx.beginPath();
  traceArcSafe(ctx, arcShift, 0, rOuter, -Math.PI * 0.34, Math.PI * 0.34, false, true, 8);
  traceArcSafe(ctx, -arcShift, 0, rOuter, Math.PI * 0.66, Math.PI * 1.34, false, true, 8);
  ctx.strokeStyle = floorTheme.bannerSecondaryRim;
  ctx.lineWidth = 1.35;
  ctx.stroke();

  ctx.beginPath();
  traceArcSafe(ctx, arcShift, 0, rInner, -Math.PI * 0.26, Math.PI * 0.26, false, true, 6);
  traceArcSafe(ctx, -arcShift, 0, rInner, Math.PI * 0.74, Math.PI * 1.26, false, true, 6);
  ctx.strokeStyle = floorTheme.seamSecondaryHex;
  ctx.lineWidth = 1.15;
  ctx.stroke();
}

/**
 * Draws the 1F–5F CVD/monochrome-legible architectural framing motif flanking the arrive banner studs.
 * Strictly stays inside `[innerX + 1, outerX - 1] x [-halfH + 4, halfH - 4]` with zero heap allocations
 * and never emits `fill()` with `floorTheme.bannerSecondaryRim` in the flank zone.
 */
function drawArriveFloorFlankMotif(
  ctx: CanvasRenderingContext2D,
  floorTheme: FloorEntranceTheme,
  innerX: number,
  outerX: number,
  studR: number,
  halfH: number,
  primaryRim: string,
): void {
  const xStart = innerX + studR + 2;
  const xLimit = outerX - 1;
  const availSpan = xLimit - xStart;
  if (availSpan < 6) {
    return;
  }

  const maxY = Math.min(18, Math.max(10, halfH - 6));
  const motifStroke = floorTheme.bannerSecondaryRim;

  if (floorTheme.floor === 1) {
    // 1F 残灯外庭: Terraced courtyard eave brackets (stepped upturned timber eave hooks)
    const span = Math.min(availSpan * 0.84, 28);
    const xEnd = xStart + span;
    const h2 = Math.min(clamp(span * 0.56, 6.5, 13.5), (maxY - 7) / 0.72);
    const h1 = Math.min(clamp(span * 0.36, 4.0, 9.0), h2 * 0.7);
    const step1X = xStart + span * 0.42;
    const step2X = xStart + span * 0.8;

    setLineCapSafe(ctx, 'round');
    setLineJoinSafe(ctx, 'miter');
    setMiterLimitSafe(ctx, 2.5);
    ctx.beginPath();
    for (let side = -1; side <= 1; side += 2) {
      // Upper stepped upturned eave bracket
      ctx.moveTo(side * xStart, -7);
      ctx.lineTo(side * step1X, -7);
      ctx.lineTo(side * step1X, -7 - h1 * 0.48);
      ctx.lineTo(side * step2X, -7 - h1 * 0.48);
      ctx.lineTo(side * xEnd, -7 - h2 * 0.72);
      // Lower mirrored eave bracket
      ctx.moveTo(side * xStart, 7);
      ctx.lineTo(side * step1X, 7);
      ctx.lineTo(side * step1X, 7 + h1 * 0.48);
      ctx.lineTo(side * step2X, 7 + h1 * 0.48);
      ctx.lineTo(side * xEnd, 7 + h2 * 0.72);
      // Vertical timber corbel strut linking upper & lower eaves
      ctx.moveTo(side * step1X, -7);
      ctx.lineTo(side * step1X, 7);
    }
    ctx.strokeStyle = motifStroke;
    ctx.lineWidth = 1.35;
    ctx.stroke();

    // Upturned eave-tip accent ticks
    ctx.beginPath();
    for (let side = -1; side <= 1; side += 2) {
      ctx.moveTo(side * step2X, -7 - h1 * 0.48);
      ctx.lineTo(side * xEnd, -7 - h2 * 0.72);
      ctx.moveTo(side * step2X, 7 + h1 * 0.48);
      ctx.lineTo(side * xEnd, 7 + h2 * 0.72);
    }
    ctx.strokeStyle = primaryRim;
    ctx.lineWidth = 1.1;
    ctx.stroke();
    return;
  }

  if (floorTheme.floor === 2) {
    // 2F 残碑回廊: Chiseled broken-stele cap pillars (asymmetric notched monolithic slab end-caps)
    const slabW = Math.min(availSpan * 0.42, clamp(availSpan * 0.34, 5.5, 11.5));
    const slabH = Math.min(clamp(availSpan * 0.58, 9.0, 16.0), maxY);
    const xOuter = xLimit;
    const xInner = Math.max(xStart, xOuter - slabW);
    const actualW = xOuter - xInner;

    setLineJoinSafe(ctx, 'miter');
    setMiterLimitSafe(ctx, 2.5);
    for (let side = -1; side <= 1; side += 2) {
      ctx.beginPath();
      ctx.moveTo(side * xInner, slabH * 0.86);
      ctx.lineTo(side * xOuter, slabH * 0.86);
      ctx.lineTo(side * xOuter, -slabH * 0.54);
      ctx.lineTo(side * (xInner + actualW * 0.58), -slabH * 0.32);
      ctx.lineTo(side * (xInner + actualW * 0.28), -slabH);
      ctx.lineTo(side * xInner, -slabH * 0.76);
      ctx.closePath();
      ctx.fillStyle = PALETTE.inkDeep;
      ctx.fill();
      ctx.strokeStyle = motifStroke;
      ctx.lineWidth = 1.35;
      ctx.stroke();
    }

    // Internal chiseled stele fracture crack & carved notch
    setLineCapSafe(ctx, 'round');
    ctx.beginPath();
    for (let side = -1; side <= 1; side += 2) {
      const xMid = xInner + actualW * 0.46;
      const jog = Math.min(1.5, actualW * 0.18);
      ctx.moveTo(side * xMid, -slabH * 0.22);
      ctx.lineTo(side * (xMid + jog), slabH * 0.12);
      ctx.lineTo(side * (xMid - jog * 0.6), slabH * 0.46);
    }
    ctx.strokeStyle = primaryRim;
    ctx.lineWidth = 1.1;
    ctx.stroke();
    return;
  }

  if (floorTheme.floor === 3) {
    // 3F 镇碑古庭: Bronze hui-wen key-fret finials (stepped rectilinear bronze seal fret spirals)
    const span = Math.min(availSpan * 0.78, 26);
    const xEnd = xStart + span;
    const u = Math.min(clamp(span * 0.3, 2.8, 6.0), (maxY - 7) / 1.75);
    if (u < 1.2) {
      return;
    }

    setLineCapSafe(ctx, 'square');
    setLineJoinSafe(ctx, 'miter');
    setMiterLimitSafe(ctx, 2.5);
    ctx.beginPath();
    for (let side = -1; side <= 1; side += 2) {
      for (let vDir = -1; vDir <= 1; vDir += 2) {
        const y0 = vDir * 7;
        const yOuter = vDir * (7 + u * 1.75);
        const yInner1 = vDir * (7 + u * 0.38);
        const yInner2 = vDir * (7 + u * 1.08);
        const xIn1 = xStart + u * 0.82;
        const xIn2 = Math.max(xIn1 + 1.2, xEnd - u * 0.72);
        ctx.moveTo(side * xStart, y0);
        ctx.lineTo(side * xStart, yOuter);
        ctx.lineTo(side * xEnd, yOuter);
        ctx.lineTo(side * xEnd, yInner1);
        ctx.lineTo(side * xIn1, yInner1);
        ctx.lineTo(side * xIn1, yInner2);
        ctx.lineTo(side * xIn2, yInner2);
      }
    }
    ctx.strokeStyle = motifStroke;
    ctx.lineWidth = 1.3;
    ctx.stroke();

    // Central vertical bronze seal pin clamping the rail
    setLineCapSafe(ctx, 'round');
    ctx.beginPath();
    const xPin = xStart + span * 0.5;
    for (let side = -1; side <= 1; side += 2) {
      ctx.moveTo(side * xPin, -3.8);
      ctx.lineTo(side * xPin, 3.8);
    }
    ctx.strokeStyle = primaryRim;
    ctx.lineWidth = 1.25;
    ctx.stroke();
    return;
  }

  if (floorTheme.floor === 4) {
    // 4F 蚀渊暗渠: Aqueduct sluice-gate culvert grate + suspended corrode-droplet weir notches
    const span = Math.min(availSpan * 0.86, 30);
    const xEnd = xStart + span;
    const gateH = Math.min(clamp(span * 0.56, 8.5, 16.0), maxY);
    const chamferX = Math.min(span * 0.22, 4.2);
    const yFrame = gateH * 0.72;
    const xMid = xStart + span * 0.5;

    setLineJoinSafe(ctx, 'miter');
    setMiterLimitSafe(ctx, 2.5);
    // Chamfered dark-stone aqueduct culvert frame filled per side so bounds stay off viewport center
    for (let side = -1; side <= 1; side += 2) {
      ctx.beginPath();
      ctx.moveTo(side * xStart, -5.2);
      ctx.lineTo(side * (xStart + chamferX), -yFrame);
      ctx.lineTo(side * (xEnd - chamferX), -yFrame);
      ctx.lineTo(side * xEnd, -5.2);
      ctx.lineTo(side * xEnd, 5.2);
      ctx.lineTo(side * (xEnd - chamferX), yFrame);
      ctx.lineTo(side * (xStart + chamferX), yFrame);
      ctx.lineTo(side * xStart, 5.2);
      ctx.closePath();
      ctx.fillStyle = PALETTE.inkDeep;
      ctx.fill();
      ctx.strokeStyle = motifStroke;
      ctx.lineWidth = 1.3;
      ctx.stroke();
    }

    // 3 parallel vertical sluice-grate louver ribs inside each culvert opening
    setLineCapSafe(ctx, 'round');
    ctx.beginPath();
    const rib1 = xStart + span * 0.28;
    const rib2 = xMid;
    const rib3 = xStart + span * 0.72;
    const ribH = yFrame - 1.2;
    for (let side = -1; side <= 1; side += 2) {
      ctx.moveTo(side * rib1, -ribH);
      ctx.lineTo(side * rib1, ribH);
      ctx.moveTo(side * rib2, -ribH);
      ctx.lineTo(side * rib2, ribH);
      ctx.moveTo(side * rib3, -ribH);
      ctx.lineTo(side * rib3, ribH);
    }
    ctx.strokeStyle = motifStroke;
    ctx.lineWidth = 1.2;
    ctx.stroke();

    // Horizontal weir tie-bar + suspended corrode-droplet tears (filled in primaryRim, never bannerSecondaryRim)
    ctx.beginPath();
    for (let side = -1; side <= 1; side += 2) {
      ctx.moveTo(side * rib1, 0);
      ctx.lineTo(side * rib3, 0);
    }
    ctx.strokeStyle = primaryRim;
    ctx.lineWidth = 1.15;
    ctx.stroke();

    const dropW = Math.min(2.2, span * 0.16);
    const dropTop = yFrame + 0.4;
    const dropBot = Math.min(maxY, gateH);
    const dropMidY = (dropTop + dropBot) * 0.5;
    for (let side = -1; side <= 1; side += 2) {
      ctx.beginPath();
      // Lower suspended corrode drop
      ctx.moveTo(side * xMid, dropTop);
      ctx.lineTo(side * (xMid + dropW), dropMidY);
      ctx.lineTo(side * xMid, dropBot);
      ctx.lineTo(side * (xMid - dropW), dropMidY);
      ctx.closePath();
      // Upper mirrored weir notch bead
      ctx.moveTo(side * xMid, -dropTop);
      ctx.lineTo(side * (xMid + dropW), -dropMidY);
      ctx.lineTo(side * xMid, -dropBot);
      ctx.lineTo(side * (xMid - dropW), -dropMidY);
      ctx.closePath();
      ctx.fillStyle = primaryRim;
      ctx.fill();
    }
    return;
  }

  // 5F 幽鸣钟廊: Resonant bell-gallery crescent-moon arcs & harmonic ripple ticks + twin chime beads
  const maxRadX = xLimit - innerX - 1.5;
  const r2 = Math.min(clamp((xLimit - innerX) * 0.72, studR + 3.2, 16.5), maxRadX, maxY - 2);
  const r1 = Math.max(studR + 1.2, Math.min(r2 - 2.0, r2 * 0.68));
  if (r2 <= studR + 2.0) {
    return;
  }

  setLineCapSafe(ctx, 'round');
  ctx.beginPath();
  // Right-side outer & inner resonant bell crescent arcs
  traceArcSafe(ctx, innerX, 0, r2, -Math.PI * 0.36, Math.PI * 0.36, false, true, 8);
  traceArcSafe(ctx, innerX, 0, r1, -Math.PI * 0.28, Math.PI * 0.28, false, true, 6);
  // Left-side mirrored outer & inner resonant bell crescent arcs
  traceArcSafe(ctx, -innerX, 0, r2, Math.PI * 0.64, Math.PI * 1.36, false, true, 8);
  traceArcSafe(ctx, -innerX, 0, r1, Math.PI * 0.72, Math.PI * 1.28, false, true, 6);
  ctx.strokeStyle = motifStroke;
  ctx.lineWidth = 1.35;
  ctx.stroke();

  // Harmonic acoustic ripple ticks between inner & outer bell arcs
  const tickCos = 0.81; // cos(36 deg)
  const tickSin = 0.59; // sin(36 deg)
  ctx.beginPath();
  for (let side = -1; side <= 1; side += 2) {
    for (let vDir = -1; vDir <= 1; vDir += 2) {
      ctx.moveTo(side * (innerX + r1 * tickCos), vDir * r1 * tickSin);
      ctx.lineTo(side * (innerX + r2 * tickCos), vDir * r2 * tickSin);
    }
  }
  ctx.strokeStyle = primaryRim;
  ctx.lineWidth = 1.15;
  ctx.stroke();

  // Twin hanging-bell chime beads flanking outer crescent horns (filled in primaryRim, never bannerSecondaryRim)
  const dotR = 1.5;
  const dotX = innerX + r2 * 0.5;
  const dotY = Math.min(maxY - dotR - 0.5, r2 * 0.84);
  ctx.beginPath();
  for (let side = -1; side <= 1; side += 2) {
    traceArcSafe(ctx, side * dotX, -dotY, dotR, 0, Math.PI * 2, false, true, 6);
    traceArcSafe(ctx, side * dotX, dotY, dotR, 0, Math.PI * 2, false, true, 6);
  }
  ctx.fillStyle = primaryRim;
  ctx.fill();
}

/**
 * Renders the carved Eastern Boss crown crest seated atop `-halfH` with a floor-distinct
 * 1F–5F architectural finial tip. Drawn strictly inside `[-crownHalfW, crownHalfW] x [topY - crownH, topY]`.
 * Uses `PALETTE.dangerCoral`, `PALETTE.amberPrimary`, `PALETTE.inkDeep`, and stroked `floorTheme.bannerSecondaryRim`
 * (never stroking `PALETTE.amberBright` or filling `floorTheme.bannerSecondaryRim`) to stay 100%
 * compatible with compact studless banner checks.
 */
function drawBossArriveCrownCrest(
  ctx: CanvasRenderingContext2D,
  topY: number,
  crownHalfW: number,
  crownH: number,
  floorTheme: FloorEntranceTheme,
): void {
  if (crownH < 8 || crownHalfW < 14) {
    return;
  }

  // 1. Carved dark-ink Eastern crown pedestal + crimson rim
  setLineJoinSafe(ctx, 'miter');
  setMiterLimitSafe(ctx, 2.5);
  ctx.beginPath();
  traceBossCrownPedestal(ctx, topY, crownHalfW, crownH * 0.82);
  ctx.fillStyle = PALETTE.inkDeep;
  ctx.fill();
  ctx.strokeStyle = PALETTE.dangerCoral;
  ctx.lineWidth = 1.8;
  ctx.stroke();

  // 2. Floor-distinct architectural finial tip crowning the Boss pedestal
  setLineCapSafe(ctx, 'round');
  ctx.beginPath();
  if (floorTheme.floor === 1) {
    // 1F 残灯外庭: Upturned pagoda courtyard double-eave finial
    ctx.moveTo(-crownHalfW * 0.9, topY - crownH * 0.62);
    ctx.lineTo(-crownHalfW * 0.52, topY - crownH * 0.44);
    ctx.lineTo(0, topY - crownH);
    ctx.lineTo(crownHalfW * 0.52, topY - crownH * 0.44);
    ctx.lineTo(crownHalfW * 0.9, topY - crownH * 0.62);
    ctx.moveTo(-crownHalfW * 0.42, topY - crownH * 0.24);
    ctx.lineTo(crownHalfW * 0.42, topY - crownH * 0.24);
  } else if (floorTheme.floor === 2) {
    // 2F 残碑回廊: Asymmetric notched broken-stele monolith finial
    ctx.moveTo(-crownHalfW * 0.62, topY - crownH * 0.18);
    ctx.lineTo(-crownHalfW * 0.62, topY - crownH * 0.74);
    ctx.lineTo(-crownHalfW * 0.14, topY - crownH);
    ctx.lineTo(crownHalfW * 0.18, topY - crownH * 0.62);
    ctx.lineTo(crownHalfW * 0.58, topY - crownH * 0.78);
    ctx.lineTo(crownHalfW * 0.58, topY - crownH * 0.18);
    ctx.moveTo(-crownHalfW * 0.24, topY - crownH * 0.26);
    ctx.lineTo(-crownHalfW * 0.24, topY - crownH * 0.64);
  } else if (floorTheme.floor === 3) {
    // 3F 镇碑古庭: Rectilinear bronze hui-wen key-fret battlement lintel
    setLineCapSafe(ctx, 'square');
    ctx.moveTo(-crownHalfW * 0.72, topY - crownH * 0.22);
    ctx.lineTo(-crownHalfW * 0.72, topY - crownH * 0.72);
    ctx.lineTo(-crownHalfW * 0.34, topY - crownH * 0.72);
    ctx.lineTo(-crownHalfW * 0.34, topY - crownH);
    ctx.lineTo(crownHalfW * 0.34, topY - crownH);
    ctx.lineTo(crownHalfW * 0.34, topY - crownH * 0.72);
    ctx.lineTo(crownHalfW * 0.72, topY - crownH * 0.72);
    ctx.lineTo(crownHalfW * 0.72, topY - crownH * 0.22);
    ctx.moveTo(-crownHalfW * 0.2, topY - crownH * 0.52);
    ctx.lineTo(crownHalfW * 0.2, topY - crownH * 0.52);
  } else if (floorTheme.floor === 4) {
    // 4F 蚀渊暗渠: Carved aqueduct culvert arch + 3-rib sluice grate + keystone weir notch
    ctx.moveTo(-crownHalfW * 0.76, topY - crownH * 0.2);
    ctx.lineTo(-crownHalfW * 0.52, topY - crownH * 0.88);
    ctx.lineTo(-crownHalfW * 0.14, topY - crownH * 0.88);
    ctx.lineTo(0, topY - crownH);
    ctx.lineTo(crownHalfW * 0.14, topY - crownH * 0.88);
    ctx.lineTo(crownHalfW * 0.52, topY - crownH * 0.88);
    ctx.lineTo(crownHalfW * 0.76, topY - crownH * 0.2);
    // 3 vertical sluice-grate louver bars inside the culvert arch
    ctx.moveTo(-crownHalfW * 0.3, topY - crownH * 0.22);
    ctx.lineTo(-crownHalfW * 0.3, topY - crownH * 0.84);
    ctx.moveTo(0, topY - crownH * 0.56);
    ctx.lineTo(0, topY - crownH * 0.96);
    ctx.moveTo(crownHalfW * 0.3, topY - crownH * 0.22);
    ctx.lineTo(crownHalfW * 0.3, topY - crownH * 0.84);
  } else {
    // 5F 幽鸣钟廊: Upturned resonant bell-gallery crescent-moon cradle + twin harmonic ticks
    const arcR = Math.min(crownHalfW * 0.42, crownH * 0.56);
    traceArcSafe(ctx, 0, topY - crownH, arcR, Math.PI * 0.06, Math.PI * 0.94, false, true, 8);
    ctx.moveTo(-crownHalfW * 0.68, topY - crownH * 0.44);
    ctx.lineTo(-crownHalfW * 0.46, topY - crownH * 0.62);
    ctx.moveTo(crownHalfW * 0.68, topY - crownH * 0.44);
    ctx.lineTo(crownHalfW * 0.46, topY - crownH * 0.62);
  }
  ctx.strokeStyle = floorTheme.bannerSecondaryRim;
  ctx.lineWidth = 1.4;
  ctx.stroke();

  // 3. Central gilded Boss seal jewel & inner arch accent (amberPrimary, never amberBright)
  const jewelR = Math.max(2.1, crownH * 0.16);
  ctx.beginPath();
  traceDiamond(ctx, 0, topY - crownH * 0.36, jewelR, jewelR);
  ctx.fillStyle = PALETTE.amberPrimary;
  ctx.fill();
}

/**
 * Renders the restrained, monochrome-distinct 1F–5F architectural micro-crest centered along
 * the normal arrive banner divider (`isSubtitleLess === false`, `dividerY = 6`) or top-rail
 * (`isSubtitleLess === true`, `dividerY = -halfH + 9.5` at compact `0.85` scale).
 *
 * Strictly gated by callers to `!isBoss && floorTheme !== null` so Boss & legacy (`floor === null`)
 * paths remain 100% bit-identical. Uses ONLY `floorTheme.bannerDividerStroke`,
 * `floorTheme.bannerSecondaryRim`, and `PALETTE.inkDeep` with zero heap allocations.
 */
function drawNormalArriveFloorDividerCrest(
  ctx: CanvasRenderingContext2D,
  floorTheme: FloorEntranceTheme,
  ruleHalfW: number,
  dividerY: number,
  isSubtitleLess: boolean,
): void {
  if (!Number.isFinite(ruleHalfW) || !Number.isFinite(dividerY) || ruleHalfW <= 0) {
    return;
  }

  setLineCapSafe(ctx, 'round');
  setLineJoinSafe(ctx, 'miter');
  setMiterLimitSafe(ctx, 2.5);

  if (!isSubtitleLess) {
    const gapX = 8.5;
    if (ruleHalfW < 16) {
      // Plain divider line fallback when interior width is too narrow for the split crest
      ctx.beginPath();
      ctx.moveTo(-ruleHalfW, dividerY);
      ctx.lineTo(ruleHalfW, dividerY);
      ctx.strokeStyle = floorTheme.bannerDividerStroke;
      ctx.lineWidth = 1.0;
      ctx.stroke();
      return;
    }

    // Split horizontal divider wings cleanly framing the centered 1F–5F architectural micro-crest
    ctx.beginPath();
    ctx.moveTo(-ruleHalfW, dividerY);
    ctx.lineTo(-gapX, dividerY);
    ctx.moveTo(gapX, dividerY);
    ctx.lineTo(ruleHalfW, dividerY);
    ctx.strokeStyle = floorTheme.bannerDividerStroke;
    ctx.lineWidth = 1.0;
    ctx.stroke();
  } else {
    if (ruleHalfW < 10) {
      return;
    }
    // Restrained flanking top-rail hairlines anchoring the compact subtitle-less micro-crest
    const tickInnerX = 7.2;
    const tickOuterX = Math.min(ruleHalfW, 13.5);
    if (tickOuterX > tickInnerX + 1) {
      ctx.beginPath();
      ctx.moveTo(-tickOuterX, dividerY);
      ctx.lineTo(-tickInnerX, dividerY);
      ctx.moveTo(tickInnerX, dividerY);
      ctx.lineTo(tickOuterX, dividerY);
      ctx.strokeStyle = floorTheme.bannerDividerStroke;
      ctx.lineWidth = 1.0;
      ctx.stroke();
    }
  }

  const s = isSubtitleLess ? 0.85 : 1.0;
  const floor = floorTheme.floor;

  if (floor === 1) {
    // 1F 残灯外庭 (courtyard): symmetric vertical lantern ember diamond + horizontal eaves cap ticks
    const rx = 2.8 * s;
    const ry = (isSubtitleLess ? 2.9 : 3.4) * s;
    setLineJoinSafe(ctx, 'round');
    ctx.beginPath();
    traceDiamond(ctx, 0, dividerY, rx, ry);
    ctx.fillStyle = PALETTE.inkDeep;
    ctx.fill();
    ctx.strokeStyle = floorTheme.bannerSecondaryRim;
    ctx.lineWidth = 1.15;
    ctx.stroke();
    setLineJoinSafe(ctx, 'miter');

    const eaveY = dividerY - ry;
    ctx.beginPath();
    ctx.moveTo(-4.2 * s, eaveY);
    ctx.lineTo(-1.3 * s, eaveY);
    ctx.moveTo(1.3 * s, eaveY);
    ctx.lineTo(4.2 * s, eaveY);
    ctx.strokeStyle = floorTheme.bannerSecondaryRim;
    ctx.lineWidth = 1.15;
    ctx.stroke();
    return;
  }

  if (floor === 2) {
    // 2F 残碑回廊 (cloister): twin vertical stele pillar bars linked by a recessed stepped notched lintel
    const pillarX = 3.2 * s;
    const topY = dividerY - 2.8 * s;
    const botY = dividerY + 2.8 * s;
    const lintelY = dividerY - 1.6 * s;
    const notchY = dividerY - 0.5 * s;
    const notchHalfX = 1.1 * s;

    ctx.beginPath();
    ctx.moveTo(-pillarX, topY);
    ctx.lineTo(-pillarX, botY);
    ctx.moveTo(pillarX, topY);
    ctx.lineTo(pillarX, botY);
    ctx.moveTo(-pillarX, lintelY);
    ctx.lineTo(-notchHalfX, lintelY);
    ctx.lineTo(-notchHalfX, notchY);
    ctx.lineTo(notchHalfX, notchY);
    ctx.lineTo(notchHalfX, lintelY);
    ctx.lineTo(pillarX, lintelY);
    ctx.strokeStyle = floorTheme.bannerSecondaryRim;
    ctx.lineWidth = 1.25;
    ctx.stroke();
    return;
  }

  if (floor === 3) {
    // 3F 镇碑古庭 (seal_court): chamfered square bronze seal frame + centered micro-square seal dot
    const sealHalfW = 3.4 * s;
    const sealHalfH = 3.0 * s;
    const sealChamfer = 1.1 * s;
    ctx.beginPath();
    traceChamferedRect(
      ctx,
      -sealHalfW,
      dividerY - sealHalfH,
      sealHalfW * 2,
      sealHalfH * 2,
      sealChamfer,
    );
    ctx.fillStyle = PALETTE.inkDeep;
    ctx.fill();
    ctx.strokeStyle = floorTheme.bannerSecondaryRim;
    ctx.lineWidth = 1.2;
    ctx.stroke();

    const dotHalf = 0.55 * s;
    ctx.beginPath();
    ctx.moveTo(-dotHalf, dividerY - dotHalf);
    ctx.lineTo(dotHalf, dividerY - dotHalf);
    ctx.lineTo(dotHalf, dividerY + dotHalf);
    ctx.lineTo(-dotHalf, dividerY + dotHalf);
    ctx.closePath();
    ctx.fillStyle = floorTheme.bannerSecondaryRim;
    ctx.fill();
    return;
  }

  if (floor === 4) {
    // 4F 蚀渊暗渠 (aqueduct): concave water-arch culvert chevron + centered single water-drop diamond
    ctx.beginPath();
    ctx.moveTo(-5.2 * s, dividerY + 1.6 * s);
    ctx.lineTo(-2.2 * s, dividerY - 1.8 * s);
    ctx.lineTo(0, dividerY + 0.2 * s);
    ctx.lineTo(2.2 * s, dividerY - 1.8 * s);
    ctx.lineTo(5.2 * s, dividerY + 1.6 * s);
    ctx.strokeStyle = floorTheme.bannerSecondaryRim;
    ctx.lineWidth = 1.25;
    ctx.stroke();

    ctx.beginPath();
    traceDiamond(ctx, 0, dividerY + 2.2 * s, 1.2 * s, 1.5 * s);
    ctx.fillStyle = floorTheme.bannerSecondaryRim;
    ctx.fill();
    return;
  }

  // 5F 幽鸣钟廊 (bell_gallery): downward ceremonial bronze bell rim arc/polyline + centered harmonic clapper diamond
  const bellR = 3.0 * s;
  const bellCy = dividerY + 0.2 * s;
  const bellStartAngle = Math.PI * 1.08;
  const bellEndAngle = Math.PI * 1.92;
  const lipY = dividerY + 2.6 * s;

  ctx.beginPath();
  ctx.moveTo(-4.8 * s, lipY);
  ctx.lineTo(
    Math.cos(bellStartAngle) * bellR,
    bellCy + Math.sin(bellStartAngle) * bellR,
  );
  traceArcSafe(ctx, 0, bellCy, bellR, bellStartAngle, bellEndAngle, false, false, 8);
  ctx.lineTo(4.8 * s, lipY);
  ctx.strokeStyle = floorTheme.bannerSecondaryRim;
  ctx.lineWidth = 1.25;
  ctx.stroke();

  ctx.beginPath();
  traceDiamond(ctx, 0, dividerY + 1.6 * s, 1.2 * s, 1.4 * s);
  ctx.fillStyle = floorTheme.bannerSecondaryRim;
  ctx.fill();
}

/**
 * Traces a floor-distinct atmospheric wipe mote silhouette centered at `(0, 0)` with zero heap allocations.
 * Preserves classic 4-vertex symmetric diamond geometry when `floor === null` or `floor === 1`.
 */
function traceFloorMoteShape(
  ctx: CanvasRenderingContext2D,
  floor: BattleEntranceFloor | null,
  rx: number,
  ry: number,
): void {
  if (floor === null || floor === 1) {
    // Baseline & 1F 残灯外庭: crisp warm lantern diamond (4-vertex symmetric diamond)
    traceDiamond(ctx, 0, 0, rx, ry);
    return;
  }
  if (floor === 2) {
    // 2F 残碑回廊: chipped vertical stele shard (asymmetric 5-vertex fractured stone sliver)
    ctx.moveTo(-rx * 0.88, -ry * 0.42);
    ctx.lineTo(rx * 0.46, -ry * 0.96);
    ctx.lineTo(rx * 1.0, -ry * 0.12);
    ctx.lineTo(rx * 0.24, ry * 0.94);
    ctx.lineTo(-rx * 0.94, ry * 0.56);
    ctx.closePath();
    return;
  }
  if (floor === 3) {
    // 3F 镇碑古庭: carved chamfered bronze seal square tile (8-vertex chamfered square)
    const side = Math.max(1.6, Math.min(rx, ry * 1.38));
    traceChamferedRect(ctx, -side, -side, side * 2, side * 2, side * 0.34);
    return;
  }
  if (floor === 4) {
    // 4F 蚀渊暗渠: caustic water-droplet kite/chevron (4-vertex sleek asymmetric droplet)
    ctx.moveTo(rx * 1.15, 0);
    ctx.lineTo(-rx * 0.32, -ry * 0.96);
    ctx.lineTo(-rx * 0.78, 0);
    ctx.lineTo(-rx * 0.32, ry * 0.96);
    ctx.closePath();
    return;
  }
  // 5F 幽鸣钟廊: harmonic crescent chime sliver (6-vertex concave crescent wave flake)
  ctx.moveTo(rx * 0.98, -ry * 0.72);
  ctx.lineTo(rx * 0.18, -ry * 0.98);
  ctx.lineTo(-rx * 0.92, 0);
  ctx.lineTo(rx * 0.18, ry * 0.98);
  ctx.lineTo(rx * 0.98, ry * 0.72);
  ctx.lineTo(-rx * 0.12, 0);
  ctx.closePath();
}

/**
 * Draws the subtle, restrained 1F–5F calligraphic peak seam architectural crest (and optional
 * Boss double-rim carved sovereign peak seal) strictly inside `[safePad, width - safePad] x
 * [safePad, height - safePad]` and `[width * 0.12, width * 0.88]`.
 *
 * Uses stroke-only linework modulated by `globalAlpha <= 0.32` (photosensitivity safe, zero
 * runtime `withAlpha`, zero heap allocations, 100% hostile-ctx safe).
 */
function drawWipePeakSeamCrest(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  seamY: number,
  seamProximity: number,
  baseAlpha: number,
  isBoss: boolean,
  floorTheme: FloorEntranceTheme,
  seamPrimaryHex: string,
  seamSecondaryHex: string,
): void {
  const safePad = VIEWPORT.safePadding;
  const minInsetX = Math.max(safePad, width * 0.12) + 2;
  const minInsetY = safePad + 2;
  const maxHalfX = width * 0.5 - minInsetX;
  const maxHalfY = height * 0.5 - minInsetY;
  if (maxHalfX < 10 || maxHalfY < 8) {
    return;
  }

  const cx = width * 0.5;
  const w = Math.min(maxHalfX, clamp(width * 0.16, 24, 124));
  const h = Math.min(maxHalfY, 22);
  const floor = floorTheme.floor;

  setLineCapSafe(ctx, floor === 3 ? 'square' : 'round');
  setLineJoinSafe(ctx, 'miter');
  setMiterLimitSafe(ctx, 2.5);

  // 1. Secondary recessed floor architectural filigree (reuses caller's 0.24 seam secondary alpha)
  ctx.strokeStyle = seamSecondaryHex;
  ctx.lineWidth = 1.15;
  ctx.beginPath();
  if (floor === 1) {
    // 1F 残灯外庭: central lantern suspension cord + bottom tassel + inner eave lintel ticks
    const lanternR = Math.min(h * 0.44, w * 0.26);
    ctx.moveTo(cx, seamY - h * 0.86);
    ctx.lineTo(cx, seamY - lanternR);
    ctx.moveTo(cx, seamY + lanternR);
    ctx.lineTo(cx, seamY + h * 0.86);
    const tickIn = lanternR + 2.5;
    const tickOut = w * 0.52;
    if (tickOut > tickIn + 1) {
      ctx.moveTo(cx - tickIn, seamY);
      ctx.lineTo(cx - tickOut, seamY);
      ctx.moveTo(cx + tickIn, seamY);
      ctx.lineTo(cx + tickOut, seamY);
    }
  } else if (floor === 2) {
    // 2F 残碑回廊: flanking vertical notched hairline stele crack bars
    ctx.moveTo(cx - w * 0.48, seamY - h * 0.56);
    ctx.lineTo(cx - w * 0.43, seamY - h * 0.04);
    ctx.lineTo(cx - w * 0.5, seamY + h * 0.58);
    ctx.moveTo(cx + w * 0.46, seamY - h * 0.58);
    ctx.lineTo(cx + w * 0.51, seamY + h * 0.06);
    ctx.lineTo(cx + w * 0.44, seamY + h * 0.54);
  } else if (floor === 3) {
    // 3F 镇碑古庭: recessed bronze seal interior cross-bars + outer key-fret return pins
    const sealHalf = Math.min(h * 0.52, w * 0.28);
    const x0 = sealHalf + w * 0.14;
    const innerY = h * 0.26;
    ctx.moveTo(cx - sealHalf * 0.56, seamY);
    ctx.lineTo(cx + sealHalf * 0.56, seamY);
    ctx.moveTo(cx, seamY - sealHalf * 0.56);
    ctx.lineTo(cx, seamY + sealHalf * 0.56);
    const xPin = x0 + (w - x0) * 0.76;
    ctx.moveTo(cx - xPin, seamY - innerY);
    ctx.lineTo(cx - xPin, seamY + innerY);
    ctx.moveTo(cx + xPin, seamY - innerY);
    ctx.lineTo(cx + xPin, seamY + innerY);
  } else if (floor === 4) {
    // 4F 蚀渊暗渠: horizontal mid-weir tie bar + 3 suspended caustic droplet ticks
    const railW = w * 0.94;
    const railH = h * 0.54;
    const dropW = Math.min(2.6, w * 0.08);
    const dropTop = seamY + railH + 0.8;
    const dropBot = seamY + h * 0.92;
    const dropMid = (dropTop + dropBot) * 0.5;
    ctx.moveTo(cx - railW * 0.64, seamY);
    ctx.lineTo(cx + railW * 0.64, seamY);
    if (dropBot > dropTop + 0.5) {
      for (let k = -1; k <= 1; k += 1) {
        const dx = k * railW * 0.32;
        ctx.moveTo(cx + dx, dropTop);
        ctx.lineTo(cx + dx + dropW, dropMid);
        ctx.lineTo(cx + dx, dropBot);
        ctx.lineTo(cx + dx - dropW, dropMid);
        ctx.closePath();
      }
    }
  } else {
    // 5F 幽鸣钟廊: central chime clapper tick + harmonic horizontal resonance bridges
    const rOuter = Math.min(h * 0.92, w * 0.44);
    const rInner = rOuter * 0.62;
    const arcShift = Math.min(w * 0.38, Math.max(2, w - rOuter));
    const rBell = Math.min(h * 0.56, w * 0.34);
    ctx.moveTo(cx, seamY - rBell * 0.64);
    ctx.lineTo(cx, seamY + rBell * 0.64);
    const bridgeIn = rBell * 0.92;
    const bridgeOut = arcShift + rInner * 0.55;
    for (let side = -1; side <= 1; side += 2) {
      if (bridgeOut > bridgeIn + 1) {
        ctx.moveTo(cx + side * bridgeIn, seamY);
        ctx.lineTo(cx + side * bridgeOut, seamY);
      }
      const nodeX = cx + side * (arcShift + rInner * 0.24);
      ctx.moveTo(nodeX, seamY - rInner * 0.36);
      ctx.lineTo(nodeX, seamY + rInner * 0.36);
    }
  }
  ctx.stroke();

  // 2. Primary 1F–5F architectural peak seam crest (restrained <= 0.32 alpha)
  writeGlobalAlphaSafe(ctx, baseAlpha * seamProximity * (isBoss ? 0.32 : 0.26));
  ctx.strokeStyle = seamPrimaryHex;
  ctx.lineWidth = 1.45;
  ctx.beginPath();
  if (floor === 1) {
    // 1F 残灯外庭: courtyard upturned eave brackets + central suspended lantern diamond
    const lanternR = Math.min(h * 0.44, w * 0.26);
    for (let side = -1; side <= 1; side += 2) {
      ctx.moveTo(cx + side * w * 0.24, seamY - h * 0.46);
      ctx.lineTo(cx + side * w * 0.68, seamY - h * 0.46);
      ctx.lineTo(cx + side * w, seamY - h * 0.84);

      ctx.moveTo(cx + side * w * 0.24, seamY + h * 0.46);
      ctx.lineTo(cx + side * w * 0.68, seamY + h * 0.46);
      ctx.lineTo(cx + side * w, seamY + h * 0.84);

      ctx.moveTo(cx + side * w * 0.68, seamY - h * 0.46);
      ctx.lineTo(cx + side * w * 0.68, seamY + h * 0.46);
    }
    traceDiamond(ctx, cx, seamY, lanternR * 0.78, lanternR);
  } else if (floor === 2) {
    // 2F 残碑回廊: asymmetric stepped broken-stele slab brackets + central vertical jagged fracture
    ctx.moveTo(cx - w, seamY + h * 0.52);
    ctx.lineTo(cx - w, seamY - h * 0.62);
    ctx.lineTo(cx - w * 0.62, seamY - h * 0.84);
    ctx.lineTo(cx - w * 0.42, seamY - h * 0.44);
    ctx.lineTo(cx - w * 0.22, seamY - h * 0.44);

    ctx.moveTo(cx + w, seamY - h * 0.52);
    ctx.lineTo(cx + w, seamY + h * 0.64);
    ctx.lineTo(cx + w * 0.58, seamY + h * 0.86);
    ctx.lineTo(cx + w * 0.36, seamY + h * 0.42);
    ctx.lineTo(cx + w * 0.22, seamY + h * 0.42);

    ctx.moveTo(cx - w * 0.04, seamY - h * 0.86);
    ctx.lineTo(cx + w * 0.06, seamY - h * 0.28);
    ctx.lineTo(cx - w * 0.07, seamY + h * 0.16);
    ctx.lineTo(cx + w * 0.04, seamY + h * 0.86);
  } else if (floor === 3) {
    // 3F 镇碑古庭: carved square bronze seal center + rectilinear hui-wen key-fret meander returns
    const sealHalf = Math.min(h * 0.52, w * 0.28);
    const x0 = sealHalf + w * 0.14;
    const xIn = x0 + (w - x0) * 0.48;
    const fretH = h * 0.68;
    const innerY = h * 0.26;

    ctx.moveTo(cx - sealHalf, seamY - sealHalf);
    ctx.lineTo(cx + sealHalf, seamY - sealHalf);
    ctx.lineTo(cx + sealHalf, seamY + sealHalf);
    ctx.lineTo(cx - sealHalf, seamY + sealHalf);
    ctx.closePath();

    for (let side = -1; side <= 1; side += 2) {
      ctx.moveTo(cx + side * x0, seamY - innerY);
      ctx.lineTo(cx + side * x0, seamY - fretH);
      ctx.lineTo(cx + side * w, seamY - fretH);
      ctx.lineTo(cx + side * w, seamY + fretH);
      ctx.lineTo(cx + side * x0, seamY + fretH);
      ctx.lineTo(cx + side * x0, seamY + innerY);
      ctx.lineTo(cx + side * xIn, seamY + innerY);
      ctx.lineTo(cx + side * xIn, seamY - innerY);
    }
  } else if (floor === 4) {
    // 4F 蚀渊暗渠: recessed beveled aqueduct culvert rails + 5 vertical sluice-grate louver bars
    const railW = w * 0.94;
    const railH = h * 0.54;
    const chamfer = Math.min(w * 0.16, 10);

    ctx.moveTo(cx - railW, seamY - railH * 0.45);
    ctx.lineTo(cx - railW + chamfer, seamY - railH);
    ctx.lineTo(cx + railW - chamfer, seamY - railH);
    ctx.lineTo(cx + railW, seamY - railH * 0.45);

    ctx.moveTo(cx - railW, seamY + railH * 0.45);
    ctx.lineTo(cx - railW + chamfer, seamY + railH);
    ctx.lineTo(cx + railW - chamfer, seamY + railH);
    ctx.lineTo(cx + railW, seamY + railH * 0.45);

    for (let k = -2; k <= 2; k += 1) {
      const lx = cx + k * railW * 0.32;
      ctx.moveTo(lx, seamY - railH);
      ctx.lineTo(lx, seamY + railH);
    }
  } else {
    // 5F 幽鸣钟廊: concentric twin-arc harmonic bell-gallery crescent waves (zero-alloc polyline fallback via traceArcSafe)
    const rOuter = Math.min(h * 0.92, w * 0.44);
    const rInner = rOuter * 0.62;
    const arcShift = Math.min(w * 0.38, Math.max(2, w - rOuter));
    const rBell = Math.min(h * 0.56, w * 0.34);

    traceArcSafe(ctx, cx + arcShift, seamY, rOuter, -Math.PI * 0.38, Math.PI * 0.38, false, true, 8);
    traceArcSafe(ctx, cx + arcShift, seamY, rInner, -Math.PI * 0.3, Math.PI * 0.3, false, true, 6);
    traceArcSafe(ctx, cx - arcShift, seamY, rOuter, Math.PI * 0.62, Math.PI * 1.38, false, true, 8);
    traceArcSafe(ctx, cx - arcShift, seamY, rInner, Math.PI * 0.7, Math.PI * 1.3, false, true, 6);
    traceArcSafe(ctx, cx, seamY - rBell * 0.18, rBell, Math.PI * 1.18, Math.PI * 1.82, false, true, 6);
    traceArcSafe(ctx, cx, seamY + rBell * 0.18, rBell, Math.PI * 0.18, Math.PI * 0.82, false, true, 6);
  }
  ctx.stroke();

  // 3. Boss Sovereign Peak Seal: restrained double-rim carved sovereign diamond framing the crest (alpha <= 0.32)
  if (isBoss) {
    const sealRy = Math.min(h * 0.92, w * 0.56);
    const sealRx = Math.min(w * 0.72, sealRy * 1.28);
    const innerRx = sealRx * 0.72;
    const innerRy = sealRy * 0.72;
    const prongIn = sealRx + 2.5;
    const prongOut = Math.min(w, sealRx + Math.max(4, w * 0.18));

    setLineCapSafe(ctx, 'round');
    ctx.strokeStyle = PALETTE.dangerCoral;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    traceDiamond(ctx, cx, seamY, sealRx, sealRy);
    if (prongOut > prongIn + 0.5) {
      ctx.moveTo(cx - prongIn, seamY);
      ctx.lineTo(cx - prongOut, seamY);
      ctx.moveTo(cx + prongIn, seamY);
      ctx.lineTo(cx + prongOut, seamY);
    }
    const bevelX = sealRx * 0.62;
    const bevelY = sealRy * 0.56;
    const bevelLen = Math.min(3.5, sealRy * 0.22);
    for (let sx = -1; sx <= 1; sx += 2) {
      for (let sy = -1; sy <= 1; sy += 2) {
        ctx.moveTo(cx + sx * (bevelX - bevelLen), seamY + sy * (bevelY + bevelLen * 0.6));
        ctx.lineTo(cx + sx * bevelX, seamY + sy * bevelY);
        ctx.lineTo(cx + sx * (bevelX + bevelLen * 0.6), seamY + sy * (bevelY - bevelLen));
      }
    }
    ctx.stroke();

    writeGlobalAlphaSafe(ctx, baseAlpha * seamProximity * 0.28);
    ctx.strokeStyle = PALETTE.amberPrimary;
    ctx.lineWidth = 1.15;
    ctx.beginPath();
    traceDiamond(ctx, cx, seamY, innerRx, innerRy);
    ctx.stroke();
  }
}

/**
 * Complete Canvas2D entry-point primitive guard for battle entrance rendering.
 * Validates all 14 required Canvas2D drawing primitives before any `ctx.save()` is called.
 */
function hasBattleEntranceDrawPrimitives(ctx: unknown): ctx is CanvasRenderingContext2D {
  if (ctx === null || ctx === undefined || typeof ctx !== 'object') {
    return false;
  }
  try {
    const c = ctx as Partial<CanvasRenderingContext2D>;
    return (
      typeof c.save === 'function' &&
      typeof c.restore === 'function' &&
      typeof c.translate === 'function' &&
      typeof c.scale === 'function' &&
      typeof c.rotate === 'function' &&
      typeof c.beginPath === 'function' &&
      typeof c.closePath === 'function' &&
      typeof c.moveTo === 'function' &&
      typeof c.lineTo === 'function' &&
      typeof c.fill === 'function' &&
      typeof c.stroke === 'function' &&
      typeof c.fillRect === 'function' &&
      typeof c.fillText === 'function' &&
      typeof c.strokeText === 'function'
    );
  } catch {
    return false;
  }
}

function hasSafeViewportDimensions(width: number, height: number): boolean {
  return (
    Number.isFinite(width) &&
    Number.isFinite(height) &&
    width > 0 &&
    height > 0 &&
    Number.isFinite(width * 1.25) &&
    Number.isFinite(height * 1.25)
  );
}

function drawOutlinedText(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  fillColor: string,
  strokeWidth: number,
  maxWidth: number,
): void {
  if (typeof ctx.strokeText === 'function') {
    ctx.strokeStyle = PALETTE.inkDeep;
    ctx.lineWidth = Math.max(1, strokeWidth);
    setLineJoinSafe(ctx, 'round');
    setMiterLimitSafe(ctx, 2);
    ctx.strokeText(text, x, y, maxWidth);
  }
  if (typeof ctx.fillText === 'function') {
    ctx.fillStyle = fillColor;
    ctx.fillText(text, x, y, maxWidth);
  }
}

function createEmptyBand(index: number): InkBrushBand {
  return {
    direction: index % 2 === 0 ? 1 : -1,
    staggerIn: 0,
    staggerOut: 0,
    tooth0: 0.4,
    tooth1: 0.7,
    tooth2: 0.5,
    tooth3: 0.8,
    tooth4: 0.45,
    useAbyss: index % 2 === 0,
    rimTone: 0,
  };
}

function createEmptyAshMote(): AshMote {
  return {
    baseX: 0.5,
    baseY: 0.5,
    driftX: 0.25,
    swirlAmpY: 16,
    swirlFreq: 5,
    swirlPhase: 0,
    size: 3,
    stretch: 1.5,
    angle: 0,
    spin: 2,
    toneIndex: 0,
    peakAlpha: 0.8,
    lifeOffset: 0,
  };
}

function resolveSeed(
  rawSeed: unknown,
  isBoss: boolean,
  enemyName: string,
  floor: BattleEntranceFloor | null,
  px: number,
  py: number,
  ex: number,
  ey: number,
): number {
  if (typeof rawSeed === 'number' && Number.isFinite(rawSeed)) {
    return rawSeed >>> 0;
  }
  const floorSuffix = floor !== null ? `:F${floor}` : '';
  const tag = `${isBoss ? 'B' : 'N'}:${px.toFixed(2)},${py.toFixed(2)}>${ex.toFixed(2)},${ey.toFixed(2)}:${enemyName}${floorSuffix}`;
  return hashVisualSeed(tag);
}

/**
 * Zero-per-frame-allocation Canvas2D director driving the staged explore -> battle entrance.
 */
export class BattleEntranceDirector {
  private active = false;
  private mode: BattleEntranceMode = 'normal';
  private isBoss = false;
  private fastNonBoss = false;
  private floor: BattleEntranceFloor | null = null;
  private elapsedMs = 0;
  private totalMs = 0;
  private playerX = 0;
  private playerY = 0;
  private enemyX = 0;
  private enemyY = 0;
  private enemyName = '';
  private roundLabel = DEFAULT_ROUND_LABEL;
  private seed = 0x51a7c0de;
  private activeMoteCount = 0;

  private bannerMeasureCtx: CanvasRenderingContext2D | null = null;
  private bannerMeasureGlobalEpoch = -1;
  private bannerMeasureCtxEpoch = -1;
  private bannerMeasureResetToken = 0;
  private bannerMainText = '';
  private bannerMainFont = '';
  private bannerMainWidth = -1;
  private bannerSubText = '';
  private bannerSubFont = '';
  private bannerSubWidth = -1;

  private readonly enemyPosRef: MutablePoint2D = { x: 0, y: 0 };
  private readonly bands: InkBrushBand[];
  private readonly motes: AshMote[];
  private readonly snapshot: MutableBattleEntranceSnapshot;

  constructor() {
    this.bands = new Array<InkBrushBand>(BAND_COUNT);
    for (let i = 0; i < BAND_COUNT; i++) {
      this.bands[i] = createEmptyBand(i);
    }

    this.motes = new Array<AshMote>(MAX_ASH_MOTES);
    for (let i = 0; i < MAX_ASH_MOTES; i++) {
      this.motes[i] = createEmptyAshMote();
    }

    this.snapshot = {
      active: false,
      mode: 'normal',
      phase: 'idle',
      renderScene: 'battle',
      inputLocked: false,
      elapsedMs: 0,
      totalMs: 0,
      cameraZoom: 1,
      cameraFocusX: 0,
      cameraFocusY: 0,
      enemyWorldPos: this.enemyPosRef,
      alertProgress: 0,
      wipeProgress: 0,
      allySlideX: 0,
      allyBackSlideX: 0,
      foeSlideX: 0,
      foeBackSlideX: 0,
      unitAlpha: 1,
      plateOffsetY: 0,
      plateAlpha: 1,
      bannerAlpha: 0,
      bannerScale: 1,
      hudAlpha: 1,
    };

    this.populateVisualPools(this.seed, false);
  }

  public start(options: BattleEntranceStartOptions): void {
    if (options === null || options === undefined || typeof options !== 'object') {
      return;
    }

    let rawPlayerX: unknown;
    let rawPlayerY: unknown;
    let rawEnemyX: unknown;
    let rawEnemyY: unknown;
    let rawIsBoss: unknown;
    let rawFloor: unknown;
    let rawReducedMotion: unknown;
    let rawFastNonBoss: unknown;
    let rawEnemyName: unknown;
    let rawRoundLabel: unknown;
    let rawSeed: unknown;
    try {
      const rawPlayerPos: unknown = options.playerWorldPos;
      if (rawPlayerPos !== null && rawPlayerPos !== undefined && typeof rawPlayerPos === 'object') {
        rawPlayerX = (rawPlayerPos as Point2D).x;
        rawPlayerY = (rawPlayerPos as Point2D).y;
      }
      const rawEnemyPos: unknown = options.enemyWorldPos;
      if (rawEnemyPos !== null && rawEnemyPos !== undefined && typeof rawEnemyPos === 'object') {
        rawEnemyX = (rawEnemyPos as Point2D).x;
        rawEnemyY = (rawEnemyPos as Point2D).y;
      }
      rawIsBoss = options.isBoss;
      rawFloor = options.floor;
      rawReducedMotion = options.reducedMotion;
      rawFastNonBoss = options.fastNonBoss;
      rawEnemyName = options.enemyName;
      rawRoundLabel = options.roundLabel;
      rawSeed = options.seed;
    } catch {
      return;
    }

    const px = finiteOr(rawPlayerX, 0);
    const py = finiteOr(rawPlayerY, 0);
    const ex = finiteOr(rawEnemyX, px);
    const ey = finiteOr(rawEnemyY, py);

    const isBoss = rawIsBoss === true;
    const floor = resolveEntranceFloor(rawFloor as number | undefined);
    const mode: BattleEntranceMode = rawReducedMotion ? 'reduced' : isBoss ? 'boss' : 'normal';
    const fastNonBoss = rawFastNonBoss === true && !isBoss;

    this.isBoss = isBoss;
    this.floor = floor;
    this.mode = mode;
    this.fastNonBoss = fastNonBoss;
    const timings = this.getActiveTimings();

    this.totalMs = timings.totalMs;
    this.elapsedMs = 0;
    this.active = true;
    this.playerX = px;
    this.playerY = py;
    this.enemyX = ex;
    this.enemyY = ey;
    this.enemyPosRef.x = ex;
    this.enemyPosRef.y = ey;

    const rawName = typeof rawEnemyName === 'string' ? rawEnemyName.trim() : '';
    this.enemyName = rawName;

    const rawLabel = typeof rawRoundLabel === 'string' ? rawRoundLabel.trim() : '';
    this.roundLabel =
      rawLabel.length > 0
        ? rawLabel
        : isBoss
          ? DEFAULT_BOSS_ROUND_LABEL
          : DEFAULT_ROUND_LABEL;

    this.seed = resolveSeed(rawSeed, isBoss, rawName, floor, px, py, ex, ey);
    this.activeMoteCount =
      mode === 'reduced' ? 0 : mode === 'boss' ? MAX_ASH_MOTES : NORMAL_ASH_MOTES;

    this.resetBannerMeasureCache();
    this.populateVisualPools(this.seed, isBoss);
    this.recomputeSnapshot();
  }

  /**
   * Advance the entrance sequence by `dtSec` seconds.
   * Returns `true` while active OR on the exact frame the sequence finishes so callers redraw once more.
   */
  public update(dtSec: number): boolean {
    if (!this.active) {
      return false;
    }

    if (Number.isFinite(dtSec) && dtSec > 0) {
      this.elapsedMs += dtSec * 1000;
    }

    if (this.elapsedMs >= this.totalMs) {
      this.elapsedMs = this.totalMs;
      this.active = false;
      this.resetBannerMeasureCache();
      this.recomputeSnapshot();
      return true;
    }

    this.recomputeSnapshot();
    return true;
  }

  /**
   * Immediately skips an active entrance sequence, unlocking input and settling to battle idle.
   * Returns `true` if an active sequence was skipped, `false` if already idle.
   */
  public skip(): boolean {
    if (!this.active) {
      return false;
    }
    this.elapsedMs = this.totalMs;
    this.active = false;
    this.resetBannerMeasureCache();
    this.recomputeSnapshot();
    return true;
  }

  public reset(): void {
    this.active = false;
    this.mode = 'normal';
    this.isBoss = false;
    this.fastNonBoss = false;
    this.floor = null;
    this.elapsedMs = 0;
    this.totalMs = 0;
    this.playerX = 0;
    this.playerY = 0;
    this.enemyX = 0;
    this.enemyY = 0;
    this.enemyPosRef.x = 0;
    this.enemyPosRef.y = 0;
    this.enemyName = '';
    this.roundLabel = DEFAULT_ROUND_LABEL;
    this.activeMoteCount = 0;
    this.resetBannerMeasureCache();
    this.recomputeSnapshot();
  }

  /**
   * Clears cached banner text measurement metrics, detaches the cached `CanvasRenderingContext2D`
   * reference, and releases cached Canvas2D banner gradients & circuit-breaker failure latches via
   * `disposeBattleEntranceCaches(ctx)` without interrupting an active entrance sequence
   * (e.g., on canvas `contextrestored`).
   * When `ctx` is provided, only clears that context's cached metrics and gradients.
   */
  public invalidateRenderCaches(ctx?: CanvasRenderingContext2D | null): void {
    if (ctx === undefined || ctx === null || this.bannerMeasureCtx === ctx) {
      this.resetBannerMeasureCache();
    }
    disposeBattleEntranceCaches(ctx);
  }

  private resetBannerMeasureCache(): void {
    this.bannerMeasureResetToken += 1;
    this.bannerMeasureCtx = null;
    this.bannerMeasureGlobalEpoch = -1;
    this.bannerMeasureCtxEpoch = -1;
    this.bannerMainText = '';
    this.bannerMainFont = '';
    this.bannerMainWidth = -1;
    this.bannerSubText = '';
    this.bannerSubFont = '';
    this.bannerSubWidth = -1;
  }

  public isActive(): boolean {
    return this.active;
  }

  public isInputLocked(): boolean {
    return this.snapshot.inputLocked;
  }

  public getFloor(): BattleEntranceFloor | null {
    return this.floor;
  }

  /**
   * Returns the reused internal snapshot view updated in-place for zero GC churn.
   */
  public getSnapshot(): BattleEntranceSnapshot {
    return this.snapshot;
  }

  /**
   * Draws the Eastern seal-diamond `!` exclamation mark above the triggered enemy during explore alert.
   */
  public drawExploreAlert(
    ctx: CanvasRenderingContext2D,
    enemyScreenX: number,
    enemyScreenY: number,
    tileSize: number,
    width: number,
    height: number,
  ): void {
    if (!hasBattleEntranceDrawPrimitives(ctx) || !this.active || this.snapshot.renderScene !== 'explore') {
      return;
    }
    if (
      !Number.isFinite(enemyScreenX) ||
      !Number.isFinite(enemyScreenY) ||
      !Number.isFinite(tileSize) ||
      tileSize <= 0 ||
      !hasSafeViewportDimensions(width, height)
    ) {
      return;
    }

    const p = clamp(this.snapshot.alertProgress, 0, 1);
    const isReduced = this.mode === 'reduced';
    const isBoss = this.isBoss;
    const baseR = clamp(tileSize * 0.36, 15, 28) * (isBoss ? 1.14 : 1.0);

    let popScale = 1.0;
    let liftY = 0;
    if (!isReduced) {
      if (p < 0.42) {
        popScale = 0.38 + 0.86 * easeOutCubic(p / 0.42);
      } else if (p < 0.72) {
        popScale = 1.24 - 0.28 * easeInOutQuad((p - 0.42) / 0.3);
      } else {
        popScale = 0.96 + 0.04 * easeOutQuad((p - 0.72) / 0.28);
      }
      liftY = -5 * easeOutCubic(clamp(p / 0.5, 0, 1));
    }

    const safePad = VIEWPORT.safePadding;
    const effPadX = Math.min(safePad, width * 0.16);
    const effPadY = Math.min(safePad, height * 0.16);
    const availHalfX = Math.min(width * 0.5, Math.max(0.5, width * 0.5 - effPadX));
    const availHalfY = Math.min(height * 0.5, Math.max(0.5, height * 0.5 - effPadY));
    const availHalf = Math.min(availHalfX, availHalfY);
    if (availHalf < 1) {
      return;
    }
    const localExtent = baseR * (isReduced ? (isBoss ? 1.58 : 1.48) : 1.86) + 3;
    const rawExtent = localExtent * popScale;
    const renderPopScale = rawExtent > availHalf ? popScale * (availHalf / rawExtent) : popScale;
    const rawClampMargin = Math.max(baseR * 1.55, localExtent * renderPopScale);
    const clampMarginX = Math.min(width * 0.5, rawClampMargin);
    const clampMarginY = Math.min(height * 0.5, rawClampMargin);

    const minX = effPadX + clampMarginX;
    const maxX = width - effPadX - clampMarginX;
    const cx = minX <= maxX ? clamp(enemyScreenX, minX, maxX) : width * 0.5;

    const targetY = enemyScreenY - tileSize * 0.85 + liftY;
    const minY = effPadY + clampMarginY;
    const maxY = height - effPadY - clampMarginY;
    const cy = minY <= maxY ? clamp(targetY, minY, maxY) : height * 0.5;

    const floorTheme = this.floor !== null ? FLOOR_ENTRANCE_THEMES[this.floor] : null;
    const rimColor = isBoss ? PALETTE.dangerCoral : PALETTE.amberBright;
    const accentColor = isBoss ? PALETTE.amberPrimary : PALETTE.foeOchre;
    const innerLineColor = isBoss
      ? ALERT_INNER_LINE_BOSS
      : floorTheme !== null
        ? floorTheme.alertInnerLine
        : ALERT_INNER_LINE_DEFAULT;
    const baseAlpha = readBaseAlphaSafe(ctx);

    ctx.save();
    try {
      ctx.translate(cx, cy);
      ctx.scale(renderPopScale, renderPopScale);
      setLineDashSafe(ctx, EMPTY_DASH);
      setLineJoinSafe(ctx, 'miter');
      setMiterLimitSafe(ctx, 2.5);

      // 1. Expanding resonance diamond pulse (suppressed in reducedMotion)
      if (!isReduced && p > 0.02 && p < 0.96) {
        const ringAlpha = (1 - p) * 0.72;
        const ringR = baseR * (1.02 + 0.82 * easeOutCubic(p));
        writeGlobalAlphaSafe(ctx, baseAlpha * ringAlpha);
        ctx.beginPath();
        traceDiamond(ctx, 0, 0, ringR, ringR);
        ctx.strokeStyle = isBoss ? PALETTE.dangerCoral : PALETTE.amberPrimary;
        ctx.lineWidth = isBoss ? 2.2 : 1.6;
        ctx.stroke();
        writeGlobalAlphaSafe(ctx, baseAlpha);
      }

      // 2. Boss outer crimson-gold double seal ring with cardinal corner ticks & corner-bracket crest
      if (isBoss) {
        const outerR = baseR * 1.26;
        ctx.beginPath();
        traceDiamond(ctx, 0, 0, outerR, outerR);
        ctx.strokeStyle = PALETTE.dangerCoral;
        ctx.lineWidth = 2.0;
        ctx.stroke();

        const midR = baseR * 1.12;
        ctx.beginPath();
        traceDiamond(ctx, 0, 0, midR, midR);
        ctx.strokeStyle = PALETTE.amberBright;
        ctx.lineWidth = 1.25;
        ctx.stroke();

        // Four subtle gilded cardinal prongs
        const prongIn = outerR * 0.98;
        const prongOut = outerR * 1.18;
        ctx.beginPath();
        ctx.moveTo(0, -prongIn);
        ctx.lineTo(0, -prongOut);
        ctx.moveTo(0, prongIn);
        ctx.lineTo(0, prongOut);
        ctx.moveTo(-prongIn, 0);
        ctx.lineTo(-prongOut, 0);
        ctx.moveTo(prongIn, 0);
        ctx.lineTo(prongOut, 0);
        ctx.strokeStyle = PALETTE.amberPrimary;
        ctx.lineWidth = 1.6;
        setLineCapSafe(ctx, 'round');
        ctx.stroke();

        // Concentric outer corner-bracket diamond crest + floor-distinct cardinal notch
        drawBossAlertCornerCrest(ctx, baseR, outerR, floorTheme);
      }

      // 3. Drop shadow + carved dark-ink seal diamond body
      ctx.beginPath();
      traceDiamond(ctx, 0, 2.5, baseR * 1.03, baseR * 1.03);
      ctx.fillStyle = SHADOW_ABYSS_72;
      ctx.fill();

      ctx.beginPath();
      traceDiamond(ctx, 0, 0, baseR, baseR);
      ctx.fillStyle = PALETTE.inkDeep;
      ctx.fill();
      ctx.strokeStyle = rimColor;
      ctx.lineWidth = isBoss ? 2.6 : 2.2;
      setLineJoinSafe(ctx, 'miter');
      setMiterLimitSafe(ctx, 2.5);
      ctx.stroke();

      // Recessed inner jade/gold hairline diamond
      ctx.beginPath();
      traceDiamond(ctx, 0, 0, baseR * 0.76, baseR * 0.76);
      ctx.strokeStyle = innerLineColor;
      ctx.lineWidth = 1.1;
      ctx.stroke();

      // 3b. Restrained 1F–5F architectural seal accent for normal encounters (skipped for Boss & floor === null)
      if (!isBoss && floorTheme !== null) {
        drawNormalAlertFloorAccent(ctx, baseR, floorTheme);
      }

      // 4. Twin shock-tick accents flanking upper-left & upper-right of the seal
      const tickSpread = isReduced ? 1.0 : 0.75 + 0.35 * easeOutCubic(p);
      const tickStartR = baseR * (isBoss ? 1.28 : 1.08);
      const tickLen = baseR * 0.44 * tickSpread;

      setLineCapSafe(ctx, 'round');
      // Upper outer twin ticks
      ctx.beginPath();
      ctx.moveTo(-tickStartR * 0.74, -tickStartR * 0.66);
      ctx.lineTo(-tickStartR * 0.74 - tickLen * 0.78, -tickStartR * 0.66 - tickLen * 0.72);
      ctx.moveTo(tickStartR * 0.74, -tickStartR * 0.66);
      ctx.lineTo(tickStartR * 0.74 + tickLen * 0.78, -tickStartR * 0.66 - tickLen * 0.72);
      ctx.strokeStyle = rimColor;
      ctx.lineWidth = isBoss ? 2.4 : 2.0;
      ctx.stroke();

      // Secondary lower-angle twin ticks
      ctx.beginPath();
      ctx.moveTo(-tickStartR * 0.94, -tickStartR * 0.22);
      ctx.lineTo(-tickStartR * 0.94 - tickLen * 0.72, -tickStartR * 0.22 - tickLen * 0.24);
      ctx.moveTo(tickStartR * 0.94, -tickStartR * 0.22);
      ctx.lineTo(tickStartR * 0.94 + tickLen * 0.72, -tickStartR * 0.22 - tickLen * 0.24);
      ctx.strokeStyle = accentColor;
      ctx.lineWidth = 1.6;
      ctx.stroke();

      // 5. Crisp serif "!" exclamation glyph (strictly >= 12px) with ink outline
      const fontPx = safeFontSize(baseR * 1.12);
      setFontSafe(ctx, `800 ${fontPx}px ${FONT_SERIF}`);
      setTextAlignSafe(ctx, 'center');
      setTextBaselineSafe(ctx, 'middle');
      drawOutlinedText(
        ctx,
        '!',
        0,
        1,
        isBoss ? PALETTE.amberBright : PALETTE.textPrimary,
        3.2,
        baseR * 1.6,
      );
    } finally {
      writeGlobalAlphaSafe(ctx, baseAlpha);
      ctx.restore();
    }
  }

  /**
   * Draws full-viewport wipe curtain during `'wipe'` and ceremonial round banner during `'arrive'`.
   */
  public drawOverlay(ctx: CanvasRenderingContext2D, width: number, height: number): void {
    if (!hasBattleEntranceDrawPrimitives(ctx) || !this.active || !hasSafeViewportDimensions(width, height)) {
      return;
    }

    if (this.snapshot.phase === 'wipe') {
      if (this.mode === 'reduced') {
        this.drawReducedWipe(ctx, width, height, this.snapshot.wipeProgress);
      } else {
        this.drawInkWashWipe(ctx, width, height, this.snapshot.wipeProgress);
      }
      return;
    }

    if (this.snapshot.phase === 'arrive' && this.snapshot.bannerAlpha > 0.01) {
      this.drawArriveBanner(ctx, width, height);
    }
  }

  /**
   * Pre-compiles alert, wipe curtain, and arrive banner Canvas2D paths/gradients/fonts on Frame 0
   * while leaving the director's prior state completely intact.
   */
  public prewarm(ctx: CanvasRenderingContext2D, width: number, height: number): void {
    if (!hasBattleEntranceDrawPrimitives(ctx) || !hasSafeViewportDimensions(width, height)) {
      return;
    }

    const prevActive = this.active;
    const prevMode = this.mode;
    const prevIsBoss = this.isBoss;
    const prevFastNonBoss = this.fastNonBoss;
    const prevFloor = this.floor;
    const prevElapsedMs = this.elapsedMs;
    const prevTotalMs = this.totalMs;
    const prevPlayerX = this.playerX;
    const prevPlayerY = this.playerY;
    const prevEnemyX = this.enemyX;
    const prevEnemyY = this.enemyY;
    const prevEnemyName = this.enemyName;
    const prevRoundLabel = this.roundLabel;
    const prevSeed = this.seed;
    const prevActiveMoteCount = this.activeMoteCount;

    try {
      // 1. Warm normal alert + wipe mid-sweep + wipe peak seam
      this.start({
        isBoss: false,
        reducedMotion: false,
        enemyWorldPos: { x: 8, y: 5 },
        playerWorldPos: { x: 5, y: 5 },
        seed: 0x1a2b3c4d,
      });
      this.elapsedMs = 110;
      this.recomputeSnapshot();
      this.drawExploreAlert(ctx, width * 0.5, height * 0.5, 48, width, height);

      this.elapsedMs = 310;
      this.recomputeSnapshot();
      this.drawOverlay(ctx, width, height);

      this.elapsedMs = MODE_TIMINGS.normal.wipeMidMs;
      this.recomputeSnapshot();
      this.drawOverlay(ctx, width, height);

      // 2. Warm boss alert + boss arrive banner with subtitle (halfH = 42) and subtitle-less (halfH = 29)
      this.start({
        isBoss: true,
        reducedMotion: false,
        enemyWorldPos: { x: 8, y: 5 },
        playerWorldPos: { x: 5, y: 5 },
        enemyName: PREWARM_BOSS_SUBTITLE,
        seed: 0x5d6e7f80,
      });
      this.elapsedMs = 160;
      this.recomputeSnapshot();
      this.drawExploreAlert(ctx, width * 0.5, height * 0.5, 48, width, height);

      this.elapsedMs = MODE_TIMINGS.boss.wipeEndMs + 220;
      this.recomputeSnapshot();
      this.drawOverlay(ctx, width, height);

      // Warm subtitle-less banner gradient (halfH = 29) & top-rail crest path so the first subtitle-less battle incurs 0 lazy gradient churn
      this.enemyName = '';
      this.floor = 1;
      this.drawOverlay(ctx, width, height);

      // 3. Warm reduced single-curtain wipe peak
      this.start({
        isBoss: false,
        reducedMotion: true,
        enemyWorldPos: { x: 8, y: 5 },
        playerWorldPos: { x: 5, y: 5 },
        seed: 0x99887766,
      });
      this.elapsedMs = MODE_TIMINGS.reduced.wipeMidMs;
      this.recomputeSnapshot();
      this.drawOverlay(ctx, width, height);
    } finally {
      this.active = prevActive;
      this.mode = prevMode;
      this.isBoss = prevIsBoss;
      this.fastNonBoss = prevFastNonBoss;
      this.floor = prevFloor;
      this.elapsedMs = prevElapsedMs;
      this.totalMs = prevTotalMs;
      this.playerX = prevPlayerX;
      this.playerY = prevPlayerY;
      this.enemyX = prevEnemyX;
      this.enemyY = prevEnemyY;
      this.enemyPosRef.x = prevEnemyX;
      this.enemyPosRef.y = prevEnemyY;
      this.enemyName = prevEnemyName;
      this.roundLabel = prevRoundLabel;
      this.seed = prevSeed;
      this.activeMoteCount = prevActiveMoteCount;
      this.resetBannerMeasureCache();
      this.populateVisualPools(prevSeed, prevIsBoss);
      this.recomputeSnapshot();
    }
  }

  private populateVisualPools(seed: number, isBoss: boolean): void {
    const rng = createVisualRng(seed);

    for (let i = 0; i < BAND_COUNT; i++) {
      const band = this.bands[i];
      if (band === undefined) continue;

      band.direction = i % 2 === 0 ? 1 : -1;
      // Stagger within [0..0.11] so every band finishes wipe-in by 0.45 and starts wipe-out after 0.54
      const centerBias = Math.abs(i - (BAND_COUNT - 1) * 0.5) / ((BAND_COUNT - 1) * 0.5);
      band.staggerIn = clamp(centerBias * 0.075 + rng() * 0.035, 0, 0.11);
      band.staggerOut = clamp((1 - centerBias) * 0.07 + rng() * 0.04, 0, 0.11);

      band.tooth0 = 0.25 + rng() * 0.55;
      band.tooth1 = 0.45 + rng() * 0.55;
      band.tooth2 = 0.2 + rng() * 0.6;
      band.tooth3 = 0.5 + rng() * 0.5;
      band.tooth4 = 0.25 + rng() * 0.55;
      band.useAbyss = i % 2 === 0;
      if (isBoss) {
        band.rimTone = i % 3 === 0 ? 2 : i % 2 === 0 ? 0 : 1;
      } else {
        band.rimTone = i % 2 === 0 ? 0 : 1;
      }
    }

    for (let i = 0; i < MAX_ASH_MOTES; i++) {
      const mote = this.motes[i];
      if (mote === undefined) continue;

      mote.baseX = -0.06 + rng() * 1.12;
      mote.baseY = 0.05 + rng() * 0.9;
      const dir = i % 2 === 0 ? 1 : -1;
      mote.driftX = dir * (0.18 + rng() * 0.36);
      mote.swirlAmpY = 10 + rng() * 26;
      mote.swirlFreq = 3.2 + rng() * 4.5;
      mote.swirlPhase = rng() * Math.PI * 2;
      mote.size = 2.0 + rng() * (isBoss ? 3.8 : 3.0);
      mote.stretch = 1.25 + rng() * 1.15;
      mote.angle = rng() * Math.PI * 2;
      mote.spin = (rng() - 0.5) * 7.5;
      const toneRoll = rng();
      if (toneRoll < 0.42) {
        mote.toneIndex = 0; // amberBright
      } else if (toneRoll < 0.74) {
        mote.toneIndex = 1; // clanEmber / elFire
      } else if (toneRoll < 0.94) {
        mote.toneIndex = 2; // textMuted ash
      } else {
        mote.toneIndex = 3; // jadeBright glint
      }
      mote.peakAlpha = 0.55 + rng() * 0.4;
      mote.lifeOffset = (rng() - 0.5) * 0.24;
    }
  }

  private getActiveTimings(): ModeTimings {
    if (this.fastNonBoss && !this.isBoss) {
      if (this.mode === 'normal') {
        return FAST_NON_BOSS_TIMINGS;
      }
      if (this.mode === 'reduced') {
        return FAST_REDUCED_NON_BOSS_TIMINGS;
      }
    }
    return MODE_TIMINGS[this.mode];
  }

  private recomputeSnapshot(): void {
    const snap = this.snapshot;
    const timings = this.getActiveTimings();

    snap.mode = this.mode;
    snap.elapsedMs = this.elapsedMs;
    snap.totalMs = this.totalMs;
    snap.enemyWorldPos = this.enemyPosRef;

    if (!this.active) {
      snap.active = false;
      snap.phase = 'idle';
      snap.renderScene = 'battle';
      snap.inputLocked = false;
      snap.cameraZoom = 1;
      snap.cameraFocusX = this.playerX;
      snap.cameraFocusY = this.playerY;
      snap.alertProgress = 0;
      snap.wipeProgress = 0;
      snap.allySlideX = 0;
      snap.allyBackSlideX = 0;
      snap.foeSlideX = 0;
      snap.foeBackSlideX = 0;
      snap.unitAlpha = 1;
      snap.plateOffsetY = 0;
      snap.plateAlpha = 1;
      snap.bannerAlpha = 0;
      snap.bannerScale = 1;
      snap.hudAlpha = 1;
      return;
    }

    snap.active = true;
    snap.inputLocked = true;

    const elapsed = this.elapsedMs;
    const isReduced = this.mode === 'reduced';
    const slideDist = timings.slideDistPx;

    if (elapsed < timings.alertEndMs) {
      snap.phase = 'alert';
      snap.renderScene = 'explore';
      snap.alertProgress = clamp(elapsed / timings.alertEndMs, 0, 1);
      snap.wipeProgress = 0;

      if (isReduced) {
        snap.cameraZoom = 1;
        snap.cameraFocusX = this.playerX;
        snap.cameraFocusY = this.playerY;
      } else {
        const zoomT = clamp(elapsed / timings.wipeMidMs, 0, 1);
        snap.cameraZoom = 1 + (timings.zoomMax - 1) * easeOutCubic(zoomT);
        const focusBlend = CAMERA_FOCUS_BLEND_MAX * easeOutCubic(snap.alertProgress);
        snap.cameraFocusX = this.playerX * (1 - focusBlend) + this.enemyX * focusBlend;
        snap.cameraFocusY = this.playerY * (1 - focusBlend) + this.enemyY * focusBlend;
      }

      snap.allySlideX = normalizeZero(-slideDist);
      snap.allyBackSlideX = normalizeZero(-slideDist);
      snap.foeSlideX = slideDist;
      snap.foeBackSlideX = slideDist;
      snap.unitAlpha = 0;
      snap.plateOffsetY = isReduced ? 0 : PLATE_DROP_OFFSET_PX;
      snap.plateAlpha = 0;
      snap.bannerAlpha = 0;
      snap.bannerScale = isReduced ? 1 : BANNER_START_SCALE;
      snap.hudAlpha = 0;
      return;
    }

    if (elapsed < timings.wipeEndMs) {
      const wipeDuration = Math.max(1, timings.wipeEndMs - timings.alertEndMs);
      const wp = clamp((elapsed - timings.alertEndMs) / wipeDuration, 0, 1);
      const isSecondHalf = wp >= 0.5;

      snap.phase = 'wipe';
      snap.wipeProgress = wp;
      snap.renderScene = isSecondHalf ? 'battle' : 'explore';

      if (!isSecondHalf) {
        snap.alertProgress = 1;
        if (isReduced) {
          snap.cameraZoom = 1;
          snap.cameraFocusX = this.playerX;
          snap.cameraFocusY = this.playerY;
        } else {
          const zoomT = clamp(elapsed / timings.wipeMidMs, 0, 1);
          snap.cameraZoom = 1 + (timings.zoomMax - 1) * easeOutCubic(zoomT);
          snap.cameraFocusX =
            this.playerX * (1 - CAMERA_FOCUS_BLEND_MAX) + this.enemyX * CAMERA_FOCUS_BLEND_MAX;
          snap.cameraFocusY =
            this.playerY * (1 - CAMERA_FOCUS_BLEND_MAX) + this.enemyY * CAMERA_FOCUS_BLEND_MAX;
        }
      } else {
        snap.alertProgress = 0;
        snap.cameraZoom = 1;
        snap.cameraFocusX = this.playerX;
        snap.cameraFocusY = this.playerY;
      }

      snap.allySlideX = normalizeZero(-slideDist);
      snap.allyBackSlideX = normalizeZero(-slideDist);
      snap.foeSlideX = slideDist;
      snap.foeBackSlideX = slideDist;
      if (isReduced && isSecondHalf) {
        const revealT = clamp((wp - 0.5) * 2, 0, 1);
        snap.unitAlpha = 1;
        snap.plateOffsetY = 0;
        snap.plateAlpha = 1;
        snap.bannerAlpha = 0;
        snap.bannerScale = 1;
        snap.hudAlpha = easeOutCubic(revealT);
      } else {
        snap.unitAlpha = 0;
        snap.plateOffsetY = isReduced ? 0 : PLATE_DROP_OFFSET_PX;
        snap.plateAlpha = 0;
        snap.bannerAlpha = 0;
        snap.bannerScale = isReduced ? 1 : BANNER_START_SCALE;
        snap.hudAlpha = 0;
      }
      return;
    }

    // Arrive phase: [wipeEndMs, totalMs)
    const arriveElapsed = Math.max(0, elapsed - timings.wipeEndMs);

    snap.phase = 'arrive';
    snap.renderScene = 'battle';
    snap.alertProgress = 0;
    snap.wipeProgress = 0;
    snap.cameraZoom = 1;
    snap.cameraFocusX = this.playerX;
    snap.cameraFocusY = this.playerY;

    if (isReduced) {
      snap.allySlideX = 0;
      snap.allyBackSlideX = 0;
      snap.foeSlideX = 0;
      snap.foeBackSlideX = 0;
      snap.plateOffsetY = 0;
      snap.bannerScale = 1;
      // Units, plates & HUD already revealed seamlessly during the 230..340ms reduced cross-dissolve;
      // keep locked at 1.0 across the exact 340.0ms wipe->arrive seam to prevent a 1-frame blackout flicker.
      snap.unitAlpha = 1;
      snap.plateAlpha = 1;
      snap.hudAlpha = 1;
    } else {
      const frontEase = easeOutCubic(clamp(arriveElapsed / timings.slideDurationMs, 0, 1));
      const backEase = easeOutCubic(
        clamp((arriveElapsed - timings.staggerMs) / timings.slideDurationMs, 0, 1),
      );
      snap.allySlideX = normalizeZero(-slideDist * (1 - frontEase));
      snap.allyBackSlideX = normalizeZero(-slideDist * (1 - backEase));
      snap.foeSlideX = normalizeZero(slideDist * (1 - frontEase));
      snap.foeBackSlideX = normalizeZero(slideDist * (1 - backEase));

      const plateT = clamp(arriveElapsed / timings.plateDurationMs, 0, 1);
      snap.plateOffsetY = normalizeZero(PLATE_DROP_OFFSET_PX * (1 - easeOutCubic(plateT)));

      const bannerInT = clamp(arriveElapsed / timings.bannerInMs, 0, 1);
      snap.bannerScale = BANNER_START_SCALE - (BANNER_START_SCALE - 1) * easeOutCubic(bannerInT);

      snap.unitAlpha = easeOutQuad(clamp(arriveElapsed / timings.unitFadeMs, 0, 1));
      snap.plateAlpha = easeOutQuad(clamp(arriveElapsed / timings.plateDurationMs, 0, 1));
      snap.hudAlpha = easeOutCubic(clamp(arriveElapsed / timings.hudFadeMs, 0, 1));
    }

    // Unlock battle controls the exact millisecond the dock reaches full opacity (hudAlpha === 1)
    // while keeping `snap.active = true` so the Round-1 banner fades out smoothly without visual pop.
    snap.inputLocked = snap.hudAlpha < 1;

    if (arriveElapsed < timings.bannerInMs) {
      snap.bannerAlpha = easeOutCubic(clamp(arriveElapsed / timings.bannerInMs, 0, 1));
    } else if (arriveElapsed < timings.bannerFadeOutStartMs) {
      snap.bannerAlpha = 1;
    } else {
      const outT = clamp((arriveElapsed - timings.bannerFadeOutStartMs) / timings.bannerOutMs, 0, 1);
      snap.bannerAlpha = 1 - easeInOutQuad(outT);
    }
  }

  private drawReducedWipe(
    ctx: CanvasRenderingContext2D,
    width: number,
    height: number,
    wp: number,
  ): void {
    const baseAlpha = readBaseAlphaSafe(ctx);
    ctx.save();
    try {
      // Calm low-motion dark-ink cross-dissolve (zero lateral sweep, zero particles, guaranteed opaque at wp=0.5)
      let veilAlpha = 1;
      if (wp < 0.44) {
        veilAlpha = easeInOutQuad(clamp(wp / 0.44, 0, 1));
      } else if (wp <= 0.56) {
        veilAlpha = 1;
      } else {
        veilAlpha = 1 - easeInOutQuad(clamp((wp - 0.56) / 0.44, 0, 1));
      }
      if (veilAlpha > 0.005) {
        writeGlobalAlphaSafe(ctx, baseAlpha * veilAlpha);
        ctx.fillStyle = PALETTE.bgAbyss;
        ctx.fillRect(0, 0, width, height);
      }
    } finally {
      writeGlobalAlphaSafe(ctx, baseAlpha);
      ctx.restore();
    }
  }

  private drawInkWashWipe(
    ctx: CanvasRenderingContext2D,
    width: number,
    height: number,
    wp: number,
  ): void {
    const baseH = height / BAND_COUNT;
    const overlap = Math.max(4, baseH * 0.14);
    const maxTooth = Math.max(12, width * 0.085);
    const baseAlpha = readBaseAlphaSafe(ctx);
    const floorTheme = this.floor !== null ? FLOOR_ENTRANCE_THEMES[this.floor] : null;
    const bandRim0 =
      !this.isBoss && floorTheme !== null ? floorTheme.bandRimPrimary : DEFAULT_BAND_RIM_PRIMARY;
    const bandRim1 =
      floorTheme !== null ? floorTheme.bandRimSecondary : DEFAULT_BAND_RIM_SECONDARY;
    const seamPrimaryHex = this.isBoss
      ? PALETTE.dangerCoral
      : floorTheme !== null
        ? floorTheme.seamPrimaryHex
        : PALETTE.amberPrimary;
    const seamSecondaryHex =
      floorTheme !== null ? floorTheme.seamSecondaryHex : PALETTE.jadeMid;
    const moteHex0 =
      !this.isBoss && floorTheme !== null ? floorTheme.motePrimaryHex : PALETTE.amberBright;
    const moteHex1 = this.isBoss
      ? PALETTE.elFire
      : floorTheme !== null
        ? floorTheme.moteSecondaryHex
        : PALETTE.clanEmber;
    const moteHex2 =
      floorTheme !== null
        ? this.isBoss
          ? floorTheme.seamSecondaryHex
          : floorTheme.moteAshHex
        : PALETTE.textMuted;
    const moteHex3 = floorTheme !== null ? floorTheme.moteGlintHex : PALETTE.jadeBright;

    ctx.save();
    try {
      setLineDashSafe(ctx, EMPTY_DASH);
      setLineJoinSafe(ctx, 'miter');
      setMiterLimitSafe(ctx, 2.5);

      // Guaranteed 100% opaque dark-ink coverage across [0..width, 0..height] around the seam (wp === 0.5)
      if (wp >= 0.46 && wp <= 0.54) {
        writeGlobalAlphaSafe(ctx, baseAlpha);
        ctx.fillStyle = PALETTE.bgAbyss;
        ctx.fillRect(0, 0, width, height);
      }

      // 1. Seven staggered calligraphic ink-brush bands with jagged brush-tip silhouettes
      for (let i = 0; i < BAND_COUNT; i++) {
        const band = this.bands[i];
        if (band === undefined) continue;

        const y0 = i === 0 ? -2 : i * baseH - overlap * 0.5;
        const y1 = i === BAND_COUNT - 1 ? height + 2 : (i + 1) * baseH + overlap * 0.5;
        const bandH = y1 - y0;
        const dir = band.direction;

        let edgeX = 0;
        let anchorX = 0;
        let showGlint = false;

        if (wp < 0.5) {
          const inStart = band.staggerIn;
          const inEnd = 0.34 + band.staggerIn;
          const t = easeOutCubic(clamp((wp - inStart) / (inEnd - inStart), 0, 1));
          if (t <= 0.001) {
            continue;
          }
          anchorX = dir === 1 ? -4 : width + 4;
          const span = width + maxTooth * 2 + 8;
          edgeX = dir === 1 ? -maxTooth + span * t : width + maxTooth - span * t;
          showGlint = t > 0.02 && t < 0.98;
        } else {
          const outStart = 0.54 + band.staggerOut;
          const outEnd = 0.88 + band.staggerOut;
          const t = easeInOutQuad(clamp((wp - outStart) / (outEnd - outStart), 0, 1));
          if (t >= 0.999) {
            continue;
          }
          anchorX = dir === 1 ? width + 4 : -4;
          const span = width + maxTooth * 2 + 16;
          edgeX = dir === 1 ? -maxTooth - 8 + span * t : width + maxTooth + 8 - span * t;
          showGlint = t > 0.02 && t < 0.98;
        }

        const p0x = edgeX - dir * band.tooth0 * maxTooth;
        const p1x = edgeX + dir * band.tooth1 * maxTooth;
        const p2x = edgeX - dir * band.tooth2 * maxTooth;
        const p3x = edgeX + dir * band.tooth3 * maxTooth;
        const p4x = edgeX - dir * band.tooth4 * maxTooth;
        const p5x = edgeX + dir * band.tooth0 * maxTooth * 0.65;

        const yStep1 = y0 + bandH * 0.18;
        const yStep2 = y0 + bandH * 0.38;
        const yStep3 = y0 + bandH * 0.58;
        const yStep4 = y0 + bandH * 0.78;

        writeGlobalAlphaSafe(ctx, baseAlpha);
        ctx.beginPath();
        ctx.moveTo(anchorX, y0);
        ctx.lineTo(p0x, y0);
        ctx.lineTo(p1x, yStep1);
        ctx.lineTo(p2x, yStep2);
        ctx.lineTo(p3x, yStep3);
        ctx.lineTo(p4x, yStep4);
        ctx.lineTo(p5x, y1);
        ctx.lineTo(anchorX, y1);
        ctx.closePath();
        ctx.fillStyle = band.useAbyss ? PALETTE.bgAbyss : PALETTE.inkDeep;
        ctx.fill();

        // Subtle wet-ink seam hairline & gilded-amber / floor-themed brush-tip rim glint
        if (showGlint) {
          const glintInset = dir * (wp < 0.5 ? -5 : 5);
          ctx.beginPath();
          ctx.moveTo(p0x + glintInset, y0);
          ctx.lineTo(p1x + glintInset, yStep1);
          ctx.lineTo(p2x + glintInset, yStep2);
          ctx.lineTo(p3x + glintInset, yStep3);
          ctx.lineTo(p4x + glintInset, yStep4);
          ctx.lineTo(p5x + glintInset, y1);
          ctx.strokeStyle = INK_WASH_SEAM;
          ctx.lineWidth = 4.5;
          setLineJoinSafe(ctx, 'miter');
          ctx.stroke();

          ctx.beginPath();
          ctx.moveTo(p0x, y0);
          ctx.lineTo(p1x, yStep1);
          ctx.lineTo(p2x, yStep2);
          ctx.lineTo(p3x, yStep3);
          ctx.lineTo(p4x, yStep4);
          ctx.lineTo(p5x, y1);
          ctx.strokeStyle =
            band.rimTone === 2 ? BOSS_BAND_RIM_CRIMSON : band.rimTone === 0 ? bandRim0 : bandRim1;
          ctx.lineWidth = band.rimTone === 2 ? 2.4 : 2.0;
          ctx.stroke();
        }
      }

      // 2. Subtle ink-wash calligraphy streaks across the dark peak seam (+ 1F–5F floor crest & Boss peak seal)
      const seamProximity = 1 - clamp(Math.abs(wp - 0.5) / 0.16, 0, 1);
      if (seamProximity > 0.02) {
        const seamY = height * 0.5;
        writeGlobalAlphaSafe(ctx, baseAlpha * seamProximity * (this.isBoss ? 0.32 : 0.26));
        ctx.strokeStyle = seamPrimaryHex;
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.moveTo(width * 0.12, seamY - 14);
        ctx.lineTo(width * 0.88, seamY - 14);
        ctx.stroke();

        writeGlobalAlphaSafe(ctx, baseAlpha * seamProximity * 0.24);
        ctx.strokeStyle = seamSecondaryHex;
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        ctx.moveTo(width * 0.18, seamY + 14);
        ctx.lineTo(width * 0.82, seamY + 14);
        ctx.stroke();

        if (floorTheme !== null) {
          drawWipePeakSeamCrest(
            ctx,
            width,
            height,
            seamY,
            seamProximity,
            baseAlpha,
            this.isBoss,
            floorTheme,
            seamPrimaryHex,
            seamSecondaryHex,
          );
        }

        writeGlobalAlphaSafe(ctx, baseAlpha);
      }

      // 3. Deterministic pre-allocated swirling ember & ash motes
      const moteEnvelope = Math.sin(clamp(wp, 0, 1) * Math.PI);
      if (moteEnvelope > 0.02 && this.activeMoteCount > 0) {
        const count = Math.min(this.activeMoteCount, this.motes.length);
        for (let i = 0; i < count; i++) {
          const mote = this.motes[i];
          if (mote === undefined) continue;

          const localT = clamp(wp + mote.lifeOffset, 0, 1);
          const localEnv = Math.sin(localT * Math.PI);
          const alpha = localEnv * moteEnvelope * mote.peakAlpha;
          if (alpha <= 0.02) continue;

          const mx = (mote.baseX + mote.driftX * (wp - 0.5)) * width;
          const my =
            mote.baseY * height +
            Math.sin(wp * mote.swirlFreq + mote.swirlPhase) * mote.swirlAmpY;

          if (mx < -24 || mx > width + 24 || my < -24 || my > height + 24) {
            continue;
          }

          const rot = mote.angle + wp * mote.spin;
          const rx = mote.size * mote.stretch;
          const ry = mote.size * 0.65;

          const moteHex =
            mote.toneIndex === 0
              ? moteHex0
              : mote.toneIndex === 1
                ? moteHex1
                : mote.toneIndex === 3
                  ? moteHex3
                  : moteHex2;

          ctx.save();
          try {
            writeGlobalAlphaSafe(ctx, baseAlpha * alpha);
            ctx.translate(mx, my);
            ctx.rotate(rot);
            ctx.beginPath();
            traceFloorMoteShape(ctx, this.floor, rx, ry);
            ctx.fillStyle = moteHex;
            ctx.fill();
          } finally {
            writeGlobalAlphaSafe(ctx, baseAlpha);
            ctx.restore();
          }
        }
      }
    } finally {
      writeGlobalAlphaSafe(ctx, baseAlpha);
      ctx.restore();
    }
  }

  private drawArriveBanner(ctx: CanvasRenderingContext2D, width: number, height: number): void {
    const alpha = clamp(this.snapshot.bannerAlpha, 0, 1);
    if (alpha <= 0.01) {
      return;
    }

    const safePad = VIEWPORT.safePadding;
    const effPadX = Math.min(safePad, width * 0.16);
    const effPadY = Math.min(safePad, height * 0.16);
    const fitW = Math.max(0, width - effPadX * 2);
    const fitH = Math.max(0, height - effPadY * 2);
    if (fitW < 2 || fitH < 2) {
      return;
    }

    const isBoss = this.isBoss;
    const scale = clamp(this.snapshot.bannerScale, 0.5, 2.0);
    const title = this.roundLabel;
    const subtitle = this.enemyName;
    const hasSubtitle = subtitle.length > 0;

    const titleFontPx = safeFontSize(isBoss ? 26 : 24);
    const subtitleFontPx = safeFontSize(14);
    const baseAlpha = readBaseAlphaSafe(ctx);
    const currentGlobalEpoch = battleEntranceGlobalDisposeEpoch;
    const currentCtxEpoch = readCtxDisposeEpochSafe(ctx);

    ctx.save();
    try {
      writeGlobalAlphaSafe(ctx, baseAlpha * alpha);
      setLineDashSafe(ctx, EMPTY_DASH);
      setLineJoinSafe(ctx, 'miter');
      setMiterLimitSafe(ctx, 2.5);

      if (
        this.bannerMeasureCtx !== ctx ||
        this.bannerMeasureGlobalEpoch !== currentGlobalEpoch ||
        this.bannerMeasureCtxEpoch !== currentCtxEpoch
      ) {
        this.resetBannerMeasureCache();
      }

      const measureResetToken = this.bannerMeasureResetToken;
      let measureInvalidated = false;

      const titleFont = `700 ${titleFontPx}px ${FONT_SERIF}`;
      setFontSafe(ctx, titleFont);
      let titleW: number;
      if (
        this.bannerMainWidth >= 0 &&
        this.bannerMainText === title &&
        this.bannerMainFont === titleFont
      ) {
        titleW = this.bannerMainWidth;
      } else {
        titleW = measureTextWidthSafe(ctx, title, titleFontPx);
        if (
          this.bannerMeasureResetToken !== measureResetToken ||
          battleEntranceGlobalDisposeEpoch !== currentGlobalEpoch ||
          readCtxDisposeEpochSafe(ctx) !== currentCtxEpoch
        ) {
          measureInvalidated = true;
          this.resetBannerMeasureCache();
        } else {
          this.bannerMeasureCtx = ctx;
          this.bannerMeasureGlobalEpoch = currentGlobalEpoch;
          this.bannerMeasureCtxEpoch = currentCtxEpoch;
          this.bannerMainWidth = titleW;
          this.bannerMainText = title;
          this.bannerMainFont = titleFont;
        }
      }

      let subW = 0;
      const subtitleFont = hasSubtitle ? `600 ${subtitleFontPx}px ${FONT_SANS}` : '';
      if (hasSubtitle) {
        setFontSafe(ctx, subtitleFont);
        if (
          !measureInvalidated &&
          this.bannerSubWidth >= 0 &&
          this.bannerSubText === subtitle &&
          this.bannerSubFont === subtitleFont
        ) {
          subW = this.bannerSubWidth;
        } else {
          subW = measureTextWidthSafe(ctx, subtitle, subtitleFontPx);
          if (
            measureInvalidated ||
            this.bannerMeasureResetToken !== measureResetToken ||
            battleEntranceGlobalDisposeEpoch !== currentGlobalEpoch ||
            readCtxDisposeEpochSafe(ctx) !== currentCtxEpoch
          ) {
            this.resetBannerMeasureCache();
          } else {
            this.bannerMeasureCtx = ctx;
            this.bannerMeasureGlobalEpoch = currentGlobalEpoch;
            this.bannerMeasureCtxEpoch = currentCtxEpoch;
            this.bannerSubWidth = subW;
            this.bannerSubText = subtitle;
            this.bannerSubFont = subtitleFont;
          }
        }
      }

      const maxTabletW = Math.max(120, width - safePad * 2 - 40);
      const tabletW = clamp(Math.max(titleW, subW) + 84, Math.min(240, maxTabletW), maxTabletW);
      const tabletH = hasSubtitle ? 84 : 58;
      const halfW = tabletW * 0.5;
      const halfH = tabletH * 0.5;

      const renderScale = Math.min(scale, fitW / (tabletW + 10), fitH / (tabletH + 14));

      const cx = width * 0.5;
      const rawCy = height * 0.42;
      const scaledHalfH = halfH * renderScale;
      const minCy = effPadY + scaledHalfH + 4 * renderScale;
      const maxCy = height - effPadY - scaledHalfH - 6 * renderScale;
      const cy = minCy <= maxCy ? clamp(rawCy, minCy, maxCy) : height * 0.5;

      ctx.translate(cx, cy);
      ctx.scale(renderScale, renderScale);

      // 1. Flanking gilded-amber & floor-themed calligraphic accent lines + carved seal studs + 1F–5F motifs
      const floorTheme = this.floor !== null ? FLOOR_ENTRANCE_THEMES[this.floor] : null;
      const availFlank = Math.max(0, (width * 0.5 - effPadX) / renderScale - halfW - 14);
      const flankLen = Math.min(availFlank, clamp(width * 0.14, 32, 148));
      const primaryRim = isBoss ? PALETTE.dangerCoral : PALETTE.amberPrimary;
      const secondaryRim = isBoss
        ? PALETTE.amberBright
        : floorTheme !== null
          ? floorTheme.bannerSecondaryRim
          : PALETTE.jadeMid;

      if (flankLen > 8) {
        const innerX = halfW + 10;
        const outerX = innerX + flankLen;
        const jadeOuterX = innerX + flankLen * 0.68;

        setLineCapSafe(ctx, 'round');
        // Primary gold/coral flanking strokes
        ctx.beginPath();
        ctx.moveTo(-innerX, 0);
        ctx.lineTo(-outerX, 0);
        ctx.moveTo(innerX, 0);
        ctx.lineTo(outerX, 0);
        ctx.strokeStyle = primaryRim;
        ctx.lineWidth = isBoss ? 2.4 : 2.0;
        ctx.stroke();

        // Parallel jade/gilded accent strokes
        ctx.beginPath();
        ctx.moveTo(-innerX - 4, -7);
        ctx.lineTo(-jadeOuterX, -7);
        ctx.moveTo(innerX + 4, -7);
        ctx.lineTo(jadeOuterX, -7);
        ctx.moveTo(-innerX - 4, 7);
        ctx.lineTo(-jadeOuterX, 7);
        ctx.moveTo(innerX + 4, 7);
        ctx.lineTo(jadeOuterX, 7);
        ctx.strokeStyle = secondaryRim;
        ctx.lineWidth = 1.25;
        ctx.stroke();

        // Left & right carved diamond seal studs anchoring flanking lines
        const studR = isBoss ? 6.5 : 5.2;
        ctx.beginPath();
        traceDiamond(ctx, -innerX, 0, studR, studR);
        ctx.fillStyle = PALETTE.inkDeep;
        ctx.fill();
        ctx.strokeStyle = primaryRim;
        ctx.lineWidth = 1.5;
        ctx.stroke();

        ctx.beginPath();
        traceDiamond(ctx, innerX, 0, studR, studR);
        ctx.fillStyle = PALETTE.inkDeep;
        ctx.fill();
        ctx.strokeStyle = primaryRim;
        ctx.lineWidth = 1.5;
        ctx.stroke();

        if (isBoss && floorTheme !== null) {
          // Carved inner floor-crest diamond inlay inside both Boss seal studs
          const inlayR = 2.6;
          ctx.beginPath();
          traceDiamond(ctx, -innerX, 0, inlayR, inlayR);
          ctx.fillStyle = floorTheme.bannerSecondaryRim;
          ctx.fill();

          ctx.beginPath();
          traceDiamond(ctx, innerX, 0, inlayR, inlayR);
          ctx.fillStyle = floorTheme.bannerSecondaryRim;
          ctx.fill();
        }

        // 1F–5F floor-distinct architectural silhouette framing motifs (skipped when floor === null)
        if (floorTheme !== null) {
          drawArriveFloorFlankMotif(ctx, floorTheme, innerX, outerX, studR, halfH, primaryRim);
        }
      }

      // 2. Dark-ink chamfered seal tablet body + outer drop halo
      const chamfer = 12;
      const headroomWorld = cy - halfH * renderScale - safePad;
      const showBossCrown = isBoss && headroomWorld >= 14;
      const crownHalfW = Math.min(halfW - chamfer - 6, clamp(tabletW * 0.14, 24, 38));
      const crownH = showBossCrown
        ? Math.min(18, Math.max(0, (headroomWorld - 3.5 * renderScale) / renderScale))
        : 0;
      const useLegacyInlineBossCrown = showBossCrown && floorTheme === null && crownH >= 8;

      ctx.beginPath();
      traceChamferedRect(ctx, -halfW - 3, -halfH + 2, tabletW + 6, tabletH + 4, chamfer + 1);
      if (useLegacyInlineBossCrown) {
        traceBossCrownPedestal(ctx, -halfH + 2, crownHalfW + 2, crownH);
      }
      ctx.fillStyle = SHADOW_ABYSS_72;
      ctx.fill();

      ctx.beginPath();
      traceChamferedRect(ctx, -halfW, -halfH, tabletW, tabletH, chamfer);
      if (useLegacyInlineBossCrown) {
        traceBossCrownPedestal(ctx, -halfH, crownHalfW, crownH);
      }
      const bannerBgGrad = getCachedBannerBgGradient(ctx, halfH);
      ctx.fillStyle = bannerBgGrad ?? PALETTE.bgPanel;
      ctx.fill();

      // Outer gilded / crimson-gold rim
      ctx.strokeStyle = primaryRim;
      ctx.lineWidth = isBoss ? 2.4 : 2.0;
      setLineJoinSafe(ctx, 'miter');
      setMiterLimitSafe(ctx, 2.5);
      ctx.stroke();

      // Recessed inner jade / floor / gold hairline
      ctx.beginPath();
      traceChamferedRect(ctx, -halfW + 4, -halfH + 4, tabletW - 8, tabletH - 8, Math.max(4, chamfer - 3));
      if (useLegacyInlineBossCrown) {
        traceBossClassicTriadFinial(ctx, -halfH, crownHalfW, crownH);
      }
      ctx.strokeStyle = isBoss
        ? BANNER_INNER_HAIRLINE_BOSS
        : floorTheme !== null
          ? floorTheme.bannerInnerHairline
          : BANNER_INNER_HAIRLINE_DEFAULT;
      ctx.lineWidth = 1.1;
      ctx.stroke();

      // 3. Bold serif title (>= 22px) + optional subtitle (>= 12px) with dark ink outline stroke
      const maxTextW = Math.max(40, tabletW - 28);
      setTextAlignSafe(ctx, 'center');
      setTextBaselineSafe(ctx, 'middle');

      const titleY = hasSubtitle ? -13 : 1;
      setFontSafe(ctx, titleFont);
      drawOutlinedText(
        ctx,
        title,
        0,
        titleY,
        isBoss ? PALETTE.amberBright : PALETTE.textPrimary,
        4.2,
        maxTextW,
      );

      if (hasSubtitle) {
        const ruleHalfW = Math.min(halfW - 26, Math.max(48, subW * 0.65));
        if (isBoss && floorTheme !== null) {
          // Split crimson Boss divider wings framing a carved floor-crest micro-diamond & flanking ticks
          const crestRx = 3.2;
          const crestRy = 2.6;
          const tickInnerX = crestRx + 2.6;
          const tickOuterX = Math.min(ruleHalfW - 6, tickInnerX + 10);
          const wingInnerX = tickOuterX + 2.5;

          ctx.beginPath();
          if (wingInnerX < ruleHalfW - 2) {
            ctx.moveTo(-ruleHalfW, 6);
            ctx.lineTo(-wingInnerX, 6);
            ctx.moveTo(wingInnerX, 6);
            ctx.lineTo(ruleHalfW, 6);
          } else {
            ctx.moveTo(-ruleHalfW, 6);
            ctx.lineTo(ruleHalfW, 6);
          }
          ctx.strokeStyle = BANNER_DIVIDER_BOSS;
          ctx.lineWidth = 1.0;
          ctx.stroke();

          if (tickOuterX > tickInnerX + 1) {
            setLineCapSafe(ctx, 'round');
            ctx.beginPath();
            ctx.moveTo(-tickOuterX, 6);
            ctx.lineTo(-tickInnerX, 6);
            ctx.moveTo(tickInnerX, 6);
            ctx.lineTo(tickOuterX, 6);
            ctx.moveTo(-tickOuterX, 4.2);
            ctx.lineTo(-tickOuterX, 7.8);
            ctx.moveTo(tickOuterX, 4.2);
            ctx.lineTo(tickOuterX, 7.8);
            ctx.strokeStyle = floorTheme.bannerDividerStroke;
            ctx.lineWidth = 1.35;
            ctx.stroke();
          }

          ctx.beginPath();
          traceDiamond(ctx, 0, 6, crestRx + 1.0, crestRy + 1.0);
          ctx.fillStyle = PALETTE.inkDeep;
          ctx.fill();

          ctx.beginPath();
          traceDiamond(ctx, 0, 6, crestRx, crestRy);
          ctx.fillStyle = floorTheme.bannerSecondaryRim;
          ctx.fill();
        } else if (!isBoss && floorTheme !== null && renderScale >= 0.25) {
          drawNormalArriveFloorDividerCrest(ctx, floorTheme, ruleHalfW, 6, false);
        } else {
          ctx.beginPath();
          ctx.moveTo(-ruleHalfW, 6);
          ctx.lineTo(ruleHalfW, 6);
          ctx.strokeStyle = isBoss
            ? BANNER_DIVIDER_BOSS
            : floorTheme !== null
              ? floorTheme.bannerDividerStroke
              : BANNER_DIVIDER_DEFAULT;
          ctx.lineWidth = 1.0;
          ctx.stroke();
        }

        setFontSafe(ctx, subtitleFont);
        drawOutlinedText(
          ctx,
          subtitle,
          0,
          22,
          isBoss ? PALETTE.dangerCoral : PALETTE.textSecondary,
          3.0,
          maxTextW,
        );
      } else if (isBoss && floorTheme !== null) {
        // Compact centered top-rail floor-crest micro-diamond + flanking ticks for subtitle-less Boss tablets
        const crestY = -halfH + 9.5;
        const crestRx = 3.2;
        const crestRy = 2.2;
        const tickInnerX = crestRx + 2.6;
        const tickOuterX = Math.min(halfW - 14, tickInnerX + 10);

        if (tickOuterX > tickInnerX + 1) {
          setLineCapSafe(ctx, 'round');
          ctx.beginPath();
          ctx.moveTo(-tickOuterX, crestY);
          ctx.lineTo(-tickInnerX, crestY);
          ctx.moveTo(tickInnerX, crestY);
          ctx.lineTo(tickOuterX, crestY);
          ctx.strokeStyle = floorTheme.bannerDividerStroke;
          ctx.lineWidth = 1.35;
          ctx.stroke();
        }

        ctx.beginPath();
        traceDiamond(ctx, 0, crestY, crestRx + 0.8, crestRy + 0.8);
        ctx.fillStyle = PALETTE.inkDeep;
        ctx.fill();

        ctx.beginPath();
        traceDiamond(ctx, 0, crestY, crestRx, crestRy);
        ctx.fillStyle = floorTheme.bannerSecondaryRim;
        ctx.fill();
      } else if (!isBoss && floorTheme !== null && renderScale >= 0.25 && halfW >= 24) {
        drawNormalArriveFloorDividerCrest(ctx, floorTheme, halfW - 14, -halfH + 9.5, true);
      }

      // 4. Boss sovereign crown finial seated atop -halfH with 1F–5F architectural tip
      if (showBossCrown && floorTheme !== null && crownH >= 8) {
        drawBossArriveCrownCrest(ctx, -halfH, crownHalfW, crownH, floorTheme);
      }
    } finally {
      if (
        this.bannerMeasureCtx === ctx &&
        (battleEntranceGlobalDisposeEpoch !== currentGlobalEpoch ||
          readCtxDisposeEpochSafe(ctx) !== currentCtxEpoch)
      ) {
        this.resetBannerMeasureCache();
      }
      writeGlobalAlphaSafe(ctx, baseAlpha);
      ctx.restore();
    }
  }
}
