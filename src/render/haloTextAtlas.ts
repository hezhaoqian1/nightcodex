/**
 * Single-canvas shelf-packed sprite atlas for outlined ("halo") stage text labels.
 *
 * Eliminates repeated Chromium Skia CPU `strokeText()` + `fillText()` rasterization
 * on static/semi-static stage labels by caching rasterized glyph bitmaps into one
 * strictly bounded offscreen canvas (default 512x512 = 1 MiB max) and blitting via
 * `drawImage()`.
 *
 * Zero external dependencies. Lazy allocation on first live draw. Full fallback to
 * caller's direct `strokeText()` + `fillText()` path whenever inputs are ineligible,
 * DOM/Canvas2D is unavailable, or a label exceeds atlas dimensions.
 */

export const DEFAULT_HALO_ATLAS_WIDTH = 512;
export const DEFAULT_HALO_ATLAS_HEIGHT = 512;
export const DEFAULT_HALO_ATLAS_MAX_ENTRIES = 192;
export const MAX_HALO_ATLAS_DIMENSION = 4096;
export const MAX_HALO_ATLAS_ENTRIES = 4096;
export const MAX_HALO_TEXT_LENGTH = 96;
export const MAX_HALO_STYLE_LENGTH = 128;

/** Inter-cell gutter in logical pixels to prevent bilinear sampling bleed. */
const CELL_GAP = 2;
/** Extra anti-aliasing/hinting margin beyond half stroke width on every cell edge. */
const EXTRA_CELL_PAD = 3;
/** Default font size fallback (px) when font string has no parseable px size. */
const FALLBACK_FONT_SIZE_PX = 14;
const MIN_FONT_SIZE_PX = 4;
const MAX_FONT_SIZE_PX = 256;
const TRANSFORM_IDENTITY_EPS = 1e-3;

const FONT_SIZE_PX_RE = /(?:^|\s)(\d+(?:\.\d+)?)px(?=$|[\s/,])/i;

export interface HaloTextAtlasOptions {
  readonly width?: number;
  readonly height?: number;
  readonly maxEntries?: number;
}

export interface HaloTextDrawParams {
  readonly text: string;
  readonly x: number;
  readonly y: number;
  readonly font: string;
  readonly fillColor: string;
  readonly strokeColor: string;
  readonly strokeWidth: number;
  readonly textAlign: CanvasTextAlign;
  readonly textBaseline: CanvasTextBaseline;
  readonly maxWidth?: number;
}

export interface HaloTextAtlasStats {
  readonly entries: number;
  readonly hits: number;
  readonly misses: number;
  readonly resets: number;
  readonly hasCanvas: boolean;
}

interface AtlasEntry {
  readonly sx: number;
  readonly sy: number;
  readonly sw: number;
  readonly sh: number;
  readonly drawWidth: number;
  readonly anchorOffsetX: number;
  readonly anchorOffsetY: number;
}

interface GlyphLayout {
  readonly sw: number;
  readonly sh: number;
  readonly drawWidth: number;
  readonly anchorOffsetX: number;
  readonly anchorOffsetY: number;
}

function isBlankString(value: string): boolean {
  return value.trim().length === 0;
}

function isTargetContextCompatible(targetCtx: CanvasRenderingContext2D): boolean {
  try {
    if ((targetCtx as { readonly direction?: unknown }).direction === 'rtl') {
      return false;
    }
    if (typeof targetCtx.getTransform === 'function') {
      const m = targetCtx.getTransform();
      if (m !== null && m !== undefined) {
        if (
          !Number.isFinite(m.a) ||
          !Number.isFinite(m.b) ||
          !Number.isFinite(m.c) ||
          !Number.isFinite(m.d) ||
          Math.abs(m.a - 1) > TRANSFORM_IDENTITY_EPS ||
          Math.abs(m.d - 1) > TRANSFORM_IDENTITY_EPS ||
          Math.abs(m.b) > TRANSFORM_IDENTITY_EPS ||
          Math.abs(m.c) > TRANSFORM_IDENTITY_EPS
        ) {
          return false;
        }
      }
    }
    return true;
  } catch {
    return false;
  }
}

