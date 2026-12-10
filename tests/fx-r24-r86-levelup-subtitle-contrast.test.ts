import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { BATTLE_STAGE_SLOTS, VIEWPORT, type Point2D } from '../src/render/coords';
import { contrastRatio, hexToRgb, PALETTE, type RgbTuple } from '../src/render/palette';
import { BattleVfxDirector } from '../src/render/vfx';
import type { BattleEventKind, BattleEventView } from '../src/ui/viewModel';

interface PaintOpRecord {
  readonly seq: number;
  readonly op: 'fill' | 'stroke' | 'fillRect' | 'strokeRect';
  readonly style: string;
  readonly globalAlpha: number;
  readonly effectiveAlpha: number;
  readonly lineWidth: number;
  readonly originX: number;
  readonly originY: number;
  readonly vertices: readonly Point2D[];
  readonly segmentCount: number;
}

interface TextDrawRecord {
  readonly seq: number;
  readonly op: 'fillText' | 'strokeText';
  readonly text: string;
  readonly originX: number;
  readonly originY: number;
  readonly scaleX: number;
  readonly scaleY: number;
  readonly font: string;
  readonly fontSize: number;
  readonly fontWeight: number;
  readonly fillStyle: string;
  readonly strokeStyle: string;
  readonly lineWidth: number;
  readonly globalAlpha: number;
}

interface CanvasRecorder {
  readonly ctx: CanvasRenderingContext2D;
  readonly paints: PaintOpRecord[];
  readonly fills: PaintOpRecord[];
  readonly strokes: PaintOpRecord[];
  readonly fillTexts: TextDrawRecord[];
  readonly strokeTexts: TextDrawRecord[];
  readonly nonFiniteCalls: string[];
  readonly shadowBlurViolations: number[];
  readonly saveDepth: () => number;
  readonly minSaveDepth: () => number;
}

interface InternalCallout {
  text: string;
  ageMs: number;
  durationMs: number;
  tier: 'major' | 'minor';
  isLevelUp?: boolean;
}

function getCallouts(dir: BattleVfxDirector): InternalCallout[] {
  return (dir as unknown as { callouts: InternalCallout[] }).callouts;
}

function makeEvent(
  overrides: Partial<BattleEventView> & { readonly id: string; readonly kind: BattleEventKind },
): BattleEventView {
  return {
    id: overrides.id,
    kind: overrides.kind,
    sourceId: overrides.sourceId ?? 'ally_1',
    targetId: overrides.targetId ?? 'foe_1',
    value: overrides.value ?? 1,
    effectiveness: overrides.effectiveness ?? 'neutral',
    label: overrides.label ?? '',
  };
}

function parseStyleAlpha(style: string): number {
  const m = style.match(/rgba\(\s*[\d.]+\s*,\s*[\d.]+\s*,\s*[\d.]+\s*,\s*([\d.]+)\s*\)/i);
  if (m?.[1] !== undefined) {
    const a = Number(m[1]);
    return Number.isFinite(a) ? a : 1;
  }
  return 1;
}

function parseStyleRgb(style: string): RgbTuple | null {
  const trimmed = style.trim();
  if (/^#[0-9a-f]{6}$/i.test(trimmed)) {
    return hexToRgb(trimmed);
  }
  const m = trimmed.match(/rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)/i);
  if (m?.[1] !== undefined && m[2] !== undefined && m[3] !== undefined) {
    return { r: Number(m[1]), g: Number(m[2]), b: Number(m[3]) };
  }
  return null;
}

function matchesHexRgb(style: string, hex: string): boolean {
  const rgb = parseStyleRgb(style);
  if (rgb === null) return false;
  const target = hexToRgb(hex);
  return (
    Math.abs(rgb.r - target.r) <= 1 &&
    Math.abs(rgb.g - target.g) <= 1 &&
    Math.abs(rgb.b - target.b) <= 1
  );
}

function isWarmIvoryStyle(style: string): boolean {
  const normalized = style.trim().toLowerCase().replace(/\s+/g, '');
  return (
    normalized === '#fff6df' ||
    normalized === 'rgb(255,246,223)' ||
    normalized.startsWith('rgba(255,246,223,')
  );
}

