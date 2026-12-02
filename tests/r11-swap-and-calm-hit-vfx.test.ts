import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  BATTLE_FIXED_ANCHORS,
  BATTLE_STAGE_SLOTS,
  VIEWPORT,
  type Point2D,
} from '../src/render/coords';
import { ELEMENT_COLORS, PALETTE, type ElementId } from '../src/render/palette';
import { BattleVfxDirector, type VfxTriggerContext } from '../src/render/vfx';
import type { BattleEventKind, BattleEventView } from '../src/ui/viewModel';

interface RecordedGradientStop {
  readonly offset: number;
  readonly color: string;
}

interface MockGradient {
  readonly kind: 'linear' | 'radial';
  readonly stops: RecordedGradientStop[];
  addColorStop(offset: number, color: string): void;
}

type PaintStyle = string | MockGradient;

interface PaintOpRecord {
  readonly op: 'fill' | 'stroke' | 'fillRect' | 'strokeRect';
  readonly style: PaintStyle;
  readonly globalAlpha: number;
  readonly effectiveAlpha: number;
  readonly lineCap: string;
  readonly lineJoin: string;
  readonly lineWidth: number;
  readonly segments: readonly StrokeSegment[];
  readonly curves: readonly QuadCurveRecord[];
  readonly arcs: readonly RecordedArc[];
  readonly ellipses: readonly RecordedEllipse[];
}

interface StrokeSegment {
  readonly x0: number;
  readonly y0: number;
  readonly x1: number;
  readonly y1: number;
}

interface QuadCurveRecord {
  readonly x0: number;
  readonly y0: number;
  readonly cpx: number;
  readonly cpy: number;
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

interface RecordedEllipse {
  readonly worldX: number;
  readonly worldY: number;
  readonly worldRx: number;
  readonly worldRy: number;
  readonly rotation: number;
}

interface RecordedVertex {
  readonly x: number;
  readonly y: number;
  readonly op: 'moveTo' | 'lineTo';
}

interface AffineMatrix {
  readonly a: number;
  readonly b: number;
  readonly c: number;
  readonly d: number;
  readonly e: number;
  readonly f: number;
}

interface CanvasState {
  fillStyle: PaintStyle;
  strokeStyle: PaintStyle;
  font: string;
  globalAlpha: number;
  globalCompositeOperation: string;
  lineWidth: number;
  lineCap: string;
  lineJoin: string;
  miterLimit: number;
  textAlign: string;
  textBaseline: string;
}

interface TestRecorder {
  readonly ctx: CanvasRenderingContext2D;
  readonly paints: PaintOpRecord[];
  readonly arcs: RecordedArc[];
  readonly ellipses: RecordedEllipse[];
  readonly vertices: RecordedVertex[];
  readonly curves: QuadCurveRecord[];
  readonly fonts: string[];
  readonly fills: PaintOpRecord[];
  readonly strokes: PaintOpRecord[];
  readonly beziers: number;
  readonly quadratics: number;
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

interface DirectorInternals {
  stageEffects: InternalStageEffect[];
  particles: Array<{ active: boolean }>;
  activeParticleCount: number;
  shakes: Array<{ ageMs: number; durationMs: number; amplitude: number }>;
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

function parseColorAlpha(style: PaintStyle): number {
  if (typeof style !== 'string') {
    let maxStop = 0;
    for (const s of style.stops) {
      const a = parseColorAlpha(s.color);
      if (a > maxStop) maxStop = a;
    }
    return maxStop;
  }
  const rgba = /rgba\(\s*\d+\s*,\s*\d+\s*,\s*\d+\s*,\s*([0-9.]+)\s*\)/i.exec(style);
  if (rgba?.[1]) {
    return Number(rgba[1]);
  }
  return 1;
}

function parseFontPx(font: string): number {
  const m = /(?:^|\s)(\d+(?:\.\d+)?)px(?:\s|\/|$)/i.exec(font);
  return m?.[1] ? Number(m[1]) : 0;
}

function isPureWhite(style: PaintStyle): boolean {
  if (typeof style !== 'string') {
    return style.stops.some((s) => isPureWhite(s.color));
  }
  const c = style.trim().toLowerCase().replace(/\s+/g, '');
  return (
    c === '#fff' ||
    c === '#ffff' ||
    c === '#ffffff' ||
    c === 'white' ||
    c === 'rgb(255,255,255)' ||
    c.startsWith('rgba(255,255,255,')
  );
}

function isWarmIvory(style: PaintStyle): boolean {
  if (typeof style !== 'string') {
    return style.stops.some((s) => isWarmIvory(s.color));
  }
  const low = style.trim().toLowerCase().replace(/\s+/g, '');
  return low === '#fff6df' || low === 'rgb(255,246,223)' || low.startsWith('rgba(255,246,223,');
}

function isHexColorStyle(style: PaintStyle, hex: string): boolean {
  if (typeof style !== 'string') {
    return false;
  }
  const cleanHex = hex.replace('#', '').toLowerCase();
  const r = Number.parseInt(cleanHex.slice(0, 2), 16);
  const g = Number.parseInt(cleanHex.slice(2, 4), 16);
  const b = Number.parseInt(cleanHex.slice(4, 6), 16);
  const low = style.trim().toLowerCase().replace(/\s+/g, '');
  return (
    low === `#${cleanHex}` ||
    low === `rgb(${r},${g},${b})` ||
    low.startsWith(`rgba(${r},${g},${b},`)
  );
}

function createRecorder(options?: { readonly minimal?: boolean; readonly omitArc?: boolean }): TestRecorder {
  const minimal = options?.minimal === true;
  const omitArc = options?.omitArc === true;
  const paints: PaintOpRecord[] = [];
  const fills: PaintOpRecord[] = [];
  const strokes: PaintOpRecord[] = [];
  const arcs: RecordedArc[] = [];
  const ellipses: RecordedEllipse[] = [];
  const vertices: RecordedVertex[] = [];
  const curves: QuadCurveRecord[] = [];
  const fonts: string[] = [];
  const nonFiniteCalls: string[] = [];
  const domainViolations: string[] = [];

  let depth = 0;
  let minDepth = 0;
  let beziers = 0;
  let quadratics = 0;

  let curSegments: StrokeSegment[] = [];
  let curCurves: QuadCurveRecord[] = [];
  let curArcs: RecordedArc[] = [];
  let curEllipses: RecordedEllipse[] = [];
  let penX = 0;
  let penY = 0;

  let m: AffineMatrix = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };
  let state: CanvasState = {
    fillStyle: PALETTE.inkDeep,
    strokeStyle: PALETTE.inkDeep,
    font: '12px sans-serif',
    globalAlpha: 1,
    globalCompositeOperation: 'source-over',
    lineWidth: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
    miterLimit: 10,
    textAlign: 'start',
    textBaseline: 'alphabetic',
  };
  const stack: Array<{ state: CanvasState; mat: AffineMatrix }> = [];

  const toWorld = (x: number, y: number): Point2D => ({
    x: m.a * x + m.c * y + m.e,
    y: m.b * x + m.d * y + m.f,
  });

  const checkFinite = (label: string, vals: readonly number[]): void => {
    for (let i = 0; i < vals.length; i += 1) {
      const v = vals[i];
      if (v === undefined || !Number.isFinite(v)) {
        nonFiniteCalls.push(`${label}[${i}]=${String(v)}`);
      }
    }
  };