function readOptionNumber(
  options: HaloTextAtlasOptions | null | undefined,
  key: keyof HaloTextAtlasOptions,
): number | undefined {
  if (
    options === null ||
    options === undefined ||
    (typeof options !== 'object' && typeof options !== 'function')
  ) {
    return undefined;
  }
  try {
    const value = options[key];
    return typeof value === 'number' ? value : undefined;
  } catch {
    return undefined;
  }
}

function sanitizePositiveInt(value: number | undefined, fallback: number, max: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 1) {
    return fallback;
  }
  return Math.min(max, Math.floor(value));
}

function parseFontSizePx(font: string): number {
  const match = FONT_SIZE_PX_RE.exec(font);
  if (match === null || match[1] === undefined) {
    return FALLBACK_FONT_SIZE_PX;
  }
  const parsed = Number.parseFloat(match[1]);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    return FALLBACK_FONT_SIZE_PX;
  }
  return Math.max(MIN_FONT_SIZE_PX, Math.min(MAX_FONT_SIZE_PX, parsed));
}

function isValidTextAlign(value: CanvasTextAlign): boolean {
  return (
    value === 'left' ||
    value === 'right' ||
    value === 'center' ||
    value === 'start' ||
    value === 'end'
  );
}

function isValidTextBaseline(value: CanvasTextBaseline): boolean {
  return (
    value === 'top' ||
    value === 'hanging' ||
    value === 'middle' ||
    value === 'alphabetic' ||
    value === 'ideographic' ||
    value === 'bottom'
  );
}

function computeAlignedDx(
  x: number,
  textAlign: CanvasTextAlign,
  entry: AtlasEntry,
): number {
  switch (textAlign) {
    case 'center':
      return x - entry.drawWidth * 0.5 - entry.anchorOffsetX;
    case 'right':
    case 'end':
      return x - entry.drawWidth - entry.anchorOffsetX;
    case 'left':
    case 'start':
    default:
      return x - entry.anchorOffsetX;
  }
}

function buildEntryKey(
  font: string,
  fillColor: string,
  strokeColor: string,
  strokeWidth: number,
  maxWidth: number | undefined,
  textBaseline: CanvasTextBaseline,
  text: string,
): string {
  const maxWidthToken = maxWidth === undefined ? '' : String(maxWidth);
  return `${font}\0${fillColor}\0${strokeColor}\0${strokeWidth}\0${maxWidthToken}\0${textBaseline}\0${text}`;
}

/**
 * Returns `true` ONLY when `ctx` is backed by a real browser `HTMLCanvasElement`
 * and exposes `drawImage()`. Safe in SSR/Node environments where `HTMLCanvasElement`
 * is undefined, and rejects headless mock contexts whose `canvas` is null or fake.
 */
export function canUseRealCanvasHaloAtlas(
  ctx: CanvasRenderingContext2D | null | undefined,
): boolean {
  if (
    ctx === null ||
    ctx === undefined ||
    (typeof ctx !== 'object' && typeof ctx !== 'function')
  ) {
    return false;
  }
  try {
    if (typeof HTMLCanvasElement !== 'function') {
      return false;
    }
    if (typeof ctx.drawImage !== 'function') {
      return false;
    }
    return ctx.canvas instanceof HTMLCanvasElement;
  } catch {
    return false;
  }
}

export class HaloTextAtlas {
  private readonly atlasWidth: number;
  private readonly atlasHeight: number;
  private readonly maxEntriesLimit: number;

  private canvas: HTMLCanvasElement | null = null;
  private ctx: CanvasRenderingContext2D | null = null;
  private unavailable = false;

  private readonly entries = new Map<string, AtlasEntry>();
  private cursorX = 0;
  private cursorY = 0;
  private rowHeight = 0;

  private hits = 0;
  private misses = 0;
  private resets = 0;

  constructor(options?: HaloTextAtlasOptions) {
    this.atlasWidth = sanitizePositiveInt(
      readOptionNumber(options, 'width'),
      DEFAULT_HALO_ATLAS_WIDTH,
      MAX_HALO_ATLAS_DIMENSION,
    );
    this.atlasHeight = sanitizePositiveInt(
      readOptionNumber(options, 'height'),
      DEFAULT_HALO_ATLAS_HEIGHT,
      MAX_HALO_ATLAS_DIMENSION,
    );
    this.maxEntriesLimit = sanitizePositiveInt(
      readOptionNumber(options, 'maxEntries'),
      DEFAULT_HALO_ATLAS_MAX_ENTRIES,
      MAX_HALO_ATLAS_ENTRIES,
    );
  }

