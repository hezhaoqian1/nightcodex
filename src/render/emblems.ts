/**
 * Procedural 1-bit-legible Canvas2D emblems, clan seals, WuXing (五行) marks,
 * dungeon room markers, and combat status glyphs for Nightcodex (夜谱).
 *
 * Design principles:
 * - Pure Canvas2D drawing only — zero game logic, zero external assets.
 * - Every glyph is unmistakably distinct by shape alone at 16px, 24px, 32px, and 64px,
 *   including strict 1-bit monochrome mode (`monochrome: true`).
 * - Top-left origin (+X right, +Y down); all emblems are centered at (cx, cy) and
 *   contained within [cx - size / 2, cx + size / 2] x [cy - size / 2, cy + size / 2].
 */

import type { RelicCategory } from '../sim/index';
import type { RoomMarker } from './coords';
import {
  CLAN_COLORS,
  ELEMENT_COLORS,
  PALETTE,
  withAlpha,
  type ClanId,
  type ElementId,
} from './palette';

export interface EmblemOptions {
  readonly color?: string;
  readonly monochrome?: boolean;
  readonly lineWidth?: number;
  readonly bypassCache?: boolean;
}

export type StatusGlyphKind = 'shield' | 'weakness' | 'hostility' | 'charge' | 'ally' | 'foe';

export interface EmblemCacheStats {
  readonly size: number;
  readonly maxEntries: number;
  readonly bytes: number;
  readonly maxBytes: number;
  readonly hits: number;
  readonly misses: number;
}

/** Upper bound on cached offscreen emblem bitmaps. */
export const MAX_EMBLEM_CACHE_ENTRIES = 160;

/** Hard RGBA backing-store byte budget (< 1.2 MB) across all cached offscreen emblem bitmaps. */
export const MAX_EMBLEM_CACHE_BYTES = Math.floor(1.2 * 1024 * 1024);

const MAX_EMBLEM_LOGICAL_BOX = 256;
const MAX_EMBLEM_PIXEL_SIZE = 512;
const MAX_HALF_PHASE_RENDER_SIZE = 18;
const HALF_PIXEL_PHASE_EPSILON = 0.125;

type ActiveRoomMarker = Exclude<RoomMarker, 'none'>;
type EmblemCacheKind = 'clan' | 'elem' | 'room' | 'status' | 'relic';
type EmblemCacheSurface = OffscreenCanvas;
type EmblemDrawContext = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

interface CachedEmblemEntry {
  readonly canvas: EmblemCacheSurface;
  readonly ctor: typeof OffscreenCanvas;
  readonly logicalBoxW: number;
  readonly logicalBoxH: number;
  readonly halfBoxX: number;
  readonly halfBoxY: number;
  readonly byteSize: number;
  lastUsed: number;
}

type EmblemVectorRenderer<T extends string> = (
  ctx: EmblemDrawContext,
  id: T,
  cx: number,
  cy: number,
  size: number,
  primary: string,
  lw: number,
  monochrome: boolean,
  hasCustomColor: boolean,
) => void;

const EMBLEM_BITMAP_CACHE = new Map<string, CachedEmblemEntry>();
let emblemCacheBytes = 0;
let emblemCacheHits = 0;
let emblemCacheMisses = 0;
let emblemCacheAccessTick = 0;
let emblemCacheEpoch = 0;

const MAX_CONSECUTIVE_OFFSCREEN_FAILURES = 5;
const MAX_CONSECUTIVE_CTX_DRAW_IMAGE_FAILURES = 5;
let emblemOffscreenInitFailures = new WeakMap<typeof OffscreenCanvas, number>();
let emblemGlobalDrawImageFailures = new WeakMap<typeof OffscreenCanvas, number>();
let emblemCtxDrawImageFailures = new WeakMap<CanvasRenderingContext2D, number>();
let emblemCtxGlobalDrawImageStrikes = new WeakMap<
  typeof OffscreenCanvas,
  WeakSet<CanvasRenderingContext2D>
>();

function recordEmblemOffscreenInitFailure(ctor: typeof OffscreenCanvas): void {
  const next = (emblemOffscreenInitFailures.get(ctor) ?? 0) + 1;
  emblemOffscreenInitFailures.set(ctor, next);
}

function resetEmblemOffscreenInitFailures(ctor: typeof OffscreenCanvas): void {
  if (emblemOffscreenInitFailures.has(ctor)) {
    emblemOffscreenInitFailures.delete(ctor);
  }
}

function recordEmblemGlobalDrawImageFailure(
  ctor: typeof OffscreenCanvas,
  ctx: CanvasRenderingContext2D,
): void {
  let strikes = emblemCtxGlobalDrawImageStrikes.get(ctor);
  if (strikes === undefined) {
    strikes = new WeakSet<CanvasRenderingContext2D>();
    emblemCtxGlobalDrawImageStrikes.set(ctor, strikes);
  }
  if (strikes.has(ctx)) {
    return;
  }
  strikes.add(ctx);
  const next = (emblemGlobalDrawImageFailures.get(ctor) ?? 0) + 1;
  emblemGlobalDrawImageFailures.set(ctor, next);
}

function resetEmblemGlobalDrawImageFailures(ctor: typeof OffscreenCanvas): void {
  if (emblemGlobalDrawImageFailures.has(ctor)) {
    emblemGlobalDrawImageFailures.delete(ctor);
  }
  if (emblemCtxGlobalDrawImageStrikes.has(ctor)) {
    emblemCtxGlobalDrawImageStrikes.delete(ctor);
  }
}

function recordEmblemCtxDrawImageFailure(ctx: CanvasRenderingContext2D): void {
  const next = (emblemCtxDrawImageFailures.get(ctx) ?? 0) + 1;
  emblemCtxDrawImageFailures.set(ctx, next);
}

function resetEmblemCtxDrawImageFailures(ctx: CanvasRenderingContext2D): void {
  if (emblemCtxDrawImageFailures.has(ctx)) {
    emblemCtxDrawImageFailures.delete(ctx);
  }
}

function releaseOffscreenCanvas(canvas: EmblemCacheSurface): void {
  try {
    canvas.width = 0;
  } catch {
    // Ignore cleanup errors on hostile canvas stubs.
  }
  try {
    canvas.height = 0;
  } catch {
    // Ignore cleanup errors on hostile canvas stubs.
  }
}

/**
 * Releases all cached offscreen emblem canvases and resets cache telemetry counters.
 */
export function disposeEmblemCaches(): void {
  emblemCacheEpoch += 1;
  const entries = EMBLEM_BITMAP_CACHE.size > 0 ? Array.from(EMBLEM_BITMAP_CACHE.values()) : null;
  EMBLEM_BITMAP_CACHE.clear();
  emblemCacheBytes = 0;
  emblemCacheHits = 0;
  emblemCacheMisses = 0;
  emblemCacheAccessTick = 0;
  emblemOffscreenInitFailures = new WeakMap<typeof OffscreenCanvas, number>();
  emblemGlobalDrawImageFailures = new WeakMap<typeof OffscreenCanvas, number>();
  emblemCtxDrawImageFailures = new WeakMap<CanvasRenderingContext2D, number>();
  emblemCtxGlobalDrawImageStrikes = new WeakMap<
    typeof OffscreenCanvas,
    WeakSet<CanvasRenderingContext2D>
  >();
  if (entries !== null) {
    for (const entry of entries) {
      releaseOffscreenCanvas(entry.canvas);
    }
  }
}

/**
 * Returns current offscreen emblem bitmap cache occupancy, byte usage, and hit/miss telemetry.
 */
export function getEmblemCacheStats(): EmblemCacheStats {
  return {
    size: EMBLEM_BITMAP_CACHE.size,
    maxEntries: MAX_EMBLEM_CACHE_ENTRIES,
    bytes: emblemCacheBytes,
    maxBytes: MAX_EMBLEM_CACHE_BYTES,
    hits: emblemCacheHits,
    misses: emblemCacheMisses,
  };
}

const EMPTY_LINE_DASH: number[] = [];
const SIGN_PAIR = [-1, 1] as const;
const RELIC_PALETTE_HALO_STYLES: Readonly<Record<string, string>> = (() => {
  const table: Record<string, string> = Object.create(null) as Record<string, string>;
  for (const hex of Object.values(PALETTE)) {
    const halo = withAlpha(hex, 0.28);
    table[hex] = halo;
    table[hex.toLowerCase()] = halo;
  }
  return Object.freeze(table);
})();

// Precomputed layered ink-and-jade carved seal tokens for size >= 24 (zero runtime withAlpha() churn).
const INK_BACKING_FILL = withAlpha(PALETTE.inkDeep, 0.78);
const INK_INNER_WASH_FILL = withAlpha(PALETTE.inkWash, 0.42);
const SPECULAR_JADE_GLINT = withAlpha(PALETTE.jadeBright, 0.62);
const SPECULAR_IVORY_GLINT = withAlpha(PALETTE.textPrimary, 0.68);
const SPECULAR_AMBER_GLINT = withAlpha(PALETTE.amberBright, 0.72);

const ROOM_MARKER_COLORS: Readonly<Record<ActiveRoomMarker, string>> = {
  entrance: PALETTE.textPrimary,
  encounter: PALETTE.foeOchre,
  relic: PALETTE.jadeBright,
  sanctuary: PALETTE.allyTeal,
  exit: PALETTE.amberBright,
  boss: PALETTE.dangerCoral,
  vault: PALETTE.amberBright,
  trap: PALETTE.dangerCoral,
  altar: PALETTE.weaknessViolet,
  elite: PALETTE.foeOchre,
  secret: PALETTE.jadeBright,
};

const STATUS_GLYPH_COLORS: Readonly<Record<StatusGlyphKind, string>> = {
  shield: PALETTE.allyTeal,
  weakness: PALETTE.weaknessViolet,
  hostility: PALETTE.foeOchre,
  charge: PALETTE.amberBright,
  ally: PALETTE.allyTeal,
  foe: PALETTE.foeOchre,
};

function assertNever(_value: never): void {
  void _value;
}

function readGlobalAlphaSafe(ctx: EmblemDrawContext): number {
  try {
    const alpha = ctx.globalAlpha;
    if (typeof alpha === 'number' && Number.isFinite(alpha)) {
      return alpha < 0 ? 0 : alpha > 1 ? 1 : alpha;
    }
    return 1;
  } catch {
    return 1;
  }
}

function writeGlobalAlphaSafe(ctx: EmblemDrawContext, alpha: number): void {
  const safeAlpha = Number.isFinite(alpha) ? (alpha < 0 ? 0 : alpha > 1 ? 1 : alpha) : 1;
  try {
    ctx.globalAlpha = safeAlpha;
  } catch {
    // Degrade cleanly on getter-only or throwing Canvas2D mocks without leaking ctx.save().
  }
}

function writeLineCapSafe(ctx: EmblemDrawContext, cap: CanvasLineCap): void {
  try {
    ctx.lineCap = cap;
  } catch {
    // Degrade cleanly on getter-only or throwing Canvas2D mocks without leaking ctx.save().
  }
}

function writeLineJoinSafe(ctx: EmblemDrawContext, join: CanvasLineJoin): void {
  try {
    ctx.lineJoin = join;
  } catch {
    // Degrade cleanly on getter-only or throwing Canvas2D mocks without leaking ctx.save().
  }
}

function writeMiterLimitSafe(ctx: EmblemDrawContext, limit: number): void {
  try {
    ctx.miterLimit = limit;
  } catch {
    // Degrade cleanly on getter-only or throwing Canvas2D mocks without leaking ctx.save().
  }
}

function isValidCanvasContext(ctx: EmblemDrawContext | null | undefined): ctx is EmblemDrawContext {
  if (ctx === null || ctx === undefined || typeof ctx !== 'object') {
    return false;
  }
  try {
    return (
      typeof ctx.save === 'function' &&
      typeof ctx.restore === 'function' &&
      typeof ctx.translate === 'function' &&
      typeof ctx.beginPath === 'function' &&
      typeof ctx.moveTo === 'function' &&
      typeof ctx.lineTo === 'function' &&
      typeof ctx.closePath === 'function' &&
      typeof ctx.stroke === 'function' &&
      typeof ctx.fill === 'function' &&
      typeof ctx.arc === 'function'
    );
  } catch {
    return false;
  }
}

function fillRectSafe(
  ctx: EmblemDrawContext,
  x: number,
  y: number,
  w: number,
  h: number,
): void {
  try {
    const fillRect = ctx.fillRect;
    if (typeof fillRect === 'function') {
      fillRect.call(ctx, x, y, w, h);
      return;
    }
  } catch {
    // Fall back to explicit path fill when fillRect getter or method throws.
  }
  ctx.beginPath();
  ctx.moveTo(x, y);
  ctx.lineTo(x + w, y);
  ctx.lineTo(x + w, y + h);
  ctx.lineTo(x, y + h);
  ctx.closePath();
  ctx.fill();
}

function strokeRectSafe(
  ctx: EmblemDrawContext,
  x: number,
  y: number,
  w: number,
  h: number,
): void {
  try {
    const strokeRect = ctx.strokeRect;
    if (typeof strokeRect === 'function') {
      strokeRect.call(ctx, x, y, w, h);
      return;
    }
  } catch {
    // Fall back to explicit path stroke when strokeRect getter or method throws.
  }
  ctx.beginPath();
  ctx.moveTo(x, y);
  ctx.lineTo(x + w, y);
  ctx.lineTo(x + w, y + h);
  ctx.lineTo(x, y + h);
  ctx.closePath();
  ctx.stroke();
}

function readBezierCurveToSafe(
  ctx: EmblemDrawContext,
): EmblemDrawContext['bezierCurveTo'] | null {
  try {
    const fn = ctx.bezierCurveTo;
    return typeof fn === 'function' ? fn : null;
  } catch {
    return null;
  }
}

function readQuadraticCurveToSafe(
  ctx: EmblemDrawContext,
): EmblemDrawContext['quadraticCurveTo'] | null {
  try {
    const fn = ctx.quadraticCurveTo;
    return typeof fn === 'function' ? fn : null;
  } catch {
    return null;
  }
}

function strokeDoubleCrestWaveSafe(
  ctx: EmblemDrawContext,
  quadraticCurveTo: EmblemDrawContext['quadraticCurveTo'] | null,
  x0: number,
  y0: number,
  cp1x: number,
  cp1y: number,
  midX: number,
  midY: number,
  cp2x: number,
  cp2y: number,
  x2: number,
  y2: number,
  fallbackY1: number,
  fallbackY2: number,
): void {
  ctx.beginPath();
  ctx.moveTo(x0, y0);
  let drewQuad = false;
  if (quadraticCurveTo !== null) {
    try {
      quadraticCurveTo.call(ctx, cp1x, cp1y, midX, midY);
      quadraticCurveTo.call(ctx, cp2x, cp2y, x2, y2);
      drewQuad = true;
    } catch {
      ctx.beginPath();
      ctx.moveTo(x0, y0);
    }
  }
  if (!drewQuad) {
    ctx.lineTo(cp1x, fallbackY1);
    ctx.lineTo(midX, midY);
    ctx.lineTo(cp2x, fallbackY2);
    ctx.lineTo(x2, y2);
  }
  ctx.stroke();
}

