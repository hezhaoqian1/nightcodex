import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  BATTLE_FIXED_ANCHORS,
  BATTLE_STAGE_SLOTS,
  HUD_BANDS,
  VIEWPORT,
  type Point2D,
} from '../src/render/coords';
import { PALETTE, type ElementId } from '../src/render/palette';
import { BattleVfxDirector, type VfxTriggerContext } from '../src/render/vfx';
import type { BattleEventKind, BattleEventView } from '../src/ui/viewModel';

interface StrokeSegment {
  readonly x0: number;
  readonly y0: number;
  readonly x1: number;
  readonly y1: number;
}

interface RecordedEllipse {
  readonly worldX: number;
  readonly worldY: number;
  readonly worldRx: number;
  readonly worldRy: number;
  readonly rotation: number;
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
  readonly vertices: readonly Point2D[];
  readonly segments: readonly StrokeSegment[];
  readonly ellipses: readonly RecordedEllipse[];
  readonly arcs: readonly RecordedArc[];
  readonly rect?: { readonly x: number; readonly y: number; readonly w: number; readonly h: number };
}

interface RecordedTextDraw {
  readonly seq: number;
  readonly op: 'fillText' | 'strokeText';
  readonly text: string;
  readonly localX: number;
  readonly localY: number;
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

interface CanvasState {
  fillStyle: string;
  strokeStyle: string;
  font: string;
  globalAlpha: number;
  lineWidth: number;
  lineCap: string;
  lineJoin: string;
  miterLimit: number;
  textAlign: string;
  textBaseline: string;
  shadowBlur: number;
}

interface AffineMatrix {
  readonly a: number;
  readonly b: number;
  readonly c: number;
  readonly d: number;
  readonly e: number;
  readonly f: number;
}

interface TestRecorder {
  readonly ctx: CanvasRenderingContext2D;
  readonly paints: PaintOpRecord[];
  readonly fills: PaintOpRecord[];
  readonly strokes: PaintOpRecord[];
  readonly ellipses: RecordedEllipse[];
  readonly texts: RecordedTextDraw[];
  readonly fillTexts: RecordedTextDraw[];
  readonly strokeTexts: RecordedTextDraw[];
  readonly quadratics: () => number;
  readonly beziers: () => number;
  readonly shadowBlurViolations: number[];
  readonly nonFiniteCalls: string[];
  readonly domainViolations: string[];
  readonly saveDepth: () => number;
  readonly minSaveDepth: () => number;
}

interface InternalStageEffect {
  kind: string;
  ageMs: number;
  durationMs: number;
  x: number;
  y: number;
  sourceX: number;
  sourceY: number;
  auxX: number;
  auxY: number;
  scale: number;
  element?: ElementId | null;
}

interface InternalCallout {
  ageMs: number;
  durationMs: number;
  x: number;
  y: number;
  fontSize: number;
  text: string;
}

interface DirectorInternals {
  stageEffects: InternalStageEffect[];
  callouts: InternalCallout[];
  particles: Array<{ active: boolean }>;
  activeParticleCount: number;
}

const ALL_ELEMENTS: readonly ElementId[] = ['metal', 'wood', 'water', 'fire', 'earth'];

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
    value: overrides.value !== undefined ? overrides.value : 24,
    effectiveness: overrides.effectiveness !== undefined ? overrides.effectiveness : 'neutral',
    label: overrides.label !== undefined ? overrides.label : '',
  };
}

function parseFontMetrics(font: string): { readonly weight: number; readonly size: number } {
  const m = /(\d+)\s+(\d+(?:\.\d+)?)px/.exec(font);
  if (!m) {
    const sizeOnly = /(\d+(?:\.\d+)?)px/.exec(font);
    return {
      weight: 400,
      size: sizeOnly?.[1] !== undefined ? Number.parseFloat(sizeOnly[1]) : 0,
    };
  }
  return {
    weight: Number.parseInt(m[1]!, 10),
    size: Number.parseFloat(m[2]!),
  };
}

function parseColorAlpha(style: string): number {
  const rgba = style.match(/rgba\(\s*[\d.]+\s*,\s*[\d.]+\s*,\s*[\d.]+\s*,\s*([\d.]+)\s*\)/i);
  if (rgba?.[1] !== undefined) {
    return Number(rgba[1]);
  }
  return 1;
}