  get width(): number {
    return this.atlasWidth;
  }

  get height(): number {
    return this.atlasHeight;
  }

  get maxEntries(): number {
    return this.maxEntriesLimit;
  }

  /**
   * Attempts to draw an outlined ("halo") text label via the cached sprite atlas.
   *
   * Returns `true` when blitted to `targetCtx` via `drawImage()`.
   * Returns `false` cleanly (without throwing) whenever the caller should fall back
   * to direct `strokeText()` + `fillText()`.
   */
  tryDrawHaloText(
    targetCtx: CanvasRenderingContext2D,
    params: HaloTextDrawParams,
  ): boolean {
    if (
      targetCtx === null ||
      targetCtx === undefined ||
      (typeof targetCtx !== 'object' && typeof targetCtx !== 'function') ||
      params === null ||
      params === undefined ||
      (typeof params !== 'object' && typeof params !== 'function')
    ) {
      return false;
    }

    try {
      if (typeof targetCtx.drawImage !== 'function') {
        return false;
      }
    } catch {
      return false;
    }

    if (!isTargetContextCompatible(targetCtx)) {
      return false;
    }

    let rawText: unknown;
    let rawX: unknown;
    let rawY: unknown;
    let rawFont: unknown;
    let rawFillColor: unknown;
    let rawStrokeColor: unknown;
    let rawStrokeWidth: unknown;
    let rawTextAlign: unknown;
    let rawTextBaseline: unknown;
    let rawMaxWidth: unknown;
    try {
      rawText = params.text;
      rawX = params.x;
      rawY = params.y;
      rawFont = params.font;
      rawFillColor = params.fillColor;
      rawStrokeColor = params.strokeColor;
      rawStrokeWidth = params.strokeWidth;
      rawTextAlign = params.textAlign;
      rawTextBaseline = params.textBaseline;
      rawMaxWidth = params.maxWidth;
    } catch {
      return false;
    }

    if (
      typeof rawText !== 'string' ||
      rawText.length === 0 ||
      rawText.length > MAX_HALO_TEXT_LENGTH ||
      isBlankString(rawText)
    ) {
      return false;
    }
    if (
      typeof rawX !== 'number' ||
      typeof rawY !== 'number' ||
      typeof rawStrokeWidth !== 'number' ||
      !Number.isFinite(rawX) ||
      !Number.isFinite(rawY) ||
      !Number.isFinite(rawStrokeWidth) ||
      rawStrokeWidth < 0
    ) {
      return false;
    }
    if (
      rawMaxWidth !== undefined &&
      (typeof rawMaxWidth !== 'number' || !Number.isFinite(rawMaxWidth) || rawMaxWidth <= 0)
    ) {
      return false;
    }
    if (
      typeof rawFont !== 'string' ||
      rawFont.length > MAX_HALO_STYLE_LENGTH ||
      isBlankString(rawFont) ||
      typeof rawFillColor !== 'string' ||
      rawFillColor.length > MAX_HALO_STYLE_LENGTH ||
      isBlankString(rawFillColor) ||
      typeof rawStrokeColor !== 'string' ||
      rawStrokeColor.length > MAX_HALO_STYLE_LENGTH ||
      (rawStrokeWidth > 0 && isBlankString(rawStrokeColor)) ||
      typeof rawTextAlign !== 'string' ||
      !isValidTextAlign(rawTextAlign as CanvasTextAlign) ||
      typeof rawTextBaseline !== 'string' ||
      !isValidTextBaseline(rawTextBaseline as CanvasTextBaseline)
    ) {
      return false;
    }

    const text = rawText;
    const x = rawX;
    const y = rawY;
    const font = rawFont;
    const fillColor = rawFillColor;
    const strokeColor = rawStrokeColor;
    const strokeWidth = rawStrokeWidth;
    const textAlign = rawTextAlign as CanvasTextAlign;
    const textBaseline = rawTextBaseline as CanvasTextBaseline;
    const maxWidth = rawMaxWidth;

    const key = buildEntryKey(
      font,
      fillColor,
      strokeColor,
      strokeWidth,
      maxWidth,
      textBaseline,
      text,
    );
    const cached = this.entries.get(key);
    if (cached !== undefined && this.canvas !== null) {
      if (!this.blitEntry(targetCtx, this.canvas, cached, x, y, textAlign)) {
        return false;
      }
      this.hits += 1;
      return true;
    }

    const atlasCtx = this.ensureAtlasContext();
    if (atlasCtx === null || this.canvas === null) {
      return false;
    }

    const layout = this.measureGlyphLayout(
      atlasCtx,
      text,
      font,
      strokeWidth,
      textBaseline,
      maxWidth,
    );
    if (layout === null) {
      return false;
    }

    if (layout.sw > this.atlasWidth || layout.sh > this.atlasHeight) {
      return false;
    }

    const placement = this.allocateCell(atlasCtx, layout.sw, layout.sh);
    if (placement === null) {
      return false;
    }

    const anchorX = placement.cellX + layout.anchorOffsetX;
    const anchorY = placement.cellY + layout.anchorOffsetY;

    try {
      atlasCtx.font = font;
      atlasCtx.textAlign = 'left';
      atlasCtx.textBaseline = textBaseline;

      if (strokeWidth > 0) {
        atlasCtx.lineJoin = 'round';
        atlasCtx.lineCap = 'round';
        atlasCtx.miterLimit = 2;
        atlasCtx.strokeStyle = strokeColor;
        atlasCtx.lineWidth = strokeWidth;
        if (maxWidth !== undefined) {
          atlasCtx.strokeText(text, anchorX, anchorY, maxWidth);
        } else {
          atlasCtx.strokeText(text, anchorX, anchorY);
        }
      }

      atlasCtx.fillStyle = fillColor;
      if (maxWidth !== undefined) {
        atlasCtx.fillText(text, anchorX, anchorY, maxWidth);
      } else {
        atlasCtx.fillText(text, anchorX, anchorY);
      }
    } catch {
      try {
        atlasCtx.clearRect(placement.cellX, placement.cellY, layout.sw, layout.sh);
      } catch {
        // Dispose dirty/broken backing canvas so ghosted stroke pixels can never pollute future cells.
        this.dispose();
      }
      return false;
    }

    this.cursorX = placement.nextCursorX;
    this.cursorY = placement.nextCursorY;
    this.rowHeight = placement.nextRowHeight;

    const entry: AtlasEntry = {
      sx: placement.cellX,
      sy: placement.cellY,
      sw: layout.sw,
      sh: layout.sh,
      drawWidth: layout.drawWidth,
      anchorOffsetX: layout.anchorOffsetX,
      anchorOffsetY: layout.anchorOffsetY,
    };
    this.entries.set(key, entry);
    this.misses += 1;

    return this.blitEntry(targetCtx, this.canvas, entry, x, y, textAlign);
  }

