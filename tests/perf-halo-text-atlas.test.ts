import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { findForbiddenTerm } from '../src/data/index';
import {
  DEFAULT_HALO_ATLAS_HEIGHT,
  DEFAULT_HALO_ATLAS_MAX_ENTRIES,
  DEFAULT_HALO_ATLAS_WIDTH,
  HaloTextAtlas,
  MAX_HALO_TEXT_LENGTH,
  canUseRealCanvasHaloAtlas,
  createHaloTextAtlas,
  type HaloTextDrawParams,
} from '../src/render/haloTextAtlas';

// =============================================================================
// Headless Canvas2D & DOM Harness
// =============================================================================

interface RecordedTextDraw {
  readonly op: 'strokeText' | 'fillText';
  readonly text: string;
  readonly x: number;
  readonly y: number;
  readonly maxWidth: number | undefined;
  readonly hasMaxWidthArg: boolean;
  readonly font: string;
  readonly textAlign: CanvasTextAlign;
  readonly textBaseline: CanvasTextBaseline;
  readonly strokeStyle: string;
  readonly fillStyle: string;
  readonly lineWidth: number;
  readonly lineJoin: CanvasLineJoin;
  readonly lineCap: CanvasLineCap;
  readonly miterLimit: number;
}

interface RecordedDrawImage {
  readonly image: unknown;
  readonly sx: number;
  readonly sy: number;
  readonly sw: number;
  readonly sh: number;
  readonly dx: number;
  readonly dy: number;
  readonly dw: number;
  readonly dh: number;
}

