import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { BATTLE_STAGE_SLOTS, VIEWPORT, type Point2D } from '../src/render/coords';
import * as paletteModule from '../src/render/palette';
import { contrastRatio, hexToRgb, PALETTE, type RgbTuple } from '../src/render/palette';
import { drawUnitStatusAuras, type UnitStatusAuraInput } from '../src/render/statusAura';
import { BattleVfxDirector } from '../src/render/vfx';
import type { BattleEventKind, BattleEventView, UnitClanTelemetryView } from '../src/ui/viewModel';

// =============================================================================
// Shared WCAG 2.1 Color & Alpha Compositing Utilities
// =============================================================================

function parseStyleAlpha(style: string): number {
  const m = /rgba\(\s*[\d.]+\s*,\s*[\d.]+\s*,\s*[\d.]+\s*,\s*([\d.]+)\s*\)/i.exec(style.trim());
  if (m?.[1] !== undefined) {
    const a = Number(m[1]);
    return Number.isFinite(a) ? a : 1;
  }
  return 1;
}

function parseStyleRgb(style: string): RgbTuple | null {
  const s = style.trim();
  if (/^#[0-9a-f]{6}$/i.test(s)) {
    return hexToRgb(s);
  }
  const m = /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)/i.exec(s);
  if (m?.[1] !== undefined && m[2] !== undefined && m[3] !== undefined) {
    return { r: Number(m[1]), g: Number(m[2]), b: Number(m[3]) };
  }
  return null;
}

function matchesHexRgb(style: string, hex: string): boolean {
  const rgb = parseStyleRgb(style);
  if (rgb === null) return false;
  const target = hexToRgb(hex);
  return rgb.r === target.r && rgb.g === target.g && rgb.b === target.b;
}

function rgbToHex(rgb: RgbTuple): string {
  const r = Math.max(0, Math.min(255, Math.round(rgb.r))).toString(16).padStart(2, '0');
  const g = Math.max(0, Math.min(255, Math.round(rgb.g))).toString(16).padStart(2, '0');
  const b = Math.max(0, Math.min(255, Math.round(rgb.b))).toString(16).padStart(2, '0');
  return `#${r}${g}${b}`.toUpperCase();
}

function alphaCompositeHex(fgHex: string, fgAlpha: number, bgHex: string): string {
  const fg = hexToRgb(fgHex);
  const bg = hexToRgb(bgHex);
  const a = Math.max(0, Math.min(1, fgAlpha));
  return rgbToHex({
    r: fg.r * a + bg.r * (1 - a),
    g: fg.g * a + bg.g * (1 - a),
    b: fg.b * a + bg.b * (1 - a),
  });
}

// =============================================================================
// Callout Canvas2D Recorder
// =============================================================================

interface CalloutPaintRecord {
  readonly seq: number;
  readonly op: 'fill' | 'stroke' | 'fillRect';
  readonly style: string;
  readonly globalAlpha: number;
  readonly effectiveAlpha: number;
  readonly lineWidth: number;
  readonly vertices: readonly Point2D[];
  readonly segmentCount: number;
}

interface CalloutTextRecord {
  readonly seq: number;
  readonly op: 'fillText' | 'strokeText';
  readonly text: string;
  readonly font: string;
  readonly fontSize: number;
  readonly fillStyle: string;
  readonly strokeStyle: string;
  readonly lineWidth: number;
  readonly globalAlpha: number;
}

interface CalloutRecorder {
  readonly ctx: CanvasRenderingContext2D;
  readonly fills: CalloutPaintRecord[];
  readonly strokes: CalloutPaintRecord[];
  readonly fillTexts: CalloutTextRecord[];
  readonly strokeTexts: CalloutTextRecord[];
  readonly nonFiniteCalls: string[];
  readonly shadowBlurViolations: number[];
  readonly saveDepth: () => number;
}

function makeEvent(
  overrides: Partial<BattleEventView> & { readonly id: string; readonly kind: BattleEventKind },
): BattleEventView {
  return {
    id: overrides.id,
    kind: overrides.kind,
    sourceId: overrides.sourceId ?? 'ally_1',
    targetId: overrides.targetId ?? 'foe_1',
    value: overrides.value !== undefined ? overrides.value : 1,
    effectiveness: overrides.effectiveness !== undefined ? overrides.effectiveness : 'neutral',
    label: overrides.label ?? '',
  };
}