  /**
   * Clears cached glyph entries and resets shelf packing while keeping the
   * allocated backing canvas alive (ideal for floor transitions).
   */
  clear(): void {
    this.entries.clear();
    this.cursorX = 0;
    this.cursorY = 0;
    this.rowHeight = 0;
    if (this.ctx !== null) {
      try {
        this.ctx.clearRect(0, 0, this.atlasWidth, this.atlasHeight);
      } catch {
        // Dispose dirty/broken backing canvas so next draw lazily allocates a pristine canvas (zero ghosted pixels).
        this.dispose();
      }
    }
  }

  /**
   * Releases the backing canvas storage (`width = 0; height = 0`), clears cached
   * entries, and unlatches `unavailable` for scene teardown or `contextrestored`.
   */
  dispose(): void {
    if (this.canvas !== null) {
      this.zeroCanvas(this.canvas);
    }
    this.canvas = null;
    this.ctx = null;
    this.entries.clear();
    this.cursorX = 0;
    this.cursorY = 0;
    this.rowHeight = 0;
    this.unavailable = false;
  }

  /**
   * Full reset: disposes any backing canvas, unlatches `unavailable`, and zeroes
   * telemetry counters (`hits`, `misses`, `resets`).
   */
  reset(): void {
    this.dispose();
    this.hits = 0;
    this.misses = 0;
    this.resets = 0;
  }

  getStats(): HaloTextAtlasStats {
    return {
      entries: this.entries.size,
      hits: this.hits,
      misses: this.misses,
      resets: this.resets,
      hasCanvas: this.canvas !== null && this.ctx !== null,
    };
  }

