import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { BATTLE_STAGE_SLOTS, VIEWPORT, type Point2D } from '../src/render/coords';
import { ELEMENT_COLORS, hexToRgb, PALETTE, type ElementId } from '../src/render/palette';
import { drawUnitStatusAuras, type UnitStatusAuraInput } from '../src/render/statusAura';
import { BattleVfxDirector } from '../src/render/vfx';
import type {
  BattleEventKind,
  BattleEventView,
  StatusEffectView,
  UnitClanTelemetryView,
} from '../src/ui/viewModel';

interface StrokeSegment {
  readonly x0: number;
  readonly y0: number;
  readonly x1: number;
  readonly y1: number;
}

interface RecordedArc {
  readonly worldX: number;
  readonly worldY: number;
  readonly worldRadius: number;
  readonly startAngle: number;
  readonly endAngle: number;
}

interface PaintOpRecord {
  readonly seq: number;
  readonly op: 'fill' | 'stroke' | 'fillRect' | 'strokeRect';
  readonly style: string;
  readonly globalAlpha: number;
  readonly effectiveAlpha: number;
  readonly lineWidth: number;
  readonly lineDash: readonly number[];
  readonly vertices: readonly Point2D[];
  readonly segments: readonly StrokeSegment[];
  readonly arcs: readonly RecordedArc[];
  readonly closed: boolean;
}

interface RecordedTextDraw {
  readonly seq: number;
  readonly op: 'fillText' | 'strokeText';
  readonly text: string;
  readonly originX: number;
  readonly originY: number;
  readonly font: string;
  readonly fontSize: number;
  readonly fontWeight: number;
  readonly fillStyle: string;
  readonly strokeStyle: string;
  readonly lineWidth: number;
  readonly globalAlpha: number;
}

interface CalloutPillBox {
  readonly text: string;
  readonly minX: number;
  readonly maxX: number;
  readonly minY: number;
  readonly maxY: number;
}

interface TestRecorder {
  readonly ctx: CanvasRenderingContext2D;
  readonly paints: PaintOpRecord[];
  readonly fills: PaintOpRecord[];
  readonly strokes: PaintOpRecord[];
  readonly texts: RecordedTextDraw[];
  readonly fillTexts: RecordedTextDraw[];
  readonly strokeTexts: RecordedTextDraw[];
  readonly pillBoxes: CalloutPillBox[];
  readonly nonFiniteCalls: string[];
  readonly domainViolations: string[];
  readonly shadowBlurViolations: number[];
  readonly saveCount: () => number;
  readonly saveDepth: () => number;
  readonly quadratics: () => number;
}

interface InternalParticle {
  active: boolean;
  kind: string;
  x: number;
  y: number;
  vx: number;
  vy: number;
  size: number;
  ageMs: number;
  durationMs: number;
}

interface InternalStageEffect {
  kind: string;
  ageMs: number;
  durationMs: number;
  x: number;
  y: number;
  scale: number;
  isHeavy: boolean;
  isBackRow?: boolean;
}

interface InternalCallout {
  text: string;
  x: number;
  y: number;
  ageMs: number;
  durationMs: number;
  fontSize: number;
  tier: 'major' | 'minor';
}

interface DirectorInternals {
  stageEffects: InternalStageEffect[];
  particles: InternalParticle[];
  callouts: InternalCallout[];
  drawCalmElementalHitTick: (
    ctx: CanvasRenderingContext2D,
    element: unknown,
    scale: number,
    backRow: boolean,
    t: number,
    alpha: number,
  ) => void;
  drawSwapTrajectoryRibbon: (
    ctx: CanvasRenderingContext2D,
    auxX: number,
    auxY: number,
    sourceX: number,
    sourceY: number,
    dx: number,
    dy: number,
    dist: number,
    t: number,
    alpha: number,
    element: unknown,
    rm: boolean,
    rs: boolean,
  ) => void;
}

const ALL_ELEMENTS: readonly ElementId[] = ['metal', 'wood', 'water', 'fire', 'earth'];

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

function getInternals(dir: BattleVfxDirector): DirectorInternals {
  return dir as unknown as DirectorInternals;
}

function makeEvent(
  overrides: Partial<BattleEventView> & { readonly id: string; readonly kind: BattleEventKind },
): BattleEventView {
  return {
    id: overrides.id,
    kind: overrides.kind,
    sourceId: overrides.sourceId !== undefined ? overrides.sourceId : 'ally_1',
    targetId: overrides.targetId !== undefined ? overrides.targetId : 'foe_1',
    value: overrides.value !== undefined ? overrides.value : 12,
    effectiveness: overrides.effectiveness !== undefined ? overrides.effectiveness : 'neutral',
    label: overrides.label !== undefined ? overrides.label : '',
  };
}

function makeStatus(id: string, stacks = 1): StatusEffectView {
  return {
    id,
    shortLabel: id,
    stacks,
    duration: 2,
    tone: id === 'corrode' || id === 'seal' || id === 'echo' || id === 'ember' ? id : 'debuff',
  };
}

function parseColorAlpha(style: string): number {
  const m = /rgba\(\s*\d+\s*,\s*\d+\s*,\s*\d+\s*,\s*([0-9.]+)\s*\)/i.exec(style);
  return m?.[1] !== undefined ? Number(m[1]) : 1;
}

function matchesHexRgb(style: string, hex: string): boolean {
  const s = style.trim().toLowerCase().replace(/\s+/g, '');
  if (s === hex.trim().toLowerCase()) {
    return true;
  }
  const { r, g, b } = hexToRgb(hex);
  const m = /^rgba?\((\d+),(\d+),(\d+)/.exec(s);
  return m !== null && Number(m[1]) === r && Number(m[2]) === g && Number(m[3]) === b;
}

function isPureWhite(style: string): boolean {
  const s = style.trim().toLowerCase().replace(/\s+/g, '');
  if (s === '#fff' || s === '#ffffff' || s === 'white') return true;
  return matchesHexRgb(style, '#FFFFFF');
}

function parseFontMetrics(font: string): { readonly weight: number; readonly size: number } {
  const m = /(\d+)\s+(\d+(?:\.\d+)?)px/.exec(font);
  if (m?.[1] !== undefined && m[2] !== undefined) {
    return { weight: Number.parseInt(m[1], 10), size: Number.parseFloat(m[2]) };
  }
  const sizeOnly = /(\d+(?:\.\d+)?)px/.exec(font);
  return {
    weight: 400,
    size: sizeOnly?.[1] !== undefined ? Number.parseFloat(sizeOnly[1]) : 0,
  };
}

function measureRealisticTextWidth(text: string, fontSize: number): number {
  let units = 0;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code === 0x20) units += 0.3;
    else if (code > 0x2e7f) units += 1.0;
    else units += 0.62;
  }
  return units * fontSize;
}

