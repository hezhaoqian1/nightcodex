import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { BATTLE_STAGE_SLOTS, VIEWPORT, type Point2D } from '../src/render/coords';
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
  readonly fills: PaintOpRecord[];
  readonly arcs: RecordedArc[];
  readonly ellipses: RecordedEllipse[];
  readonly vertices: RecordedVertex[];
  readonly fonts: string[];
  readonly radialGradients: MockGradient[];
  readonly nonFiniteCalls: string[];
  readonly domainViolations: string[];
  readonly saveDepth: () => number;
  readonly minSaveDepth: () => number;
}

interface InternalStageEffect {
  readonly kind: string;
  ageMs: number;
  durationMs: number;
  readonly targetId: string | null;
}

interface InternalCallout {
  readonly text: string;
  readonly baseText: string;
  ageMs: number;
  durationMs: number;
  readonly targetId: string | null;
}

interface DirectorInternals {
  stageEffects: InternalStageEffect[];
  hitFlashes: Array<{ unitId: string; ageMs: number; durationMs: number }>;
  pendingExternalFlashClocksMs: number[];
  lastShownGlobalFlashClockMs: number;
  lastShownImpactFlashClockMs: number;
  callouts: InternalCallout[];
  calloutBudgetDirty: boolean;
  enforceVisibleCalloutBudget: () => void;
}

function getInternals(dir: BattleVfxDirector): DirectorInternals {
  return dir as unknown as DirectorInternals;
}

function makeEvent(
  overrides: Partial<BattleEventView> & { readonly id: string; readonly kind: BattleEventKind },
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
    return (
      Number(rgbMatch[1]) === 255 &&
      Number(rgbMatch[2]) === 255 &&
      Number(rgbMatch[3]) === 255
    );
  }
  return false;
}

function isWarmIvoryColor(style: PaintStyle): boolean {
  if (typeof style !== 'string') {
    return style.stops.some((s) => isWarmIvoryColor(s.color));
  }
  const low = style.trim().toLowerCase().replace(/\s+/g, '');
  return low === '#fff6df' || low === 'rgb(255,246,223)' || low.startsWith('rgba(255,246,223,');
}