interface RecordedClearRect {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

interface MockMetricsConfig {
  readonly widthPerChar?: number;
  readonly fixedWidth?: number;
  readonly includeActualBox?: boolean;
  readonly ascent?: number;
  readonly descent?: number;
  readonly bboxLeft?: number;
  readonly bboxRight?: number;
  readonly customMeasure?: (
    text: string,
    state: { font: string; textBaseline: CanvasTextBaseline },
  ) => Partial<TextMetrics>;
}

interface MockContextHandle {
  readonly ctx: CanvasRenderingContext2D;
  readonly textDraws: RecordedTextDraw[];
  readonly drawImages: RecordedDrawImage[];
  readonly clearRects: RecordedClearRect[];
  readonly counts: {
    strokeText: number;
    fillText: number;
    measureText: number;
    drawImage: number;
    clearRect: number;
    save: number;
    restore: number;
  };
  throwOnMeasure: boolean;
  throwOnStroke: boolean;
  throwOnFill: boolean;
  throwOnDrawImage: boolean;
  throwOnClearRect: boolean;
  readonly resetCounts: () => void;
}

interface MockCanvas {
  width: number;
  height: number;
  readonly ctxHandle: MockContextHandle;
  getContext: (type: string) => CanvasRenderingContext2D | null;
}

interface InstalledDom {
  readonly createdCanvases: MockCanvas[];
  readonly restore: () => void;
}

const FONT_SANS_12_BOLD = '700 12px "Noto Sans SC", "Microsoft YaHei", sans-serif';
const FONT_MONO_12 = '600 12px "JetBrains Mono", monospace';
const FONT_SERIF_22_BOLD = '700 22px "Noto Serif SC", serif';

const COLOR_INK = '#0E1422';
const COLOR_TEXT = '#EDE6D6';
const COLOR_AMBER = '#E2A44F';
const COLOR_TEAL = '#68C3B7';
const COLOR_CORAL = '#E68D80';

function createMockContext(
  metricsConfig: MockMetricsConfig = {},
  ownerCanvas: unknown = null,
): MockContextHandle {
  const textDraws: RecordedTextDraw[] = [];
  const drawImages: RecordedDrawImage[] = [];
  const clearRects: RecordedClearRect[] = [];
  const counts = {
    strokeText: 0,
    fillText: 0,
    measureText: 0,
    drawImage: 0,
    clearRect: 0,
    save: 0,
    restore: 0,
  };

  let font = '10px sans-serif';
  let textAlign: CanvasTextAlign = 'start';
  let textBaseline: CanvasTextBaseline = 'alphabetic';
  let strokeStyle = COLOR_INK;
  let fillStyle = COLOR_TEXT;
  let lineWidth = 1;
  let lineJoin: CanvasLineJoin = 'miter';
  let lineCap: CanvasLineCap = 'butt';
  let miterLimit = 10;

  const handle: MockContextHandle = {
    ctx: null as unknown as CanvasRenderingContext2D,
    textDraws,
    drawImages,
    clearRects,
    counts,
    throwOnMeasure: false,
    throwOnStroke: false,
    throwOnFill: false,
    throwOnDrawImage: false,
    throwOnClearRect: false,
    resetCounts: () => {
      counts.strokeText = 0;
      counts.fillText = 0;
      counts.measureText = 0;
      counts.drawImage = 0;
      counts.clearRect = 0;
      counts.save = 0;
      counts.restore = 0;
      textDraws.length = 0;
      drawImages.length = 0;
      clearRects.length = 0;
    },
  };

  const ctx = {
    canvas: ownerCanvas,
    get font() {
      return font;
    },
    set font(v: string) {
      font = v;
    },
    get textAlign() {
      return textAlign;
    },
    set textAlign(v: CanvasTextAlign) {
      textAlign = v;
    },
    get textBaseline() {
      return textBaseline;
    },
    set textBaseline(v: CanvasTextBaseline) {
      textBaseline = v;
    },
    get strokeStyle() {
      return strokeStyle;
    },
    set strokeStyle(v: string) {
      strokeStyle = v;
    },
    get fillStyle() {
      return fillStyle;
    },
    set fillStyle(v: string) {
      fillStyle = v;
    },
    get lineWidth() {
      return lineWidth;
    },
    set lineWidth(v: number) {
      // Mirror HTML Canvas 2D spec: zero/negative/non-finite assignments are ignored
      if (Number.isFinite(v) && v > 0) {
        lineWidth = v;
      }
    },
    get lineJoin() {
      return lineJoin;
    },
    set lineJoin(v: CanvasLineJoin) {
      lineJoin = v;
    },
    get lineCap() {
      return lineCap;
    },
    set lineCap(v: CanvasLineCap) {
      lineCap = v;
    },
    get miterLimit() {
      return miterLimit;
    },
    set miterLimit(v: number) {
      miterLimit = v;
    },
    save() {
      counts.save += 1;
    },
    restore() {
      counts.restore += 1;
    },
    clearRect(x: number, y: number, w: number, h: number) {
      counts.clearRect += 1;
      if (handle.throwOnClearRect) {
        throw new Error('injected clearRect failure');
      }
      clearRects.push({ x, y, w, h });
    },
    measureText(text: string): TextMetrics {
      counts.measureText += 1;
      if (handle.throwOnMeasure) {
        throw new Error('injected measureText failure');
      }
      if (metricsConfig.customMeasure !== undefined) {
        return metricsConfig.customMeasure(text, { font, textBaseline }) as TextMetrics;
      }
      const widthPerChar = metricsConfig.widthPerChar ?? 8;
      const width = metricsConfig.fixedWidth ?? text.length * widthPerChar;
      if (metricsConfig.includeActualBox) {
        return {
          width,
          actualBoundingBoxAscent: metricsConfig.ascent ?? 7,
          actualBoundingBoxDescent: metricsConfig.descent ?? 6,
          actualBoundingBoxLeft: metricsConfig.bboxLeft ?? 0,
          actualBoundingBoxRight: metricsConfig.bboxRight ?? width,
        } as TextMetrics;
      }
      return { width } as TextMetrics;
    },
    strokeText(text: string, x: number, y: number, maxWidth?: number) {
      counts.strokeText += 1;
      if (handle.throwOnStroke) {
        throw new Error('injected strokeText failure');
      }
      textDraws.push({
        op: 'strokeText',
        text,
        x,
        y,
        maxWidth,
        hasMaxWidthArg: arguments.length >= 4,
        font,
        textAlign,
        textBaseline,
        strokeStyle,
        fillStyle,
        lineWidth,
        lineJoin,
        lineCap,
        miterLimit,
      });
    },
    fillText(text: string, x: number, y: number, maxWidth?: number) {
      counts.fillText += 1;
      if (handle.throwOnFill) {
        throw new Error('injected fillText failure');
      }
      textDraws.push({
        op: 'fillText',
        text,
        x,
        y,
        maxWidth,
        hasMaxWidthArg: arguments.length >= 4,
        font,
        textAlign,
        textBaseline,
        strokeStyle,
        fillStyle,
        lineWidth,
        lineJoin,
        lineCap,
        miterLimit,
      });
    },
    drawImage(
      image: unknown,
      sx: number,
      sy: number,
      sw: number,
      sh: number,
      dx: number,
      dy: number,
      dw: number,
      dh: number,
    ) {
      counts.drawImage += 1;
      if (handle.throwOnDrawImage) {
        throw new Error('injected drawImage failure');
      }
      drawImages.push({ image, sx, sy, sw, sh, dx, dy, dw, dh });
    },
  };

  (handle as { ctx: CanvasRenderingContext2D }).ctx = ctx as unknown as CanvasRenderingContext2D;
  return handle;
}

function installMockDom(
  options: {
    readonly metricsConfig?: MockMetricsConfig;
    readonly getContextMode?: 'ok' | 'null' | 'throw' | 'missing' | 'incomplete';
    readonly createElementMode?: 'ok' | 'throw' | 'missing';
  } = {},
): InstalledDom {
  const globalRecord = globalThis as Record<string, unknown>;
  const hadDocument = Object.prototype.hasOwnProperty.call(globalRecord, 'document');
  const prevDocument = globalRecord['document'];
  const createdCanvases: MockCanvas[] = [];

  const getContextMode = options.getContextMode ?? 'ok';
  const createElementMode = options.createElementMode ?? 'ok';

  const createCanvas = (): MockCanvas => {
    const ctxHandle = createMockContext(options.metricsConfig);
    const canvas: MockCanvas = {
      width: 0,
      height: 0,
      ctxHandle,
      getContext: (type: string): CanvasRenderingContext2D | null => {
        if (type !== '2d') return null;
        if (getContextMode === 'null') return null;
        if (getContextMode === 'throw') {
          throw new Error('injected getContext failure');
        }
        if (getContextMode === 'incomplete') {
          return { clearRect: () => undefined } as unknown as CanvasRenderingContext2D;
        }
        return ctxHandle.ctx;
      },
    };
    if (getContextMode === 'missing') {
      (canvas as { getContext: unknown }).getContext = undefined;
    }
    createdCanvases.push(canvas);
    return canvas;
  };

  if (createElementMode === 'missing') {
    globalRecord['document'] = {};
  } else {
    globalRecord['document'] = {
      createElement: (tag: string) => {
        if (createElementMode === 'throw') {
          throw new Error('injected createElement failure');
        }
        if (tag !== 'canvas') {
          throw new Error(`unexpected tag: ${tag}`);
        }
        return createCanvas();
      },
    };
  }

  return {
    createdCanvases,
    restore: () => {
      if (hadDocument) {
        globalRecord['document'] = prevDocument;
      } else {
        delete globalRecord['document'];
      }
    },
  };
}

function makeParams(overrides: Partial<HaloTextDrawParams> = {}): HaloTextDrawParams {
  return {
    text: '第1层 幽廊',
    x: 320,
    y: 48,
    font: FONT_SANS_12_BOLD,
    fillColor: COLOR_AMBER,
    strokeColor: COLOR_INK,
    strokeWidth: 3,
    textAlign: 'center',
    textBaseline: 'middle',
    ...overrides,
  };
}

let activeDom: InstalledDom | null = null;

afterEach(() => {
  if (activeDom !== null) {
    activeDom.restore();
    activeDom = null;
  }
});

// =============================================================================
// 1. Steady-State Hit Rate, Lazy Allocation & Visual Parity
// =============================================================================

describe('HaloTextAtlas steady-state hit rate, lazy allocation, and draw parity', () => {
  it('allocates zero canvases before first valid draw and reaches 99% hit rate across 100 repeated draws', () => {
    activeDom = installMockDom();
    const target = createMockContext();
    const atlas = createHaloTextAtlas();

    expect(atlas.width).toBe(DEFAULT_HALO_ATLAS_WIDTH);
    expect(atlas.height).toBe(DEFAULT_HALO_ATLAS_HEIGHT);
    expect(atlas.maxEntries).toBe(DEFAULT_HALO_ATLAS_MAX_ENTRIES);
    expect(activeDom.createdCanvases).toHaveLength(0);
    expect(atlas.getStats()).toEqual({
      entries: 0,
      hits: 0,
      misses: 0,
      resets: 0,
      hasCanvas: false,
    });

    // Invalid pre-draws must NOT eagerly allocate an offscreen canvas
    expect(atlas.tryDrawHaloText(target.ctx, makeParams({ text: '' }))).toBe(false);
    expect(atlas.tryDrawHaloText(target.ctx, makeParams({ x: Number.NaN }))).toBe(false);
    expect(activeDom.createdCanvases).toHaveLength(0);
    expect(atlas.getStats().hasCanvas).toBe(false);

    const params = makeParams();
    for (let i = 0; i < 100; i += 1) {
      expect(atlas.tryDrawHaloText(target.ctx, params)).toBe(true);
    }

    expect(activeDom.createdCanvases).toHaveLength(1);
    const atlasCanvas = activeDom.createdCanvases[0]!;
    expect(atlasCanvas.width).toBe(512);
    expect(atlasCanvas.height).toBe(512);

    // Strictly 1 strokeText + 1 fillText + 1 measureText on the atlas, 100 drawImage on target
    expect(atlasCanvas.ctxHandle.counts.strokeText).toBe(1);
    expect(atlasCanvas.ctxHandle.counts.fillText).toBe(1);
    expect(atlasCanvas.ctxHandle.counts.measureText).toBe(1);
    expect(target.counts.drawImage).toBe(100);
    expect(target.counts.strokeText).toBe(0);
    expect(target.counts.fillText).toBe(0);
    expect(target.counts.save).toBe(0);
    expect(target.counts.restore).toBe(0);

    const stats = atlas.getStats();
    expect(stats).toEqual({
      entries: 1,
      hits: 99,
      misses: 1,
      resets: 0,
      hasCanvas: true,
    });
    expect(stats.hits / (stats.hits + stats.misses)).toBe(0.99);

    // Verify exact ExploreScene drawHaloText stroke/fill styling parity
    const [strokeOp, fillOp] = atlasCanvas.ctxHandle.textDraws;
    expect(strokeOp).toBeDefined();
    expect(fillOp).toBeDefined();
    expect(strokeOp!.op).toBe('strokeText');
    expect(strokeOp!.lineJoin).toBe('round');
    expect(strokeOp!.lineCap).toBe('round');
    expect(strokeOp!.miterLimit).toBe(2);
    expect(strokeOp!.strokeStyle).toBe(COLOR_INK);
    expect(strokeOp!.lineWidth).toBe(3);
    expect(strokeOp!.font).toBe(FONT_SANS_12_BOLD);
    expect(strokeOp!.textAlign).toBe('left');
    expect(strokeOp!.textBaseline).toBe('middle');
    expect(strokeOp!.hasMaxWidthArg).toBe(false);

    expect(fillOp!.op).toBe('fillText');
    expect(fillOp!.fillStyle).toBe(COLOR_AMBER);
    expect(fillOp!.x).toBe(strokeOp!.x);
    expect(fillOp!.y).toBe(strokeOp!.y);
    expect(fillOp!.hasMaxWidthArg).toBe(false);
  });

  it('skips strokeText cleanly when strokeWidth === 0 so stale lineWidth cannot bleed a phantom halo', () => {
    activeDom = installMockDom();
    const target = createMockContext();
    const atlas = new HaloTextAtlas();

    // First draw with strokeWidth = 4 sets atlasCtx.lineWidth = 4
    expect(atlas.tryDrawHaloText(target.ctx, makeParams({ text: '带描边', strokeWidth: 4 }))).toBe(
      true,
    );
    // Second draw with strokeWidth = 0 must NOT invoke strokeText (which would reuse lineWidth = 4)
    expect(atlas.tryDrawHaloText(target.ctx, makeParams({ text: '无描边', strokeWidth: 0 }))).toBe(
      true,
    );

    const atlasCtx = activeDom.createdCanvases[0]!.ctxHandle;
    expect(atlasCtx.counts.strokeText).toBe(1);
    expect(atlasCtx.counts.fillText).toBe(2);
    expect(target.counts.drawImage).toBe(2);
    expect(atlas.getStats().entries).toBe(2);
  });
});

// =============================================================================
// 2. Key Isolation & Alignment Sharing
// =============================================================================

describe('HaloTextAtlas key isolation and alignment sharing', () => {
  it('isolates cache entries across font, fillColor, strokeColor, strokeWidth, maxWidth, textBaseline, and text', () => {
    activeDom = installMockDom();
    const target = createMockContext();
    const atlas = new HaloTextAtlas();

    const base = makeParams({
      text: '速12',
      font: FONT_MONO_12,
      fillColor: COLOR_TEAL,
      strokeColor: COLOR_INK,
      strokeWidth: 2.2,
      textBaseline: 'middle',
      maxWidth: undefined,
    });

    const variants: readonly HaloTextDrawParams[] = [
      base,
      { ...base, font: FONT_SANS_12_BOLD },
      { ...base, fillColor: COLOR_CORAL },
      { ...base, strokeColor: '#192238' },
      { ...base, strokeWidth: 3 },
      { ...base, maxWidth: 64 },
      { ...base, maxWidth: 24 },
      { ...base, textBaseline: 'alphabetic' },
      { ...base, textBaseline: 'top' },
      { ...base, textBaseline: 'bottom' },
      { ...base, textBaseline: 'hanging' },
      { ...base, textBaseline: 'ideographic' },
      { ...base, text: '速13' },
    ];

    for (const v of variants) {
      expect(atlas.tryDrawHaloText(target.ctx, v)).toBe(true);
    }

    expect(atlas.getStats().entries).toBe(variants.length);
    expect(atlas.getStats().misses).toBe(variants.length);
    expect(atlas.getStats().hits).toBe(0);

    // Replaying every variant must be 100% cache hits
    for (const v of variants) {
      expect(atlas.tryDrawHaloText(target.ctx, v)).toBe(true);
    }
    expect(atlas.getStats().hits).toBe(variants.length);
    expect(atlas.getStats().misses).toBe(variants.length);
    expect(activeDom.createdCanvases[0]!.ctxHandle.counts.strokeText).toBe(variants.length);
  });

  it('shares a single cache entry across all horizontal textAlign modes', () => {
    activeDom = installMockDom();
    const target = createMockContext();
    const atlas = new HaloTextAtlas();

    const aligns: readonly CanvasTextAlign[] = ['left', 'start', 'center', 'right', 'end'];
    for (const align of aligns) {
      expect(
        atlas.tryDrawHaloText(target.ctx, makeParams({ text: '共享对齐', textAlign: align })),
      ).toBe(true);
    }

    expect(atlas.getStats()).toEqual({
      entries: 1,
      hits: 4,
      misses: 1,
      resets: 0,
      hasCanvas: true,
    });
    expect(activeDom.createdCanvases[0]!.ctxHandle.counts.strokeText).toBe(1);
    expect(activeDom.createdCanvases[0]!.ctxHandle.counts.fillText).toBe(1);
    expect(target.counts.drawImage).toBe(5);
  });
});

// =============================================================================
// 3. Alignment Anchor Math, Baselines & maxWidth Clamping
// =============================================================================

describe('HaloTextAtlas alignment anchor math and maxWidth clamping', () => {
  it('computes exact dx/dy/sw/sh for left, start, center, right, and end alignments without actualBoundingBox metrics', () => {
    // 8 chars * 8px = 64px measured width; font 12px; strokeWidth 3 -> pad = ceil(1.5) + 3 = 5
    // textBaseline = 'middle' fallback -> above = ceil(12 * 0.85) = 11, below = 11 -> anchorOffsetY = 16, sh = 32
    activeDom = installMockDom({
      metricsConfig: { widthPerChar: 8, includeActualBox: false },
    });
    const target = createMockContext();
    const atlas = new HaloTextAtlas();

    const x = 200;
    const y = 100.5;
    const common = {
      text: 'ABCDEFGH',
      x,
      y,
      font: FONT_MONO_12,
      fillColor: COLOR_TEXT,
      strokeColor: COLOR_INK,
      strokeWidth: 3,
      textBaseline: 'middle' as const,
    };

    const aligns: readonly CanvasTextAlign[] = ['left', 'start', 'center', 'right', 'end'];
    for (const textAlign of aligns) {
      expect(atlas.tryDrawHaloText(target.ctx, { ...common, textAlign })).toBe(true);
    }

    const strokeOp = activeDom.createdCanvases[0]!.ctxHandle.textDraws[0]!;
    const expectedPad = 5;
    const expectedDrawW = 64;
    const expectedSw = expectedDrawW + expectedPad * 2;
    const expectedAnchorOffsetY = 16;
    const expectedSh = 32;

    expect(strokeOp.x).toBe(expectedPad);
    expect(strokeOp.y).toBe(expectedAnchorOffsetY);

    const [leftImg, startImg, centerImg, rightImg, endImg] = target.drawImages;
    for (const img of [leftImg!, startImg!, centerImg!, rightImg!, endImg!]) {
      expect(img.sx).toBe(0);
      expect(img.sy).toBe(0);
      expect(img.sw).toBe(expectedSw);
      expect(img.sh).toBe(expectedSh);
      expect(img.dw).toBe(expectedSw);
      expect(img.dh).toBe(expectedSh);
      // Anchor Y invariant: dy + (anchorY - sy) === y
      expect(img.dy + (strokeOp.y - img.sy)).toBe(y);
    }

    expect(leftImg!.dx).toBe(x - expectedPad);
    expect(startImg!.dx).toBe(x - expectedPad);
    expect(centerImg!.dx).toBe(x - expectedDrawW * 0.5 - expectedPad);
    expect(rightImg!.dx).toBe(x - expectedDrawW - expectedPad);
    expect(endImg!.dx).toBe(x - expectedDrawW - expectedPad);
  });

  it('clamps drawWidth and atlas cell width cleanly when maxWidth < measuredWidth and passes maxWidth to strokeText/fillText', () => {
    // 10 chars * 10px = 100px measured; clamped to maxWidth = 44
    activeDom = installMockDom({
      metricsConfig: { widthPerChar: 10, includeActualBox: true, ascent: 8, descent: 4 },
    });
    const target = createMockContext();
    const atlas = new HaloTextAtlas();

    const x = 180;
    const y = 60;
    const strokeWidth = 2; // halfStroke = 1, pad = 4
    const maxWidth = 44;

    expect(
      atlas.tryDrawHaloText(
        target.ctx,
        makeParams({ text: '0123456789', x, y, strokeWidth, textAlign: 'center', maxWidth }),
      ),
    ).toBe(true);
    expect(
      atlas.tryDrawHaloText(
        target.ctx,
        makeParams({ text: '0123456789', x, y, strokeWidth, textAlign: 'right', maxWidth }),
      ),
    ).toBe(true);

    const [strokeOp, fillOp] = activeDom.createdCanvases[0]!.ctxHandle.textDraws;
    expect(strokeOp!.hasMaxWidthArg).toBe(true);
    expect(strokeOp!.maxWidth).toBe(maxWidth);
    expect(fillOp!.hasMaxWidthArg).toBe(true);
    expect(fillOp!.maxWidth).toBe(maxWidth);

    const [centerImg, rightImg] = target.drawImages;
    const pad = 4;
    // sw = pad + ceil(44) + pad = 52; sh = pad + 8 + 4 + pad = 20
    expect(centerImg!.sw).toBe(52);
    expect(centerImg!.sh).toBe(20);
    expect(centerImg!.dx).toBe(x - maxWidth * 0.5 - pad);
    expect(centerImg!.dy).toBe(y - (pad + 8));
    expect(rightImg!.dx).toBe(x - maxWidth - pad);

    // When maxWidth > measuredWidth (100 < 160), drawWidth stays 100 (NOT stretched to 160!)
    target.resetCounts();
    expect(
      atlas.tryDrawHaloText(
        target.ctx,
        makeParams({ text: '0123456789', x, y, strokeWidth, textAlign: 'right', maxWidth: 160 }),
      ),
    ).toBe(true);
    const unclampedRight = target.drawImages[0]!;
    expect(unclampedRight.sw).toBe(100 + pad * 2);
    expect(unclampedRight.dx).toBe(x - 100 - pad);
  });

  it('maintains exact anchor parity across all 6 textBaseline values and italic overhang metrics', () => {
    activeDom = installMockDom({
      metricsConfig: {
        customMeasure: (_text, state) => {
          if (state.textBaseline === 'top') {
            return {
              width: 50,
              actualBoundingBoxAscent: -2,
              actualBoundingBoxDescent: 14,
              actualBoundingBoxLeft: 4,
              actualBoundingBoxRight: 55,
            };
          }
          if (state.textBaseline === 'bottom') {
            return {
              width: 50,
              actualBoundingBoxAscent: 14,
              actualBoundingBoxDescent: -1,
              actualBoundingBoxLeft: 0,
              actualBoundingBoxRight: 50,
            };
          }
          return { width: 50 };
        },
      },
    });
    const target = createMockContext();
    const atlas = new HaloTextAtlas();

    const baselines: readonly CanvasTextBaseline[] = [
      'top',
      'hanging',
      'middle',
      'alphabetic',
      'ideographic',
      'bottom',
    ];
    const targetX = 150;
    const targetY = 90;

    for (const textBaseline of baselines) {
      expect(
        atlas.tryDrawHaloText(
          target.ctx,
          makeParams({
            text: '基线测',
            x: targetX,
            y: targetY,
            strokeWidth: 2,
            textAlign: 'center',
            textBaseline,
          }),
        ),
      ).toBe(true);
    }

    const atlasDraws = activeDom.createdCanvases[0]!.ctxHandle.textDraws.filter(
      (op) => op.op === 'strokeText',
    );
    expect(atlasDraws).toHaveLength(baselines.length);
    expect(target.drawImages).toHaveLength(baselines.length);

    for (let i = 0; i < baselines.length; i += 1) {
      const strokeOp = atlasDraws[i]!;
      const blit = target.drawImages[i]!;
      // Vertical anchor maps back to exact targetY
      expect(blit.dy + (strokeOp.y - blit.sy)).toBe(targetY);
      // Horizontal center maps back to exact targetX (even with left=4/right=55 italic overhang!)
      expect(blit.dx + (strokeOp.x - blit.sx) + 50 * 0.5).toBe(targetX);
      // Glyph anchor stays inside its source cell
      expect(strokeOp.x).toBeGreaterThanOrEqual(blit.sx);
      expect(strokeOp.y).toBeGreaterThanOrEqual(blit.sy);
      expect(strokeOp.y).toBeLessThanOrEqual(blit.sy + blit.sh);
    }

    // Verify italic overhang expanded top-baseline cell width without breaking alignment
    // top: halfStroke=1, pad=4, anchorOffsetX = max(4, 4+1+3) = 8, rightSpan = 55 -> sw = 8 + 55 + 4 = 67
    expect(target.drawImages[0]!.sw).toBe(67);
  });

  it('derives clean fallback heights across decimal px, line-height shorthand, and non-px CSS fonts', () => {
    activeDom = installMockDom({
      metricsConfig: { fixedWidth: 40, includeActualBox: false },
    });
    const target = createMockContext();
    const atlas = new HaloTextAtlas();

    const fonts = [
      '600 13.5px "JetBrains Mono", monospace',
      '700 16px/1.4 "Noto Sans SC", sans-serif',
      '1rem sans-serif',
    ] as const;

    for (const font of fonts) {
      expect(
        atlas.tryDrawHaloText(
          target.ctx,
          makeParams({ text: '字号测', font, strokeWidth: 2, textBaseline: 'alphabetic' }),
        ),
      ).toBe(true);
    }

    // 13.5px: above = ceil(13.5*1.15)=16, below = ceil(13.5*0.45)=7, pad=4 -> sh = 16 + 7 + 8 = 31
    expect(target.drawImages[0]!.sh).toBe(31);
    // 16px/1.4: above = ceil(16*1.15)=19, below = ceil(16*0.45)=8, pad=4 -> sh = 19 + 8 + 8 = 35
    expect(target.drawImages[1]!.sh).toBe(35);
    // 1rem (fallback 14px): above = ceil(14*1.15)=17, below = ceil(14*0.45)=7, pad=4 -> sh = 17 + 7 + 8 = 32
    expect(target.drawImages[2]!.sh).toBe(32);
  });
});

// =============================================================================
// 4. Shelf-Packing & Strictly Bounded Overflow Resets
// =============================================================================

describe('HaloTextAtlas shelf-packing and bounded overflow resets', () => {
  it('packs cells without overlap with >= 2px gutters across multiple shelves and resets cleanly on spatial overflow', () => {
    // Fixed cell size with 5-char text: measuredW = 40, strokeWidth = 2 -> pad = 4 -> sw = 48
    // ascent = 6, descent = 6 -> sh = 20
    // On 160x50 atlas:
    // Row 0 (y=0):  [0..48], [50..98], [100..148] (3 cells; 4th would need 150+48=198 > 160)
    // Row 1 (y=22): [0..48], [50..98], [100..148] (3 cells; y=22..42 <= 50)
    // 7th cell needs row 2 y = 22 + 20 + 2 = 44; 44 + 20 = 64 > 50 -> overflow reset to (0, 0)!
    activeDom = installMockDom({
      metricsConfig: { fixedWidth: 40, includeActualBox: true, ascent: 6, descent: 6 },
    });
    const target = createMockContext();
    const atlas = new HaloTextAtlas({ width: 160, height: 50, maxEntries: 64 });

    for (let i = 0; i < 6; i += 1) {
      expect(
        atlas.tryDrawHaloText(target.ctx, makeParams({ text: `L${i}`, strokeWidth: 2 })),
      ).toBe(true);
    }

    const rectsBeforeReset = target.drawImages.map((d) => ({
      x: d.sx,
      y: d.sy,
      w: d.sw,
      h: d.sh,
    }));
    expect(rectsBeforeReset).toEqual([
      { x: 0, y: 0, w: 48, h: 20 },
      { x: 50, y: 0, w: 48, h: 20 },
      { x: 100, y: 0, w: 48, h: 20 },
      { x: 0, y: 22, w: 48, h: 20 },
      { x: 50, y: 22, w: 48, h: 20 },
      { x: 100, y: 22, w: 48, h: 20 },
    ]);

    // Verify pairwise non-overlap with >= 2px gutter on either axis
    for (let i = 0; i < rectsBeforeReset.length; i += 1) {
      for (let j = i + 1; j < rectsBeforeReset.length; j += 1) {
        const a = rectsBeforeReset[i]!;
        const b = rectsBeforeReset[j]!;
        const separatedX = a.x + a.w + 2 <= b.x || b.x + b.w + 2 <= a.x;
        const separatedY = a.y + a.h + 2 <= b.y || b.y + b.h + 2 <= a.y;
        expect(separatedX || separatedY).toBe(true);
      }
    }

    expect(atlas.getStats()).toEqual({
      entries: 6,
      hits: 0,
      misses: 6,
      resets: 0,
      hasCanvas: true,
    });

    // 7th distinct label triggers bounded spatial overflow reset -> (0, 0) on SAME single canvas
    expect(atlas.tryDrawHaloText(target.ctx, makeParams({ text: 'L6', strokeWidth: 2 }))).toBe(
      true,
    );
    const seventh = target.drawImages[6]!;
    expect(seventh.sx).toBe(0);
    expect(seventh.sy).toBe(0);
    expect(activeDom.createdCanvases).toHaveLength(1);
    expect(activeDom.createdCanvases[0]!.ctxHandle.clearRects).toEqual([
      { x: 0, y: 0, w: 160, h: 50 },
    ]);
    expect(atlas.getStats()).toEqual({
      entries: 1,
      hits: 0,
      misses: 7,
      resets: 1,
      hasCanvas: true,
    });
  });

  it('tracks mixed-height shelves accurately and enforces maxEntries ceiling with strictly 1 canvas total', () => {
    activeDom = installMockDom({
      metricsConfig: {
        customMeasure: (text, state) => {
          const isLarge = state.font.includes('22px');
          return {
            width: text.length * (isLarge ? 14 : 8),
            actualBoundingBoxAscent: isLarge ? 16 : 6,
            actualBoundingBoxDescent: isLarge ? 8 : 6,
          };
        },
      },
    });
    const target = createMockContext();
    const atlas = new HaloTextAtlas({ width: 200, height: 200, maxEntries: 4 });

    // Row 0: short cell (h=20) then tall cell (h=32) -> rowHeight must become 32!
    expect(
      atlas.tryDrawHaloText(
        target.ctx,
        makeParams({ text: 'short', font: FONT_MONO_12, strokeWidth: 2 }),
      ),
    ).toBe(true);
    expect(
      atlas.tryDrawHaloText(
        target.ctx,
        makeParams({ text: 'TALL', font: FONT_SERIF_22_BOLD, strokeWidth: 2 }),
      ),
    ).toBe(true);
    // 3rd cell too wide for remaining row 0 -> wraps to row 1 at y = 0 + 32 + 2 = 34
    expect(
      atlas.tryDrawHaloText(
        target.ctx,
        makeParams({ text: 'NEXTROW_LABEL', font: FONT_MONO_12, strokeWidth: 2 }),
      ),
    ).toBe(true);
    expect(target.drawImages[2]!.sx).toBe(0);
    expect(target.drawImages[2]!.sy).toBe(34);

    // 4th entry hits maxEntries = 4 without reset yet
    expect(
      atlas.tryDrawHaloText(
        target.ctx,
        makeParams({ text: 'FOUR', font: FONT_MONO_12, strokeWidth: 2 }),
      ),
    ).toBe(true);
    expect(atlas.getStats().entries).toBe(4);
    expect(atlas.getStats().resets).toBe(0);

    // 5th distinct entry exceeds maxEntries = 4 -> triggers overflow reset to (0, 0), 0 canvas reallocations
    expect(
      atlas.tryDrawHaloText(
        target.ctx,
        makeParams({ text: 'FIVE', font: FONT_MONO_12, strokeWidth: 2 }),
      ),
    ).toBe(true);
    expect(target.drawImages[4]!.sx).toBe(0);
    expect(target.drawImages[4]!.sy).toBe(0);
    expect(atlas.getStats().entries).toBe(1);
    expect(atlas.getStats().resets).toBe(1);
    expect(activeDom.createdCanvases).toHaveLength(1);
  });

  it('handles 500 distinct labels on default 512x512 atlas with strictly 1 backing canvas and zero out-of-bounds blits', () => {
    activeDom = installMockDom({
      metricsConfig: { widthPerChar: 7, includeActualBox: true, ascent: 7, descent: 5 },
    });
    const target = createMockContext();
    const atlas = new HaloTextAtlas();

    for (let i = 0; i < 500; i += 1) {
      expect(
        atlas.tryDrawHaloText(
          target.ctx,
          makeParams({ text: `标签-${i.toString().padStart(3, '0')}`, strokeWidth: 3 }),
        ),
      ).toBe(true);
    }

    expect(activeDom.createdCanvases).toHaveLength(1);
    const stats = atlas.getStats();
    expect(stats.resets).toBeGreaterThanOrEqual(2);
    expect(stats.entries).toBeLessThanOrEqual(DEFAULT_HALO_ATLAS_MAX_ENTRIES);
    expect(stats.misses).toBe(500);

    for (const img of target.drawImages) {
      expect(img.sx).toBeGreaterThanOrEqual(0);
      expect(img.sy).toBeGreaterThanOrEqual(0);
      expect(img.sx + img.sw).toBeLessThanOrEqual(512);
      expect(img.sy + img.sh).toBeLessThanOrEqual(512);
    }
  });

  it('sanitizes invalid constructor options back to safe defaults', () => {
    const atlas = new HaloTextAtlas({
      width: 0,
      height: -128,
      maxEntries: Number.NaN,
    });
    expect(atlas.width).toBe(DEFAULT_HALO_ATLAS_WIDTH);
    expect(atlas.height).toBe(DEFAULT_HALO_ATLAS_HEIGHT);
    expect(atlas.maxEntries).toBe(DEFAULT_HALO_ATLAS_MAX_ENTRIES);

    const floored = new HaloTextAtlas({ width: 256.9, height: 128.4, maxEntries: 32.7 });
    expect(floored.width).toBe(256);
    expect(floored.height).toBe(128);
    expect(floored.maxEntries).toBe(32);
  });

  it('triggers overflow reset when a taller label arrives on the bottom shelf with horizontal space but insufficient vertical space', () => {
    activeDom = installMockDom({
      metricsConfig: {
        customMeasure: (text, state) => {
          const isTall = state.font.includes('22px');
          return {
            width: 30,
            actualBoundingBoxAscent: isTall ? 14 : 5,
            actualBoundingBoxDescent: isTall ? 10 : 5,
          };
        },
      },
    });
    const target = createMockContext();
    // Row 0 (y=0, h=18): 2 short cells fill width (38 + 2 + 38 = 78 <= 90)
    // Row 1 (y=20, h=18): 1 short cell at (0, 20) -> remaining x=40..90 fits width 38,
    //   but tall cell (h=32) at y=20 needs 20+32=52 > 44 -> must trigger overflow reset to (0, 0)!
    const atlas = new HaloTextAtlas({ width: 90, height: 44, maxEntries: 32 });

    expect(atlas.tryDrawHaloText(target.ctx, makeParams({ text: 'S1', strokeWidth: 2 }))).toBe(
      true,
    );
    expect(atlas.tryDrawHaloText(target.ctx, makeParams({ text: 'S2', strokeWidth: 2 }))).toBe(
      true,
    );
    expect(atlas.tryDrawHaloText(target.ctx, makeParams({ text: 'S3', strokeWidth: 2 }))).toBe(
      true,
    );
    expect(target.drawImages[2]!.sx).toBe(0);
    expect(target.drawImages[2]!.sy).toBe(20);
    expect(atlas.getStats().resets).toBe(0);

    // Tall label cannot fit at (40, 20) because 20 + 32 > 44 -> cleanly resets to (0, 0)
    expect(
      atlas.tryDrawHaloText(
        target.ctx,
        makeParams({ text: 'T1', font: FONT_SERIF_22_BOLD, strokeWidth: 2 }),
      ),
    ).toBe(true);
    const tallBlit = target.drawImages[3]!;
    expect(tallBlit.sx).toBe(0);
    expect(tallBlit.sy).toBe(0);
    expect(tallBlit.sy + tallBlit.sh).toBeLessThanOrEqual(44);
    expect(atlas.getStats().resets).toBe(1);
    expect(atlas.getStats().entries).toBe(1);
    expect(activeDom.createdCanvases).toHaveLength(1);
  });
});

// =============================================================================
// 5. Lifecycle: clear() vs dispose() vs reset()
// =============================================================================

describe('HaloTextAtlas lifecycle: clear() vs dispose() vs reset()', () => {
  it('clear() preserves backing canvas while resetting entries and shelf cursors', () => {
    activeDom = installMockDom();
    const target = createMockContext();
    const atlas = new HaloTextAtlas();

    expect(atlas.tryDrawHaloText(target.ctx, makeParams({ text: '层一标签' }))).toBe(true);
    expect(atlas.tryDrawHaloText(target.ctx, makeParams({ text: '层一标签2' }))).toBe(true);
    expect(activeDom.createdCanvases).toHaveLength(1);
    const firstCanvas = activeDom.createdCanvases[0]!;

    atlas.clear();

    expect(firstCanvas.width).toBe(512);
    expect(firstCanvas.height).toBe(512);
    expect(firstCanvas.ctxHandle.clearRects).toContainEqual({ x: 0, y: 0, w: 512, h: 512 });
    expect(atlas.getStats()).toEqual({
      entries: 0,
      hits: 0,
      misses: 2,
      resets: 0,
      hasCanvas: true,
    });

    // Next draw reuses the exact same backing canvas starting back at (0, 0)
    target.resetCounts();
    expect(atlas.tryDrawHaloText(target.ctx, makeParams({ text: '层一标签' }))).toBe(true);
    expect(activeDom.createdCanvases).toHaveLength(1);
    expect(target.drawImages[0]!.image).toBe(firstCanvas);
    expect(target.drawImages[0]!.sx).toBe(0);
    expect(target.drawImages[0]!.sy).toBe(0);
    expect(atlas.getStats().misses).toBe(3);
  });

  it('dispose() zeroes backing canvas width/height to 0 and reallocates lazily on next draw', () => {
    activeDom = installMockDom();
    const target = createMockContext();
    const atlas = new HaloTextAtlas();

    expect(atlas.tryDrawHaloText(target.ctx, makeParams({ text: '场景标题' }))).toBe(true);
    const firstCanvas = activeDom.createdCanvases[0]!;
    expect(firstCanvas.width).toBe(512);
    expect(firstCanvas.height).toBe(512);

    atlas.dispose();

    expect(firstCanvas.width).toBe(0);
    expect(firstCanvas.height).toBe(0);
    expect(atlas.getStats()).toEqual({
      entries: 0,
      hits: 0,
      misses: 1,
      resets: 0,
      hasCanvas: false,
    });

    // Safe to call dispose() repeatedly when already disposed
    atlas.dispose();
    expect(atlas.getStats().hasCanvas).toBe(false);

    // Next draw allocates a fresh backing canvas cleanly
    expect(atlas.tryDrawHaloText(target.ctx, makeParams({ text: '重建标题' }))).toBe(true);
    expect(activeDom.createdCanvases).toHaveLength(2);
    expect(activeDom.createdCanvases[1]!.width).toBe(512);
    expect(activeDom.createdCanvases[1]!.height).toBe(512);
    expect(atlas.getStats().hasCanvas).toBe(true);

    // reset() disposes canvas AND resets telemetry counters
    atlas.reset();
    expect(activeDom.createdCanvases[1]!.width).toBe(0);
    expect(activeDom.createdCanvases[1]!.height).toBe(0);
    expect(atlas.getStats()).toEqual({
      entries: 0,
      hits: 0,
      misses: 0,
      resets: 0,
      hasCanvas: false,
    });
  });
});

// =============================================================================
// 6. Boundary, Error Safety & canUseRealCanvasHaloAtlas SSR Safety
// =============================================================================

describe('HaloTextAtlas boundary guards, error resilience, and SSR safety', () => {
  it('returns false cleanly when document or document.createElement is unavailable, then works once DOM is present', () => {
    const globalRecord = globalThis as Record<string, unknown>;
    const hadDocument = Object.prototype.hasOwnProperty.call(globalRecord, 'document');
    const prevDocument = globalRecord['document'];
    delete globalRecord['document'];

    try {
      const target = createMockContext();
      const atlas = new HaloTextAtlas();

      expect(atlas.tryDrawHaloText(target.ctx, makeParams())).toBe(false);
      expect(atlas.getStats().hasCanvas).toBe(false);

      // Missing createElement method also returns false cleanly
      globalRecord['document'] = {};
      expect(atlas.tryDrawHaloText(target.ctx, makeParams())).toBe(false);
      expect(atlas.getStats().hasCanvas).toBe(false);

      // A3: globalThis.document === null must return false cleanly without throwing TypeError
      globalRecord['document'] = null;
      expect(() => atlas.tryDrawHaloText(target.ctx, makeParams())).not.toThrow();
      expect(atlas.tryDrawHaloText(target.ctx, makeParams())).toBe(false);
      expect(atlas.getStats().hasCanvas).toBe(false);
      expect(() => canUseRealCanvasHaloAtlas(target.ctx)).not.toThrow();
      expect(canUseRealCanvasHaloAtlas(target.ctx)).toBe(false);

      // Once valid DOM is installed, atlas activates cleanly without requiring dispose()
      activeDom = installMockDom();
      expect(atlas.tryDrawHaloText(target.ctx, makeParams())).toBe(true);
      expect(atlas.getStats().hasCanvas).toBe(true);
    } finally {
      if (activeDom !== null) {
        activeDom.restore();
        activeDom = null;
      }
      if (hadDocument) {
        globalRecord['document'] = prevDocument;
      } else {
        delete globalRecord['document'];
      }
    }
  });

  it.each(['null', 'throw', 'missing', 'incomplete'] as const)(
    'zeroes canvas and latches unavailable (zero thrash) when getContext("2d") mode is "%s", recovering on dispose()/reset()',
    (mode) => {
      activeDom = installMockDom({ getContextMode: mode });
      const target = createMockContext();
      const atlas = new HaloTextAtlas();

      // First call tries once, fails, zeroes backing canvas, and latches unavailable
      expect(atlas.tryDrawHaloText(target.ctx, makeParams())).toBe(false);
      expect(activeDom.createdCanvases).toHaveLength(1);
      expect(activeDom.createdCanvases[0]!.width).toBe(0);
      expect(activeDom.createdCanvases[0]!.height).toBe(0);
      expect(atlas.getStats().hasCanvas).toBe(false);

      // Subsequent 20 calls MUST NOT allocate additional canvases (zero thrash!)
      for (let i = 0; i < 20; i += 1) {
        expect(atlas.tryDrawHaloText(target.ctx, makeParams({ text: `重试${i}` }))).toBe(false);
      }
      expect(activeDom.createdCanvases).toHaveLength(1);

      // Restoring healthy DOM + dispose() unlatches unavailable cleanly (e.g. contextrestored)
      activeDom.restore();
      activeDom = installMockDom({ getContextMode: 'ok' });
      atlas.dispose();
      expect(atlas.tryDrawHaloText(target.ctx, makeParams())).toBe(true);
      expect(activeDom.createdCanvases).toHaveLength(1);
      expect(atlas.getStats().hasCanvas).toBe(true);
    },
  );

  it('latches unavailable cleanly when document.createElement("canvas") throws and recovers on reset()', () => {
    activeDom = installMockDom({ createElementMode: 'throw' });
    const target = createMockContext();
    const atlas = new HaloTextAtlas();

    expect(atlas.tryDrawHaloText(target.ctx, makeParams())).toBe(false);
    expect(atlas.tryDrawHaloText(target.ctx, makeParams())).toBe(false);
    expect(atlas.getStats().hasCanvas).toBe(false);

    activeDom.restore();
    activeDom = installMockDom({ createElementMode: 'ok' });
    atlas.reset();
    expect(atlas.tryDrawHaloText(target.ctx, makeParams())).toBe(true);
    expect(atlas.getStats().hasCanvas).toBe(true);
  });

  it('recovers cleanly from throwing measureText, strokeText, fillText, and targetCtx.drawImage without corrupting atlas state', () => {
    activeDom = installMockDom({
      metricsConfig: { fixedWidth: 40, includeActualBox: true, ascent: 6, descent: 6 },
    });
    const target = createMockContext();
    const atlas = new HaloTextAtlas();

    // Seed 1 healthy entry at (0, 0)
    expect(atlas.tryDrawHaloText(target.ctx, makeParams({ text: 'A', strokeWidth: 2 }))).toBe(true);
    const atlasCtx = activeDom.createdCanvases[0]!.ctxHandle;

    // 1) measureText throws -> returns false, preserves existing entry
    atlasCtx.throwOnMeasure = true;
    expect(atlas.tryDrawHaloText(target.ctx, makeParams({ text: 'B', strokeWidth: 2 }))).toBe(
      false,
    );
    atlasCtx.throwOnMeasure = false;
    expect(atlas.getStats().entries).toBe(1);

    // 2) strokeText throws -> returns false, cleans failed cell, does NOT advance shelf cursor
    atlasCtx.throwOnStroke = true;
    expect(atlas.tryDrawHaloText(target.ctx, makeParams({ text: 'C', strokeWidth: 2 }))).toBe(
      false,
    );
    atlasCtx.throwOnStroke = false;
    expect(atlas.getStats().entries).toBe(1);
    expect(atlasCtx.clearRects).toContainEqual({ x: 50, y: 0, w: 48, h: 20 });

    // 3) fillText throws AFTER strokeText drew -> cleans partial stroke from (50, 0) and does NOT insert entry
    atlasCtx.throwOnFill = true;
    expect(atlas.tryDrawHaloText(target.ctx, makeParams({ text: 'D', strokeWidth: 2 }))).toBe(
      false,
    );
    atlasCtx.throwOnFill = false;
    expect(atlas.getStats().entries).toBe(1);

    // Next valid draw reuses the cleaned (50, 0) slot seamlessly
    target.resetCounts();
    expect(atlas.tryDrawHaloText(target.ctx, makeParams({ text: 'E', strokeWidth: 2 }))).toBe(true);
    expect(target.drawImages[0]!.sx).toBe(50);
    expect(target.drawImages[0]!.sy).toBe(0);
    expect(atlas.getStats().entries).toBe(2);

    // 4) targetCtx.drawImage throws -> returns false cleanly without crashing
    target.throwOnDrawImage = true;
    expect(atlas.tryDrawHaloText(target.ctx, makeParams({ text: 'A', strokeWidth: 2 }))).toBe(
      false,
    );
    target.throwOnDrawImage = false;
    // Cached entry 'A' still hits cleanly once target recovers
    expect(atlas.tryDrawHaloText(target.ctx, makeParams({ text: 'A', strokeWidth: 2 }))).toBe(true);

    // 5) clearRect throws during overflow reset -> returns false cleanly and preserves existing entries
    const smallAtlas = new HaloTextAtlas({ width: 120, height: 40, maxEntries: 1 });
    expect(
      smallAtlas.tryDrawHaloText(target.ctx, makeParams({ text: 'KEEP', strokeWidth: 2 })),
    ).toBe(true);
    const smallCtx = activeDom.createdCanvases[1]!.ctxHandle;
    smallCtx.throwOnClearRect = true;
    expect(
      smallAtlas.tryDrawHaloText(target.ctx, makeParams({ text: 'OVERFLOW', strokeWidth: 2 })),
    ).toBe(false);
    expect(smallAtlas.getStats().entries).toBe(1);
    expect(smallAtlas.getStats().resets).toBe(0);
    smallCtx.throwOnClearRect = false;
    expect(
      smallAtlas.tryDrawHaloText(target.ctx, makeParams({ text: 'OVERFLOW', strokeWidth: 2 })),
    ).toBe(true);
    expect(smallAtlas.getStats().resets).toBe(1);
  });

  it('rejects invalid params, oversized labels, zero-width metrics, and non-drawImage target contexts without evicting warm entries', () => {
    activeDom = installMockDom({
      metricsConfig: {
        customMeasure: (text) => ({
          width: text === 'ZERO_W' ? 0 : text === 'NAN_W' ? Number.NaN : text.length * 8,
          actualBoundingBoxAscent: 6,
          actualBoundingBoxDescent: 6,
        }),
      },
    });
    const target = createMockContext();
    const atlas = new HaloTextAtlas({ width: 120, height: 60, maxEntries: 16 });

    // Warm 1 valid entry
    expect(atlas.tryDrawHaloText(target.ctx, makeParams({ text: '暖态', strokeWidth: 2 }))).toBe(
      true,
    );
    expect(atlas.getStats().entries).toBe(1);

    // Missing drawImage on targetCtx
    const noDrawImageCtx = {} as CanvasRenderingContext2D;
    expect(atlas.tryDrawHaloText(noDrawImageCtx, makeParams())).toBe(false);

    // Scalar parameter boundaries
    expect(atlas.tryDrawHaloText(target.ctx, makeParams({ text: '' }))).toBe(false);
    expect(
      atlas.tryDrawHaloText(target.ctx, makeParams({ text: 'x'.repeat(MAX_HALO_TEXT_LENGTH + 1) })),
    ).toBe(false);
    expect(atlas.tryDrawHaloText(target.ctx, makeParams({ x: Number.NaN }))).toBe(false);
    expect(atlas.tryDrawHaloText(target.ctx, makeParams({ x: Number.POSITIVE_INFINITY }))).toBe(
      false,
    );
    expect(atlas.tryDrawHaloText(target.ctx, makeParams({ y: Number.NEGATIVE_INFINITY }))).toBe(
      false,
    );
    expect(atlas.tryDrawHaloText(target.ctx, makeParams({ strokeWidth: -0.5 }))).toBe(false);
    expect(atlas.tryDrawHaloText(target.ctx, makeParams({ strokeWidth: Number.NaN }))).toBe(false);
    expect(atlas.tryDrawHaloText(target.ctx, makeParams({ maxWidth: 0 }))).toBe(false);
    expect(atlas.tryDrawHaloText(target.ctx, makeParams({ maxWidth: -20 }))).toBe(false);
    expect(atlas.tryDrawHaloText(target.ctx, makeParams({ maxWidth: Number.NaN }))).toBe(false);
    expect(
      atlas.tryDrawHaloText(target.ctx, makeParams({ maxWidth: Number.POSITIVE_INFINITY })),
    ).toBe(false);
    // Empty & whitespace-only font / fillColor / strokeColor (when strokeWidth > 0) must be rejected so shared atlasCtx never bleeds prior styles
    expect(atlas.tryDrawHaloText(target.ctx, makeParams({ font: '' }))).toBe(false);
    expect(atlas.tryDrawHaloText(target.ctx, makeParams({ font: '   \t\n' }))).toBe(false);
    expect(atlas.tryDrawHaloText(target.ctx, makeParams({ fillColor: '' }))).toBe(false);
    expect(atlas.tryDrawHaloText(target.ctx, makeParams({ fillColor: '   ' }))).toBe(false);
    expect(
      atlas.tryDrawHaloText(target.ctx, makeParams({ strokeColor: '', strokeWidth: 2 })),
    ).toBe(false);
    expect(
      atlas.tryDrawHaloText(target.ctx, makeParams({ strokeColor: '  \t ', strokeWidth: 2 })),
    ).toBe(false);
    // Null / undefined / non-object params must return false cleanly without throwing TypeError
    expect(
      atlas.tryDrawHaloText(target.ctx, null as unknown as HaloTextDrawParams),
    ).toBe(false);
    expect(
      atlas.tryDrawHaloText(target.ctx, undefined as unknown as HaloTextDrawParams),
    ).toBe(false);
    expect(
      atlas.tryDrawHaloText(target.ctx, 'bad' as unknown as HaloTextDrawParams),
    ).toBe(false);

    // Zero / NaN measured width
    expect(atlas.tryDrawHaloText(target.ctx, makeParams({ text: 'ZERO_W' }))).toBe(false);
    expect(atlas.tryDrawHaloText(target.ctx, makeParams({ text: 'NAN_W' }))).toBe(false);

    // Oversized width (20 chars * 8 = 160 > 120 atlas width) & oversized height (strokeWidth = 200)
    expect(
      atlas.tryDrawHaloText(target.ctx, makeParams({ text: 'OVERSIZED_LABEL_WIDTH' })),
    ).toBe(false);
    expect(atlas.tryDrawHaloText(target.ctx, makeParams({ text: 'BIG', strokeWidth: 200 }))).toBe(
      false,
    );

    // Warm entry MUST remain intact with zero overflow resets!
    expect(atlas.getStats().entries).toBe(1);
    expect(atlas.getStats().resets).toBe(0);

    // Exactly MAX_HALO_TEXT_LENGTH (96) chars IS allowed when maxWidth fits inside the atlas
    expect(
      atlas.tryDrawHaloText(
        target.ctx,
        makeParams({ text: 'a'.repeat(MAX_HALO_TEXT_LENGTH), maxWidth: 80, strokeWidth: 2 }),
      ),
    ).toBe(true);
    expect(atlas.getStats().entries).toBe(2);

    // Empty / whitespace strokeColor IS allowed when strokeWidth === 0 (strokeText is skipped)
    expect(
      atlas.tryDrawHaloText(
        target.ctx,
        makeParams({ text: 'NO_STROKE', strokeColor: '', strokeWidth: 0 }),
      ),
    ).toBe(true);
    expect(
      atlas.tryDrawHaloText(
        target.ctx,
        makeParams({ text: 'NO_STROKE_WS', strokeColor: '   ', strokeWidth: 0 }),
      ),
    ).toBe(true);
    expect(atlas.getStats().entries).toBe(4);
  });

  it('disposes dirty backing canvas when fillText and recovery clearRect both throw (zero ghosted stroke pixels)', () => {
    activeDom = installMockDom();
    const atlas = new HaloTextAtlas({ width: 256, height: 128 });
    const target = createMockContext();

    // Prime canvas lazily
    expect(atlas.tryDrawHaloText(target.ctx, makeParams({ text: 'OK_FIRST' }))).toBe(true);
    expect(activeDom.createdCanvases).toHaveLength(1);
    const firstCanvas = activeDom.createdCanvases[0]!;

    // Inject double throw: strokeText paints outline, fillText throws, AND recovery clearRect throws
    firstCanvas.ctxHandle.throwOnFill = true;
    firstCanvas.ctxHandle.throwOnClearRect = true;
    expect(
      atlas.tryDrawHaloText(target.ctx, makeParams({ text: 'BROKEN_CELL', strokeWidth: 3 })),
    ).toBe(false);

    // Dirty canvas MUST be disposed (width/height = 0, hasCanvas = false) so next draw allocates a pristine canvas
    expect(firstCanvas.width).toBe(0);
    expect(firstCanvas.height).toBe(0);
    expect(atlas.getStats().hasCanvas).toBe(false);
    expect(atlas.getStats().entries).toBe(0);

    // Subsequent draw succeeds cleanly on a brand-new pristine canvas
    expect(atlas.tryDrawHaloText(target.ctx, makeParams({ text: 'CLEAN_AFTER_DOUBLE_THROW' }))).toBe(
      true,
    );
    expect(activeDom.createdCanvases).toHaveLength(2);
    expect(atlas.getStats().hasCanvas).toBe(true);
    expect(atlas.getStats().entries).toBe(1);
  });

  it('disposes dirty backing canvas when clear() throws in clearRect() so next draw allocates pristine canvas (zero ghosted pixels)', () => {
    activeDom = installMockDom();
    const atlas = new HaloTextAtlas({ width: 256, height: 128 });
    const target = createMockContext();

    expect(atlas.tryDrawHaloText(target.ctx, makeParams({ text: 'OLD_LABEL' }))).toBe(true);
    expect(activeDom.createdCanvases).toHaveLength(1);
    const firstCanvas = activeDom.createdCanvases[0]!;
    expect(atlas.getStats().hasCanvas).toBe(true);

    // Simulate lost/throwing offscreen clearRect during floor clear()
    firstCanvas.ctxHandle.throwOnClearRect = true;
    expect(() => atlas.clear()).not.toThrow();
    expect(firstCanvas.width).toBe(0);
    expect(firstCanvas.height).toBe(0);
    expect(atlas.getStats().hasCanvas).toBe(false);
    expect(atlas.getStats().entries).toBe(0);

    // Next draw lazily allocates a pristine fresh canvas instead of painting over uncleared pixels
    expect(atlas.tryDrawHaloText(target.ctx, makeParams({ text: 'FRESH_LABEL' }))).toBe(true);
    expect(activeDom.createdCanvases).toHaveLength(2);
    expect(atlas.getStats().hasCanvas).toBe(true);
    expect(atlas.getStats().entries).toBe(1);
  });

  it('canUseRealCanvasHaloAtlas() is SSR-safe when HTMLCanvasElement is undefined and only accepts real HTMLCanvasElement-backed contexts', () => {
    const globalRecord = globalThis as Record<string, unknown>;
    const hadHtmlCanvas = Object.prototype.hasOwnProperty.call(globalRecord, 'HTMLCanvasElement');
    const prevHtmlCanvas = globalRecord['HTMLCanvasElement'];
    delete globalRecord['HTMLCanvasElement'];

    try {
      // Node / SSR environment (no HTMLCanvasElement global)
      expect(canUseRealCanvasHaloAtlas(null)).toBe(false);
      expect(canUseRealCanvasHaloAtlas(undefined)).toBe(false);
      expect(canUseRealCanvasHaloAtlas(createMockContext().ctx)).toBe(false);

      // Install a real constructor to simulate browser HTMLCanvasElement
      class MockHTMLCanvasElement {}
      globalRecord['HTMLCanvasElement'] = MockHTMLCanvasElement;

      // Null / plain object canvas / missing drawImage -> false
      expect(canUseRealCanvasHaloAtlas(createMockContext({}, null).ctx)).toBe(false);
      expect(canUseRealCanvasHaloAtlas(createMockContext({}, {}).ctx)).toBe(false);
      expect(
        canUseRealCanvasHaloAtlas({
          canvas: new MockHTMLCanvasElement(),
        } as unknown as CanvasRenderingContext2D),
      ).toBe(false);

      // Throwing canvas getter -> false without throwing
      const throwingCanvasCtx = {
        drawImage: () => undefined,
        get canvas() {
          throw new Error('detached canvas');
        },
      } as unknown as CanvasRenderingContext2D;
      expect(canUseRealCanvasHaloAtlas(throwingCanvasCtx)).toBe(false);

      // Real HTMLCanvasElement instance + drawImage -> true
      const realCanvas = new MockHTMLCanvasElement();
      expect(canUseRealCanvasHaloAtlas(createMockContext({}, realCanvas).ctx)).toBe(true);
    } finally {
      if (hadHtmlCanvas) {
        globalRecord['HTMLCanvasElement'] = prevHtmlCanvas;
      } else {
        delete globalRecord['HTMLCanvasElement'];
      }
    }
  });

  it('rejects Unicode whitespace (\\u3000, \\u00A0, \\uFEFF) in text, font, fillColor, and strokeColor without inserting or bleeding stale entries (A4)', () => {
    activeDom = installMockDom();
    const target = createMockContext();
    const atlas = new HaloTextAtlas();

    // Seed valid entry A so stale font/fillStyle/strokeStyle reside on atlasCtx
    expect(atlas.tryDrawHaloText(target.ctx, makeParams({ text: '有效标签A' }))).toBe(true);
    expect(atlas.getStats().entries).toBe(1);
    const atlasCtx = activeDom.createdCanvases[0]!.ctxHandle;
    const initialStrokeCalls = atlasCtx.counts.strokeText;
    const initialFillCalls = atlasCtx.counts.fillText;

    const unicodeBlanks = ['\u3000', '\u00A0', '\uFEFF', '\u3000\u00A0\uFEFF'] as const;
    for (const ws of unicodeBlanks) {
      expect(atlas.tryDrawHaloText(target.ctx, makeParams({ text: ws }))).toBe(false);
      expect(atlas.tryDrawHaloText(target.ctx, makeParams({ text: `F_${ws.length}`, font: ws }))).toBe(
        false,
      );
      expect(
        atlas.tryDrawHaloText(target.ctx, makeParams({ text: `C_${ws.length}`, fillColor: ws })),
      ).toBe(false);
      expect(
        atlas.tryDrawHaloText(
          target.ctx,
          makeParams({ text: `S_${ws.length}`, strokeColor: ws, strokeWidth: 2 }),
        ),
      ).toBe(false);
    }

    // Zero new entries inserted and zero raster draws attempted on atlasCtx
    expect(atlas.getStats().entries).toBe(1);
    expect(atlas.getStats().misses).toBe(1);
    expect(atlasCtx.counts.strokeText).toBe(initialStrokeCalls);
    expect(atlasCtx.counts.fillText).toBe(initialFillCalls);
  });

  it('falls back cleanly on RTL direction, non-identity scale/rotation/skew transforms, and throwing getTransform(), while allowing pure translation (A5)', () => {
    activeDom = installMockDom();
    const atlas = new HaloTextAtlas();

    const makeCtxWithTransform = (opts: {
      readonly direction?: CanvasDirection;
      readonly matrix?: { a: number; b: number; c: number; d: number; e: number; f: number };
      readonly throwOnGetTransform?: boolean;
    }): MockContextHandle => {
      const handle = createMockContext();
      const rawCtx = handle.ctx as unknown as Record<string, unknown>;
      if (opts.direction !== undefined) {
        rawCtx['direction'] = opts.direction;
      }
      if (opts.throwOnGetTransform) {
        rawCtx['getTransform'] = () => {
          throw new Error('injected getTransform failure');
        };
      } else if (opts.matrix !== undefined) {
        const m = opts.matrix;
        rawCtx['getTransform'] = () => m;
      }
      return handle;
    };

    // (a) RTL direction returns false before allocating an offscreen canvas
    const rtlCtx = makeCtxWithTransform({ direction: 'rtl' });
    expect(atlas.tryDrawHaloText(rtlCtx.ctx, makeParams({ textAlign: 'start' }))).toBe(false);
    expect(atlas.tryDrawHaloText(rtlCtx.ctx, makeParams({ textAlign: 'end' }))).toBe(false);
    expect(rtlCtx.counts.drawImage).toBe(0);
    expect(atlas.getStats().hasCanvas).toBe(false);

    // (b) HiDPI / zoom (scale 2x), rotation (90 deg), skew, and non-finite matrix return false
    const zoomCtx = makeCtxWithTransform({
      matrix: { a: 2, b: 0, c: 0, d: 2, e: 0, f: 0 },
    });
    const rotatedCtx = makeCtxWithTransform({
      matrix: { a: 0, b: 1, c: -1, d: 0, e: 0, f: 0 },
    });
    const skewedCtx = makeCtxWithTransform({
      matrix: { a: 1, b: 0.25, c: 0, d: 1, e: 0, f: 0 },
    });
    const nanMatrixCtx = makeCtxWithTransform({
      matrix: { a: Number.NaN, b: 0, c: 0, d: 1, e: 0, f: 0 },
    });
    expect(atlas.tryDrawHaloText(zoomCtx.ctx, makeParams())).toBe(false);
    expect(atlas.tryDrawHaloText(rotatedCtx.ctx, makeParams())).toBe(false);
    expect(atlas.tryDrawHaloText(skewedCtx.ctx, makeParams())).toBe(false);
    expect(atlas.tryDrawHaloText(nanMatrixCtx.ctx, makeParams())).toBe(false);
    expect(zoomCtx.counts.drawImage).toBe(0);
    expect(rotatedCtx.counts.drawImage).toBe(0);
    expect(atlas.getStats().hasCanvas).toBe(false);

    // (d) Throwing getTransform() safely returns false without throwing
    const throwingTransformCtx = makeCtxWithTransform({ throwOnGetTransform: true });
    expect(() => atlas.tryDrawHaloText(throwingTransformCtx.ctx, makeParams())).not.toThrow();
    expect(atlas.tryDrawHaloText(throwingTransformCtx.ctx, makeParams())).toBe(false);
    expect(atlas.getStats().hasCanvas).toBe(false);

    // (c) Pure translation { a: 1, b: 0, c: 0, d: 1, e: 120, f: 45 } STILL hits atlas and returns true
    const translatedCtx = makeCtxWithTransform({
      direction: 'ltr',
      matrix: { a: 1, b: 0, c: 0, d: 1, e: 120, f: 45 },
    });
    expect(atlas.tryDrawHaloText(translatedCtx.ctx, makeParams())).toBe(true);
    expect(atlas.tryDrawHaloText(translatedCtx.ctx, makeParams())).toBe(true);
    expect(translatedCtx.counts.drawImage).toBe(2);
    expect(atlas.getStats().entries).toBe(1);
    expect(atlas.getStats().hits).toBe(1);
    expect(atlas.getStats().misses).toBe(1);

    // Even AFTER entry is cached, RTL / scaled / rotated / throwing contexts STILL return false without blitting
    expect(atlas.tryDrawHaloText(rtlCtx.ctx, makeParams())).toBe(false);
    expect(atlas.tryDrawHaloText(zoomCtx.ctx, makeParams())).toBe(false);
    expect(atlas.tryDrawHaloText(rotatedCtx.ctx, makeParams())).toBe(false);
    expect(atlas.tryDrawHaloText(throwingTransformCtx.ctx, makeParams())).toBe(false);
    expect(rtlCtx.counts.drawImage).toBe(0);
    expect(zoomCtx.counts.drawImage).toBe(0);
    expect(rotatedCtx.counts.drawImage).toBe(0);
    expect(atlas.getStats().hits).toBe(1);

    // [P2] assumeIdentityLinearTransform: true skips targetCtx.getTransform() allocation while still honoring RTL check
    let getTransformCalls = 0;
    const fastCtxHandle = createMockContext();
    (fastCtxHandle.ctx as unknown as { direction: string; getTransform: () => DOMMatrix }).direction = 'ltr';
    (fastCtxHandle.ctx as unknown as { getTransform: () => DOMMatrix }).getTransform = () => {
      getTransformCalls += 1;
      return { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 } as DOMMatrix;
    };
    expect(
      atlas.tryDrawHaloText(fastCtxHandle.ctx, {
        ...makeParams(),
        assumeIdentityLinearTransform: true,
      }),
    ).toBe(true);
    expect(getTransformCalls).toBe(0);
    expect(fastCtxHandle.counts.drawImage).toBe(1);

    // RTL must STILL be rejected even when assumeIdentityLinearTransform is true
    (fastCtxHandle.ctx as unknown as { direction: string }).direction = 'rtl';
    expect(
      atlas.tryDrawHaloText(fastCtxHandle.ctx, {
        ...makeParams(),
        assumeIdentityLinearTransform: true,
      }),
    ).toBe(false);
    expect(getTransformCalls).toBe(0);

    // [P2] zeroCanvas splits width=0 and height=0 try/catch so throwing width=0 still zeroes height=0!
    const createdCanvas = activeDom.createdCanvases[0]!;
    expect(createdCanvas.height).toBeGreaterThan(0);
    let heightVal = createdCanvas.height;
    Object.defineProperty(createdCanvas, 'width', {
      configurable: true,
      get: () => 512,
      set: (v: number) => {
        if (v === 0) {
          throw new Error('simulated width=0 failure on atlas canvas');
        }
      },
    });
    Object.defineProperty(createdCanvas, 'height', {
      configurable: true,
      get: () => heightVal,
      set: (v: number) => {
        heightVal = v;
      },
    });
    expect(() => atlas.dispose()).not.toThrow();
    expect(heightVal).toBe(0);
    expect(atlas.getStats().hasCanvas).toBe(false);
  });
});

// =============================================================================
// 7. Static Hygiene Redlines & Zero-Dependency Audit
// =============================================================================

describe('HaloTextAtlas static hygiene redlines and zero-dependency audit', () => {
  it('enforces strict hygiene redlines and zero module imports across owned files', () => {
    const ownedFiles = [
      'src/render/haloTextAtlas.ts',
      'tests/perf-halo-text-atlas.test.ts',
    ] as const;

    const explicitAnyRegex = new RegExp(
      [':\\s*an', 'y\\b|\\bas\\s+an', 'y\\b|<an', 'y>'].join(''),
    );
    const suppressionsRegex = new RegExp(
      [
        ['@ts', '-ignore'].join(''),
        ['@ts', '-expect-error'].join(''),
        ['eslint', '-disable'].join(''),
      ].join('|'),
    );
    const blurToken = ['shadow', 'Blur'].join('');
    const pureHexRegex = new RegExp(
      ['#(?:f', 'ff(?:f', 'ff)?|0', '00(?:0', '00)?)\\b'].join(''),
      'i',
    );
    const mathRandomToken = ['Math', '.random'].join('');

    for (const relPath of ownedFiles) {
      const src = readFileSync(resolve(process.cwd(), relPath), 'utf8');
      const codeOnly = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');

      expect(src, `${relPath} zero explicit any`).not.toMatch(explicitAnyRegex);
      expect(src, `${relPath} zero lint/ts suppressions`).not.toMatch(suppressionsRegex);
      expect(src, `${relPath} zero blur token`).not.toContain(blurToken);
      expect(codeOnly, `${relPath} zero pure hex`).not.toMatch(pureHexRegex);
      expect(src, `${relPath} zero non-deterministic rng`).not.toContain(mathRandomToken);
      expect(findForbiddenTerm(src), `${relPath} zero forbidden term`).toBeNull();
    }

    // Verify src/render/haloTextAtlas.ts has zero external/internal runtime imports
    const atlasSrc = readFileSync(resolve(process.cwd(), 'src/render/haloTextAtlas.ts'), 'utf8');
    const atlasCodeOnly = atlasSrc.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
    expect(atlasCodeOnly).not.toMatch(/\bimport\s+/);
  });
});