  private ensureAtlasContext(): CanvasRenderingContext2D | null {
    if (this.ctx !== null && this.canvas !== null) {
      return this.ctx;
    }
    if (this.unavailable) {
      return null;
    }
    let doc: Document;
    let createElementFn: unknown;
    try {
      if (typeof document === 'undefined' || document === null) {
        return null;
      }
      doc = document;
      createElementFn = doc.createElement;
    } catch {
      return null;
    }
    if (typeof createElementFn !== 'function') {
      return null;
    }

    let canvas: HTMLCanvasElement;
    try {
      canvas = Reflect.apply(
        createElementFn as (tagName: string) => HTMLCanvasElement,
        doc,
        ['canvas'],
      );
    } catch {
      this.unavailable = true;
      return null;
    }
    if (canvas === null || canvas === undefined) {
      this.unavailable = true;
      return null;
    }

    try {
      canvas.width = this.atlasWidth;
      canvas.height = this.atlasHeight;
      const ctx =
        typeof canvas.getContext === 'function' ? (canvas.getContext('2d') ?? null) : null;
      if (
        ctx === null ||
        typeof ctx.measureText !== 'function' ||
        typeof ctx.strokeText !== 'function' ||
        typeof ctx.fillText !== 'function' ||
        typeof ctx.clearRect !== 'function'
      ) {
        this.zeroCanvas(canvas);
        this.unavailable = true;
        return null;
      }
      this.canvas = canvas;
      this.ctx = ctx;
      return ctx;
    } catch {
      this.zeroCanvas(canvas);
      this.unavailable = true;
      return null;
    }
  }

  private zeroCanvas(canvas: HTMLCanvasElement): void {
    try {
      canvas.width = 0;
      canvas.height = 0;
    } catch {
      // Ignore dimension assignment errors on broken mocks.
    }
  }

  private measureGlyphLayout(
    atlasCtx: CanvasRenderingContext2D,
    text: string,
    font: string,
    strokeWidth: number,
    textBaseline: CanvasTextBaseline,
    maxWidth: number | undefined,
  ): GlyphLayout | null {
    let rawWidth: unknown;
    let rawAscent: unknown;
    let rawDescent: unknown;
    let rawBBoxLeft: unknown;
    let rawBBoxRight: unknown;
    try {
      atlasCtx.font = font;
      atlasCtx.textAlign = 'left';
      atlasCtx.textBaseline = textBaseline;
      const metrics = atlasCtx.measureText(text);
      if (metrics === null || metrics === undefined) {
        return null;
      }
      rawWidth = metrics.width;
      rawAscent = metrics.actualBoundingBoxAscent;
      rawDescent = metrics.actualBoundingBoxDescent;
      rawBBoxLeft = metrics.actualBoundingBoxLeft;
      rawBBoxRight = metrics.actualBoundingBoxRight;
    } catch {
      return null;
    }

    if (typeof rawWidth !== 'number' || !Number.isFinite(rawWidth) || rawWidth <= 0) {
      return null;
    }

    const drawWidth = maxWidth !== undefined ? Math.min(rawWidth, maxWidth) : rawWidth;
    const scaleX = drawWidth / rawWidth;

    const halfStroke = Math.ceil(strokeWidth * 0.5);
    const pad = halfStroke + EXTRA_CELL_PAD;

    let above: number;
    let below: number;
    if (
      typeof rawAscent === 'number' &&
      typeof rawDescent === 'number' &&
      Number.isFinite(rawAscent) &&
      Number.isFinite(rawDescent) &&
      (rawAscent > 0 || rawDescent > 0)
    ) {
      above = Math.max(0, Math.ceil(rawAscent));
      below = Math.max(0, Math.ceil(rawDescent));
    } else {
      const fontPx = parseFontSizePx(font);
      switch (textBaseline) {
        case 'top':
        case 'hanging':
          above = Math.ceil(fontPx * 0.3);
          below = Math.ceil(fontPx * 1.3);
          break;
        case 'bottom':
        case 'ideographic':
          above = Math.ceil(fontPx * 1.3);
          below = Math.ceil(fontPx * 0.3);
          break;
        case 'middle':
          above = Math.ceil(fontPx * 0.85);
          below = Math.ceil(fontPx * 0.85);
          break;
        case 'alphabetic':
        default:
          above = Math.ceil(fontPx * 1.15);
          below = Math.ceil(fontPx * 0.45);
          break;
      }
    }

    const scaledBBoxLeft =
      typeof rawBBoxLeft === 'number' && Number.isFinite(rawBBoxLeft) && rawBBoxLeft > 0
        ? rawBBoxLeft * scaleX
        : 0;
    const anchorOffsetX = Math.max(pad, Math.ceil(scaledBBoxLeft) + halfStroke + EXTRA_CELL_PAD);

    const scaledBBoxRight =
      typeof rawBBoxRight === 'number' && Number.isFinite(rawBBoxRight) && rawBBoxRight > 0
        ? rawBBoxRight * scaleX
        : 0;
    const rightSpan = Math.max(drawWidth, scaledBBoxRight);

    const sw = anchorOffsetX + Math.ceil(rightSpan) + pad;
    const anchorOffsetY = pad + above;
    const sh = anchorOffsetY + below + pad;

    return {
      sw,
      sh,
      drawWidth,
      anchorOffsetX,
      anchorOffsetY,
    };
  }