function createRecorder(): TestRecorder {
  const paints: PaintOpRecord[] = [];
  const fills: PaintOpRecord[] = [];
  const arcs: RecordedArc[] = [];
  const ellipses: RecordedEllipse[] = [];
  const vertices: RecordedVertex[] = [];
  const fonts: string[] = [];
  const radialGradients: MockGradient[] = [];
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
    const grad: MockGradient = {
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
    if (kind === 'radial') {
      radialGradients.push(grad);
    }
    return grad;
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
    quadraticCurveTo(cpx: number, cpy: number, x: number, y: number) {
      checkFinite('quadraticCurveTo', [cpx, cpy, x, y]);
    },
    bezierCurveTo(cp1x: number, cp1y: number, cp2x: number, cp2y: number, x: number, y: number) {
      checkFinite('bezierCurveTo', [cp1x, cp1y, cp2x, cp2y, x, y]);
    },
    arc(x: number, y: number, r: number, startAngle: number, endAngle: number) {
      checkFinite('arc', [x, y, r, startAngle, endAngle]);
      if (r < 0) {
        domainViolations.push(`arc negative radius: ${r}`);
      }
      const w = toWorld(x, y);
      const scaleX = Math.hypot(m.a, m.b);
      const scaleY = Math.hypot(m.c, m.d);
      arcs.push({
        worldX: w.x,
        worldY: w.y,
        worldRadius: r * (scaleX + scaleY) * 0.5,
        startAngle,
        endAngle,
      });
    },
    ellipse(
      x: number,
      y: number,
      rx: number,
      ry: number,
      rotation: number,
      startAngle: number,
      endAngle: number,
    ) {
      checkFinite('ellipse', [x, y, rx, ry, rotation, startAngle, endAngle]);
      if (rx < 0 || ry < 0) {
        domainViolations.push(`ellipse negative radius: ${rx},${ry}`);
      }
      const w = toWorld(x, y);
      const scaleX = Math.hypot(m.a, m.b);
      const scaleY = Math.hypot(m.c, m.d);
      ellipses.push({
        worldX: w.x,
        worldY: w.y,
        worldRx: rx * scaleX,
        worldRy: ry * scaleY,
        rotation,
      });
    },
    rect(x: number, y: number, w: number, h: number) {
      checkFinite('rect', [x, y, w, h]);
    },
    fill() {
      const rec: PaintOpRecord = {
        op: 'fill',
        style: state.fillStyle,
        globalAlpha: state.globalAlpha,
        effectiveAlpha: state.globalAlpha * parseColorAlpha(state.fillStyle),
      };
      paints.push(rec);
      fills.push(rec);
    },
    stroke() {
      paints.push({
        op: 'stroke',
        style: state.strokeStyle,
        globalAlpha: state.globalAlpha,
        effectiveAlpha: state.globalAlpha * parseColorAlpha(state.strokeStyle),
      });
    },
    fillRect(x: number, y: number, w: number, h: number) {
      checkFinite('fillRect', [x, y, w, h]);
      const rec: PaintOpRecord = {
        op: 'fillRect',
        style: state.fillStyle,
        globalAlpha: state.globalAlpha,
        effectiveAlpha: state.globalAlpha * parseColorAlpha(state.fillStyle),
      };
      paints.push(rec);
      fills.push(rec);
    },
    strokeRect(x: number, y: number, w: number, h: number) {
      checkFinite('strokeRect', [x, y, w, h]);
      paints.push({
        op: 'strokeRect',
        style: state.strokeStyle,
        globalAlpha: state.globalAlpha,
        effectiveAlpha: state.globalAlpha * parseColorAlpha(state.strokeStyle),
      });
    },
    setLineDash(segments: number[]) {
      checkFinite('setLineDash', segments);
    },
    createLinearGradient(x0: number, y0: number, x1: number, y1: number) {
      return makeGrad('linear', [x0, y0, x1, y1]);
    },
    createRadialGradient(
      x0: number,
      y0: number,
      r0: number,
      x1: number,
      y1: number,
      r1: number,
    ) {
      return makeGrad('radial', [x0, y0, r0, x1, y1, r1]);
    },
    measureText(text: string) {
      return { width: text.length * 10 };
    },
    fillText(_text: string, x: number, y: number) {
      checkFinite('fillText', [x, y]);
    },
    strokeText(_text: string, x: number, y: number) {
      checkFinite('strokeText', [x, y]);
    },
  };

  return {
    ctx: ctxObj as unknown as CanvasRenderingContext2D,
    paints,
    fills,
    arcs,
    ellipses,
    vertices,
    fonts,
    radialGradients,
    nonFiniteCalls,
    domainViolations,
    saveDepth: () => depth,
    minSaveDepth: () => minDepth,
  };
}

function assertCleanCanvas(rec: TestRecorder, label: string): void {
  expect(rec.nonFiniteCalls, `${label}: non-finite Canvas2D args`).toEqual([]);
  expect(rec.domainViolations, `${label}: Canvas2D domain violations`).toEqual([]);
  expect(rec.saveDepth(), `${label}: balanced save/restore`).toBe(0);
  expect(rec.minSaveDepth(), `${label}: never underflow save stack`).toBeGreaterThanOrEqual(0);
  for (const p of rec.paints) {
    expect(isPureWhiteColor(p.style), `${label}: forbidden pure white paint`).toBe(false);
  }
  for (const f of rec.fonts) {
    expect(parseFontPx(f), `${label}: canvas font >= 12px (${f})`).toBeGreaterThanOrEqual(12);
  }
}