function createRecorder(): TestRecorder {
  let fillStyle: string = PALETTE.inkDeep;
  let strokeStyle: string = PALETTE.inkDeep;
  let font = '400 12px sans-serif';
  let globalAlpha = 1;
  let lineWidth = 1;
  let lineCap = 'butt';
  let lineJoin = 'miter';
  let miterLimit = 10;
  let lineDashOffset = 0;
  let lineDash: number[] = [];
  let shadowBlur = 0;
  let mat = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };

  const stack: Array<{
    fillStyle: string;
    strokeStyle: string;
    font: string;
    globalAlpha: number;
    lineWidth: number;
    lineCap: string;
    lineJoin: string;
    miterLimit: number;
    lineDashOffset: number;
    lineDash: number[];
    mat: typeof mat;
  }> = [];

  let saves = 0;
  let depth = 0;
  let seq = 0;
  let quadraticsCount = 0;

  let curVertices: Point2D[] = [];
  let curSegments: StrokeSegment[] = [];
  let curArcs: RecordedArc[] = [];
  let curClosed = false;
  let penX = 0;
  let penY = 0;
  let subStartX = 0;
  let subStartY = 0;
  let hasPen = false;
  let pendingPillBounds: { minX: number; maxX: number; minY: number; maxY: number } | null = null;

  const paints: PaintOpRecord[] = [];
  const fills: PaintOpRecord[] = [];
  const strokes: PaintOpRecord[] = [];
  const texts: RecordedTextDraw[] = [];
  const fillTexts: RecordedTextDraw[] = [];
  const strokeTexts: RecordedTextDraw[] = [];
  const pillBoxes: CalloutPillBox[] = [];
  const nonFiniteCalls: string[] = [];
  const domainViolations: string[] = [];
  const shadowBlurViolations: number[] = [];

  const toWorld = (x: number, y: number): Point2D => ({
    x: mat.a * x + mat.c * y + mat.e,
    y: mat.b * x + mat.d * y + mat.f,
  });

  const checkFinite = (label: string, vals: readonly number[]): void => {
    for (let i = 0; i < vals.length; i += 1) {
      const v = vals[i];
      if (v === undefined || !Number.isFinite(v)) {
        nonFiniteCalls.push(`${label}[${i}]=${String(v)}`);
      }
    }
  };

  const pushPaint = (op: PaintOpRecord['op'], style: string): void => {
    seq += 1;
    const rec: PaintOpRecord = {
      seq,
      op,
      style,
      globalAlpha,
      effectiveAlpha: globalAlpha * parseColorAlpha(style),
      lineWidth,
      lineDash: lineDash.slice(),
      vertices: curVertices.slice(),
      segments: curSegments.slice(),
      arcs: curArcs.slice(),
      closed: curClosed,
    };
    paints.push(rec);
    if (op === 'fill' || op === 'fillRect') fills.push(rec);
    else strokes.push(rec);
  };

  const ctx = {
    get fillStyle(): string {
      return fillStyle;
    },
    set fillStyle(v: string) {
      fillStyle = String(v);
    },
    get strokeStyle(): string {
      return strokeStyle;
    },
    set strokeStyle(v: string) {
      strokeStyle = String(v);
    },
    get font(): string {
      return font;
    },
    set font(v: string) {
      font = String(v);
    },
    get globalAlpha(): number {
      return globalAlpha;
    },
    set globalAlpha(v: number) {
      checkFinite('globalAlpha', [v]);
      if (v < 0 || v > 1) domainViolations.push(`globalAlpha:${v}`);
      globalAlpha = v;
    },
    get lineWidth(): number {
      return lineWidth;
    },
    set lineWidth(v: number) {
      checkFinite('lineWidth', [v]);
      if (v <= 0) domainViolations.push(`lineWidth:${v}`);
      lineWidth = v;
    },
    get lineCap(): string {
      return lineCap;
    },
    set lineCap(v: string) {
      lineCap = v;
    },
    get lineJoin(): string {
      return lineJoin;
    },
    set lineJoin(v: string) {
      lineJoin = v;
    },
    get miterLimit(): number {
      return miterLimit;
    },
    set miterLimit(v: number) {
      checkFinite('miterLimit', [v]);
      miterLimit = v;
    },
    get lineDashOffset(): number {
      return lineDashOffset;
    },
    set lineDashOffset(v: number) {
      checkFinite('lineDashOffset', [v]);
      lineDashOffset = v;
    },
    get shadowBlur(): number {
      return shadowBlur;
    },
    set shadowBlur(v: number) {
      checkFinite('shadowBlur', [v]);
      shadowBlur = v;
      if (v > 0) shadowBlurViolations.push(v);
    },
    textAlign: 'center',
    textBaseline: 'middle',
    save(): void {
      saves += 1;
      depth += 1;
      stack.push({
        fillStyle,
        strokeStyle,
        font,
        globalAlpha,
        lineWidth,
        lineCap,
        lineJoin,
        miterLimit,
        lineDashOffset,
        lineDash: lineDash.slice(),
        mat: { ...mat },
      });
    },
    restore(): void {
      depth -= 1;
      const top = stack.pop();
      if (top !== undefined) {
        fillStyle = top.fillStyle;
        strokeStyle = top.strokeStyle;
        font = top.font;
        globalAlpha = top.globalAlpha;
        lineWidth = top.lineWidth;
        lineCap = top.lineCap;
        lineJoin = top.lineJoin;
        miterLimit = top.miterLimit;
        lineDashOffset = top.lineDashOffset;
        lineDash = top.lineDash;
        mat = top.mat;
      }
      if (depth === 0) {
        pendingPillBounds = null;
      }
    },
    translate(x: number, y: number): void {
      checkFinite('translate', [x, y]);
      mat = {
        ...mat,
        e: mat.a * x + mat.c * y + mat.e,
        f: mat.b * x + mat.d * y + mat.f,
      };
    },
    scale(sx: number, sy: number): void {
      checkFinite('scale', [sx, sy]);
      mat = {
        a: mat.a * sx,
        b: mat.b * sx,
        c: mat.c * sy,
        d: mat.d * sy,
        e: mat.e,
        f: mat.f,
      };
    },
    rotate(rad: number): void {
      checkFinite('rotate', [rad]);
      const c = Math.cos(rad);
      const s = Math.sin(rad);
      mat = {
        a: mat.a * c + mat.c * s,
        b: mat.b * c + mat.d * s,
        c: mat.c * c - mat.a * s,
        d: mat.d * c - mat.b * s,
        e: mat.e,
        f: mat.f,
      };
    },
    beginPath(): void {
      curVertices = [];
      curSegments = [];
      curArcs = [];
      curClosed = false;
      hasPen = false;
    },
    closePath(): void {
      curClosed = true;
      if (hasPen && (penX !== subStartX || penY !== subStartY)) {
        curSegments.push({ x0: penX, y0: penY, x1: subStartX, y1: subStartY });
        penX = subStartX;
        penY = subStartY;
      }
    },
    moveTo(x: number, y: number): void {
      checkFinite('moveTo', [x, y]);
      const w = toWorld(x, y);
      curVertices.push(w);
      penX = w.x;
      penY = w.y;
      subStartX = w.x;
      subStartY = w.y;
      hasPen = true;
    },
    lineTo(x: number, y: number): void {
      checkFinite('lineTo', [x, y]);
      const w = toWorld(x, y);
      curVertices.push(w);
      if (hasPen) {
        curSegments.push({ x0: penX, y0: penY, x1: w.x, y1: w.y });
      }
      penX = w.x;
      penY = w.y;
      hasPen = true;
    },
    quadraticCurveTo(cpx: number, cpy: number, x: number, y: number): void {
      checkFinite('quadraticCurveTo', [cpx, cpy, x, y]);
      quadraticsCount += 1;
      const w = toWorld(x, y);
      curVertices.push(w);
      if (hasPen) {
        curSegments.push({ x0: penX, y0: penY, x1: w.x, y1: w.y });
      }
      penX = w.x;
      penY = w.y;
      hasPen = true;
    },
    arc(x: number, y: number, r: number, sa: number, ea: number): void {
      checkFinite('arc', [x, y, r, sa, ea]);
      if (r < 0) domainViolations.push(`arc:${r}`);
      const c = toWorld(x, y);
      const sx = Math.hypot(mat.a, mat.b);
      curArcs.push({
        worldX: c.x,
        worldY: c.y,
        worldRadius: r * sx,
        startAngle: sa,
        endAngle: ea,
      });
    },
    ellipse(x: number, y: number, rx: number, ry: number, rot: number, sa: number, ea: number): void {
      checkFinite('ellipse', [x, y, rx, ry, rot, sa, ea]);
      if (rx < 0 || ry < 0) domainViolations.push(`ellipse:${rx},${ry}`);
    },
    setLineDash(segs: readonly number[]): void {
      checkFinite('setLineDash', segs);
      lineDash = segs.slice();
    },
    getLineDash(): number[] {
      return lineDash.slice();
    },
    fill(): void {
      pushPaint('fill', fillStyle);
      if (curVertices.length === 8) {
        let minX = Number.POSITIVE_INFINITY;
        let maxX = Number.NEGATIVE_INFINITY;
        let minY = Number.POSITIVE_INFINITY;
        let maxY = Number.NEGATIVE_INFINITY;
        for (const v of curVertices) {
          if (v.x < minX) minX = v.x;
          if (v.x > maxX) maxX = v.x;
          if (v.y < minY) minY = v.y;
          if (v.y > maxY) maxY = v.y;
        }
        pendingPillBounds = { minX, maxX, minY, maxY };
      }
    },
    stroke(): void {
      pushPaint('stroke', strokeStyle);
      if (curVertices.length === 8 && pendingPillBounds !== null) {
        const sx = Math.hypot(mat.a, mat.b);
        const sy = Math.hypot(mat.c, mat.d);
        const padX = lineWidth * 0.5 * sx;
        const padY = lineWidth * 0.5 * sy;
        pendingPillBounds = {
          minX: pendingPillBounds.minX - padX,
          maxX: pendingPillBounds.maxX + padX,
          minY: pendingPillBounds.minY - padY,
          maxY: pendingPillBounds.maxY + padY,
        };
      }
    },
    fillRect(x: number, y: number, w: number, h: number): void {
      checkFinite('fillRect', [x, y, w, h]);
      pushPaint('fillRect', fillStyle);
    },
    strokeRect(x: number, y: number, w: number, h: number): void {
      checkFinite('strokeRect', [x, y, w, h]);
      pushPaint('strokeRect', strokeStyle);
    },
    measureText(text: string): { readonly width: number } {
      const { size } = parseFontMetrics(font);
      return { width: measureRealisticTextWidth(text, Math.max(VIEWPORT.minFontPx, size)) };
    },
    strokeText(text: string, x: number, y: number, maxWidth?: number): void {
      checkFinite('strokeText', maxWidth !== undefined ? [x, y, maxWidth] : [x, y]);
      seq += 1;
      const { weight, size } = parseFontMetrics(font);
      const rec: RecordedTextDraw = {
        seq,
        op: 'strokeText',
        text,
        originX: mat.e,
        originY: mat.f,
        font,
        fontSize: size,
        fontWeight: weight,
        fillStyle,
        strokeStyle,
        lineWidth,
        globalAlpha,
      };
      texts.push(rec);
      strokeTexts.push(rec);
    },
    fillText(text: string, x: number, y: number, maxWidth?: number): void {
      checkFinite('fillText', maxWidth !== undefined ? [x, y, maxWidth] : [x, y]);
      seq += 1;
      const { weight, size } = parseFontMetrics(font);
      const rec: RecordedTextDraw = {
        seq,
        op: 'fillText',
        text,
        originX: mat.e,
        originY: mat.f,
        font,
        fontSize: size,
        fontWeight: weight,
        fillStyle,
        strokeStyle,
        lineWidth,
        globalAlpha,
      };
      texts.push(rec);
      fillTexts.push(rec);
      if (pendingPillBounds !== null) {
        pillBoxes.push({ text, ...pendingPillBounds });
        pendingPillBounds = null;
      }
    },
    createLinearGradient(): { addColorStop(): void } {
      return { addColorStop(): void {} };
    },
    createRadialGradient(): { addColorStop(): void } {
      return { addColorStop(): void {} };
    },
  } as unknown as CanvasRenderingContext2D;

  return {
    ctx,
    paints,
    fills,
    strokes,
    texts,
    fillTexts,
    strokeTexts,
    pillBoxes,
    nonFiniteCalls,
    domainViolations,
    shadowBlurViolations,
    saveCount: () => saves,
    saveDepth: () => depth,
    quadratics: () => quadraticsCount,
  };
}

