import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  BATTLE_STAGE_SLOTS,
  VIEWPORT,
  type Point2D,
} from '../src/render/coords';
import { PALETTE, type ElementId } from '../src/render/palette';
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

interface RecordedRect {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
  readonly op: 'fillRect' | 'strokeRect';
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
  readonly rects: RecordedRect[];
  readonly fonts: string[];
  readonly nonFiniteCalls: string[];
  readonly domainViolations: string[];
  readonly saveDepth: () => number;
  readonly minSaveDepth: () => number;
}

interface InternalCallout {
  text: string;
  baseText: string;
  x: number;
  y: number;
  anchorX: number;
  anchorY: number;
  fontSize: number;
  durationMs: number;
  ageMs: number;
  banner: boolean;
  element: ElementId | null;
  color: string;
  targetId: string | null;
  tier: 'minor' | 'major';
  category: 'damage' | 'break' | 'heal' | 'status' | 'other';
  damageKind: 'hit' | 'crit' | 'echo' | 'corrode' | null;
  effectiveness: 'advantage' | 'neutral' | 'disadvantage' | null;
}

interface InternalStageEffect {
  readonly kind: string;
  ageMs: number;
  durationMs: number;
  readonly freezeDuringHitstop: boolean;
  readonly targetId: string | null;
}

interface DirectorInternals {
  pendingHitstops: Array<{ delayRemainingMs: number; durationMs: number }>;
  shakes: Array<{ ageMs: number; durationMs: number; amplitude: number }>;
  hitFlashes: Array<{ unitId: string; ageMs: number; durationMs: number }>;
  unitMotions: Array<{ unitId: string; kind: string; ageMs: number; freezeDuringHitstop: boolean }>;
  stageEffects: InternalStageEffect[];
  callouts: InternalCallout[];
  computeCalloutOffsetY: (ageMs: number, durationMs: number) => number;
  spawnCallout: (
    x: number,
    y: number,
    text: string,
    fontSize: number,
    color: string,
    element: ElementId | null,
    banner: boolean,
    rng: () => number,
    targetId?: string | null,
    tier?: 'minor' | 'major',
    durationMs?: number,
    delayMs?: number,
    meta?: {
      readonly category: 'damage' | 'break' | 'heal' | 'status' | 'other';
      readonly priority: number;
      readonly numericTotal: number | null;
      readonly damageKind: 'hit' | 'crit' | 'echo' | 'corrode' | null;
      readonly effectiveness: 'advantage' | 'neutral' | 'disadvantage' | null;
      readonly compactTokens?: string[];
      readonly isLevelUp?: boolean;
    },
  ) => void;
}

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