function rgbToHex(rgb: RgbTuple): string {
  const toHex = (c: number): string =>
    Math.max(0, Math.min(255, Math.round(c)))
      .toString(16)
      .padStart(2, '0');
  return `#${toHex(rgb.r)}${toHex(rgb.g)}${toHex(rgb.b)}`.toUpperCase();
}

function alphaCompositeHex(fgHex: string, fgAlpha: number, bgHex: string): string {
  const a = Math.max(0, Math.min(1, fgAlpha));
  const fg = hexToRgb(fgHex);
  const bg = hexToRgb(bgHex);
  return rgbToHex({
    r: fg.r * a + bg.r * (1 - a),
    g: fg.g * a + bg.g * (1 - a),
    b: fg.b * a + bg.b * (1 - a),
  });
}

function createCanvasRecorder(options?: {
  readonly initialAlpha?: number;
  readonly omitPath?: boolean;
  readonly restoreAlpha?: boolean;
}): CanvasRecorder {
  const initialAlpha = options?.initialAlpha ?? 1;
  const restoreAlpha = options?.restoreAlpha ?? true;
  const paints: PaintOpRecord[] = [];
  const fills: PaintOpRecord[] = [];
  const strokes: PaintOpRecord[] = [];
  const fillTexts: TextDrawRecord[] = [];
  const strokeTexts: TextDrawRecord[] = [];
  const nonFiniteCalls: string[] = [];
  const shadowBlurViolations: number[] = [];

  let seq = 0;
  let depth = 0;
  let minDepth = 0;
  let fillStyle: string = '#000000';
  let strokeStyle: string = '#000000';
  let globalAlpha = initialAlpha;
  let lineWidth = 1;
  let font = '12px sans-serif';
  let shadowBlur = 0;
  let originX = 0;
  let originY = 0;
  let scaleX = 1;
  let scaleY = 1;

  interface SavedState {
    fillStyle: string;
    strokeStyle: string;
    globalAlpha: number;
    lineWidth: number;
    font: string;
    originX: number;
    originY: number;
    scaleX: number;
    scaleY: number;
  }

  const stack: SavedState[] = [];
  let pathVertices: Point2D[] = [];
  let segmentCount = 0;

  const checkFinite = (op: string, values: readonly number[]): void => {
    for (const v of values) {
      if (!Number.isFinite(v)) {
        nonFiniteCalls.push(`${op}(${values.join(',')})`);
        break;
      }
    }
  };

  const toWorld = (x: number, y: number): Point2D => ({
    x: originX + x * scaleX,
    y: originY + y * scaleY,
  });

  const parseFontMeta = (raw: string): { fontSize: number; fontWeight: number } => {
    const sizeMatch = raw.match(/(\d+(?:\.\d+)?)px/i);
    const weightMatch = raw.match(/\b([1-9]00)\b/);
    return {
      fontSize: sizeMatch?.[1] !== undefined ? Number(sizeMatch[1]) : 12,
      fontWeight: weightMatch?.[1] !== undefined ? Number(weightMatch[1]) : 400,
    };
  };

  const mock: Record<string, unknown> = {
    get fillStyle() {
      return fillStyle;
    },
    set fillStyle(val: unknown) {
      fillStyle = typeof val === 'string' ? val : '[gradient]';
    },
    get strokeStyle() {
      return strokeStyle;
    },
    set strokeStyle(val: unknown) {
      strokeStyle = typeof val === 'string' ? val : '[gradient]';
    },
    get globalAlpha() {
      return globalAlpha;
    },
    set globalAlpha(val: number) {
      checkFinite('globalAlpha', [val]);
      globalAlpha = val;
    },
    get lineWidth() {
      return lineWidth;
    },
    set lineWidth(val: number) {
      checkFinite('lineWidth', [val]);
      lineWidth = val;
    },
    get font() {
      return font;
    },
    set font(val: string) {
      font = val;
    },
    get shadowBlur() {
      return shadowBlur;
    },
    set shadowBlur(val: number) {
      shadowBlur = val;
      if (val !== 0) {
        shadowBlurViolations.push(val);
      }
    },
    lineCap: 'butt',
    lineJoin: 'miter',
    miterLimit: 10,
    textAlign: 'start',
    textBaseline: 'alphabetic',
    globalCompositeOperation: 'source-over',
    save() {
      depth += 1;
      stack.push({
        fillStyle,
        strokeStyle,
        globalAlpha,
        lineWidth,
        font,
        originX,
        originY,
        scaleX,
        scaleY,
      });
    },
    restore() {
      depth -= 1;
      if (depth < minDepth) minDepth = depth;
      const prev = stack.pop();
      if (prev !== undefined) {
        fillStyle = prev.fillStyle;
        strokeStyle = prev.strokeStyle;
        if (restoreAlpha) {
          globalAlpha = prev.globalAlpha;
        }
        lineWidth = prev.lineWidth;
        font = prev.font;
        originX = prev.originX;
        originY = prev.originY;
        scaleX = prev.scaleX;
        scaleY = prev.scaleY;
      }
    },
    translate(x: number, y: number) {
      checkFinite('translate', [x, y]);
      originX += x * scaleX;
      originY += y * scaleY;
    },
    scale(x: number, y: number) {
      checkFinite('scale', [x, y]);
      scaleX *= x;
      scaleY *= y;
    },
    rotate(a: number) {
      checkFinite('rotate', [a]);
    },
    setLineDash(segs: readonly number[]) {
      checkFinite('setLineDash', segs);
    },
    measureText(text: string) {
      let units = 0;
      for (let i = 0; i < text.length; i += 1) {
        units += text.charCodeAt(i) > 0x2e7f ? 1 : 0.62;
      }
      const { fontSize } = parseFontMeta(font);
      return { width: units * fontSize };
    },
    arc(x: number, y: number, r: number, s: number, e: number) {
      checkFinite('arc', [x, y, r, s, e]);
    },
    ellipse(x: number, y: number, rx: number, ry: number, rot: number, s: number, e: number) {
      checkFinite('ellipse', [x, y, rx, ry, rot, s, e]);
    },
    fillRect(x: number, y: number, w: number, h: number) {
      checkFinite('fillRect', [x, y, w, h]);
      const rec: PaintOpRecord = {
        seq: ++seq,
        op: 'fillRect',
        style: fillStyle,
        globalAlpha,
        effectiveAlpha: globalAlpha * parseStyleAlpha(fillStyle),
        lineWidth,
        originX,
        originY,
        vertices: [toWorld(x, y), toWorld(x + w, y), toWorld(x + w, y + h), toWorld(x, y + h)],
        segmentCount: 0,
      };
      paints.push(rec);
      fills.push(rec);
    },
    strokeRect(x: number, y: number, w: number, h: number) {
      checkFinite('strokeRect', [x, y, w, h]);
      const rec: PaintOpRecord = {
        seq: ++seq,
        op: 'strokeRect',
        style: strokeStyle,
        globalAlpha,
        effectiveAlpha: globalAlpha * parseStyleAlpha(strokeStyle),
        lineWidth,
        originX,
        originY,
        vertices: [toWorld(x, y), toWorld(x + w, y), toWorld(x + w, y + h), toWorld(x, y + h)],
        segmentCount: 4,
      };
      paints.push(rec);
      strokes.push(rec);
    },
    fill() {
      const rec: PaintOpRecord = {
        seq: ++seq,
        op: 'fill',
        style: fillStyle,
        globalAlpha,
        effectiveAlpha: globalAlpha * parseStyleAlpha(fillStyle),
        lineWidth,
        originX,
        originY,
        vertices: [...pathVertices],
        segmentCount,
      };
      paints.push(rec);
      fills.push(rec);
    },
    stroke() {
      const rec: PaintOpRecord = {
        seq: ++seq,
        op: 'stroke',
        style: strokeStyle,
        globalAlpha,
        effectiveAlpha: globalAlpha * parseStyleAlpha(strokeStyle),
        lineWidth,
        originX,
        originY,
        vertices: [...pathVertices],
        segmentCount,
      };
      paints.push(rec);
      strokes.push(rec);
    },
    strokeText(text: string, x: number, y: number) {
      checkFinite('strokeText', [x, y]);
      const { fontSize, fontWeight } = parseFontMeta(font);
      strokeTexts.push({
        seq: ++seq,
        op: 'strokeText',
        text,
        originX,
        originY,
        scaleX,
        scaleY,
        font,
        fontSize,
        fontWeight,
        fillStyle,
        strokeStyle,
        lineWidth,
        globalAlpha,
      });
    },
    fillText(text: string, x: number, y: number) {
      checkFinite('fillText', [x, y]);
      const { fontSize, fontWeight } = parseFontMeta(font);
      fillTexts.push({
        seq: ++seq,
        op: 'fillText',
        text,
        originX,
        originY,
        scaleX,
        scaleY,
        font,
        fontSize,
        fontWeight,
        fillStyle,
        strokeStyle,
        lineWidth,
        globalAlpha,
      });
    },
    createRadialGradient() {
      return { addColorStop() {} };
    },
    createLinearGradient() {
      return { addColorStop() {} };
    },
  };

  if (options?.omitPath !== true) {
    mock['beginPath'] = () => {
      pathVertices = [];
      segmentCount = 0;
    };
    mock['moveTo'] = (x: number, y: number) => {
      checkFinite('moveTo', [x, y]);
      pathVertices.push(toWorld(x, y));
    };
    mock['lineTo'] = (x: number, y: number) => {
      checkFinite('lineTo', [x, y]);
      pathVertices.push(toWorld(x, y));
      segmentCount += 1;
    };
    mock['closePath'] = () => {};
  }

  return {
    ctx: mock as unknown as CanvasRenderingContext2D,
    paints,
    fills,
    strokes,
    fillTexts,
    strokeTexts,
    nonFiniteCalls,
    shadowBlurViolations,
    saveDepth: () => depth,
    minSaveDepth: () => minDepth,
  };
}