function assertCleanCanvas(rec: TestRecorder, label: string): void {
  expect(rec.nonFiniteCalls, `${label}: zero non-finite Canvas2D calls`).toEqual([]);
  expect(rec.domainViolations, `${label}: zero Canvas2D domain violations`).toEqual([]);
  expect(rec.shadowBlurViolations, `${label}: zero shadowBlur`).toEqual([]);
  expect(rec.saveDepth(), `${label}: balanced save/restore`).toBe(0);
  for (const p of rec.paints) {
    expect(isPureWhite(p.style), `${label}: zero #FFFFFF (${p.style})`).toBe(false);
  }
  for (const t of rec.texts) {
    expect(t.fontSize, `${label}: font >= 12px`).toBeGreaterThanOrEqual(VIEWPORT.minFontPx);
    expect(isPureWhite(t.fillStyle), `${label}: text fill zero #FFFFFF`).toBe(false);
  }
}

function rectsOverlap(
  a: { readonly minX: number; readonly maxX: number; readonly minY: number; readonly maxY: number },
  b: { readonly minX: number; readonly maxX: number; readonly minY: number; readonly maxY: number },
  eps = 0.05,
): boolean {
  return (
    a.maxX > b.minX + eps &&
    a.minX < b.maxX - eps &&
    a.maxY > b.minY + eps &&
    a.minY < b.maxY - eps
  );
}

function makeAllEightAuraInput(overrides: Partial<UnitStatusAuraInput> = {}): UnitStatusAuraInput {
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
    shield: overrides.shield ?? 40,
    maxHp: overrides.maxHp ?? 100,
    weakness: overrides.weakness ?? 3,
    clanTelemetry: overrides.clanTelemetry ?? {
      ...ZERO_TELEMETRY,
      corrodeStacks: 3,
      corrodeDefShred: 4,
      corrodeEotDamage: 9,
      sealStacks: 4,
      sealSlow: 2,
      echoStacks: 2,
      pendingEcho: 12,
      emberStacks: 3,
      emberBonusPct: 24,
    },
    statuses: overrides.statuses ?? [makeStatus('vulnerable', 2), makeStatus('charge_lock', 1)],
    animTimeSec: overrides.animTimeSec ?? 0.5,
    reducedMotion: overrides.reducedMotion ?? false,
    reducedStimulus: overrides.reducedStimulus,
    layer: overrides.layer,
  };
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
  let openBrace = -1;
  while (i < src.length) {
    if (src[i] === '{') {
      openBrace = i;
      break;
    }
    i += 1;
  }
  if (openBrace < 0) return null;
  let depth = 0;
  for (let j = openBrace; j < src.length; j += 1) {
    const ch = src[j];
    if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) {
        return src.slice(openBrace, j + 1);
      }
    }
  }
  return null;
}

