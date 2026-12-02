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
import { BattleVfxDirector } from '../src/render/vfx';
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
  readonly depth: number;
}

interface StrokeSegmentRecord {
  readonly x0: number;
  readonly y0: number;
  readonly x1: number;
  readonly y1: number;
  readonly style: PaintStyle;
  readonly effectiveAlpha: number;
  readonly lineCap: string;
  readonly depth: number;
}

interface RecordedArc {
  readonly worldX: number;
  readonly worldY: number;
  readonly worldRadius: number;
  readonly startAngle: number;
  readonly endAngle: number;
  readonly depth: number;
}

interface RecordedVertex {
  readonly x: number;
  readonly y: number;
  readonly depth: number;
  readonly op: 'moveTo' | 'lineTo' | 'quadraticCurveTo' | 'bezierCurveTo';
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

interface RecorderOptions {
  readonly minimal?: boolean;
  readonly omitArc?: boolean;
}

interface TestRecorder {
  readonly ctx: CanvasRenderingContext2D;
  readonly paints: PaintOpRecord[];
  readonly strokeSegments: StrokeSegmentRecord[];
  readonly arcs: RecordedArc[];
  readonly vertices: RecordedVertex[];
  readonly fonts: string[];
  readonly fills: PaintStyle[];
  readonly nonFiniteCalls: string[];
  readonly domainViolations: string[];
  readonly strokes: () => number;
  readonly lineTos: () => number;
  readonly beziers: () => number;
  readonly quadratics: () => number;
  readonly saveDepth: () => number;
  readonly minSaveDepth: () => number;
}

interface InternalStageEffect {
  readonly kind: string;
  readonly targetId: string | null;
  readonly element?: ElementId | null;
  readonly scale: number;
}

interface InternalCallout {
  readonly text: string;
  readonly x: number;
  readonly y: number;
  readonly fontSize: number;
  readonly durationMs: number;
  readonly banner: boolean;
  readonly element: ElementId | null;
  readonly ageMs: number;
}

interface DirectorInternals {
  stageEffects: InternalStageEffect[];
  hitFlashes: Array<{ unitId: string; ageMs: number; durationMs: number }>;
  callouts: InternalCallout[];
  computeCalloutOffsetY: (ageMs: number, durationMs: number) => number;
}

const ALL_ELEMENTS: readonly ElementId[] = ['metal', 'wood', 'water', 'fire', 'earth'];
const ALL_ELEMENT_SLOTS: readonly (ElementId | null)[] = [
  'metal',
  'wood',
  'water',
  'fire',
  'earth',
  null,
];

function getInternals(dir: BattleVfxDirector): DirectorInternals {
  return dir as unknown as DirectorInternals;
}

function makeEvent(
  overrides: Partial<BattleEventView> & { id: string; kind: BattleEventKind },
): BattleEventView {
  return {
    sourceId: 'ally_1',
    targetId: 'foe_1',
    value: 24,
    effectiveness: 'neutral',
    label: '',
    ...overrides,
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

function isWarmIvoryStyle(style: PaintStyle): boolean {
  if (typeof style !== 'string') {
    return style.stops.some((s) => isWarmIvoryStyle(s.color));
  }
  const low = style.trim().toLowerCase().replace(/\s+/g, '');
  return low === '#fff6df' || low.startsWith('rgba(255,246,223,') || low === 'rgb(255,246,223)';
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

function createRecorder(options: RecorderOptions = {}): TestRecorder {
  const minimal = options.minimal === true;
  const paints: PaintOpRecord[] = [];
  const strokeSegments: StrokeSegmentRecord[] = [];
  const arcs: RecordedArc[] = [];
  const vertices: RecordedVertex[] = [];
  const fonts: string[] = [];
  const fills: PaintStyle[] = [];
  const nonFiniteCalls: string[] = [];
  const domainViolations: string[] = [];

  let depth = 0;
  let minDepth = 0;
  let strokesCount = 0;
  let lineToCount = 0;
  let bezierCount = 0;
  let quadraticCount = 0;

  let curPathSegments: Array<{ x0: number; y0: number; x1: number; y1: number }> = [];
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
    if (kind === 'radial' && ((coords[2] ?? 0) < 0 || (coords[5] ?? 0) < 0)) {
      domainViolations.push(`radialGradient negative radius: ${coords.join(',')}`);
    }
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
      curPathSegments = [];
    },
    closePath() {},
    moveTo(x: number, y: number) {
      checkFinite('moveTo', [x, y]);
      const w = toWorld(x, y);
      penX = w.x;
      penY = w.y;
      vertices.push({ x: w.x, y: w.y, depth, op: 'moveTo' });
    },
    lineTo(x: number, y: number) {
      checkFinite('lineTo', [x, y]);
      lineToCount += 1;
      const w = toWorld(x, y);
      curPathSegments.push({ x0: penX, y0: penY, x1: w.x, y1: w.y });
      penX = w.x;
      penY = w.y;
      vertices.push({ x: w.x, y: w.y, depth, op: 'lineTo' });
    },
    stroke() {
      strokesCount += 1;
      const effAlpha = state.globalAlpha * parseColorAlpha(state.strokeStyle);
      paints.push({
        op: 'stroke',
        style: state.strokeStyle,
        globalAlpha: state.globalAlpha,
        effectiveAlpha: effAlpha,
        lineCap: state.lineCap,
        depth,
      });
      for (const seg of curPathSegments) {
        strokeSegments.push({
          ...seg,
          style: state.strokeStyle,
          effectiveAlpha: effAlpha,
          lineCap: state.lineCap,
          depth,
        });
      }
    },
    fill() {
      fills.push(state.fillStyle);
      paints.push({
        op: 'fill',
        style: state.fillStyle,
        globalAlpha: state.globalAlpha,
        effectiveAlpha: state.globalAlpha * parseColorAlpha(state.fillStyle),
        lineCap: state.lineCap,
        depth,
      });
    },
    strokeRect(x: number, y: number, w: number, h: number) {
      checkFinite('strokeRect', [x, y, w, h]);
      strokesCount += 1;
      paints.push({
        op: 'strokeRect',
        style: state.strokeStyle,
        globalAlpha: state.globalAlpha,
        effectiveAlpha: state.globalAlpha * parseColorAlpha(state.strokeStyle),
        lineCap: state.lineCap,
        depth,
      });
    },
    fillRect(x: number, y: number, w: number, h: number) {
      checkFinite('fillRect', [x, y, w, h]);
      fills.push(state.fillStyle);
      paints.push({
        op: 'fillRect',
        style: state.fillStyle,
        globalAlpha: state.globalAlpha,
        effectiveAlpha: state.globalAlpha * parseColorAlpha(state.fillStyle),
        lineCap: state.lineCap,
        depth,
      });
    },
    fillText(_text: string, x: number, y: number) {
      checkFinite('fillText', [x, y]);
    },
    strokeText(_text: string, x: number, y: number) {
      checkFinite('strokeText', [x, y]);
    },
    measureText(text: string) {
      const fs = Math.max(12, parseFontPx(state.font));
      let units = 0;
      for (let i = 0; i < text.length; i += 1) {
        units += text.charCodeAt(i) > 0x2e7f ? 1.0 : 0.62;
      }
      return { width: units * fs };
    },
  };

  if (options.omitArc !== true) {
    ctxObj.arc = (x: number, y: number, r: number, sa: number, ea: number) => {
      checkFinite('arc', [x, y, r, sa, ea]);
      if (r < 0) domainViolations.push(`arc negative radius: ${r}`);
      const wCenter = toWorld(x, y);
      const scaleFactor = Math.max(Math.hypot(m.a, m.b), Math.hypot(m.c, m.d));
      arcs.push({
        worldX: wCenter.x,
        worldY: wCenter.y,
        worldRadius: r * scaleFactor,
        startAngle: sa,
        endAngle: ea,
        depth,
      });
    };
  }

  if (!minimal) {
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
    };
    ctxObj.quadraticCurveTo = (cpx: number, cpy: number, x: number, y: number) => {
      checkFinite('quadraticCurveTo', [cpx, cpy, x, y]);
      quadraticCount += 1;
      const wCtrl = toWorld(cpx, cpy);
      const wEnd = toWorld(x, y);
      curPathSegments.push({ x0: penX, y0: penY, x1: wEnd.x, y1: wEnd.y });
      penX = wEnd.x;
      penY = wEnd.y;
      vertices.push({ x: wCtrl.x, y: wCtrl.y, depth, op: 'quadraticCurveTo' });
      vertices.push({ x: wEnd.x, y: wEnd.y, depth, op: 'quadraticCurveTo' });
    };
    ctxObj.bezierCurveTo = (
      cp1x: number,
      cp1y: number,
      cp2x: number,
      cp2y: number,
      x: number,
      y: number,
    ) => {
      checkFinite('bezierCurveTo', [cp1x, cp1y, cp2x, cp2y, x, y]);
      bezierCount += 1;
      const w1 = toWorld(cp1x, cp1y);
      const w2 = toWorld(cp2x, cp2y);
      const wEnd = toWorld(x, y);
      curPathSegments.push({ x0: penX, y0: penY, x1: wEnd.x, y1: wEnd.y });
      penX = wEnd.x;
      penY = wEnd.y;
      vertices.push({ x: w1.x, y: w1.y, depth, op: 'bezierCurveTo' });
      vertices.push({ x: w2.x, y: w2.y, depth, op: 'bezierCurveTo' });
      vertices.push({ x: wEnd.x, y: wEnd.y, depth, op: 'bezierCurveTo' });
    };
    ctxObj.setLineDash = (segs: number[]) => {
      checkFinite('setLineDash', segs);
    };
    ctxObj.createRadialGradient = (
      x0: number,
      y0: number,
      r0: number,
      x1: number,
      y1: number,
      r1: number,
    ) => makeGrad('radial', [x0, y0, r0, x1, y1, r1]);
    ctxObj.createLinearGradient = (x0: number, y0: number, x1: number, y1: number) =>
      makeGrad('linear', [x0, y0, x1, y1]);
  }

  return {
    ctx: ctxObj as unknown as CanvasRenderingContext2D,
    paints,
    strokeSegments,
    arcs,
    vertices,
    fonts,
    fills,
    nonFiniteCalls,
    domainViolations,
    strokes: () => strokesCount,
    lineTos: () => lineToCount,
    beziers: () => bezierCount,
    quadratics: () => quadraticCount,
    saveDepth: () => depth,
    minSaveDepth: () => minDepth,
  };
}

function assertCleanCanvas(rec: TestRecorder, label: string): void {
  expect(rec.nonFiniteCalls, `${label}: non-finite canvas coords`).toEqual([]);
  expect(rec.domainViolations, `${label}: canvas domain violations`).toEqual([]);
  expect(rec.saveDepth(), `${label}: balanced save/restore`).toBe(0);
  expect(rec.minSaveDepth(), `${label}: never underflowed save stack`).toBe(0);
  for (const font of rec.fonts) {
    expect(parseFontPx(font), `${label}: canvas font >= 12px (${font})`).toBeGreaterThanOrEqual(
      VIEWPORT.minFontPx,
    );
  }
  for (const p of rec.paints) {
    expect(isPureWhite(p.style), `${label}: zero #FFFFFF`).toBe(false);
    expect(isWarmIvoryStyle(p.style), `${label}: zero #FFF6DF in defeat_ring`).toBe(false);
  }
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
      if (ch === '\\') {
        i += 1;
      } else if (ch === "'") {
        inSingle = false;
      }
      continue;
    }
    if (inDouble) {
      if (ch === '\\') {
        i += 1;
      } else if (ch === '"') {
        inDouble = false;
      }
      continue;
    }
    if (inTemplate) {
      if (ch === '\\') {
        i += 1;
      } else if (ch === '`') {
        inTemplate = false;
      }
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
    if (ch === openChar) {
      depth += 1;
    } else if (ch === closeChar) {
      depth -= 1;
      if (depth === 0) {
        return i;
      }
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
      return source.slice(cursor + 1, closeBrace);
    }
    cursor += 1;
  }
  return null;
}