function assertCleanCanvas(rec: CanvasRecorder, label: string, expectedAlpha = 1): void {
  expect(rec.nonFiniteCalls, `${label}: zero non-finite Canvas2D calls`).toEqual([]);
  expect(rec.shadowBlurViolations, `${label}: shadowBlur must remain 0`).toEqual([]);
  expect(rec.saveDepth(), `${label}: balanced save/restore`).toBe(0);
  expect(rec.minSaveDepth(), `${label}: no unmatched restore`).toBeGreaterThanOrEqual(0);
  expect(rec.ctx.globalAlpha, `${label}: restored globalAlpha`).toBeCloseTo(expectedAlpha, 6);
}

function extractBalancedMethodBody(source: string, signature: string): string | null {
  const startIdx = source.indexOf(signature);
  if (startIdx < 0) return null;
  const openBrace = source.indexOf('{', startIdx + signature.length);
  if (openBrace < 0) return null;
  let depth = 0;
  for (let i = openBrace; i < source.length; i += 1) {
    const ch = source[i];
    if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) {
        return source.slice(startIdx, i + 1);
      }
    }
  }
  return null;
}

describe('[R86-Play-3][P2] Level-up subtitle high contrast over cyan/jade ascent beam', () => {
  const SUBTITLE_TEXT = '气血+3 · 攻+1 · 防+1';
  const BANNER_TEXT = '全队晋阶 · Lv.4';

  it('renders level-up subtitle with >=0.90 bgAbyss scrim, full un-dimmed alpha=1.0, >=3.0px inkDeep outline, amber/jade accents, and WCAG AAA contrast over cyan/jade beam in both calloutClarity modes', () => {
    for (const calloutClarity of [true, false] as const) {
      const dir = new BattleVfxDirector({ calloutClarity });
      dir.triggerLevelUp(4, BATTLE_STAGE_SLOTS.allyFront, SUBTITLE_TEXT);
      dir.update(0.22); // Peak ascent beam + full subtitle plateau

      const overlayRec = createCanvasRecorder();
      dir.draw(overlayRec.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
      assertCleanCanvas(overlayRec, `level-up subtitle clarity=${calloutClarity}`);

      const bannerFill = overlayRec.fillTexts.find((t) => t.text === BANNER_TEXT);
      const subFill = overlayRec.fillTexts.find((t) => t.text === SUBTITLE_TEXT);
      const subStroke = overlayRec.strokeTexts.find((t) => t.text === SUBTITLE_TEXT);
      expect(bannerFill, `clarity=${calloutClarity}: primary banner drawn`).toBeDefined();
      expect(subFill, `clarity=${calloutClarity}: subtitle fillText drawn`).toBeDefined();
      expect(subStroke, `clarity=${calloutClarity}: subtitle strokeText drawn`).toBeDefined();

      // 1. Not dimmed by CLARITY_MINOR_ALPHA_MUL (0.56) or legacy minor 0.90
      expect(
        subFill!.globalAlpha,
        `clarity=${calloutClarity}: level-up subtitle must stay at full 1.0 text opacity`,
      ).toBeCloseTo(1.0, 3);
      expect(subStroke!.globalAlpha).toBeCloseTo(1.0, 3);
      expect(subFill!.fontWeight).toBeGreaterThanOrEqual(600);

      // 2. Thick dark ink outline (>= 3.0px, specifically >= 3.4px)
      expect(
        subStroke!.lineWidth,
        `clarity=${calloutClarity}: level-up subtitle outline must be >= 3.0px`,
      ).toBeGreaterThanOrEqual(3.4);
      expect(matchesHexRgb(subStroke!.strokeStyle, PALETTE.inkDeep)).toBe(true);

      // 3. High-contrast warm parchment text (PALETTE.textPrimary, distinct from cyan/jade beam & never #FFF6DF)
      expect(matchesHexRgb(subFill!.fillStyle, PALETTE.textPrimary)).toBe(true);
      expect(isWarmIvoryStyle(subFill!.fillStyle)).toBe(false);

      // 4. High-opacity dark bgAbyss chamfered backing scrim (>= 0.90 effectiveAlpha) strictly before subtitle text
      const subBacking = overlayRec.fills.find(
        (f) =>
          f.op === 'fill' &&
          f.vertices.length === 8 &&
          matchesHexRgb(f.style, PALETTE.bgAbyss) &&
          Math.abs(f.originX - subFill!.originX) < 1 &&
          Math.abs(f.originY - subFill!.originY) < 1,
      );
      expect(
        subBacking,
        `clarity=${calloutClarity}: subtitle must render 8-vertex bgAbyss chamfered backing scrim`,
      ).toBeDefined();
      expect(subBacking!.seq).toBeLessThan(subStroke!.seq);
      expect(
        subBacking!.effectiveAlpha,
        `clarity=${calloutClarity}: subtitle dark backing scrim must be >= 0.90 effectiveAlpha`,
      ).toBeGreaterThanOrEqual(0.94);

      // 5. Crisp amberPrimary chamfered rim + jadeBright top/bottom inset rails strictly before text
      const subRim = overlayRec.strokes.find(
        (s) =>
          s.op === 'stroke' &&
          s.vertices.length === 8 &&
          matchesHexRgb(s.style, PALETTE.amberPrimary) &&
          Math.abs(s.originX - subFill!.originX) < 1 &&
          Math.abs(s.originY - subFill!.originY) < 1,
      );
      expect(subRim, `clarity=${calloutClarity}: amberPrimary chamfered rim present`).toBeDefined();
      expect(subRim!.seq).toBeLessThan(subStroke!.seq);
      expect(subRim!.effectiveAlpha).toBeGreaterThanOrEqual(0.65);

      const subRails = overlayRec.strokes.find(
        (s) =>
          s.op === 'stroke' &&
          s.segmentCount === 2 &&
          matchesHexRgb(s.style, PALETTE.jadeBright) &&
          Math.abs(s.originX - subFill!.originX) < 1 &&
          Math.abs(s.originY - subFill!.originY) < 1,
      );
      expect(subRails, `clarity=${calloutClarity}: jadeBright 2-rail accent present`).toBeDefined();
      expect(subRails!.seq).toBeLessThan(subStroke!.seq);
      expect(subRails!.effectiveAlpha).toBeGreaterThanOrEqual(0.7);

      // 6. Exact alpha-composited WCAG 2.1 contrast check over bright cyan/jade beam, amber beam, and pure bgAbyss
      const textRgb = parseStyleRgb(subFill!.fillStyle)!;
      const textHex = rgbToHex(textRgb);
      const scrimAlpha = subBacking!.effectiveAlpha;
      const textAlpha = subFill!.globalAlpha * parseStyleAlpha(subFill!.fillStyle);

      for (const backdrop of [
        { name: 'cyan/jade ascent beam', hex: PALETTE.jadeBright },
        { name: 'amber ascent beam', hex: PALETTE.amberBright },
        { name: 'dark bgAbyss', hex: PALETTE.bgAbyss },
      ] as const) {
        const compositedScrim = alphaCompositeHex(PALETTE.bgAbyss, scrimAlpha, backdrop.hex);
        const compositedText = alphaCompositeHex(textHex, textAlpha, compositedScrim);
        const cr = contrastRatio(compositedText, compositedScrim);
        expect(
          cr,
          `clarity=${calloutClarity} over ${backdrop.name}: contrast ${cr.toFixed(2)}:1 must exceed WCAG AAA (>= 10:1)`,
        ).toBeGreaterThanOrEqual(10);
      }

      // 7. Minimal Canvas2D fallback (no path helpers) still draws >=0.90 bgAbyss fillRect scrim
      const fallbackRec = createCanvasRecorder({ omitPath: true });
      expect(() => dir.draw(fallbackRec.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay')).not.toThrow();
      assertCleanCanvas(fallbackRec, `omitPath clarity=${calloutClarity}`);
      const fallbackScrim = fallbackRec.fills.find(
        (f) =>
          f.op === 'fillRect' &&
          matchesHexRgb(f.style, PALETTE.bgAbyss) &&
          Math.abs(f.originX - subFill!.originX) < 1 &&
          Math.abs(f.originY - subFill!.originY) < 1,
      );
      expect(fallbackScrim).toBeDefined();
      expect(fallbackScrim!.effectiveAlpha).toBeGreaterThanOrEqual(0.94);

      // 8. Caller globalAlpha multiplication & clean restoration (even with restoreAlpha: false)
      const scaledRec = createCanvasRecorder({ initialAlpha: 0.4, restoreAlpha: false });
      dir.draw(scaledRec.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
      assertCleanCanvas(scaledRec, `callerAlpha=0.4 clarity=${calloutClarity}`, 0.4);
      for (const op of scaledRec.paints) {
        expect(op.globalAlpha).toBeLessThanOrEqual(0.4 + 1e-6);
      }
      for (const t of scaledRec.fillTexts) {
        expect(t.globalAlpha).toBeLessThanOrEqual(0.4 + 1e-6);
      }
      const scaledSub = scaledRec.fillTexts.find((t) => t.text === SUBTITLE_TEXT);
      expect(scaledSub?.globalAlpha).toBeCloseTo(0.4, 4);
    }
  });

  it('honors 80ms calm ramp, static layout, full plateau contrast, and 0 #FFF6DF paints under reducedStimulus and reducedMotion', () => {
    const calmModes = [
      { label: 'reducedStimulus + clarity', reducedMotion: false, reducedStimulus: true, calloutClarity: true },
      { label: 'reducedStimulus + legacy', reducedMotion: false, reducedStimulus: true, calloutClarity: false },
      { label: 'reducedMotion + clarity', reducedMotion: true, reducedStimulus: false, calloutClarity: true },
      { label: 'reducedMotion + legacy', reducedMotion: true, reducedStimulus: false, calloutClarity: false },
    ] as const;

    for (const mode of calmModes) {
      const dir = new BattleVfxDirector({
        reducedMotion: mode.reducedMotion,
        reducedStimulus: mode.reducedStimulus,
        calloutClarity: mode.calloutClarity,
      });
      dir.triggerLevelUp(4, BATTLE_STAGE_SLOTS.allyFront, SUBTITLE_TEXT);

      // t = 0ms: gentle silent start
      const rec0 = createCanvasRecorder();
      dir.draw(rec0.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
      assertCleanCanvas(rec0, `${mode.label} t=0ms`);
      expect(rec0.fillTexts.find((t) => t.text === SUBTITLE_TEXT)).toBeUndefined();

      // t = 40ms: exact 0.50 mid-ramp opacity (not dimmed by 0.56!)
      dir.update(0.04);
      const rec40 = createCanvasRecorder();
      dir.draw(rec40.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
      assertCleanCanvas(rec40, `${mode.label} t=40ms`);
      const sub40 = rec40.fillTexts.find((t) => t.text === SUBTITLE_TEXT);
      expect(sub40, `${mode.label} t=40ms subtitle visible`).toBeDefined();
      expect(sub40!.globalAlpha).toBeCloseTo(0.5, 3);
      expect(sub40!.scaleX).toBe(1);
      expect(sub40!.scaleY).toBe(1);

      // t = 80ms -> t = 220ms: full 1.0 plateau, >=0.94 bgAbyss scrim, >=3.4px stroke, 0 #FFF6DF in world+overlay
      dir.update(0.18); // total 220ms
      const world220 = createCanvasRecorder();
      const overlay220 = createCanvasRecorder();
      dir.draw(world220.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      dir.draw(overlay220.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
      assertCleanCanvas(world220, `${mode.label} world t=220ms`);
      assertCleanCanvas(overlay220, `${mode.label} overlay t=220ms`);

      expect(
        world220.paints.filter((p) => isWarmIvoryStyle(p.style)),
        `${mode.label}: 0 #FFF6DF world paints`,
      ).toEqual([]);
      expect(
        overlay220.paints.filter((p) => isWarmIvoryStyle(p.style)),
        `${mode.label}: 0 #FFF6DF overlay paints`,
      ).toEqual([]);
      expect(
        overlay220.fillTexts.filter((t) => isWarmIvoryStyle(t.fillStyle)),
        `${mode.label}: 0 #FFF6DF overlay fillTexts`,
      ).toEqual([]);
      expect(
        overlay220.strokeTexts.filter((t) => isWarmIvoryStyle(t.strokeStyle)),
        `${mode.label}: 0 #FFF6DF overlay strokeTexts`,
      ).toEqual([]);

      const sub220 = overlay220.fillTexts.find((t) => t.text === SUBTITLE_TEXT);
      const stroke220 = overlay220.strokeTexts.find((t) => t.text === SUBTITLE_TEXT);
      expect(sub220).toBeDefined();
      expect(stroke220).toBeDefined();
      expect(sub220!.globalAlpha).toBeCloseTo(1.0, 3);
      expect(stroke220!.lineWidth).toBeGreaterThanOrEqual(3.4);
      expect(sub220!.originY, `${mode.label}: no vertical hop in calm mode`).toBeCloseTo(
        sub40!.originY,
        4,
      );

      const scrim220 = overlay220.fills.find(
        (f) =>
          f.op === 'fill' &&
          f.vertices.length === 8 &&
          matchesHexRgb(f.style, PALETTE.bgAbyss) &&
          Math.abs(f.originX - sub220!.originX) < 1 &&
          Math.abs(f.originY - sub220!.originY) < 1,
      );
      expect(scrim220).toBeDefined();
      expect(scrim220!.effectiveAlpha).toBeGreaterThanOrEqual(0.94);

      // End-of-life fade: 840ms holds 1.0, 950ms fades cleanly < 1.0, 1050ms gone
      const subInternal = getCallouts(dir).find((c) => c.text === SUBTITLE_TEXT)!;
      expect(subInternal.durationMs).toBe(1050);

      subInternal.ageMs = 840;
      const rec840 = createCanvasRecorder();
      dir.draw(rec840.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
      assertCleanCanvas(rec840, `${mode.label} t=840ms`);
      expect(rec840.fillTexts.find((t) => t.text === SUBTITLE_TEXT)?.globalAlpha).toBeCloseTo(1.0, 3);

      subInternal.ageMs = 950;
      const rec950 = createCanvasRecorder();
      dir.draw(rec950.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
      assertCleanCanvas(rec950, `${mode.label} t=950ms`);
      const alpha950 = rec950.fillTexts.find((t) => t.text === SUBTITLE_TEXT)?.globalAlpha ?? 0;
      expect(alpha950).toBeGreaterThan(0.1);
      expect(alpha950).toBeLessThan(0.8);

      subInternal.ageMs = 1050;
      const rec1050 = createCanvasRecorder();
      dir.draw(rec1050.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
      assertCleanCanvas(rec1050, `${mode.label} t=1050ms`);
      expect(rec1050.fillTexts.find((t) => t.text === SUBTITLE_TEXT)).toBeUndefined();
    }
  });

  it('preserves CLARITY_MINOR_ALPHA_MUL (0.56) and legacy 0.90 dimming on non-level-up minor status callouts', () => {
    // 1. calloutClarity: true -> regular weakness_add minor callout stays at 0.56 alpha, 2.0px stroke, 500 weight, borderSubtle rim
    const clarityDir = new BattleVfxDirector({ calloutClarity: true, maxParticles: 0 });
    clarityDir.trigger(
      makeEvent({ id: 'r86_minor_cl', kind: 'weakness_add', targetId: 'foe_1', value: 1, label: '鸣 +1' }),
      { targetPos: BATTLE_STAGE_SLOTS.foeFront },
    );
    clarityDir.update(0.05);
    const clRec = createCanvasRecorder();
    clarityDir.draw(clRec.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
    assertCleanCanvas(clRec, 'non-level-up minor clarity');

    expect(clRec.fillTexts).toHaveLength(1);
    const clFill = clRec.fillTexts[0]!;
    const clStroke = clRec.strokeTexts[0]!;
    expect(clFill.text).toBe('鸣+1');
    expect(clFill.globalAlpha).toBeCloseTo(0.56, 3);
    expect(clFill.fontWeight).toBe(500);
    expect(clStroke.lineWidth).toBeCloseTo(2.0, 2);
    expect(
      clRec.strokes.some((s) => s.vertices.length === 8 && matchesHexRgb(s.style, PALETTE.borderSubtle)),
    ).toBe(true);

    // 2. calloutClarity: false -> regular weakness_add minor callout stays at 0.90 alpha and 2.6px stroke
    const legacyDir = new BattleVfxDirector({ calloutClarity: false, maxParticles: 0 });
    legacyDir.trigger(
      makeEvent({ id: 'r86_minor_leg', kind: 'weakness_add', targetId: 'foe_1', value: 1, label: '印 +1' }),
      { targetPos: BATTLE_STAGE_SLOTS.foeFront },
    );
    legacyDir.update(0.05);
    const legRec = createCanvasRecorder();
    legacyDir.draw(legRec.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
    assertCleanCanvas(legRec, 'non-level-up minor legacy');

    expect(legRec.fillTexts).toHaveLength(1);
    expect(legRec.fillTexts[0]!.globalAlpha).toBeCloseTo(0.9, 3);
    expect(legRec.strokeTexts[0]!.lineWidth).toBeCloseTo(2.6, 2);
  });

  it('maintains Nightcodex static hygiene in triggerLevelUp and drawCallout (no any, @ts-ignore, Math.random, shadowBlur, #FFFFFF, or draw closures)', () => {
    const vfxSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/render/vfx.ts'), 'utf8');
    for (const sig of ['public triggerLevelUp(', 'private drawCallout('] as const) {
      const body = extractBalancedMethodBody(vfxSrc, sig);
      expect(body, `expected method body for ${sig}`).not.toBeNull();
      expect(body!).not.toMatch(/:\s*any\b|\bas\s+any\b/);
      expect(body!).not.toContain('@ts-ignore');
      expect(body!).not.toContain('eslint-disable');
      expect(body!).not.toContain('Math.random');
      expect(body!).not.toContain('shadowBlur');
      expect(body!).not.toMatch(/#ffffff\b/i);
      if (sig.includes('drawCallout')) {
        expect(body!).not.toMatch(/=>/);
        expect(body!).not.toMatch(/\bfunction\s*\(/);
      }
    }
  });
});