describe('R20 Readability & Audit VFX/StatusAura Fixes (F1, F2, F3, F4)', () => {
  describe('F1 [P1][R65-2] Prototype-key & unknown element guards in drawCalmElementalHitTick & drawSwapTrajectoryRibbon', () => {
    const INVALID_ELEMENTS: readonly unknown[] = [
      'void',
      'constructor',
      'toString',
      '__proto__',
      'valueOf',
      'hasOwnProperty',
      '',
      null,
      undefined,
      42,
      {},
    ];

    it('bails before ctx.save() in drawCalmElementalHitTick on prototype keys, unknown strings, and non-strings while keeping all 5 elements unchanged', () => {
      const dir = new BattleVfxDirector({ reducedMotion: true, maxParticles: 0 });
      const internals = getInternals(dir);

      for (const bad of INVALID_ELEMENTS) {
        const rec = createRecorder();
        expect(() =>
          internals.drawCalmElementalHitTick(rec.ctx, bad, 1, false, 0.25, 0.9),
        ).not.toThrow();
        assertCleanCanvas(rec, `drawCalmElementalHitTick(${String(bad)})`);
        expect(rec.saveCount(), `invalid element ${String(bad)} must bail before ctx.save()`).toBe(0);
        expect(rec.paints.length, `invalid element ${String(bad)} emits 0 paints`).toBe(0);
      }

      for (const el of ALL_ELEMENTS) {
        const rec = createRecorder();
        internals.drawCalmElementalHitTick(rec.ctx, el, 1, false, 0.25, 0.9);
        assertCleanCanvas(rec, `drawCalmElementalHitTick(${el})`);
        expect(rec.saveCount()).toBe(1);
        expect(rec.strokes.length).toBe(1);
        expect(rec.fills.length).toBe(0);
        expect(matchesHexRgb(rec.strokes[0]!.style, ELEMENT_COLORS[el])).toBe(true);
      }
    });

    it('guards element in drawSwapTrajectoryRibbon with amberBright fallback on invalid/prototype keys across full, reducedMotion, and reducedStimulus modes', () => {
      const dir = new BattleVfxDirector({ maxParticles: 0 });
      const internals = getInternals(dir);
      const from = BATTLE_STAGE_SLOTS.allyBackSlots[0];
      const to = BATTLE_STAGE_SLOTS.allyFront;
      const dx = to.x - from.x;
      const dy = to.y - from.y;
      const dist = Math.hypot(dx, dy);

      const modes = [
        { label: 'full', rm: false, rs: false },
        { label: 'reducedMotion', rm: true, rs: false },
        { label: 'reducedStimulus', rm: false, rs: true },
      ] as const;

      for (const mode of modes) {
        const baseline = createRecorder();
        internals.drawSwapTrajectoryRibbon(
          baseline.ctx,
          from.x,
          from.y,
          to.x,
          to.y,
          dx,
          dy,
          dist,
          0.45,
          0.85,
          null,
          mode.rm,
          mode.rs,
        );
        assertCleanCanvas(baseline, `swapRibbon null ${mode.label}`);
        expect(baseline.strokes.some((s) => matchesHexRgb(s.style, PALETTE.amberBright))).toBe(true);

        for (const bad of INVALID_ELEMENTS) {
          const rec = createRecorder();
          expect(() =>
            internals.drawSwapTrajectoryRibbon(
              rec.ctx,
              from.x,
              from.y,
              to.x,
              to.y,
              dx,
              dy,
              dist,
              0.45,
              0.85,
              bad,
              mode.rm,
              mode.rs,
            ),
          ).not.toThrow();
          assertCleanCanvas(rec, `swapRibbon(${String(bad)}) ${mode.label}`);
          expect(rec.strokes.length).toBe(baseline.strokes.length);
          expect(
            rec.strokes.some((s) => matchesHexRgb(s.style, PALETTE.amberBright)),
            `swapRibbon(${String(bad)}) ${mode.label} falls back cleanly to PALETTE.amberBright`,
          ).toBe(true);
        }

        for (const el of ALL_ELEMENTS) {
          const rec = createRecorder();
          internals.drawSwapTrajectoryRibbon(
            rec.ctx,
            from.x,
            from.y,
            to.x,
            to.y,
            dx,
            dy,
            dist,
            0.45,
            0.85,
            el,
            mode.rm,
            mode.rs,
          );
          assertCleanCanvas(rec, `swapRibbon(${el}) ${mode.label}`);
          expect(
            rec.strokes.some((s) => matchesHexRgb(s.style, ELEMENT_COLORS[el])),
            `swapRibbon(${el}) ${mode.label} keeps ELEMENT_COLORS.${el}`,
          ).toBe(true);
          if (el === 'metal') {
            expect(rec.quadratics(), 'metal swap ribbon keeps 0 quadratics').toBe(0);
          }
        }
      }
    });
  });

  describe('F2 [P1] allyBackSlots[1] corrode_tick droplet/burst occlusion & 蚀 -5 callout lane', () => {
    it('scales back-row corrode_tick ink_drop spread, vertical jitter, droplet size by 0.74 and biases droplets lower to clear back-row creature face', () => {
      const backDir = new BattleVfxDirector({ maxParticles: 80 });
      const frontDir = new BattleVfxDirector({ maxParticles: 80 });
      const backPos = BATTLE_STAGE_SLOTS.allyBackSlots[1]; // (256, 318)
      const frontPos = BATTLE_STAGE_SLOTS.allyFront; // (430, 312)

      backDir.trigger(
        makeEvent({ id: 'r20_cor_back', kind: 'corrode_tick', sourceId: null, targetId: 'ally_b1', value: 5, label: '蚀 -5' }),
        { targetPos: backPos },
      );
      frontDir.trigger(
        makeEvent({ id: 'r20_cor_back', kind: 'corrode_tick', sourceId: null, targetId: 'ally_f0', value: 5, label: '蚀 -5' }),
        { targetPos: frontPos },
      );

      const backDrops = getInternals(backDir).particles.filter((p) => p.active && p.kind === 'ink_drop');
      const frontDrops = getInternals(frontDir).particles.filter((p) => p.active && p.kind === 'ink_drop');
      expect(backDrops).toHaveLength(9);
      expect(frontDrops).toHaveLength(9);

      const backSpanX = Math.max(...backDrops.map((p) => p.x)) - Math.min(...backDrops.map((p) => p.x));
      const frontSpanX = Math.max(...frontDrops.map((p) => p.x)) - Math.min(...frontDrops.map((p) => p.x));
      expect(backSpanX, 'back-row droplet horizontal spread scaled by ~0.74').toBeLessThan(frontSpanX * 0.8);
      for (const p of backDrops) {
        expect(Math.abs(p.x - backPos.x), 'back-row droplet stays tight on 84px silhouette').toBeLessThanOrEqual(30);
        expect(p.size, 'back-row droplet size scaled by 0.74 (<= 7.2 * 0.74)').toBeLessThanOrEqual(7.2 * 0.74 + 0.01);
        expect(p.size, 'back-row droplet remains visible (>= 3.0px)').toBeGreaterThanOrEqual(3.0);
        // Biased lower at targetPos.y - 6 with vertical jitter +/- 14 * 0.74 = +/- 10.36 -> clears upper head/face
        expect(p.y, 'back-row droplet clears creature upper head/face').toBeGreaterThanOrEqual(backPos.y - 16.5);
      }

      const backMeanRelY = backDrops.reduce((acc, p) => acc + (p.y - backPos.y), 0) / backDrops.length;
      const frontMeanRelY = frontDrops.reduce((acc, p) => acc + (p.y - frontPos.y), 0) / frontDrops.length;
      expect(backMeanRelY, 'back-row droplet vertical bias is lower than front-row (-6 vs -16)').toBeGreaterThan(
        frontMeanRelY + 6,
      );

      const backMeanSize = backDrops.reduce((acc, p) => acc + p.size, 0) / backDrops.length;
      const frontMeanSize = frontDrops.reduce((acc, p) => acc + p.size, 0) / frontDrops.length;
      expect(backMeanSize).toBeCloseTo(frontMeanSize * 0.74, 3);
    });

    it('tightens back-row drawCorrodeBurst maxCorrodeR (30), inner crescent ratio (0.78), and arc widths (heavy 2.5/1.7, normal 1.9/1.3) while preserving front row and calm invariance', () => {
      const sampleBurst = (
        targetPos: Point2D,
        kind: 'corrode_tick' | 'weakness_add',
        rm: boolean,
        rs: boolean,
        ageFrac: number,
      ): TestRecorder => {
        const dir = new BattleVfxDirector({ reducedMotion: rm, reducedStimulus: rs, maxParticles: 0 });
        dir.trigger(
          makeEvent({
            id: `r20_burst_${kind}_${targetPos.x}_${rm}_${rs}`,
            kind,
            sourceId: null,
            targetId: 'u1',
            value: kind === 'corrode_tick' ? 5 : 1,
            label: kind === 'corrode_tick' ? '蚀 -5' : '蚀 +1',
          }),
          { targetPos },
        );
        const internals = getInternals(dir);
        internals.stageEffects = internals.stageEffects.filter((e) => e.kind === 'corrode_burst');
        expect(internals.stageEffects).toHaveLength(1);
        const eff = internals.stageEffects[0]!;
        eff.ageMs = eff.durationMs * ageFrac;
        const rec = createRecorder();
        dir.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
        assertCleanCanvas(rec, `corrode_burst(${kind}@${targetPos.x})`);
        return rec;
      };

      // Back-row heavy (corrode_tick) at allyBackSlots[1] and foeBackSlots[0]
      for (const backPos of [BATTLE_STAGE_SLOTS.allyBackSlots[1], BATTLE_STAGE_SLOTS.foeBackSlots[0]]) {
        const heavyRec = sampleBurst(backPos, 'corrode_tick', false, false, 0.72);
        expect(heavyRec.strokes).toHaveLength(3);
        expect(heavyRec.fills).toHaveLength(6);
        const outerArc = heavyRec.strokes[0]!.arcs[0]!;
        const innerArc = heavyRec.strokes[1]!.arcs[0]!;
        expect(outerArc.worldRadius, 'back-row maxCorrodeR tightened to <= 30').toBeLessThanOrEqual(30 + 1e-4);
        expect(innerArc.worldRadius / outerArc.worldRadius, 'back-row inner crescent ratio widened to 0.78').toBeCloseTo(
          0.78,
          3,
        );
        expect(heavyRec.strokes[0]!.lineWidth).toBeCloseTo(Math.max(1, 2.5 * (1 - 0.72 * 0.4)), 3);
        expect(heavyRec.strokes[1]!.lineWidth).toBeCloseTo(1.7, 3);

        // Back-row normal (weakness_add '蚀 +1')
        const normalRec = sampleBurst(backPos, 'weakness_add', false, false, 0.72);
        expect(normalRec.strokes).toHaveLength(3);
        expect(normalRec.fills).toHaveLength(4);
        const nOuter = normalRec.strokes[0]!.arcs[0]!;
        const nInner = normalRec.strokes[1]!.arcs[0]!;
        expect(nOuter.worldRadius).toBeLessThanOrEqual(30 + 1e-4);
        expect(nInner.worldRadius / nOuter.worldRadius).toBeCloseTo(0.78, 3);
        expect(normalRec.strokes[0]!.lineWidth).toBeCloseTo(Math.max(1, 1.9 * (1 - 0.72 * 0.4)), 3);
        expect(normalRec.strokes[1]!.lineWidth).toBeCloseTo(1.3, 3);
      }

      // Front-row heavy & normal remain completely unchanged (ratio 0.72, widths 3.2/2.1 and 2.2/1.5)
      const frontHeavy = sampleBurst(BATTLE_STAGE_SLOTS.foeFront, 'corrode_tick', false, false, 0.72);
      const fhOuter = frontHeavy.strokes[0]!.arcs[0]!;
      const fhInner = frontHeavy.strokes[1]!.arcs[0]!;
      expect(fhOuter.worldRadius).toBeGreaterThan(34);
      expect(fhOuter.worldRadius).toBeLessThanOrEqual(54 + 1e-4);
      expect(fhInner.worldRadius / fhOuter.worldRadius).toBeCloseTo(0.72, 3);
      expect(frontHeavy.strokes[0]!.lineWidth).toBeCloseTo(Math.max(1, 3.2 * (1 - 0.72 * 0.4)), 3);
      expect(frontHeavy.strokes[1]!.lineWidth).toBeCloseTo(2.1, 3);

      // Calm invariance on back row: stroke/fill counts preserved and geometry frozen between early & late
      for (const [rm, rs] of [
        [true, false],
        [false, true],
      ] as const) {
        const early = sampleBurst(BATTLE_STAGE_SLOTS.allyBackSlots[1], 'corrode_tick', rm, rs, 0.2);
        const late = sampleBurst(BATTLE_STAGE_SLOTS.allyBackSlots[1], 'corrode_tick', rm, rs, 0.72);
        expect(early.strokes).toHaveLength(2);
        expect(late.strokes).toHaveLength(2);
        expect(early.fills).toHaveLength(rm ? 0 : 6);
        expect(late.fills).toHaveLength(rm ? 0 : 6);
        expect(late.strokes[0]!.arcs[0]!.worldRadius).toBeCloseTo(early.strokes[0]!.arcs[0]!.worldRadius, 4);
        expect(late.strokes[1]!.arcs[0]!.worldRadius).toBeCloseTo(early.strokes[1]!.arcs[0]!.worldRadius, 4);
      }
    });

    it('places narrow callouts (蚀 -5 / 蚀 -12) at allyBackSlots[1] cleanly beside allyBack[1] without hitting allyFront or jumping high over allyBack[0]', () => {
      const protectedAllyRects = [
        { name: 'allyBack[0]', minX: 148, maxX: 244, minY: 174, maxY: 296 },
        { name: 'allyBack[1]', minX: 218, maxX: 298, minY: 270, maxY: 392 },
        { name: 'allyFront', minX: 368, maxX: 492, minY: 248, maxY: 376 },
        { name: 'whisperBar', minX: 0, maxX: 436, minY: 0, maxY: 90 },
        { name: 'bossHud', minX: 234, maxX: 946, minY: 96, maxY: 192 },
      ] as const;

      const configs = [
        { label: 'clarity-full', calloutClarity: true, reducedStimulus: false, bossHud: false, expectNearSlot: true },
        { label: 'clarity-rs', calloutClarity: true, reducedStimulus: true, bossHud: false, expectNearSlot: true },
        { label: 'clarity-boss-rs', calloutClarity: true, reducedStimulus: true, bossHud: true, expectNearSlot: true },
        { label: 'clarity-boss-full', calloutClarity: true, reducedStimulus: false, bossHud: true, expectNearSlot: false },
        { label: 'legacy-full', calloutClarity: false, reducedStimulus: false, bossHud: false, expectNearSlot: true },
      ] as const;

      for (const cfg of configs) {
        for (const val of [5, 12] as const) {
          for (let seedIdx = 0; seedIdx < 8; seedIdx += 1) {
            const dir = new BattleVfxDirector({
              calloutClarity: cfg.calloutClarity,
              reducedStimulus: cfg.reducedStimulus,
              maxParticles: 0,
            });
            dir.setBossHudActive(cfg.bossHud);
            dir.trigger(
              makeEvent({
                id: `r20_ab1_${cfg.label}_${val}_${seedIdx}`,
                kind: 'corrode_tick',
                sourceId: null,
                targetId: 'ally_b1',
                value: val,
                label: `蚀 -${val}`,
              }),
              { targetPos: BATTLE_STAGE_SLOTS.allyBackSlots[1] },
            );

            const internals = getInternals(dir);
            expect(internals.callouts).toHaveLength(1);
            const c = internals.callouts[0]!;
            if (cfg.expectNearSlot) {
              // Must sit right beside allyBack[1] (y ~ 248), NEVER jumping high over allyBack[0] (y ~ 156)!
              expect(
                c.y,
                `${cfg.label} 蚀 -${val} seed=${seedIdx}: must not jump high over allyBack[0] (got y=${c.y})`,
              ).toBeGreaterThanOrEqual(240);
              expect(
                c.x,
                `${cfg.label} 蚀 -${val} seed=${seedIdx}: stays anchored near allyBack[1] gap (got x=${c.x})`,
              ).toBeGreaterThanOrEqual(285);
              expect(
                c.x,
                `${cfg.label} 蚀 -${val} seed=${seedIdx}: does not drift across allyFront (got x=${c.x})`,
              ).toBeLessThanOrEqual(322);
            }

            for (const ageMs of [20, 67, 140, 360, 640]) {
              c.ageMs = ageMs;
              const rec = createRecorder();
              dir.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
              assertCleanCanvas(rec, `${cfg.label} 蚀 -${val} t=${ageMs}`);
              expect(rec.pillBoxes).toHaveLength(1);
              const box = rec.pillBoxes[0]!;
              for (const rect of protectedAllyRects) {
                if (rect.name === 'bossHud' && !cfg.bossHud) continue;
                expect(
                  rectsOverlap(box, rect),
                  `${cfg.label} 蚀 -${val} t=${ageMs} pill [${box.minX.toFixed(1)}..${box.maxX.toFixed(1)}, ${box.minY.toFixed(1)}..${box.maxY.toFixed(1)}] overlapped ${rect.name}`,
                ).toBe(false);
              }
            }
          }
        }
      }
    });
  });

  describe('F3 [P1] Minor status callout dark-stage contrast bed, semantic rim accents & smudge-free tail clipping', () => {
    it('deepens dark-abyss bed (>=0.80 effectiveAlpha) and adds semantic callout-color rim accents for 弱+1, 印+2, 鸣+1, 蚀+1 while locking 12px/500/2.0/0.56 text contract', () => {
      const cases = [
        { label: '弱+1', eventLabel: '', value: 1, expectedColor: PALETTE.weaknessViolet },
        { label: '印+2', eventLabel: '印 +2', value: 2, expectedColor: PALETTE.amberBright },
        { label: '鸣+1', eventLabel: '鸣 +1', value: 1, expectedColor: PALETTE.clanEcho },
        { label: '蚀+1', eventLabel: '蚀 +1', value: 1, expectedColor: PALETTE.clanCorrode },
      ] as const;

      for (const sc of cases) {
        const dir = new BattleVfxDirector({ calloutClarity: true, maxParticles: 0 });
        dir.trigger(
          makeEvent({
            id: `r20_minor_${sc.label}`,
            kind: 'weakness_add',
            sourceId: 'ally_1',
            targetId: 'foe_1',
            value: sc.value,
            label: sc.eventLabel,
          }),
          { targetPos: BATTLE_STAGE_SLOTS.foeFront },
        );
        dir.update(0.05);

        const rec = createRecorder();
        dir.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
        assertCleanCanvas(rec, `minor ${sc.label}`);

        expect(rec.fillTexts).toHaveLength(1);
        expect(rec.strokeTexts).toHaveLength(1);
        const fillTxt = rec.fillTexts[0]!;
        const strokeTxt = rec.strokeTexts[0]!;
        expect(fillTxt.text).toBe(sc.label);
        expect(fillTxt.fontSize).toBe(12);
        expect(fillTxt.fontWeight).toBe(500);
        expect(fillTxt.globalAlpha).toBeCloseTo(0.56, 2);
        expect(fillTxt.globalAlpha).toBeLessThanOrEqual(0.6);
        expect(strokeTxt.lineWidth).toBeCloseTo(2.0, 2);

        // Deepened dark contrast bed strictly before text
        const bgScrim = rec.fills.find(
          (f) => f.op === 'fill' && matchesHexRgb(f.style, PALETTE.bgAbyss) && f.vertices.length === 8,
        );
        expect(bgScrim, `${sc.label}: 8-vertex bgAbyss dark scrim present`).toBeDefined();
        expect(bgScrim!.seq).toBeLessThan(strokeTxt.seq);
        expect(
          bgScrim!.effectiveAlpha,
          `${sc.label}: deepened minor dark contrast bed >= 0.80 effectiveAlpha`,
        ).toBeGreaterThanOrEqual(0.8);

        // Crisp semantic rim accent matching callout.color strictly before text
        const semanticRim = rec.strokes.find(
          (s) => s.op === 'stroke' && matchesHexRgb(s.style, sc.expectedColor),
        );
        expect(
          semanticRim,
          `${sc.label}: expected semantic rim accent matching ${sc.expectedColor}`,
        ).toBeDefined();
        expect(semanticRim!.seq).toBeLessThan(strokeTxt.seq);
        expect(
          semanticRim!.effectiveAlpha,
          `${sc.label}: semantic rim accent clearly visible (>= 0.52)`,
        ).toBeGreaterThanOrEqual(0.52);
        expect(semanticRim!.effectiveAlpha).toBeLessThanOrEqual(0.75);
        expect(
          semanticRim!.segments.length,
          `${sc.label}: semantic inset rim must consist of exact 2 horizontal rails (top & bottom)`,
        ).toBe(2);
        const bgXs = bgScrim!.vertices.map((v) => v.x);
        const bgYs = bgScrim!.vertices.map((v) => v.y);
        const bgMinX = Math.min(...bgXs);
        const bgMaxX = Math.max(...bgXs);
        const bgMinY = Math.min(...bgYs);
        const bgMaxY = Math.max(...bgYs);
        for (const seg of semanticRim!.segments) {
          expect(Math.min(seg.x0, seg.x1)).toBeGreaterThanOrEqual(bgMinX - 1e-4);
          expect(Math.max(seg.x0, seg.x1)).toBeLessThanOrEqual(bgMaxX + 1e-4);
          expect(Math.min(seg.y0, seg.y1)).toBeGreaterThanOrEqual(bgMinY - 1e-4);
          expect(Math.max(seg.y0, seg.y1)).toBeLessThanOrEqual(bgMaxY + 1e-4);
        }
      }
    });

    it('delays calloutClarity minor fade onset to 0.76*total and clips cleanly at alpha<=0.08 without breaking !calloutClarity 450ms visibility', () => {
      // 1. calloutClarity: true in full mode (total = 400ms, fadeStart = 304ms)
      const clarityDir = new BattleVfxDirector({ calloutClarity: true, maxParticles: 0 });
      clarityDir.trigger(
        makeEvent({ id: 'r20_fade_cl', kind: 'weakness_add', targetId: 'foe_1', value: 1, label: '鸣 +1' }),
        { targetPos: BATTLE_STAGE_SLOTS.foeFront },
      );
      const clCallout = getInternals(clarityDir).callouts[0]!;
      expect(clCallout.durationMs).toBe(400);

      // At 290ms (72.5% > old 68%, < new 76%): still holds full crisp 0.56 opacity!
      clCallout.ageMs = 290;
      const rec290 = createRecorder();
      clarityDir.draw(rec290.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
      assertCleanCanvas(rec290, 'clarity minor t=290ms');
      expect(rec290.fillTexts).toHaveLength(1);
      expect(rec290.fillTexts[0]!.globalAlpha).toBeCloseTo(0.56, 3);

      // At 370ms (alpha ~ 0.068 <= 0.08): clipped cleanly with 0 fills/strokes/texts (no grey smudge!)
      clCallout.ageMs = 370;
      const rec370 = createRecorder();
      clarityDir.draw(rec370.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
      assertCleanCanvas(rec370, 'clarity minor t=370ms');
      expect(rec370.fillTexts).toHaveLength(0);
      expect(rec370.paints).toHaveLength(0);

      // 2. calloutClarity: true in calm mode (reducedStimulus & reducedMotion): clips cleanly at t=388ms
      for (const [rm, rs] of [
        [true, false],
        [false, true],
      ] as const) {
        const calmDir = new BattleVfxDirector({
          calloutClarity: true,
          reducedMotion: rm,
          reducedStimulus: rs,
          maxParticles: 0,
        });
        calmDir.trigger(
          makeEvent({ id: `r20_fade_calm_${rm}_${rs}`, kind: 'weakness_add', targetId: 'foe_1', value: 1, label: '弱+1' }),
          { targetPos: BATTLE_STAGE_SLOTS.foeFront },
        );
        const calmCallout = getInternals(calmDir).callouts[0]!;
        calmCallout.ageMs = 290;
        const calm290 = createRecorder();
        calmDir.draw(calm290.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
        expect(calm290.fillTexts).toHaveLength(1);
        expect(calm290.fillTexts[0]!.globalAlpha).toBeCloseTo(0.56, 3);

        calmCallout.ageMs = 388;
        const calm388 = createRecorder();
        calmDir.draw(calm388.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
        expect(calm388.fillTexts).toHaveLength(0);
        expect(calm388.paints).toHaveLength(0);
      }

      // 3. Legacy !calloutClarity keeps existing 0.90 @ 50ms and > 0.05 @ 450ms contract
      const legacyDir = new BattleVfxDirector({ calloutClarity: false, maxParticles: 0 });
      legacyDir.trigger(
        makeEvent({ id: 'r20_fade_leg', kind: 'weakness_add', targetId: 'foe_1', value: 1, label: '印 +1' }),
        { targetPos: BATTLE_STAGE_SLOTS.foeFront },
      );
      legacyDir.update(0.05);
      const leg50 = createRecorder();
      legacyDir.draw(leg50.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
      expect(leg50.fillTexts[0]!.globalAlpha).toBeCloseTo(0.9, 4);

      legacyDir.update(0.4); // 450ms
      const leg450 = createRecorder();
      legacyDir.draw(leg450.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
      expect(leg450.fillTexts).toHaveLength(1);
      expect(leg450.fillTexts[0]!.globalAlpha).toBeGreaterThan(0.05);
      expect(leg450.fillTexts[0]!.globalAlpha).toBeLessThan(0.9);

      // 4. beginTurnStep() fast-fade sync on 400ms minor clarity tag (jumps to 304ms, fades immediately on next 16ms tick)
      const turnDir = new BattleVfxDirector({ calloutClarity: true, maxParticles: 0 });
      turnDir.trigger(
        makeEvent({ id: 'r20_turn_minor', kind: 'weakness_add', targetId: 'foe_1', value: 1, label: '弱+1' }),
        { targetPos: BATTLE_STAGE_SLOTS.foeFront },
      );
      const turnCallout = getInternals(turnDir).callouts[0]!;
      turnCallout.ageMs = 80;
      turnDir.beginTurnStep();
      expect(turnCallout.ageMs).toBe(304);
      turnDir.update(0.016); // 320ms -> immediately strictly below 0.56 (no 32ms stall)
      const recAfterTurn = createRecorder();
      turnDir.draw(recAfterTurn.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
      expect(recAfterTurn.fillTexts).toHaveLength(1);
      expect(recAfterTurn.fillTexts[0]!.globalAlpha).toBeLessThan(0.555);

      // 5. triggerLevelUp 1050ms tier:'minor' statsNote preserves 850ms fadeStart (200ms fade tail, not widened to 252ms)
      const lvlDir = new BattleVfxDirector({ calloutClarity: true, maxParticles: 0 });
      lvlDir.triggerLevelUp(2, BATTLE_STAGE_SLOTS.allyFront, '气血+6 攻+2');
      const statsCallout = getInternals(lvlDir).callouts.find((c) => c.tier === 'minor');
      expect(statsCallout).toBeDefined();
      expect(statsCallout!.durationMs).toBe(1050);
      // At 840ms (< 850ms): must still hold full 1.0 level-up subtitle plateau (would have faded early under raw 0.76 * 1050 = 798ms!)
      statsCallout!.ageMs = 840;
      const lvl840 = createRecorder();
      lvlDir.draw(lvl840.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
      const statsTxt840 = lvl840.fillTexts.find((t) => t.text === '气血+6 攻+2');
      expect(statsTxt840).toBeDefined();
      expect(statsTxt840!.globalAlpha).toBeCloseTo(1, 3);

      // At 860ms (> 850ms): enters the 200ms fade-out tail strictly below 1.0
      statsCallout!.ageMs = 860;
      const lvl860 = createRecorder();
      lvlDir.draw(lvl860.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
      const statsTxt860 = lvl860.fillTexts.find((t) => t.text === '气血+6 攻+2');
      expect(statsTxt860).toBeDefined();
      expect(statsTxt860!.globalAlpha).toBeLessThan(1);
    });
  });

  describe('F4 [P1] drawShieldBarrier calmDense stroke cap in src/render/statusAura.ts', () => {
    it('caps all drawShieldBarrier stroke alphas <= 0.80 under calmMotion && dense (3-status & all-8, rm & rs) while keeping fill & stroke monotonic, full-motion dense bright, ctx.globalAlpha preserved, and draw counts unchanged', () => {
      for (const mode of [
        { label: 'reducedMotion', reducedMotion: true, reducedStimulus: false },
        { label: 'reducedStimulus', reducedMotion: false, reducedStimulus: true },
      ] as const) {
        const fillAlphas: number[] = [];
        const outerStrokeAlphas: number[] = [];
        for (const shieldVal of [10, 30, 100] as const) {
          // 3-status dense stack: shield + ember + weakness (isolated shield strokes easily identified by elWater / jadeBright)
          const baseShieldInput = {
            x: 420,
            y: 320,
            plinthX: 420,
            plinthY: 320 + 128 * 0.37,
            size: 128,
            isFront: true,
            shield: shieldVal,
            maxHp: 100,
            weakness: 3,
            clanTelemetry: { ...ZERO_TELEMETRY, emberStacks: 2 },
            animTimeSec: 0.5,
            reducedMotion: mode.reducedMotion,
            reducedStimulus: mode.reducedStimulus,
          } as const;
          const rec = createRecorder();
          drawUnitStatusAuras(rec.ctx, { ...baseShieldInput, layer: 'all' });
          assertCleanCanvas(rec, `shield calmDense ${mode.label} shield=${shieldVal}`);

          // Shield fill preserves exact 0.10 + strength * 0.08 monotonic formula
          const shieldFill = rec.fills.find(
            (f) => f.closed && f.vertices.length === 6 && matchesHexRgb(f.style, PALETTE.elWater),
          );
          expect(shieldFill, `${mode.label} shield=${shieldVal}: hex shield fill present`).toBeDefined();
          const expectedStrength = Math.min(1, Math.max(0.2, shieldVal / 45));
          expect(shieldFill!.effectiveAlpha).toBeCloseTo(0.1 + expectedStrength * 0.08, 2);
          fillAlphas.push(shieldFill!.effectiveAlpha);

          // Shield emits strictly 4 strokes in dense mode across underlay + overlay:
          // underlay: outer hex (elWater) + inner dashed hex (jadeBright)
          // overlay: batched bevel facets (jadeBright, 6 vertices open) + batched 135° hatch ticks (jadeBright, 4 vertices open)
          const shieldStrokes = rec.strokes.filter(
            (s) => matchesHexRgb(s.style, PALETTE.elWater) || matchesHexRgb(s.style, PALETTE.jadeBright),
          );
          expect(shieldStrokes, `${mode.label} shield=${shieldVal}: exact 4 shield strokes in dense mode`).toHaveLength(4);
          const outerHex = shieldStrokes.find(
            (s) => s.closed && s.vertices.length === 6 && matchesHexRgb(s.style, PALETTE.elWater),
          )!;
          outerStrokeAlphas.push(outerHex.effectiveAlpha);
          for (const st of shieldStrokes) {
            expect(
              st.effectiveAlpha,
              `${mode.label} shield=${shieldVal} stroke (${st.style}) must be <= 0.80 under calmDense`,
            ).toBeLessThanOrEqual(0.8 + 1e-6);
            expect(
              st.effectiveAlpha,
              `${mode.label} shield=${shieldVal} stroke (${st.style}) must stay readable >= 0.38`,
            ).toBeGreaterThanOrEqual(0.38);
          }

          // Explicit split verification: underlay owns hex fill + 2 hex rim strokes; overlay owns 2 open bevel/hatch strokes
          const underRec = createRecorder();
          const overRec = createRecorder();
          drawUnitStatusAuras(underRec.ctx, { ...baseShieldInput, layer: 'underlay' });
          drawUnitStatusAuras(overRec.ctx, { ...baseShieldInput, layer: 'overlay' });
          assertCleanCanvas(underRec, `shield calmDense underlay ${mode.label} shield=${shieldVal}`);
          assertCleanCanvas(overRec, `shield calmDense overlay ${mode.label} shield=${shieldVal}`);
          const underFills = underRec.fills.filter(
            (f) => f.closed && f.vertices.length === 6 && matchesHexRgb(f.style, PALETTE.elWater),
          );
          const underStrokes = underRec.strokes.filter(
            (s) => matchesHexRgb(s.style, PALETTE.elWater) || matchesHexRgb(s.style, PALETTE.jadeBright),
          );
          const overFills = overRec.fills.filter(
            (f) => f.closed && f.vertices.length === 6 && matchesHexRgb(f.style, PALETTE.elWater),
          );
          const overStrokes = overRec.strokes.filter(
            (s) => matchesHexRgb(s.style, PALETTE.elWater) || matchesHexRgb(s.style, PALETTE.jadeBright),
          );
          expect(underFills, `${mode.label} shield=${shieldVal}: underlay owns hex fill`).toHaveLength(1);
          expect(underStrokes, `${mode.label} shield=${shieldVal}: underlay owns 2 hex rim strokes`).toHaveLength(2);
          expect(overFills, `${mode.label} shield=${shieldVal}: overlay has 0 hex fills`).toHaveLength(0);
          expect(overStrokes, `${mode.label} shield=${shieldVal}: overlay owns 2 bevel/hatch strokes`).toHaveLength(2);
          for (const st of [...underStrokes, ...overStrokes]) {
            expect(st.effectiveAlpha).toBeLessThanOrEqual(0.8 + 1e-6);
            expect(st.effectiveAlpha).toBeGreaterThanOrEqual(0.38);
          }

          // All-8 dense stack also keeps every elWater shield rim stroke <= 0.80
          const allRec = createRecorder();
          drawUnitStatusAuras(
            allRec.ctx,
            makeAllEightAuraInput({
              shield: shieldVal,
              reducedMotion: mode.reducedMotion,
              reducedStimulus: mode.reducedStimulus,
            }),
          );
          assertCleanCanvas(allRec, `all-8 calmDense ${mode.label} shield=${shieldVal}`);
          const allOuterHex = allRec.strokes.filter(
            (s) => s.closed && s.vertices.length === 6 && matchesHexRgb(s.style, PALETTE.elWater),
          );
          expect(allOuterHex).toHaveLength(1);
          expect(allOuterHex[0]!.effectiveAlpha).toBeLessThanOrEqual(0.8 + 1e-6);
        }
        // Strict monotonicity across shield=10 (strength~0.22) < shield=30 (strength~0.67) < shield=100 (strength=1.0)
        expect(fillAlphas[1]!).toBeGreaterThan(fillAlphas[0]!);
        expect(fillAlphas[2]!).toBeGreaterThan(fillAlphas[1]!);
        expect(outerStrokeAlphas[1]!).toBeGreaterThan(outerStrokeAlphas[0]!);
        expect(outerStrokeAlphas[2]!).toBeGreaterThan(outerStrokeAlphas[1]!);
      }

      // Non-dense solo shield (calmMotion=true, dense=false) stays bright (>0.90)
      const soloCalm = createRecorder();
      drawUnitStatusAuras(soloCalm.ctx, {
        x: 420,
        y: 320,
        plinthX: 420,
        plinthY: 320 + 128 * 0.37,
        size: 128,
        isFront: true,
        shield: 100,
        maxHp: 100,
        weakness: 0,
        animTimeSec: 0.5,
        reducedMotion: true,
        layer: 'all',
      });
      const soloOuter = soloCalm.strokes.find(
        (s) => s.closed && s.vertices.length === 6 && matchesHexRgb(s.style, PALETTE.elWater),
      )!;
      expect(soloOuter.effectiveAlpha).toBeGreaterThan(0.9);

      // Full-motion dense shield (calmMotion=false, dense=true) stays bright (>0.85) — verifies calmMotion && guard
      const fullDense = createRecorder();
      fullDense.ctx.globalAlpha = 0.7;
      drawUnitStatusAuras(fullDense.ctx, {
        x: 420,
        y: 320,
        plinthX: 420,
        plinthY: 320 + 128 * 0.37,
        size: 128,
        isFront: true,
        shield: 100,
        maxHp: 100,
        weakness: 3,
        clanTelemetry: { ...ZERO_TELEMETRY, emberStacks: 2 },
        animTimeSec: 0.5,
        reducedMotion: false,
        reducedStimulus: false,
        layer: 'all',
      });
      expect(fullDense.ctx.globalAlpha).toBeCloseTo(0.7, 6);
      const fullDenseUnscaled = createRecorder();
      drawUnitStatusAuras(fullDenseUnscaled.ctx, {
        x: 420,
        y: 320,
        plinthX: 420,
        plinthY: 320 + 128 * 0.37,
        size: 128,
        isFront: true,
        shield: 100,
        maxHp: 100,
        weakness: 3,
        clanTelemetry: { ...ZERO_TELEMETRY, emberStacks: 2 },
        animTimeSec: 0.5,
        reducedMotion: false,
        reducedStimulus: false,
        layer: 'all',
      });
      const fullDenseOuter = fullDenseUnscaled.strokes.find(
        (s) => s.closed && s.vertices.length === 6 && matchesHexRgb(s.style, PALETTE.elWater),
      )!;
      expect(fullDenseOuter.effectiveAlpha).toBeGreaterThan(0.85);

      // All-8 ordering invariant preserved: allReduced < allStimulus < allNormal
      const allNormal = createRecorder();
      const allStimulus = createRecorder();
      const allReduced = createRecorder();
      drawUnitStatusAuras(allNormal.ctx, makeAllEightAuraInput({ reducedMotion: false, reducedStimulus: false }));
      drawUnitStatusAuras(allStimulus.ctx, makeAllEightAuraInput({ reducedMotion: false, reducedStimulus: true }));
      drawUnitStatusAuras(allReduced.ctx, makeAllEightAuraInput({ reducedMotion: true, reducedStimulus: false }));
      expect(allStimulus.paints.length).toBeLessThan(allNormal.paints.length);
      expect(allReduced.paints.length).toBeLessThan(allStimulus.paints.length);
      expect(allReduced.paints.length).toBeGreaterThan(35);
    });
  });

  describe('Static redline hygiene across modified R20 methods', () => {
    it('keeps zero any, @ts-ignore, eslint-disable, Math.random, shadowBlur, #FFFFFF, and zero inline closures in hot draw methods', () => {
      const vfxSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/render/vfx.ts'), 'utf8');
      const auraSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/render/statusAura.ts'), 'utf8');

      const vfxMethods = [
        'private drawCalmElementalHitTick(',
        'private drawSwapTrajectoryRibbon(',
        'private drawCorrodeBurst(',
        'private drawCallout(',
        'private triggerCorrodeTick(',
      ] as const;
      for (const sig of vfxMethods) {
        const body = extractBalancedMethodBody(vfxSrc, sig);
        expect(body, `expected body for ${sig}`).not.toBeNull();
        expect(body!).not.toMatch(/:\s*any\b|\bas\s+any\b/);
        expect(body!).not.toContain('@ts-ignore');
        expect(body!).not.toContain('eslint-disable');
        expect(body!).not.toContain('Math.random');
        expect(body!).not.toContain('shadowBlur');
        expect(body!).not.toMatch(/#ffffff\b/i);
        if (sig.includes('draw')) {
          expect(body!).not.toMatch(/=>/);
          expect(body!).not.toMatch(/\bfunction\s*\(/);
        }
      }

      const auraMethods = [
        'function drawShieldBarrierUnderlay(',
        'function drawShieldBarrierOverlay(',
        'function drawLowHpCrisisUnderlay(',
        'function drawLowHpCrisisOverlay(',
      ] as const;
      for (const sig of auraMethods) {
        const auraBody = extractBalancedMethodBody(auraSrc, sig);
        expect(auraBody, `expected body for ${sig}`).not.toBeNull();
        expect(auraBody!).not.toMatch(/:\s*any\b|\bas\s+any\b/);
        expect(auraBody!).not.toContain('@ts-ignore');
        expect(auraBody!).not.toContain('eslint-disable');
        expect(auraBody!).not.toContain('Math.random');
        expect(auraBody!).not.toContain('shadowBlur');
        expect(auraBody!).not.toMatch(/#ffffff\b/i);
        expect(auraBody!).not.toMatch(/=>/);
        expect(auraBody!).not.toMatch(/\bfunction\s*\(/);
      }
    });
  });
});