function createCalloutRecorder(options?: {
  readonly initialAlpha?: number;
  readonly restoreAlpha?: boolean;
}): CalloutRecorder {
  const fills: CalloutPaintRecord[] = [];
  const strokes: CalloutPaintRecord[] = [];
  const fillTexts: CalloutTextRecord[] = [];
  const strokeTexts: CalloutTextRecord[] = [];
  const nonFiniteCalls: string[] = [];
  const shadowBlurViolations: number[] = [];

  let seq = 0;
  let depth = 0;
  let fillStyle: string = PALETTE.inkDeep;
  let strokeStyle: string = PALETTE.inkDeep;
  let globalAlpha = options?.initialAlpha ?? 1;
  let lineWidth = 1;
  let font = '500 12px sans-serif';
  let shadowBlur = 0;
  let originX = 0;
  let originY = 0;
  let scaleX = 1;
  let scaleY = 1;
  let vertices: Point2D[] = [];
  let segmentCount = 0;
  const restoreAlpha = options?.restoreAlpha !== false;

  const stack: Array<{
    fillStyle: string;
    strokeStyle: string;
    globalAlpha: number;
    lineWidth: number;
    font: string;
    originX: number;
    originY: number;
    scaleX: number;
    scaleY: number;
  }> = [];

  const checkFinite = (label: string, vals: readonly number[]): void => {
    for (const v of vals) {
      if (!Number.isFinite(v)) {
        nonFiniteCalls.push(`${label}(${vals.join(',')})`);
        break;
      }
    }
  };

  const parseFontSize = (f: string): number => {
    const m = /(\d+(?:\.\d+)?)px/.exec(f);
    return m?.[1] !== undefined ? Number(m[1]) : 16;
  };

  const toWorld = (x: number, y: number): Point2D => ({
    x: originX + x * scaleX,
    y: originY + y * scaleY,
  });

  const mock: Record<string, unknown> = {
    get fillStyle() {
      return fillStyle;
    },
    set fillStyle(v: unknown) {
      fillStyle = typeof v === 'string' ? v : '[grad]';
    },
    get strokeStyle() {
      return strokeStyle;
    },
    set strokeStyle(v: unknown) {
      strokeStyle = typeof v === 'string' ? v : '[grad]';
    },
    get globalAlpha() {
      return globalAlpha;
    },
    set globalAlpha(v: number) {
      checkFinite('globalAlpha', [v]);
      globalAlpha = v;
    },
    get lineWidth() {
      return lineWidth;
    },
    set lineWidth(v: number) {
      checkFinite('lineWidth', [v]);
      lineWidth = v;
    },
    get font() {
      return font;
    },
    set font(v: string) {
      font = v;
    },
    get shadowBlur() {
      return shadowBlur;
    },
    set shadowBlur(v: number) {
      shadowBlur = v;
      if (v !== 0) shadowBlurViolations.push(v);
    },
    lineCap: 'butt',
    lineJoin: 'miter',
    miterLimit: 10,
    textAlign: 'center',
    textBaseline: 'middle',
    save() {
      depth += 1;
      stack.push({ fillStyle, strokeStyle, globalAlpha, lineWidth, font, originX, originY, scaleX, scaleY });
    },
    restore() {
      depth -= 1;
      const top = stack.pop();
      if (top !== undefined) {
        fillStyle = top.fillStyle;
        strokeStyle = top.strokeStyle;
        if (restoreAlpha) globalAlpha = top.globalAlpha;
        lineWidth = top.lineWidth;
        font = top.font;
        originX = top.originX;
        originY = top.originY;
        scaleX = top.scaleX;
        scaleY = top.scaleY;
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
    rotate(rad: number) {
      checkFinite('rotate', [rad]);
    },
    setLineDash(segs: readonly number[]) {
      checkFinite('setLineDash', segs);
    },
    beginPath() {
      vertices = [];
      segmentCount = 0;
    },
    closePath() {},
    moveTo(x: number, y: number) {
      checkFinite('moveTo', [x, y]);
      vertices.push(toWorld(x, y));
    },
    lineTo(x: number, y: number) {
      checkFinite('lineTo', [x, y]);
      vertices.push(toWorld(x, y));
      segmentCount += 1;
    },
    arc(x: number, y: number, r: number, s: number, e: number) {
      checkFinite('arc', [x, y, r, s, e]);
    },
    ellipse(x: number, y: number, rx: number, ry: number, rot: number, s: number, e: number) {
      checkFinite('ellipse', [x, y, rx, ry, rot, s, e]);
    },
    measureText(text: string) {
      const sz = parseFontSize(font);
      let units = 0;
      for (let i = 0; i < text.length; i += 1) {
        units += text.charCodeAt(i) > 0x2e7f ? 1 : 0.62;
      }
      return { width: units * sz };
    },
    fill() {
      fills.push({
        seq: ++seq,
        op: 'fill',
        style: fillStyle,
        globalAlpha,
        effectiveAlpha: globalAlpha * parseStyleAlpha(fillStyle),
        lineWidth,
        vertices: vertices.slice(),
        segmentCount,
      });
    },
    stroke() {
      strokes.push({
        seq: ++seq,
        op: 'stroke',
        style: strokeStyle,
        globalAlpha,
        effectiveAlpha: globalAlpha * parseStyleAlpha(strokeStyle),
        lineWidth,
        vertices: vertices.slice(),
        segmentCount,
      });
    },
    fillRect(x: number, y: number, w: number, h: number) {
      checkFinite('fillRect', [x, y, w, h]);
      fills.push({
        seq: ++seq,
        op: 'fillRect',
        style: fillStyle,
        globalAlpha,
        effectiveAlpha: globalAlpha * parseStyleAlpha(fillStyle),
        lineWidth,
        vertices: [toWorld(x, y), toWorld(x + w, y), toWorld(x + w, y + h), toWorld(x, y + h)],
        segmentCount: 0,
      });
    },
    strokeText(text: string, x: number, y: number) {
      checkFinite('strokeText', [x, y]);
      strokeTexts.push({
        seq: ++seq,
        op: 'strokeText',
        text,
        font,
        fontSize: parseFontSize(font),
        fillStyle,
        strokeStyle,
        lineWidth,
        globalAlpha,
      });
    },
    fillText(text: string, x: number, y: number) {
      checkFinite('fillText', [x, y]);
      fillTexts.push({
        seq: ++seq,
        op: 'fillText',
        text,
        font,
        fontSize: parseFontSize(font),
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

  return {
    ctx: mock as unknown as CanvasRenderingContext2D,
    fills,
    strokes,
    fillTexts,
    strokeTexts,
    nonFiniteCalls,
    shadowBlurViolations,
    saveDepth: () => depth,
  };
}

// =============================================================================
// StatusAura Canvas2D Recorder
// =============================================================================

interface AuraRecordedPaint {
  readonly seq: number;
  readonly kind: 'fill' | 'stroke';
  readonly style: string;
  readonly lineWidth: number;
  readonly globalAlpha: number;
  readonly effectiveAlpha: number;
  readonly lineDash: readonly number[];
  readonly points: readonly Point2D[];
  readonly quadratics: number;
  readonly arcs: ReadonlyArray<{
    readonly x: number;
    readonly y: number;
    readonly r: number;
    readonly start: number;
    readonly end: number;
  }>;
  readonly ellipses: ReadonlyArray<{
    readonly x: number;
    readonly y: number;
    readonly rx: number;
    readonly ry: number;
    readonly start: number;
    readonly end: number;
  }>;
  readonly closed: boolean;
}

interface AuraRecorder {
  readonly ctx: CanvasRenderingContext2D;
  readonly paints: AuraRecordedPaint[];
  readonly nonFiniteViolations: string[];
  readonly domainViolations: string[];
  readonly saveDepth: () => number;
  readonly maxShadowBlur: () => number;
}

const ZERO_TELEMETRY: UnitClanTelemetryView = {
  corrodeStacks: 0,
  corrodeDefShred: 0,
  corrodeEotDamage: 0,
  sealStacks: 0,
  sealSlow: 0,
  echoStacks: 0,
  pendingEcho: 0,
  emberStacks: 0,
  emberBonusPct: 0,
};

function makeAuraInput(overrides: Partial<UnitStatusAuraInput> = {}): UnitStatusAuraInput {
  const size = overrides.size ?? 128;
  const x = overrides.x ?? 420;
  const y = overrides.y ?? 320;
  return {
    x,
    y,
    plinthX: overrides.plinthX ?? x,
    plinthY: overrides.plinthY ?? y + size * 0.37,
    size,
    isFront: overrides.isFront ?? true,
    shield: overrides.shield ?? 0,
    hp: overrides.hp,
    maxHp: overrides.maxHp ?? 100,
    weakness: overrides.weakness ?? 0,
    statuses: overrides.statuses,
    clanTelemetry: overrides.clanTelemetry,
    animTimeSec: overrides.animTimeSec ?? 0.5,
    reducedMotion: overrides.reducedMotion ?? false,
    reducedStimulus: overrides.reducedStimulus ?? false,
    layer: overrides.layer,
  };
}

function createAuraRecorder(options?: {
  readonly initialAlpha?: number;
  readonly restoreAlpha?: boolean;
  readonly omitEllipse?: boolean;
  readonly omitSetLineDash?: boolean;
  readonly omitQuadraticCurveTo?: boolean;
}): AuraRecorder {
  const paints: AuraRecordedPaint[] = [];
  const nonFiniteViolations: string[] = [];
  const domainViolations: string[] = [];
  const restoreAlpha = options?.restoreAlpha !== false;

  let seq = 0;
  let depth = 0;
  let shadowBlur = 0;
  let maxShadow = 0;
  let fillStyle: string = PALETTE.inkDeep;
  let strokeStyle: string = PALETTE.inkDeep;
  let lineWidth = 1;
  let globalAlpha = options?.initialAlpha ?? 1;
  let lineDash: number[] = [];

  const stack: Array<{
    fillStyle: string;
    strokeStyle: string;
    lineWidth: number;
    globalAlpha: number;
    lineDash: number[];
  }> = [];

  let points: Point2D[] = [];
  let quadratics = 0;
  let arcs: Array<{ x: number; y: number; r: number; start: number; end: number }> = [];
  let ellipses: Array<{ x: number; y: number; rx: number; ry: number; start: number; end: number }> = [];
  let closed = false;

  const checkFinite = (label: string, vals: readonly number[]): void => {
    for (let i = 0; i < vals.length; i += 1) {
      const v = vals[i];
      if (v === undefined || !Number.isFinite(v)) {
        nonFiniteViolations.push(`${label}[${i}]=${String(v)}`);
      }
    }
  };

  const ctxObj: Record<string, unknown> = {
    get fillStyle() {
      return fillStyle;
    },
    set fillStyle(v: unknown) {
      fillStyle = typeof v === 'string' ? v : '<grad>';
    },
    get strokeStyle() {
      return strokeStyle;
    },
    set strokeStyle(v: unknown) {
      strokeStyle = typeof v === 'string' ? v : '<grad>';
    },
    get lineWidth() {
      return lineWidth;
    },
    set lineWidth(v: number) {
      checkFinite('lineWidth', [v]);
      if (v <= 0) domainViolations.push(`lineWidth<=0:${v}`);
      lineWidth = v;
    },
    get globalAlpha() {
      return globalAlpha;
    },
    set globalAlpha(v: number) {
      checkFinite('globalAlpha', [v]);
      if (v < 0 || v > 1) domainViolations.push(`globalAlpha:${v}`);
      globalAlpha = v;
    },
    get shadowBlur() {
      return shadowBlur;
    },
    set shadowBlur(v: number) {
      shadowBlur = v;
      if (v > maxShadow) maxShadow = v;
    },
    lineCap: 'round',
    lineJoin: 'round',
    miterLimit: 10,
    lineDashOffset: 0,
    save() {
      depth += 1;
      stack.push({ fillStyle, strokeStyle, lineWidth, globalAlpha, lineDash: lineDash.slice() });
    },
    restore() {
      depth -= 1;
      const top = stack.pop();
      if (top !== undefined) {
        fillStyle = top.fillStyle;
        strokeStyle = top.strokeStyle;
        lineWidth = top.lineWidth;
        if (restoreAlpha) globalAlpha = top.globalAlpha;
        lineDash = top.lineDash;
      }
    },
    beginPath() {
      points = [];
      quadratics = 0;
      arcs = [];
      ellipses = [];
      closed = false;
    },
    closePath() {
      closed = true;
    },
    moveTo(x: number, y: number) {
      checkFinite('moveTo', [x, y]);
      points.push({ x, y });
    },
    lineTo(x: number, y: number) {
      checkFinite('lineTo', [x, y]);
      points.push({ x, y });
    },
    arc(x: number, y: number, r: number, start: number, end: number) {
      checkFinite('arc', [x, y, r, start, end]);
      if (r < 0) domainViolations.push(`arc-r:${r}`);
      arcs.push({ x, y, r, start, end });
    },
    fill() {
      paints.push({
        seq: ++seq,
        kind: 'fill',
        style: fillStyle,
        lineWidth,
        globalAlpha,
        effectiveAlpha: parseStyleAlpha(fillStyle) * globalAlpha,
        lineDash: lineDash.slice(),
        points: points.slice(),
        quadratics,
        arcs: arcs.slice(),
        ellipses: ellipses.slice(),
        closed,
      });
    },
    stroke() {
      paints.push({
        seq: ++seq,
        kind: 'stroke',
        style: strokeStyle,
        lineWidth,
        globalAlpha,
        effectiveAlpha: parseStyleAlpha(strokeStyle) * globalAlpha,
        lineDash: lineDash.slice(),
        points: points.slice(),
        quadratics,
        arcs: arcs.slice(),
        ellipses: ellipses.slice(),
        closed,
      });
    },
  };

  if (!options?.omitQuadraticCurveTo) {
    ctxObj['quadraticCurveTo'] = (cpx: number, cpy: number, x: number, y: number) => {
      checkFinite('quadraticCurveTo', [cpx, cpy, x, y]);
      quadratics += 1;
      points.push({ x, y });
    };
  }
  if (!options?.omitEllipse) {
    ctxObj['ellipse'] = (
      x: number,
      y: number,
      rx: number,
      ry: number,
      rot: number,
      start: number,
      end: number,
    ) => {
      checkFinite('ellipse', [x, y, rx, ry, rot, start, end]);
      if (rx < 0 || ry < 0) domainViolations.push(`ellipse-r:${rx},${ry}`);
      ellipses.push({ x, y, rx, ry, start, end });
    };
  }
  if (!options?.omitSetLineDash) {
    ctxObj['setLineDash'] = (segs: number[]) => {
      checkFinite('setLineDash', segs);
      lineDash = segs.slice();
    };
    ctxObj['getLineDash'] = () => lineDash.slice();
  }

  return {
    ctx: ctxObj as unknown as CanvasRenderingContext2D,
    paints,
    nonFiniteViolations,
    domainViolations,
    saveDepth: () => depth,
    maxShadowBlur: () => maxShadow,
  };
}

function assertCleanAuraRecorder(rec: AuraRecorder, label: string, expectedAlpha = 1): void {
  expect(rec.saveDepth(), `${label}: balanced save/restore`).toBe(0);
  expect(rec.maxShadowBlur(), `${label}: zero shadowBlur`).toBe(0);
  expect(rec.nonFiniteViolations, `${label}: zero non-finite`).toEqual([]);
  expect(rec.domainViolations, `${label}: zero domain violations`).toEqual([]);
  expect(rec.ctx.globalAlpha, `${label}: restored globalAlpha`).toBeCloseTo(expectedAlpha, 6);
}

function isFullCircleArc(paint: AuraRecordedPaint): boolean {
  const arc = paint.arcs[0];
  return (
    paint.arcs.length === 1 &&
    arc !== undefined &&
    Math.abs(arc.end - arc.start - Math.PI * 2) < 1e-4
  );
}

function extractBalancedMethodBody(src: string, signature: string): string | null {
  const start = src.indexOf(signature);
  if (start < 0) return null;
  let i = start + signature.length;
  let parenDepth = 1;
  while (i < src.length && parenDepth > 0) {
    const ch = src[i];
    if (ch === '(') parenDepth += 1;
    else if (ch === ')') parenDepth -= 1;
    i += 1;
  }
  if (parenDepth !== 0) return null;
  const openBrace = src.indexOf('{', i);
  if (openBrace < 0) return null;
  let depth = 0;
  for (let j = openBrace; j < src.length; j += 1) {
    const ch = src[j];
    if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) return src.slice(openBrace, j + 1);
    }
  }
  return null;
}

// =============================================================================
// 1. R103 #1 [P0] — Subtle-Minor Status Callout WCAG 2.1 AA Contrast (>= 4.5:1)
// =============================================================================

describe('R69-B7T #1 [P0]: Subtle-minor status callouts reach WCAG 2.1 AA (>= 4.5:1) while preserving 0.56 alpha & 6 semantic rail hues', () => {
  const SIX_STATUS_FAMILIES = [
    { name: '弱+1 (weakness)', eventLabel: '', value: 1, expectedText: '弱+1', semanticColor: PALETTE.weaknessViolet },
    { name: '蚀+1 (corrode)', eventLabel: '蚀+1', value: 1, expectedText: '蚀+1', semanticColor: PALETTE.clanCorrode },
    { name: '印+2 (seal)', eventLabel: '印+2', value: 2, expectedText: '印+2', semanticColor: PALETTE.amberBright },
    { name: '鸣+1 (echo)', eventLabel: '鸣+1', value: 1, expectedText: '鸣+1', semanticColor: PALETTE.clanEcho },
    { name: '烬+1 (ember)', eventLabel: '烬+1', value: 1, expectedText: '烬+1', semanticColor: PALETTE.clanEmber },
    { name: '易伤+1 (vulnerable)', eventLabel: '易伤+1', value: 1, expectedText: '易伤+1', semanticColor: PALETTE.dangerCoral },
    { name: '封能+1 (charge_lock)', eventLabel: '封能+1', value: 1, expectedText: '封能+1', semanticColor: PALETTE.dangerCoral },
  ] as const;

  it('switches calloutClarity subtle-minor text fillStyle to PALETTE.textPrimary (#EDE6D6) at locked 0.56 alpha for >= 4.5:1 contrast across all 6 status families while keeping twin semantic rails', () => {
    const backdrops = [
      { name: 'bgAbyss', hex: PALETTE.bgAbyss },
      { name: 'bgIndigo', hex: PALETTE.bgIndigo },
      { name: 'bgPanel', hex: PALETTE.bgPanel },
      { name: 'bgElevated', hex: PALETTE.bgElevated },
    ] as const;

    for (const mode of [
      { label: 'full', reducedMotion: false, reducedStimulus: false, dtSec: 0.05 },
      { label: 'reducedMotion', reducedMotion: true, reducedStimulus: false, dtSec: 0.1 },
      { label: 'reducedStimulus', reducedMotion: false, reducedStimulus: true, dtSec: 0.1 },
    ] as const) {
      for (const fam of SIX_STATUS_FAMILIES) {
        const dir = new BattleVfxDirector({
          calloutClarity: true,
          reducedMotion: mode.reducedMotion,
          reducedStimulus: mode.reducedStimulus,
          maxParticles: 0,
        });
        dir.trigger(
          makeEvent({
            id: `b7t_${mode.label}_${fam.expectedText}`,
            kind: 'weakness_add',
            targetId: 'foe_1',
            value: fam.value,
            label: fam.eventLabel,
          }),
          { targetPos: BATTLE_STAGE_SLOTS.foeFront },
        );
        dir.update(mode.dtSec);

        const rec = createCalloutRecorder();
        dir.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
        expect(rec.nonFiniteCalls).toEqual([]);
        expect(rec.shadowBlurViolations).toEqual([]);
        expect(rec.saveDepth()).toBe(0);
        expect(rec.ctx.globalAlpha).toBeCloseTo(1, 6);

        expect(rec.fillTexts).toHaveLength(1);
        expect(rec.strokeTexts).toHaveLength(1);
        const fillTxt = rec.fillTexts[0]!;
        const strokeTxt = rec.strokeTexts[0]!;
        expect(fillTxt.text).toBe(fam.expectedText);
        expect(fillTxt.fontSize).toBeGreaterThanOrEqual(VIEWPORT.minFontPx);
        // Locked CLARITY_MINOR_ALPHA_MUL === 0.56 contract stays untouched
        expect(fillTxt.globalAlpha).toBeCloseTo(0.56, 3);
        expect(strokeTxt.lineWidth).toBeCloseTo(2.0, 2);
        // High-contrast moonlit parchment text fill (aligns with R24-D2 Echo legibility pattern)
        expect(
          matchesHexRgb(fillTxt.fillStyle, PALETTE.textPrimary),
          `${mode.label} ${fam.name}: subtle-minor fillStyle should be PALETTE.textPrimary, got ${fillTxt.fillStyle}`,
        ).toBe(true);

        // Dark-abyss pill backing scrim strictly before text
        const bgScrim = rec.fills.find(
          (f) => f.op === 'fill' && f.vertices.length === 8 && matchesHexRgb(f.style, PALETTE.bgAbyss),
        );
        expect(bgScrim, `${mode.label} ${fam.name}: bgAbyss scrim present`).toBeDefined();
        expect(bgScrim!.seq).toBeLessThan(strokeTxt.seq);
        expect(bgScrim!.effectiveAlpha).toBeGreaterThanOrEqual(0.8);

        // Twin semantic rails preserve exact original status hue strictly before text
        const semanticRails = rec.strokes.find(
          (s) =>
            s.op === 'stroke' &&
            s.segmentCount === 2 &&
            matchesHexRgb(s.style, fam.semanticColor),
        );
        expect(
          semanticRails,
          `${mode.label} ${fam.name}: twin semantic rails keep ${fam.semanticColor}`,
        ).toBeDefined();
        expect(semanticRails!.seq).toBeLessThan(strokeTxt.seq);

        // Exact alpha-composited WCAG 2.1 AA (>= 4.5:1) verification over all nocturnal stage surfaces
        const fgHex = rgbToHex(parseStyleRgb(fillTxt.fillStyle)!);
        const textEffAlpha = fillTxt.globalAlpha * parseStyleAlpha(fillTxt.fillStyle);
        for (const bd of backdrops) {
          const pillBg = alphaCompositeHex(PALETTE.bgAbyss, bgScrim!.effectiveAlpha, bd.hex);
          const renderedFg = alphaCompositeHex(fgHex, textEffAlpha, pillBg);
          const cr = contrastRatio(renderedFg, pillBg);
          expect(
            cr,
            `${mode.label} ${fam.name} over ${bd.name}: contrast ${cr.toFixed(2)}:1 must be >= 4.5:1 (WCAG 2.1 AA)`,
          ).toBeGreaterThanOrEqual(4.5);
        }
      }
    }
  });

  it('keeps legacy !calloutClarity semantic text colors (0.90 alpha) and level-up minor subtitles unaffected, and preserves caller globalAlpha', () => {
    const legacyDir = new BattleVfxDirector({ calloutClarity: false, maxParticles: 0 });
    legacyDir.trigger(
      makeEvent({ id: 'b7t_leg_corr', kind: 'weakness_add', targetId: 'foe_1', value: 1, label: '蚀+1' }),
      { targetPos: BATTLE_STAGE_SLOTS.foeFront },
    );
    legacyDir.update(0.05);
    const legRec = createCalloutRecorder({ initialAlpha: 0.7, restoreAlpha: false });
    legacyDir.draw(legRec.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
    expect(legRec.saveDepth()).toBe(0);
    expect(legRec.ctx.globalAlpha).toBeCloseTo(0.7, 6);
    expect(legRec.fillTexts).toHaveLength(1);
    expect(matchesHexRgb(legRec.fillTexts[0]!.fillStyle, PALETTE.clanCorrode)).toBe(true);
    expect(legRec.fillTexts[0]!.globalAlpha).toBeCloseTo(0.7 * 0.9, 3);

    // Level-up minor subtitle under calloutClarity: true stays at full 1.0 opacity & textPrimary
    const lvlDir = new BattleVfxDirector({ calloutClarity: true, maxParticles: 0 });
    const lvlSubText = '全队攻+2 · 气血+6';
    lvlDir.triggerLevelUp(4, BATTLE_STAGE_SLOTS.allyFront, lvlSubText);
    lvlDir.update(0.22);
    const lvlRec = createCalloutRecorder();
    lvlDir.draw(lvlRec.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
    const lvlSub = lvlRec.fillTexts.find((t) => t.text === lvlSubText);
    expect(lvlSub, 'calloutClarity: true level-up subtitle must render').toBeDefined();
    expect(lvlSub!.globalAlpha).toBeCloseTo(1.0, 3);
    expect(matchesHexRgb(lvlSub!.fillStyle, PALETTE.textPrimary)).toBe(true);
  });
});

// =============================================================================
// 2. R103 #2 [P1] — StatusAura Non-Text WCAG 1.4.11 Contrast (>= 3.0:1)
// =============================================================================

describe('R69-B7T #2 [P1]: StatusAura ember plinth rim, calm shield inner hex, and 4 calm motifs meet WCAG 1.4.11 (>= 3.0:1)', () => {
  it('raises drawEmberPlinthHalo amberPrimary front rim trough so contrast stays >= 3.0:1 across the entire pulse cycle and calm modes', () => {
    const stageFloors = [
      { name: 'bgAbyss', hex: PALETTE.bgAbyss },
      { name: 'inkDeep', hex: PALETTE.inkDeep },
      { name: 'bgIndigo', hex: PALETTE.bgIndigo },
      { name: 'bgPanel', hex: PALETTE.bgPanel },
    ] as const;

    // Sample full sine cycle including exact minimum trough sin(t * 4.4) = -1 -> t = 3*PI / (2 * 4.4)
    const troughTime = (3 * Math.PI) / (2 * 4.4);
    const peakTime = Math.PI / (2 * 4.4);
    const sampleCases = [
      { label: 'trough', animTimeSec: troughTime, reducedMotion: false, reducedStimulus: false },
      { label: 'mid', animTimeSec: 0, reducedMotion: false, reducedStimulus: false },
      { label: 'peak', animTimeSec: peakTime, reducedMotion: false, reducedStimulus: false },
      { label: 'reducedMotion', animTimeSec: troughTime, reducedMotion: true, reducedStimulus: false },
      { label: 'reducedStimulus', animTimeSec: troughTime, reducedMotion: false, reducedStimulus: true },
    ] as const;

    for (const sc of sampleCases) {
      const rec = createAuraRecorder();
      drawUnitStatusAuras(
        rec.ctx,
        makeAuraInput({
          clanTelemetry: { ...ZERO_TELEMETRY, emberStacks: 3 },
          animTimeSec: sc.animTimeSec,
          reducedMotion: sc.reducedMotion,
          reducedStimulus: sc.reducedStimulus,
          layer: 'underlay',
        }),
      );
      assertCleanAuraRecorder(rec, `ember-plinth-${sc.label}`);

      const amberRim = rec.paints.find(
        (p) =>
          p.kind === 'stroke' &&
          p.ellipses.length === 1 &&
          matchesHexRgb(p.style, PALETTE.amberPrimary),
      );
      expect(amberRim, `${sc.label}: amberPrimary plinth front rim stroke present`).toBeDefined();
      expect(amberRim!.effectiveAlpha, `${sc.label}: trough alpha raised >= 0.66`).toBeGreaterThanOrEqual(0.659);
      expect(amberRim!.effectiveAlpha, `${sc.label}: peak alpha stays restrained <= 0.80`).toBeLessThanOrEqual(0.801);

      for (const floor of stageFloors) {
        const rendered = alphaCompositeHex(PALETTE.amberPrimary, amberRim!.effectiveAlpha, floor.hex);
        const cr = contrastRatio(rendered, floor.hex);
        expect(
          cr,
          `ember plinth rim (${sc.label}, a=${amberRim!.effectiveAlpha.toFixed(3)}) vs ${floor.name}: ${cr.toFixed(2)}:1 >= 3.0:1`,
        ).toBeGreaterThanOrEqual(3.0);
      }
    }
  });

  it('raises drawShieldBarrierUnderlay calmMotion inner dashed jadeBright hex to >= 3.0:1 even at low shield while leaving non-calm animated formula untouched', () => {
    for (const mode of [
      { label: 'reducedMotion', reducedMotion: true, reducedStimulus: false },
      { label: 'reducedStimulus', reducedMotion: false, reducedStimulus: true },
    ] as const) {
      const alphasByShield: number[] = [];
      for (const shield of [5, 25, 100] as const) {
        for (const dense of [false, true] as const) {
          const rec = createAuraRecorder();
          drawUnitStatusAuras(
            rec.ctx,
            makeAuraInput({
              shield,
              maxHp: 100,
              weakness: dense ? 2 : 0,
              clanTelemetry: dense ? { ...ZERO_TELEMETRY, emberStacks: 2 } : ZERO_TELEMETRY,
              reducedMotion: mode.reducedMotion,
              reducedStimulus: mode.reducedStimulus,
              layer: 'underlay',
            }),
          );
          assertCleanAuraRecorder(rec, `shield-calm-${mode.label}-s=${shield}-dense=${dense}`);

          const innerHex = rec.paints.find(
            (p) =>
              p.kind === 'stroke' &&
              p.closed &&
              p.points.length === 6 &&
              p.lineDash.length > 0 &&
              matchesHexRgb(p.style, PALETTE.jadeBright),
          );
          expect(innerHex, `${mode.label} shield=${shield} dense=${dense}: inner dashed jadeBright hex`).toBeDefined();

          const strength = Math.min(1, Math.max(0.2, shield / 45));
          expect(innerHex!.effectiveAlpha).toBeCloseTo(0.58 + strength * 0.14, 4);
          expect(innerHex!.effectiveAlpha).toBeLessThanOrEqual(0.8);

          // Check contrast against dark surfaces AND over the translucent elWater hex backing fill
          const shieldFillAlpha = 0.1 + strength * 0.08;
          for (const floorHex of [PALETTE.bgAbyss, PALETTE.bgIndigo, PALETTE.bgPanel] as const) {
            const backedFloor = alphaCompositeHex(PALETTE.elWater, shieldFillAlpha, floorHex);
            const renderedOnFloor = alphaCompositeHex(PALETTE.jadeBright, innerHex!.effectiveAlpha, floorHex);
            const renderedOnFill = alphaCompositeHex(PALETTE.jadeBright, innerHex!.effectiveAlpha, backedFloor);
            expect(contrastRatio(renderedOnFloor, floorHex)).toBeGreaterThanOrEqual(3.0);
            expect(contrastRatio(renderedOnFill, backedFloor)).toBeGreaterThanOrEqual(3.0);
          }

          if (!dense) {
            alphasByShield.push(innerHex!.effectiveAlpha);
          }
        }
      }
      expect(alphasByShield[1]!).toBeGreaterThan(alphasByShield[0]!);
      expect(alphasByShield[2]!).toBeGreaterThan(alphasByShield[1]!);
    }

    // Positive control: animated (!calmMotion) keeps exact locked art-r10 formula 0.34 + strength * 0.22 + shimmer * 0.10
    const animTimeSec = 0.5;
    const shield = 35;
    const strength = Math.min(1, Math.max(0.2, shield / 45));
    const shimmer = 0.5 + 0.5 * Math.sin(animTimeSec * 2.6);
    const animRec = createAuraRecorder();
    drawUnitStatusAuras(
      animRec.ctx,
      makeAuraInput({
        shield,
        maxHp: 100,
        animTimeSec,
        reducedMotion: false,
        reducedStimulus: false,
        layer: 'underlay',
      }),
    );
    const animInner = animRec.paints.find(
      (p) =>
        p.kind === 'stroke' &&
        p.closed &&
        p.points.length === 6 &&
        p.lineDash.length > 0 &&
        matchesHexRgb(p.style, PALETTE.jadeBright),
    )!;
    expect(animInner.effectiveAlpha).toBeCloseTo(0.34 + strength * 0.22 + shimmer * 0.1, 5);
  });

  it('reinforces calm corrode teardrops, venom bubbles, ember flames, and diamond cinders with >= 0.85 inkDeep backing/outlines and >= 3.0:1 contrast while honoring fx-status-aura alpha caps', () => {
    const withAlphaSpy = vi.spyOn(paletteModule, 'withAlpha');
    try {
      for (const mode of [
        { label: 'reducedMotion', reducedMotion: true, reducedStimulus: false },
        { label: 'reducedStimulus', reducedMotion: false, reducedStimulus: true },
      ] as const) {
        // --- A. Corrode solo calm: teardrops & bubbles ---
        const corrRec = createAuraRecorder();
        drawUnitStatusAuras(
          corrRec.ctx,
          makeAuraInput({
            clanTelemetry: { ...ZERO_TELEMETRY, corrodeStacks: 3 },
            reducedMotion: mode.reducedMotion,
            reducedStimulus: mode.reducedStimulus,
          }),
        );
        assertCleanAuraRecorder(corrRec, `corrode-calm-${mode.label}`);

        const dropFills = corrRec.paints.filter((p) => p.kind === 'fill' && p.quadratics === 4);
        const dropStrokes = corrRec.paints.filter(
          (p) => p.kind === 'stroke' && p.quadratics === 4 && matchesHexRgb(p.style, PALETTE.inkDeep),
        );
        expect(dropFills).toHaveLength(3);
        expect(dropStrokes).toHaveLength(3);
        const calmBackdrops = [
          PALETTE.bgAbyss,
          PALETTE.bgIndigo,
          PALETTE.bgPanel,
          PALETTE.bgElevated,
        ] as const;

        for (let i = 0; i < 3; i += 1) {
          const fill = dropFills[i]!;
          const stroke = dropStrokes[i]!;
          expect(fill.effectiveAlpha).toBeLessThanOrEqual(0.55);
          expect(fill.effectiveAlpha).toBeGreaterThanOrEqual(0.53);
          expect(stroke.effectiveAlpha, `${mode.label} drop inkDeep outline >= 0.85`).toBeGreaterThanOrEqual(0.85);
          const fgHex = rgbToHex(parseStyleRgb(fill.style)!);
          for (const stageBg of calmBackdrops) {
            const compFill = alphaCompositeHex(fgHex, fill.effectiveAlpha, stageBg);
            const compOutline = alphaCompositeHex(PALETTE.inkDeep, stroke.effectiveAlpha, stageBg);
            expect(
              contrastRatio(compFill, compOutline),
              `${mode.label} corrode drop vs inkDeep outline over ${stageBg} >= 3.0:1`,
            ).toBeGreaterThanOrEqual(3.0);
          }
        }

        const bubbleStrokes = corrRec.paints.filter(
          (p) => p.kind === 'stroke' && isFullCircleArc(p),
        );
        const bubbleInkRings = corrRec.paints.filter(
          (p) => p.kind === 'stroke' && p.arcs.length === 2 && matchesHexRgb(p.style, PALETTE.inkDeep),
        );
        expect(bubbleStrokes).toHaveLength(3);
        expect(
          bubbleInkRings,
          `${mode.label}: each calm venom bubble has a hollow 2-arc inkDeep backing ring stroke`,
        ).toHaveLength(3);
        const maxCalmFillAlpha = corrRec.paints
          .filter((p) => p.kind === 'fill')
          .reduce((acc, p) => Math.max(acc, p.effectiveAlpha), 0);
        expect(
          maxCalmFillAlpha,
          `${mode.label}: corrode calm fill ops must stay <= 0.58 (fx-element-hits contract)`,
        ).toBeLessThanOrEqual(0.58);
        for (let i = 0; i < 3; i += 1) {
          const ring = bubbleStrokes[i]!;
          const bed = bubbleInkRings[i]!;
          expect(bed.seq, `${mode.label} bubble ink ring draws strictly before verdigris stroke`).toBeLessThan(ring.seq);
          expect(bed.lineWidth, `${mode.label} bubble ink ring wider than verdigris ring`).toBeGreaterThan(ring.lineWidth);
          expect(bed.effectiveAlpha, `${mode.label} bubble ink ring >= 0.85`).toBeGreaterThanOrEqual(0.85);
          expect(ring.effectiveAlpha).toBeLessThanOrEqual(0.55);
          expect(ring.effectiveAlpha).toBeGreaterThanOrEqual(0.53);
          const fgHex = rgbToHex(parseStyleRgb(ring.style)!);
          for (const stageBg of calmBackdrops) {
            const localBed = alphaCompositeHex(PALETTE.inkDeep, bed.effectiveAlpha, stageBg);
            const renderedRing = alphaCompositeHex(fgHex, ring.effectiveAlpha, localBed);
            expect(
              contrastRatio(renderedRing, localBed),
              `${mode.label} corrode bubble over inkRing@${stageBg} >= 3.0:1`,
            ).toBeGreaterThanOrEqual(3.0);
          }
        }

        // --- B. Ember solo calm: outer/inner flame tongues & diamond cinders ---
        const emberRec = createAuraRecorder();
        drawUnitStatusAuras(
          emberRec.ctx,
          makeAuraInput({
            clanTelemetry: { ...ZERO_TELEMETRY, emberStacks: 3, emberBonusPct: 24 },
            reducedMotion: mode.reducedMotion,
            reducedStimulus: mode.reducedStimulus,
          }),
        );
        assertCleanAuraRecorder(emberRec, `ember-calm-${mode.label}`);

        const outerFlames = emberRec.paints.filter((p) => p.kind === 'fill' && p.quadratics === 3);
        const outerFlameStrokes = emberRec.paints.filter(
          (p) => p.kind === 'stroke' && p.quadratics === 3 && matchesHexRgb(p.style, PALETTE.inkDeep),
        );
        const innerFlames = emberRec.paints.filter((p) => p.kind === 'fill' && p.quadratics === 2);
        expect(outerFlames).toHaveLength(3);
        expect(outerFlameStrokes).toHaveLength(3);
        expect(innerFlames).toHaveLength(3);

        for (let i = 0; i < 3; i += 1) {
          const f = outerFlames[i]!;
          const st = outerFlameStrokes[i]!;
          const inner = innerFlames[i]!;
          expect(f.effectiveAlpha).toBeLessThanOrEqual(0.58);
          expect(f.effectiveAlpha).toBeGreaterThanOrEqual(0.56);
          expect(inner.effectiveAlpha).toBeLessThanOrEqual(0.6);
          expect(st.effectiveAlpha, `${mode.label} flame inkDeep outline >= 0.85`).toBeGreaterThanOrEqual(0.85);
          const outerHex = rgbToHex(parseStyleRgb(f.style)!);
          for (const stageBg of calmBackdrops) {
            const compOuter = alphaCompositeHex(outerHex, f.effectiveAlpha, stageBg);
            const compOutline = alphaCompositeHex(PALETTE.inkDeep, st.effectiveAlpha, stageBg);
            expect(
              contrastRatio(compOuter, compOutline),
              `${mode.label} outer flame vs inkDeep outline over ${stageBg} >= 3.0:1`,
            ).toBeGreaterThanOrEqual(3.0);
          }
        }

        const cinders = emberRec.paints.filter(
          (p) => p.kind === 'fill' && p.closed && p.quadratics === 0 && p.points.length === 4,
        );
        const cinderStrokes = emberRec.paints.filter(
          (p) =>
            p.kind === 'stroke' &&
            p.closed &&
            p.quadratics === 0 &&
            p.points.length === 4 &&
            matchesHexRgb(p.style, PALETTE.inkDeep),
        );
        expect(cinders).toHaveLength(3);
        expect(cinderStrokes).toHaveLength(3);

        for (let i = 0; i < 3; i += 1) {
          const c = cinders[i]!;
          const st = cinderStrokes[i]!;
          expect(c.effectiveAlpha).toBeLessThanOrEqual(0.55);
          expect(c.effectiveAlpha).toBeGreaterThanOrEqual(0.53);
          expect(st.effectiveAlpha, `${mode.label} cinder inkDeep outline >= 0.85`).toBeGreaterThanOrEqual(0.85);
          const cinderHex = rgbToHex(parseStyleRgb(c.style)!);
          for (const stageBg of calmBackdrops) {
            const compCinder = alphaCompositeHex(cinderHex, c.effectiveAlpha, stageBg);
            const compOutline = alphaCompositeHex(PALETTE.inkDeep, st.effectiveAlpha, stageBg);
            expect(
              contrastRatio(compCinder, compOutline),
              `${mode.label} ember cinder[${i}] (${cinderHex}@${c.effectiveAlpha}) vs inkDeep outline over ${stageBg} >= 3.0:1`,
            ).toBeGreaterThanOrEqual(3.0);
          }
        }
      }

      // Strictly zero per-frame withAlpha() calls across all calm draw calls!
      expect(withAlphaSpy).toHaveBeenCalledTimes(0);
    } finally {
      withAlphaSpy.mockRestore();
    }
  });
});

// =============================================================================
// 3. R103 #8 [P2] — Back-Row Corrode vs Low-HP Crisis Plinth Ring Separation
// =============================================================================

describe('R69-B7T #8 [P2]: Back-row corrode & lowHpCrisis plinth rings separate >= 3.2px without breaching bottomEdge <= 379.5', () => {
  it('separates back-row (!isFront) drawCorrodePlinthArc and drawLowHpCrisisUnderlay by >= 3.2px on both size=84 and size=86 while staying <= 379.5', () => {
    for (const size of [84, 86] as const) {
      const y = 334;
      const plinthY = y + size * 0.37;
      const rec = createAuraRecorder();
      drawUnitStatusAuras(
        rec.ctx,
        makeAuraInput({
          x: 640,
          y,
          plinthX: 640,
          plinthY,
          size,
          isFront: false,
          hp: 18,
          maxHp: 100,
          clanTelemetry: {
            ...ZERO_TELEMETRY,
            corrodeStacks: 3,
            emberStacks: 2,
            sealSlow: 2,
          },
          reducedMotion: true,
          layer: 'underlay',
        }),
      );
      assertCleanAuraRecorder(rec, `back-row-size-${size}`);

      const corrodeStroke = rec.paints.find(
        (p) =>
          p.kind === 'stroke' &&
          p.ellipses.length === 1 &&
          matchesHexRgb(p.style, PALETTE.clanCorrode),
      );
      const emberRimStroke = rec.paints.find(
        (p) =>
          p.kind === 'stroke' &&
          p.ellipses.length === 1 &&
          matchesHexRgb(p.style, PALETTE.amberPrimary),
      );
      const crisisStrokes = rec.paints.filter(
        (p) =>
          p.kind === 'stroke' &&
          p.ellipses.length === 1 &&
          matchesHexRgb(p.style, PALETTE.dangerCoral),
      );
      const crisisInkStrokes = rec.paints.filter(
        (p) =>
          p.kind === 'stroke' &&
          p.ellipses.length === 1 &&
          p.lineDash.length > 0 &&
          matchesHexRgb(p.style, PALETTE.inkDeep),
      );

      expect(corrodeStroke, `size=${size}: corrode plinth arc present`).toBeDefined();
      expect(emberRimStroke, `size=${size}: ember plinth rim arc present`).toBeDefined();
      expect(crisisStrokes, `size=${size}: 2 lowHpCrisis coral arcs present`).toHaveLength(2);
      expect(crisisInkStrokes, `size=${size}: 2 lowHpCrisis ink backing arcs present`).toHaveLength(2);

      const ce = corrodeStroke!.ellipses[0]!;
      const ee = emberRimStroke!.ellipses[0]!;
      const le = crisisStrokes[0]!.ellipses[0]!;

      // Radial axis separation & exact minimum Euclidean distance across shared angles:
      // corrode tucks strictly inside emberRim (>= 3.2px) and lowHpCrisis (>= 6.0px)
      const dRxCrisis = Math.abs(le.rx - ce.rx);
      const dRyCrisis = Math.abs(le.ry - ce.ry);
      expect(dRxCrisis, `size=${size}: corrode-vs-crisis dRx >= 3.2px (got ${dRxCrisis.toFixed(2)})`).toBeGreaterThanOrEqual(3.2);
      expect(dRyCrisis, `size=${size}: corrode-vs-crisis dRy >= 3.2px (got ${dRyCrisis.toFixed(2)})`).toBeGreaterThanOrEqual(3.2);

      const dRxEmber = Math.abs(ee.rx - ce.rx);
      const dRyEmber = Math.abs(ee.ry - ce.ry);
      expect(dRxEmber, `size=${size}: corrode-vs-emberRim dRx >= 3.2px (got ${dRxEmber.toFixed(2)})`).toBeGreaterThanOrEqual(3.2);
      expect(dRyEmber, `size=${size}: corrode-vs-emberRim dRy >= 3.2px (got ${dRyEmber.toFixed(2)})`).toBeGreaterThanOrEqual(3.2);

      const minArcGap = (
        a: { readonly rx: number; readonly ry: number; readonly start: number; readonly end: number },
        targets: ReadonlyArray<{ readonly rx: number; readonly ry: number; readonly start: number; readonly end: number }>,
      ): number => {
        let minDist = Number.POSITIVE_INFINITY;
        const samples = 180;
        for (let i = 0; i <= samples; i += 1) {
          const a1 = a.start + ((a.end - a.start) * i) / samples;
          const x1 = a.rx * Math.cos(a1);
          const y1 = a.ry * Math.sin(a1);
          for (const arc of targets) {
            for (let j = 0; j <= samples; j += 1) {
              const a2 = arc.start + ((arc.end - arc.start) * j) / samples;
              const x2 = arc.rx * Math.cos(a2);
              const y2 = arc.ry * Math.sin(a2);
              const dist = Math.hypot(x1 - x2, y1 - y2);
              if (dist < minDist) minDist = dist;
            }
          }
        }
        return minDist;
      };

      const minCrisisDist = minArcGap(
        ce,
        crisisStrokes.map((cs) => cs.ellipses[0]!),
      );
      expect(
        minCrisisDist,
        `size=${size}: minimum Euclidean gap between corrode & lowHpCrisis rings (${minCrisisDist.toFixed(2)}px) must be >= 6.0px`,
      ).toBeGreaterThanOrEqual(6.0);

      const minEmberDist = minArcGap(ce, [ee]);
      expect(
        minEmberDist,
        `size=${size}: minimum Euclidean gap between corrode & emberRim rings (${minEmberDist.toFixed(2)}px) must be >= 3.2px`,
      ).toBeGreaterThanOrEqual(3.2);

      // Every corrode, emberRim & lowHpCrisis plinth stroke bottom edge must stay strictly <= 379.5 (clears pillY=384)
      for (const p of [corrodeStroke!, emberRimStroke!, ...crisisStrokes, ...crisisInkStrokes]) {
        const e = p.ellipses[0]!;
        const bottomEdge = e.y + e.ry + p.lineWidth * 0.5;
        expect(
          bottomEdge,
          `size=${size} style=${p.style}: bottomEdge=${bottomEdge.toFixed(2)} must stay <= 379.5`,
        ).toBeLessThanOrEqual(379.5);
      }
    }
  });
});

// =============================================================================
// 4. Hard Redline Hygiene & Minimal Mock Safety
// =============================================================================

describe('R69-B7T Redlines: zero forbidden patterns, balanced state, and minimal Canvas2D mock safety', () => {
  it('maintains static redline hygiene across all modified render helpers', () => {
    const vfxSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/render/vfx.ts'), 'utf8');
    const auraSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/render/statusAura.ts'), 'utf8');

    const vfxBody = extractBalancedMethodBody(vfxSrc, 'private drawCallout(');
    expect(vfxBody).not.toBeNull();
    expect(vfxBody!).not.toMatch(/:\s*any\b|\bas\s+any\b/);
    expect(vfxBody!).not.toContain('@ts-ignore');
    expect(vfxBody!).not.toContain('Math.random');
    expect(vfxBody!).not.toContain('shadowBlur');
    expect(vfxBody!).not.toMatch(/#(?:fff|ffffff|000|000000)\b/i);
    expect(vfxBody!).not.toMatch(/=>/);
    expect(vfxBody!).not.toMatch(/\bfunction\s*\(/);

    for (const sig of [
      'function drawEmberPlinthHalo(',
      'function drawCorrodePlinthArc(',
      'function drawLowHpCrisisUnderlay(',
      'function drawShieldBarrierUnderlay(',
      'function drawCorrodeMiasmaAndDrops(',
      'function drawFlameTongue(',
      'function drawEmberFlamesAndCinders(',
    ] as const) {
      const body = extractBalancedMethodBody(auraSrc, sig);
      expect(body, `expected body for ${sig}`).not.toBeNull();
      expect(body!).not.toMatch(/:\s*any\b|\bas\s+any\b/);
      expect(body!).not.toContain('@ts-ignore');
      expect(body!).not.toContain('Math.random');
      expect(body!).not.toContain('shadowBlur');
      expect(body!).not.toContain('withAlpha(');
      expect(body!).not.toMatch(/#(?:fff|ffffff|000|000000)\b/i);
      expect(body!).not.toMatch(/=>/);
      expect(body!).not.toMatch(/\bfunction\s*\(/);
      expect(body!).not.toMatch(/setLineDash\s*\(\s*\[/);
    }
  });

  it('survives minimal Canvas2D mocks (no ellipse/setLineDash/quadraticCurveTo) and restores caller globalAlpha', () => {
    const rec = createAuraRecorder({
      initialAlpha: 0.65,
      restoreAlpha: false,
      omitEllipse: true,
      omitSetLineDash: true,
      omitQuadraticCurveTo: true,
    });
    expect(() =>
      drawUnitStatusAuras(
        rec.ctx,
        makeAuraInput({
          size: 84,
          isFront: false,
          y: 334,
          hp: 18,
          maxHp: 100,
          shield: 20,
          clanTelemetry: { ...ZERO_TELEMETRY, corrodeStacks: 3, emberStacks: 3 },
          reducedMotion: true,
        }),
      ),
    ).not.toThrow();
    assertCleanAuraRecorder(rec, 'minimal-calm-back-row', 0.65);
    expect(rec.paints.length).toBeGreaterThan(15);
  });
});