function matchesHexRgb(style: string, hex: string): boolean {
  const clean = hex.trim().replace(/^#/, '').toLowerCase();
  if (clean.length !== 6) return false;
  const hr = Number.parseInt(clean.slice(0, 2), 16);
  const hg = Number.parseInt(clean.slice(2, 4), 16);
  const hb = Number.parseInt(clean.slice(4, 6), 16);
  const s = style.trim().toLowerCase().replace(/\s+/g, '');
  if (s === `#${clean}`) return true;
  const rgb = s.match(/^rgba?\((\d+),(\d+),(\d+)/);
  if (!rgb?.[1] || !rgb[2] || !rgb[3]) return false;
  return Number(rgb[1]) === hr && Number(rgb[2]) === hg && Number(rgb[3]) === hb;
}

function isForbiddenWhiteOrIvory(style: string): boolean {
  const s = style.trim().toLowerCase().replace(/\s+/g, '');
  if (s === '#ffffff' || s === '#fff' || s === '#fff6df' || s === 'white') return true;
  const rgb = s.match(/^rgba?\((\d+),(\d+),(\d+)/);
  if (rgb?.[1] !== undefined && rgb[2] !== undefined && rgb[3] !== undefined) {
    const r = Number(rgb[1]);
    const g = Number(rgb[2]);
    const b = Number(rgb[3]);
    if (r === 255 && g === 255 && b === 255) return true;
    if (r === 255 && g === 246 && b === 223) return true;
  }
  return false;
}

function isPureBlackHex(style: string): boolean {
  const s = style.trim().toLowerCase().replace(/\s+/g, '');
  return s === '#000' || s === '#000000' || s === 'black' || s === 'rgb(0,0,0)';
}

function createRecorder(options?: {
  readonly minimal?: boolean;
  readonly omitPath?: boolean;
}): TestRecorder {
  const minimal = options?.minimal === true;
  const omitPath = options?.omitPath === true;

  let state: CanvasState = {
    fillStyle: PALETTE.inkDeep,
    strokeStyle: PALETTE.inkDeep,
    font: '400 12px sans-serif',
    globalAlpha: 1,
    lineWidth: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
    miterLimit: 10,
    textAlign: 'start',
    textBaseline: 'alphabetic',
    shadowBlur: 0,
  };
  let mat: AffineMatrix = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };
  const stack: Array<{ state: CanvasState; mat: AffineMatrix }> = [];
  let depth = 0;
  let minDepth = 0;
  let seq = 0;
  let quadraticsCount = 0;
  let beziersCount = 0;

  const paints: PaintOpRecord[] = [];
  const fills: PaintOpRecord[] = [];
  const strokes: PaintOpRecord[] = [];
  const ellipses: RecordedEllipse[] = [];
  const texts: RecordedTextDraw[] = [];
  const fillTexts: RecordedTextDraw[] = [];
  const strokeTexts: RecordedTextDraw[] = [];
  const shadowBlurViolations: number[] = [];
  const nonFiniteCalls: string[] = [];
  const domainViolations: string[] = [];

  let curVertices: Point2D[] = [];
  let curSegments: StrokeSegment[] = [];
  let curEllipses: RecordedEllipse[] = [];
  let curArcs: RecordedArc[] = [];
  let penX = 0;
  let penY = 0;
  let subStartX = 0;
  let subStartY = 0;
  let hasPen = false;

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

  const ctxObj: Record<string, unknown> = {
    get fillStyle(): string {
      return state.fillStyle;
    },
    set fillStyle(v: string) {
      state.fillStyle = String(v);
    },
    get strokeStyle(): string {
      return state.strokeStyle;
    },
    set strokeStyle(v: string) {
      state.strokeStyle = String(v);
    },
    get font(): string {
      return state.font;
    },
    set font(v: string) {
      state.font = v;
    },
    get globalAlpha(): number {
      return state.globalAlpha;
    },
    set globalAlpha(v: number) {
      checkFinite('globalAlpha', [v]);
      if (v < 0 || v > 1) {
        domainViolations.push(`globalAlpha out of [0,1]: ${v}`);
      }
      state.globalAlpha = v;
    },
    get lineWidth(): number {
      return state.lineWidth;
    },
    set lineWidth(v: number) {
      checkFinite('lineWidth', [v]);
      if (v <= 0) {
        domainViolations.push(`lineWidth non-positive: ${v}`);
      }
      state.lineWidth = v;
    },
    get lineCap(): string {
      return state.lineCap;
    },
    set lineCap(v: string) {
      state.lineCap = v;
    },
    get lineJoin(): string {
      return state.lineJoin;
    },
    set lineJoin(v: string) {
      state.lineJoin = v;
    },
    get miterLimit(): number {
      return state.miterLimit;
    },
    set miterLimit(v: number) {
      checkFinite('miterLimit', [v]);
      state.miterLimit = v;
    },
    get textAlign(): string {
      return state.textAlign;
    },
    set textAlign(v: string) {
      state.textAlign = v;
    },
    get textBaseline(): string {
      return state.textBaseline;
    },
    set textBaseline(v: string) {
      state.textBaseline = v;
    },
    get shadowBlur(): number {
      return state.shadowBlur;
    },
    set shadowBlur(v: number) {
      state.shadowBlur = v;
      if (v > 0) {
        shadowBlurViolations.push(v);
      }
    },
    save(): void {
      depth += 1;
      stack.push({ state: { ...state }, mat: { ...mat } });
    },
    restore(): void {
      depth -= 1;
      if (depth < minDepth) minDepth = depth;
      const top = stack.pop();
      if (top) {
        state = top.state;
        mat = top.mat;
      }
    },
    translate(tx: number, ty: number): void {
      checkFinite('translate', [tx, ty]);
      mat = {
        ...mat,
        e: mat.a * tx + mat.c * ty + mat.e,
        f: mat.b * tx + mat.d * ty + mat.f,
      };
    },
    scale(sx: number, sy: number): void {
      checkFinite('scale', [sx, sy]);
      mat = {
        ...mat,
        a: mat.a * sx,
        b: mat.b * sx,
        c: mat.c * sy,
        d: mat.d * sy,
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
    arc(x: number, y: number, r: number, sa: number, ea: number): void {
      checkFinite('arc', [x, y, r, sa, ea]);
      if (r < 0) domainViolations.push(`arc negative radius: ${r}`);
      const wCenter = toWorld(x, y);
      const sx = Math.hypot(mat.a, mat.b);
      const sy = Math.hypot(mat.c, mat.d);
      const rec: RecordedArc = {
        worldX: wCenter.x,
        worldY: wCenter.y,
        worldRadius: r * Math.max(sx, sy),
        startAngle: sa,
        endAngle: ea,
      };
      curArcs.push(rec);
    },
    stroke(): void {
      seq += 1;
      const rec: PaintOpRecord = {
        seq,
        op: 'stroke',
        style: state.strokeStyle,
        globalAlpha: state.globalAlpha,
        effectiveAlpha: state.globalAlpha * parseColorAlpha(state.strokeStyle),
        lineWidth: state.lineWidth,
        vertices: curVertices.slice(),
        segments: curSegments.slice(),
        ellipses: curEllipses.slice(),
        arcs: curArcs.slice(),
      };
      paints.push(rec);
      strokes.push(rec);
    },
    fill(): void {
      seq += 1;
      const rec: PaintOpRecord = {
        seq,
        op: 'fill',
        style: state.fillStyle,
        globalAlpha: state.globalAlpha,
        effectiveAlpha: state.globalAlpha * parseColorAlpha(state.fillStyle),
        lineWidth: state.lineWidth,
        vertices: curVertices.slice(),
        segments: curSegments.slice(),
        ellipses: curEllipses.slice(),
        arcs: curArcs.slice(),
      };
      paints.push(rec);
      fills.push(rec);
    },
    fillRect(x: number, y: number, w: number, h: number): void {
      checkFinite('fillRect', [x, y, w, h]);
      seq += 1;
      const tl = toWorld(x, y);
      const br = toWorld(x + w, y + h);
      const rec: PaintOpRecord = {
        seq,
        op: 'fillRect',
        style: state.fillStyle,
        globalAlpha: state.globalAlpha,
        effectiveAlpha: state.globalAlpha * parseColorAlpha(state.fillStyle),
        lineWidth: state.lineWidth,
        vertices: [],
        segments: [],
        ellipses: [],
        arcs: [],
        rect: { x: tl.x, y: tl.y, w: br.x - tl.x, h: br.y - tl.y },
      };
      paints.push(rec);
      fills.push(rec);
    },
    strokeRect(x: number, y: number, w: number, h: number): void {
      checkFinite('strokeRect', [x, y, w, h]);
      seq += 1;
      const tl = toWorld(x, y);
      const br = toWorld(x + w, y + h);
      const rec: PaintOpRecord = {
        seq,
        op: 'strokeRect',
        style: state.strokeStyle,
        globalAlpha: state.globalAlpha,
        effectiveAlpha: state.globalAlpha * parseColorAlpha(state.strokeStyle),
        lineWidth: state.lineWidth,
        vertices: [],
        segments: [],
        ellipses: [],
        arcs: [],
        rect: { x: tl.x, y: tl.y, w: br.x - tl.x, h: br.y - tl.y },
      };
      paints.push(rec);
      strokes.push(rec);
    },
    measureText(text: string): { readonly width: number } {
      const { size } = parseFontMetrics(state.font);
      let units = 0;
      for (let i = 0; i < text.length; i += 1) {
        units += text.charCodeAt(i) > 0x2e7f ? 1.0 : 0.62;
      }
      return { width: units * Math.max(VIEWPORT.minFontPx, size) };
    },
    fillText(text: string, x: number, y: number, maxWidth?: number): void {
      checkFinite('fillText', maxWidth !== undefined ? [x, y, maxWidth] : [x, y]);
      seq += 1;
      const { weight, size } = parseFontMetrics(state.font);
      const rec: RecordedTextDraw = {
        seq,
        op: 'fillText',
        text,
        localX: x,
        localY: y,
        originX: mat.e,
        originY: mat.f,
        scaleX: Math.hypot(mat.a, mat.b),
        scaleY: Math.hypot(mat.c, mat.d),
        font: state.font,
        fontSize: size,
        fontWeight: weight,
        fillStyle: state.fillStyle,
        strokeStyle: state.strokeStyle,
        lineWidth: state.lineWidth,
        globalAlpha: state.globalAlpha,
      };
      texts.push(rec);
      fillTexts.push(rec);
    },
    strokeText(text: string, x: number, y: number, maxWidth?: number): void {
      checkFinite('strokeText', maxWidth !== undefined ? [x, y, maxWidth] : [x, y]);
      seq += 1;
      const { weight, size } = parseFontMetrics(state.font);
      const rec: RecordedTextDraw = {
        seq,
        op: 'strokeText',
        text,
        localX: x,
        localY: y,
        originX: mat.e,
        originY: mat.f,
        scaleX: Math.hypot(mat.a, mat.b),
        scaleY: Math.hypot(mat.c, mat.d),
        font: state.font,
        fontSize: size,
        fontWeight: weight,
        fillStyle: state.fillStyle,
        strokeStyle: state.strokeStyle,
        lineWidth: state.lineWidth,
        globalAlpha: state.globalAlpha,
      };
      texts.push(rec);
      strokeTexts.push(rec);
    },
  };

  if (!omitPath) {
    ctxObj.beginPath = (): void => {
      curVertices = [];
      curSegments = [];
      curEllipses = [];
      curArcs = [];
      hasPen = false;
    };
    ctxObj.closePath = (): void => {
      if (hasPen && (penX !== subStartX || penY !== subStartY)) {
        curSegments.push({ x0: penX, y0: penY, x1: subStartX, y1: subStartY });
        penX = subStartX;
        penY = subStartY;
      }
    };
    ctxObj.moveTo = (x: number, y: number): void => {
      checkFinite('moveTo', [x, y]);
      const w = toWorld(x, y);
      curVertices.push(w);
      penX = w.x;
      penY = w.y;
      subStartX = w.x;
      subStartY = w.y;
      hasPen = true;
    };
    ctxObj.lineTo = (x: number, y: number): void => {
      checkFinite('lineTo', [x, y]);
      const w = toWorld(x, y);
      curVertices.push(w);
      if (hasPen) {
        curSegments.push({ x0: penX, y0: penY, x1: w.x, y1: w.y });
      }
      penX = w.x;
      penY = w.y;
      hasPen = true;
    };
  }

  if (!minimal) {
    ctxObj.setLineDash = (segs: readonly number[]): void => {
      checkFinite('setLineDash', segs);
    };
    ctxObj.ellipse = (
      x: number,
      y: number,
      rx: number,
      ry: number,
      rot: number,
      sa: number,
      ea: number,
    ): void => {
      checkFinite('ellipse', [x, y, rx, ry, rot, sa, ea]);
      if (rx < 0 || ry < 0) domainViolations.push(`ellipse negative radius: ${rx},${ry}`);
      const w = toWorld(x, y);
      const sx = Math.hypot(mat.a, mat.b);
      const sy = Math.hypot(mat.c, mat.d);
      const rec: RecordedEllipse = {
        worldX: w.x,
        worldY: w.y,
        worldRx: rx * sx,
        worldRy: ry * sy,
        rotation: rot + Math.atan2(mat.b, mat.a),
      };
      ellipses.push(rec);
      curEllipses.push(rec);
    };
    ctxObj.quadraticCurveTo = (cpx: number, cpy: number, x: number, y: number): void => {
      checkFinite('quadraticCurveTo', [cpx, cpy, x, y]);
      quadraticsCount += 1;
      const w = toWorld(x, y);
      if (hasPen) {
        curSegments.push({ x0: penX, y0: penY, x1: w.x, y1: w.y });
      }
      penX = w.x;
      penY = w.y;
      hasPen = true;
    };
    ctxObj.bezierCurveTo = (
      c1x: number,
      c1y: number,
      c2x: number,
      c2y: number,
      x: number,
      y: number,
    ): void => {
      checkFinite('bezierCurveTo', [c1x, c1y, c2x, c2y, x, y]);
      beziersCount += 1;
      const w = toWorld(x, y);
      penX = w.x;
      penY = w.y;
      hasPen = true;
    };
  }

  return {
    ctx: ctxObj as unknown as CanvasRenderingContext2D,
    paints,
    fills,
    strokes,
    ellipses,
    texts,
    fillTexts,
    strokeTexts,
    quadratics: () => quadraticsCount,
    beziers: () => beziersCount,
    shadowBlurViolations,
    nonFiniteCalls,
    domainViolations,
    saveDepth: () => depth,
    minSaveDepth: () => minDepth,
  };
}

function assertCleanCanvas(rec: TestRecorder, label: string): void {
  expect(rec.nonFiniteCalls, `${label}: 0 non-finite Canvas2D args`).toEqual([]);
  expect(rec.domainViolations, `${label}: 0 Canvas2D domain violations`).toEqual([]);
  expect(rec.shadowBlurViolations, `${label}: 0 shadowBlur`).toEqual([]);
  expect(rec.saveDepth(), `${label}: balanced save/restore`).toBe(0);
  expect(rec.minSaveDepth(), `${label}: no save stack underflow`).toBeGreaterThanOrEqual(0);
  for (const p of rec.paints) {
    expect(isForbiddenWhiteOrIvory(p.style), `${label}: 0 #FFFFFF/#FFF6DF (${p.style})`).toBe(false);
    expect(isPureBlackHex(p.style), `${label}: 0 pure #000000 (${p.style})`).toBe(false);
  }
  for (const t of rec.texts) {
    expect(t.fontSize, `${label}: font >= 12px`).toBeGreaterThanOrEqual(VIEWPORT.minFontPx);
    expect(isForbiddenWhiteOrIvory(t.fillStyle), `${label}: text fill 0 #FFFFFF/#FFF6DF`).toBe(false);
    expect(isPureBlackHex(t.fillStyle), `${label}: text fill 0 #000000`).toBe(false);
    expect(isPureBlackHex(t.strokeStyle), `${label}: text stroke 0 #000000`).toBe(false);
  }
}

function isolateStageKind(dir: BattleVfxDirector, kind: string): InternalStageEffect {
  const internals = getInternals(dir);
  internals.stageEffects = internals.stageEffects.filter((e) => e.kind === kind);
  internals.activeParticleCount = 0;
  for (const p of internals.particles) {
    p.active = false;
  }
  expect(internals.stageEffects.length, `expected stage effect kind=${kind}`).toBe(1);
  return internals.stageEffects[0]!;
}

function serializeSwapWorldGeometry(rec: TestRecorder): string {
  const parts: string[] = [];
  for (const s of rec.strokes) {
    for (const el of s.ellipses) {
      parts.push(
        `E:${el.worldX.toFixed(2)},${el.worldY.toFixed(2)},rx=${el.worldRx.toFixed(2)},ry=${el.worldRy.toFixed(2)}`,
      );
    }
    for (const seg of s.segments) {
      parts.push(
        `S:${seg.x0.toFixed(2)},${seg.y0.toFixed(2)}->${seg.x1.toFixed(2)},${seg.y1.toFixed(2)}`,
      );
    }
  }
  return parts.join('|');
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

describe('R15 Track A — Dark-Stage Callout Contrast & Full-Mode Swap Landing Settle Ring', () => {
  it('1. renders a chamfered dark-abyss backing scrim + crisp rim + boosted major stroke halo behind non-banner callouts while preserving all locked clarity contracts', () => {
    const majorCases: ReadonlyArray<{
      readonly label: string;
      readonly event: BattleEventView;
      readonly ctx: VfxTriggerContext;
      readonly expectedText: string;
      readonly expectedFillColor: string;
      readonly expectedRimColor: string;
      readonly minStrokeWidth: number;
    }> = [
      {
        label: 'advantage 17 克▲',
        event: makeEvent({ id: 'r15_adv', kind: 'hit', value: 17, effectiveness: 'advantage' }),
        ctx: { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: BATTLE_STAGE_SLOTS.foeFront, element: 'wood' },
        expectedText: '17 克▲',
        expectedFillColor: PALETTE.amberBright,
        expectedRimColor: PALETTE.amberBright,
        minStrokeWidth: 6.0,
      },
      {
        label: 'disadvantage 2 阻▼',
        event: makeEvent({ id: 'r15_dis', kind: 'hit', value: 2, effectiveness: 'disadvantage' }),
        ctx: { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: BATTLE_STAGE_SLOTS.foeFront, element: 'water' },
        expectedText: '2 阻▼',
        expectedFillColor: PALETTE.textSecondary,
        expectedRimColor: PALETTE.elMetal,
        minStrokeWidth: 4.2,
      },
      {
        label: 'neutral 32',
        event: makeEvent({ id: 'r15_neu', kind: 'hit', value: 32, effectiveness: 'neutral' }),
        ctx: { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: BATTLE_STAGE_SLOTS.foeFront, element: 'metal' },
        expectedText: '32',
        expectedFillColor: PALETTE.textPrimary,
        expectedRimColor: PALETTE.textPrimary,
        minStrokeWidth: 4.6,
      },
      {
        label: 'crit 94 暴击 克▲',
        event: makeEvent({ id: 'r15_crit', kind: 'crit', value: 94, effectiveness: 'advantage' }),
        ctx: { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: BATTLE_STAGE_SLOTS.foeFront, element: 'fire' },
        expectedText: '94 暴击 克▲',
        expectedFillColor: PALETTE.amberBright,
        expectedRimColor: PALETTE.amberBright,
        minStrokeWidth: 7.0,
      },
      {
        label: 'shield_break 破盾',
        event: makeEvent({ id: 'r15_brk', kind: 'shield_break', value: null, label: '破盾' }),
        ctx: { targetPos: BATTLE_STAGE_SLOTS.foeFront },
        expectedText: '破盾',
        expectedFillColor: PALETTE.elWater,
        expectedRimColor: PALETTE.elWater,
        minStrokeWidth: 6.0,
      },
    ];

    for (const sc of majorCases) {
      const dir = new BattleVfxDirector({ calloutClarity: true, reducedMotion: false, reducedStimulus: false });
      dir.trigger(sc.event, sc.ctx);
      dir.update(0.05);

      const rec = createRecorder();
      dir.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
      assertCleanCanvas(rec, sc.label);

      expect(rec.fillTexts.length, `${sc.label}: strictly 1 fillText`).toBe(1);
      expect(rec.strokeTexts.length, `${sc.label}: strictly 1 strokeText`).toBe(1);
      const fillTxt = rec.fillTexts[0]!;
      const strokeTxt = rec.strokeTexts[0]!;
      expect(fillTxt.text).toBe(sc.expectedText);
      expect(fillTxt.fillStyle).toBe(sc.expectedFillColor);
      expect(strokeTxt.strokeStyle).toBe(PALETTE.inkDeep);
      expect(strokeTxt.lineWidth, `${sc.label}: boosted major ink halo lineWidth`).toBeGreaterThanOrEqual(
        sc.minStrokeWidth,
      );

      // Must draw chamfered dark-abyss backing polygon strictly BEFORE strokeText/fillText
      const bgBacking = rec.fills.find(
        (f) => f.op === 'fill' && matchesHexRgb(f.style, PALETTE.bgAbyss) && f.vertices.length === 8,
      );
      expect(bgBacking, `${sc.label}: expected 8-vertex chamfered bgAbyss dark backing scrim`).toBeDefined();
      expect(bgBacking!.seq, `${sc.label}: backing scrim draws before strokeText`).toBeLessThan(strokeTxt.seq);
      expect(bgBacking!.effectiveAlpha, `${sc.label}: rich dark scrim effectiveAlpha >= 0.72`).toBeGreaterThanOrEqual(
        0.72,
      );
      expect(bgBacking!.effectiveAlpha, `${sc.label}: scrim effectiveAlpha <= 0.86`).toBeLessThanOrEqual(0.86);

      // Must draw crisp chamfered semantic rim stroke strictly BEFORE text
      const rimStroke = rec.strokes.find(
        (s) => s.op === 'stroke' && matchesHexRgb(s.style, sc.expectedRimColor) && s.vertices.length === 8,
      );
      expect(rimStroke, `${sc.label}: expected 8-vertex chamfered rim stroke in ${sc.expectedRimColor}`).toBeDefined();
      expect(rimStroke!.seq, `${sc.label}: rim stroke draws before strokeText`).toBeLessThan(strokeTxt.seq);
      expect(rimStroke!.lineWidth).toBeGreaterThanOrEqual(1.0);
    }

    // Minor clarity callout (鸣+1 印+1): draws boosted dark-abyss backing scrim while keeping locked text alpha=0.56 & lineWidth=2.0
    const minorDir = new BattleVfxDirector({ calloutClarity: true, reducedMotion: false, reducedStimulus: false });
    minorDir.trigger(
      makeEvent({ id: 'r15_st1', kind: 'weakness_add', targetId: 'foe_1', value: 1, label: '鸣+1' }),
      { targetPos: BATTLE_STAGE_SLOTS.foeFront },
    );
    minorDir.trigger(
      makeEvent({ id: 'r15_st2', kind: 'weakness_add', targetId: 'foe_1', value: 1, label: '印+1' }),
      { targetPos: BATTLE_STAGE_SLOTS.foeFront },
    );
    minorDir.update(0.05);
    const minorRec = createRecorder();
    minorDir.draw(minorRec.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
    assertCleanCanvas(minorRec, 'minor clarity tag');

    expect(minorRec.fillTexts.length).toBe(1);
    const minorFill = minorRec.fillTexts[0]!;
    const minorStroke = minorRec.strokeTexts[0]!;
    expect(minorFill.text).toBe('鸣+1 印+1');
    expect(minorFill.globalAlpha).toBeCloseTo(0.56, 2);
    expect(minorStroke.lineWidth).toBeCloseTo(2.0, 2);

    const minorBacking = minorRec.fills.find(
      (f) => f.op === 'fill' && matchesHexRgb(f.style, PALETTE.bgAbyss) && f.vertices.length === 8,
    );
    expect(minorBacking, 'minor clarity tag must render 8-vertex bgAbyss dark scrim').toBeDefined();
    expect(minorBacking!.seq).toBeLessThan(minorStroke.seq);
    expect(
      minorBacking!.effectiveAlpha,
      'minor clarity backing scrim must boost dark backing >= 0.60 while text stays locked at 0.56',
    ).toBeGreaterThanOrEqual(0.6);

    const minorRim = minorRec.strokes.find(
      (s) => s.op === 'stroke' && matchesHexRgb(s.style, PALETTE.borderSubtle) && s.vertices.length === 8,
    );
    expect(minorRim, 'minor clarity tag must render subtle borderSubtle chamfered rim').toBeDefined();

    // Minimal Canvas2D mock lacking path helpers (beginPath/moveTo/lineTo/closePath) falls back safely to fillRect
    const fallbackRec = createRecorder({ omitPath: true });
    expect(() => minorDir.draw(fallbackRec.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay')).not.toThrow();
    assertCleanCanvas(fallbackRec, 'callout omitPath fallback');
    expect(
      fallbackRec.fills.some((f) => f.op === 'fillRect' && matchesHexRgb(f.style, PALETTE.bgAbyss)),
      'omitPath fallback draws bgAbyss fillRect backing',
    ).toBe(true);
  });

  it('2. shortens calm-mode (reducedStimulus & reducedMotion) callout fade-in from 140ms to 80ms so hit frames reach crisp contrast without vertical hop or bounce', () => {
    const calmConfigs = [
      { label: 'reducedStimulus', reducedMotion: false, reducedStimulus: true },
      { label: 'reducedMotion', reducedMotion: true, reducedStimulus: false },
    ] as const;

    for (const cfg of calmConfigs) {
      const dir = new BattleVfxDirector({
        calloutClarity: true,
        reducedMotion: cfg.reducedMotion,
        reducedStimulus: cfg.reducedStimulus,
      });
      dir.trigger(
        makeEvent({ id: `r15_calm_adv_${cfg.label}`, kind: 'hit', targetId: 'foe_1', value: 17, effectiveness: 'advantage' }),
        { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: BATTLE_STAGE_SLOTS.foeFront, element: 'wood' },
      );
      dir.trigger(
        makeEvent({ id: `r15_calm_minor_${cfg.label}`, kind: 'weakness_add', targetId: 'foe_2', value: 1, label: '鸣+1' }),
        { targetPos: BATTLE_STAGE_SLOTS.foeBackSlots[0] },
      );

      // t = 0ms: gentle fade-in starts from 0 (no abrupt pop)
      const rec0 = createRecorder();
      dir.draw(rec0.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
      assertCleanCanvas(rec0, `${cfg.label} t=0`);
      expect(rec0.fillTexts.length, `${cfg.label} t=0ms remains gently silent`).toBe(0);

      // t = 40ms: 80ms ramp hits exact 0.50 (major) / 0.28 (minor), strictly brighter than old 40/140=0.286
      dir.update(0.04);
      const rec40 = createRecorder();
      dir.draw(rec40.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
      assertCleanCanvas(rec40, `${cfg.label} t=40`);
      const adv40 = rec40.fillTexts.find((t) => t.text === '17 克▲');
      const minor40 = rec40.fillTexts.find((t) => t.text === '鸣+1');
      expect(adv40).toBeDefined();
      expect(minor40).toBeDefined();
      expect(adv40!.globalAlpha, `${cfg.label} t=40ms major alpha = 0.50`).toBeCloseTo(0.5, 3);
      expect(minor40!.globalAlpha, `${cfg.label} t=40ms minor alpha = 0.28`).toBeCloseTo(0.28, 3);

      // t = 80ms: reaches full crisp plateau (1.0 major / 0.56 minor), vs old 80/140=0.571
      dir.update(0.04);
      const rec80 = createRecorder();
      dir.draw(rec80.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
      assertCleanCanvas(rec80, `${cfg.label} t=80`);
      const adv80 = rec80.fillTexts.find((t) => t.text === '17 克▲');
      const minor80 = rec80.fillTexts.find((t) => t.text === '鸣+1');
      expect(adv80).toBeDefined();
      expect(minor80).toBeDefined();
      expect(adv80!.globalAlpha, `${cfg.label} t=80ms major reaches full 1.0`).toBeCloseTo(1.0, 4);
      expect(minor80!.globalAlpha, `${cfg.label} t=80ms minor reaches full 0.56`).toBeCloseTo(0.56, 2);

      // t = 220ms: zero vertical hop (constant Y) and zero bounce (scale === 1)
      dir.update(0.14);
      const rec220 = createRecorder();
      dir.draw(rec220.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
      assertCleanCanvas(rec220, `${cfg.label} t=220`);
      const adv220 = rec220.fillTexts.find((t) => t.text === '17 克▲');
      expect(adv220).toBeDefined();
      expect(adv220!.originY, `${cfg.label}: zero vertical Y hop`).toBeCloseTo(adv40!.originY, 4);
      expect(adv220!.scaleX, `${cfg.label}: zero pop scale`).toBe(1);
      expect(adv220!.scaleY, `${cfg.label}: zero pop scale`).toBe(1);
    }
  });

  it('3. adds ONE crisp stroke-only horizontal jade-amber landing settle ring in full-mode drawSwapTrajectoryRibbon at t >= 0.32 (clamped rx <= 64 front / <= 44 back, 0 fills, 0 calm-mode drift)', () => {
    const landingCases: ReadonlyArray<{
      readonly label: string;
      readonly sourcePos: Point2D;
      readonly targetPos: Point2D;
      readonly rowScale: number;
      readonly maxRx: number;
      readonly minY: number;
      readonly maxY: number;
    }> = [
      {
        label: 'allyFront_from_slot2',
        sourcePos: BATTLE_FIXED_ANCHORS.swapLanding,
        targetPos: BATTLE_STAGE_SLOTS.allyBackSlots[0],
        rowScale: 1,
        maxRx: 64,
        minY: HUD_BANDS.stageRect.y,
        maxY: 382,
      },
      {
        label: 'allyFront_from_slot3',
        sourcePos: BATTLE_FIXED_ANCHORS.swapLanding,
        targetPos: BATTLE_STAGE_SLOTS.allyBackSlots[1],
        rowScale: 1,
        maxRx: 64,
        minY: HUD_BANDS.stageRect.y,
        maxY: 382,
      },
      {
        label: 'allyBack0_landing',
        sourcePos: BATTLE_STAGE_SLOTS.allyBackSlots[0],
        targetPos: BATTLE_FIXED_ANCHORS.swapLanding,
        rowScale: 0.74,
        maxRx: 44,
        minY: HUD_BANDS.stageRect.y,
        maxY: 274,
      },
      {
        label: 'foeBack0_landing',
        sourcePos: BATTLE_STAGE_SLOTS.foeBackSlots[0],
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        rowScale: 0.74,
        maxRx: 44,
        minY: 288,
        maxY: 384,
      },
    ];

    const elements: ReadonlyArray<ElementId | undefined> = [...ALL_ELEMENTS, undefined];

    for (const sc of landingCases) {
      for (const element of elements) {
        const tag = `${sc.label}_${element ?? 'untyped'}`;
        const dir = new BattleVfxDirector({ reducedMotion: false, reducedStimulus: false });
        dir.trigger(
          makeEvent({ id: `r15_swap_${tag}`, kind: 'swap', sourceId: 'ally_1', targetId: 'ally_2', value: 1 }),
          {
            sourcePos: sc.sourcePos,
            targetPos: sc.targetPos,
            ...(element !== undefined ? { element } : {}),
          },
        );
        const eff = isolateStageKind(dir, 'swap_pedestal');
        const expectedSettleY = sc.sourcePos.y + Math.round(34 * sc.rowScale);

        const drawAtT = (tFrac: number): TestRecorder => {
          eff.ageMs = eff.durationMs * tFrac;
          const rec = createRecorder();
          dir.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
          assertCleanCanvas(rec, `${tag}@t=${tFrac}`);
          return rec;
        };

        // Before landing threshold (t = 0.20 < 0.32): strictly 2 pedestal ellipses only
        const recPre = drawAtT(0.2);
        expect(recPre.ellipses.length, `${tag} t=0.20: no landing ring before t=0.32`).toBe(2);
        expect(recPre.fills.length, `${tag} t=0.20: exact 4 pedestal notch fills`).toBe(4);

        // Landing onset (t = 0.35 >= 0.32), mid (t = 0.58), and late (t = 0.85)
        const recOnset = drawAtT(0.35);
        const recMid = drawAtT(0.58);
        const recLate = drawAtT(0.85);

        for (const [phase, rec] of [
          ['onset', recOnset],
          ['mid', recMid],
          ['late', recLate],
        ] as const) {
          // Strictly +1 ellipse (3 total: 2 pedestal rings + 1 settle ring) and 0 extra fills (still 4)
          expect(rec.ellipses.length, `${tag} ${phase}: exact 3 ellipses (2 pedestal + 1 settle ring)`).toBe(3);
          expect(rec.fills.length, `${tag} ${phase}: landing settle ring adds strictly 0 fills`).toBe(4);
          if (element === 'metal') {
            expect(rec.quadratics(), `${tag} ${phase}: metal keeps 0 quadratics`).toBe(0);
            expect(rec.beziers(), `${tag} ${phase}: metal keeps 0 beziers`).toBe(0);
          }

          // The settle ring is drawn inside drawSwapTrajectoryRibbon BEFORE drawSwapPedestal's 2 ellipses
          const settleStroke = rec.strokes.find(
            (s) =>
              s.ellipses.length === 1 &&
              Math.abs(s.ellipses[0]!.worldX - sc.sourcePos.x) < 0.01 &&
              Math.abs(s.ellipses[0]!.worldY - expectedSettleY) < 0.01,
          );
          expect(
            settleStroke,
            `${tag} ${phase}: expected stroke-only landing ring at (${sc.sourcePos.x}, ${expectedSettleY})`,
          ).toBeDefined();

          const ring = settleStroke!.ellipses[0]!;
          expect(ring.worldRx, `${tag} ${phase}: rx clamped <= ${sc.maxRx}`).toBeLessThanOrEqual(sc.maxRx + 1e-4);
          expect(ring.worldRx, `${tag} ${phase}: rx positive`).toBeGreaterThan(15);
          expect(ring.worldRy, `${tag} ${phase}: horizontal ground ellipse (ry < rx * 0.45)`).toBeLessThan(
            ring.worldRx * 0.45,
          );
          expect(ring.worldY - ring.worldRy, `${tag} ${phase}: clears minY=${sc.minY}`).toBeGreaterThan(sc.minY);
          expect(ring.worldY + ring.worldRy, `${tag} ${phase}: clears maxY=${sc.maxY}`).toBeLessThan(sc.maxY);
          expect(
            matchesHexRgb(settleStroke!.style, PALETTE.jadeBright),
            `${tag} ${phase}: settle ring uses jadeBright accent`,
          ).toBe(true);
        }

        // Settle ring expands outward from onset -> mid and fades smoothly mid -> late
        const findSettle = (rec: TestRecorder): PaintOpRecord =>
          rec.strokes.find(
            (s) =>
              s.ellipses.length === 1 &&
              Math.abs(s.ellipses[0]!.worldY - expectedSettleY) < 0.01,
          )!;
        const onsetRing = findSettle(recOnset);
        const midRing = findSettle(recMid);
        const lateRing = findSettle(recLate);
        expect(midRing.ellipses[0]!.worldRx, `${tag}: settle ring expands outward`).toBeGreaterThan(
          onsetRing.ellipses[0]!.worldRx + 5,
        );
        expect(lateRing.effectiveAlpha, `${tag}: settle ring fades cleanly toward expiry`).toBeLessThan(
          midRing.effectiveAlpha,
        );
      }
    }

    // Minimal Canvas2D mock safety at t=0.58 (lacking ellipse, quadraticCurveTo, setLineDash)
    const minDir = new BattleVfxDirector({ reducedMotion: false, reducedStimulus: false, maxParticles: 0 });
    minDir.trigger(
      makeEvent({ id: 'r15_swap_min', kind: 'swap', sourceId: 'ally_1', targetId: 'ally_2', value: 1 }),
      {
        sourcePos: BATTLE_FIXED_ANCHORS.swapLanding,
        targetPos: BATTLE_STAGE_SLOTS.allyBackSlots[0],
        element: 'fire',
      },
    );
    const minEff = isolateStageKind(minDir, 'swap_pedestal');
    minEff.ageMs = minEff.durationMs * 0.58;
    const minRec = createRecorder({ minimal: true });
    expect(() => minDir.draw(minRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world')).not.toThrow();
    assertCleanCanvas(minRec, 'swap settle ring minimal mock');

    // Calm modes (reducedMotion AND reducedStimulus): landing settle ring is strictly SKIPPED and geometry stays 100% frozen
    for (const calmCfg of [
      { label: 'reducedMotion', reducedMotion: true, reducedStimulus: false },
      { label: 'reducedStimulus', reducedMotion: false, reducedStimulus: true },
    ] as const) {
      const calmDir = new BattleVfxDirector({
        reducedMotion: calmCfg.reducedMotion,
        reducedStimulus: calmCfg.reducedStimulus,
        maxParticles: 0,
      });
      calmDir.trigger(
        makeEvent({ id: `r15_calm_swap_${calmCfg.label}`, kind: 'swap', sourceId: 'ally_1', targetId: 'ally_2', value: 1 }),
        {
          sourcePos: BATTLE_FIXED_ANCHORS.swapLanding,
          targetPos: BATTLE_STAGE_SLOTS.allyBackSlots[0],
          element: 'water',
        },
      );
      const calmEff = isolateStageKind(calmDir, 'swap_pedestal');

      calmEff.ageMs = calmEff.durationMs * 0.2;
      const calmEarly = createRecorder();
      calmDir.draw(calmEarly.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      assertCleanCanvas(calmEarly, `${calmCfg.label} swap t=0.20`);

      calmEff.ageMs = calmEff.durationMs * 0.58;
      const calmLate = createRecorder();
      calmDir.draw(calmLate.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      assertCleanCanvas(calmLate, `${calmCfg.label} swap t=0.58`);

      expect(calmEarly.ellipses.length, `${calmCfg.label}: exact 2 pedestal ellipses early`).toBe(2);
      expect(calmLate.ellipses.length, `${calmCfg.label}: landing settle ring skipped at t=0.58`).toBe(2);
      expect(
        serializeSwapWorldGeometry(calmLate),
        `${calmCfg.label}: swap geometry stays 100% statically frozen`,
      ).toBe(serializeSwapWorldGeometry(calmEarly));
      if (calmCfg.reducedMotion) {
        expect(calmEarly.fills.length).toBe(0);
        expect(calmLate.fills.length).toBe(0);
      }
    }
  });

  it('4. guards drawCallout and drawSwapPedestal/drawSwapTrajectoryRibbon cleanly against non-finite and non-positive inputs', () => {
    const calloutDegenerateCases: ReadonlyArray<{
      readonly label: string;
      readonly mutate: (c: InternalCallout) => void;
      readonly width?: number;
      readonly height?: number;
    }> = [
      { label: 'ageMs=NaN', mutate: (c) => { c.ageMs = Number.NaN; } },
      { label: 'durationMs=0', mutate: (c) => { c.durationMs = 0; } },
      { label: 'durationMs=-50', mutate: (c) => { c.durationMs = -50; } },
      { label: 'durationMs=NaN', mutate: (c) => { c.durationMs = Number.NaN; } },
      { label: 'x=NaN', mutate: (c) => { c.x = Number.NaN; } },
      { label: 'y=Infinity', mutate: (c) => { c.y = Number.POSITIVE_INFINITY; } },
      { label: 'viewport=NaN', mutate: () => {}, width: Number.NaN, height: VIEWPORT.height },
      { label: 'viewport=0', mutate: () => {}, width: VIEWPORT.width, height: 0 },
    ];

    for (const dc of calloutDegenerateCases) {
      const dir = new BattleVfxDirector({ calloutClarity: true });
      dir.trigger(
        makeEvent({ id: `r15_deg_c_${dc.label}`, kind: 'hit', value: 22, effectiveness: 'advantage' }),
        { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: BATTLE_STAGE_SLOTS.foeFront, element: 'wood' },
      );
      const internals = getInternals(dir);
      expect(internals.callouts.length).toBe(1);
      internals.callouts[0]!.ageMs = 50;
      dc.mutate(internals.callouts[0]!);

      const rec = createRecorder();
      expect(() =>
        dir.draw(rec.ctx, dc.width ?? VIEWPORT.width, dc.height ?? VIEWPORT.height, 'overlay'),
      ).not.toThrow();
      assertCleanCanvas(rec, `callout degenerate(${dc.label})`);
      expect(rec.fillTexts.length, `callout degenerate(${dc.label}): bails early with 0 text draws`).toBe(0);
    }

    // fontSize=NaN still clamps via safeFontSize to >= 12px and draws cleanly without NaN
    const nanFsDir = new BattleVfxDirector({ calloutClarity: true });
    nanFsDir.trigger(
      makeEvent({ id: 'r15_deg_fs', kind: 'hit', value: 18, effectiveness: 'neutral' }),
      { targetPos: BATTLE_STAGE_SLOTS.foeFront },
    );
    const nanFsCallout = getInternals(nanFsDir).callouts[0]!;
    nanFsCallout.ageMs = 50;
    nanFsCallout.fontSize = Number.NaN;
    const nanFsRec = createRecorder();
    expect(() => nanFsDir.draw(nanFsRec.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay')).not.toThrow();
    assertCleanCanvas(nanFsRec, 'callout fontSize=NaN');
    expect(nanFsRec.fillTexts.length).toBe(1);

    // Degenerate swap_pedestal inputs bail early with 0 paints and 0 non-finite canvas args
    const swapDegenerateCases: ReadonlyArray<{
      readonly label: string;
      readonly mutate: (e: InternalStageEffect) => void;
    }> = [
      { label: 'ageMs=NaN', mutate: (e) => { e.ageMs = Number.NaN; } },
      { label: 'durationMs=0', mutate: (e) => { e.durationMs = 0; } },
      { label: 'durationMs=NaN', mutate: (e) => { e.durationMs = Number.NaN; } },
      { label: 'x=NaN', mutate: (e) => { e.x = Number.NaN; } },
      { label: 'y=Infinity', mutate: (e) => { e.y = Number.POSITIVE_INFINITY; } },
      { label: 'sourceX=NaN', mutate: (e) => { e.sourceX = Number.NaN; } },
    ];

    for (const dc of swapDegenerateCases) {
      const dir = new BattleVfxDirector({ reducedMotion: false, reducedStimulus: false, maxParticles: 0 });
      dir.trigger(
        makeEvent({ id: `r15_deg_sw_${dc.label}`, kind: 'swap', sourceId: 'ally_1', targetId: 'ally_2', value: 1 }),
        { sourcePos: BATTLE_FIXED_ANCHORS.swapLanding, targetPos: BATTLE_STAGE_SLOTS.allyBackSlots[0] },
      );
      const eff = isolateStageKind(dir, 'swap_pedestal');
      eff.ageMs = 190;
      dc.mutate(eff);

      const rec = createRecorder();
      expect(() => dir.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height, 'world')).not.toThrow();
      assertCleanCanvas(rec, `swap degenerate(${dc.label})`);
    }
  });

  it('5. preserves zero inline closures, zero Math.random, zero shadowBlur, zero #FFFFFF, and zero inline setLineDash across callout & swap drawers', () => {
    const src = fs.readFileSync(path.resolve(process.cwd(), 'src/render/vfx.ts'), 'utf8');
    const signatures = [
      'function traceChamferedRect(',
      'function drawOutlinedText(',
      'private drawCallout(',
      'private drawSwapPedestal(',
      'private drawSwapTrajectoryRibbon(',
    ] as const;

    for (const sig of signatures) {
      const body = extractBalancedMethodBody(src, sig);
      expect(body, `expected body for ${sig}`).not.toBeNull();
      expect(body!.length, `${sig} body must be non-trivial`).toBeGreaterThan(60);
      expect(body!, `${sig}: 0 arrow closures`).not.toMatch(/=>/);
      expect(body!, `${sig}: 0 inline function expressions`).not.toMatch(/\bfunction\s*\(/);
      expect(body!, `${sig}: 0 Math.random`).not.toContain('Math.random');
      expect(body!, `${sig}: 0 shadowBlur`).not.toContain('shadowBlur');
      expect(body!, `${sig}: 0 pure white hex`).not.toMatch(/#ffffff\b/i);
      expect(body!, `${sig}: 0 inline setLineDash([`).not.toMatch(/setLineDash\s*\(\s*\[/);
    }
  });
});