function extractBalancedMethodBody(source: string, signature: string): string | null {
  const start = source.indexOf(signature);
  if (start < 0) return null;
  const openParen = source.indexOf('(', start);
  if (openParen < 0) return null;
  let parenDepth = 0;
  let closeParen = -1;
  for (let i = openParen; i < source.length; i += 1) {
    const ch = source[i];
    if (ch === '(') parenDepth += 1;
    else if (ch === ')') {
      parenDepth -= 1;
      if (parenDepth === 0) {
        closeParen = i;
        break;
      }
    }
  }
  if (closeParen < 0) return null;
  let braceStart = -1;
  let typeDepth = 0;
  for (let i = closeParen + 1; i < source.length; i += 1) {
    const ch = source[i];
    if (ch === '{') {
      const before = source.slice(closeParen + 1, i).trim();
      if (typeDepth === 0 && (before.length === 0 || !before.endsWith(':'))) {
        braceStart = i;
        break;
      }
      typeDepth += 1;
    } else if (ch === '}' && typeDepth > 0) {
      typeDepth -= 1;
    }
  }
  if (braceStart < 0) return null;
  let depth = 0;
  for (let i = braceStart; i < source.length; i += 1) {
    const ch = source[i];
    if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) {
        return source.slice(braceStart, i + 1);
      }
    }
  }
  return null;
}