  const makeGrad = (kind: 'linear' | 'radial', coords: readonly number[]): MockGradient => {
    checkFinite(`${kind}Gradient`, coords);
    const stops: RecordedGradientStop[] = [];
    return {
      kind,
      stops,
      addColorStop(offset: number, color: string) {
        checkFinite('addColorStop', [offset]);
        if (offset < 0 || offset > 1) {
          domainViolations.push(`addColorStop out of range: ${offset}`);
        }
        stops.push({ offset, color });
      },
    };
  };

  const ctxObj: Record<string, unknown> = {
    get fillStyle(): PaintStyle {
      return state.fillStyle;
    },
    set fillStyle(v: PaintStyle) {
      state.fillStyle = v;
    },
    get strokeStyle(): PaintStyle {
      return state.strokeStyle;
    },
    set strokeStyle(v: PaintStyle) {
      state.strokeStyle = v;
    },
    get font(): string {
      return state.font;
    },
    set font(v: string) {
      state.font = v;
      fonts.push(v);
    },
    get globalAlpha(): number {
      return state.globalAlpha;
    },
    set globalAlpha(v: number) {
      checkFinite('globalAlpha', [v]);
      if (v < 0 || v > 1) {
        domainViolations.push(`globalAlpha out of range: ${v}`);
      }
      state.globalAlpha = v;
    },
    get globalCompositeOperation(): string {
      return state.globalCompositeOperation;
    },
    set globalCompositeOperation(v: string) {
      state.globalCompositeOperation = v;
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
    save() {
      depth += 1;
      stack.push({ state: { ...state }, mat: { ...m } });
    },
    restore() {
      depth -= 1;
      if (depth < minDepth) minDepth = depth;
      const prev = stack.pop();
      if (prev) {
        state = prev.state;
        m = prev.mat;
      }
    },
    translate(tx: number, ty: number) {
      checkFinite('translate', [tx, ty]);
      m = { ...m, e: m.a * tx + m.c * ty + m.e, f: m.b * tx + m.d * ty + m.f };
    },
    scale(sx: number, sy: number) {
      checkFinite('scale', [sx, sy]);
      m = { ...m, a: m.a * sx, b: m.b * sx, c: m.c * sy, d: m.d * sy };
    },
    rotate(ang: number) {
      checkFinite('rotate', [ang]);
      const cos = Math.cos(ang);
      const sin = Math.sin(ang);
      m = {
        a: m.a * cos + m.c * sin,
        b: m.b * cos + m.d * sin,
        c: m.c * cos - m.a * sin,
        d: m.d * cos - m.b * sin,
        e: m.e,
        f: m.f,
      };
    },
    beginPath() {
      curSegments = [];
      curCurves = [];
      curArcs = [];
      curEllipses = [];
    },
    closePath() {},
    moveTo(x: number, y: number) {
      checkFinite('moveTo', [x, y]);
      const w = toWorld(x, y);
      penX = w.x;
      penY = w.y;
      vertices.push({ x: w.x, y: w.y, op: 'moveTo' });
    },
    lineTo(x: number, y: number) {
      checkFinite('lineTo', [x, y]);
      const w = toWorld(x, y);
      curSegments.push({ x0: penX, y0: penY, x1: w.x, y1: w.y });
      penX = w.x;
      penY = w.y;
      vertices.push({ x: w.x, y: w.y, op: 'lineTo' });
    },
    stroke() {
      const rec: PaintOpRecord = {
        op: 'stroke',
        style: state.strokeStyle,
        globalAlpha: state.globalAlpha,
        effectiveAlpha: state.globalAlpha * parseColorAlpha(state.strokeStyle),
        lineCap: state.lineCap,
        lineJoin: state.lineJoin,
        lineWidth: state.lineWidth,
        segments: [...curSegments],
        curves: [...curCurves],
        arcs: [...curArcs],
        ellipses: [...curEllipses],
      };
      paints.push(rec);
      strokes.push(rec);
    },
    fill() {
      const rec: PaintOpRecord = {
        op: 'fill',
        style: state.fillStyle,
        globalAlpha: state.globalAlpha,
        effectiveAlpha: state.globalAlpha * parseColorAlpha(state.fillStyle),
        lineCap: state.lineCap,
        lineJoin: state.lineJoin,
        lineWidth: state.lineWidth,
        segments: [...curSegments],
        curves: [...curCurves],
        arcs: [...curArcs],
        ellipses: [...curEllipses],
      };
      paints.push(rec);
      fills.push(rec);
    },
    strokeRect(x: number, y: number, w: number, h: number) {
      checkFinite('strokeRect', [x, y, w, h]);
      const rec: PaintOpRecord = {
        op: 'strokeRect',
        style: state.strokeStyle,
        globalAlpha: state.globalAlpha,
        effectiveAlpha: state.globalAlpha * parseColorAlpha(state.strokeStyle),
        lineCap: state.lineCap,
        lineJoin: state.lineJoin,
        lineWidth: state.lineWidth,
        segments: [],
        curves: [],
        arcs: [],
        ellipses: [],
      };
      paints.push(rec);
      strokes.push(rec);
    },
    fillRect(x: number, y: number, w: number, h: number) {
      checkFinite('fillRect', [x, y, w, h]);
      const rec: PaintOpRecord = {
        op: 'fillRect',
        style: state.fillStyle,
        globalAlpha: state.globalAlpha,
        effectiveAlpha: state.globalAlpha * parseColorAlpha(state.fillStyle),
        lineCap: state.lineCap,
        lineJoin: state.lineJoin,
        lineWidth: state.lineWidth,
        segments: [],
        curves: [],
        arcs: [],
        ellipses: [],
      };
      paints.push(rec);
      fills.push(rec);
    },
    fillText(_text: string, x: number, y: number) {
      checkFinite('fillText', [x, y]);
    },
    strokeText(_text: string, x: number, y: number) {
      checkFinite('strokeText', [x, y]);
    },
    measureText(text: string) {
      const fs = Math.max(12, parseFontPx(state.font));
      return { width: text.length * fs * 0.65 };
    },
  };

  if (!omitArc) {
    ctxObj.arc = (x: number, y: number, r: number, sa: number, ea: number) => {
      checkFinite('arc', [x, y, r, sa, ea]);
      if (r < 0) domainViolations.push(`arc negative radius: ${r}`);
      const wCenter = toWorld(x, y);
      const scaleFactor = Math.max(Math.hypot(m.a, m.b), Math.hypot(m.c, m.d));
      const rec: RecordedArc = {
        worldX: wCenter.x,
        worldY: wCenter.y,
        worldRadius: r * scaleFactor,
        startAngle: sa,
        endAngle: ea,
      };
      arcs.push(rec);
      curArcs.push(rec);
    };
  }

  if (!minimal) {
    ctxObj.setLineDash = (segs: readonly number[]) => {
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
    ) => {
      checkFinite('ellipse', [x, y, rx, ry, rot, sa, ea]);
      if (rx < 0 || ry < 0) domainViolations.push(`ellipse negative radius: ${rx},${ry}`);
      const wCenter = toWorld(x, y);
      const sx = Math.hypot(m.a, m.b);
      const sy = Math.hypot(m.c, m.d);
      const rec: RecordedEllipse = {
        worldX: wCenter.x,
        worldY: wCenter.y,
        worldRx: rx * sx,
        worldRy: ry * sy,
        rotation: rot + Math.atan2(m.b, m.a),
      };
      ellipses.push(rec);
      curEllipses.push(rec);
    };
    ctxObj.quadraticCurveTo = (cpx: number, cpy: number, x: number, y: number) => {
      checkFinite('quadraticCurveTo', [cpx, cpy, x, y]);
      quadratics += 1;
      const cp = toWorld(cpx, cpy);
      const end = toWorld(x, y);
      const rec: QuadCurveRecord = {
        x0: penX,
        y0: penY,
        cpx: cp.x,
        cpy: cp.y,
        x1: end.x,
        y1: end.y,
      };
      curves.push(rec);
      curCurves.push(rec);
      penX = end.x;
      penY = end.y;
    };
    ctxObj.bezierCurveTo = (
      c1x: number,
      c1y: number,
      c2x: number,
      c2y: number,
      x: number,
      y: number,
    ) => {
      checkFinite('bezierCurveTo', [c1x, c1y, c2x, c2y, x, y]);
      beziers += 1;
      const end = toWorld(x, y);
      penX = end.x;
      penY = end.y;
    };
    ctxObj.createLinearGradient = (x0: number, y0: number, x1: number, y1: number) =>
      makeGrad('linear', [x0, y0, x1, y1]);
    ctxObj.createRadialGradient = (
      x0: number,
      y0: number,
      r0: number,
      x1: number,
      y1: number,
      r1: number,
    ) => makeGrad('radial', [x0, y0, r0, x1, y1, r1]);
  }

  return {
    ctx: ctxObj as unknown as CanvasRenderingContext2D,
    paints,
    arcs,
    ellipses,
    vertices,
    curves,
    fonts,
    fills,
    strokes,
    get beziers() {
      return beziers;
    },
    get quadratics() {
      return quadratics;
    },
    nonFiniteCalls,
    domainViolations,
    saveDepth: () => depth,
    minSaveDepth: () => minDepth,
  };
}

function assertCleanCanvas(rec: TestRecorder, label: string): void {
  expect(rec.nonFiniteCalls, `${label}: non-finite canvas coords`).toEqual([]);
  expect(rec.domainViolations, `${label}: domain violations`).toEqual([]);
  expect(rec.saveDepth(), `${label}: balanced save/restore`).toBe(0);
  expect(rec.minSaveDepth(), `${label}: save stack underflow`).toBe(0);
  for (const font of rec.fonts) {
    const px = parseFontPx(font);
    if (px > 0) {
      expect(px, `${label}: font >= 12px`).toBeGreaterThanOrEqual(VIEWPORT.minFontPx);
    }
  }
  for (const p of rec.paints) {
    expect(isPureWhite(p.style), `${label}: strictly zero #FFFFFF`).toBe(false);
  }
}

function isolateStageKind(dir: BattleVfxDirector, kind: string): void {
  const internal = getInternals(dir);
  internal.stageEffects = internal.stageEffects.filter((e) => e.kind === kind);
  internal.activeParticleCount = 0;
  for (const p of internal.particles) {
    p.active = false;
  }
}

function serializeStrokeGeometry(stroke: PaintOpRecord): string {
  const segs = stroke.segments.map(
    (s) => `${s.x0.toFixed(2)},${s.y0.toFixed(2)}->${s.x1.toFixed(2)},${s.y1.toFixed(2)}`,
  );
  const arcs = stroke.arcs.map(
    (a) =>
      `arc(${a.worldX.toFixed(2)},${a.worldY.toFixed(2)},r=${a.worldRadius.toFixed(2)},${a.startAngle.toFixed(3)}..${a.endAngle.toFixed(3)})`,
  );
  return [...segs, ...arcs].join('|');
}

function findBalancedClose(
  source: string,
  openIdx: number,
  openChar: string,
  closeChar: string,
): number {
  let depth = 0;
  let inSingle = false;
  let inDouble = false;
  let inTemplate = false;
  let inLineComment = false;
  let inBlockComment = false;
  for (let i = openIdx; i < source.length; i += 1) {
    const ch = source[i]!;
    const next = source[i + 1] ?? '';
    if (inLineComment) {
      if (ch === '\n') inLineComment = false;
      continue;
    }
    if (inBlockComment) {
      if (ch === '*' && next === '/') {
        inBlockComment = false;
        i += 1;
      }
      continue;
    }
    if (inSingle) {
      if (ch === '\\') i += 1;
      else if (ch === "'") inSingle = false;
      continue;
    }
    if (inDouble) {
      if (ch === '\\') i += 1;
      else if (ch === '"') inDouble = false;
      continue;
    }
    if (inTemplate) {
      if (ch === '\\') i += 1;
      else if (ch === '`') inTemplate = false;
      continue;
    }
    if (ch === '/' && next === '/') {
      inLineComment = true;
      i += 1;
      continue;
    }
    if (ch === '/' && next === '*') {
      inBlockComment = true;
      i += 1;
      continue;
    }
    if (ch === "'") {
      inSingle = true;
      continue;
    }
    if (ch === '"') {
      inDouble = true;
      continue;
    }
    if (ch === '`') {
      inTemplate = true;
      continue;
    }
    if (ch === openChar) depth += 1;
    else if (ch === closeChar) {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function skipWsAndComments(source: string, startIdx: number): number {
  let i = startIdx;
  while (i < source.length) {
    const ch = source[i]!;
    const next = source[i + 1] ?? '';
    if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n') {
      i += 1;
      continue;
    }
    if (ch === '/' && next === '/') {
      i += 2;
      while (i < source.length && source[i] !== '\n') i += 1;
      continue;
    }
    if (ch === '/' && next === '*') {
      i += 2;
      while (i + 1 < source.length && !(source[i] === '*' && source[i + 1] === '/')) i += 1;
      i += 2;
      continue;
    }
    break;
  }
  return i;
}

function extractBalancedMethodBody(source: string, signature: string): string | null {
  const sigIdx = source.indexOf(signature);
  if (sigIdx < 0) return null;
  const openParen = source.indexOf('(', sigIdx);
  if (openParen < 0) return null;
  const closeParen = findBalancedClose(source, openParen, '(', ')');
  if (closeParen < 0) return null;
  let cursor = skipWsAndComments(source, closeParen + 1);
  while (cursor < source.length) {
    const ch = source[cursor]!;
    if (ch === '(') {
      const end = findBalancedClose(source, cursor, '(', ')');
      if (end < 0) return null;
      cursor = skipWsAndComments(source, end + 1);
      continue;
    }
    if (ch === '[') {
      const end = findBalancedClose(source, cursor, '[', ']');
      if (end < 0) return null;
      cursor = skipWsAndComments(source, end + 1);
      continue;
    }
    if (ch === '<') {
      const end = findBalancedClose(source, cursor, '<', '>');
      if (end < 0) return null;
      cursor = skipWsAndComments(source, end + 1);
      continue;
    }
    if (ch === '{') {
      const closeBrace = findBalancedClose(source, cursor, '{', '}');
      if (closeBrace < 0) return null;
      const afterIdx = skipWsAndComments(source, closeBrace + 1);
      const afterCh = source[afterIdx] ?? '';
      const afterTwo = source.slice(afterIdx, afterIdx + 2);
      if (
        afterCh === '{' ||
        afterCh === '|' ||
        afterCh === '&' ||
        afterCh === '[' ||
        afterTwo === '=>'
      ) {
        cursor = afterIdx;
        continue;
      }
      return source.slice(cursor, closeBrace + 1);
    }
    cursor += 1;
  }
  return null;
}

function segmentIntersectsBox(
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  left: number,
  right: number,
  top: number,
  bottom: number,
): boolean {
  for (let i = 0; i <= 8; i += 1) {
    const u = i / 8;
    const px = x0 + (x1 - x0) * u;
    const py = y0 + (y1 - y0) * u;
    if (px >= left && px <= right && py >= top && py <= bottom) {
      return true;
    }
  }
  return false;
}

function quadIntersectsBox(
  q: { readonly x0: number; readonly y0: number; readonly cpx: number; readonly cpy: number; readonly x1: number; readonly y1: number },
  left: number,
  right: number,
  top: number,
  bottom: number,
): boolean {
  for (let i = 0; i <= 12; i += 1) {
    const u = i / 12;
    const inv = 1 - u;
    const px = inv * inv * q.x0 + 2 * inv * u * q.cpx + u * u * q.x1;
    const py = inv * inv * q.y0 + 2 * inv * u * q.cpy + u * u * q.y1;
    if (px >= left && px <= right && py >= top && py <= bottom) {
      return true;
    }
  }
  return false;
}

describe('R11 Track A — Moment 1: Active Swap Trajectory Ribbon & Landing Chevron (swap_pedestal)', () => {
  it('draws dual-strand swap arc + traveling chevron connecting back slot to front pedestal in full mode across all 5 elements + untyped, with 0 extra particles/shakes/flashes, 0 #FFF6DF/#FFFFFF, 0 metal curves, and strict HUD/telemetry clearance', () => {
    const backSlots: ReadonlyArray<{ readonly label: string; readonly pos: Point2D }> = [
      { label: 'slot2', pos: BATTLE_STAGE_SLOTS.allyBackSlots[0] },
      { label: 'slot3', pos: BATTLE_STAGE_SLOTS.allyBackSlots[1] },
    ];
    const elementCases: ReadonlyArray<ElementId | undefined> = [...ALL_ELEMENTS, undefined];

    for (const slot of backSlots) {
      for (const element of elementCases) {
        const tag = `${slot.label}_${element ?? 'untyped'}`;
        const dir = new BattleVfxDirector({ reducedMotion: false, reducedStimulus: false });
        dir.trigger(
          makeEvent({
            id: `r11_swap_${tag}`,
            kind: 'swap',
            sourceId: 'ally_1',
            targetId: 'ally_3',
            value: 1,
          }),
          {
            sourcePos: BATTLE_FIXED_ANCHORS.swapLanding,
            targetPos: slot.pos,
            ...(element !== undefined ? { element } : {}),
          },
        );

        // Zero extra particles (locked parity = 6), zero camera shake, exact 1 StageEffect (swap_pedestal), zero impact_flash
        const internals = getInternals(dir);
        expect(dir.getActiveParticleCount(), `${tag}: swap particle budget stays exact 6`).toBe(6);
        expect(internals.shakes.length, `${tag}: swap emits 0 camera shake`).toBe(0);
        expect(internals.stageEffects.length, `${tag}: swap consumes exact 1 StageEffect`).toBe(1);
        expect(internals.stageEffects[0]!.kind).toBe('swap_pedestal');
        expect(
          internals.stageEffects[0]!.element ?? null,
          `${tag}: swap_pedestal records passed element`,
        ).toBe(element ?? null);

        // Isolate swap_pedestal stage geometry
        isolateStageKind(dir, 'swap_pedestal');

        // Early frame (t = 50/340 ≈ 0.147)
        dir.update(0.05);
        const recEarly = createRecorder();
        dir.draw(recEarly.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
        assertCleanCanvas(recEarly, `${tag} early`);

        // Late frame (t = 200/340 ≈ 0.588)
        dir.update(0.15);
        const recLate = createRecorder();
        dir.draw(recLate.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
        assertCleanCanvas(recLate, `${tag} late`);

        for (const [frameLabel, rec] of [
          ['early', recEarly],
          ['late', recLate],
        ] as const) {
          // 0 #FFF6DF and 0 #FFFFFF across entire swap_pedestal draw
          for (const p of rec.paints) {
            expect(isWarmIvory(p.style), `${tag} ${frameLabel}: 0 #FFF6DF`).toBe(false);
            expect(isPureWhite(p.style), `${tag} ${frameLabel}: 0 #FFFFFF`).toBe(false);
          }

          // Strictly 0 extra fills on the trajectory ribbon (only the 4 existing pedestal diamond notches use fill)
          expect(rec.fills.length, `${tag} ${frameLabel}: 0 extra fills beyond 4 pedestal notches`).toBe(4);

          // Trajectory strokes span from the back-row slot lane (x < 330) toward front landing pedestal (x > 380)
          const ribbonStrokes = rec.strokes.filter((s) => s.ellipses.length === 0);
          expect(
            ribbonStrokes.length,
            `${tag} ${frameLabel}: must draw dual-strand ribbon + chevron strokes`,
          ).toBeGreaterThanOrEqual(4);

          const allRibbonXs: number[] = [];
          const allRibbonYs: number[] = [];
          for (const st of ribbonStrokes) {
            for (const seg of st.segments) {
              allRibbonXs.push(seg.x0, seg.x1);
              allRibbonYs.push(seg.y0, seg.y1);
            }
            for (const q of st.curves) {
              allRibbonXs.push(q.x0, q.cpx, q.x1);
              allRibbonYs.push(q.y0, q.cpy, q.y1);
            }
          }
          expect(allRibbonXs.length, `${tag} ${frameLabel}: ribbon must emit world coordinates`).toBeGreaterThan(0);
          const minX = Math.min(...allRibbonXs);
          const maxX = Math.max(...allRibbonXs);
          const minY = Math.min(...allRibbonYs);
          const maxY = Math.max(...allRibbonYs);

          // Bridges open lane from back slot (auxX <= 256) to front landing (sourceX = 430)
          expect(minX, `${tag} ${frameLabel}: trajectory must start near back slot`).toBeLessThan(310);
          expect(maxX, `${tag} ${frameLabel}: trajectory must reach toward front pedestal`).toBeGreaterThan(390);

          // Strict clearance from top HUD (y > 60), bottom dock (y < 572), [2]/[3] badges, and allyFront telemetry ribbon (y: 390..424)
          expect(minY, `${tag} ${frameLabel}: clear top HUD (y > 60)`).toBeGreaterThan(60);
          expect(maxY, `${tag} ${frameLabel}: clear allyFront telemetry ribbon (y < 390)`).toBeLessThan(390);
          expect(maxY, `${tag} ${frameLabel}: clear bottom dock (y < 572)`).toBeLessThan(572);
          for (const st of ribbonStrokes) {
            for (const seg of st.segments) {
              expect(
                segmentIntersectsBox(seg.x0, seg.y0, seg.x1, seg.y1, 182, 210, 274, 292),
                `${tag} ${frameLabel}: ribbon segment must clear [2] badge`,
              ).toBe(false);
              expect(
                segmentIntersectsBox(seg.x0, seg.y0, seg.x1, seg.y1, 242, 270, 370, 388),
                `${tag} ${frameLabel}: ribbon segment must clear [3] badge`,
              ).toBe(false);
            }
            for (const q of st.curves) {
              expect(
                quadIntersectsBox(q, 182, 210, 274, 292),
                `${tag} ${frameLabel}: ribbon curve must clear [2] badge`,
              ).toBe(false);
              expect(
                quadIntersectsBox(q, 242, 270, 370, 388),
                `${tag} ${frameLabel}: ribbon curve must clear [3] badge`,
              ).toBe(false);
            }
          }

          // Metal uses strictly mitered straight segments (0 curves); non-metal uses smooth quadratic arc
          if (element === 'metal') {
            expect(rec.quadratics, `${tag} ${frameLabel}: metal swap must emit 0 quadraticCurveTo`).toBe(0);
            expect(rec.beziers, `${tag} ${frameLabel}: metal swap must emit 0 bezierCurveTo`).toBe(0);
          } else {
            expect(rec.quadratics, `${tag} ${frameLabel}: non-metal full swap uses curved arc`).toBeGreaterThanOrEqual(2);
          }

          // Semantic tinting: typed inner highlight/chevron uses ELEMENT_COLORS[element], outer anchor uses jade;
          // untyped falls back to jade + gold (amberBright)
          const expectedInner = element !== undefined ? ELEMENT_COLORS[element] : PALETTE.amberBright;
          expect(
            ribbonStrokes.some((s) => isHexColorStyle(s.style, expectedInner)),
            `${tag} ${frameLabel}: ribbon/chevron must use inner accent ${expectedInner}`,
          ).toBe(true);
          expect(
            ribbonStrokes.some(
              (s) => isHexColorStyle(s.style, PALETTE.jadeMid) || isHexColorStyle(s.style, PALETTE.jadeBright),
            ),
            `${tag} ${frameLabel}: ribbon must keep readable jade outer anchor strand`,
          ).toBe(true);
        }

        // Traveling chevron arrowhead advances along +X from early (50ms) to late (200ms)
        const findChevronMaxX = (rec: TestRecorder): number => {
          const ribbonStrokes = rec.strokes.filter((s) => s.ellipses.length === 0 && s.curves.length === 0);
          // Filter compact 2-segment chevron strokes (segment lengths < 24px, excluding long beveled metal strands)
          const chevronSegs = ribbonStrokes.flatMap((s) =>
            s.segments.filter((seg) => Math.hypot(seg.x1 - seg.x0, seg.y1 - seg.y0) < 24),
          );
          expect(chevronSegs.length, `${tag}: expected compact traveling chevron segments`).toBeGreaterThanOrEqual(2);
          return Math.max(...chevronSegs.map((seg) => Math.max(seg.x0, seg.x1)));
        };
        const earlyTipX = findChevronMaxX(recEarly);
        const lateTipX = findChevronMaxX(recLate);
        expect(
          lateTipX,
          `${tag}: traveling chevron must advance toward front pedestal (${earlyTipX.toFixed(1)} -> ${lateTipX.toFixed(1)})`,
        ).toBeGreaterThan(earlyTipX + 25);
      }
    }
  });

  it('skips trajectory ribbon cleanly when swap endpoints are coincident (< 24px apart)', () => {
    const dir = new BattleVfxDirector({ reducedMotion: false, reducedStimulus: false });
    dir.trigger(
      makeEvent({ id: 'r11_swap_coincident', kind: 'swap', sourceId: 'ally_1', targetId: 'ally_2', value: 1 }),
      {
        sourcePos: BATTLE_FIXED_ANCHORS.swapLanding,
        targetPos: { x: BATTLE_FIXED_ANCHORS.swapLanding.x - 10, y: BATTLE_FIXED_ANCHORS.swapLanding.y },
        element: 'fire',
      },
    );
    isolateStageKind(dir, 'swap_pedestal');
    dir.update(0.08);
    const rec = createRecorder();
    dir.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    assertCleanCanvas(rec, 'coincident swap');
    const ribbonStrokes = rec.strokes.filter((s) => s.ellipses.length === 0);
    expect(ribbonStrokes.length, 'coincident swap (< 24px) must skip trajectory ribbon').toBe(0);
  });

  it('keeps swap trajectory 100% statically frozen under reducedStimulus (alpha <= 0.34) and minimal static chevron under reducedMotion (0 fills, alpha <= 0.30), and handles minimal Canvas2D mocks safely', () => {
    const serializeVertices = (rec: TestRecorder): string[] =>
      rec.vertices.map((v) => `${v.op}:${v.x.toFixed(2)},${v.y.toFixed(2)}`);
    const serializeEllipses = (rec: TestRecorder): string[] =>
      rec.ellipses.map((e) => `${e.worldX.toFixed(2)},${e.worldY.toFixed(2)},${e.worldRx.toFixed(2)}x${e.worldRy.toFixed(2)}`);

    for (const slot of [
      { label: 'slot2', pos: BATTLE_STAGE_SLOTS.allyBackSlots[0] },
      { label: 'slot3', pos: BATTLE_STAGE_SLOTS.allyBackSlots[1] },
    ] as const) {
      for (const element of ['metal', 'water', undefined] as const) {
        const label = `${slot.label}_${element ?? 'untyped'}`;

        // 1. reducedStimulus (rs && !rm): static connector line + static chevron at exact alpha peak t=0.18 (61.2ms), alpha <= 0.34, frozen vertices & ellipses
        const rsDir = new BattleVfxDirector({ reducedMotion: false, reducedStimulus: true, maxParticles: 0 });
        rsDir.trigger(
          makeEvent({ id: `r11_swap_rs_${label}`, kind: 'swap', sourceId: 'ally_1', targetId: 'ally_3', value: 1 }),
          {
            sourcePos: BATTLE_FIXED_ANCHORS.swapLanding,
            targetPos: slot.pos,
            ...(element !== undefined ? { element } : {}),
          },
        );
        rsDir.update(0.0612); // exact peak t = 61.2 / 340 = 0.18
        const rsRec1 = createRecorder();
        rsDir.draw(rsRec1.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
        assertCleanCanvas(rsRec1, `rs swap ${label} t1`);

        rsDir.update(0.1788);
        const rsRec2 = createRecorder();
        rsDir.draw(rsRec2.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
        assertCleanCanvas(rsRec2, `rs swap ${label} t2`);

        expect(serializeVertices(rsRec2), `rs swap ${label}: vertices strictly frozen`).toEqual(serializeVertices(rsRec1));
        expect(serializeEllipses(rsRec2), `rs swap ${label}: ellipses strictly frozen`).toEqual(serializeEllipses(rsRec1));
        const rsRibbon1 = rsRec1.strokes.filter((s) => s.ellipses.length === 0);
        expect(rsRibbon1.length, `rs swap ${label}: must draw static connector + chevron`).toBeGreaterThanOrEqual(2);
        for (const st of rsRibbon1) {
          expect(st.effectiveAlpha, `rs swap ${label}: connector/chevron peak alpha <= 0.34`).toBeLessThanOrEqual(0.34 + 1e-4);
          expect(isWarmIvory(st.style)).toBe(false);
        }
        const rsXs = rsRibbon1.flatMap((s) => s.segments.flatMap((seg) => [seg.x0, seg.x1]));
        expect(Math.min(...rsXs), `rs swap ${label}: connector starts near back slot`).toBeLessThan(310);

        // 2. reducedMotion (rm): 0 fills, static landing ring + faint static directional chevron at exact peak t=0.18 (alpha <= 0.30)
        const rmDir = new BattleVfxDirector({ reducedMotion: true, reducedStimulus: false, maxParticles: 0 });
        rmDir.trigger(
          makeEvent({ id: `r11_swap_rm_${label}`, kind: 'swap', sourceId: 'ally_1', targetId: 'ally_3', value: 1 }),
          {
            sourcePos: BATTLE_FIXED_ANCHORS.swapLanding,
            targetPos: slot.pos,
            ...(element !== undefined ? { element } : {}),
          },
        );
        rmDir.update(0.0612); // exact peak t = 0.18
        const rmRec1 = createRecorder();
        rmDir.draw(rmRec1.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
        assertCleanCanvas(rmRec1, `rm swap ${label} t1`);

        rmDir.update(0.1788);
        const rmRec2 = createRecorder();
        rmDir.draw(rmRec2.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
        assertCleanCanvas(rmRec2, `rm swap ${label} t2`);

        expect(rmRec1.fills.length, `rm swap ${label}: strictly 0 fills`).toBe(0);
        expect(serializeVertices(rmRec2), `rm swap ${label}: vertices strictly frozen`).toEqual(serializeVertices(rmRec1));
        expect(serializeEllipses(rmRec2), `rm swap ${label}: ellipses strictly frozen`).toEqual(serializeEllipses(rmRec1));
        const rmLaneStrokes = rmRec1.strokes.filter(
          (s) => s.ellipses.length === 0 && s.segments.some((seg) => Math.min(seg.x0, seg.x1) < 375),
        );
        expect(rmLaneStrokes.length, `rm swap ${label}: must draw faint static directional chevron`).toBeGreaterThanOrEqual(1);
        for (const st of rmLaneStrokes) {
          expect(st.effectiveAlpha, `rm swap ${label}: chevron peak alpha <= 0.30`).toBeLessThanOrEqual(0.30 + 1e-4);
          expect(isWarmIvory(st.style)).toBe(false);
        }

        // 3. Minimal Canvas2D mock safety (lacking quadraticCurveTo, ellipse, setLineDash)
        const fullDir = new BattleVfxDirector({ reducedMotion: false, reducedStimulus: false, maxParticles: 0 });
        fullDir.trigger(
          makeEvent({ id: `r11_swap_min_${label}`, kind: 'swap', sourceId: 'ally_1', targetId: 'ally_2', value: 1 }),
          {
            sourcePos: BATTLE_FIXED_ANCHORS.swapLanding,
            targetPos: slot.pos,
            ...(element !== undefined ? { element } : {}),
          },
        );
        fullDir.update(0.08);
        const minRec = createRecorder({ minimal: true });
        fullDir.draw(minRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
        assertCleanCanvas(minRec, `minimal swap ${label}`);
        expect(minRec.strokes.length).toBeGreaterThanOrEqual(4);
      }
    }
  });
});

describe('R11 Track A — Moment 2: Calm-Mode Plain-Hit Static Elemental Hit-Tick & Single-Layer Restraint', () => {
  it('draws a strictly static, stroke-only, low-alpha (<= 0.42), element-distinct hit-tick under reducedMotion across front & back slots without double-stacking under reducedStimulus', () => {
    const slotCases: ReadonlyArray<{ readonly label: string; readonly pos: Point2D; readonly isBack: boolean }> = [
      { label: 'foeFront', pos: BATTLE_STAGE_SLOTS.foeFront, isBack: false },
      { label: 'foeBack0', pos: BATTLE_STAGE_SLOTS.foeBackSlots[0], isBack: true },
      { label: 'foeBack1', pos: BATTLE_STAGE_SLOTS.foeBackSlots[1], isBack: true },
    ];
    const hitTickSignatures = new Set<string>();

    for (const slot of slotCases) {
      for (const element of ALL_ELEMENTS) {
        const tag = `rm_${slot.label}_${element}`;
        const dir = new BattleVfxDirector({
          reducedMotion: true,
          reducedStimulus: false,
          maxParticles: 0,
        });
        const ctx: VfxTriggerContext = {
          sourcePos: BATTLE_STAGE_SLOTS.allyFront,
          targetPos: slot.pos,
          element,
          skillTier: 'light',
        };
        dir.trigger(
          makeEvent({ id: `r11_calm_hit_${tag}`, kind: 'hit', value: 16, effectiveness: 'neutral' }),
          ctx,
        );

        const internals = getInternals(dir);
        expect(internals.stageEffects.some((e) => e.kind === 'impact_flash'), `${tag}: 0 impact_flash`).toBe(false);
        expect(internals.stageEffects.length, `${tag}: exact 4 StageEffect slots (0 extra)`).toBe(4);
        expect(dir.getActiveParticleCount(), `${tag}: 0 particles`).toBe(0);
        expect(dir.getCameraOffset(), `${tag}: 0 camera shake`).toEqual({ x: 0, y: 0 });

        isolateStageKind(dir, 'strike_arc');
        const strike = internals.stageEffects[0]!;
        expect(strike.kind).toBe('strike_arc');
        const maxAllowedR = slot.isBack ? 24 : 34 * strike.scale;

        const captureAtAge = (ageMs: number): TestRecorder => {
          strike.ageMs = ageMs;
          const rec = createRecorder();
          dir.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
          assertCleanCanvas(rec, `${tag} age=${ageMs}ms`);
          return rec;
        };

        const recEarly = captureAtAge(60);
        const recMid = captureAtAge(140);
        const recPostLever1 = captureAtAge(175);
        const recExpired = captureAtAge(220);

        // Strictly stroke-only: zero extra fills compared to expired baseline
        expect(recEarly.fills.length, `${tag}: calm hit-tick must add 0 fills`).toBe(recExpired.fills.length);
        expect(recPostLever1.fills.length, `${tag}: calm hit-tick at 175ms adds 0 fills`).toBe(recExpired.fills.length);

        // Strictly +1 static elemental hit-tick stroke during t <= 0.72, expiring cleanly after 0.72
        expect(recEarly.strokes.length, `${tag}: early (60ms) renders +1 static hit-tick`).toBe(recExpired.strokes.length + 1);
        expect(recMid.strokes.length, `${tag}: mid (140ms) keeps +1 static hit-tick`).toBe(recExpired.strokes.length + 1);
        expect(recPostLever1.strokes.length, `${tag}: 175ms (t=0.625 <= 0.72) keeps +1 static hit-tick`).toBe(recExpired.strokes.length + 1);

        const tickIdx = recExpired.strokes.length;
        const tickEarly = recEarly.strokes[tickIdx]!;
        const tickMid = recMid.strokes[tickIdx]!;
        const tick175 = recPostLever1.strokes[tickIdx]!;

        expect(isWarmIvory(tickEarly.style), `${tag}: hit-tick 0 #FFF6DF`).toBe(false);
        expect(isPureWhite(tickEarly.style), `${tag}: hit-tick 0 #FFFFFF`).toBe(false);
        expect(
          isHexColorStyle(tickEarly.style, ELEMENT_COLORS[element]),
          `${tag}: hit-tick must use ELEMENT_COLORS.${element}`,
        ).toBe(true);
        expect(tickEarly.effectiveAlpha, `${tag}: early hit-tick alpha <= 0.42`).toBeLessThanOrEqual(0.42 + 1e-4);
        expect(tickEarly.effectiveAlpha, `${tag}: early hit-tick visible (> 0.15)`).toBeGreaterThan(0.15);
        expect(tickMid.effectiveAlpha, `${tag}: mid (140ms) visible (> 0.08)`).toBeGreaterThan(0.08);
        expect(tickMid.effectiveAlpha, `${tag}: mid hit-tick alpha <= 0.42`).toBeLessThanOrEqual(0.42 + 1e-4);
        expect(tick175.effectiveAlpha, `${tag}: 175ms hit-tick fades down`).toBeLessThan(tickEarly.effectiveAlpha);

        // Strictly static geometry across timestamps
        const sigEarly = serializeStrokeGeometry(tickEarly);
        const sigMid = serializeStrokeGeometry(tickMid);
        const sig175 = serializeStrokeGeometry(tick175);
        expect(sigEarly.length, `${tag}: hit-tick emits concrete geometry`).toBeGreaterThan(0);
        expect(sigMid, `${tag}: hit-tick strictly static (60ms vs 140ms)`).toBe(sigEarly);
        expect(sig175, `${tag}: hit-tick strictly static (60ms vs 175ms)`).toBe(sigEarly);
        if (!slot.isBack) {
          hitTickSignatures.add(sigEarly);
        }

        // Strict spatial clearance across front (foePrimaryPlate <= 219, target-lock pill >= 382) and back ([J]/[K] pill <= 288, mini-plate >= 384)
        for (const seg of tickEarly.segments) {
          const r0 = Math.hypot(seg.x0 - slot.pos.x, seg.y0 - slot.pos.y);
          const r1 = Math.hypot(seg.x1 - slot.pos.x, seg.y1 - slot.pos.y);
          expect(r0, `${tag}: hit-tick vertex within maxR`).toBeLessThanOrEqual(maxAllowedR + 0.05);
          expect(r1, `${tag}: hit-tick vertex within maxR`).toBeLessThanOrEqual(maxAllowedR + 0.05);
          const segMinY = Math.min(seg.y0, seg.y1);
          const segMaxY = Math.max(seg.y0, seg.y1);
          if (slot.isBack) {
            expect(segMinY, `${tag}: clear [J]/[K] snipe pill (y > 288)`).toBeGreaterThan(288);
            expect(segMaxY, `${tag}: clear back mini-plate (y < 384)`).toBeLessThan(384);
          } else {
            expect(segMinY, `${tag}: clear foePrimaryPlate sub-ribbon (y > 219)`).toBeGreaterThan(219);
            expect(segMaxY, `${tag}: clear foeFront target-lock pill (y < 382)`).toBeLessThan(382);
          }
        }
        for (const a of tickEarly.arcs) {
          const maxEdge = Math.hypot(a.worldX - slot.pos.x, a.worldY - slot.pos.y) + a.worldRadius;
          expect(maxEdge, `${tag}: hit-tick arc within maxR`).toBeLessThanOrEqual(maxAllowedR + 0.05);
          if (slot.isBack) {
            expect(a.worldY - a.worldRadius, `${tag}: water arc clears [J]/[K] pill`).toBeGreaterThan(288);
            expect(a.worldY + a.worldRadius, `${tag}: water arc clears back mini-plate`).toBeLessThan(384);
          } else {
            expect(a.worldY - a.worldRadius, `${tag}: water arc clears foePrimaryPlate`).toBeGreaterThan(219);
            expect(a.worldY + a.worldRadius, `${tag}: water arc clears target-lock pill`).toBeLessThan(382);
          }
        }

        // Per-element geometric contracts on foeFront
        if (!slot.isBack) {
          if (element === 'metal') {
            expect(tickEarly.arcs.length, `${tag}: metal hit-tick emits 0 arcs`).toBe(0);
            expect(tickEarly.curves.length, `${tag}: metal hit-tick emits 0 curves`).toBe(0);
            expect(recEarly.quadratics, `${tag}: metal strike emits 0 quadratics`).toBe(0);
            expect(recEarly.beziers, `${tag}: metal strike emits 0 beziers`).toBe(0);
            expect(tickEarly.lineCap, `${tag}: metal hit-tick uses crisp butt lineCap`).toBe('butt');
            expect(tickEarly.segments.length, `${tag}: metal X-notch has >= 4 straight segments`).toBeGreaterThanOrEqual(4);
          } else if (element === 'water') {
            expect(tickEarly.arcs.length, `${tag}: water hit-tick uses concentric static half-arcs`).toBeGreaterThanOrEqual(2);
            // Verify full draw on minimal Canvas2D mock (lacking ellipse/quadraticCurveTo/bezierCurveTo/setLineDash)
            strike.ageMs = 60;
            const minRec = createRecorder({ minimal: true });
            expect(() => dir.draw(minRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world')).not.toThrow();
            assertCleanCanvas(minRec, `${tag} minimal water`);
            // Explicitly verify drawCalmElementalHitTick's own omitArc polygonal fallback (vfx.ts water no-arc branch)
            const noArcRec = createRecorder({ minimal: true, omitArc: true });
            const drawTickFn = (
              dir as unknown as {
                drawCalmElementalHitTick(
                  ctx: CanvasRenderingContext2D,
                  el: ElementId,
                  scale: number,
                  backRow: boolean,
                  t: number,
                  alpha: number,
                ): void;
              }
            ).drawCalmElementalHitTick;
            expect(() => drawTickFn.call(dir, noArcRec.ctx, 'water', strike.scale, false, 60 / 280, 1)).not.toThrow();
            assertCleanCanvas(noArcRec, `${tag} omitArc water`);
            expect(noArcRec.strokes.length, `${tag}: omitArc water fallback emits 1 stroke`).toBe(1);
            expect(noArcRec.strokes[0]!.arcs.length, `${tag}: omitArc water fallback emits 0 arcs`).toBe(0);
            expect(noArcRec.strokes[0]!.segments.length, `${tag}: omitArc water fallback draws straight polyline`).toBeGreaterThanOrEqual(6);
          } else if (element === 'earth') {
            expect(tickEarly.arcs.length, `${tag}: earth hit-tick emits 0 arcs`).toBe(0);
            expect(tickEarly.segments.length, `${tag}: earth squared corner brackets have >= 8 segments`).toBeGreaterThanOrEqual(8);
            for (const seg of tickEarly.segments) {
              const isOrtho = Math.abs(seg.x1 - seg.x0) < 0.01 || Math.abs(seg.y1 - seg.y0) < 0.01;
              expect(isOrtho, `${tag}: earth corner bracket ticks must be orthogonal`).toBe(true);
            }
          } else if (element === 'fire') {
            expect(tickEarly.arcs.length, `${tag}: fire hit-tick emits 0 arcs`).toBe(0);
            const minTickY = Math.min(...tickEarly.segments.flatMap((s) => [s.y0, s.y1]));
            expect(minTickY, `${tag}: fire twin V-notches point sharply upward`).toBeLessThan(slot.pos.y - 14);
          } else if (element === 'wood') {
            expect(tickEarly.arcs.length, `${tag}: wood hit-tick emits 0 arcs`).toBe(0);
            expect(tickEarly.segments.length, `${tag}: wood twin diagonal notches have >= 4 segments`).toBeGreaterThanOrEqual(4);
          }
        }
      }
    }

    // All 5 elements produce pairwise distinct hit-tick silhouettes
    expect(hitTickSignatures.size, 'all 5 elements emit 5 distinct reducedMotion hit-tick silhouettes').toBe(5);

    // Under reducedStimulus (rs && !rm): strictly 1 static Lever-1 contact mark (ZERO double-stacking with drawCalmElementalHitTick!)
    for (const element of ALL_ELEMENTS) {
      const rsDir = new BattleVfxDirector({ reducedMotion: false, reducedStimulus: true, maxParticles: 0 });
      rsDir.trigger(
        makeEvent({ id: `r11_rs_single_${element}`, kind: 'hit', value: 16, effectiveness: 'neutral' }),
        { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: BATTLE_STAGE_SLOTS.foeFront, element, skillTier: 'light' },
      );
      isolateStageKind(rsDir, 'strike_arc');
      const rsStrike = getInternals(rsDir).stageEffects[0]!;
      rsStrike.ageMs = 60;
      const rsEarly = createRecorder();
      rsDir.draw(rsEarly.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      rsStrike.ageMs = 220;
      const rsExpired = createRecorder();
      rsDir.draw(rsExpired.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      expect(
        rsEarly.strokes.length,
        `rs ${element}: must emit strictly 1 static Lever-1 contact mark (no double-stacking)`,
      ).toBe(rsExpired.strokes.length + 1);
      expect(rsEarly.strokes.at(-1)!.effectiveAlpha).toBeLessThanOrEqual(0.36 + 1e-4);
    }
  });

  it('suppresses drawCalmElementalHitTick on shielded/0-HP-blocked/pierce hits, resisted disadvantage hits, and staggered calm multi-hit follow-ups', () => {
    for (const element of ['metal', 'water', 'fire'] as const) {
      // Baseline: expired strike_arc (no hit-tick)
      const makeStrike = (
        overrides: Partial<BattleEventView>,
        ctxOverrides: Partial<VfxTriggerContext>,
      ): { dir: BattleVfxDirector; rec: TestRecorder } => {
        const dir = new BattleVfxDirector({ reducedMotion: true, reducedStimulus: false, maxParticles: 0 });
        dir.trigger(
          makeEvent({ id: `r11_neg_${element}_${overrides.id ?? 'base'}`, kind: 'hit', value: 16, effectiveness: 'neutral', ...overrides }),
          {
            sourcePos: BATTLE_STAGE_SLOTS.allyFront,
            targetPos: BATTLE_STAGE_SLOTS.foeFront,
            element,
            skillTier: 'light',
            ...ctxOverrides,
          },
        );
        isolateStageKind(dir, 'strike_arc');
        const strike = getInternals(dir).stageEffects[0]!;
        strike.ageMs = 60;
        const rec = createRecorder();
        dir.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
        assertCleanCanvas(rec, `neg ${element} ${overrides.id ?? 'base'}`);
        return { dir, rec };
      };

      const plain = makeStrike({ id: 'plain' }, {});
      const shieldedBlocked = makeStrike({ id: 'blocked0', value: 0 }, { shieldAbsorbed: 12 });
      const shieldedPartial = makeStrike({ id: 'partial', value: 6 }, { shieldAbsorbed: 8 });
      const shieldPierce = makeStrike({ id: 'pierce', value: 16 }, { piercesShield: true });
      const disadvantage = makeStrike({ id: 'dis', value: 9, effectiveness: 'disadvantage' }, {});
      const multiFollowUp = makeStrike({ id: 'mh1', value: 10 }, { multiHitIndex: 1, multiHitTotal: 3 });

      const expectedBaselineStrokes = plain.rec.strokes.length - 1;
      expect(shieldedBlocked.rec.strokes.length, `${element}: 0-HP blocked shielded hit skips calm hit-tick`).toBe(expectedBaselineStrokes);
      expect(shieldedPartial.rec.strokes.length, `${element}: partial shielded hit skips calm hit-tick`).toBe(expectedBaselineStrokes);
      expect(shieldPierce.rec.strokes.length, `${element}: piercesShield hit skips calm hit-tick`).toBe(expectedBaselineStrokes);
      expect(disadvantage.rec.strokes.length, `${element}: resisted disadvantage hit skips calm hit-tick`).toBe(expectedBaselineStrokes);
      expect(multiFollowUp.rec.strokes.length, `${element}: multiHitIndex=1 follow-up skips calm hit-tick`).toBe(expectedBaselineStrokes);

      // Staggered 3-hit calm multi-hit (delayMs: 0, 45, 90): only Hit #0 draws hit-tick, zero opacity stacking > 0.42
      const mhDir = new BattleVfxDirector({ reducedMotion: true, reducedStimulus: false, maxParticles: 0 });
      for (let idx = 0; idx < 3; idx += 1) {
        mhDir.trigger(
          makeEvent({ id: `r11_mh_stagger_${element}_${idx}`, kind: 'hit', value: 10, effectiveness: 'neutral' }),
          {
            sourcePos: BATTLE_STAGE_SLOTS.allyFront,
            targetPos: BATTLE_STAGE_SLOTS.foeFront,
            element,
            skillTier: 'light',
            delayMs: idx * 45,
            multiHitIndex: idx,
            multiHitTotal: 3,
          },
        );
      }
      isolateStageKind(mhDir, 'strike_arc');
      mhDir.update(0.11); // all 3 strikes active simultaneously (110ms, 65ms, 20ms)
      const mhRec = createRecorder();
      mhDir.draw(mhRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      assertCleanCanvas(mhRec, `staggered mh ${element}`);
      const activeCount = getInternals(mhDir).stageEffects.filter((e) => e.ageMs >= 0).length;
      expect(activeCount).toBe(3);
      // Exactly 1 hit-tick total across all 3 active strikes (3 * baseline + 1, NOT +3!)
      expect(
        mhRec.strokes.length,
        `${element}: staggered 3-hit calm multi-hit draws strictly 1 hit-tick total (zero stacking)`,
      ).toBe(expectedBaselineStrokes * 3 + 1);
    }
  });

  it('preserves untyped strike_arc stroke count parity under reducedStimulus vs normal (locked fx-element-hits contract)', () => {
    const normDir = new BattleVfxDirector({ reducedMotion: false, reducedStimulus: false, maxParticles: 0 });
    const rsDir = new BattleVfxDirector({ reducedMotion: false, reducedStimulus: true, maxParticles: 0 });
    const ev = makeEvent({ id: 'r11_untyped_parity', kind: 'hit', value: 26, effectiveness: 'neutral' });
    const ctx: VfxTriggerContext = {
      sourcePos: BATTLE_STAGE_SLOTS.allyFront,
      targetPos: BATTLE_STAGE_SLOTS.foeFront,
    };
    normDir.trigger(ev, ctx);
    rsDir.trigger(ev, ctx);
    isolateStageKind(normDir, 'strike_arc');
    isolateStageKind(rsDir, 'strike_arc');

    const normRec = createRecorder();
    const rsRec = createRecorder();
    normDir.draw(normRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    rsDir.draw(rsRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    assertCleanCanvas(normRec, 'untyped norm');
    assertCleanCanvas(rsRec, 'untyped rs');

    expect(rsRec.strokes.length).toBe(normRec.strokes.length);
    for (let i = 0; i < normRec.strokes.length; i += 1) {
      expect(rsRec.strokes[i]!.effectiveAlpha).toBeLessThanOrEqual(
        normRec.strokes[i]!.effectiveAlpha * 0.72 + 1e-4,
      );
    }
  });

  it('keeps drawSwapPedestal and drawStrikeArc allocation-free (0 closures, 0 Math.random, 0 shadowBlur, 0 pure white)', () => {
    const vfxPath = path.resolve(process.cwd(), 'src/render/vfx.ts');
    const source = fs.readFileSync(vfxPath, 'utf8');

    for (const sig of [
      'private drawSwapPedestal(',
      'private drawSwapTrajectoryRibbon(',
      'private drawStrikeArc(',
      'private drawCalmElementalHitTick(',
    ]) {
      const body = extractBalancedMethodBody(source, sig);
      expect(body, `${sig} must exist in src/render/vfx.ts`).not.toBeNull();
      expect(body!.length, `${sig} body must be non-trivial (> 200 chars)`).toBeGreaterThan(200);
      expect(body!.match(/=>/g) ?? [], `${sig}: 0 arrow closures`).toEqual([]);
      expect(body, `${sig}: 0 Math.random`).not.toContain('Math.random');
      expect(body, `${sig}: 0 shadowBlur`).not.toContain('shadowBlur');
      expect(body, `${sig}: 0 pure white hex`).not.toMatch(/#ffffff\b/i);
    }
  });
});