  private allocateCell(
    atlasCtx: CanvasRenderingContext2D,
    cellW: number,
    cellH: number,
  ): {
    readonly cellX: number;
    readonly cellY: number;
    readonly nextCursorX: number;
    readonly nextCursorY: number;
    readonly nextRowHeight: number;
  } | null {
    if (this.entries.size >= this.maxEntriesLimit) {
      if (!this.resetShelfForOverflow(atlasCtx)) {
        return null;
      }
      return {
        cellX: 0,
        cellY: 0,
        nextCursorX: cellW,
        nextCursorY: 0,
        nextRowHeight: cellH,
      };
    }

    if (this.cursorX === 0) {
      if (this.cursorY + cellH <= this.atlasHeight) {
        return {
          cellX: 0,
          cellY: this.cursorY,
          nextCursorX: cellW,
          nextCursorY: this.cursorY,
          nextRowHeight: Math.max(this.rowHeight, cellH),
        };
      }
    } else {
      const candidateX = this.cursorX + CELL_GAP;
      if (
        candidateX + cellW <= this.atlasWidth &&
        this.cursorY + cellH <= this.atlasHeight
      ) {
        return {
          cellX: candidateX,
          cellY: this.cursorY,
          nextCursorX: candidateX + cellW,
          nextCursorY: this.cursorY,
          nextRowHeight: Math.max(this.rowHeight, cellH),
        };
      }

      const nextY = this.cursorY + this.rowHeight + CELL_GAP;
      if (nextY + cellH <= this.atlasHeight) {
        return {
          cellX: 0,
          cellY: nextY,
          nextCursorX: cellW,
          nextCursorY: nextY,
          nextRowHeight: cellH,
        };
      }
    }

    if (!this.resetShelfForOverflow(atlasCtx)) {
      return null;
    }
    return {
      cellX: 0,
      cellY: 0,
      nextCursorX: cellW,
      nextCursorY: 0,
      nextRowHeight: cellH,
    };
  }

  private resetShelfForOverflow(atlasCtx: CanvasRenderingContext2D): boolean {
    try {
      atlasCtx.clearRect(0, 0, this.atlasWidth, this.atlasHeight);
    } catch {
      return false;
    }
    this.entries.clear();
    this.cursorX = 0;
    this.cursorY = 0;
    this.rowHeight = 0;
    this.resets += 1;
    return true;
  }

  private blitEntry(
    targetCtx: CanvasRenderingContext2D,
    sourceCanvas: HTMLCanvasElement,
    entry: AtlasEntry,
    x: number,
    y: number,
    textAlign: CanvasTextAlign,
  ): boolean {
    const dx = computeAlignedDx(x, textAlign, entry);
    const dy = y - entry.anchorOffsetY;
    try {
      targetCtx.drawImage(
        sourceCanvas,
        entry.sx,
        entry.sy,
        entry.sw,
        entry.sh,
        dx,
        dy,
        entry.sw,
        entry.sh,
      );
      return true;
    } catch {
      return false;
    }
  }
}

export function createHaloTextAtlas(options?: HaloTextAtlasOptions): HaloTextAtlas {
  return new HaloTextAtlas(options);
}