describe('R9 Track B — Crisp Elemental Finishing-Blow Accent (drawDefeatRing)', () => {
  it('emits distinct per-element stroke-only finishing-blow accents across all 5 elements + untyped in full motion vs reducedMotion', () => {
    const geometryFingerprints = new Map<ElementId | null, string>();

    for (const el of ALL_ELEMENT_SLOTS) {
      const label = el ?? 'untyped';
      const opts = el !== null ? { element: el } : undefined;

      // Full motion (maxParticles: 0 isolates drawDefeatRing strictly)
      const fullDir = new BattleVfxDirector({ maxParticles: 0 });
      fullDir.triggerUnitDefeat('foe_ko', BATTLE_STAGE_SLOTS.foeFront, 0, opts);
      fullDir.update(0.06); // t = 60/440 = 0.136 inside [0, 0.65]
      const fullRec = createRecorder();
      fullDir.draw(fullRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      assertCleanCanvas(fullRec, `full ${label}`);

      // Reduced motion (omits elemental accent completely)
      const rmDir = new BattleVfxDirector({ reducedMotion: true });
      rmDir.triggerUnitDefeat('foe_ko', BATTLE_STAGE_SLOTS.foeFront, 0, opts);
      rmDir.update(0.06);
      const rmRec = createRecorder();
      rmDir.draw(rmRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      assertCleanCanvas(rmRec, `rm ${label}`);

      // Strict 0 ctx.fill() calls in drawDefeatRing across all elements & modes
      expect(fullRec.fills.length, `${label} full drawDefeatRing must emit strictly 0 fills`).toBe(0);
      expect(rmRec.fills.length, `${label} rm drawDefeatRing must emit strictly 0 fills`).toBe(0);

      // Strictly more stroke segments/ops in full motion than reducedMotion, and active accent sub-pass (depth >= 3)
      const accentPaints = fullRec.paints.filter((p) => p.depth >= 3);
      const rmAccentPaints = rmRec.paints.filter((p) => p.depth >= 3);
      expect(
        accentPaints.length,
        `${label} full motion must emit crisp elemental accent strokes inside t <= 0.65`,
      ).toBeGreaterThanOrEqual(2);
      expect(
        rmAccentPaints.length,
        `${label} reducedMotion must omit elemental accent completely`,
      ).toBe(0);
      expect(fullRec.strokes(), `${label} full motion emits more strokes than reducedMotion`).toBeGreaterThan(
        rmRec.strokes(),
      );

      // Element pigment verification on accent strokes
      const expectedPrimaryHex = el !== null ? ELEMENT_COLORS[el] : PALETTE.jadeBright;
      expect(
        accentPaints.some((p) => isHexColorStyle(p.style, expectedPrimaryHex)),
        `${label} accent must stroke with primary token ${expectedPrimaryHex}`,
      ).toBe(true);
      expect(
        accentPaints.some((p) => isHexColorStyle(p.style, PALETTE.inkDeep)),
        `${label} accent must include PALETTE.inkDeep contrast backing`,
      ).toBe(true);

      // Per-element geometric signature assertions
      const accentSegs = fullRec.strokeSegments.filter((s) => s.depth >= 3);
      const accentArcs = fullRec.arcs.filter((a) => a.depth >= 3);
      const accentVerts = fullRec.vertices.filter((v) => v.depth >= 3);

      if (el === 'metal') {
        expect(fullRec.beziers(), 'metal must emit strictly 0 bezierCurveTo').toBe(0);
        expect(fullRec.quadratics(), 'metal must emit strictly 0 quadraticCurveTo').toBe(0);
        expect(accentArcs.length, 'metal uses angular blade ticks, not arcs').toBe(0);
        expect(
          accentPaints.every((p) => p.lineCap === 'butt'),
          'metal angular blade ticks must use lineCap="butt"',
        ).toBe(true);
        expect(accentSegs.length, 'metal must emit 4 cardinal angular blade ticks').toBeGreaterThanOrEqual(16);
      } else if (el === 'wood') {
        expect(
          fullRec.quadratics(),
          'wood must emit 4 diagonal barbed seal chevrons curving inward via quadraticCurveTo',
        ).toBeGreaterThanOrEqual(8);
      } else if (el === 'water') {
        expect(
          accentArcs.length,
          'water must emit 2 concentric broken ripple arc pairs (4 arc segments)',
        ).toBeGreaterThanOrEqual(4);
        const uniqueRadii = new Set(accentArcs.map((a) => a.worldRadius.toFixed(1)));
        expect(uniqueRadii.size, 'water must have 2 concentric ripple arc radii').toBeGreaterThanOrEqual(2);
      } else if (el === 'fire') {
        // 4 ascending flame-crown angular darts biased toward upper hemisphere
        const upperVerts = accentVerts.filter((v) => v.y < BATTLE_STAGE_SLOTS.foeFront.y);
        expect(upperVerts.length, 'fire must emit ascending flame-crown angular darts').toBeGreaterThanOrEqual(8);
        expect(accentArcs.length, 'fire darts are angular, not arcs').toBe(0);
      } else if (el === 'earth') {
        expect(
          accentPaints.some((p) => p.lineCap === 'square'),
          'earth monolithic L-brackets must use square cap',
        ).toBe(true);
        expect(accentArcs.length, 'earth L-brackets are rectilinear, not arcs').toBe(0);
        // L-brackets consist of strictly horizontal and vertical segments
        const orthoSegs = accentSegs.filter(
          (s) => Math.abs(s.x0 - s.x1) < 0.05 || Math.abs(s.y0 - s.y1) < 0.05,
        );
        expect(orthoSegs.length, 'earth L-brackets must emit orthogonal corner segments').toBeGreaterThanOrEqual(16);
      } else {
        // untyped (null): 4 clean cardinal corner ticks
        expect(accentArcs.length, 'untyped ticks use clean straight segments').toBe(0);
        expect(fullRec.quadratics(), 'untyped ticks use 0 curves').toBe(0);
        expect(accentSegs.length, 'untyped emits 4 cardinal ticks (2 strokes = 8 segments)').toBeGreaterThanOrEqual(8);
      }

      // Build geometry fingerprint (coords + primitive counts, color-agnostic) to prove all 6 shapes are distinct
      const fp = [
        `arcs:${accentArcs.length}`,
        `quad:${fullRec.quadratics()}`,
        `bez:${fullRec.beziers()}`,
        `caps:${Array.from(new Set(accentPaints.map((p) => p.lineCap))).sort().join(',')}`,
        `verts:${accentVerts.map((v) => `${v.op}:${Math.round(v.x)},${Math.round(v.y)}`).join('|')}`,
      ].join(';');
      geometryFingerprints.set(el, fp);

      // Accent concludes cleanly past t > 0.65 (dt = 0.34 -> t = 0.773)
      fullDir.update(0.28);
      const lateRec = createRecorder();
      fullDir.draw(lateRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      assertCleanCanvas(lateRec, `late ${label}`);
      expect(
        lateRec.paints.filter((p) => p.depth >= 3).length,
        `${label} accent must conclude cleanly after t > 0.65`,
      ).toBe(0);
    }

    // All 6 element variants (5 elements + untyped) must have pairwise-distinct stroke geometry
    const uniqueFingerprints = new Set(geometryFingerprints.values());
    expect(
      uniqueFingerprints.size,
      'All 5 elements + untyped must produce 6 distinct converging seal-cleave geometries',
    ).toBe(6);
  });

  it('preserves exact particle count parity, zero extra StageEffect slots, and zero impact_flash / UnitHitFlash across all elements', () => {
    for (const el of ALL_ELEMENT_SLOTS) {
      const label = el ?? 'untyped';
      const opts = el !== null ? { element: el } : undefined;

      const normalDir = new BattleVfxDirector();
      normalDir.triggerUnitDefeat('foe_ko', BATTLE_STAGE_SLOTS.foeFront, 0, opts);
      const internal = getInternals(normalDir);
      expect(normalDir.getActiveParticleCount(), `${label} exact 10 defeat ash particles`).toBe(10);
      expect(internal.stageEffects.length, `${label} exact 1 StageEffect (defeat_ring)`).toBe(1);
      expect(internal.stageEffects[0]?.kind).toBe('defeat_ring');
      expect(
        internal.stageEffects.filter((e) => e.kind === 'impact_flash').length,
        `${label} 0 impact_flash`,
      ).toBe(0);
      expect(internal.hitFlashes.length, `${label} 0 UnitHitFlash`).toBe(0);
      expect(normalDir.getUnitTransform('foe_ko').hitFlash, `${label} 0 hitFlash intensity`).toBe(0);

      // Metal zero-curves invariant across entire animation timeline
      if (el === 'metal') {
        for (const stepSec of [0.02, 0.06, 0.1, 0.12]) {
          normalDir.update(stepSec);
          const rec = createRecorder();
          normalDir.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
          assertCleanCanvas(rec, `metal timeline step=${stepSec}`);
          expect(rec.beziers()).toBe(0);
          expect(rec.quadratics()).toBe(0);
        }
      }
    }
  });

  it('keeps elemental KO accent strictly within r <= 58 * scale and clear of enemy primary nameplate (y <= 219), [J]/[K] snipe pills (y: 256..288), and back-row mini-plates (y >= 384)', () => {
    const scenarios = [
      {
        name: 'foeFront normal',
        pos: BATTLE_STAGE_SLOTS.foeFront,
        isBoss: false,
        backRow: false,
      },
      {
        name: 'foeFront boss',
        pos: BATTLE_STAGE_SLOTS.foeFront,
        isBoss: true,
        backRow: false,
      },
      {
        name: 'foeBack[0] normal',
        pos: BATTLE_STAGE_SLOTS.foeBackSlots[0],
        isBoss: false,
        backRow: true,
      },
      {
        name: 'foeBack[1] boss',
        pos: BATTLE_STAGE_SLOTS.foeBackSlots[1],
        isBoss: true,
        backRow: true,
      },
      {
        name: 'allyBack[0] normal',
        pos: BATTLE_STAGE_SLOTS.allyBackSlots[0],
        isBoss: false,
        backRow: true,
      },
    ] as const;

    for (const sc of scenarios) {
      for (const el of ALL_ELEMENT_SLOTS) {
        const dir = new BattleVfxDirector({ maxParticles: 0 });
        dir.triggerUnitDefeat('unit_bound', sc.pos, 0, {
          ...(el !== null ? { element: el } : {}),
          isBoss: sc.isBoss,
        });
        const effectScale = getInternals(dir).stageEffects[0]!.scale;
        const maxAllowedR = 58 * effectScale + 0.01;

        for (const dtSec of [0.02, 0.08, 0.14]) {
          dir.update(dtSec);
          const rec = createRecorder();
          dir.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
          assertCleanCanvas(rec, `${sc.name} ${el ?? 'untyped'} dt=${dtSec}`);
          expect(rec.fills.length).toBe(0);

          const accentVerts = rec.vertices.filter((v) => v.depth >= 3);
          const accentArcs = rec.arcs.filter((a) => a.depth >= 3);
          expect(
            accentVerts.length + accentArcs.length,
            `${sc.name} ${el ?? 'untyped'} must draw accent geometry inside t <= 0.65`,
          ).toBeGreaterThan(0);

          for (const v of accentVerts) {
            const dist = Math.hypot(v.x - sc.pos.x, v.y - sc.pos.y);
            expect(
              dist,
              `${sc.name} ${el ?? 'untyped'} vertex (${v.x.toFixed(1)},${v.y.toFixed(1)}) exceeded 58*scale (${maxAllowedR.toFixed(1)})`,
            ).toBeLessThanOrEqual(maxAllowedR);
            expect(v.x).toBeGreaterThanOrEqual(VIEWPORT.safePadding);
            expect(v.x).toBeLessThanOrEqual(VIEWPORT.width - VIEWPORT.safePadding);
            expect(v.y).toBeGreaterThanOrEqual(60);

            if (sc.pos === BATTLE_STAGE_SLOTS.foeFront) {
              expect(
                v.y,
                `${sc.name} ${el ?? 'untyped'} must clear enemy primary nameplate (y <= 219)`,
              ).toBeGreaterThan(219);
              expect(
                v.y,
                `${sc.name} ${el ?? 'untyped'} must clear back-row mini-plates / target-lock band (y >= 384)`,
              ).toBeLessThan(384);
            }
            if (sc.pos === BATTLE_STAGE_SLOTS.foeBackSlots[0] || sc.pos === BATTLE_STAGE_SLOTS.foeBackSlots[1]) {
              expect(
                v.y,
                `${sc.name} ${el ?? 'untyped'} must clear [J]/[K] snipe pill (y: 256..288)`,
              ).toBeGreaterThan(288);
              expect(
                v.y,
                `${sc.name} ${el ?? 'untyped'} must clear back-row mini-plate (y >= 384)`,
              ).toBeLessThan(384);
            }
          }

          for (const a of accentArcs) {
            const outerExtent = Math.hypot(a.worldX - sc.pos.x, a.worldY - sc.pos.y) + a.worldRadius;
            expect(
              outerExtent,
              `${sc.name} ${el ?? 'untyped'} arc outer radius exceeded 58*scale`,
            ).toBeLessThanOrEqual(maxAllowedR);
            if (sc.pos === BATTLE_STAGE_SLOTS.foeFront) {
              expect(a.worldY - a.worldRadius).toBeGreaterThan(219);
              expect(a.worldY + a.worldRadius).toBeLessThan(384);
            }
            if (sc.pos === BATTLE_STAGE_SLOTS.foeBackSlots[0] || sc.pos === BATTLE_STAGE_SLOTS.foeBackSlots[1]) {
              expect(a.worldY - a.worldRadius).toBeGreaterThan(288);
              expect(a.worldY + a.worldRadius).toBeLessThan(384);
            }
          }
        }
      }
    }
  });

  it('enforces reducedStimulus static non-moving accent geometry with alpha <= 0.34 and minimal Canvas2D mock safety', () => {
    for (const el of ALL_ELEMENT_SLOTS) {
      const label = el ?? 'untyped';
      const opts = el !== null ? { element: el } : undefined;

      // reducedStimulus: static coordinates across peak t=51.5ms and mid t=200ms, alpha <= 0.341, 0 fills, 0 ivory
      const rsDir = new BattleVfxDirector({
        reducedMotion: false,
        reducedStimulus: true,
        maxParticles: 0,
      });
      rsDir.triggerUnitDefeat('foe_rs', BATTLE_STAGE_SLOTS.foeFront, 0, opts);

      rsDir.update(0.0515); // t ≈ 0.117 (exact peak of reducedStimulus accent alpha curve)
      const rsEarly = createRecorder();
      rsDir.draw(rsEarly.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      assertCleanCanvas(rsEarly, `rs early ${label}`);
      expect(rsEarly.fills.length).toBe(0);

      rsDir.update(0.1485); // t ≈ 0.455
      const rsMid = createRecorder();
      rsDir.draw(rsMid.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      assertCleanCanvas(rsMid, `rs mid ${label}`);
      expect(rsMid.fills.length).toBe(0);

      const earlyAccentPaints = rsEarly.paints.filter((p) => p.depth >= 3);
      const midAccentPaints = rsMid.paints.filter((p) => p.depth >= 3);
      expect(earlyAccentPaints.length, `${label} rs must render minimal static accent`).toBeGreaterThanOrEqual(2);
      expect(midAccentPaints.length).toBeGreaterThanOrEqual(2);
      for (const p of [...earlyAccentPaints, ...midAccentPaints]) {
        expect(
          p.effectiveAlpha,
          `${label} reducedStimulus accent alpha must stay <= 0.341`,
        ).toBeLessThanOrEqual(0.341);
      }

      // Exact static non-moving coordinates (zero radial expansion/oscillation)
      const earlyCoords = rsEarly.vertices
        .filter((v) => v.depth >= 3)
        .map((v) => `${v.op}:${v.x.toFixed(3)},${v.y.toFixed(3)}`);
      const midCoords = rsMid.vertices
        .filter((v) => v.depth >= 3)
        .map((v) => `${v.op}:${v.x.toFixed(3)},${v.y.toFixed(3)}`);
      expect(earlyCoords.length).toBeGreaterThan(0);
      expect(midCoords, `${label} reducedStimulus accent must remain statically frozen`).toEqual(
        earlyCoords,
      );

      // Minimal Canvas2D mock (no ellipse, setLineDash, quadraticCurveTo, bezierCurveTo, gradients)
      for (const mode of ['normal', 'rs', 'rm'] as const) {
        const minDir = new BattleVfxDirector({
          reducedMotion: mode === 'rm',
          reducedStimulus: mode === 'rs',
          maxParticles: 0,
        });
        minDir.triggerUnitDefeat('foe_min', BATTLE_STAGE_SLOTS.foeFront, 0, opts);
        minDir.update(0.08);
        const minRec = createRecorder({ minimal: true });
        expect(() => {
          minDir.draw(minRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
        }, `minimal Canvas2D mock must not throw (${label}/${mode})`).not.toThrow();
        assertCleanCanvas(minRec, `minimal ${label}/${mode}`);
        expect(minRec.fills.length).toBe(0);
      }

      // Guarded ctx.arc fallback when ctx.arc is absent (e.g., water polygonal ripple fallback)
      if (el === 'water') {
        const noArcDir = new BattleVfxDirector({ maxParticles: 0 });
        noArcDir.triggerUnitDefeat('foe_noarc', BATTLE_STAGE_SLOTS.foeFront, 0, { element: 'water' });
        noArcDir.update(0.08);
        const noArcRec = createRecorder({ omitArc: true });
        expect(() => {
          noArcDir.draw(noArcRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
        }, 'water defeat accent must fall back cleanly when ctx.arc is missing').not.toThrow();
        assertCleanCanvas(noArcRec, 'water omitArc');
        expect(noArcRec.fills.length).toBe(0);
        expect(noArcRec.paints.filter((p) => p.depth >= 3).length).toBeGreaterThanOrEqual(4);
      }
    }
  });
});

describe('R9 Track B — Zero-Closure findClearPosition & Callout GC Elimination', () => {
  it('hoists findClearPosition and inner predicates out of spawnCallout with strictly zero nested closures', () => {
    const vfxPath = path.resolve(process.cwd(), 'src/render/vfx.ts');
    const source = fs.readFileSync(vfxPath, 'utf8');

    // findClearPosition MUST exist as a private method on BattleVfxDirector
    const findClearBody = extractBalancedMethodBody(source, 'private findClearPosition(');
    expect(
      findClearBody,
      'findClearPosition must be hoisted to a private method on BattleVfxDirector',
    ).not.toBeNull();
    // Non-triviality guard: must extract the actual method body, never the inline return-type annotation
    expect(
      findClearBody!.length,
      'extractBalancedMethodBody(findClearPosition) must extract full method body (> 200 chars)',
    ).toBeGreaterThan(200);
    expect(
      findClearBody,
      'extractBalancedMethodBody(findClearPosition) must contain considerSweepRow( invocation',
    ).toContain('considerSweepRow(');

    const nestedClosureRe = /\bconst\s+[A-Za-z_$][\w$]*\s*=\s*(?:\([^)]*\)(?:\s*:\s*[^=]+)?\s*=>|function\b)/g;
    const arrowFnRe = /=>/g;

    expect(
      findClearBody!.match(/\bconst\s+[A-Za-z_$][\w$]*\s*=\s*\(/g) ?? [],
      'findClearPosition must contain strictly 0 nested `const ... = (` closures',
    ).toEqual([]);
    expect(
      findClearBody!.match(arrowFnRe) ?? [],
      'findClearPosition must contain strictly 0 arrow closures',
    ).toEqual([]);

    // spawnCallout itself must also allocate 0 nested helper closures per callout
    const spawnCalloutBody = extractBalancedMethodBody(source, 'private spawnCallout(');
    expect(spawnCalloutBody).not.toBeNull();
    expect(spawnCalloutBody!.length).toBeGreaterThan(200);
    expect(
      spawnCalloutBody!.match(nestedClosureRe) ?? [],
      'spawnCallout must contain strictly 0 nested helper closures',
    ).toEqual([]);
    expect(
      spawnCalloutBody!.match(arrowFnRe) ?? [],
      'spawnCallout body must contain strictly 0 arrow closures',
    ).toEqual([]);

    // Hoisted helper predicates must also contain strictly 0 nested closures / arrows
    for (const sig of [
      'private intersectsHudExclusion(',
      'private intersectsPhase3CoreHud(',
      'private refreshCalloutCollisionCache(',
      'private collidesWithExistingCallout(',
    ]) {
      const helperBody = extractBalancedMethodBody(source, sig);
      expect(helperBody, `${sig} must exist as a private method on BattleVfxDirector`).not.toBeNull();
      expect(helperBody!.length, `${sig} body must be non-trivial`).toBeGreaterThan(40);
      expect(helperBody!.match(nestedClosureRe) ?? [], `${sig} must have 0 nested closures`).toEqual([]);
      expect(helperBody!.match(arrowFnRe) ?? [], `${sig} must have 0 arrow closures`).toEqual([]);
    }
  });

  it('completes a 120-event callout burst cleanly under 30ms with 0 HUD overlaps across all exclusion zones and deterministic bit-for-bit placement', () => {
    const expandedRelicPanel = { x: 740, y: 530, width: 520, height: 178 } as const;
    const slots = [
      { id: 'foe_1', pos: BATTLE_STAGE_SLOTS.foeFront, source: BATTLE_STAGE_SLOTS.allyFront },
      { id: 'foe_2', pos: BATTLE_STAGE_SLOTS.foeBackSlots[0], source: BATTLE_STAGE_SLOTS.allyFront },
      { id: 'foe_3', pos: BATTLE_STAGE_SLOTS.foeBackSlots[1], source: BATTLE_STAGE_SLOTS.allyFront },
      { id: 'ally_1', pos: BATTLE_STAGE_SLOTS.allyFront, source: BATTLE_STAGE_SLOTS.foeFront },
      { id: 'ally_2', pos: BATTLE_STAGE_SLOTS.allyBackSlots[0], source: BATTLE_STAGE_SLOTS.foeFront },
      { id: 'ally_3', pos: BATTLE_STAGE_SLOTS.allyBackSlots[1], source: BATTLE_STAGE_SLOTS.foeFront },
    ] as const;

    const plate = BATTLE_FIXED_ANCHORS.foePrimaryPlate;
    const plateLeft = plate.cx - plate.width * 0.5;
    const plateRight = plate.cx + plate.width * 0.5;

    const assertCalloutsClearAllHud = (
      dir: BattleVfxDirector,
      relicRect: { readonly x: number; readonly y: number; readonly width: number; readonly height: number },
      label: string,
    ): void => {
      const internal = getInternals(dir);
      expect(internal.callouts.length, `${label}: expected active callouts`).toBeGreaterThan(0);
      for (const c of internal.callouts) {
        let units = 0;
        for (let idx = 0; idx < c.text.length; idx += 1) {
          units += c.text.charCodeAt(idx) > 0x2e7f ? 1.0 : 0.62;
        }
        const halfW =
          Math.max(20, Math.ceil(units * c.fontSize * 0.5) + 4) +
          (c.element !== null ? Math.ceil(c.fontSize * 0.85) : 0) +
          (c.banner ? 18 : 0);
        const halfH = Math.ceil(c.fontSize * 0.6) + 4;
        const left = c.x - halfW;
        const right = c.x + halfW;
        const topY = c.y + internal.computeCalloutOffsetY(c.durationMs, c.durationMs) - halfH;
        const botY = c.y + halfH;

        // 1. Top bar & bottom dock
        expect(topY, `${label} "${c.text}" must clear top HUD`).toBeGreaterThanOrEqual(55.5);
        expect(botY, `${label} "${c.text}" must clear bottom dock`).toBeLessThanOrEqual(
          VIEWPORT.height - 147.5,
        );

        // 2. foePrimaryPlate + sub-ribbon (y: 104..219)
        const hitsPrimaryPlate =
          right > plateLeft && left < plateRight && botY > plate.y && topY < plate.y + plate.height + 25;
        expect(
          hitsPrimaryPlate,
          `${label} "${c.text}" at (${c.x.toFixed(1)}, ${topY.toFixed(1)}..${botY.toFixed(1)}) overlapped foePrimaryPlate`,
        ).toBe(false);

        // 3. [J]/[K] snipe pills on foeBackSlots[0] (892..1040, 256..288) & foeBackSlots[1] (1082..1230, 256..288)
        const hitsJ = right > 892 && left < 1040 && botY > 256 && topY < 288;
        const hitsK = right > 1082 && left < 1230 && botY > 256 && topY < 288;
        expect(hitsJ, `${label} "${c.text}" overlapped foeBack[0] [J]/[K] pill`).toBe(false);
        expect(hitsK, `${label} "${c.text}" overlapped foeBack[1] [J]/[K] pill`).toBe(false);

        // 4. allyFront clan telemetry ribbon (270..590, 390..424)
        const hitsAllyRibbon = right > 270 && left < 590 && botY > 390 && topY < 424;
        expect(hitsAllyRibbon, `${label} "${c.text}" overlapped allyFront clan ribbon`).toBe(false);

        // 5. Expanded bottom-right .nc-relic-panel (740..1260, 530..708)
        const hitsRelicPanel =
          right > relicRect.x &&
          left < relicRect.x + relicRect.width &&
          botY > relicRect.y &&
          topY < relicRect.y + relicRect.height;
        expect(hitsRelicPanel, `${label} "${c.text}" overlapped expanded .nc-relic-panel`).toBe(false);
      }
    };

    // Warm up once before timing the 120-event stress burst
    const warmDir = new BattleVfxDirector({ calloutClarity: false });
    warmDir.setRelicSynergyHudBounds(expandedRelicPanel);
    for (let i = 0; i < 12; i += 1) {
      const s = slots[i % slots.length]!;
      warmDir.trigger(
        makeEvent({ id: `warm_${i}`, kind: i % 2 === 0 ? 'crit' : 'hit', targetId: s.id, value: 25 + i }),
        { sourcePos: s.source, targetPos: s.pos, element: ALL_ELEMENTS[i % ALL_ELEMENTS.length]! },
      );
    }

    // 1. Timed 120-event legacy-crowded burst (calloutClarity: false exercises full Phase 1/2/3 sweep!)
    const stressLegacyDir = new BattleVfxDirector({ calloutClarity: false });
    stressLegacyDir.setRelicSynergyHudBounds(expandedRelicPanel);
    const t0 = performance.now();
    for (let i = 0; i < 120; i += 1) {
      const s = slots[i % slots.length]!;
      const kinds: readonly BattleEventKind[] = [
        'hit',
        'crit',
        'heal',
        'weakness_add',
        'corrode_tick',
        'echo_discharge',
      ];
      const kind = kinds[i % kinds.length]!;
      stressLegacyDir.trigger(
        makeEvent({
          id: `r9_burst_leg_${i}`,
          kind,
          targetId: s.id,
          value: 18 + (i % 50),
          effectiveness: i % 3 === 0 ? 'advantage' : i % 3 === 1 ? 'neutral' : 'disadvantage',
          label: kind === 'weakness_add' ? '印+1' : '',
        }),
        {
          sourcePos: s.source,
          targetPos: s.pos,
          element: ALL_ELEMENTS[i % ALL_ELEMENTS.length]!,
          delayMs: (i % 4) * 35,
        },
      );
    }
    const elapsedLegacyMs = performance.now() - t0;
    expect(
      elapsedLegacyMs,
      `120-event legacy callout burst took ${elapsedLegacyMs.toFixed(2)}ms (must be < 30ms)`,
    ).toBeLessThan(30);
    assertCalloutsClearAllHud(stressLegacyDir, expandedRelicPanel, '120-event legacy burst');

    // 2. Timed 120-event clarity burst across 10 multi-unit combat waves (calloutClarity: true, maxVisibleCallouts: 4)
    const stressClarityDir = new BattleVfxDirector({ calloutClarity: true, maxVisibleCallouts: 4 });
    stressClarityDir.setRelicSynergyHudBounds(expandedRelicPanel);
    let elapsedClarityMs = 0;
    for (let wave = 0; wave < 10; wave += 1) {
      const waveT0 = performance.now();
      if (wave > 0) {
        stressClarityDir.beginTurnStep();
        stressClarityDir.update(0.25);
      }
      for (let j = 0; j < 12; j += 1) {
        const i = wave * 12 + j;
        const s = slots[i % slots.length]!;
        const kind: BattleEventKind = j % 6 === 0 ? 'crit' : j % 6 === 1 ? 'shield_break' : 'hit';
        stressClarityDir.trigger(
          makeEvent({
            id: `r9_burst_clr_${i}`,
            kind,
            targetId: s.id,
            value: kind === 'shield_break' ? null : 14 + (i % 18),
            effectiveness: j % 3 === 0 ? 'advantage' : 'neutral',
            label: kind === 'shield_break' ? '破盾' : '',
          }),
          {
            sourcePos: s.source,
            targetPos: s.pos,
            element: ALL_ELEMENTS[i % ALL_ELEMENTS.length]!,
            delayMs: (j % 3) * 45,
          },
        );
      }
      elapsedClarityMs += performance.now() - waveT0;
      assertCalloutsClearAllHud(
        stressClarityDir,
        expandedRelicPanel,
        `120-event clarity burst wave ${wave}`,
      );
    }
    expect(
      elapsedClarityMs,
      `120-event clarity callout burst took ${elapsedClarityMs.toFixed(2)}ms (must be < 30ms)`,
    ).toBeLessThan(30);

    // 3. Explore-stage level-up callout also clears expanded bottom-right .nc-relic-panel
    const lvDir = new BattleVfxDirector({ calloutClarity: true });
    lvDir.setRelicSynergyHudBounds(expandedRelicPanel);
    lvDir.triggerLevelUp(5, { x: 960, y: 635 }, '气血+4 · 攻+2');
    const lvCallouts = getInternals(lvDir).callouts;
    expect(lvCallouts.length).toBe(2);
    for (const c of lvCallouts) {
      let units = 0;
      for (let idx = 0; idx < c.text.length; idx += 1) {
        units += c.text.charCodeAt(idx) > 0x2e7f ? 1.0 : 0.62;
      }
      const halfW = Math.max(20, Math.ceil(units * c.fontSize * 0.5) + 4) + (c.banner ? 18 : 0);
      const halfH = Math.ceil(c.fontSize * 0.6) + 4;
      const topY = c.y + getInternals(lvDir).computeCalloutOffsetY(c.durationMs, c.durationMs) - halfH;
      const botY = c.y + halfH;
      const hitsRelic =
        c.x + halfW > expandedRelicPanel.x &&
        c.x - halfW < expandedRelicPanel.x + expandedRelicPanel.width &&
        botY > expandedRelicPanel.y &&
        topY < expandedRelicPanel.y + expandedRelicPanel.height;
      expect(hitsRelic, `Explore level-up "${c.text}" must clear expanded .nc-relic-panel`).toBe(false);
    }

    // 4. Deterministic bit-for-bit placement parity across two fresh directors AND same-instance clear() reuse
    const runDeterministicSequence = (
      dir?: BattleVfxDirector,
    ): Array<{ text: string; x: number; y: number }> => {
      const d = dir ?? new BattleVfxDirector({ calloutClarity: false });
      d.setRelicSynergyHudBounds(expandedRelicPanel);
      for (let i = 0; i < 24; i += 1) {
        const s = slots[i % slots.length]!;
        d.trigger(
          makeEvent({
            id: `det_seq_${i}`,
            kind: i % 4 === 0 ? 'crit' : 'hit',
            targetId: s.id,
            value: 31 + i,
            effectiveness: i % 3 === 0 ? 'advantage' : 'neutral',
          }),
          {
            sourcePos: s.source,
            targetPos: s.pos,
            element: ALL_ELEMENTS[i % ALL_ELEMENTS.length]!,
          },
        );
      }
      return getInternals(d).callouts.map((c) => ({ text: c.text, x: c.x, y: c.y }));
    };
    const baselinePlacement = runDeterministicSequence();
    expect(runDeterministicSequence()).toEqual(baselinePlacement);

    const reusedDir = new BattleVfxDirector({ calloutClarity: false });
    reusedDir.setBossHudActive(true);
    reusedDir.setRelicSynergyHudBounds(expandedRelicPanel);
    runDeterministicSequence(reusedDir);
    reusedDir.clear();
    expect(runDeterministicSequence(reusedDir)).toEqual(baselinePlacement);
  });
});