function isDrawable(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  size: number,
): boolean {
  if (
    !isValidCanvasContext(ctx) ||
    typeof cx !== 'number' ||
    typeof cy !== 'number' ||
    typeof size !== 'number' ||
    !Number.isFinite(cx) ||
    !Number.isFinite(cy) ||
    !Number.isFinite(size) ||
    size <= 0
  ) {
    return false;
  }
  const reach = size * 4;
  return (
    Number.isFinite(reach) &&
    Number.isFinite(cx * 2) &&
    Number.isFinite(cy * 2) &&
    Number.isFinite(cx + reach) &&
    Number.isFinite(cx - reach) &&
    Number.isFinite(cy + reach) &&
    Number.isFinite(cy - reach)
  );
}

function readBooleanOptionSafe(
  options: EmblemOptions | undefined,
  key: 'monochrome' | 'bypassCache',
): boolean {
  if (options === null || options === undefined || typeof options !== 'object') {
    return false;
  }
  try {
    return options[key] === true;
  } catch {
    return false;
  }
}

const MAX_EMBLEM_COLOR_CACHE_LEN = 64;
const OVERSIZED_EMBLEM_COLOR = Symbol('oversized_emblem_color');

function resolveCustomColor(options?: EmblemOptions): string | typeof OVERSIZED_EMBLEM_COLOR | undefined {
  if (options === null || options === undefined || typeof options !== 'object') {
    return undefined;
  }
  let raw: unknown;
  try {
    raw = options.color;
  } catch {
    return undefined;
  }
  if (typeof raw !== 'string' || raw.length === 0) {
    return undefined;
  }
  // R69-B9O ([R169-3] + r69-b9d:932): Reject >64-char strings BEFORE .trim() (O(1) DoS guard)
  // while signaling callers to bypass EMBLEM_BITMAP_CACHE via Symbol sentinel.
  if (raw.length > MAX_EMBLEM_COLOR_CACHE_LEN) {
    return OVERSIZED_EMBLEM_COLOR;
  }
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function resolvePrimaryColor(
  defaultColor: string,
  monochrome: boolean,
  customColor: string | undefined,
): string {
  if (monochrome) {
    return customColor ?? PALETTE.textPrimary;
  }
  return customColor ?? defaultColor;
}

function resolveLineWidth(size: number, options?: EmblemOptions): number {
  if (options !== null && options !== undefined && typeof options === 'object') {
    let raw: unknown;
    try {
      raw = options.lineWidth;
    } catch {
      raw = undefined;
    }
    if (
      typeof raw === 'number' &&
      Number.isFinite(raw) &&
      raw > 0 &&
      Number.isFinite(raw * 10)
    ) {
      return raw;
    }
  }
  if (size < 7) {
    return size * 0.08;
  }
  return size < 12 ? Math.max(1.0, size * 0.115) : Math.max(1.5, size * 0.095);
}

function setupEmblemContext(
  ctx: EmblemDrawContext,
  cx: number,
  cy: number,
  primary: string,
  lw: number,
): void {
  ctx.translate(cx, cy);
  ctx.strokeStyle = primary;
  ctx.fillStyle = primary;
  ctx.lineWidth = lw;
  writeLineCapSafe(ctx, 'round');
  writeLineJoinSafe(ctx, 'miter');
  writeMiterLimitSafe(ctx, 2.6);
  try {
    const setLineDash = ctx.setLineDash;
    if (typeof setLineDash === 'function') {
      setLineDash.call(ctx, EMPTY_LINE_DASH);
    }
  } catch {
    // Degrade cleanly on minimal Canvas2D mocks whose setLineDash getter or method throws.
  }
}

function traceDiamond(
  ctx: EmblemDrawContext,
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

function traceChamferedSealPlate(
  ctx: EmblemDrawContext,
  halfSpan: number,
  chamfer: number,
): void {
  const inner = halfSpan - chamfer;
  ctx.moveTo(-inner, -halfSpan);
  ctx.lineTo(inner, -halfSpan);
  ctx.lineTo(halfSpan, -inner);
  ctx.lineTo(halfSpan, inner);
  ctx.lineTo(inner, halfSpan);
  ctx.lineTo(-inner, halfSpan);
  ctx.lineTo(-halfSpan, inner);
  ctx.lineTo(-halfSpan, -inner);
  ctx.closePath();
}

interface CacheTransformInfo {
  scaleFactor: number;
  allowHalfPhase: boolean;
  tx: number;
  ty: number;
}

const CACHE_TRANSFORM_SCRATCH: CacheTransformInfo = {
  scaleFactor: 0,
  allowHalfPhase: false,
  tx: 0,
  ty: 0,
};

function setCacheTransformScratch(
  scaleFactor: number,
  allowHalfPhase: boolean,
  tx: number,
  ty: number,
): CacheTransformInfo {
  CACHE_TRANSFORM_SCRATCH.scaleFactor = scaleFactor;
  CACHE_TRANSFORM_SCRATCH.allowHalfPhase = allowHalfPhase;
  CACHE_TRANSFORM_SCRATCH.tx = tx;
  CACHE_TRANSFORM_SCRATCH.ty = ty;
  return CACHE_TRANSFORM_SCRATCH;
}

function resolveCacheTransformInfo(
  ctx: CanvasRenderingContext2D,
  offscreenCtor: typeof OffscreenCanvas,
): CacheTransformInfo {
  const totalGlobalFailures =
    (emblemOffscreenInitFailures.get(offscreenCtor) ?? 0) +
    (emblemGlobalDrawImageFailures.get(offscreenCtor) ?? 0);
  if (
    totalGlobalFailures >= MAX_CONSECUTIVE_OFFSCREEN_FAILURES ||
    (emblemCtxDrawImageFailures.get(ctx) ?? 0) >= MAX_CONSECUTIVE_CTX_DRAW_IMAGE_FAILURES
  ) {
    return setCacheTransformScratch(0, false, 0, 0);
  }
  try {
    const drawImage = ctx.drawImage;
    if (typeof drawImage !== 'function') {
      return setCacheTransformScratch(0, false, 0, 0);
    }
  } catch {
    return setCacheTransformScratch(0, false, 0, 0);
  }
  let m: DOMMatrix | null | undefined = null;
  try {
    const getTransform = ctx.getTransform;
    if (typeof getTransform === 'function') {
      m = getTransform.call(ctx);
    }
  } catch {
    return setCacheTransformScratch(0, false, 0, 0);
  }
  if (m === null || m === undefined) {
    return setCacheTransformScratch(1, true, 0, 0);
  }
  let a: number;
  let b: number;
  let c: number;
  let d: number;
  try {
    a = m.a;
    b = m.b;
    c = m.c;
    d = m.d;
  } catch {
    return setCacheTransformScratch(0, false, 0, 0);
  }
  if (
    !Number.isFinite(a) ||
    !Number.isFinite(b) ||
    !Number.isFinite(c) ||
    !Number.isFinite(d) ||
    Math.abs(b) >= 1e-4 ||
    Math.abs(c) >= 1e-4 ||
    a <= 1e-3 ||
    d <= 1e-3 ||
    Math.abs(a - d) >= 1e-3
  ) {
    return setCacheTransformScratch(0, false, 0, 0);
  }
  const scaleFactor = Math.min(4, Math.max(1, Math.ceil(a - 1e-4)));
  const unitScale = scaleFactor === 1 && Math.abs(a - 1) <= 1e-3 && Math.abs(d - 1) <= 1e-3;
  if (!unitScale) {
    return setCacheTransformScratch(scaleFactor, false, 0, 0);
  }
  let tx = 0;
  let ty = 0;
  let allowHalfPhase = false;
  try {
    const rawE: unknown = (m as { e?: unknown }).e;
    const rawF: unknown = (m as { f?: unknown }).f;
    const e = rawE === undefined ? 0 : rawE;
    const f = rawF === undefined ? 0 : rawF;
    if (typeof e === 'number' && typeof f === 'number' && Number.isFinite(e) && Number.isFinite(f)) {
      tx = e;
      ty = f;
      allowHalfPhase = true;
    }
  } catch {
    allowHalfPhase = false;
    tx = 0;
    ty = 0;
  }
  return setCacheTransformScratch(scaleFactor, allowHalfPhase, tx, ty);
}

function isNearHalfPixelSum(coord: number, offset: number): boolean {
  const frac = ((((coord % 1) + (offset % 1)) % 1) + 1) % 1;
  return Math.abs(frac - 0.5) <= HALF_PIXEL_PHASE_EPSILON;
}

function drawCachedEmblem<T extends string>(
  ctx: CanvasRenderingContext2D,
  kind: EmblemCacheKind,
  id: T,
  cx: number,
  cy: number,
  size: number,
  primary: string,
  lw: number,
  monochrome: boolean,
  hasCustomColor: boolean,
  bypassCache: boolean,
  renderVector: EmblemVectorRenderer<T>,
): void {
  if (bypassCache || size < 1 || typeof OffscreenCanvas !== 'function') {
    renderVector(ctx, id, cx, cy, size, primary, lw, monochrome, hasCustomColor);
    return;
  }
  const offscreenCtor = OffscreenCanvas;
  const epoch = emblemCacheEpoch;
  const transformInfo = resolveCacheTransformInfo(ctx, offscreenCtor);
  const scaleFactor = transformInfo.scaleFactor;
  const allowHalfPhaseTransform = transformInfo.allowHalfPhase;
  const tx = transformInfo.tx;
  const ty = transformInfo.ty;
  if (scaleFactor === 0 || epoch !== emblemCacheEpoch) {
    renderVector(ctx, id, cx, cy, size, primary, lw, monochrome, hasCustomColor);
    return;
  }

  const sizeBucket = Math.round(size * 2);
  const lodTier =
    size < 7
      ? 0
      : size < 8
        ? 1
        : size < 12
          ? 2
          : size <= 16
            ? 3
            : size * 0.42 < 7.8
              ? 4
              : size < 24
                ? 5
                : 6;
  const rawBucketSize = Math.max(1, sizeBucket * 0.5);
  // Clamp boundary-crossing buckets to exact binary quarter-pixel values inside their lodTier so
  // |renderSize - size| <= 0.25 for all size >= 1 while keeping all half/integer sizes exact.
  const renderSize =
    lodTier === 0
      ? Math.min(6.75, rawBucketSize)
      : lodTier === 1
        ? Math.min(7.75, Math.max(7, rawBucketSize))
        : lodTier === 2
          ? Math.min(11.75, Math.max(8, rawBucketSize))
          : lodTier === 3
            ? Math.min(16, Math.max(12, rawBucketSize))
            : lodTier === 4
              ? Math.min(18.5, Math.max(16.25, rawBucketSize))
              : lodTier === 5
                ? Math.min(23.75, Math.max(18.75, rawBucketSize))
                : Math.max(24, rawBucketSize);
  const renderSizeKey = Math.round(renderSize * 4);
  const renderLwScale = lodTier === 0 ? 20 : 10;
  const renderLwKey = Math.max(1, Math.round(lw * renderLwScale));
  const renderLw = renderLwKey / renderLwScale;

  const pad = Math.ceil(renderLw * 1.35 + Math.max(2, renderSize * 0.16));
  const halfBox = Math.ceil(renderSize * 0.5) + pad;
  const allowHalfPhase =
    allowHalfPhaseTransform && scaleFactor === 1 && renderSize <= MAX_HALF_PHASE_RENDER_SIZE;
  const halfPhaseX = allowHalfPhase && isNearHalfPixelSum(cx, tx);
  const halfPhaseY = allowHalfPhase && isNearHalfPixelSum(cy, ty);
  const subpixelMask = (halfPhaseX ? 1 : 0) | (halfPhaseY ? 2 : 0);
  const halfBoxX = halfPhaseX ? halfBox + 0.5 : halfBox;
  const halfBoxY = halfPhaseY ? halfBox + 0.5 : halfBox;
  const logicalBoxW = halfBoxX * 2;
  const logicalBoxH = halfBoxY * 2;
  const pxW = Math.ceil(logicalBoxW * scaleFactor);
  const pxH = Math.ceil(logicalBoxH * scaleFactor);
  const entryBytes = pxW * pxH * 4;
  if (
    !Number.isFinite(logicalBoxW) ||
    !Number.isFinite(logicalBoxH) ||
    !Number.isFinite(pxW) ||
    !Number.isFinite(pxH) ||
    !Number.isFinite(entryBytes) ||
    logicalBoxW <= 0 ||
    logicalBoxH <= 0 ||
    pxW <= 0 ||
    pxH <= 0 ||
    entryBytes <= 0 ||
    logicalBoxW > MAX_EMBLEM_LOGICAL_BOX ||
    logicalBoxH > MAX_EMBLEM_LOGICAL_BOX ||
    pxW > MAX_EMBLEM_PIXEL_SIZE ||
    pxH > MAX_EMBLEM_PIXEL_SIZE ||
    entryBytes > MAX_EMBLEM_CACHE_BYTES ||
    primary.length > MAX_EMBLEM_COLOR_CACHE_LEN
  ) {
    renderVector(ctx, id, cx, cy, size, primary, lw, monochrome, hasCustomColor);
    return;
  }

  const styleMode = monochrome ? 1 : hasCustomColor ? 2 : 0;
  const key =
    subpixelMask === 0
      ? `${kind}|${id}|${renderSizeKey}|${lodTier}|${primary}|${styleMode}|${renderLwKey}|${scaleFactor}`
      : `${kind}|${id}|${renderSizeKey}|${lodTier}|${primary}|${styleMode}|${renderLwKey}|${scaleFactor}|sp${subpixelMask}`;

  const cached = EMBLEM_BITMAP_CACHE.get(key);
  if (cached !== undefined) {
    try {
      ctx.drawImage(
        cached.canvas,
        cx - cached.halfBoxX,
        cy - cached.halfBoxY,
        cached.logicalBoxW,
        cached.logicalBoxH,
      );
    } catch {
      // Target ctx failed to blit an already-validated cached bitmap: isolate failure to this ctx only.
      if (epoch === emblemCacheEpoch) {
        recordEmblemCtxDrawImageFailure(ctx);
      }
      renderVector(ctx, id, cx, cy, size, primary, lw, monochrome, hasCustomColor);
      return;
    }
    if (epoch === emblemCacheEpoch) {
      resetEmblemCtxDrawImageFailures(ctx);
      resetEmblemGlobalDrawImageFailures(cached.ctor);
      if (EMBLEM_BITMAP_CACHE.get(key) === cached) {
        cached.lastUsed = ++emblemCacheAccessTick;
      }
      emblemCacheHits += 1;
    }
    return;
  }

  let offCanvas: EmblemCacheSurface | null = null;
  let offCtx: EmblemDrawContext | null = null;
  try {
    offCanvas = new offscreenCtor(pxW, pxH);
    if (offCanvas) {
      const getContext = offCanvas.getContext;
      if (typeof getContext === 'function') {
        offCtx = getContext.call(offCanvas, '2d') as EmblemDrawContext | null;
      }
    }
  } catch {
    offCtx = null;
  }
  let offScale: EmblemDrawContext['scale'] | null = null;
  let validOffCtx = offCanvas !== null && isValidCanvasContext(offCtx);
  if (validOffCtx && offCtx !== null && scaleFactor !== 1) {
    try {
      const scaleFn = offCtx.scale;
      if (typeof scaleFn === 'function') {
        offScale = scaleFn;
      } else {
        validOffCtx = false;
      }
    } catch {
      validOffCtx = false;
    }
  }
  if (!offCanvas || !validOffCtx || offCtx === null) {
    if (epoch === emblemCacheEpoch) {
      recordEmblemOffscreenInitFailure(offscreenCtor);
    }
    if (offCanvas !== null) {
      releaseOffscreenCanvas(offCanvas);
    }
    renderVector(ctx, id, cx, cy, size, primary, lw, monochrome, hasCustomColor);
    return;
  }
  if (epoch !== emblemCacheEpoch) {
    releaseOffscreenCanvas(offCanvas);
    renderVector(ctx, id, cx, cy, size, primary, lw, monochrome, hasCustomColor);
    return;
  }

  let rendered = false;
  try {
    offCtx.save();
    try {
      writeGlobalAlphaSafe(offCtx, 1);
      if (scaleFactor !== 1 && offScale !== null) {
        offScale.call(offCtx, scaleFactor, scaleFactor);
      }
      renderVector(
        offCtx,
        id,
        halfBoxX,
        halfBoxY,
        renderSize,
        primary,
        renderLw,
        monochrome,
        hasCustomColor,
      );
      rendered = true;
    } finally {
      offCtx.restore();
    }
  } catch {
    rendered = false;
  }
  if (!rendered) {
    if (epoch === emblemCacheEpoch) {
      recordEmblemOffscreenInitFailure(offscreenCtor);
    }
    releaseOffscreenCanvas(offCanvas);
    renderVector(ctx, id, cx, cy, size, primary, lw, monochrome, hasCustomColor);
    return;
  }
  if (epoch !== emblemCacheEpoch) {
    releaseOffscreenCanvas(offCanvas);
    renderVector(ctx, id, cx, cy, size, primary, lw, monochrome, hasCustomColor);
    return;
  }

  try {
    ctx.drawImage(
      offCanvas,
      cx - halfBoxX,
      cy - halfBoxY,
      logicalBoxW,
      logicalBoxH,
    );
  } catch {
    // Isolate target-ctx drawImage failures in emblemCtxDrawImageFailures so one broken/flaky
    // target ctx latches itself after 5 consecutive failures without tripping the global breaker.
    // Record at most 1 global drawImage strike per distinct (offscreenCtor, ctx) pair within the
    // current failure epoch (deduplicated via per-ctor WeakSet, cleared on ANY
    // drawImage(OffscreenCanvas) success across hit or miss) so runtimes where OffscreenCanvas
    // is universally rejected across 5 distinct contexts still latch cleanly even after an
    // earlier transient recovery or OffscreenCanvas constructor swap.
    if (epoch === emblemCacheEpoch) {
      recordEmblemCtxDrawImageFailure(ctx);
      recordEmblemGlobalDrawImageFailure(offscreenCtor, ctx);
    }
    releaseOffscreenCanvas(offCanvas);
    renderVector(ctx, id, cx, cy, size, primary, lw, monochrome, hasCustomColor);
    return;
  }
  if (epoch !== emblemCacheEpoch) {
    releaseOffscreenCanvas(offCanvas);
    return;
  }
  resetEmblemCtxDrawImageFailures(ctx);
  resetEmblemGlobalDrawImageFailures(offscreenCtor);
  resetEmblemOffscreenInitFailures(offscreenCtor);

  while (
    EMBLEM_BITMAP_CACHE.has(key) ||
    EMBLEM_BITMAP_CACHE.size >= MAX_EMBLEM_CACHE_ENTRIES ||
    (EMBLEM_BITMAP_CACHE.size > 0 && emblemCacheBytes + entryBytes > MAX_EMBLEM_CACHE_BYTES)
  ) {
    const superseded = EMBLEM_BITMAP_CACHE.get(key);
    let evictKey: string | undefined;
    let evictEntry: CachedEmblemEntry | undefined;
    if (superseded !== undefined) {
      evictKey = key;
      evictEntry = superseded;
    } else {
      let oldestTick = Number.POSITIVE_INFINITY;
      for (const [candidateKey, candidateEntry] of EMBLEM_BITMAP_CACHE) {
        if (candidateEntry.lastUsed < oldestTick) {
          oldestTick = candidateEntry.lastUsed;
          evictKey = candidateKey;
          evictEntry = candidateEntry;
        }
      }
    }
    if (evictKey === undefined || evictEntry === undefined) {
      break;
    }
    EMBLEM_BITMAP_CACHE.delete(evictKey);
    emblemCacheBytes = Math.max(0, emblemCacheBytes - evictEntry.byteSize);
    releaseOffscreenCanvas(evictEntry.canvas);
    if (epoch !== emblemCacheEpoch) {
      releaseOffscreenCanvas(offCanvas);
      return;
    }
  }
  if (EMBLEM_BITMAP_CACHE.size === 0) {
    emblemCacheBytes = 0;
  }

  const entry: CachedEmblemEntry = {
    canvas: offCanvas,
    ctor: offscreenCtor,
    logicalBoxW,
    logicalBoxH,
    halfBoxX,
    halfBoxY,
    byteSize: entryBytes,
    lastUsed: ++emblemCacheAccessTick,
  };
  EMBLEM_BITMAP_CACHE.set(key, entry);
  emblemCacheBytes += entryBytes;
  emblemCacheMisses += 1;
}

function renderClanEmblemVector(
  ctx: EmblemDrawContext,
  clan: ClanId,
  cx: number,
  cy: number,
  size: number,
  primary: string,
  lw: number,
  monochrome: boolean,
  hasCustomColor: boolean,
): void {
  const r = size * 0.42;
  const isMicro = size <= 16;
  const useLayeredDepth = !monochrome && !hasCustomColor && size >= 24;

  ctx.save();
  try {
    setupEmblemContext(ctx, cx, cy, primary, lw);
    switch (clan) {
      case 'corrode': {
        // Split opposing crescent arcs with a wide erosion cleft on the right
        // and 2 offset erosion beads floating outside the breach.
        const ox = (isMicro ? -0.24 : -0.16) * r;
        const arcR = (isMicro ? 0.74 : 0.78) * r;
        writeLineCapSafe(ctx, 'butt');
        ctx.lineWidth = isMicro ? lw : lw * 1.12;

        if (useLayeredDepth) {
          ctx.fillStyle = INK_BACKING_FILL;
          ctx.beginPath();
          ctx.arc(0, 0, 1.08 * r, 0, Math.PI * 2);
          ctx.fill();

          ctx.fillStyle = INK_INNER_WASH_FILL;
          ctx.beginPath();
          ctx.arc(ox, 0, arcR, 0, Math.PI * 2);
          ctx.fill();
          ctx.fillStyle = primary;
        }

        // Upper opposing crescent arc (wider cleft & left split at <= 16px so crescent stays crisp)
        ctx.beginPath();
        ctx.arc(
          ox,
          0,
          arcR,
          isMicro ? Math.PI * 1.12 : Math.PI * 1.10,
          isMicro ? -Math.PI * 0.28 : -Math.PI * 0.22,
          false,
        );
        ctx.stroke();

        // Lower opposing crescent arc
        ctx.beginPath();
        ctx.arc(
          ox,
          0,
          arcR,
          isMicro ? Math.PI * 0.28 : Math.PI * 0.22,
          isMicro ? Math.PI * 0.88 : Math.PI * 0.90,
          false,
        );
        ctx.stroke();

        // Two offset floating erosion beads outside the right cleft
        const beadLargeR = isMicro
          ? size < 7
            ? 0.20 * r
            : size < 12
              ? Math.max(0.55, 0.20 * r)
              : Math.max(1.05, 0.20 * r)
          : Math.max(1.25, 0.21 * r);
        const beadSmallR = isMicro
          ? size < 7
            ? 0.15 * r
            : size < 12
              ? Math.max(0.45, 0.15 * r)
              : Math.max(0.85, 0.15 * r)
          : Math.max(1.05, 0.15 * r);

        ctx.beginPath();
        ctx.arc(
          ox + (isMicro ? 1.12 : 0.94) * r,
          (isMicro ? -0.34 : -0.26) * r,
          beadLargeR,
          0,
          Math.PI * 2,
        );
        ctx.fill();

        ctx.beginPath();
        ctx.arc(
          ox + (isMicro ? 0.96 : 0.72) * r,
          (isMicro ? 0.36 : 0.30) * r,
          beadSmallR,
          0,
          Math.PI * 2,
        );
        ctx.fill();

        if (useLayeredDepth) {
          ctx.fillStyle = SPECULAR_JADE_GLINT;
          ctx.beginPath();
          ctx.arc(ox + 0.90 * r, -0.30 * r, Math.max(0.75, 0.08 * r), 0, Math.PI * 2);
          ctx.fill();

          ctx.beginPath();
          traceDiamond(ctx, ox - 0.34 * r, -0.44 * r, 0.11 * r, 0.08 * r);
          ctx.fill();
          ctx.fillStyle = primary;
        }
        break;
      }

      case 'seal': {
        // Outer mitered square seal frame + inner concentric square stamp +
        // two vertical hanging jade tablet marks flanking left and right.
        writeLineCapSafe(ctx, 'square');
        writeLineJoinSafe(ctx, 'miter');
        const isSmall = r < 7.8;

        const outerHalf = (isMicro ? 0.55 : isSmall ? 0.48 : 0.56) * r;
        if (useLayeredDepth) {
          ctx.fillStyle = INK_BACKING_FILL;
          ctx.beginPath();
          traceChamferedSealPlate(ctx, 1.08 * r, 0.22 * r);
          ctx.fill();

          ctx.fillStyle = INK_INNER_WASH_FILL;
          ctx.beginPath();
          traceChamferedSealPlate(ctx, outerHalf, 0.08 * r);
          ctx.fill();
          ctx.fillStyle = primary;
        }

        strokeRectSafe(ctx, -outerHalf, -outerHalf, outerHalf * 2, outerHalf * 2);

        // Inner concentric square stamp (opened "回" negative-space moat at <= 16px)
        const innerHalf = (isMicro ? 0.15 : isSmall ? 0.19 : 0.22) * r;
        fillRectSafe(ctx, -innerHalf, -innerHalf, innerHalf * 2, innerHalf * 2);

        // Left & right vertical tablet marks (crisp straight bars at <= 18px to avoid blur)
        const tabX = (isMicro ? (size < 12 ? 0.98 : 1.04) : isSmall ? 0.96 : 0.94) * r;
        const tabHalfH = 0.52 * r;
        ctx.lineWidth =
          size < 7 ? lw * 0.85 : size < 12 ? Math.max(0.85, lw * 0.85) : Math.max(1.2, lw * 0.85);

        if (isSmall) {
          for (const dir of SIGN_PAIR) {
            ctx.beginPath();
            ctx.moveTo(dir * tabX, -tabHalfH);
            ctx.lineTo(dir * tabX, tabHalfH);
            ctx.stroke();
          }
        } else {
          const notchOut = 1.04 * r;
          const notchY = 0.18 * r;
          for (const dir of SIGN_PAIR) {
            ctx.beginPath();
            ctx.moveTo(dir * tabX, -tabHalfH);
            ctx.lineTo(dir * tabX, -notchY);
            ctx.lineTo(dir * notchOut, 0);
            ctx.lineTo(dir * tabX, notchY);
            ctx.lineTo(dir * tabX, tabHalfH);
            ctx.stroke();
          }
        }

        if (useLayeredDepth) {
          ctx.fillStyle = SPECULAR_AMBER_GLINT;
          ctx.beginPath();
          ctx.moveTo(-0.18 * r, -0.18 * r);
          ctx.lineTo(0.14 * r, -0.18 * r);
          ctx.lineTo(-0.18 * r, 0.14 * r);
          ctx.closePath();
          ctx.fill();
          ctx.fillStyle = primary;
        }
        break;
      }

      case 'echo': {
        // Twin offset crescent resonance rings cradling a small centered diamond core
        // + 2 symmetrical horizontal chime ticks at top and bottom.
        writeLineCapSafe(ctx, 'round');
        const ringR = (isMicro ? 0.96 : 0.86) * r;
        const offsetX = (isMicro ? 0.06 : 0.14) * r;

        if (useLayeredDepth) {
          ctx.fillStyle = INK_BACKING_FILL;
          ctx.beginPath();
          ctx.arc(0, 0, 1.08 * r, 0, Math.PI * 2);
          ctx.fill();

          ctx.fillStyle = INK_INNER_WASH_FILL;
          ctx.beginPath();
          traceDiamond(ctx, 0, 0, 0.52 * r, 0.64 * r);
          ctx.fill();
          ctx.fillStyle = primary;
        }

        // Left crescent resonance arc (wider outer span & trimmed sweep at <= 16px to clear chime ticks)
        ctx.beginPath();
        ctx.arc(
          offsetX,
          0,
          ringR,
          isMicro ? Math.PI * 0.78 : Math.PI * 0.74,
          isMicro ? Math.PI * 1.22 : Math.PI * 1.26,
          false,
        );
        ctx.stroke();

        // Right crescent resonance arc
        ctx.beginPath();
        ctx.arc(
          -offsetX,
          0,
          ringR,
          isMicro ? -Math.PI * 0.22 : -Math.PI * 0.26,
          isMicro ? Math.PI * 0.22 : Math.PI * 0.26,
          false,
        );
        ctx.stroke();

        // Centered solid diamond core
        ctx.beginPath();
        traceDiamond(ctx, 0, 0, (isMicro ? 0.24 : 0.27) * r, (isMicro ? 0.32 : 0.34) * r);
        ctx.fill();

        // Two symmetrical top & bottom chime ticks
        const tickW = (isMicro ? 0.24 : 0.28) * r;
        const tickY = (isMicro ? 0.92 : 0.86) * r;
        ctx.beginPath();
        ctx.moveTo(-tickW, -tickY);
        ctx.lineTo(tickW, -tickY);
        ctx.moveTo(-tickW, tickY);
        ctx.lineTo(tickW, tickY);
        ctx.stroke();

        if (useLayeredDepth) {
          ctx.fillStyle = SPECULAR_IVORY_GLINT;
          ctx.beginPath();
          ctx.moveTo(0, -0.26 * r);
          ctx.lineTo(0.12 * r, -0.04 * r);
          ctx.lineTo(0, 0.04 * r);
          ctx.lineTo(-0.18 * r, -0.02 * r);
          ctx.closePath();
          ctx.fill();
          ctx.fillStyle = primary;
        }
        break;
      }

      case 'ember': {
        // Crisp three-pointed upward triangular brazier/flame crown over a horizontal
        // ember bar + 1 floating diamond spark above.
        writeLineCapSafe(ctx, 'butt');
        writeLineJoinSafe(ctx, 'miter');
        const isSmall = r < 7.8;

        if (useLayeredDepth) {
          ctx.fillStyle = INK_BACKING_FILL;
          ctx.beginPath();
          traceChamferedSealPlate(ctx, 1.08 * r, 0.28 * r);
          ctx.fill();

          ctx.fillStyle = INK_INNER_WASH_FILL;
          ctx.beginPath();
          ctx.moveTo(0, -0.58 * r);
          ctx.lineTo(0.86 * r, 0.62 * r);
          ctx.lineTo(-0.86 * r, 0.62 * r);
          ctx.closePath();
          ctx.fill();
          ctx.fillStyle = primary;
        }

        // Floating diamond spark above center peak (lifted & separated cleanly at <= 16px)
        ctx.beginPath();
        traceDiamond(
          ctx,
          0,
          (isMicro ? -0.92 : isSmall ? -0.86 : -0.82) * r,
          (isMicro ? 0.20 : isSmall ? 0.23 : 0.17) * r,
          (isMicro ? 0.22 : isSmall ? 0.27 : 0.22) * r,
        );
        ctx.fill();

        // Three-pointed upward triangular brazier/flame crown (wider open valleys at <= 16px)
        const sideW = (isMicro ? 0.96 : isSmall ? 0.86 : 0.76) * r;
        const tipX = (isMicro ? 0.90 : isSmall ? 0.78 : 0.68) * r;
        const centerPeakY = (isMicro ? -0.44 : isSmall ? -0.46 : -0.40) * r;
        const sidePeakY = (isMicro ? -0.26 : isSmall ? -0.28 : -0.22) * r;
        const valleyX = (isMicro ? 0.34 : 0.28) * r;
        const valleyY = (isMicro ? 0.18 : 0.08) * r;
        const baseY = (isMicro ? 0.46 : isSmall ? 0.48 : 0.44) * r;
        ctx.beginPath();
        ctx.moveTo(-sideW, baseY);
        ctx.lineTo(-tipX, sidePeakY);
        ctx.lineTo(-valleyX, valleyY);
        ctx.lineTo(0, centerPeakY);
        ctx.lineTo(valleyX, valleyY);
        ctx.lineTo(tipX, sidePeakY);
        ctx.lineTo(sideW, baseY);
        ctx.closePath();
        ctx.fill();

        // Horizontal ember base bar
        const barY = (isMicro ? 0.94 : 0.82) * r;
        const barHalfW = (isMicro ? 0.92 : 0.88) * r;
        ctx.lineWidth =
          size < 7 ? lw * 1.1 : size < 12 ? Math.max(1.1, lw * 1.1) : Math.max(1.5, lw * 1.1);
        ctx.beginPath();
        ctx.moveTo(-barHalfW, barY);
        ctx.lineTo(barHalfW, barY);
        ctx.stroke();

        if (useLayeredDepth) {
          ctx.fillStyle = SPECULAR_AMBER_GLINT;
          ctx.beginPath();
          ctx.moveTo(-0.34 * r, 0.36 * r);
          ctx.lineTo(0, -0.16 * r);
          ctx.lineTo(0.34 * r, 0.36 * r);
          ctx.lineTo(0, 0.24 * r);
          ctx.closePath();
          ctx.fill();

          ctx.beginPath();
          traceDiamond(ctx, 0, -0.84 * r, 0.08 * r, 0.10 * r);
          ctx.fill();
          ctx.fillStyle = primary;
        }
        break;
      }

      default:
        assertNever(clan);
    }
  } finally {
    ctx.restore();
  }
}

/**
 * Draw a clan seal emblem (蚀渊 / 刻印 / 幽鸣 / 残薪) centered at (cx, cy).
 */
export function drawClanEmblem(
  ctx: CanvasRenderingContext2D,
  clan: ClanId,
  cx: number,
  cy: number,
  size: number,
  options?: EmblemOptions,
): void {
  if (
    typeof clan !== 'string' ||
    !isDrawable(ctx, cx, cy, size) ||
    !Object.prototype.hasOwnProperty.call(CLAN_COLORS, clan)
  ) {
    return;
  }
  const monochrome = readBooleanOptionSafe(options, 'monochrome');
  const rawCustomColor = resolveCustomColor(options);
  const oversizedCustomColor = rawCustomColor === OVERSIZED_EMBLEM_COLOR;
  const customColor = oversizedCustomColor ? undefined : rawCustomColor;
  const primary = resolvePrimaryColor(CLAN_COLORS[clan], monochrome, customColor);
  const lw = resolveLineWidth(size, options);
  const hasCustomColor = customColor !== undefined;
  drawCachedEmblem(
    ctx,
    'clan',
    clan,
    cx,
    cy,
    size,
    primary,
    lw,
    monochrome,
    hasCustomColor,
    oversizedCustomColor || readBooleanOptionSafe(options, 'bypassCache'),
    renderClanEmblemVector,
  );
}

function renderElementEmblemVector(
  ctx: EmblemDrawContext,
  element: ElementId,
  cx: number,
  cy: number,
  size: number,
  primary: string,
  lw: number,
  monochrome: boolean,
  hasCustomColor: boolean,
): void {
  const r = size * 0.42;
  const useLayeredDepth = !monochrome && !hasCustomColor && size >= 24;
  const isMicro = size <= 16;

  ctx.save();
  try {
    setupEmblemContext(ctx, cx, cy, primary, lw);
    switch (element) {
      case 'metal': {
        // Sharp faceted vertical blade-diamond with crisp cross-guard notch.
        // Vertical tips clamped to +/-0.84r (<=16px) or +/-0.86r so symmetric
        // miter joins stay strictly inside [-size/2, +size/2] with crisp cavity clearance.
        writeLineCapSafe(ctx, 'square');
        writeLineJoinSafe(ctx, 'miter');
        const tipY = (isMicro ? 0.84 : 0.86) * r;
        const shoulderX = (isMicro ? 0.50 : 0.46) * r;
        const guardHalfW = (isMicro ? 0.78 : 0.74) * r;

        if (useLayeredDepth) {
          ctx.fillStyle = INK_BACKING_FILL;
          ctx.beginPath();
          traceChamferedSealPlate(ctx, 1.06 * r, 0.34 * r);
          ctx.fill();

          ctx.fillStyle = INK_INNER_WASH_FILL;
          ctx.beginPath();
          ctx.moveTo(0, -0.82 * r);
          ctx.lineTo(0.42 * r, -0.04 * r);
          ctx.lineTo(0, 0.82 * r);
          ctx.lineTo(-0.42 * r, -0.04 * r);
          ctx.closePath();
          ctx.fill();
          ctx.fillStyle = primary;
        }

        ctx.beginPath();
        ctx.moveTo(0, -tipY);
        ctx.lineTo(shoulderX, -0.04 * r);
        ctx.lineTo(0, tipY);
        ctx.lineTo(-shoulderX, -0.04 * r);
        ctx.closePath();
        ctx.stroke();

        // Crisp horizontal cross-guard notch across the lower blade
        const guardY = 0.34 * r;
        ctx.beginPath();
        ctx.moveTo(-guardHalfW, guardY);
        ctx.lineTo(guardHalfW, guardY);
        ctx.stroke();

        if (useLayeredDepth) {
          ctx.fillStyle = SPECULAR_IVORY_GLINT;
          ctx.beginPath();
          ctx.moveTo(0, -0.64 * r);
          ctx.lineTo(0, 0.22 * r);
          ctx.lineTo(-0.28 * r, -0.04 * r);
          ctx.closePath();
          ctx.fill();
          ctx.fillStyle = primary;
        }
        break;
      }

      case 'wood': {
        // Central vertical bamboo/sprout spine with two symmetrical upward angled leaf-chevrons.
        writeLineCapSafe(ctx, isMicro ? 'butt' : 'round');
        writeLineJoinSafe(ctx, 'miter');

        if (useLayeredDepth) {
          ctx.fillStyle = INK_BACKING_FILL;
          ctx.beginPath();
          ctx.arc(0, 0, 1.06 * r, 0, Math.PI * 2);
          ctx.fill();

          ctx.fillStyle = INK_INNER_WASH_FILL;
          ctx.beginPath();
          traceDiamond(ctx, 0, 0.04 * r, 0.56 * r, 0.72 * r);
          ctx.fill();
          ctx.fillStyle = primary;
        }

        if (isMicro) {
          // Micro-HUD (<=16px): sleek non-bleeding stem + widened twin V-chevrons so
          // spine-to-arm negative-space pockets & 2-tier separation stay crisp at 12-16px.
          const spineLw =
            size < 7
              ? lw * 0.85
              : size < 12
                ? Math.max(0.85, lw * 0.78)
                : Math.max(1.06, lw * 0.72);
          const chevronLw =
            size < 7
              ? lw * 0.82
              : size < 12
                ? Math.max(0.82, lw * 0.76)
                : Math.max(1.04, lw * 0.70);

          // Vertical spine
          ctx.lineWidth = spineLw;
          ctx.beginPath();
          ctx.moveTo(0, -0.98 * r);
          ctx.lineTo(0, 0.98 * r);
          ctx.stroke();

          ctx.lineWidth = chevronLw;
          // Upper symmetrical upward leaf-chevron
          ctx.beginPath();
          ctx.moveTo(-0.90 * r, -0.78 * r);
          ctx.lineTo(0, -0.16 * r);
          ctx.lineTo(0.90 * r, -0.78 * r);
          ctx.stroke();

          // Lower symmetrical upward leaf-chevron
          ctx.beginPath();
          ctx.moveTo(-1.04 * r, 0.06 * r);
          ctx.lineTo(0, 0.74 * r);
          ctx.lineTo(1.04 * r, 0.06 * r);
          ctx.stroke();
        } else {
          // Vertical spine
          ctx.beginPath();
          ctx.moveTo(0, -0.92 * r);
          ctx.lineTo(0, 0.92 * r);
          ctx.stroke();

          // Upper symmetrical upward leaf-chevron
          ctx.beginPath();
          ctx.moveTo(-0.60 * r, -0.56 * r);
          ctx.lineTo(0, -0.08 * r);
          ctx.lineTo(0.60 * r, -0.56 * r);
          ctx.stroke();

          // Lower symmetrical upward leaf-chevron
          ctx.beginPath();
          ctx.moveTo(-0.82 * r, 0.04 * r);
          ctx.lineTo(0, 0.56 * r);
          ctx.lineTo(0.82 * r, 0.04 * r);
          ctx.stroke();
        }

        if (useLayeredDepth) {
          ctx.fillStyle = SPECULAR_JADE_GLINT;
          ctx.beginPath();
          traceDiamond(ctx, 0, -0.64 * r, 0.12 * r, 0.16 * r);
          traceDiamond(ctx, 0, 0.18 * r, 0.10 * r, 0.12 * r);
          ctx.fill();
          ctx.fillStyle = primary;
        }
        break;
      }

      case 'water': {
        // Graceful tear/drop core above wavy crest arc(s).
        writeLineCapSafe(ctx, 'round');
        writeLineJoinSafe(ctx, 'round');
        const isSmall = r < 7.8;
        const bezierCurveTo = readBezierCurveToSafe(ctx);
        const quadraticCurveTo = readQuadraticCurveToSafe(ctx);

        if (useLayeredDepth) {
          ctx.fillStyle = INK_BACKING_FILL;
          ctx.beginPath();
          ctx.arc(0, 0, 1.06 * r, 0, Math.PI * 2);
          ctx.fill();

          ctx.fillStyle = INK_INNER_WASH_FILL;
          ctx.beginPath();
          ctx.arc(0, 0.12 * r, 0.84 * r, Math.PI * 0.12, Math.PI * 0.88, false);
          ctx.closePath();
          ctx.fill();
          ctx.fillStyle = primary;
        }

        // Solid teardrop core at top
        const dropBottomY = (isSmall ? -0.08 : -0.14) * r;
        ctx.beginPath();
        ctx.moveTo(0, -0.96 * r);
        let drewDrop = false;
        if (bezierCurveTo !== null) {
          try {
            bezierCurveTo.call(
              ctx,
              0.38 * r,
              -0.54 * r,
              0.42 * r,
              dropBottomY - 0.04 * r,
              0,
              dropBottomY,
            );
            bezierCurveTo.call(
              ctx,
              -0.42 * r,
              dropBottomY - 0.04 * r,
              -0.38 * r,
              -0.54 * r,
              0,
              -0.96 * r,
            );
            drewDrop = true;
          } catch {
            ctx.beginPath();
            ctx.moveTo(0, -0.96 * r);
          }
        }
        if (!drewDrop) {
          // Polygonal teardrop fallback for minimal mocks lacking bezierCurveTo
          const dropMidY = (-0.96 * r + dropBottomY) * 0.5;
          ctx.lineTo(0.26 * r, dropMidY);
          ctx.lineTo(0.30 * r, dropBottomY - 0.14 * r);
          ctx.lineTo(0, dropBottomY);
          ctx.lineTo(-0.30 * r, dropBottomY - 0.14 * r);
          ctx.lineTo(-0.26 * r, dropMidY);
        }
        ctx.closePath();
        ctx.fill();

        if (isSmall) {
          // Single bold double-crest wave at <= 18px so bottom pixels never crowd or blur
          strokeDoubleCrestWaveSafe(
            ctx,
            quadraticCurveTo,
            -0.90 * r,
            0.56 * r,
            -0.45 * r,
            0.24 * r,
            0,
            0.54 * r,
            0.45 * r,
            0.84 * r,
            0.90 * r,
            0.48 * r,
            0.395 * r,
            0.675 * r,
          );
        } else {
          // Upper wavy crest arc
          strokeDoubleCrestWaveSafe(
            ctx,
            quadraticCurveTo,
            -0.88 * r,
            0.36 * r,
            -0.44 * r,
            0.10 * r,
            0,
            0.34 * r,
            0.44 * r,
            0.58 * r,
            0.88 * r,
            0.30 * r,
            0.225 * r,
            0.45 * r,
          );

          // Lower stacked wavy crest arc (kept inside bounds)
          strokeDoubleCrestWaveSafe(
            ctx,
            quadraticCurveTo,
            -0.72 * r,
            0.78 * r,
            -0.36 * r,
            0.54 * r,
            0,
            0.76 * r,
            0.36 * r,
            0.94 * r,
            0.72 * r,
            0.72 * r,
            0.655 * r,
            0.84 * r,
          );
        }

        if (useLayeredDepth) {
          ctx.fillStyle = SPECULAR_JADE_GLINT;
          ctx.beginPath();
          ctx.arc(-0.08 * r, -0.46 * r, Math.max(0.8, 0.11 * r), 0, Math.PI * 2);
          ctx.fill();
          ctx.fillStyle = primary;
        }
        break;
      }

      case 'fire': {
        // Layered double-tongue lantern flame (outer pointed silhouette +
        // genuinely transparent inner hollow cutout flame via evenodd fill).
        const bezierCurveTo = readBezierCurveToSafe(ctx);

        if (useLayeredDepth) {
          ctx.fillStyle = INK_BACKING_FILL;
          ctx.beginPath();
          ctx.arc(0, 0, 1.06 * r, 0, Math.PI * 2);
          ctx.fill();

          ctx.fillStyle = INK_INNER_WASH_FILL;
          ctx.beginPath();
          ctx.arc(0, 0.12 * r, 0.78 * r, 0, Math.PI * 2);
          ctx.fill();
          ctx.fillStyle = primary;
        }

        ctx.beginPath();

        let drewBezier = false;
        if (bezierCurveTo !== null) {
          try {
            if (isMicro) {
              // Micro-HUD (<=16px): deeper upper-left cleft & larger hollow lantern core
              // so twin-tongue silhouette & inner cutout stay unmistakable at 12-16px.
              ctx.moveTo(0.14 * r, -0.98 * r);
              bezierCurveTo.call(
                ctx,
                0.50 * r,
                -0.58 * r,
                0.86 * r,
                -0.16 * r,
                0.78 * r,
                0.34 * r,
              );
              bezierCurveTo.call(
                ctx,
                0.70 * r,
                0.78 * r,
                0.36 * r,
                0.98 * r,
                0,
                0.98 * r,
              );
              bezierCurveTo.call(
                ctx,
                -0.46 * r,
                0.98 * r,
                -0.86 * r,
                0.68 * r,
                -0.86 * r,
                0.18 * r,
              );
              bezierCurveTo.call(
                ctx,
                -0.86 * r,
                -0.16 * r,
                -0.84 * r,
                -0.40 * r,
                -0.68 * r,
                -0.60 * r,
              );
              bezierCurveTo.call(
                ctx,
                -0.52 * r,
                -0.34 * r,
                -0.46 * r,
                -0.06 * r,
                -0.32 * r,
                -0.04 * r,
              );
              bezierCurveTo.call(
                ctx,
                -0.12 * r,
                -0.34 * r,
                -0.02 * r,
                -0.68 * r,
                0.14 * r,
                -0.98 * r,
              );
              ctx.closePath();

              // Enlarged micro inner hollow cutout flame contour
              ctx.moveTo(0.10 * r, -0.32 * r);
              bezierCurveTo.call(
                ctx,
                0.42 * r,
                -0.02 * r,
                0.46 * r,
                0.38 * r,
                0.28 * r,
                0.56 * r,
              );
              bezierCurveTo.call(
                ctx,
                0.14 * r,
                0.68 * r,
                -0.12 * r,
                0.68 * r,
                -0.26 * r,
                0.54 * r,
              );
              bezierCurveTo.call(
                ctx,
                -0.38 * r,
                0.36 * r,
                -0.12 * r,
                0.02 * r,
                0.10 * r,
                -0.32 * r,
              );
              ctx.closePath();
            } else {
              // Outer double-tongue lantern flame contour
              ctx.moveTo(0.06 * r, -0.96 * r);
              bezierCurveTo.call(
                ctx,
                0.42 * r,
                -0.56 * r,
                0.84 * r,
                -0.16 * r,
                0.76 * r,
                0.34 * r,
              );
              bezierCurveTo.call(
                ctx,
                0.68 * r,
                0.78 * r,
                0.34 * r,
                0.96 * r,
                0,
                0.96 * r,
              );
              bezierCurveTo.call(
                ctx,
                -0.44 * r,
                0.96 * r,
                -0.82 * r,
                0.68 * r,
                -0.82 * r,
                0.22 * r,
              );
              bezierCurveTo.call(
                ctx,
                -0.82 * r,
                -0.06 * r,
                -0.74 * r,
                -0.28 * r,
                -0.56 * r,
                -0.50 * r,
              );
              bezierCurveTo.call(
                ctx,
                -0.48 * r,
                -0.28 * r,
                -0.36 * r,
                -0.16 * r,
                -0.24 * r,
                -0.20 * r,
              );
              bezierCurveTo.call(
                ctx,
                -0.14 * r,
                -0.50 * r,
                -0.08 * r,
                -0.76 * r,
                0.06 * r,
                -0.96 * r,
              );
              ctx.closePath();

              // Inner hollow cutout flame contour
              ctx.moveTo(0.04 * r, -0.14 * r);
              bezierCurveTo.call(
                ctx,
                0.32 * r,
                0.12 * r,
                0.38 * r,
                0.42 * r,
                0.24 * r,
                0.56 * r,
              );
              bezierCurveTo.call(
                ctx,
                0.14 * r,
                0.66 * r,
                -0.12 * r,
                0.66 * r,
                -0.24 * r,
                0.56 * r,
              );
              bezierCurveTo.call(
                ctx,
                -0.38 * r,
                0.42 * r,
                -0.28 * r,
                0.12 * r,
                0.04 * r,
                -0.14 * r,
              );
              ctx.closePath();
            }
            drewBezier = true;
          } catch {
            ctx.beginPath();
          }
        }
        if (!drewBezier) {
          // Polygonal double-tongue flame fallback for minimal mocks lacking bezierCurveTo
          if (isMicro) {
            ctx.moveTo(0.14 * r, -0.98 * r);
            ctx.lineTo(0.64 * r, -0.26 * r);
            ctx.lineTo(0.78 * r, 0.34 * r);
            ctx.lineTo(0.48 * r, 0.82 * r);
            ctx.lineTo(0, 0.98 * r);
            ctx.lineTo(-0.58 * r, 0.80 * r);
            ctx.lineTo(-0.86 * r, 0.18 * r);
            ctx.lineTo(-0.68 * r, -0.60 * r);
            ctx.lineTo(-0.32 * r, -0.04 * r);
            ctx.lineTo(-0.08 * r, -0.42 * r);
            ctx.closePath();

            ctx.moveTo(0.10 * r, -0.32 * r);
            ctx.lineTo(0.36 * r, 0.06 * r);
            ctx.lineTo(0.40 * r, 0.34 * r);
            ctx.lineTo(0.28 * r, 0.56 * r);
            ctx.lineTo(0, 0.66 * r);
            ctx.lineTo(-0.26 * r, 0.54 * r);
            ctx.lineTo(-0.32 * r, 0.30 * r);
            ctx.lineTo(-0.12 * r, 0.00 * r);
            ctx.closePath();
          } else {
            ctx.moveTo(0.06 * r, -0.96 * r);
            ctx.lineTo(0.58 * r, -0.28 * r);
            ctx.lineTo(0.76 * r, 0.34 * r);
            ctx.lineTo(0.46 * r, 0.80 * r);
            ctx.lineTo(0, 0.96 * r);
            ctx.lineTo(-0.56 * r, 0.78 * r);
            ctx.lineTo(-0.82 * r, 0.22 * r);
            ctx.lineTo(-0.56 * r, -0.50 * r);
            ctx.lineTo(-0.24 * r, -0.20 * r);
            ctx.closePath();

            ctx.moveTo(0.04 * r, -0.14 * r);
            ctx.lineTo(0.24 * r, 0.56 * r);
            ctx.lineTo(0, 0.64 * r);
            ctx.lineTo(-0.24 * r, 0.56 * r);
            ctx.closePath();
          }
        }

        ctx.fill('evenodd');

        if (useLayeredDepth) {
          ctx.fillStyle = SPECULAR_AMBER_GLINT;
          ctx.beginPath();
          traceDiamond(ctx, 0.02 * r, 0.34 * r, 0.14 * r, 0.19 * r);
          ctx.fill();
          ctx.fillStyle = primary;
        }
        break;
      }

      case 'earth': {
        // Stepped trapezoidal ritual altar: wide base slab, middle stone block, flat capstone.
        if (useLayeredDepth) {
          ctx.fillStyle = INK_BACKING_FILL;
          ctx.beginPath();
          traceChamferedSealPlate(ctx, 1.06 * r, 0.24 * r);
          ctx.fill();

          ctx.fillStyle = INK_INNER_WASH_FILL;
          ctx.beginPath();
          ctx.moveTo(-0.90 * r, 0.90 * r);
          ctx.lineTo(0.90 * r, 0.90 * r);
          ctx.lineTo(0.50 * r, -0.78 * r);
          ctx.lineTo(-0.50 * r, -0.78 * r);
          ctx.closePath();
          ctx.fill();
          ctx.fillStyle = primary;
        }

        // Micro-HUD (<=16px): symmetric 0.40*r upper & lower terrace gaps guarantee
        // a full clean a=0 separator row between every tier at 12x12, 13x13, 14x14, and 16x16.
        const t1TopY = (isMicro ? 0.59 : 0.44) * r;
        const t1BotY = (isMicro ? 0.99 : 0.86) * r;
        const t2TopY = (isMicro ? -0.19 : -0.20) * r;
        const t2BotY = (isMicro ? 0.19 : 0.22) * r;
        const capBottomY = (isMicro ? -0.59 : -0.42) * r;
        const capH = Math.max(lw, (isMicro ? 0.40 : 0.36) * r);
        const capTopY = Math.max((isMicro ? -0.99 : -0.88) * r, capBottomY - capH);

        // Tier 1: wide base slab
        ctx.beginPath();
        ctx.moveTo(-0.84 * r, t1TopY);
        ctx.lineTo(0.84 * r, t1TopY);
        ctx.lineTo(0.96 * r, t1BotY);
        ctx.lineTo(-0.96 * r, t1BotY);
        ctx.closePath();
        ctx.fill();

        // Tier 2: middle stone block
        ctx.beginPath();
        ctx.moveTo(-0.56 * r, t2TopY);
        ctx.lineTo(0.56 * r, t2TopY);
        ctx.lineTo(0.68 * r, t2BotY);
        ctx.lineTo(-0.68 * r, t2BotY);
        ctx.closePath();
        ctx.fill();

        // Tier 3: flat capstone
        ctx.beginPath();
        ctx.moveTo(-0.36 * r, capTopY);
        ctx.lineTo(0.36 * r, capTopY);
        ctx.lineTo(0.42 * r, capBottomY);
        ctx.lineTo(-0.42 * r, capBottomY);
        ctx.closePath();
        ctx.fill();

        if (useLayeredDepth) {
          ctx.fillStyle = SPECULAR_AMBER_GLINT;
          ctx.beginPath();
          ctx.moveTo(-0.30 * r, capTopY + 0.04 * r);
          ctx.lineTo(0.30 * r, capTopY + 0.04 * r);
          ctx.lineTo(0.26 * r, capTopY + 0.12 * r);
          ctx.lineTo(-0.26 * r, capTopY + 0.12 * r);
          ctx.closePath();
          ctx.fill();

          ctx.beginPath();
          ctx.moveTo(-0.48 * r, t2TopY + 0.04 * r);
          ctx.lineTo(0.48 * r, t2TopY + 0.04 * r);
          ctx.lineTo(0.44 * r, t2TopY + 0.12 * r);
          ctx.lineTo(-0.44 * r, t2TopY + 0.12 * r);
          ctx.closePath();
          ctx.fill();
          ctx.fillStyle = primary;
        }
        break;
      }

      default:
        assertNever(element);
    }
  } finally {
    ctx.restore();
  }
}

/**
 * Draw a WuXing (五行: 金/木/水/火/土) element emblem centered at (cx, cy).
 */
export function drawElementEmblem(
  ctx: CanvasRenderingContext2D,
  element: ElementId,
  cx: number,
  cy: number,
  size: number,
  options?: EmblemOptions,
): void {
  if (
    typeof element !== 'string' ||
    !isDrawable(ctx, cx, cy, size) ||
    !Object.prototype.hasOwnProperty.call(ELEMENT_COLORS, element)
  ) {
    return;
  }
  const monochrome = readBooleanOptionSafe(options, 'monochrome');
  const rawCustomColor = resolveCustomColor(options);
  const oversizedCustomColor = rawCustomColor === OVERSIZED_EMBLEM_COLOR;
  const customColor = oversizedCustomColor ? undefined : rawCustomColor;
  const primary = resolvePrimaryColor(ELEMENT_COLORS[element], monochrome, customColor);
  const lw = resolveLineWidth(size, options);
  const hasCustomColor = customColor !== undefined;
  drawCachedEmblem(
    ctx,
    'elem',
    element,
    cx,
    cy,
    size,
    primary,
    lw,
    monochrome,
    hasCustomColor,
    oversizedCustomColor || readBooleanOptionSafe(options, 'bypassCache'),
    renderElementEmblemVector,
  );
}

function renderRoomMarkerVector(
  ctx: EmblemDrawContext,
  marker: ActiveRoomMarker,
  cx: number,
  cy: number,
  size: number,
  primary: string,
  lw: number,
  monochrome: boolean,
  hasCustomColor: boolean,
): void {
  const r = size * 0.42;

  ctx.save();
  try {
    setupEmblemContext(ctx, cx, cy, primary, lw);
    switch (marker) {
      case 'entrance': {
        // Square-lintel Eastern stone gate (distinct from curved exit stair arch even at 12px).
        writeLineCapSafe(ctx, 'square');
        writeLineJoinSafe(ctx, 'miter');

        const topY = size < 8 ? -0.90 * r : size < 12 ? -0.78 * r : -0.66 * r;
        const lintelY = size < 8 ? -0.08 * r : size < 12 ? -0.24 * r : -0.34 * r;
        const pillarX = 0.56 * r;
        const baseY = 0.82 * r;

        // Top overhanging stone beam & lower tie-beam
        ctx.beginPath();
        ctx.moveTo(-0.90 * r, topY);
        ctx.lineTo(0.90 * r, topY);
        ctx.moveTo(-0.68 * r, lintelY);
        ctx.lineTo(0.68 * r, lintelY);
        // Twin vertical stone pillars
        ctx.moveTo(-pillarX, topY);
        ctx.lineTo(-pillarX, baseY);
        ctx.moveTo(pillarX, topY);
        ctx.lineTo(pillarX, baseY);
        ctx.stroke();
        break;
      }

      case 'encounter': {
        // Sharp notched downward chevron cradling crossed blades.
        writeLineCapSafe(ctx, 'square');
        writeLineJoinSafe(ctx, 'miter');
        const isCompact = size < 12;

        // Sharp downward outer chevron
        ctx.beginPath();
        if (isCompact) {
          ctx.moveTo(-0.90 * r, 0.12 * r);
          ctx.lineTo(0, 0.86 * r);
          ctx.lineTo(0.90 * r, 0.12 * r);
        } else {
          ctx.moveTo(-0.86 * r, -0.16 * r);
          ctx.lineTo(0, 0.88 * r);
          ctx.lineTo(0.86 * r, -0.16 * r);
        }
        ctx.stroke();

        // Crossed upper blades forming a notched combat silhouette
        ctx.lineWidth =
          size < 7 ? lw * 0.9 : isCompact ? Math.max(0.9, lw * 0.9) : Math.max(1.3, lw * 0.9);
        if (isCompact) {
          writeLineCapSafe(ctx, 'butt');
        }
        ctx.beginPath();
        if (isCompact) {
          ctx.moveTo(-0.78 * r, -0.94 * r);
          ctx.lineTo(0.30 * r, -0.12 * r);
          ctx.moveTo(0.78 * r, -0.94 * r);
          ctx.lineTo(-0.30 * r, -0.12 * r);
        } else {
          ctx.moveTo(-0.58 * r, -0.78 * r);
          ctx.lineTo(0.32 * r, 0.14 * r);
          ctx.moveTo(0.58 * r, -0.78 * r);
          ctx.lineTo(-0.32 * r, 0.14 * r);
        }
        ctx.stroke();
        break;
      }

      case 'relic': {
        // Hollow rotated diamond with glowing inner dot.
        writeLineJoinSafe(ctx, 'miter');

        ctx.beginPath();
        traceDiamond(ctx, 0, 0, 0.90 * r, 0.90 * r);
        ctx.stroke();

        const dotR =
          size < 7 ? 0.21 * r : size < 12 ? Math.max(0.72, 0.21 * r) : Math.max(1.4, 0.21 * r);
        if (!monochrome) {
          const precomputedHalo = RELIC_PALETTE_HALO_STYLES[primary];
          if (precomputedHalo !== undefined) {
            ctx.fillStyle = precomputedHalo;
            ctx.beginPath();
            ctx.arc(0, 0, dotR * 1.85, 0, Math.PI * 2);
            ctx.fill();
            ctx.fillStyle = primary;
          } else {
            const baseAlpha = readGlobalAlphaSafe(ctx);
            try {
              writeGlobalAlphaSafe(ctx, baseAlpha * 0.28);
              ctx.fillStyle = primary;
              ctx.beginPath();
              ctx.arc(0, 0, dotR * 1.85, 0, Math.PI * 2);
              ctx.fill();
            } finally {
              writeGlobalAlphaSafe(ctx, baseAlpha);
            }
          }
        }

        ctx.beginPath();
        ctx.arc(0, 0, dotR, 0, Math.PI * 2);
        ctx.fill();
        break;
      }

      case 'sanctuary': {
        // Calm 4-point lantern star inside an unbroken circle.
        ctx.beginPath();
        ctx.arc(0, 0, 0.90 * r, 0, Math.PI * 2);
        ctx.stroke();

        const outerStar = (size < 12 ? 0.48 : 0.58) * r;
        const innerStar = 0.17 * r;
        ctx.beginPath();
        ctx.moveTo(0, -outerStar);
        ctx.lineTo(innerStar, -innerStar);
        ctx.lineTo(outerStar, 0);
        ctx.lineTo(innerStar, innerStar);
        ctx.lineTo(0, outerStar);
        ctx.lineTo(-innerStar, innerStar);
        ctx.lineTo(-outerStar, 0);
        ctx.lineTo(-innerStar, -innerStar);
        ctx.closePath();
        ctx.fill();
        break;
      }

      case 'exit': {
        // Stepped descending stair glyph framed by an arch.
        writeLineCapSafe(ctx, 'square');
        writeLineJoinSafe(ctx, 'miter');

        const isCompact = size < 12;
        const archR = 0.84 * r;
        const springY = -0.06 * r;
        const legBottomY = (isCompact ? 0.92 : 0.84) * r;
        ctx.beginPath();
        ctx.moveTo(-archR, legBottomY);
        ctx.lineTo(-archR, springY);
        ctx.arc(0, springY, archR, Math.PI, 0, false);
        ctx.lineTo(archR, legBottomY);
        ctx.stroke();

        // 3-step descending staircase inside the arch
        ctx.lineWidth =
          size < 7 ? lw * 0.86 : isCompact ? Math.max(0.86, lw * 0.86) : Math.max(1.3, lw * 0.86);
        if (isCompact) {
          writeLineCapSafe(ctx, 'butt');
        }
        ctx.beginPath();
        if (isCompact) {
          ctx.moveTo(-0.49 * r, -0.02 * r);
          ctx.lineTo(-0.22 * r, -0.02 * r);
          ctx.lineTo(-0.22 * r, 0.40 * r);
          ctx.lineTo(0.22 * r, 0.40 * r);
          ctx.lineTo(0.22 * r, 0.82 * r);
          ctx.lineTo(0.49 * r, 0.82 * r);
        } else {
          ctx.moveTo(-0.48 * r, -0.10 * r);
          ctx.lineTo(-0.14 * r, -0.10 * r);
          ctx.lineTo(-0.14 * r, 0.28 * r);
          ctx.lineTo(0.20 * r, 0.28 * r);
          ctx.lineTo(0.20 * r, 0.66 * r);
          ctx.lineTo(0.50 * r, 0.66 * r);
        }
        ctx.stroke();
        break;
      }

      case 'boss': {
        // Horned hexagonal ritual seal with inner eye/diamond core.
        writeLineCapSafe(ctx, 'square');
        writeLineJoinSafe(ctx, 'miter');
        const isCompact = size < 12;

        const hexTopX = (isCompact ? 0.56 : 0.44) * r;
        const hexMidX = (isCompact ? 0.96 : 0.82) * r;
        const topY = (isCompact ? -0.59 : -0.50) * r;
        const midY = (isCompact ? 0.195 : 0.14) * r;
        const botY = (isCompact ? 0.98 : 0.78) * r;

        // Hexagonal ritual frame centered slightly low to give horns vertical headroom
        ctx.beginPath();
        ctx.moveTo(-hexTopX, topY);
        ctx.lineTo(hexTopX, topY);
        ctx.lineTo(hexMidX, midY);
        ctx.lineTo(hexTopX, botY);
        ctx.lineTo(-hexTopX, botY);
        ctx.lineTo(-hexMidX, midY);
        ctx.closePath();
        ctx.stroke();

        // Symmetrical ritual horns rising from the upper hexagonal corners
        const hornX = (isCompact ? 0.84 : 0.76) * r;
        const hornY = (isCompact ? -0.99 : -0.94) * r;
        if (isCompact) {
          writeLineCapSafe(ctx, 'round');
        }
        ctx.beginPath();
        ctx.moveTo(-hexTopX, topY);
        ctx.lineTo(-hornX, hornY);
        ctx.moveTo(hexTopX, topY);
        ctx.lineTo(hornX, hornY);
        ctx.stroke();

        // Inner eye/diamond core (amberPrimary by default, strictly 1-bit in monochrome)
        const coreColor =
          monochrome || hasCustomColor ? primary : PALETTE.amberPrimary;
        ctx.fillStyle = coreColor;
        ctx.beginPath();
        traceDiamond(
          ctx,
          0,
          midY,
          (isCompact ? 0.30 : 0.36) * r,
          (isCompact ? 0.24 : 0.26) * r,
        );
        ctx.fill();
        break;
      }

      case 'vault': {
        // Double-chamber coffer frame with horizontal clasp bar and solid inverted-trapezoid keyhole lock.
        writeLineCapSafe(ctx, 'square');
        writeLineJoinSafe(ctx, 'miter');
        const isCompact = size < 12;

        const outerHalf = (isCompact ? 1.01 : 0.78) * r;
        strokeRectSafe(ctx, -outerHalf, -outerHalf, outerHalf * 2, outerHalf * 2);

        // Inner horizontal lid clasp bar flush against the outer frame (leaves crisp open upper chamber at 9..11px)
        const claspY = (isCompact ? -0.22 : -0.14) * r;
        writeLineCapSafe(ctx, 'butt');
        ctx.lineWidth =
          size < 7 ? lw * 0.78 : isCompact ? Math.max(0.9, lw * 0.78) : Math.max(1.0, lw * 0.68);
        ctx.beginPath();
        ctx.moveTo(-outerHalf, claspY);
        ctx.lineTo(outerHalf, claspY);
        ctx.stroke();

        // Solid centered inverted-trapezoid keyhole lock plate with clean bottom clearance at 9..11px
        ctx.beginPath();
        if (isCompact) {
          ctx.moveTo(-0.32 * r, -0.22 * r);
          ctx.lineTo(0.32 * r, -0.22 * r);
          ctx.lineTo(0.18 * r, 0.34 * r);
          ctx.lineTo(-0.18 * r, 0.34 * r);
        } else {
          ctx.moveTo(-0.30 * r, -0.16 * r);
          ctx.lineTo(0.30 * r, -0.16 * r);
          ctx.lineTo(0.16 * r, 0.34 * r);
          ctx.lineTo(-0.16 * r, 0.34 * r);
        }
        ctx.closePath();
        ctx.fill();
        break;
      }

      case 'trap': {
        // Opposing inward-pointing triangular snare jaws over a crisp horizontal pressure-plate baseline.
        writeLineCapSafe(ctx, 'square');
        writeLineJoinSafe(ctx, 'miter');
        const isCompact = size < 12;

        // Left & right inward-pointing triangular snare jaws (vertically balanced with clean gap above plate)
        ctx.beginPath();
        for (const dir of SIGN_PAIR) {
          if (isCompact) {
            ctx.moveTo(dir * 0.92 * r, -0.92 * r);
            ctx.lineTo(dir * 0.14 * r, -0.28 * r);
            ctx.lineTo(dir * 0.92 * r, 0.30 * r);
          } else {
            ctx.moveTo(dir * 0.86 * r, -0.82 * r);
            ctx.lineTo(dir * 0.14 * r, -0.22 * r);
            ctx.lineTo(dir * 0.86 * r, 0.36 * r);
          }
          ctx.closePath();
        }
        ctx.fill();

        // Crisp horizontal pressure-plate baseline beneath the snare jaws
        const plateX = (isCompact ? 0.88 : 0.86) * r;
        const plateY = (isCompact ? 0.84 : 0.78) * r;
        ctx.beginPath();
        ctx.moveTo(-plateX, plateY);
        ctx.lineTo(plateX, plateY);
        ctx.stroke();
        break;
      }

      case 'altar': {
        // Flared trapezoid stone plinth supporting an upward-facing crescent chalice and offering diamond.
        writeLineCapSafe(ctx, 'round');
        writeLineJoinSafe(ctx, 'miter');
        const isCompact = size < 12;

        // Bottom flared trapezoid stone plinth (visibly wider than the chalice waist even at 9..11px)
        ctx.beginPath();
        if (isCompact) {
          ctx.moveTo(-0.50 * r, 0.56 * r);
          ctx.lineTo(0.50 * r, 0.56 * r);
          ctx.lineTo(0.98 * r, 0.96 * r);
          ctx.lineTo(-0.98 * r, 0.96 * r);
        } else {
          ctx.moveTo(-0.40 * r, 0.50 * r);
          ctx.lineTo(0.40 * r, 0.50 * r);
          ctx.lineTo(0.86 * r, 0.88 * r);
          ctx.lineTo(-0.86 * r, 0.88 * r);
        }
        ctx.closePath();
        ctx.fill();

        // Upward-facing crescent chalice arc resting on top of the plinth
        ctx.beginPath();
        ctx.arc(
          0,
          (isCompact ? -0.34 : -0.24) * r,
          (isCompact ? 0.72 : 0.62) * r,
          -Math.PI * 0.02,
          Math.PI * 1.02,
          false,
        );
        ctx.stroke();

        // Centered vertical offering droplet/diamond above the crescent
        ctx.beginPath();
        if (isCompact) {
          traceDiamond(ctx, 0, -0.64 * r, 0.26 * r, 0.38 * r);
        } else {
          traceDiamond(ctx, 0, -0.52 * r, 0.23 * r, 0.36 * r);
        }
        ctx.fill();
        break;
      }

      case 'elite': {
        // Heavy 3-prong trial crown crest over tall crossed Eastern halberd shafts.
        writeLineCapSafe(ctx, 'butt');
        writeLineJoinSafe(ctx, 'miter');
        const isCompact = size < 12;

        // Solid 3-prong trial crown crest in the upper third
        ctx.beginPath();
        if (isCompact) {
          ctx.moveTo(-0.76 * r, -0.46 * r);
          ctx.lineTo(-1.00 * r, -1.00 * r);
          ctx.lineTo(-0.36 * r, -0.68 * r);
          ctx.lineTo(0, -1.08 * r);
          ctx.lineTo(0.36 * r, -0.68 * r);
          ctx.lineTo(1.00 * r, -1.00 * r);
          ctx.lineTo(0.76 * r, -0.46 * r);
        } else {
          ctx.moveTo(-0.66 * r, -0.34 * r);
          ctx.lineTo(-0.86 * r, -0.86 * r);
          ctx.lineTo(-0.34 * r, -0.56 * r);
          ctx.lineTo(0, -0.96 * r);
          ctx.lineTo(0.34 * r, -0.56 * r);
          ctx.lineTo(0.86 * r, -0.86 * r);
          ctx.lineTo(0.66 * r, -0.34 * r);
        }
        ctx.closePath();
        ctx.fill();

        // Subtle amberBright crown-heart pip in default color mode (strictly 1-bit in monochrome)
        if (!monochrome && !hasCustomColor) {
          ctx.fillStyle = PALETTE.amberBright;
          ctx.beginPath();
          traceDiamond(ctx, 0, (isCompact ? -0.66 : -0.54) * r, 0.13 * r, 0.13 * r);
          ctx.fill();
          ctx.fillStyle = primary;
        }

        // Tall steep crossed halberd shafts below with clean open X legs
        ctx.lineWidth =
          size < 7 ? lw * 0.84 : isCompact ? Math.max(0.85, lw * 0.84) : Math.max(1.25, lw * 0.86);
        ctx.beginPath();
        for (const dir of SIGN_PAIR) {
          if (isCompact) {
            ctx.moveTo(dir * 0.80 * r, 0.04 * r);
            ctx.lineTo(-dir * 0.84 * r, 1.02 * r);
          } else {
            ctx.moveTo(dir * 0.72 * r, -0.06 * r);
            ctx.lineTo(-dir * 0.72 * r, 0.92 * r);
          }
        }
        ctx.stroke();

        // Sharp outward triangular halberd axe-ears flanking the upper shaft tips
        ctx.beginPath();
        for (const dir of SIGN_PAIR) {
          if (isCompact) {
            ctx.moveTo(dir * 0.80 * r, 0.04 * r);
            ctx.lineTo(dir * 1.04 * r, 0.26 * r);
            ctx.lineTo(dir * 0.64 * r, 0.20 * r);
          } else {
            ctx.moveTo(dir * 0.72 * r, -0.06 * r);
            ctx.lineTo(dir * 0.92 * r, 0.16 * r);
            ctx.lineTo(dir * 0.56 * r, 0.10 * r);
          }
          ctx.closePath();
        }
        ctx.fill();
        break;
      }

      case 'secret': {
        // Explicit 3-segment broken/gapped archway doorframe (zero setLineDash reliance) + centered diamond spark.
        writeLineCapSafe(ctx, 'butt');
        writeLineJoinSafe(ctx, 'miter');
        const isCompact = size < 12;

        ctx.beginPath();
        if (isCompact) {
          // Segment 1: left broken doorway jamb
          ctx.moveTo(-0.98 * r, 0.96 * r);
          ctx.lineTo(-0.98 * r, -0.06 * r);
          // Segment 2: top gapped chamfered archway crown
          ctx.moveTo(-0.62 * r, -0.62 * r);
          ctx.lineTo(-0.24 * r, -0.94 * r);
          ctx.lineTo(0.24 * r, -0.94 * r);
          ctx.lineTo(0.62 * r, -0.62 * r);
          // Segment 3: right broken doorway jamb
          ctx.moveTo(0.98 * r, -0.06 * r);
          ctx.lineTo(0.98 * r, 0.96 * r);
        } else {
          // Segment 1: left broken doorway jamb
          ctx.moveTo(-0.78 * r, 0.86 * r);
          ctx.lineTo(-0.78 * r, -0.10 * r);
          // Segment 2: top gapped chamfered archway crown
          ctx.moveTo(-0.56 * r, -0.56 * r);
          ctx.lineTo(-0.22 * r, -0.82 * r);
          ctx.lineTo(0.22 * r, -0.82 * r);
          ctx.lineTo(0.56 * r, -0.56 * r);
          // Segment 3: right broken doorway jamb
          ctx.moveTo(0.78 * r, -0.10 * r);
          ctx.lineTo(0.78 * r, 0.86 * r);
        }
        ctx.stroke();

        // Crisp 4-point diamond spark centered in the doorway gap
        ctx.beginPath();
        if (isCompact) {
          traceDiamond(ctx, 0, 0.24 * r, 0.36 * r, 0.48 * r);
        } else {
          traceDiamond(ctx, 0, 0.16 * r, 0.34 * r, 0.44 * r);
        }
        ctx.fill();
        break;
      }

      default:
        assertNever(marker);
    }
  } finally {
    ctx.restore();
  }
}

/**
 * Draw a colorblind-safe dungeon room marker centered at (cx, cy).
 * Passing `marker = 'none'` is an explicit no-op.
 */
export function drawRoomMarker(
  ctx: CanvasRenderingContext2D,
  marker: RoomMarker,
  cx: number,
  cy: number,
  size: number,
  options?: EmblemOptions,
): void {
  if (
    typeof marker !== 'string' ||
    marker === 'none' ||
    !isDrawable(ctx, cx, cy, size) ||
    !Object.prototype.hasOwnProperty.call(ROOM_MARKER_COLORS, marker)
  ) {
    return;
  }
  const monochrome = readBooleanOptionSafe(options, 'monochrome');
  const rawCustomColor = resolveCustomColor(options);
  const oversizedCustomColor = rawCustomColor === OVERSIZED_EMBLEM_COLOR;
  const customColor = oversizedCustomColor ? undefined : rawCustomColor;
  const primary = resolvePrimaryColor(ROOM_MARKER_COLORS[marker], monochrome, customColor);
  const lw = resolveLineWidth(size, options);
  const hasCustomColor = customColor !== undefined;
  drawCachedEmblem(
    ctx,
    'room',
    marker,
    cx,
    cy,
    size,
    primary,
    lw,
    monochrome,
    hasCustomColor,
    oversizedCustomColor || readBooleanOptionSafe(options, 'bypassCache'),
    renderRoomMarkerVector,
  );
}

function renderStatusGlyphVector(
  ctx: EmblemDrawContext,
  kind: StatusGlyphKind,
  cx: number,
  cy: number,
  size: number,
  primary: string,
  lw: number,
  monochrome: boolean,
  hasCustomColor: boolean,
): void {
  const r = size * 0.42;
  const isMicro = size <= 16;
  const useLayeredDepth = !monochrome && !hasCustomColor && size >= 24;

  ctx.save();
  try {
    setupEmblemContext(ctx, cx, cy, primary, lw);
    switch (kind) {
      case 'shield': {
        // Hexagonal jade ward buckler with vertical central rib.
        writeLineCapSafe(ctx, 'square');
        writeLineJoinSafe(ctx, 'miter');

        if (useLayeredDepth) {
          ctx.fillStyle = INK_BACKING_FILL;
          ctx.beginPath();
          ctx.moveTo(0, -1.08 * r);
          ctx.lineTo(0.90 * r, -0.54 * r);
          ctx.lineTo(0.84 * r, 0.40 * r);
          ctx.lineTo(0, 1.08 * r);
          ctx.lineTo(-0.84 * r, 0.40 * r);
          ctx.lineTo(-0.90 * r, -0.54 * r);
          ctx.closePath();
          ctx.fill();

          ctx.fillStyle = INK_INNER_WASH_FILL;
          ctx.beginPath();
          ctx.moveTo(0, -0.82 * r);
          ctx.lineTo(0.64 * r, -0.38 * r);
          ctx.lineTo(0.58 * r, 0.28 * r);
          ctx.lineTo(0, 0.80 * r);
          ctx.lineTo(-0.58 * r, 0.28 * r);
          ctx.lineTo(-0.64 * r, -0.38 * r);
          ctx.closePath();
          ctx.fill();
          ctx.fillStyle = primary;
        }

        const upperShoulderX = (isMicro ? 0.84 : 0.76) * r;
        const upperShoulderY = (isMicro ? -0.48 : -0.46) * r;
        const lowerWaistX = (isMicro ? 0.78 : 0.70) * r;
        const lowerWaistY = (isMicro ? 0.36 : 0.34) * r;

        ctx.beginPath();
        ctx.moveTo(0, -0.94 * r);
        ctx.lineTo(upperShoulderX, upperShoulderY);
        ctx.lineTo(lowerWaistX, lowerWaistY);
        ctx.lineTo(0, 0.94 * r);
        ctx.lineTo(-lowerWaistX, lowerWaistY);
        ctx.lineTo(-upperShoulderX, upperShoulderY);
        ctx.closePath();
        ctx.stroke();

        // Central ward ridge (butt cap & crisp negative-space clearance at <= 16px)
        ctx.lineWidth =
          size < 7 ? lw * 0.88 : size < 12 ? Math.max(0.88, lw * 0.88) : Math.max(1.3, lw * 0.88);
        if (isMicro) {
          writeLineCapSafe(ctx, 'butt');
          ctx.beginPath();
          ctx.moveTo(0, -0.35 * r);
          ctx.lineTo(0, 0.35 * r);
          ctx.stroke();
        } else {
          ctx.beginPath();
          ctx.moveTo(0, -0.42 * r);
          ctx.lineTo(0, 0.44 * r);
          ctx.stroke();
        }

        if (useLayeredDepth) {
          ctx.fillStyle = SPECULAR_JADE_GLINT;
          ctx.beginPath();
          ctx.moveTo(0, -0.40 * r);
          ctx.lineTo(0.11 * r, -0.06 * r);
          ctx.lineTo(0, 0.36 * r);
          ctx.lineTo(-0.11 * r, -0.06 * r);
          ctx.closePath();
          ctx.fill();
          ctx.fillStyle = primary;
        }
        break;
      }

      case 'weakness': {
        // Fractured hollow circle with downward crack chevron.
        writeLineCapSafe(ctx, 'butt');
        writeLineJoinSafe(ctx, 'miter');

        if (useLayeredDepth) {
          ctx.fillStyle = INK_BACKING_FILL;
          ctx.beginPath();
          ctx.arc(0, 0, 1.08 * r, 0, Math.PI * 2);
          ctx.fill();

          ctx.fillStyle = INK_INNER_WASH_FILL;
          ctx.beginPath();
          ctx.arc(0, 0, 0.68 * r, 0, Math.PI * 2);
          ctx.fill();
          ctx.fillStyle = primary;
        }

        const ringR = (isMicro ? 0.90 : 0.86) * r;
        // Left fractured arc
        ctx.beginPath();
        ctx.arc(0, 0, ringR, Math.PI * 0.70, Math.PI * 1.36, false);
        ctx.stroke();

        // Right fractured arc
        ctx.beginPath();
        ctx.arc(0, 0, ringR, -Math.PI * 0.36, Math.PI * 0.30, false);
        ctx.stroke();

        // Downward crack chevron in the center (opened clearance & round join at <= 16px)
        writeLineCapSafe(ctx, 'round');
        if (isMicro) {
          writeLineJoinSafe(ctx, 'round');
          ctx.lineWidth =
            size < 7 ? lw * 0.85 : size < 12 ? Math.max(0.85, lw * 0.85) : Math.max(1.15, lw * 0.82);
          ctx.beginPath();
          ctx.moveTo(-0.34 * r, -0.14 * r);
          ctx.lineTo(0, 0.34 * r);
          ctx.lineTo(0.34 * r, -0.14 * r);
          ctx.stroke();
        } else {
          ctx.beginPath();
          ctx.moveTo(-0.40 * r, -0.14 * r);
          ctx.lineTo(0, 0.46 * r);
          ctx.lineTo(0.40 * r, -0.14 * r);
          ctx.stroke();
        }

        if (useLayeredDepth) {
          ctx.fillStyle = SPECULAR_IVORY_GLINT;
          ctx.beginPath();
          traceDiamond(ctx, 0, -0.30 * r, 0.14 * r, 0.16 * r);
          ctx.fill();
          ctx.fillStyle = primary;
        }
        break;
      }

      case 'hostility': {
        // Sharp upward dual-fang / spiked crest (wide open V-cleft at <= 16px so fangs never blur shut).
        if (useLayeredDepth) {
          ctx.fillStyle = INK_BACKING_FILL;
          ctx.beginPath();
          traceChamferedSealPlate(ctx, 1.08 * r, 0.26 * r);
          ctx.fill();

          ctx.fillStyle = INK_INNER_WASH_FILL;
          ctx.beginPath();
          ctx.moveTo(-0.78 * r, 0.30 * r);
          ctx.lineTo(-0.54 * r, -0.78 * r);
          ctx.lineTo(0, -0.10 * r);
          ctx.lineTo(0.54 * r, -0.78 * r);
          ctx.lineTo(0.78 * r, 0.30 * r);
          ctx.lineTo(0, 0.78 * r);
          ctx.closePath();
          ctx.fill();
          ctx.fillStyle = primary;
        }

        ctx.beginPath();
        if (isMicro) {
          ctx.moveTo(-0.68 * r, -0.94 * r);
          ctx.lineTo(-0.20 * r, 0.10 * r);
          ctx.lineTo(0, 0.18 * r);
          ctx.lineTo(0.20 * r, 0.10 * r);
          ctx.lineTo(0.68 * r, -0.94 * r);
          ctx.lineTo(0.90 * r, 0.30 * r);
          ctx.lineTo(0.38 * r, 0.84 * r);
          ctx.lineTo(0, 0.50 * r);
          ctx.lineTo(-0.38 * r, 0.84 * r);
          ctx.lineTo(-0.90 * r, 0.30 * r);
        } else {
          ctx.moveTo(-0.56 * r, -0.94 * r);
          ctx.lineTo(-0.16 * r, 0.08 * r);
          ctx.lineTo(0, -0.24 * r);
          ctx.lineTo(0.16 * r, 0.08 * r);
          ctx.lineTo(0.56 * r, -0.94 * r);
          ctx.lineTo(0.84 * r, 0.30 * r);
          ctx.lineTo(0.36 * r, 0.82 * r);
          ctx.lineTo(0, 0.48 * r);
          ctx.lineTo(-0.36 * r, 0.82 * r);
          ctx.lineTo(-0.84 * r, 0.30 * r);
        }
        ctx.closePath();
        ctx.fill();

        if (useLayeredDepth) {
          ctx.fillStyle = SPECULAR_AMBER_GLINT;
          ctx.beginPath();
          for (const dir of SIGN_PAIR) {
            ctx.moveTo(dir * 0.50 * r, -0.62 * r);
            ctx.lineTo(dir * 0.62 * r, 0.16 * r);
            ctx.lineTo(dir * 0.36 * r, 0.42 * r);
            ctx.lineTo(dir * 0.38 * r, 0.06 * r);
            ctx.closePath();
          }
          ctx.fill();
          ctx.fillStyle = primary;
        }
        break;
      }

      case 'charge': {
        // Geometric vertical lantern bolt / stacked twin diamonds (wider waist separation at <= 16px).
        if (useLayeredDepth) {
          ctx.fillStyle = INK_BACKING_FILL;
          ctx.beginPath();
          traceDiamond(ctx, 0, 0, 0.96 * r, 1.08 * r);
          ctx.fill();

          ctx.fillStyle = INK_INNER_WASH_FILL;
          ctx.beginPath();
          traceDiamond(ctx, 0, 0, 0.68 * r, 0.88 * r);
          ctx.fill();
          ctx.fillStyle = primary;
        }

        const offsetY = (isMicro ? 0.56 : 0.52) * r;
        const halfH = (isMicro ? 0.41 : 0.44) * r;
        ctx.beginPath();
        traceDiamond(ctx, 0, -offsetY, 0.48 * r, halfH);
        traceDiamond(ctx, 0, offsetY, 0.48 * r, halfH);
        ctx.fill();

        if (useLayeredDepth) {
          ctx.fillStyle = SPECULAR_IVORY_GLINT;
          ctx.beginPath();
          ctx.moveTo(0, -offsetY - 0.28 * r);
          ctx.lineTo(0.18 * r, -offsetY - 0.02 * r);
          ctx.lineTo(0, -offsetY + 0.18 * r);
          ctx.lineTo(-0.22 * r, -offsetY - 0.02 * r);
          ctx.closePath();
          ctx.moveTo(0, offsetY - 0.28 * r);
          ctx.lineTo(0.18 * r, offsetY - 0.02 * r);
          ctx.lineTo(0, offsetY + 0.18 * r);
          ctx.lineTo(-0.22 * r, offsetY - 0.02 * r);
          ctx.closePath();
          ctx.fill();
          ctx.fillStyle = primary;
        }
        break;
      }

      case 'ally': {
        // Upward solid jade chevron inside a complete ring.
        if (useLayeredDepth) {
          ctx.fillStyle = INK_BACKING_FILL;
          ctx.beginPath();
          ctx.arc(0, 0, 1.08 * r, 0, Math.PI * 2);
          ctx.fill();

          ctx.fillStyle = INK_INNER_WASH_FILL;
          ctx.beginPath();
          ctx.arc(0, 0, 0.72 * r, 0, Math.PI * 2);
          ctx.fill();
          ctx.fillStyle = primary;
        }

        const ringR = (isMicro ? 0.95 : 0.90) * r;
        ctx.beginPath();
        ctx.arc(0, 0, ringR, 0, Math.PI * 2);
        ctx.stroke();

        ctx.beginPath();
        if (isMicro) {
          ctx.moveTo(0, -0.48 * r);
          ctx.lineTo(0.47 * r, 0.20 * r);
          ctx.lineTo(0.30 * r, 0.38 * r);
          ctx.lineTo(0, 0);
          ctx.lineTo(-0.30 * r, 0.38 * r);
          ctx.lineTo(-0.47 * r, 0.20 * r);
        } else {
          ctx.moveTo(0, -0.52 * r);
          ctx.lineTo(0.52 * r, 0.24 * r);
          ctx.lineTo(0.34 * r, 0.44 * r);
          ctx.lineTo(0, 0.02 * r);
          ctx.lineTo(-0.34 * r, 0.44 * r);
          ctx.lineTo(-0.52 * r, 0.24 * r);
        }
        ctx.closePath();
        ctx.fill();

        if (useLayeredDepth) {
          ctx.fillStyle = SPECULAR_JADE_GLINT;
          ctx.beginPath();
          ctx.moveTo(0, -0.40 * r);
          ctx.lineTo(0.36 * r, 0.14 * r);
          ctx.lineTo(0.28 * r, 0.24 * r);
          ctx.lineTo(0, -0.14 * r);
          ctx.lineTo(-0.28 * r, 0.24 * r);
          ctx.lineTo(-0.36 * r, 0.14 * r);
          ctx.closePath();
          ctx.fill();
          ctx.fillStyle = primary;
        }
        break;
      }

      case 'foe': {
        // Downward hollow notched triangle (opened V-notch & round join at <= 16px so notch never blurs shut).
        if (useLayeredDepth) {
          ctx.fillStyle = INK_BACKING_FILL;
          ctx.beginPath();
          ctx.moveTo(-1.04 * r, -0.82 * r);
          ctx.lineTo(-0.24 * r, -0.82 * r);
          ctx.lineTo(0, -0.44 * r);
          ctx.lineTo(0.24 * r, -0.82 * r);
          ctx.lineTo(1.04 * r, -0.82 * r);
          ctx.lineTo(0, 1.08 * r);
          ctx.closePath();
          ctx.fill();

          ctx.fillStyle = INK_INNER_WASH_FILL;
          ctx.beginPath();
          ctx.moveTo(-0.74 * r, -0.56 * r);
          ctx.lineTo(-0.26 * r, -0.56 * r);
          ctx.lineTo(0, -0.16 * r);
          ctx.lineTo(0.26 * r, -0.56 * r);
          ctx.lineTo(0.74 * r, -0.56 * r);
          ctx.lineTo(0, 0.76 * r);
          ctx.closePath();
          ctx.fill();
          ctx.fillStyle = primary;
        }

        if (isMicro) {
          writeLineCapSafe(ctx, 'round');
          writeLineJoinSafe(ctx, 'round');
          ctx.lineWidth =
            size < 7 ? lw * 0.86 : size < 12 ? Math.max(0.90, lw * 0.86) : Math.max(1.25, lw * 0.86);
          ctx.beginPath();
          ctx.moveTo(-0.94 * r, -0.74 * r);
          ctx.lineTo(-0.38 * r, -0.74 * r);
          ctx.lineTo(0, -0.34 * r);
          ctx.lineTo(0.38 * r, -0.74 * r);
          ctx.lineTo(0.94 * r, -0.74 * r);
          ctx.lineTo(0, 0.92 * r);
          ctx.closePath();
          ctx.stroke();
        } else {
          writeLineCapSafe(ctx, 'square');
          writeLineJoinSafe(ctx, 'miter');
          ctx.beginPath();
          ctx.moveTo(-0.86 * r, -0.66 * r);
          ctx.lineTo(-0.28 * r, -0.66 * r);
          ctx.lineTo(0, -0.24 * r);
          ctx.lineTo(0.28 * r, -0.66 * r);
          ctx.lineTo(0.86 * r, -0.66 * r);
          ctx.lineTo(0, 0.88 * r);
          ctx.closePath();
          ctx.stroke();
        }

        if (useLayeredDepth) {
          ctx.fillStyle = SPECULAR_AMBER_GLINT;
          ctx.beginPath();
          ctx.arc(0, -0.70 * r, Math.max(0.95, 0.12 * r), 0, Math.PI * 2);
          ctx.fill();
          ctx.fillStyle = primary;
        }
        break;
      }

      default:
        assertNever(kind);
    }
  } finally {
    ctx.restore();
  }
}

/**
 * Draw a combat / HUD status glyph (shield, weakness, hostility, charge, ally, foe)
 * centered at (cx, cy).
 */
export function drawStatusGlyph(
  ctx: CanvasRenderingContext2D,
  kind: StatusGlyphKind,
  cx: number,
  cy: number,
  size: number,
  options?: EmblemOptions,
): void {
  if (
    typeof kind !== 'string' ||
    !isDrawable(ctx, cx, cy, size) ||
    !Object.prototype.hasOwnProperty.call(STATUS_GLYPH_COLORS, kind)
  ) {
    return;
  }
  const monochrome = readBooleanOptionSafe(options, 'monochrome');
  const rawCustomColor = resolveCustomColor(options);
  const oversizedCustomColor = rawCustomColor === OVERSIZED_EMBLEM_COLOR;
  const customColor = oversizedCustomColor ? undefined : rawCustomColor;
  const primary = resolvePrimaryColor(STATUS_GLYPH_COLORS[kind], monochrome, customColor);
  const lw = resolveLineWidth(size, options);
  const hasCustomColor = customColor !== undefined;
  drawCachedEmblem(
    ctx,
    'status',
    kind,
    cx,
    cy,
    size,
    primary,
    lw,
    monochrome,
    hasCustomColor,
    oversizedCustomColor || readBooleanOptionSafe(options, 'bypassCache'),
    renderStatusGlyphVector,
  );
}

const RELIC_CATEGORY_COLORS: Readonly<Record<RelicCategory, string>> = {
  combat: PALETTE.amberPrimary,
  dungeon: PALETTE.elWater,
  pact: PALETTE.weaknessViolet,
};

function renderRelicCategoryEmblemVector(
  ctx: EmblemDrawContext,
  category: RelicCategory,
  cx: number,
  cy: number,
  size: number,
  primary: string,
  lw: number,
  monochrome: boolean,
  hasCustomColor: boolean,
): void {
  const r = size * 0.42;
  const isMicro = size <= 16;
  const useLayeredDepth = !monochrome && !hasCustomColor && size >= 24;

  ctx.save();
  try {
    setupEmblemContext(ctx, cx, cy, primary, lw);
    switch (category) {
      case 'combat': {
        // Upright carved ritual blade with crossguard (1-bit clear weapon silhouette, never mistaken for "×")
        writeLineCapSafe(ctx, isMicro ? 'butt' : 'square');
        writeLineJoinSafe(ctx, 'miter');

        if (useLayeredDepth) {
          ctx.fillStyle = INK_BACKING_FILL;
          ctx.beginPath();
          traceChamferedSealPlate(ctx, 1.08 * r, 0.28 * r);
          ctx.fill();

          ctx.fillStyle = INK_INNER_WASH_FILL;
          ctx.beginPath();
          traceDiamond(ctx, 0, -0.06 * r, 0.62 * r, 0.92 * r);
          ctx.fill();
          ctx.fillStyle = primary;
        }

        if (isMicro) {
          // Crisp carved blade separated cleanly above a butt-capped wide crossguard & pommel shaft
          ctx.beginPath();
          ctx.moveTo(0, -1.04 * r);
          ctx.lineTo(0.42 * r, -0.32 * r);
          ctx.lineTo(0.16 * r, 0.10 * r);
          ctx.lineTo(-0.16 * r, 0.10 * r);
          ctx.lineTo(-0.42 * r, -0.32 * r);
          ctx.closePath();
          ctx.fill();

          ctx.beginPath();
          ctx.moveTo(-0.82 * r, 0.48 * r);
          ctx.lineTo(0.82 * r, 0.48 * r);
          ctx.moveTo(0, 0.48 * r);
          ctx.lineTo(0, 1.04 * r);
          ctx.stroke();
        } else {
          ctx.beginPath();
          ctx.moveTo(0, -0.94 * r);
          ctx.lineTo(0.34 * r, -0.22 * r);
          ctx.lineTo(0.14 * r, 0.36 * r);
          ctx.lineTo(-0.14 * r, 0.36 * r);
          ctx.lineTo(-0.34 * r, -0.22 * r);
          ctx.closePath();
          ctx.fill();

          ctx.beginPath();
          ctx.moveTo(-0.56 * r, 0.38 * r);
          ctx.lineTo(0.56 * r, 0.38 * r);
          ctx.moveTo(0, 0.38 * r);
          ctx.lineTo(0, 0.90 * r);
          ctx.stroke();
        }

        if (useLayeredDepth) {
          ctx.fillStyle = SPECULAR_AMBER_GLINT;
          ctx.beginPath();
          ctx.moveTo(0, -0.76 * r);
          ctx.lineTo(0.12 * r, -0.20 * r);
          ctx.lineTo(0, 0.24 * r);
          ctx.lineTo(-0.12 * r, -0.20 * r);
          ctx.closePath();
          ctx.fill();
          ctx.fillStyle = primary;
        }
        break;
      }

      case 'dungeon': {
        if (isMicro) {
          // Open pitched stone-lantern eaves chevron (round cap/join avoids sharp acute miter spikes)
          writeLineCapSafe(ctx, 'round');
          writeLineJoinSafe(ctx, 'round');
          ctx.beginPath();
          ctx.moveTo(-0.92 * r, -0.60 * r);
          ctx.lineTo(0, -0.96 * r);
          ctx.lineTo(0.92 * r, -0.60 * r);
          ctx.stroke();

          // Wide lantern chamber with crisp negative-space moat around the centered flame core
          writeLineCapSafe(ctx, 'square');
          writeLineJoinSafe(ctx, 'miter');
          ctx.lineWidth =
            size < 7 ? lw * 0.85 : size < 12 ? Math.max(0.85, lw * 0.85) : Math.max(1.15, lw * 0.78);
          strokeRectSafe(ctx, -0.64 * r, -0.52 * r, 1.28 * r, 0.98 * r);

          ctx.beginPath();
          traceDiamond(ctx, 0, -0.03 * r, 0.17 * r, 0.17 * r);
          ctx.fill();

          // Base plinth bar cleanly separated below the lantern chamber
          writeLineCapSafe(ctx, 'butt');
          ctx.lineWidth = size < 7 ? lw : size < 12 ? Math.max(1.0, lw) : Math.max(1.3, lw);
          ctx.beginPath();
          ctx.moveTo(-0.84 * r, 0.96 * r);
          ctx.lineTo(0.84 * r, 0.96 * r);
          ctx.stroke();
        } else {
          writeLineCapSafe(ctx, 'square');
          writeLineJoinSafe(ctx, 'miter');

          if (useLayeredDepth) {
            ctx.fillStyle = INK_BACKING_FILL;
            ctx.beginPath();
            traceChamferedSealPlate(ctx, 1.08 * r, 0.24 * r);
            ctx.fill();

            ctx.fillStyle = INK_INNER_WASH_FILL;
            ctx.beginPath();
            ctx.moveTo(-0.44 * r, -0.38 * r);
            ctx.lineTo(0.44 * r, -0.38 * r);
            ctx.lineTo(0.44 * r, 0.46 * r);
            ctx.lineTo(-0.44 * r, 0.46 * r);
            ctx.closePath();
            ctx.fill();
            ctx.fillStyle = primary;
          }

          // Stone lantern eaves + rectangular lantern body + base plinth
          ctx.beginPath();
          ctx.moveTo(-0.82 * r, -0.44 * r);
          ctx.lineTo(0, -0.88 * r);
          ctx.lineTo(0.82 * r, -0.44 * r);
          ctx.closePath();
          ctx.stroke();

          strokeRectSafe(ctx, -0.46 * r, -0.40 * r, 0.92 * r, 0.88 * r);

          ctx.beginPath();
          traceDiamond(ctx, 0, 0.04 * r, 0.22 * r, 0.24 * r);
          ctx.fill();

          ctx.lineWidth = size < 12 ? Math.max(1.0, lw) : Math.max(1.3, lw);
          ctx.beginPath();
          ctx.moveTo(-0.72 * r, 0.80 * r);
          ctx.lineTo(0.72 * r, 0.80 * r);
          ctx.stroke();

          if (useLayeredDepth) {
            ctx.fillStyle = SPECULAR_JADE_GLINT;
            ctx.beginPath();
            traceDiamond(ctx, 0, 0.02 * r, 0.11 * r, 0.13 * r);
            ctx.fill();
            ctx.fillStyle = primary;
          }
        }
        break;
      }

      case 'pact': {
        if (useLayeredDepth) {
          ctx.fillStyle = INK_BACKING_FILL;
          ctx.beginPath();
          ctx.arc(0, 0, 1.08 * r, 0, Math.PI * 2);
          ctx.fill();

          ctx.fillStyle = INK_INNER_WASH_FILL;
          ctx.beginPath();
          ctx.arc(0, 0, 0.64 * r, 0, Math.PI * 2);
          ctx.fill();
          ctx.fillStyle = primary;
        }

        const outerR = (isMicro ? (size < 12 ? 0.98 : 1.02) : 0.86) * r;
        ctx.beginPath();
        ctx.arc(0, 0, outerR, 0, Math.PI * 2);
        ctx.stroke();

        if (isMicro) {
          writeLineCapSafe(ctx, 'butt');
        }
        ctx.lineWidth =
          size < 7 ? lw * 0.82 : size < 12 ? Math.max(0.82, lw * 0.82) : Math.max(1.2, lw * 0.82);
        ctx.beginPath();
        ctx.arc(
          0,
          0,
          (isMicro ? 0.50 : 0.44) * r,
          isMicro ? -Math.PI * 0.80 : -Math.PI * 0.85,
          isMicro ? Math.PI * 0.60 : Math.PI * 0.65,
          false,
        );
        ctx.stroke();

        const coreHalf = (isMicro ? 0.16 : 0.18) * r;
        ctx.beginPath();
        traceDiamond(ctx, 0, 0, coreHalf, coreHalf);
        ctx.fill();

        if (useLayeredDepth) {
          ctx.fillStyle = SPECULAR_IVORY_GLINT;
          ctx.beginPath();
          traceDiamond(ctx, 0, 0, 0.09 * r, 0.09 * r);
          ctx.fill();

          ctx.beginPath();
          ctx.arc(0.30 * r, -0.30 * r, Math.max(0.75, 0.08 * r), 0, Math.PI * 2);
          ctx.fill();
          ctx.fillStyle = primary;
        }
        break;
      }

      default:
        assertNever(category);
    }
  } finally {
    ctx.restore();
  }
}

/**
 * Draw a compact 1-bit-legible geometric emblem for a relic category
 * (`combat` blade-diamond, `dungeon` carved lantern, `pact` concentric seal ring).
 */
export function drawRelicCategoryEmblem(
  ctx: CanvasRenderingContext2D,
  category: RelicCategory,
  cx: number,
  cy: number,
  size: number,
  options?: EmblemOptions,
): void {
  if (
    typeof category !== 'string' ||
    !isDrawable(ctx, cx, cy, size) ||
    !Object.prototype.hasOwnProperty.call(RELIC_CATEGORY_COLORS, category)
  ) {
    return;
  }
  const monochrome = readBooleanOptionSafe(options, 'monochrome');
  const rawCustomColor = resolveCustomColor(options);
  const oversizedCustomColor = rawCustomColor === OVERSIZED_EMBLEM_COLOR;
  const customColor = oversizedCustomColor ? undefined : rawCustomColor;
  const primary = resolvePrimaryColor(RELIC_CATEGORY_COLORS[category], monochrome, customColor);
  const lw = resolveLineWidth(size, options);
  const hasCustomColor = customColor !== undefined;
  drawCachedEmblem(
    ctx,
    'relic',
    category,
    cx,
    cy,
    size,
    primary,
    lw,
    monochrome,
    hasCustomColor,
    oversizedCustomColor || readBooleanOptionSafe(options, 'bypassCache'),
    renderRelicCategoryEmblemVector,
  );
}