function isPureWhiteColor(style: PaintStyle): boolean {
  if (typeof style !== 'string') {
    return style.stops.some((s) => isPureWhiteColor(s.color));
  }
  const c = style.trim().toLowerCase().replace(/\s+/g, '');
  if (c === 'white') return true;
  const hexMatch = /^#([0-9a-f]{3,8})$/.exec(c);
  if (hexMatch?.[1]) {
    const h = hexMatch[1];
    if (h.length === 3 || h.length === 4) {
      return h[0] === 'f' && h[1] === 'f' && h[2] === 'f';
    }
    if (h.length === 6 || h.length === 8) {
      return h.slice(0, 6) === 'ff'.repeat(3);
    }
  }
  const rgbMatch = /^rgba?\((\d+),(\d+),(\d+)/.exec(c);
  if (rgbMatch?.[1] && rgbMatch[2] && rgbMatch[3]) {
    return Number(rgbMatch[1]) === 255 && Number(rgbMatch[2]) === 255 && Number(rgbMatch[3]) === 255;
  }
  return false;
}

function createRecorder(): TestRecorder {
  const paints: PaintOpRecord[] = [];
  const arcs: RecordedArc[] = [];
  const ellipses: RecordedEllipse[] = [];
  const vertices: RecordedVertex[] = [];
  const rects: RecordedRect[] = [];
  const fonts: string[] = [];
  const nonFiniteCalls: string[] = [];
  const domainViolations: string[] = [];

  let depth = 0;
  let minDepth = 0;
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
    beginPath() {},
    closePath() {},
    moveTo(x: number, y: number) {
      checkFinite('moveTo', [x, y]);
      const w = toWorld(x, y);
      vertices.push({ x: w.x, y: w.y, op: 'moveTo' });
    },
    lineTo(x: number, y: number) {
      checkFinite('lineTo', [x, y]);
      const w = toWorld(x, y);
      vertices.push({ x: w.x, y: w.y, op: 'lineTo' });
    },
    arc(x: number, y: number, r: number, sa: number, ea: number) {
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
      });
    },
    ellipse(x: number, y: number, rx: number, ry: number, rot: number, sa: number, ea: number) {
      checkFinite('ellipse', [x, y, rx, ry, rot, sa, ea]);
      if (rx < 0 || ry < 0) domainViolations.push(`ellipse negative radius: ${rx},${ry}`);
      const wCenter = toWorld(x, y);
      const sx = Math.hypot(m.a, m.b);
      const sy = Math.hypot(m.c, m.d);
      ellipses.push({
        worldX: wCenter.x,
        worldY: wCenter.y,
        worldRx: rx * sx,
        worldRy: ry * sy,
        rotation: rot + Math.atan2(m.b, m.a),
      });
    },
    stroke() {
      paints.push({
        op: 'stroke',
        style: state.strokeStyle,
        globalAlpha: state.globalAlpha,
        effectiveAlpha: state.globalAlpha * parseColorAlpha(state.strokeStyle),
      });
    },
    fill() {
      paints.push({
        op: 'fill',
        style: state.fillStyle,
        globalAlpha: state.globalAlpha,
        effectiveAlpha: state.globalAlpha * parseColorAlpha(state.fillStyle),
      });
    },
    strokeRect(x: number, y: number, w: number, h: number) {
      checkFinite('strokeRect', [x, y, w, h]);
      const p0 = toWorld(x, y);
      const p1 = toWorld(x + w, y + h);
      rects.push({ x: p0.x, y: p0.y, w: p1.x - p0.x, h: p1.y - p0.y, op: 'strokeRect' });
      paints.push({
        op: 'strokeRect',
        style: state.strokeStyle,
        globalAlpha: state.globalAlpha,
        effectiveAlpha: state.globalAlpha * parseColorAlpha(state.strokeStyle),
      });
    },
    fillRect(x: number, y: number, w: number, h: number) {
      checkFinite('fillRect', [x, y, w, h]);
      const p0 = toWorld(x, y);
      const p1 = toWorld(x + w, y + h);
      rects.push({ x: p0.x, y: p0.y, w: p1.x - p0.x, h: p1.y - p0.y, op: 'fillRect' });
      paints.push({
        op: 'fillRect',
        style: state.fillStyle,
        globalAlpha: state.globalAlpha,
        effectiveAlpha: state.globalAlpha * parseColorAlpha(state.fillStyle),
      });
    },
    setLineDash(segs: number[]) {
      checkFinite('setLineDash', segs);
    },
    createRadialGradient(x0: number, y0: number, r0: number, x1: number, y1: number, r1: number) {
      return makeGrad('radial', [x0, y0, r0, x1, y1, r1]);
    },
    createLinearGradient(x0: number, y0: number, x1: number, y1: number) {
      return makeGrad('linear', [x0, y0, x1, y1]);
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

  return {
    ctx: ctxObj as unknown as CanvasRenderingContext2D,
    paints,
    arcs,
    ellipses,
    vertices,
    rects,
    fonts,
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
    expect(parseFontPx(font), `${label}: font >= 12px`).toBeGreaterThanOrEqual(VIEWPORT.minFontPx);
  }
  for (const p of rec.paints) {
    expect(isPureWhiteColor(p.style), `${label}: zero pure white`).toBe(false);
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
    if (ch === openChar) {
      depth += 1;
    } else if (ch === closeChar) {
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

function computeDrawnCalloutBoxAt(
  dir: BattleVfxDirector,
  callout: InternalCallout,
  ageMs: number,
): { readonly left: number; readonly right: number; readonly top: number; readonly bottom: number } {
  const internal = getInternals(dir);
  const offsetY = internal.computeCalloutOffsetY(ageMs, callout.durationMs);
  const isMinor = callout.tier === 'minor';
  const isClimaxPop =
    callout.category === 'break' || callout.damageKind === 'crit' || callout.fontSize >= 28;
  const isAdvantagePop =
    !isClimaxPop && (callout.effectiveness === 'advantage' || callout.fontSize >= 24);
  let scale = 1;
  if (!dir.isReducedStimulus() && !isMinor) {
    if (isClimaxPop) {
      if (ageMs < 55) {
        const u = Math.max(0, Math.min(1, ageMs / 55));
        scale = 0.78 + 0.7 * (1 - Math.pow(1 - u, 3));
      } else if (ageMs < 110) {
        const u = Math.max(0, Math.min(1, (ageMs - 55) / 55));
        scale = 1.48 - 0.52 * (1 - Math.pow(1 - u, 3));
      } else if (ageMs < 150) {
        const u = Math.max(0, Math.min(1, (ageMs - 110) / 40));
        scale = 0.96 + 0.04 * (1 - (1 - u) * (1 - u));
      }
    } else if (isAdvantagePop) {
      if (ageMs < 55) {
        const u = Math.max(0, Math.min(1, ageMs / 55));
        scale = 0.82 + 0.46 * (1 - Math.pow(1 - u, 3));
      } else if (ageMs < 110) {
        const u = Math.max(0, Math.min(1, (ageMs - 55) / 55));
        scale = 1.28 - 0.3 * (1 - Math.pow(1 - u, 3));
      } else if (ageMs < 145) {
        const u = Math.max(0, Math.min(1, (ageMs - 110) / 35));
        scale = 0.98 + 0.02 * (1 - (1 - u) * (1 - u));
      }
    } else if (ageMs < 120) {
      const u = Math.max(0, Math.min(1, ageMs / 120));
      scale =
        u < 0.56
          ? 0.8 + 0.32 * (1 - Math.pow(1 - u / 0.56, 3))
          : 1.12 - 0.12 * (1 - Math.pow(1 - (u - 0.56) / 0.44, 5));
    }
  }
  const fs = Math.max(VIEWPORT.minFontPx, Math.round(callout.fontSize));
  let units = 0;
  for (let i = 0; i < callout.text.length; i += 1) {
    units += callout.text.charCodeAt(i) > 0x2e7f ? 1.0 : 0.62;
  }
  const textW = units * fs;
  const strokeW = isMinor ? 2.0 : Math.max(3.5, fs * 0.2);
  const emblemSize = callout.element !== null ? Math.max(16, Math.round(fs * 0.78)) : 0;
  const gap = callout.element !== null ? 6 : 0;
  const contentW = callout.banner
    ? textW + 36
    : callout.element !== null
      ? emblemSize + gap + textW + strokeW
      : textW + strokeW;
  const contentH = callout.banner ? fs + 14 : Math.max(fs, emblemSize) + strokeW;
  const halfW = contentW * 0.5 * scale;
  const halfH = contentH * 0.5 * scale;
  const cy = callout.y + offsetY;
  return {
    left: callout.x - halfW,
    right: callout.x + halfW,
    top: cy - halfH,
    bottom: cy + halfH,
  };
}

function boxesOverlap(
  a: { readonly left: number; readonly right: number; readonly top: number; readonly bottom: number },
  b: { readonly left: number; readonly right: number; readonly top: number; readonly bottom: number },
): boolean {
  return a.right > b.left && a.left < b.right && a.bottom > b.top && a.top < b.bottom;
}

describe('R10 [AUDIT-N2][P1] — Mid-Battle setReducedMotion(true) Reset & Frozen reducedStimulus Stage Effects', () => {
  it('Part A: clears hitstopRemainingMs, pendingHitstops, shakes, and hitFlashes when setReducedMotion(true) is called mid-battle', () => {
    for (const maxParticles of [80, 0]) {
      const dir = new BattleVfxDirector({
        reducedMotion: false,
        reducedStimulus: false,
        maxParticles,
      });
      const internal = getInternals(dir);

      // Beat-0 heavy crit (active hitstop + shake + hitFlash + freezeDuringHitstop stage/motion)
      dir.trigger(
        makeEvent({
          id: `r10_rm_b0_${maxParticles}`,
          kind: 'crit',
          sourceId: 'ally_1',
          targetId: 'foe_1',
          value: 64,
        }),
        {
          sourcePos: BATTLE_STAGE_SLOTS.allyFront,
          targetPos: BATTLE_STAGE_SLOTS.foeFront,
          element: 'fire',
          skillTier: 'heavy',
          delayMs: 0,
        },
      );
      // Beat-1 delayed crit (pendingHitstop + delayed shake + delayed hitFlash)
      dir.trigger(
        makeEvent({
          id: `r10_rm_b1_${maxParticles}`,
          kind: 'crit',
          sourceId: 'foe_1',
          targetId: 'ally_1',
          value: 48,
        }),
        {
          sourcePos: BATTLE_STAGE_SLOTS.foeFront,
          targetPos: BATTLE_STAGE_SLOTS.allyFront,
          element: 'metal',
          skillTier: 'heavy',
          delayMs: 120,
        },
      );

      expect(dir.getHitstopRemainingMs(), `maxParticles=${maxParticles}: pre-toggle active hitstop`).toBeGreaterThan(0);
      expect(internal.pendingHitstops.length, `maxParticles=${maxParticles}: pre-toggle pendingHitstops`).toBeGreaterThan(0);
      expect(internal.shakes.length, `maxParticles=${maxParticles}: pre-toggle shakes`).toBeGreaterThan(0);
      expect(internal.hitFlashes.length, `maxParticles=${maxParticles}: pre-toggle hitFlashes`).toBeGreaterThan(0);

      // Mid-battle toggle to reducedMotion
      dir.setReducedMotion(true);

      expect(dir.getHitstopRemainingMs(), `maxParticles=${maxParticles}: immediate hitstop clear`).toBe(0);
      expect(internal.pendingHitstops.length, `maxParticles=${maxParticles}: immediate pendingHitstops clear`).toBe(0);
      expect(dir.getCameraOffset(), `maxParticles=${maxParticles}: immediate camera offset muted to (0,0)`).toEqual({
        x: 0,
        y: 0,
      });
      expect(
        internal.shakes.some((s) => s.ageMs < 0),
        `maxParticles=${maxParticles}: queued future Beat-1 shakes dropped immediately`,
      ).toBe(false);
      expect(internal.hitFlashes.length, `maxParticles=${maxParticles}: immediate hitFlashes clear`).toBe(0);
      expect(dir.getActiveParticleCount(), `maxParticles=${maxParticles}: immediate particles clear`).toBe(0);

      // Advance 50ms: simulation MUST advance smoothly with zero freeze!
      dir.update(0.05);
      expect(dir.getHitstopRemainingMs(), `maxParticles=${maxParticles}: hitstop stays 0 after update`).toBe(0);
      expect(internal.pendingHitstops.length).toBe(0);
      expect(internal.shakes.length).toBe(0);
      expect(internal.hitFlashes.length).toBe(0);
      expect(dir.getCameraOffset()).toEqual({ x: 0, y: 0 });
      expect(dir.getUnitTransform('foe_1').hitFlash).toBe(0);

      const frozenArc = internal.stageEffects.find(
        (e) => e.kind === 'strike_arc' && e.freezeDuringHitstop && e.targetId === 'foe_1',
      );
      expect(frozenArc, `maxParticles=${maxParticles}: strike_arc should exist`).toBeDefined();
      expect(
        frozenArc!.ageMs,
        `maxParticles=${maxParticles}: freezeDuringHitstop effect must advance full 50ms without hitstop freeze`,
      ).toBeCloseTo(50, 2);

      // Even if toggled back to full motion before former Beat-1 delay (120ms), leaked state MUST stay gone!
      dir.setReducedMotion(false);
      expect(dir.getCameraOffset(), `maxParticles=${maxParticles}: camera offset (0,0) after toggle back`).toEqual({
        x: 0,
        y: 0,
      });
      expect(dir.getUnitTransform('foe_1').hitFlash, `maxParticles=${maxParticles}: foe hitFlash stays 0`).toBe(0);

      dir.update(0.08); // total 130ms > former Beat-1 delay 120ms
      expect(dir.getHitstopRemainingMs(), `maxParticles=${maxParticles}: former Beat-1 hitstop must never fire`).toBe(0);
      expect(dir.getCameraOffset(), `maxParticles=${maxParticles}: former Beat-1 shake must never fire`).toEqual({
        x: 0,
        y: 0,
      });
      expect(dir.getUnitTransform('ally_1').hitFlash, `maxParticles=${maxParticles}: former Beat-1 hitFlash must never fire`).toBe(0);
    }
  });

  it('Part B: statically freezes coordinates & radii across timestamps under reducedStimulus (reducedMotion: false) for all 8 stage effects while preserving smooth alpha fade', () => {
    interface StageCase {
      readonly name: string;
      readonly triggerFn: (d: BattleVfxDirector) => void;
      readonly t1Sec: number;
      readonly dt2Sec: number;
      readonly expectFadeDirection: 'decrease' | 'increase';
      readonly expectArcs?: boolean;
      readonly expectEllipses?: boolean;
      readonly expectVertices?: boolean;
    }

    const cases: readonly StageCase[] = [
      {
        name: 'weakness_glyph',
        triggerFn: (d) =>
          d.trigger(
            makeEvent({ id: 'r10_rs_wk', kind: 'weakness_add', targetId: 'foe_1', value: 2 }),
            { targetPos: BATTLE_STAGE_SLOTS.foeFront },
          ),
        t1Sec: 0.06, // age 60ms (plateau alpha 0.78)
        dt2Sec: 0.2, // age 260ms (fading alpha 0.52)
        expectFadeDirection: 'decrease',
        expectVertices: true,
      },
      {
        name: 'corrode_burst',
        triggerFn: (d) =>
          d.trigger(
            makeEvent({ id: 'r10_rs_cr', kind: 'corrode_tick', targetId: 'foe_1', value: 11, label: '蚀 -11' }),
            { targetPos: BATTLE_STAGE_SLOTS.foeFront },
          ),
        t1Sec: 0.07, // age 70ms (past 14% ramp = 61.6ms)
        dt2Sec: 0.17, // age 240ms
        expectFadeDirection: 'decrease',
        expectArcs: true,
      },
      {
        name: 'echo_wave',
        triggerFn: (d) =>
          d.trigger(
            makeEvent({ id: 'r10_rs_ec', kind: 'echo_discharge', targetId: 'foe_1', value: 19, label: '回声 19' }),
            { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: BATTLE_STAGE_SLOTS.foeFront },
          ),
        // echo_discharge schedules 45ms hitstop and echo_wave freezes during hitstop:
        // 105ms real -> 60ms effect age; +180ms -> 240ms effect age (both < 0.6 * 460 = 276ms so tether is drawn at both!)
        t1Sec: 0.105,
        dt2Sec: 0.18,
        expectFadeDirection: 'decrease',
        expectArcs: true,
        expectVertices: true,
      },
      {
        name: 'ember_flare',
        triggerFn: (d) =>
          d.trigger(
            makeEvent({ id: 'r10_rs_em', kind: 'ember_recoil', targetId: 'ally_1', value: 9, label: '燃血 -9' }),
            { targetPos: BATTLE_STAGE_SLOTS.allyFront },
          ),
        t1Sec: 0.065, // age 65ms (past 14% ramp = 58.8ms)
        dt2Sec: 0.175, // age 240ms
        expectFadeDirection: 'decrease',
        expectEllipses: true,
        expectVertices: true,
      },
      {
        name: 'heal_ripple',
        triggerFn: (d) =>
          d.trigger(
            makeEvent({ id: 'r10_rs_hl', kind: 'heal', targetId: 'ally_1', value: 26 }),
            { targetPos: BATTLE_STAGE_SLOTS.allyFront },
          ),
        t1Sec: 0.06, // age 60ms (past 15% ramp = 54ms)
        dt2Sec: 0.18, // age 240ms
        expectFadeDirection: 'decrease',
        expectEllipses: true,
      },
      {
        name: 'swap_pedestal',
        triggerFn: (d) =>
          d.trigger(
            makeEvent({ id: 'r10_rs_sw', kind: 'swap', sourceId: 'ally_1', targetId: 'ally_2', value: 1 }),
            { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: BATTLE_STAGE_SLOTS.allyBack },
          ),
        t1Sec: 0.065, // age 65ms (past 18% ramp = 61.2ms)
        dt2Sec: 0.175, // age 240ms
        expectFadeDirection: 'decrease',
        expectEllipses: true,
        expectVertices: true,
      },
      {
        name: 'bind_attempt',
        triggerFn: (d) =>
          d.trigger(
            makeEvent({ id: 'r10_rs_ba', kind: 'bind_attempt', targetId: 'foe_1', value: 75 }),
            { targetPos: BATTLE_STAGE_SLOTS.foeFront, bindChancePct: 75 },
          ),
        t1Sec: 0.045, // age 45ms (ramping alpha 0.375)
        dt2Sec: 0.195, // age 240ms (plateau alpha 0.75)
        expectFadeDirection: 'increase',
        expectArcs: true,
        expectVertices: true,
      },
      {
        name: 'bind_success (central shockwave phase)',
        triggerFn: (d) =>
          d.trigger(
            makeEvent({ id: 'r10_rs_bs1', kind: 'bind_success', targetId: 'foe_1', value: 85 }),
            { targetPos: BATTLE_STAGE_SLOTS.foeFront, codexButtonPos: { x: 1060, y: 24 } },
          ),
        t1Sec: 0.06, // age 60ms (t=0.140 < 0.5)
        dt2Sec: 0.12, // age 180ms (t=0.419 < 0.5)
        expectFadeDirection: 'decrease',
        expectArcs: true,
        expectVertices: true,
      },
      {
        name: 'bind_success (arrival triple-ring phase)',
        triggerFn: (d) =>
          d.trigger(
            makeEvent({ id: 'r10_rs_bs2', kind: 'bind_success', targetId: 'foe_1', value: 85 }),
            { targetPos: BATTLE_STAGE_SLOTS.foeFront, codexButtonPos: { x: 1060, y: 24 } },
          ),
        t1Sec: 0.24, // age 240ms (t=0.558 >= 0.5: arrival rings active)
        dt2Sec: 0.12, // age 360ms (t=0.837: both seal and arrival rings fading)
        expectFadeDirection: 'decrease',
        expectArcs: true,
        expectVertices: true,
      },
    ];

    const serializeArcs = (rec: TestRecorder): string[] =>
      rec.arcs.map(
        (a) =>
          `${a.worldX.toFixed(2)},${a.worldY.toFixed(2)},r=${a.worldRadius.toFixed(2)},a=${a.startAngle.toFixed(3)}..${a.endAngle.toFixed(3)}`,
      );
    const serializeEllipses = (rec: TestRecorder): string[] =>
      rec.ellipses.map(
        (e) =>
          `${e.worldX.toFixed(2)},${e.worldY.toFixed(2)},rx=${e.worldRx.toFixed(2)},ry=${e.worldRy.toFixed(2)},rot=${e.rotation.toFixed(3)}`,
      );
    const serializeVertices = (rec: TestRecorder): string[] =>
      rec.vertices.map((v) => `${v.op}:${v.x.toFixed(2)},${v.y.toFixed(2)}`);
    const serializeRects = (rec: TestRecorder): string[] =>
      rec.rects.map((r) => `${r.op}:${r.x.toFixed(2)},${r.y.toFixed(2)},${r.w.toFixed(2)}x${r.h.toFixed(2)}`);

    for (const sc of cases) {
      const dir = new BattleVfxDirector({
        reducedMotion: false,
        reducedStimulus: true,
        maxParticles: 0,
      });
      sc.triggerFn(dir);

      dir.update(sc.t1Sec);
      const rec1 = createRecorder();
      dir.draw(rec1.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      assertCleanCanvas(rec1, `${sc.name} t1`);
      expect(rec1.paints.length, `${sc.name} t1 must render visible paints`).toBeGreaterThan(0);

      dir.update(sc.dt2Sec);
      const rec2 = createRecorder();
      dir.draw(rec2.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      assertCleanCanvas(rec2, `${sc.name} t2`);
      expect(rec2.paints.length, `${sc.name} t2 must render visible paints`).toBeGreaterThan(0);

      if (sc.expectArcs) {
        expect(rec1.arcs.length, `${sc.name}: expected arcs`).toBeGreaterThan(0);
        expect(
          serializeArcs(rec2),
          `${sc.name}: reducedStimulus arc coordinates & radii must stay statically frozen`,
        ).toEqual(serializeArcs(rec1));
      }
      if (sc.expectEllipses) {
        expect(rec1.ellipses.length, `${sc.name}: expected ellipses`).toBeGreaterThan(0);
        expect(
          serializeEllipses(rec2),
          `${sc.name}: reducedStimulus ellipse coordinates & radii must stay statically frozen`,
        ).toEqual(serializeEllipses(rec1));
      }
      if (sc.expectVertices) {
        expect(rec1.vertices.length, `${sc.name}: expected vertices`).toBeGreaterThan(0);
        expect(
          serializeVertices(rec2),
          `${sc.name}: reducedStimulus vertex coordinates must stay statically frozen`,
        ).toEqual(serializeVertices(rec1));
      }
      if (rec1.rects.length > 0) {
        expect(
          serializeRects(rec2),
          `${sc.name}: reducedStimulus rect geometry must stay statically frozen`,
        ).toEqual(serializeRects(rec1));
      }

      // Smooth alpha fade envelope remains intact
      const meanAlpha1 =
        rec1.paints.reduce((sum, p) => sum + p.effectiveAlpha, 0) / rec1.paints.length;
      const meanAlpha2 =
        rec2.paints.reduce((sum, p) => sum + p.effectiveAlpha, 0) / rec2.paints.length;
      if (sc.expectFadeDirection === 'decrease') {
        expect(
          meanAlpha2,
          `${sc.name}: alpha must smoothly fade down (${meanAlpha1.toFixed(3)} -> ${meanAlpha2.toFixed(3)})`,
        ).toBeLessThan(meanAlpha1 - 0.02);
      } else {
        expect(
          meanAlpha2,
          `${sc.name}: alpha must smoothly ramp up (${meanAlpha1.toFixed(3)} -> ${meanAlpha2.toFixed(3)})`,
        ).toBeGreaterThan(meanAlpha1 + 0.05);
      }
    }

    // Extra check on bind_attempt late fade-out (age 240ms -> age 690ms): ring radii stay frozen while alpha fades out
    const baFadeDir = new BattleVfxDirector({
      reducedMotion: false,
      reducedStimulus: true,
      maxParticles: 0,
    });
    baFadeDir.trigger(
      makeEvent({ id: 'r10_rs_ba_fade', kind: 'bind_attempt', targetId: 'foe_1', value: 75 }),
      { targetPos: BATTLE_STAGE_SLOTS.foeFront, bindChancePct: 75 },
    );
    baFadeDir.update(0.24);
    const baMid = createRecorder();
    baFadeDir.draw(baMid.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    baFadeDir.update(0.45); // age 690ms (in 675..720ms fade-out tail)
    const baLate = createRecorder();
    baFadeDir.draw(baLate.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    assertCleanCanvas(baLate, 'bind_attempt fade-out');
    expect(
      baLate.arcs.map((a) => Number(a.worldRadius.toFixed(2))),
      'bind_attempt ring radii must remain frozen into fade-out',
    ).toEqual(baMid.arcs.map((a) => Number(a.worldRadius.toFixed(2))));
    const baMidAlpha = baMid.paints.reduce((s, p) => s + p.effectiveAlpha, 0) / baMid.paints.length;
    const baLateAlpha = baLate.paints.reduce((s, p) => s + p.effectiveAlpha, 0) / baLate.paints.length;
    expect(baLateAlpha).toBeLessThan(baMidAlpha - 0.1);
  });
});

describe('R10 [AUDIT-N3][P2] — Coalesced Callouts Pop-In Sizing & Full Duration Collision Horizon', () => {
  it('Case 1: status (Branch A) and heal (Branch C) coalescing clear tight HUD boundaries using full pop-in scaled halfW & halfH', () => {
    const fixedRng = (): number => 0.5;

    // 1a. Branch A (status coalescing widening pill '蚀+1' -> '蚀+1 弱+1') near tight right HUD boundary
    const statusDir = new BattleVfxDirector({ calloutClarity: true, maxParticles: 0 });
    const statusHud = { x: 610, y: 100, width: 200, height: 120 } as const; // padded left edge = 606
    statusDir.setRelicSynergyHudBounds(statusHud);
    const statusInternals = getInternals(statusDir);

    // Spawn major status callout (fs=28 -> popScale=1.48) in open ally sky (x=500, y=185):
    // '蚀+1' halfW(1.48) = 53 -> 500 + 53 = 553 < 606 (cleanly fits at x=500).
    statusInternals.spawnCallout(
      500,
      185,
      '蚀+1',
      28,
      PALETTE.clanCorrode,
      null,
      false,
      fixedRng,
      'ally_1',
      'major',
      720,
      0,
      {
        category: 'status',
        priority: 3,
        numericTotal: null,
        damageKind: null,
        effectiveness: null,
        compactTokens: ['蚀+1'],
      },
    );
    expect(statusInternals.callouts).toHaveLength(1);
    expect(statusInternals.callouts[0]!.x).toBeCloseTo(500, 1);

    // Coalesce '弱+1' -> '蚀+1 弱+1':
    // Without popScale, estimateCalloutHalfW=101 (500+101=601 < 606 -> erroneously stays at 500!).
    // Actual peak pop-in (55ms, 1.48x) reaches right > 609 > 606!
    statusInternals.spawnCallout(
      500,
      185,
      '弱+1',
      28,
      PALETTE.weaknessViolet,
      null,
      false,
      fixedRng,
      'ally_1',
      'major',
      720,
      0,
      {
        category: 'status',
        priority: 3,
        numericTotal: null,
        damageKind: null,
        effectiveness: null,
        compactTokens: ['弱+1'],
      },
    );
    expect(statusInternals.callouts).toHaveLength(1);
    const mergedStatus = statusInternals.callouts[0]!;
    expect(mergedStatus.text).toBe('蚀+1 弱+1');

    const statusPeakBox = computeDrawnCalloutBoxAt(statusDir, mergedStatus, 55);
    const statusHudPadded = {
      left: statusHud.x - 4,
      right: statusHud.x + statusHud.width + 4,
      top: statusHud.y - 4,
      bottom: statusHud.y + statusHud.height + 4,
    };
    expect(
      boxesOverlap(statusPeakBox, statusHudPadded),
      `Coalesced status "${mergedStatus.text}" peak pop-in box (${statusPeakBox.left.toFixed(1)}..${statusPeakBox.right.toFixed(1)}, ${statusPeakBox.top.toFixed(1)}..${statusPeakBox.bottom.toFixed(1)}) must clear HUD [${statusHudPadded.left}..${statusHudPadded.right}]x[${statusHudPadded.top}..${statusHudPadded.bottom}]`,
    ).toBe(false);

    // 1b. Branch C (heal coalescing '+8' -> '+42') near tight top HUD boundary requiring pop-in scaled halfH
    const healDir = new BattleVfxDirector({ calloutClarity: true, maxParticles: 0 });
    const healInternals = getInternals(healDir);
    healInternals.spawnCallout(
      560,
      204,
      '+8',
      28,
      PALETTE.allyTeal,
      null,
      false,
      fixedRng,
      'ally_1',
      'major',
      720,
      0,
      {
        category: 'heal',
        priority: 3,
        numericTotal: 8,
        damageKind: null,
        effectiveness: null,
      },
    );
    expect(healInternals.callouts).toHaveLength(1);
    expect(healInternals.callouts[0]!.y).toBeCloseTo(204, 1);

    // Tight HUD strip immediately above the peak pop-in ceiling (padded bottom = 144).
    // At y=204, dt=55ms drawY = 204 - 35.42 = 168.58.
    // Unscaled halfH=21 gives top=147.58 > 144 (misses!), while peak pop-in halfH=24.86 reaches top=143.72 < 144!
    const healHud = { x: 480, y: 100, width: 160, height: 40 } as const;
    healDir.setRelicSynergyHudBounds(healHud);

    healInternals.spawnCallout(
      560,
      204,
      '+34',
      28,
      PALETTE.allyTeal,
      null,
      false,
      fixedRng,
      'ally_1',
      'major',
      720,
      0,
      {
        category: 'heal',
        priority: 3,
        numericTotal: 34,
        damageKind: null,
        effectiveness: null,
      },
    );
    expect(healInternals.callouts).toHaveLength(1);
    const mergedHeal = healInternals.callouts[0]!;
    expect(mergedHeal.text).toBe('+42');

    const healPeakBox = computeDrawnCalloutBoxAt(healDir, mergedHeal, 55);
    const healHudPadded = {
      left: healHud.x - 4,
      right: healHud.x + healHud.width + 4,
      top: healHud.y - 4,
      bottom: healHud.y + healHud.height + 4,
    };
    expect(
      boxesOverlap(healPeakBox, healHudPadded),
      `Coalesced heal "${mergedHeal.text}" peak pop-in box (${healPeakBox.left.toFixed(1)}..${healPeakBox.right.toFixed(1)}, ${healPeakBox.top.toFixed(1)}..${healPeakBox.bottom.toFixed(1)}) must clear HUD [${healHudPadded.left}..${healHudPadded.right}]x[${healHudPadded.top}..${healHudPadded.bottom}]`,
    ).toBe(false);
  });

  it('Case 2: coalescing a shorter event onto a longer Beat-0 callout checks full [0, existing.durationMs] horizon against delayed Beat-2 callouts across all 4 branches', () => {
    const fixedRng = (): number => 0.5;

    // 2a. Damage coalescing (Branch B): Beat-0 crit (durationMs = 1100ms) in clear ally sky (420, 185),
    //     delayed Beat-2 (delayMs = 760ms) just outside initial width at (576, 185),
    //     then coalesce shorter echo_discharge (totalMs = 720ms) widening Beat-0 into Beat-2!
    const dmgDir = new BattleVfxDirector({ calloutClarity: true, maxParticles: 0 });
    const dmgInternals = getInternals(dmgDir);

    dmgInternals.spawnCallout(
      420,
      185,
      '40 暴击',
      30,
      PALETTE.amberBright,
      'fire',
      false,
      fixedRng,
      'ally_1',
      'major',
      1100,
      0,
      {
        category: 'damage',
        priority: 5,
        numericTotal: 40,
        damageKind: 'crit',
        effectiveness: 'neutral',
      },
    );
    expect(dmgInternals.callouts[0]!.x).toBeCloseTo(420, 1);
    expect(dmgInternals.callouts[0]!.y).toBeCloseTo(185, 1);

    dmgInternals.spawnCallout(
      590,
      185,
      '2400',
      20,
      PALETTE.textPrimary,
      null,
      false,
      fixedRng,
      'ally_2',
      'major',
      720,
      760,
      {
        category: 'damage',
        priority: 3,
        numericTotal: 2400,
        damageKind: 'hit',
        effectiveness: 'neutral',
      },
    );
    expect(dmgInternals.callouts).toHaveLength(2);
    const beat2 = dmgInternals.callouts[1]!;
    expect(beat2.x).toBeCloseTo(590, 1);
    expect(beat2.y).toBeCloseTo(185, 1);

    // Coalesce shorter echo_discharge + advantage hit (totalMs = 720ms < Beat-2 delayMs = 760ms < Beat-0 durationMs = 1100ms)
    // widening Beat-0 ('40 暴击' -> '100119 暴击 克▲', halfW(1.0)=161) straight into Beat-2 at x=590!
    dmgInternals.spawnCallout(
      420,
      185,
      '回声 99959',
      21,
      PALETTE.clanEcho,
      null,
      false,
      fixedRng,
      'ally_1',
      'major',
      720,
      0,
      {
        category: 'damage',
        priority: 3,
        numericTotal: 99959,
        damageKind: 'echo',
        effectiveness: null,
      },
    );
    dmgInternals.spawnCallout(
      420,
      185,
      '120 克▲',
      26,
      PALETTE.amberBright,
      'fire',
      false,
      fixedRng,
      'ally_1',
      'major',
      720,
      0,
      {
        category: 'damage',
        priority: 4,
        numericTotal: 120,
        damageKind: 'hit',
        effectiveness: 'advantage',
      },
    );

    expect(dmgInternals.callouts).toHaveLength(2);
    const beat0 = dmgInternals.callouts[0]!;
    expect(beat0.durationMs).toBe(1100);
    expect(beat0.text).toBe('100119 暴击 克▲');

    // Sweep every 10ms across [0, beat0.durationMs] — ZERO AABB overlap whenever both are visible!
    for (let tMs = 0; tMs <= beat0.durationMs; tMs += 10) {
      const age0 = beat0.ageMs + tMs;
      const age2 = beat2.ageMs + tMs;
      if (age0 >= 0 && age0 < beat0.durationMs && age2 >= 0 && age2 < beat2.durationMs) {
        const box0 = computeDrawnCalloutBoxAt(dmgDir, beat0, age0);
        const box2 = computeDrawnCalloutBoxAt(dmgDir, beat2, age2);
        expect(
          boxesOverlap(box0, box2),
          `Damage coalesce: Beat-0 "${beat0.text}" and Beat-2 "${beat2.text}" overlapped at t=${tMs}ms`,
        ).toBe(false);
      }
    }

    // 2b. Exact delayMs = 400ms + shorter echo_discharge totalMs = 820ms coalescing onto Beat-0 (1100ms):
    //     Verify late-flight [820ms, 1100ms] trajectory check uses existing.durationMs (1100ms) instead of totalMs (820ms)!
    const lateDir = new BattleVfxDirector({ calloutClarity: true, maxParticles: 0 });
    const lateInternals = getInternals(lateDir);
    lateInternals.spawnCallout(
      420,
      185,
      '40 暴击',
      30,
      PALETTE.amberBright,
      'fire',
      false,
      fixedRng,
      'ally_1',
      'major',
      1100,
      0,
      {
        category: 'damage',
        priority: 5,
        numericTotal: 40,
        damageKind: 'crit',
        effectiveness: 'neutral',
      },
    );
    expect(lateInternals.callouts[0]!.x).toBeCloseTo(420, 1);
    expect(lateInternals.callouts[0]!.y).toBeCloseTo(185, 1);

    // Delayed Beat-2 (delayMs=400ms, durationMs=1100ms) placed right below Beat-0's late-flight rise margin
    // and just outside Beat-0's initial horizontal span (576 - 420 = 156 >= 114 + 28 + 8 = 150).
    lateInternals.spawnCallout(
      576,
      231,
      '24',
      20,
      PALETTE.textPrimary,
      null,
      false,
      fixedRng,
      'ally_2',
      'major',
      1100,
      400,
      {
        category: 'damage',
        priority: 3,
        numericTotal: 24,
        damageKind: 'hit',
        effectiveness: 'neutral',
      },
    );
    expect(lateInternals.callouts).toHaveLength(2);
    const lateBeat2 = lateInternals.callouts[1]!;
    expect(lateBeat2.x).toBeCloseTo(576, 1);
    expect(lateBeat2.y).toBeCloseTo(231, 1);

    // Coalesce shorter echo_discharge (totalMs = 820ms) with larger value (40 -> 99999) so Beat-0 widens horizontally into x=576.
    // Under buggy totalMs=820ms, min(off2-off0) over [400,720] is +4.82 so minRef-minGapY = 186.82 >= 185 (skips collision!).
    // Under fixed existing.durationMs=1100ms, min(off2-off0) at dt=880ms is +1.74 so minRef-minGapY = 183.74 < 185 (detects & repositions!).
    lateInternals.spawnCallout(
      420,
      185,
      '回声 99959',
      21,
      PALETTE.clanEcho,
      null,
      false,
      fixedRng,
      'ally_1',
      'major',
      820,
      0,
      {
        category: 'damage',
        priority: 3,
        numericTotal: 99959,
        damageKind: 'echo',
        effectiveness: null,
      },
    );
    const lateBeat0 = lateInternals.callouts[0]!;
    expect(lateBeat0.durationMs).toBe(1100);
    // Beat-0 must have repositioned away from the colliding (420, 185) slot!
    const lateMoved = Math.abs(lateBeat0.x - 420) > 1 || Math.abs(lateBeat0.y - 185) > 1;
    expect(
      lateMoved,
      `Beat-0 "${lateBeat0.text}" must detect [820ms, 1100ms] late-flight proximity to delayMs=400 Beat-2 and reposition`,
    ).toBe(true);
    for (let tMs = 0; tMs <= lateBeat0.durationMs; tMs += 10) {
      const age0 = lateBeat0.ageMs + tMs;
      const age2 = lateBeat2.ageMs + tMs;
      if (age0 >= 0 && age0 < lateBeat0.durationMs && age2 >= 0 && age2 < lateBeat2.durationMs) {
        const box0 = computeDrawnCalloutBoxAt(lateDir, lateBeat0, age0);
        const box2 = computeDrawnCalloutBoxAt(lateDir, lateBeat2, age2);
        expect(
          boxesOverlap(box0, box2),
          `delayMs=400 late-flight: Beat-0 and Beat-2 overlapped at t=${tMs}ms`,
        ).toBe(false);
      }
    }

    // 2c. Also verify Branch A (status), Branch C (heal), and Branch 1b (non-numeric '破盾')
    //     all pass existing.durationMs (1100ms) instead of shorter totalMs (720ms) when coalescing!
    const verifyBranchHorizon = (
      branchLabel: string,
      spawnExisting: (internals: DirectorInternals) => void,
      spawnIncoming: (internals: DirectorInternals) => void,
      neighborX: number,
    ): void => {
      const d = new BattleVfxDirector({ calloutClarity: true, maxParticles: 0 });
      const intern = getInternals(d);
      spawnExisting(intern);
      intern.spawnCallout(
        neighborX,
        185,
        '24',
        20,
        PALETTE.textPrimary,
        null,
        false,
        fixedRng,
        'ally_2',
        'major',
        720,
        760, // falls strictly inside [720ms, 1100ms]
        {
          category: 'damage',
          priority: 3,
          numericTotal: 24,
          damageKind: 'hit',
          effectiveness: 'neutral',
        },
      );
      expect(intern.callouts, `${branchLabel}: expected 2 callouts`).toHaveLength(2);
      const nb = intern.callouts[1]!;
      expect(nb.x, `${branchLabel}: neighbor setup x`).toBeCloseTo(neighborX, 1);
      spawnIncoming(intern);
      expect(intern.callouts, `${branchLabel}: incoming must coalesce in-place`).toHaveLength(2);
      const c0 = intern.callouts[0]!;
      expect(c0.durationMs, `${branchLabel}: existing duration must remain 1100ms`).toBe(1100);
      for (let tMs = 760; tMs <= c0.durationMs; tMs += 10) {
        const a0 = c0.ageMs + tMs;
        const a1 = nb.ageMs + tMs;
        if (a0 >= 0 && a0 < c0.durationMs && a1 >= 0 && a1 < nb.durationMs) {
          const b0 = computeDrawnCalloutBoxAt(d, c0, a0);
          const b1 = computeDrawnCalloutBoxAt(d, nb, a1);
          expect(
            boxesOverlap(b0, b1),
            `${branchLabel}: coalesced "${c0.text}" overlapped delayMs=760 neighbor at t=${tMs}ms`,
          ).toBe(false);
        }
      }
    };

    // Branch A: status ('蚀+1' 1100ms at x=460 + '弱+1' 400ms -> '蚀+1 弱+1' widens into neighbor at x=552)
    verifyBranchHorizon(
      'Branch A (status)',
      (intern) =>
        intern.spawnCallout(460, 185, '蚀+1', 28, PALETTE.clanCorrode, null, false, fixedRng, 'ally_1', 'major', 1100, 0, {
          category: 'status',
          priority: 3,
          numericTotal: null,
          damageKind: null,
          effectiveness: null,
          compactTokens: ['蚀+1'],
        }),
      (intern) =>
        intern.spawnCallout(460, 185, '弱+1', 28, PALETTE.weaknessViolet, null, false, fixedRng, 'ally_1', 'major', 400, 0, {
          category: 'status',
          priority: 3,
          numericTotal: null,
          damageKind: null,
          effectiveness: null,
          compactTokens: ['弱+1'],
        }),
      552,
    );

    // Branch C: heal ('+8' 1100ms at x=460 + '+99990' 720ms -> '+99998' widens into neighbor at x=536)
    verifyBranchHorizon(
      'Branch C (heal)',
      (intern) =>
        intern.spawnCallout(460, 185, '+8', 28, PALETTE.allyTeal, null, false, fixedRng, 'ally_1', 'major', 1100, 0, {
          category: 'heal',
          priority: 3,
          numericTotal: 8,
          damageKind: null,
          effectiveness: null,
        }),
      (intern) =>
        intern.spawnCallout(460, 185, '+99990', 28, PALETTE.allyTeal, null, false, fixedRng, 'ally_1', 'major', 720, 0, {
          category: 'heal',
          priority: 3,
          numericTotal: 99990,
          damageKind: null,
          effectiveness: null,
        }),
      536,
    );

    // Branch 1b: non-numeric status ('破盾' 1100ms at x=460 + '破盾' 720ms coalesced while neighbor sits inside its box at delayMs=760)
    const b1bDir = new BattleVfxDirector({ calloutClarity: true, maxParticles: 0 });
    const b1bIntern = getInternals(b1bDir);
    b1bIntern.spawnCallout(460, 185, '破盾', 26, PALETTE.amberBright, null, false, fixedRng, 'ally_1', 'major', 1100, 0, {
      category: 'break',
      priority: 5,
      numericTotal: null,
      damageKind: null,
      effectiveness: null,
    });
    b1bIntern.spawnCallout(580, 185, '24', 20, PALETTE.textPrimary, null, false, fixedRng, 'ally_2', 'major', 720, 760, {
      category: 'damage',
      priority: 3,
      numericTotal: 24,
      damageKind: 'hit',
      effectiveness: 'neutral',
    });
    b1bIntern.callouts[1]!.x = 460;
    b1bIntern.callouts[1]!.y = 185;
    b1bIntern.spawnCallout(460, 185, '破盾', 26, PALETTE.amberBright, null, false, fixedRng, 'ally_1', 'major', 720, 0, {
      category: 'break',
      priority: 5,
      numericTotal: null,
      damageKind: null,
      effectiveness: null,
    });
    const breakC0 = b1bIntern.callouts[0]!;
    const breakNb = b1bIntern.callouts[1]!;
    expect(breakC0.durationMs).toBe(1100);
    for (let tMs = 760; tMs <= breakC0.durationMs; tMs += 10) {
      const a0 = breakC0.ageMs + tMs;
      const a1 = breakNb.ageMs + tMs;
      if (a0 >= 0 && a0 < breakC0.durationMs && a1 >= 0 && a1 < breakNb.durationMs) {
        const box0 = computeDrawnCalloutBoxAt(b1bDir, breakC0, a0);
        const box1 = computeDrawnCalloutBoxAt(b1bDir, breakNb, a1);
        expect(
          boxesOverlap(box0, box1),
          `Branch 1b (破盾): overlapped delayMs=760 neighbor at t=${tMs}ms`,
        ).toBe(false);
      }
    }
  });
});

describe('R10 [AUDIT-N4][P2] — Hoisted STATUS_COLOR_MAP & Zero-Closure triggerWeaknessAdd', () => {
  it('hoists STATUS_COLOR_MAP to module scope with 0 local array literals, 0 .find() calls, and 0 arrow closures in triggerWeaknessAdd', () => {
    const vfxPath = path.resolve(process.cwd(), 'src/render/vfx.ts');
    const source = fs.readFileSync(vfxPath, 'utf8');

    // Module-level STATUS_COLOR_MAP must exist before BattleVfxDirector class definition
    const classIdx = source.indexOf('export class BattleVfxDirector');
    expect(classIdx).toBeGreaterThan(0);
    const moduleScope = source.slice(0, classIdx);
    expect(
      moduleScope,
      'STATUS_COLOR_MAP must be hoisted to module scope as a readonly constant table',
    ).toMatch(/\bconst\s+STATUS_COLOR_MAP\b/);

    const methodBody = extractBalancedMethodBody(source, 'private triggerWeaknessAdd(');
    expect(methodBody, 'triggerWeaknessAdd must exist on BattleVfxDirector').not.toBeNull();
    expect(methodBody!.length).toBeGreaterThan(200);

    expect(
      methodBody,
      'triggerWeaknessAdd must NOT allocate a local statusColorMap array literal',
    ).not.toMatch(/\bconst\s+statusColorMap\s*[:=]/);
    expect(
      methodBody,
      'triggerWeaknessAdd must NOT call .find() per status application',
    ).not.toContain('.find(');
    expect(
      methodBody!.match(/=>/g) ?? [],
      'triggerWeaknessAdd must contain strictly 0 arrow closures',
    ).toEqual([]);
  });

  it('maps all 6 status label families (all 7 prefixes + default weakness fallback) to exact palette colors and stage effects', () => {
    const cases: ReadonlyArray<{
      readonly label: string;
      readonly expectedColor: string;
      readonly expectedEffectKind: string | null;
      readonly expectedText: string;
    }> = [
      { label: '蚀+1', expectedColor: PALETTE.clanCorrode, expectedEffectKind: 'corrode_burst', expectedText: '蚀+1' },
      { label: '印+2', expectedColor: PALETTE.amberBright, expectedEffectKind: 'seal_stamp', expectedText: '印+2' },
      { label: '余响+1', expectedColor: PALETTE.clanEcho, expectedEffectKind: 'echo_wave', expectedText: '余响+1' },
      { label: '鸣+1', expectedColor: PALETTE.clanEcho, expectedEffectKind: 'echo_wave', expectedText: '鸣+1' },
      { label: '烬+1', expectedColor: PALETTE.clanEmber, expectedEffectKind: 'ember_flare', expectedText: '烬+1' },
      { label: '易伤+1', expectedColor: PALETTE.dangerCoral, expectedEffectKind: null, expectedText: '易伤+1' },
      { label: '封印+1', expectedColor: PALETTE.dangerCoral, expectedEffectKind: null, expectedText: '封印+1' },
      { label: '', expectedColor: PALETTE.weaknessViolet, expectedEffectKind: 'weakness_glyph', expectedText: '弱+2' },
    ];

    for (const sc of cases) {
      const dir = new BattleVfxDirector({ calloutClarity: false, maxParticles: 0 });
      dir.trigger(
        makeEvent({
          id: `r10_status_${sc.label || 'default_weakness'}`,
          kind: 'weakness_add',
          targetId: 'foe_1',
          value: 2,
          label: sc.label,
        }),
        { targetPos: BATTLE_STAGE_SLOTS.foeFront },
      );

      const intern = getInternals(dir);
      expect(intern.callouts, `status "${sc.label}": expected 1 callout`).toHaveLength(1);
      expect(intern.callouts[0]!.color, `status "${sc.label}": color mismatch`).toBe(sc.expectedColor);
      expect(intern.callouts[0]!.text, `status "${sc.label}": text mismatch`).toBe(sc.expectedText);

      if (sc.expectedEffectKind !== null) {
        expect(
          intern.stageEffects.some((e) => e.kind === sc.expectedEffectKind),
          `status "${sc.label}": expected stage effect "${sc.expectedEffectKind}"`,
        ).toBe(true);
      } else {
        expect(
          intern.stageEffects.length,
          `status "${sc.label}": expected no extra glyph stage effect`,
        ).toBe(0);
      }
    }
  });
});