describe('R12 [P1-2] & [R47-3][P1] — setReducedMotion(true) Flash Purge & Zero Zombie Flashes Under reducedMotion', () => {
  it('purges active & delayed impact_flash plus pendingExternalFlashClocksMs on mid-battle setReducedMotion(true) so neither resurrects or advances flash clocks', () => {
    // 1. Beat-0 active crit (0ms) + delayed Beat-1 crit (120ms) + recordExternalFlash(160)
    const dirA = new BattleVfxDirector({ reducedMotion: false, maxParticles: 80 });
    const intA = getInternals(dirA);

    dirA.trigger(
      makeEvent({ id: 'r12_d1_b0', kind: 'crit', sourceId: 'ally_1', targetId: 'foe_1', value: 64 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'fire',
        skillTier: 'heavy',
        delayMs: 0,
      },
    );
    dirA.trigger(
      makeEvent({ id: 'r12_d1_b1', kind: 'crit', sourceId: 'foe_1', targetId: 'ally_1', value: 48 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.foeFront,
        targetPos: BATTLE_STAGE_SLOTS.allyFront,
        element: 'metal',
        skillTier: 'heavy',
        delayMs: 120,
      },
    );
    dirA.recordExternalFlash(160);

    expect(intA.stageEffects.filter((e) => e.kind === 'impact_flash').length).toBeGreaterThanOrEqual(1);
    expect(intA.pendingExternalFlashClocksMs.length).toBe(1);
    expect(intA.lastShownGlobalFlashClockMs).toBe(0);

    dirA.setReducedMotion(true);

    expect(
      intA.stageEffects.filter((e) => e.kind === 'impact_flash').length,
      'setReducedMotion(true) must immediately purge all impact_flash stage effects',
    ).toBe(0);
    expect(
      intA.pendingExternalFlashClocksMs.length,
      'setReducedMotion(true) must immediately clear pendingExternalFlashClocksMs',
    ).toBe(0);
    expect(intA.hitFlashes.length).toBe(0);

    // Advance 50ms under reducedMotion, toggle back to full motion, advance 80ms (t=130ms < 145ms Beat-0 duration)
    dirA.update(0.05);
    dirA.setReducedMotion(false);
    dirA.update(0.08);

    const recA1 = createRecorder();
    dirA.draw(recA1.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    assertCleanCanvas(recA1, 'mid-battle toggle back t=130ms');
    expect(
      recA1.radialGradients.length,
      'former Beat-0 impact_flash must never resurrect after setReducedMotion(false)',
    ).toBe(0);
    expect(
      recA1.fills.filter((f) => typeof f.style !== 'string' && f.style.kind === 'radial').length,
    ).toBe(0);

    // Advance past former 160ms external flash (t=180ms): lastShownGlobalFlashClockMs must stay at 0
    dirA.update(0.05);
    expect(
      intA.lastShownGlobalFlashClockMs,
      'purged pendingExternalFlashClocksMs must never advance lastShownGlobalFlashClockMs',
    ).toBe(0);

    // 2. Active Beat-0 (0ms) + delayed Beat-1 (360ms, >=334ms so both impact_flash slots are queued) + external flash (380ms)
    const dirB = new BattleVfxDirector({ reducedMotion: false, maxParticles: 80 });
    const intB = getInternals(dirB);

    dirB.trigger(
      makeEvent({ id: 'r12_d1_b0_2', kind: 'crit', sourceId: 'ally_1', targetId: 'foe_1', value: 64 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'fire',
        delayMs: 0,
      },
    );
    dirB.trigger(
      makeEvent({ id: 'r12_d1_b1_360', kind: 'crit', sourceId: 'foe_1', targetId: 'ally_1', value: 52 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.foeFront,
        targetPos: BATTLE_STAGE_SLOTS.allyFront,
        element: 'water',
        delayMs: 360,
      },
    );
    dirB.recordExternalFlash(380);

    expect(intB.stageEffects.filter((e) => e.kind === 'impact_flash').length).toBe(2);
    expect(intB.pendingExternalFlashClocksMs.length).toBe(1);

    dirB.setReducedMotion(true);
    expect(intB.stageEffects.filter((e) => e.kind === 'impact_flash').length).toBe(0);
    expect(intB.pendingExternalFlashClocksMs.length).toBe(0);

    dirB.update(0.05);
    dirB.setReducedMotion(false);
    dirB.update(0.35); // t=400ms > 360ms & 380ms

    const recB = createRecorder();
    dirB.draw(recB.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    assertCleanCanvas(recB, 'delayed Beat-1 360ms after toggle back');
    expect(
      recB.radialGradients.length,
      'purged delayed Beat-1 impact_flash must never fire after toggle back',
    ).toBe(0);
    expect(
      intB.lastShownGlobalFlashClockMs,
      'purged Beat-1 impact_flash & external flash must never advance lastShownGlobalFlashClockMs',
    ).toBe(0);

    // 3. Standalone delayed crit (120ms) + same-beat recordExternalFlash(140) with fresh -Infinity clock
    const dirC = new BattleVfxDirector({ reducedMotion: false });
    const intC = getInternals(dirC);

    dirC.trigger(
      makeEvent({ id: 'r12_d1_delayed_only', kind: 'crit', sourceId: 'ally_1', targetId: 'foe_1', value: 50 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'earth',
        delayMs: 120,
      },
    );
    dirC.recordExternalFlash(140);

    expect(intC.stageEffects.filter((e) => e.kind === 'impact_flash').length).toBe(1);
    expect(intC.pendingExternalFlashClocksMs.length).toBe(1);

    dirC.setReducedMotion(true);
    expect(intC.stageEffects.filter((e) => e.kind === 'impact_flash').length).toBe(0);
    expect(intC.pendingExternalFlashClocksMs.length).toBe(0);

    dirC.update(0.05);
    dirC.setReducedMotion(false);
    dirC.update(0.1); // t=150ms > both 120ms Beat-1 flash & 140ms external flash

    const recC = createRecorder();
    dirC.draw(recC.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    assertCleanCanvas(recC, 'standalone delayed crit after purge');
    expect(recC.radialGradients.length).toBe(0);
    expect(intC.lastShownGlobalFlashClockMs).toBe(Number.NEGATIVE_INFINITY);
    expect(dirC.wouldExceedFlashRateAt(200)).toBe(false);
  });

  it('never enqueues zombie impact_flash or UnitHitFlash entries or poisons <3Hz clocks when triggered while reducedMotion: true', () => {
    const scenarios: ReadonlyArray<{
      readonly label: string;
      readonly kind: 'crit' | 'shield_break' | 'hit';
      readonly element: ElementId;
    }> = [
      { label: 'crit', kind: 'crit', element: 'fire' },
      { label: 'shield_break', kind: 'shield_break', element: 'water' },
      { label: 'hit', kind: 'hit', element: 'metal' },
    ];

    for (const sc of scenarios) {
      const dir = new BattleVfxDirector({ reducedMotion: true });
      const internal = getInternals(dir);

      dir.trigger(
        makeEvent({
          id: `r12_rm_imm_${sc.label}`,
          kind: sc.kind,
          sourceId: 'ally_1',
          targetId: 'foe_1',
          value: sc.kind === 'shield_break' ? null : 42,
          effectiveness: 'advantage',
        }),
        {
          sourcePos: BATTLE_STAGE_SLOTS.allyFront,
          targetPos: BATTLE_STAGE_SLOTS.foeFront,
          element: sc.element,
          skillTier: 'heavy',
          delayMs: 0,
        },
      );
      dir.trigger(
        makeEvent({
          id: `r12_rm_del_${sc.label}`,
          kind: sc.kind,
          sourceId: 'foe_1',
          targetId: 'ally_1',
          value: sc.kind === 'shield_break' ? null : 36,
          effectiveness: 'advantage',
        }),
        {
          sourcePos: BATTLE_STAGE_SLOTS.foeFront,
          targetPos: BATTLE_STAGE_SLOTS.allyFront,
          element: sc.element,
          skillTier: 'heavy',
          delayMs: 120,
        },
      );
      dir.recordExternalFlash(160);

      expect(
        internal.stageEffects.filter((e) => e.kind === 'impact_flash').length,
        `${sc.label}: reducedMotion must enqueue 0 impact_flash slots`,
      ).toBe(0);
      expect(
        internal.hitFlashes.length,
        `${sc.label}: reducedMotion must enqueue 0 hitFlashes`,
      ).toBe(0);
      expect(
        internal.pendingExternalFlashClocksMs.length,
        `${sc.label}: reducedMotion must enqueue 0 pendingExternalFlashClocksMs`,
      ).toBe(0);
      expect(
        internal.lastShownGlobalFlashClockMs,
        `${sc.label}: reducedMotion must not advance lastShownGlobalFlashClockMs`,
      ).toBe(Number.NEGATIVE_INFINITY);
      expect(
        internal.lastShownImpactFlashClockMs,
        `${sc.label}: reducedMotion must not advance lastShownImpactFlashClockMs`,
      ).toBe(Number.NEGATIVE_INFINITY);
      expect(
        dir.wouldExceedFlashRateAt(200),
        `${sc.label}: reducedMotion must leave wouldExceedFlashRateAt(200) === false`,
      ).toBe(false);

      // Toggling setReducedMotion(false) mid-effect must pop 0 zombie flashes!
      dir.setReducedMotion(false);
      dir.update(0.04);
      const recEarly = createRecorder();
      dir.draw(recEarly.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      assertCleanCanvas(recEarly, `${sc.label} mid-effect toggle early`);
      expect(
        recEarly.radialGradients.length,
        `${sc.label}: toggling setReducedMotion(false) mid-effect must emit 0 zombie radial flashes`,
      ).toBe(0);
      expect(dir.getUnitTransform('foe_1').hitFlash).toBe(0);

      dir.update(0.11); // t=150ms > 120ms delayed beat
      const recLate = createRecorder();
      dir.draw(recLate.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      assertCleanCanvas(recLate, `${sc.label} mid-effect toggle late`);
      expect(recLate.radialGradients.length).toBe(0);
      expect(dir.getUnitTransform('ally_1').hitFlash).toBe(0);
      expect(internal.lastShownGlobalFlashClockMs).toBe(Number.NEGATIVE_INFINITY);
      expect(dir.wouldExceedFlashRateAt(200)).toBe(false);
    }

    // Static hygiene: setReducedMotion must compact stageEffects in-place with 0 closures
    const source = fs.readFileSync(path.resolve(process.cwd(), 'src/render/vfx.ts'), 'utf8');
    const rmBody = extractBalancedMethodBody(source, 'public setReducedMotion(');
    expect(rmBody).not.toBeNull();
    expect(rmBody!.match(/=>/g) ?? [], 'setReducedMotion must have 0 arrow closures').toEqual([]);
    expect(rmBody!.includes('.filter('), 'setReducedMotion must not allocate via .filter()').toBe(false);
  });
});

describe('R12 [P1-3] — Frozen Geometry Under OS reducedStimulus Across 4 Remaining Stage Effects', () => {
  it('freezes arc, ellipse, and vertex coordinates across mid-life timestamps while preserving smooth alpha fades for defeat_ring, frost_ring, bind_fail_rage, and miss_ghost', () => {
    interface FrozenCase {
      readonly name: string;
      readonly triggerFn: (d: BattleVfxDirector) => void;
      readonly t1Sec: number;
      readonly dt2Sec: number;
      readonly expectArcs?: boolean;
      readonly expectEllipses?: boolean;
      readonly expectVertices?: boolean;
      readonly expectZeroFills?: boolean;
      readonly maxIvoryAlpha?: number;
    }

    const cases: readonly FrozenCase[] = [
      {
        name: 'defeat_ring (normal elemental)',
        triggerFn: (d) =>
          d.triggerUnitDefeat('foe_1', BATTLE_STAGE_SLOTS.foeFront, 0, {
            element: 'fire',
          }),
        t1Sec: 0.11, // age 110ms -> t=0.250 (> 0.24 peak, accent active)
        dt2Sec: 0.1, // age 210ms -> t=0.477 (accent still visible > 0.01, alpha smoothly fading)
        expectEllipses: true,
        expectVertices: true,
        expectZeroFills: true,
      },
      {
        name: 'defeat_ring (boss elemental)',
        triggerFn: (d) =>
          d.triggerUnitDefeat('foe_boss', BATTLE_STAGE_SLOTS.foeFront, 0, {
            isBoss: true,
            element: 'water',
          }),
        t1Sec: 0.11,
        dt2Sec: 0.1,
        expectEllipses: true,
        expectVertices: true,
        expectZeroFills: true,
      },
      {
        name: 'frost_ring (shield_break)',
        triggerFn: (d) =>
          d.trigger(
            makeEvent({ id: 'r12_rs_frost', kind: 'shield_break', targetId: 'foe_1', value: null }),
            { targetPos: BATTLE_STAGE_SLOTS.foeFront },
          ),
        // shield_break has 95ms hitstop & 160ms non-frozen impact_flash;
        // at real t=200ms impact_flash has expired and frost_ring age=105ms (t=0.228 > 0.18 plateau);
        // at real t=340ms frost_ring age=245ms (t=0.533).
        t1Sec: 0.2,
        dt2Sec: 0.14,
        expectArcs: true,
        expectVertices: true,
        maxIvoryAlpha: 0.36,
      },
      {
        name: 'bind_fail_rage',
        triggerFn: (d) =>
          d.trigger(
            makeEvent({ id: 'r12_rs_rage', kind: 'bind_fail_rage', targetId: 'foe_1', value: 35 }),
            { targetPos: BATTLE_STAGE_SLOTS.foeFront },
          ),
        t1Sec: 0.08, // age 80ms (t=0.20)
        dt2Sec: 0.16, // age 240ms (t=0.60)
        expectArcs: true,
        expectVertices: true,
      },
      {
        name: 'miss_ghost',
        triggerFn: (d) =>
          d.trigger(
            makeEvent({ id: 'r12_rs_miss', kind: 'miss', sourceId: 'ally_1', targetId: 'foe_1', value: null }),
            { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: BATTLE_STAGE_SLOTS.foeFront },
          ),
        t1Sec: 0.03, // age 30ms of 140ms (t=0.214)
        dt2Sec: 0.06, // age 90ms of 140ms (t=0.643)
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

      if (sc.expectZeroFills) {
        expect(rec1.fills.length, `${sc.name} t1 must remain stroke-only`).toBe(0);
        expect(rec2.fills.length, `${sc.name} t2 must remain stroke-only`).toBe(0);
      }
      if (sc.maxIvoryAlpha !== undefined) {
        for (const p of [...rec1.paints, ...rec2.paints]) {
          if (isWarmIvoryColor(p.style)) {
            expect(
              p.effectiveAlpha,
              `${sc.name}: reducedStimulus warm-ivory alpha must stay <= ${sc.maxIvoryAlpha}`,
            ).toBeLessThanOrEqual(sc.maxIvoryAlpha + 1e-4);
          }
        }
      }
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

      const meanAlpha1 =
        rec1.paints.reduce((sum, p) => sum + p.effectiveAlpha, 0) / rec1.paints.length;
      const meanAlpha2 =
        rec2.paints.reduce((sum, p) => sum + p.effectiveAlpha, 0) / rec2.paints.length;
      expect(
        meanAlpha2,
        `${sc.name}: alpha must smoothly fade down (${meanAlpha1.toFixed(3)} -> ${meanAlpha2.toFixed(3)})`,
      ).toBeLessThan(meanAlpha1 - 0.02);
    }
  });
});

describe('R12 [R47-7][P2] — Legacy !calloutClarity Coalescing Enforces Visible Callout Budget Immediately', () => {
  it('enforces <= maxVisibleCallouts immediately upon stack-delta coalescing (Branch 1) promoting a delayed callout to ageMs=0 without waiting for update()', () => {
    const dir = new BattleVfxDirector({
      calloutClarity: false,
      maxVisibleCallouts: 2,
      maxParticles: 0,
    });
    const internal = getInternals(dir);

    // Fill 2 visible callouts + 1 delayed stack-delta callout ('印 +1' at delayMs=15)
    dir.trigger(
      makeEvent({ id: 'r12_b1_v1', kind: 'weakness_add', targetId: 'foe_1', value: 1, label: '弱 +1' }),
      { targetPos: BATTLE_STAGE_SLOTS.foeFront, delayMs: 0 },
    );
    dir.trigger(
      makeEvent({ id: 'r12_b1_v2', kind: 'weakness_add', targetId: 'foe_2', value: 1, label: '蚀 +1' }),
      { targetPos: BATTLE_STAGE_SLOTS.foeBackSlots[0], delayMs: 0 },
    );
    dir.trigger(
      makeEvent({ id: 'r12_b1_del', kind: 'weakness_add', targetId: 'foe_3', value: 1, label: '印 +1' }),
      { targetPos: BATTLE_STAGE_SLOTS.foeBackSlots[1], delayMs: 15 },
    );

    expect(dir.getVisibleCalloutCount()).toBe(2);
    expect(internal.callouts.filter((c) => c.ageMs < 0).length).toBe(1);

    const budgetSpy = vi.spyOn(internal, 'enforceVisibleCalloutBudget');

    // Coalesce an immediate '印 +1' into the delayed '印 +1', promoting its ageMs from -15 to 0
    dir.trigger(
      makeEvent({ id: 'r12_b1_coal', kind: 'weakness_add', targetId: 'foe_3', value: 1, label: '印 +1' }),
      { targetPos: BATTLE_STAGE_SLOTS.foeBackSlots[1], delayMs: 0 },
    );

    expect(
      budgetSpy,
      'Legacy stack-delta coalescing branch must invoke enforceVisibleCalloutBudget()',
    ).toHaveBeenCalledTimes(1);
    expect(
      internal.callouts.some((c) => c.text === '印 +2' && c.ageMs >= 0),
      'Delayed stack-delta callout must coalesce in-place to "印 +2" and promote to visible (ageMs >= 0)',
    ).toBe(true);
    expect(
      dir.getVisibleCalloutCount(),
      'Visible callout count must immediately obey <= maxVisibleCallouts (2) right after trigger()',
    ).toBeLessThanOrEqual(2);
    expect(internal.callouts.filter((c) => c.ageMs >= 0).length).toBeLessThanOrEqual(2);
    expect(internal.calloutBudgetDirty).toBe(false);
  });

  it('enforces <= maxVisibleCallouts immediately upon same-tick burst coalescing (Branch 2) promoting a delayed callout to ageMs=0 without waiting for update()', () => {
    const dir = new BattleVfxDirector({
      calloutClarity: false,
      maxVisibleCallouts: 2,
      maxParticles: 0,
    });
    const internal = getInternals(dir);

    // Fill 2 visible callouts + 1 delayed hit callout ('9 阻▼' at delayMs=15)
    dir.trigger(
      makeEvent({ id: 'r12_b2_v1', kind: 'weakness_add', targetId: 'foe_1', value: 1, label: '弱 +1' }),
      { targetPos: BATTLE_STAGE_SLOTS.foeFront, delayMs: 0 },
    );
    dir.trigger(
      makeEvent({ id: 'r12_b2_v2', kind: 'weakness_add', targetId: 'foe_2', value: 1, label: '鸣 +1' }),
      { targetPos: BATTLE_STAGE_SLOTS.foeBackSlots[0], delayMs: 0 },
    );
    dir.trigger(
      makeEvent({
        id: 'r12_b2_del',
        kind: 'hit',
        sourceId: 'ally_1',
        targetId: 'foe_3',
        value: 9,
        effectiveness: 'disadvantage',
      }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeBackSlots[1],
        delayMs: 15,
      },
    );

    expect(dir.getVisibleCalloutCount()).toBe(2);
    expect(internal.callouts.filter((c) => c.ageMs < 0).length).toBe(1);

    const budgetSpy = vi.spyOn(internal, 'enforceVisibleCalloutBudget');

    // Coalesce an immediate '9 阻▼' into the delayed '9 阻▼', promoting its ageMs from -15 to 0
    dir.trigger(
      makeEvent({
        id: 'r12_b2_coal',
        kind: 'hit',
        sourceId: 'ally_1',
        targetId: 'foe_3',
        value: 9,
        effectiveness: 'disadvantage',
      }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeBackSlots[1],
        delayMs: 0,
      },
    );

    expect(
      budgetSpy,
      'Legacy same-tick burst coalescing branch must invoke enforceVisibleCalloutBudget()',
    ).toHaveBeenCalledTimes(1);
    expect(
      internal.callouts.some((c) => c.text === '9 阻▼ ×2' && c.ageMs >= 0),
      'Delayed burst callout must coalesce in-place to "9 阻▼ ×2" and promote to visible (ageMs >= 0)',
    ).toBe(true);
    expect(
      dir.getVisibleCalloutCount(),
      'Visible callout count must immediately obey <= maxVisibleCallouts (2) right after trigger()',
    ).toBeLessThanOrEqual(2);
    expect(internal.callouts.filter((c) => c.ageMs >= 0).length).toBeLessThanOrEqual(2);
    expect(internal.calloutBudgetDirty).toBe(false);

    // Static hygiene: spawnCallout keeps strictly 0 nested closures / arrow functions
    const source = fs.readFileSync(path.resolve(process.cwd(), 'src/render/vfx.ts'), 'utf8');
    const spawnBody = extractBalancedMethodBody(source, 'private spawnCallout(');
    expect(spawnBody).not.toBeNull();
    expect(spawnBody!.match(/=>/g) ?? [], 'spawnCallout must keep 0 arrow closures').toEqual([]);
  });
});
