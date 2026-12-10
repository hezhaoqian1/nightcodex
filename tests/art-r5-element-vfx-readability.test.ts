import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { BATTLE_STAGE_SLOTS, VIEWPORT, type Point2D } from '../src/render/coords';
import { ELEMENT_COLORS, PALETTE, type ElementId } from '../src/render/palette';
import { BattleVfxDirector } from '../src/render/vfx';
import {
  WARM_IVORY_GLOW,
  drawAoeSweepEffect,
  drawCastSigil,
  drawEarthStrike,
  drawElementProjectile,
  drawElementResidue,
  drawFireStrike,
  drawMetalStrike,
  drawUltimateSealRing,
  drawWaterStrike,
  drawWoodStrike,
  getElementalDrawOptions,
  isAdvantageStrike,
  isResistedStrike,
  type ElementalDrawOptions,
  type ElementalEffectView,
} from '../src/render/vfxElements';
import type { BattleEventView } from '../src/ui/viewModel';

const ALL_ELEMENTS: readonly ElementId[] = ['metal', 'wood', 'water', 'fire', 'earth'];

const STRIKE_DRAWERS = {
  fire: drawFireStrike,
  water: drawWaterStrike,
  wood: drawWoodStrike,
  metal: drawMetalStrike,
  earth: drawEarthStrike,
} as const;

interface AffineMatrix {
  readonly a: number;
  readonly b: number;
  readonly c: number;
  readonly d: number;
  readonly e: number;
  readonly f: number;
}

interface CanvasState {
  fillStyle: string;
  strokeStyle: string;
  globalAlpha: number;
  lineWidth: number;
  lineCap: string;
  lineJoin: string;
  shadowBlur: number;
}

interface RecordedPathOp {
  readonly op: 'stroke' | 'fill';
  readonly pathId: number;
  readonly style: string;
  readonly lineWidth: number;
  readonly effectiveAlpha: number;
  readonly pts: readonly Point2D[];
  readonly arcs: ReadonlyArray<{
    readonly worldX: number;
    readonly worldY: number;
    readonly worldR: number;
    readonly sa: number;
    readonly ea: number;
  }>;
  readonly ellipses: ReadonlyArray<{
    readonly worldX: number;
    readonly worldY: number;
    readonly worldRx: number;
    readonly worldRy: number;
  }>;
  readonly hadQuad: boolean;
  readonly hadBezier: boolean;
}

interface R5Recorder {
  readonly ctx: CanvasRenderingContext2D;
  readonly opNames: string[];
  readonly paints: RecordedPathOp[];
  readonly strokes: RecordedPathOp[];
  readonly fills: RecordedPathOp[];
  readonly worldPts: Point2D[];
  readonly quadCtrlPts: Point2D[];
  readonly bezierCtrlPts: Point2D[];
  readonly arcs: Array<{
    readonly worldX: number;
    readonly worldY: number;
    readonly worldR: number;
    readonly sa: number;
    readonly ea: number;
  }>;
  readonly recordedEllipses: Array<{
    readonly worldX: number;
    readonly worldY: number;
    readonly worldRx: number;
    readonly worldRy: number;
  }>;
  readonly rotations: number[];
  readonly beziers: () => number;
  readonly quadratics: () => number;
  readonly nonFinite: string[];
  readonly shadowBlurViolations: number[];
  readonly saveDepth: () => number;
  readonly minSaveDepth: () => number;
}

function parseRgb(style: string): readonly [number, number, number] | null {
  const s = style.trim().toLowerCase();
  if (s.startsWith('#') && s.length === 7) {
    return [
      Number.parseInt(s.slice(1, 3), 16),
      Number.parseInt(s.slice(3, 5), 16),
      Number.parseInt(s.slice(5, 7), 16),
    ];
  }
  const m = /^rgba?\(\s*([0-9.]+)\s*,\s*([0-9.]+)\s*,\s*([0-9.]+)/.exec(s);
  if (m) {
    return [Number(m[1]), Number(m[2]), Number(m[3])];
  }
  return null;
}

function parseAlpha(style: string): number {
  const m = /^rgba\(\s*[0-9.]+\s*,\s*[0-9.]+\s*,\s*[0-9.]+\s*,\s*([0-9.]+)\s*\)$/.exec(
    style.trim().toLowerCase(),
  );
  return m ? Number(m[1]) : 1;
}

function isHexStyle(style: string, hex: string): boolean {
  const a = parseRgb(style);
  const b = parseRgb(hex);
  if (!a || !b) return false;
  return a[0] === b[0] && a[1] === b[1] && a[2] === b[2];
}

function createR5Recorder(minimal = false): R5Recorder {
  const opNames: string[] = [];
  const paints: RecordedPathOp[] = [];
  const strokes: RecordedPathOp[] = [];
  const fills: RecordedPathOp[] = [];
  const worldPts: Point2D[] = [];
  const quadCtrlPts: Point2D[] = [];
  const bezierCtrlPts: Point2D[] = [];
  const arcs: Array<{
    readonly worldX: number;
    readonly worldY: number;
    readonly worldR: number;
    readonly sa: number;
    readonly ea: number;
  }> = [];
  const recordedEllipses: Array<{
    readonly worldX: number;
    readonly worldY: number;
    readonly worldRx: number;
    readonly worldRy: number;
  }> = [];
  const rotations: number[] = [];
  const nonFinite: string[] = [];
  const shadowBlurViolations: number[] = [];

  let depth = 0;
  let minDepth = 0;
  let bezierCount = 0;
  let quadCount = 0;
  let pathId = 0;
  let curPathPts: Point2D[] = [];
  let curPathArcs: Array<{
    readonly worldX: number;
    readonly worldY: number;
    readonly worldR: number;
    readonly sa: number;
    readonly ea: number;
  }> = [];
  let curPathEllipses: Array<{
    readonly worldX: number;
    readonly worldY: number;
    readonly worldRx: number;
    readonly worldRy: number;
  }> = [];
  let curPathQuad = false;
  let curPathBezier = false;

  let m: AffineMatrix = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };
  let state: CanvasState = {
    fillStyle: PALETTE.inkDeep,
    strokeStyle: PALETTE.inkDeep,
    globalAlpha: 1,
    lineWidth: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
    shadowBlur: 0,
  };
  const stack: Array<{ state: CanvasState; mat: AffineMatrix }> = [];

  const toWorld = (x: number, y: number): Point2D => ({
    x: m.a * x + m.c * y + m.e,
    y: m.b * x + m.d * y + m.f,
  });

  const checkFinite = (label: string, vals: readonly number[]): void => {
    for (let i = 0; i < vals.length; i += 1) {
      if (!Number.isFinite(vals[i])) {
        nonFinite.push(`${label}[${i}]=${String(vals[i])}`);
      }
    }
  };

  const ctxObj: Record<string, unknown> = {
    get fillStyle(): string {
      return state.fillStyle;
    },
    set fillStyle(v: unknown) {
      state.fillStyle = typeof v === 'string' ? v : '[gradient]';
    },
    get strokeStyle(): string {
      return state.strokeStyle;
    },
    set strokeStyle(v: unknown) {
      state.strokeStyle = typeof v === 'string' ? v : '[gradient]';
    },
    get globalAlpha(): number {
      return state.globalAlpha;
    },
    set globalAlpha(v: number) {
      checkFinite('globalAlpha', [v]);
      state.globalAlpha = v;
    },
    get lineWidth(): number {
      return state.lineWidth;
    },
    set lineWidth(v: number) {
      checkFinite('lineWidth', [v]);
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
    get shadowBlur(): number {
      return state.shadowBlur;
    },
    set shadowBlur(v: number) {
      state.shadowBlur = v;
      if (v > 0) shadowBlurViolations.push(v);
    },
    font: '12px sans-serif',
    textAlign: 'center',
    textBaseline: 'middle',
    miterLimit: 10,
    globalCompositeOperation: 'source-over',
    save() {
      depth += 1;
      stack.push({ state: { ...state }, mat: { ...m } });
      opNames.push('save');
    },
    restore() {
      depth -= 1;
      if (depth < minDepth) minDepth = depth;
      const prev = stack.pop();
      if (prev) {
        state = prev.state;
        m = prev.mat;
      }
      opNames.push('restore');
    },
    translate(tx: number, ty: number) {
      checkFinite('translate', [tx, ty]);
      m = { ...m, e: m.a * tx + m.c * ty + m.e, f: m.b * tx + m.d * ty + m.f };
      opNames.push('translate');
    },
    scale(sx: number, sy: number) {
      checkFinite('scale', [sx, sy]);
      m = { ...m, a: m.a * sx, b: m.b * sx, c: m.c * sy, d: m.d * sy };
      opNames.push('scale');
    },
    rotate(ang: number) {
      checkFinite('rotate', [ang]);
      rotations.push(ang);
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
      opNames.push('rotate');
    },
    beginPath() {
      pathId += 1;
      curPathPts = [];
      curPathArcs = [];
      curPathEllipses = [];
      curPathQuad = false;
      curPathBezier = false;
      opNames.push('beginPath');
    },
    closePath() {
      opNames.push('closePath');
    },
    moveTo(x: number, y: number) {
      checkFinite('moveTo', [x, y]);
      const p = toWorld(x, y);
      worldPts.push(p);
      curPathPts.push(p);
      opNames.push('moveTo');
    },
    lineTo(x: number, y: number) {
      checkFinite('lineTo', [x, y]);
      const p = toWorld(x, y);
      worldPts.push(p);
      curPathPts.push(p);
      opNames.push('lineTo');
    },
    arc(x: number, y: number, r: number, sa: number, ea: number) {
      checkFinite('arc', [x, y, r, sa, ea]);
      const c = toWorld(x, y);
      const sf = Math.max(Math.hypot(m.a, m.b), Math.hypot(m.c, m.d));
      const rec = { worldX: c.x, worldY: c.y, worldR: r * sf, sa, ea };
      arcs.push(rec);
      curPathArcs.push(rec);
      opNames.push('arc');
    },
    stroke() {
      const rec: RecordedPathOp = {
        op: 'stroke',
        pathId,
        style: state.strokeStyle,
        lineWidth: state.lineWidth,
        effectiveAlpha: state.globalAlpha * parseAlpha(state.strokeStyle),
        pts: curPathPts.slice(),
        arcs: curPathArcs.slice(),
        ellipses: curPathEllipses.slice(),
        hadQuad: curPathQuad,
        hadBezier: curPathBezier,
      };
      paints.push(rec);
      strokes.push(rec);
      opNames.push('stroke');
    },
    fill() {
      const rec: RecordedPathOp = {
        op: 'fill',
        pathId,
        style: state.fillStyle,
        lineWidth: state.lineWidth,
        effectiveAlpha: state.globalAlpha * parseAlpha(state.fillStyle),
        pts: curPathPts.slice(),
        arcs: curPathArcs.slice(),
        ellipses: curPathEllipses.slice(),
        hadQuad: curPathQuad,
        hadBezier: curPathBezier,
      };
      paints.push(rec);
      fills.push(rec);
      opNames.push('fill');
    },
    rect() {},
    clip() {},
    fillRect() {},
    strokeRect() {},
    clearRect() {},
    fillText() {},
    strokeText() {},
    createLinearGradient: () => ({ addColorStop() {} }),
    createRadialGradient: () => ({ addColorStop() {} }),
  };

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
      const c = toWorld(x, y);
      const sx = Math.hypot(m.a, m.b);
      const sy = Math.hypot(m.c, m.d);
      const rec = { worldX: c.x, worldY: c.y, worldRx: rx * sx, worldRy: ry * sy };
      recordedEllipses.push(rec);
      curPathEllipses.push(rec);
      opNames.push('ellipse');
    };
    ctxObj.quadraticCurveTo = (cx: number, cy: number, x: number, y: number) => {
      checkFinite('quadraticCurveTo', [cx, cy, x, y]);
      quadCount += 1;
      curPathQuad = true;
      const ctrl = toWorld(cx, cy);
      const pt = toWorld(x, y);
      quadCtrlPts.push(ctrl);
      worldPts.push(pt);
      curPathPts.push(pt);
      opNames.push('quadraticCurveTo');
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
      bezierCount += 1;
      curPathBezier = true;
      bezierCtrlPts.push(toWorld(c1x, c1y), toWorld(c2x, c2y));
      const pt = toWorld(x, y);
      worldPts.push(pt);
      curPathPts.push(pt);
      opNames.push('bezierCurveTo');
    };
    ctxObj.setLineDash = () => {};
    ctxObj.measureText = (t: string) => ({ width: t.length * 10 });
  }

  return {
    ctx: ctxObj as unknown as CanvasRenderingContext2D,
    opNames,
    paints,
    strokes,
    fills,
    worldPts,
    quadCtrlPts,
    bezierCtrlPts,
    arcs,
    recordedEllipses,
    rotations,
    beziers: () => bezierCount,
    quadratics: () => quadCount,
    nonFinite,
    shadowBlurViolations,
    saveDepth: () => depth,
    minSaveDepth: () => minDepth,
  };
}

function geometrySignature(rec: R5Recorder): string {
  const fmt = (n: number): string => (Object.is(n, -0) ? '0.000' : n.toFixed(3));
  return JSON.stringify({
    ops: rec.opNames,
    pts: rec.worldPts.map((p) => `${fmt(p.x)},${fmt(p.y)}`),
    quad: rec.quadCtrlPts.map((p) => `${fmt(p.x)},${fmt(p.y)}`),
    bez: rec.bezierCtrlPts.map((p) => `${fmt(p.x)},${fmt(p.y)}`),
    arcs: rec.arcs.map(
      (a) => `${fmt(a.worldX)},${fmt(a.worldY)},${fmt(a.worldR)},${fmt(a.sa)},${fmt(a.ea)}`,
    ),
    ell: rec.recordedEllipses.map(
      (e) => `${fmt(e.worldX)},${fmt(e.worldY)},${fmt(e.worldRx)},${fmt(e.worldRy)}`,
    ),
    rot: rec.rotations.map((r) => fmt(r)),
  });
}

function assertClean(rec: R5Recorder, label: string): void {
  expect(rec.saveDepth(), `${label}: balanced save/restore`).toBe(0);
  expect(rec.minSaveDepth(), `${label}: no save underflow`).toBe(0);
  expect(rec.nonFinite, `${label}: zero non-finite coords`).toEqual([]);
  expect(rec.shadowBlurViolations, `${label}: zero shadowBlur`).toEqual([]);
  for (const p of rec.paints) {
    expect(isHexStyle(p.style, '#FFFFFF'), `${label}: zero #FFFFFF`).toBe(false);
    expect(isHexStyle(p.style, '#000000'), `${label}: zero #000000`).toBe(false);
  }
}

function hasDarkInkBacking(
  strokes: readonly RecordedPathOp[],
  targetColorHex: string,
  minExtraWidth = 1.4,
): boolean {
  for (let i = 1; i < strokes.length; i += 1) {
    const prev = strokes[i - 1]!;
    const cur = strokes[i]!;
    if (
      prev.pathId === cur.pathId &&
      isHexStyle(prev.style, PALETTE.inkDeep) &&
      isHexStyle(cur.style, targetColorHex) &&
      prev.lineWidth >= cur.lineWidth + minExtraWidth - 1e-4
    ) {
      return true;
    }
  }
  return false;
}

function makeEffect(
  element: ElementId,
  overrides: Partial<ElementalEffectView> = {},
): ElementalEffectView {
  const anchor = overrides.isBackRow ? BATTLE_STAGE_SLOTS.foeBackSlots[0]! : BATTLE_STAGE_SLOTS.foeFront;
  return {
    ageMs: 90,
    durationMs: 300,
    x: anchor.x,
    y: anchor.y,
    sourceX: BATTLE_STAGE_SLOTS.allyFront.x,
    sourceY: BATTLE_STAGE_SLOTS.allyFront.y,
    color: ELEMENT_COLORS[element],
    secondaryColor: ELEMENT_COLORS[element],
    angle: 0,
    scale: 1.0,
    seedPhase: 0.4,
    isHeavy: false,
    element,
    skillTier: 'heavy',
    isBackRow: false,
    suppressCoreFlare: false,
    ...overrides,
  };
}

function makeBattleEvent(
  overrides: Partial<BattleEventView> & { readonly id: string; readonly kind: BattleEventView['kind'] },
): BattleEventView {
  return {
    sourceId: 'ally_1',
    targetId: 'foe_1',
    value: 34,
    effectiveness: 'neutral',
    label: '',
    ...overrides,
  };
}

// =============================================================================
// Upgrade 1: CVD-Safe Advantage vs Resisted Impact & Residue Geometry
// =============================================================================

describe('R5 Upgrade 1 — Advantage breakthrough vs Resisted deflection CVD geometry', () => {
  const optsNorm = getElementalDrawOptions(false, false);
  const optsStim = getElementalDrawOptions(false, true);
  const optsRm = getElementalDrawOptions(true, false);

  it('attenuates resisted strikes (0.68x fill, 0.74x stroke, 0 #FFF6DF) and draws backward-side deflection stop-bar + rebound splinters across all 5 elements and angles', () => {
    for (const element of ALL_ELEMENTS) {
      for (const dirAngle of [0, Math.PI, 0.42, -0.58] as const) {
        const neutralEff = makeEffect(element, {
          angle: dirAngle,
          isHeavy: false,
          suppressCoreFlare: false,
        });
        const resistedEff = makeEffect(element, {
          angle: dirAngle,
          isHeavy: false,
          suppressCoreFlare: false,
          isDisadvantage: true,
        });

        const nRec = createR5Recorder();
        const rRec = createR5Recorder();
        STRIKE_DRAWERS[element](nRec.ctx, neutralEff, 0.25, 0.55, 0.9, optsNorm);
        STRIKE_DRAWERS[element](rRec.ctx, resistedEff, 0.25, 0.55, 0.9, optsNorm);
        assertClean(nRec, `neutral ${element}`);
        assertClean(rRec, `resisted ${element}`);

        // 1. Resisted forces suppressFlare=true -> strictly 0 #FFF6DF paints
        const rIvory = rRec.paints.filter((p) => isHexStyle(p.style, WARM_IVORY_GLOW));
        expect(rIvory, `resisted ${element} must emit 0 #FFF6DF`).toHaveLength(0);

        // 2. Primary elemental fill & stroke attenuation (0.68x fills, 0.74x strokes)
        const elemHex = ELEMENT_COLORS[element];
        const nElemFills = nRec.fills.filter((p) => isHexStyle(p.style, elemHex));
        const rElemFills = rRec.fills.filter((p) => isHexStyle(p.style, elemHex));
        if (nElemFills.length > 0) {
          expect(rElemFills.length).toBe(nElemFills.length);
          const nPeakFill = Math.max(...nElemFills.map((p) => p.effectiveAlpha));
          const rPeakFill = Math.max(...rElemFills.map((p) => p.effectiveAlpha));
          expect(
            rPeakFill,
            `resisted ${element} primary fill must attenuate (~0.68x)`,
          ).toBeLessThanOrEqual(nPeakFill * 0.7 + 1e-3);
        }
        const nElemStrokes = nRec.strokes.filter((p) => isHexStyle(p.style, elemHex));
        const rElemStrokes = rRec.strokes.filter((p) => isHexStyle(p.style, elemHex));
        expect(rElemStrokes.length).toBeGreaterThan(0);
        const nPeakStroke = Math.max(...nElemStrokes.map((p) => p.effectiveAlpha));
        const rPeakStroke = Math.max(...rElemStrokes.map((p) => p.effectiveAlpha));
        expect(
          rPeakStroke,
          `resisted ${element} primary stroke must attenuate (~0.74x)`,
        ).toBeLessThanOrEqual(nPeakStroke * 0.76 + 1e-3);

        // 3. Final two strokes are inkDeep + textSecondary backward deflection accent (0 fills/arcs/curves)
        const tailInk = rRec.strokes.at(-2)!;
        const tailSec = rRec.strokes.at(-1)!;
        expect(tailInk.pathId, `${element} resisted accent strokes same path twice`).toBe(tailSec.pathId);
        expect(isHexStyle(tailInk.style, PALETTE.inkDeep), `${element} resisted under-stroke is inkDeep`).toBe(true);
        expect(isHexStyle(tailSec.style, PALETTE.textSecondary), `${element} resisted top stroke is textSecondary`).toBe(
          true,
        );
        expect(tailInk.lineWidth).toBeGreaterThan(tailSec.lineWidth);
        expect(tailSec.arcs).toHaveLength(0);
        expect(tailSec.ellipses).toHaveLength(0);
        expect(tailSec.hadQuad).toBe(false);
        expect(tailSec.hadBezier).toBe(false);
        expect(tailSec.pts.length, `${element} resisted accent draws stop-bar + twin rebound splinters`).toBeGreaterThanOrEqual(6);

        // Every vertex lies strictly on the INCOMING (backward) side: dot(pt, dir) < 0
        const fx = Math.cos(dirAngle);
        const fy = Math.sin(dirAngle);
        for (const pt of tailSec.pts) {
          const proj = pt.x * fx + pt.y * fy;
          const dist = Math.hypot(pt.x, pt.y);
          expect(proj, `${element} angle=${dirAngle} resisted pt must stay on incoming side (<0)`).toBeLessThan(-2);
          expect(dist, `${element} resisted accent radius <= 36`).toBeLessThanOrEqual(36 + 1e-3);
        }

        // Zero extra rotations & metal curve/arc invariants
        expect(rRec.rotations).toEqual(nRec.rotations);
        if (element === 'metal') {
          expect(rRec.beziers()).toBe(0);
          expect(rRec.quadratics()).toBe(0);
          expect(rRec.arcs).toHaveLength(0);
        }
      }
    }
  });

  it('draws forward-piercing breakthrough chevron + twin asymmetric exit rays on advantage strikes across all 5 elements, strictly opposite of resisted and HUD-safe at scale=3.0', () => {
    for (const element of ALL_ELEMENTS) {
      for (const dirAngle of [0, Math.PI, 0.42, -0.58] as const) {
        const neutralEff = makeEffect(element, {
          angle: dirAngle,
          isHeavy: true,
          color: ELEMENT_COLORS[element],
        });
        const advEff = makeEffect(element, {
          angle: dirAngle,
          isHeavy: true,
          color: PALETTE.amberBright,
        });

        const nRec = createR5Recorder();
        const aRec = createR5Recorder();
        STRIKE_DRAWERS[element](nRec.ctx, neutralEff, 0.25, 0.55, 0.9, optsNorm);
        STRIKE_DRAWERS[element](aRec.ctx, advEff, 0.25, 0.55, 0.9, optsNorm);
        assertClean(aRec, `advantage ${element}`);

        // Final two strokes are inkDeep + amberBright forward breakthrough accent
        const tailInk = aRec.strokes.at(-2)!;
        const tailAmber = aRec.strokes.at(-1)!;
        expect(tailInk.pathId, `${element} advantage accent strokes same path twice`).toBe(tailAmber.pathId);
        expect(isHexStyle(tailInk.style, PALETTE.inkDeep)).toBe(true);
        expect(isHexStyle(tailAmber.style, PALETTE.amberBright)).toBe(true);
        expect(tailInk.lineWidth).toBeGreaterThan(tailAmber.lineWidth);
        expect(tailAmber.arcs).toHaveLength(0);
        expect(tailAmber.ellipses).toHaveLength(0);
        expect(tailAmber.hadQuad).toBe(false);
        expect(tailAmber.hadBezier).toBe(false);
        expect(tailAmber.pts.length, `${element} advantage accent draws chevron + twin breach rays`).toBeGreaterThanOrEqual(7);

        // Every vertex lies strictly on the FORWARD (exit) side: dot(pt, dir) > 0
        const fx = Math.cos(dirAngle);
        const fy = Math.sin(dirAngle);
        for (const pt of tailAmber.pts) {
          const proj = pt.x * fx + pt.y * fy;
          const dist = Math.hypot(pt.x, pt.y);
          expect(proj, `${element} angle=${dirAngle} advantage pt must pierce forward (>0)`).toBeGreaterThan(2);
          expect(dist, `${element} front-row advantage accent <= 54`).toBeLessThanOrEqual(54 + 1e-3);
        }

        // Neutral heavy strike does NOT emit advantage breakthrough accent
        expect(aRec.strokes.length).toBe(nRec.strokes.length + 2);
        expect(aRec.fills.length, `${element} advantage accent is strictly stroke-only`).toBe(nRec.fills.length);
        expect(aRec.rotations).toEqual(nRec.rotations);
        if (element === 'metal') {
          expect(aRec.beziers()).toBe(0);
          expect(aRec.quadratics()).toBe(0);
          expect(aRec.arcs).toHaveLength(0);
        }
        if (element === 'earth') {
          expect(aRec.worldPts.slice(0, 5), 'Earth monolith worldPts[0..4] stay untouched').toEqual(
            nRec.worldPts.slice(0, 5),
          );
        }
      }

      // Extreme scale=3.0 + tilt=±0.34 back-row & front-row HUD clearance caps
      for (const isBackRow of [false, true] as const) {
        for (const tilt of [-0.34, 0.34] as const) {
          const advGiant = makeEffect(element, {
            isBackRow,
            scale: 3.0,
            angle: -Math.PI * 0.5, // worst-case straight up toward [J]/[K] snipe pills
            strikeTiltOffsetRad: tilt,
            isHeavy: true,
            color: PALETTE.amberBright,
            skillTier: 'ultimate',
            isDetonate: true,
          });
          const resGiant = makeEffect(element, {
            isBackRow,
            scale: 3.0,
            angle: Math.PI * 0.5, // incoming side straight up
            strikeTiltOffsetRad: tilt,
            isHeavy: false,
            isDisadvantage: true,
            skillTier: 'ultimate',
          });

          const aRec = createR5Recorder();
          STRIKE_DRAWERS[element](aRec.ctx, advGiant, 0.25, 1.0, 0.95, optsNorm);
          assertClean(aRec, `giant adv ${element} back=${String(isBackRow)}`);
          const advCap = isBackRow ? 34 : 54;
          for (const pt of aRec.strokes.at(-1)!.pts) {
            expect(Math.hypot(pt.x, pt.y), `${element} giant advantage accent <= ${advCap}`).toBeLessThanOrEqual(
              advCap + 1e-3,
            );
          }

          const rRec = createR5Recorder();
          STRIKE_DRAWERS[element](rRec.ctx, resGiant, 0.25, 1.0, 0.95, optsNorm);
          assertClean(rRec, `giant res ${element} back=${String(isBackRow)}`);
          const resCap = isBackRow ? 26 : 36;
          for (const pt of rRec.strokes.at(-1)!.pts) {
            expect(Math.hypot(pt.x, pt.y), `${element} giant resisted accent <= ${resCap}`).toBeLessThanOrEqual(
              resCap + 1e-3,
            );
          }
        }
      }

      // Crit leaves advantage/resisted accents untouched (isCrit: true)
      const critNeutral = makeEffect(element, {
        isHeavy: true,
        color: ELEMENT_COLORS[element],
        isCrit: true,
      });
      const critAmber = makeEffect(element, {
        isHeavy: true,
        color: PALETTE.amberBright,
        isCrit: true,
      });
      const critDisadv = makeEffect(element, {
        isHeavy: true,
        color: PALETTE.amberBright,
        isCrit: true,
        isDisadvantage: true,
      });
      const c1 = createR5Recorder();
      const c2 = createR5Recorder();
      const c3 = createR5Recorder();
      STRIKE_DRAWERS[element](c1.ctx, critNeutral, 0.25, 0.55, 0.9, optsNorm);
      STRIKE_DRAWERS[element](c2.ctx, critAmber, 0.25, 0.55, 0.9, optsNorm);
      STRIKE_DRAWERS[element](c3.ctx, critDisadv, 0.25, 0.55, 0.9, optsNorm);
      expect(c2.strokes.length, `${element} crit skips advantage breakthrough accent`).toBe(c1.strokes.length);
      expect(c3.strokes.length, `${element} crit skips resisted deflection accent`).toBe(c1.strokes.length);
    }
  });

  it('adds stroke-only twin piercing-notch accent on advantage drawElementResidue in both full/calm and reducedMotion while preserving calm metal monotonic decay', () => {
    for (const element of ALL_ELEMENTS) {
      for (const opts of [optsNorm, optsStim, optsRm] as readonly ElementalDrawOptions[]) {
        const neutralRes = makeEffect(element, {
          ageMs: 180,
          durationMs: 440,
          color: ELEMENT_COLORS[element],
          scale: 3.0,
          isBackRow: true,
        });
        const advRes = makeEffect(element, {
          ageMs: 180,
          durationMs: 440,
          color: PALETTE.amberBright,
          scale: 3.0,
          isBackRow: true,
        });
        const disadvAmberRes = makeEffect(element, {
          ageMs: 180,
          durationMs: 440,
          color: PALETTE.amberBright,
          isDisadvantage: true,
          scale: 3.0,
          isBackRow: true,
        });

        const nRec = createR5Recorder();
        const aRec = createR5Recorder();
        const dRec = createR5Recorder();
        drawElementResidue(nRec.ctx, neutralRes, opts);
        drawElementResidue(aRec.ctx, advRes, opts);
        drawElementResidue(dRec.ctx, disadvAmberRes, opts);
        assertClean(aRec, `residue adv ${element}`);

        expect(aRec.strokes.length, `${element} advantage residue adds inkDeep + amberBright notches`).toBe(
          nRec.strokes.length + 2,
        );
        expect(dRec.strokes.length, `${element} disadvantage residue omits advantage notches`).toBe(
          nRec.strokes.length,
        );
        expect(aRec.fills.length, `${element} advantage residue notches emit 0 extra fills`).toBe(
          nRec.fills.length,
        );
        if (opts.reducedMotion) {
          expect(aRec.fills.length, `reducedMotion ${element} advantage residue strictly 0 fills`).toBe(0);
        }

        const tailInk = aRec.strokes.at(-2)!;
        const tailAmber = aRec.strokes.at(-1)!;
        expect(tailInk.pathId).toBe(tailAmber.pathId);
        expect(isHexStyle(tailInk.style, PALETTE.inkDeep)).toBe(true);
        expect(isHexStyle(tailAmber.style, PALETTE.amberBright)).toBe(true);
        expect(tailAmber.arcs).toHaveLength(0);
        expect(tailAmber.ellipses).toHaveLength(0);
        expect(tailAmber.hadQuad).toBe(false);
        expect(tailAmber.hadBezier).toBe(false);

        const anchor = BATTLE_STAGE_SLOTS.foeBackSlots[0]!;
        for (const pt of tailAmber.pts) {
          expect(
            Math.hypot(pt.x - anchor.x, pt.y - anchor.y),
            `back-row advantage residue notch bounded <= 32px`,
          ).toBeLessThanOrEqual(32 + 1e-3);
        }
      }
    }

    // Calm metal advantage residue stays monotonic across t=0.30 -> t=0.40 (no t=0.35 jump)
    const metalAdvEarly = makeEffect('metal', {
      ageMs: 171,
      durationMs: 440,
      color: PALETTE.amberBright,
    });
    const metalAdvLate = makeEffect('metal', {
      ageMs: 209,
      durationMs: 440,
      color: PALETTE.amberBright,
    });
    const rEarly = createR5Recorder();
    const rLate = createR5Recorder();
    drawElementResidue(rEarly.ctx, metalAdvEarly, optsStim);
    drawElementResidue(rLate.ctx, metalAdvLate, optsStim);
    const maxEarly = Math.max(...rEarly.strokes.map((s) => s.effectiveAlpha));
    const maxLate = Math.max(...rLate.strokes.map((s) => s.effectiveAlpha));
    expect(maxLate, 'calm advantage metal residue decays monotonically across t=0.35').toBeLessThanOrEqual(
      maxEarly,
    );
  });

  it('produces opposite directional strike silhouettes via BattleVfxDirector for advantage vs disadvantage hits', () => {
    for (const element of ALL_ELEMENTS) {
      const runStrikeOnly = (effectiveness: 'advantage' | 'disadvantage') => {
        const dir = new BattleVfxDirector({ maxParticles: 0 });
        dir.trigger(
          makeBattleEvent({ id: `r5_dir_${element}_${effectiveness}`, kind: 'hit', effectiveness }),
          {
            sourcePos: BATTLE_STAGE_SLOTS.allyFront,
            targetPos: BATTLE_STAGE_SLOTS.foeFront,
            element,
            skillTier: 'heavy',
          },
        );
        const internals = dir as unknown as { stageEffects: Array<{ kind: string; ageMs: number }> };
        internals.stageEffects = internals.stageEffects.filter((fx) => fx.kind === 'strike_arc');
        internals.stageEffects[0]!.ageMs = 40;
        const rec = createR5Recorder();
        dir.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
        assertClean(rec, `BattleVfxDirector ${element} ${effectiveness}`);
        return rec;
      };

      const advRec = runStrikeOnly('advantage');
      const resRec = runStrikeOnly('disadvantage');
      const advAccent = advRec.strokes.find(
        (s, idx) =>
          idx > 0 &&
          s.pathId === advRec.strokes[idx - 1]!.pathId &&
          isHexStyle(advRec.strokes[idx - 1]!.style, PALETTE.inkDeep) &&
          isHexStyle(s.style, PALETTE.amberBright) &&
          s.pts.length >= 7 &&
          s.pts.every((pt) => pt.x > BATTLE_STAGE_SLOTS.foeFront.x + 2),
      );
      const resAccent = resRec.strokes.find(
        (s, idx) =>
          idx > 0 &&
          s.pathId === resRec.strokes[idx - 1]!.pathId &&
          isHexStyle(resRec.strokes[idx - 1]!.style, PALETTE.inkDeep) &&
          isHexStyle(s.style, PALETTE.textSecondary) &&
          s.pts.length >= 6 &&
          s.pts.every((pt) => pt.x < BATTLE_STAGE_SLOTS.foeFront.x - 2),
      );
      expect(advAccent, `BattleVfxDirector ${element} advantage emits forward amberBright breakthrough`).toBeDefined();
      expect(resAccent, `BattleVfxDirector ${element} disadvantage emits backward textSecondary deflection`).toBeDefined();
    }
  });

  it('classifies advantage vs resisted cleanly via pure helpers and attenuates light-tier resisted strikes without double-stacking deflection strokes', () => {
    for (const element of ALL_ELEMENTS) {
      const neutral = makeEffect(element, { isHeavy: false, color: ELEMENT_COLORS[element] });
      const adv = makeEffect(element, { isHeavy: true, color: PALETTE.amberBright });
      const res = makeEffect(element, { isHeavy: false, isDisadvantage: true });
      const critAdv = makeEffect(element, { isHeavy: true, color: PALETTE.amberBright, isCrit: true });
      const critDis = makeEffect(element, { isHeavy: false, isDisadvantage: true, isCrit: true });

      expect(isAdvantageStrike(neutral)).toBe(false);
      expect(isResistedStrike(neutral)).toBe(false);
      expect(isAdvantageStrike(adv)).toBe(true);
      expect(isResistedStrike(adv)).toBe(false);
      expect(isAdvantageStrike(res)).toBe(false);
      expect(isResistedStrike(res)).toBe(true);
      expect(isAdvantageStrike(critAdv)).toBe(false);
      expect(isResistedStrike(critDis)).toBe(false);

      // Plain light-tier resisted strike attenuates primary fills/strokes and suppresses #FFF6DF,
      // while deferring backward deflection strokes to BattleVfxDirector's dedicated resisted_deflect StageEffect.
      const lightNeutral = makeEffect(element, {
        skillTier: 'light',
        isHeavy: false,
        suppressCoreFlare: true,
      });
      const lightResisted = makeEffect(element, {
        skillTier: 'light',
        isHeavy: false,
        suppressCoreFlare: false,
        isDisadvantage: true,
      });
      const lnRec = createR5Recorder();
      const lrRec = createR5Recorder();
      STRIKE_DRAWERS[element](lnRec.ctx, lightNeutral, 0.25, 0.55, 0.9, optsNorm);
      STRIKE_DRAWERS[element](lrRec.ctx, lightResisted, 0.25, 0.55, 0.9, optsNorm);
      assertClean(lrRec, `light resisted ${element}`);
      expect(lrRec.paints.filter((p) => isHexStyle(p.style, WARM_IVORY_GLOW))).toHaveLength(0);
      expect(lrRec.strokes.length, `light resisted ${element} preserves exact stroke parity for Lever-1`).toBe(
        lnRec.strokes.length,
      );
      const elemHex = ELEMENT_COLORS[element];
      const lnMaxStroke = Math.max(...lnRec.strokes.filter((s) => isHexStyle(s.style, elemHex)).map((s) => s.effectiveAlpha));
      const lrMaxStroke = Math.max(...lrRec.strokes.filter((s) => isHexStyle(s.style, elemHex)).map((s) => s.effectiveAlpha));
      expect(lrMaxStroke).toBeLessThanOrEqual(lnMaxStroke * 0.76 + 1e-3);
    }
  });
});

// =============================================================================
// Upgrade 2: Crisp Dark-Ink Backing Strokes (PALETTE.inkDeep)
// =============================================================================

describe('R5 Upgrade 2 — Dark-ink PALETTE.inkDeep backing strokes on rings, ripples, glints, seals & residues', () => {
  const optsNorm = getElementalDrawOptions(false, false);
  const optsStim = getElementalDrawOptions(false, true);
  const optsRm = getElementalDrawOptions(true, false);

  it('under-strokes Fire corona, Water ripple & counter-wave, Wood whorls, Metal needles & star, and Earth crush lines & shockwave with wider PALETTE.inkDeep on the exact same path', () => {
    // 1. Fire corona ring
    const fireRec = createR5Recorder();
    drawFireStrike(fireRec.ctx, makeEffect('fire'), 0.2, 0.5, 0.9, optsNorm);
    assertClean(fireRec, 'fire ink backing');
    expect(hasDarkInkBacking(fireRec.strokes, PALETTE.elFire, 2.2), 'fire outer corona backed by inkDeep').toBe(true);

    // 2. Water outer ground ripple + jadeBright counter-wave
    const waterRec = createR5Recorder();
    drawWaterStrike(waterRec.ctx, makeEffect('water'), 0.2, 0.5, 0.9, optsNorm);
    assertClean(waterRec, 'water ink backing');
    expect(hasDarkInkBacking(waterRec.strokes, PALETTE.elWater, 2.0), 'water outer ripple backed by inkDeep').toBe(true);
    expect(hasDarkInkBacking(waterRec.strokes, PALETTE.jadeBright, 1.8), 'water counter-wave backed by inkDeep').toBe(
      true,
    );

    // 3. Wood outer whorl & ultimate counter-whorl
    const woodRec = createR5Recorder();
    drawWoodStrike(woodRec.ctx, makeEffect('wood', { skillTier: 'ultimate', isDetonate: true }), 0.2, 0.5, 0.9, optsNorm);
    assertClean(woodRec, 'wood ink backing');
    const woodWhorlBacked = woodRec.strokes.some(
      (s, i) =>
        i > 0 &&
        s.arcs.length === 1 &&
        s.pathId === woodRec.strokes[i - 1]!.pathId &&
        isHexStyle(woodRec.strokes[i - 1]!.style, PALETTE.inkDeep) &&
        isHexStyle(s.style, PALETTE.elWood) &&
        woodRec.strokes[i - 1]!.lineWidth >= s.lineWidth + 1.9,
    );
    const woodUltWhorlBacked = woodRec.strokes.some(
      (s, i) =>
        i > 0 &&
        s.arcs.length === 1 &&
        s.pathId === woodRec.strokes[i - 1]!.pathId &&
        isHexStyle(woodRec.strokes[i - 1]!.style, PALETTE.inkDeep) &&
        isHexStyle(s.style, PALETTE.jadeBright) &&
        woodRec.strokes[i - 1]!.lineWidth >= s.lineWidth + 1.9,
    );
    expect(woodWhorlBacked, 'wood whorl arc backed by inkDeep').toBe(true);
    expect(woodUltWhorlBacked, 'wood ultimate counter-whorl arc backed by inkDeep').toBe(true);

    // 4. Metal parallel needle streaks + 4-point specular star (preserving elMetal norm-vs-rm delta === +1)
    const metalEff = makeEffect('metal', { skillTier: 'light', isHeavy: false, suppressCoreFlare: true });
    const metalNorm = createR5Recorder();
    const metalRm = createR5Recorder();
    drawMetalStrike(metalNorm.ctx, metalEff, 0.15, 0.4, 1.0, optsNorm);
    drawMetalStrike(metalRm.ctx, metalEff, 0.15, 0.4, 1.0, optsRm);
    assertClean(metalNorm, 'metal ink backing');
    expect(metalNorm.beziers()).toBe(0);
    expect(metalNorm.quadratics()).toBe(0);
    expect(metalNorm.arcs).toHaveLength(0);
    const metalNeedleBacked = metalNorm.strokes.filter(
      (s, i) =>
        i > 0 &&
        s.pathId === metalNorm.strokes[i - 1]!.pathId &&
        isHexStyle(metalNorm.strokes[i - 1]!.style, PALETTE.inkDeep) &&
        isHexStyle(s.style, PALETTE.elMetal) &&
        Math.abs(metalNorm.strokes[i - 1]!.lineWidth - 2.6) < 0.05 &&
        Math.abs(s.lineWidth - 1.1) < 0.05,
    );
    const metalStarBacked = metalNorm.strokes.some(
      (s, i) =>
        i > 0 &&
        s.pathId === metalNorm.strokes[i - 1]!.pathId &&
        isHexStyle(metalNorm.strokes[i - 1]!.style, PALETTE.inkDeep) &&
        isHexStyle(s.style, PALETTE.elMetal) &&
        Math.abs(metalNorm.strokes[i - 1]!.lineWidth - 3.0) < 0.05 &&
        Math.abs(s.lineWidth - 1.2) < 0.05,
    );
    expect(metalNeedleBacked.length, 'both metal needle streaks backed by inkDeep lw=2.6').toBe(2);
    expect(metalStarBacked, 'metal 4-point star backed by inkDeep lw=3.0').toBe(true);
    const elMetalNormCount = metalNorm.strokes.filter((s) => isHexStyle(s.style, PALETTE.elMetal)).length;
    const elMetalRmCount = metalRm.strokes.filter((s) => isHexStyle(s.style, PALETTE.elMetal)).length;
    expect(elMetalNormCount, 'elMetal stroke delta norm vs rm strictly +1').toBe(elMetalRmCount + 1);

    // 5. Earth 3 vertical crush lines + basalt shockwave ellipse
    const earthRec = createR5Recorder();
    drawEarthStrike(earthRec.ctx, makeEffect('earth'), 0.2, 0.5, 0.9, optsNorm);
    assertClean(earthRec, 'earth ink backing');
    const earthCrushBacked = earthRec.strokes.filter(
      (s, i) =>
        i > 0 &&
        s.pathId === earthRec.strokes[i - 1]!.pathId &&
        isHexStyle(earthRec.strokes[i - 1]!.style, PALETTE.inkDeep) &&
        isHexStyle(s.style, PALETTE.amberBright) &&
        earthRec.strokes[i - 1]!.lineWidth >= s.lineWidth + 1.7,
    );
    const earthShockBacked = earthRec.strokes.some(
      (s, i) =>
        i > 0 &&
        s.ellipses.length === 1 &&
        s.pathId === earthRec.strokes[i - 1]!.pathId &&
        isHexStyle(earthRec.strokes[i - 1]!.style, PALETTE.inkDeep) &&
        isHexStyle(s.style, PALETTE.elEarth) &&
        earthRec.strokes[i - 1]!.lineWidth >= s.lineWidth + 2.1,
    );
    expect(earthCrushBacked.length, 'all 3 Earth crush lines backed by inkDeep').toBe(3);
    expect(earthShockBacked, 'Earth shockwave ellipse backed by inkDeep').toBe(true);
  });

  it('under-strokes drawUltimateSealRing and all 5 drawElementResidue marks with wider PALETTE.inkDeep while preserving <= 0.74x reducedStimulus attenuation', () => {
    for (const element of ALL_ELEMENTS) {
      const eff = makeEffect(element, {
        ageMs: 220,
        durationMs: 440,
        skillTier: 'ultimate',
        isDetonate: true,
        secondaryColor: ELEMENT_COLORS[element],
      });

      // drawUltimateSealRing (normal, stim, reducedMotion)
      const sealNorm = createR5Recorder();
      const sealStim = createR5Recorder();
      const sealRm = createR5Recorder();
      drawUltimateSealRing(sealNorm.ctx, eff, 0.2, 0.5, 0.9, optsNorm);
      drawUltimateSealRing(sealStim.ctx, eff, 0.2, 0.5, 0.9, optsStim);
      drawUltimateSealRing(sealRm.ctx, eff, 0.2, 0.5, 0.9, optsRm);
      assertClean(sealNorm, `seal norm ${element}`);
      assertClean(sealRm, `seal rm ${element}`);
      expect(
        hasDarkInkBacking(sealNorm.strokes, ELEMENT_COLORS[element], 2.3),
        `drawUltimateSealRing(${element}) outer seal backed by inkDeep`,
      ).toBe(true);
      expect(
        hasDarkInkBacking(sealRm.strokes, ELEMENT_COLORS[element], 2.3),
        `reducedMotion drawUltimateSealRing(${element}) outer seal backed by inkDeep`,
      ).toBe(true);
      const sealMaxNorm = Math.max(...sealNorm.strokes.map((s) => s.effectiveAlpha));
      const sealMaxStim = Math.max(...sealStim.strokes.map((s) => s.effectiveAlpha));
      expect(sealMaxStim).toBeLessThanOrEqual(sealMaxNorm * 0.74 + 1e-4);

      // drawElementResidue (normal & stim)
      const resNorm = createR5Recorder();
      const resStim = createR5Recorder();
      drawElementResidue(resNorm.ctx, eff, optsNorm);
      drawElementResidue(resStim.ctx, eff, optsStim);
      assertClean(resNorm, `residue norm ${element}`);
      expect(
        hasDarkInkBacking(resNorm.strokes, ELEMENT_COLORS[element], 1.7),
        `drawElementResidue(${element}) primary mark backed by inkDeep (+1.8px)`,
      ).toBe(true);
      const resMaxNorm = Math.max(...resNorm.strokes.map((s) => s.effectiveAlpha));
      const resMaxStim = Math.max(...resStim.strokes.map((s) => s.effectiveAlpha));
      expect(resMaxStim).toBeLessThanOrEqual(resMaxNorm * 0.74 + 1e-4);
    }
  });
});

// =============================================================================
// Upgrade 3: 5 Pairwise-Distinct Static CVD Emblems in reducedMotion
// =============================================================================

describe('R5 Upgrade 3 — 5 pairwise-distinct static stroke-only CVD emblems in reducedMotion', () => {
  const optsRm = getElementalDrawOptions(true, false);

  it('renders 5 pairwise-distinct static ink-backed emblems in drawCastSigil (reducedMotion) across full and minimal mocks', () => {
    for (const minimal of [false, true] as const) {
      const sigs = new Map<ElementId, string>();
      for (const element of ALL_ELEMENTS) {
        const earlyEff = makeEffect(element, { ageMs: 40, durationMs: 200, scale: 1.4 });
        const lateEff = makeEffect(element, { ageMs: 140, durationMs: 200, scale: 1.4 });

        const earlyRec = createR5Recorder(minimal);
        const lateRec = createR5Recorder(minimal);
        drawCastSigil(earlyRec.ctx, earlyEff, optsRm);
        drawCastSigil(lateRec.ctx, lateEff, optsRm);
        assertClean(earlyRec, `rm sigil ${element} min=${String(minimal)}`);

        // Strictly stroke-only, 0 rotations, 0 #FFF6DF, alpha <= 0.34, static geometry across t
        expect(earlyRec.fills, `rm sigil ${element}: 0 fills`).toHaveLength(0);
        expect(earlyRec.rotations, `rm sigil ${element}: 0 rotations`).toHaveLength(0);
        expect(earlyRec.paints.filter((p) => isHexStyle(p.style, WARM_IVORY_GLOW))).toHaveLength(0);
        for (const s of earlyRec.strokes) {
          expect(s.effectiveAlpha, `rm sigil ${element}: alpha <= 0.34`).toBeLessThanOrEqual(0.34 + 1e-4);
        }
        expect(geometrySignature(lateRec), `rm sigil ${element}: static geometry`).toBe(
          geometrySignature(earlyRec),
        );

        // Ink-backed: PALETTE.inkDeep lw=2.6 beneath ELEMENT_COLORS[element] lw=1.5
        expect(
          hasDarkInkBacking(earlyRec.strokes, ELEMENT_COLORS[element], 1.0),
          `rm sigil ${element} backed by PALETTE.inkDeep`,
        ).toBe(true);

        if (element === 'metal') {
          expect(earlyRec.beziers()).toBe(0);
          expect(earlyRec.quadratics()).toBe(0);
          expect(earlyRec.arcs).toHaveLength(0);
        }

        sigs.set(element, geometrySignature(earlyRec));
      }

      expect(
        new Set(sigs.values()).size,
        `minimal=${String(minimal)}: drawCastSigil reducedMotion must produce 5 pairwise-distinct emblems`,
      ).toBe(5);
    }
  });

  it('renders 5 pairwise-distinct static ink-backed emblems in drawElementResidue (reducedMotion) across full and minimal mocks', () => {
    for (const minimal of [false, true] as const) {
      const sigs = new Map<ElementId, string>();
      for (const element of ALL_ELEMENTS) {
        const earlyEff = makeEffect(element, { ageMs: 130, durationMs: 440 });
        const lateEff = makeEffect(element, { ageMs: 320, durationMs: 440 });

        const earlyRec = createR5Recorder(minimal);
        const lateRec = createR5Recorder(minimal);
        drawElementResidue(earlyRec.ctx, earlyEff, optsRm);
        drawElementResidue(lateRec.ctx, lateEff, optsRm);
        assertClean(earlyRec, `rm residue ${element} min=${String(minimal)}`);

        // Strictly stroke-only, 0 rotations, 0 #FFF6DF, alpha <= 0.35, static geometry across t
        expect(earlyRec.fills, `rm residue ${element}: 0 fills`).toHaveLength(0);
        expect(earlyRec.rotations, `rm residue ${element}: 0 rotations`).toHaveLength(0);
        expect(earlyRec.paints.filter((p) => isHexStyle(p.style, WARM_IVORY_GLOW))).toHaveLength(0);
        for (const s of earlyRec.strokes) {
          expect(s.effectiveAlpha, `rm residue ${element}: alpha <= 0.35`).toBeLessThanOrEqual(0.35 + 1e-4);
        }
        expect(geometrySignature(lateRec), `rm residue ${element}: static geometry`).toBe(
          geometrySignature(earlyRec),
        );

        // Ink-backed: PALETTE.inkDeep lw=2.6 beneath ELEMENT_COLORS[element] lw=1.5
        expect(
          hasDarkInkBacking(earlyRec.strokes, ELEMENT_COLORS[element], 1.0),
          `rm residue ${element} backed by PALETTE.inkDeep`,
        ).toBe(true);

        if (element === 'metal') {
          expect(earlyRec.beziers()).toBe(0);
          expect(earlyRec.quadratics()).toBe(0);
          expect(earlyRec.arcs).toHaveLength(0);
        } else if (element === 'water' && !minimal) {
          expect(earlyRec.recordedEllipses.length, 'rm water residue draws twin concentric ellipses').toBe(2);
        } else if (element === 'fire' && !minimal) {
          expect(earlyRec.recordedEllipses.length, 'rm fire residue draws ground scorch ellipse').toBe(1);
          expect(earlyRec.beziers(), 'rm fire residue draws 2 rising flame-wisp strokes').toBe(2);
        } else if (element === 'earth') {
          expect(earlyRec.beziers()).toBe(0);
          expect(earlyRec.quadratics()).toBe(0);
          expect(earlyRec.arcs).toHaveLength(0);
          expect(earlyRec.recordedEllipses).toHaveLength(0);
        }

        sigs.set(element, geometrySignature(earlyRec));
      }

      expect(
        new Set(sigs.values()).size,
        `minimal=${String(minimal)}: drawElementResidue reducedMotion must produce 5 pairwise-distinct emblems`,
      ).toBe(5);
    }
  });
});

// =============================================================================
// Cross-Cutting Invariants: reducedStimulus Freeze, Minimal Mock & Zero Cache Churn
// =============================================================================

describe('R5 Cross-Cutting Invariants — reducedStimulus freeze, minimal mocks, duration guard & zero cache churn', () => {
  const optsNorm = getElementalDrawOptions(false, false);
  const optsStim = getElementalDrawOptions(false, true);
  const optsRm = getElementalDrawOptions(true, false);

  it('freezes geometry 100% bit-identically between t=0.2 and t=0.7 under reducedStimulus for both advantage and resisted hits', () => {
    for (const element of ALL_ELEMENTS) {
      for (const variant of ['advantage', 'resisted'] as const) {
        const eff = makeEffect(element, {
          isHeavy: variant === 'advantage',
          color: variant === 'advantage' ? PALETTE.amberBright : ELEMENT_COLORS[element],
          isDisadvantage: variant === 'resisted',
        });

        const sEarly = createR5Recorder();
        const sLate = createR5Recorder();
        STRIKE_DRAWERS[element](sEarly.ctx, eff, 0.2, 0.488, 0.9, optsStim);
        STRIKE_DRAWERS[element](sLate.ctx, eff, 0.7, 0.973, 0.45, optsStim);
        expect(
          geometrySignature(sLate),
          `reducedStimulus ${variant} strike(${element}) geometry frozen t=0.2 vs t=0.7`,
        ).toBe(geometrySignature(sEarly));

        const rEarly = createR5Recorder();
        const rLate = createR5Recorder();
        const activeDur = 440 - 55;
        drawElementResidue(rEarly.ctx, { ...eff, ageMs: 55 + activeDur * 0.2, durationMs: 440 }, optsStim);
        drawElementResidue(rLate.ctx, { ...eff, ageMs: 55 + activeDur * 0.7, durationMs: 440 }, optsStim);
        expect(
          geometrySignature(rLate),
          `reducedStimulus ${variant} residue(${element}) geometry frozen t=0.2 vs t=0.7`,
        ).toBe(geometrySignature(rEarly));
      }
    }
  });

  it('stays safe on minimal Canvas2D mocks, preserves durationMs<=55 guard, and incurs zero WITH_ALPHA_CACHE Map.set churn', () => {
    const runSweep = (minimal: boolean) => {
      for (const opts of [optsNorm, optsStim, optsRm] as readonly ElementalDrawOptions[]) {
        for (const element of ALL_ELEMENTS) {
          for (const rel of ['neutral', 'advantage', 'resisted'] as const) {
            const isUltimate = true;
            const eff = makeEffect(element, {
              ageMs: 140,
              durationMs: 440,
              isHeavy: rel === 'advantage' || isUltimate,
              color: rel === 'advantage' ? PALETTE.amberBright : ELEMENT_COLORS[element],
              isDisadvantage: rel === 'resisted',
              skillTier: 'ultimate',
              isDetonate: true,
            });
            const rec = createR5Recorder(minimal);
            drawCastSigil(rec.ctx, eff, opts);
            STRIKE_DRAWERS[element](rec.ctx, eff, 0.25, 0.6, 0.9, opts);
            drawUltimateSealRing(rec.ctx, eff, 0.25, 0.6, 0.9, opts);
            drawElementResidue(rec.ctx, eff, opts);
            assertClean(rec, `sweep min=${String(minimal)} ${element} ${rel}`);
          }
        }
      }
    };

    // Minimal mock sweep (no ellipse, quadraticCurveTo, bezierCurveTo, setLineDash)
    runSweep(true);

    // Duration guard preserved (durationMs <= 55 no-ops cleanly)
    for (const element of ALL_ELEMENTS) {
      const rec = createR5Recorder();
      drawElementResidue(
        rec.ctx,
        makeEffect(element, { ageMs: 55, durationMs: 55, color: PALETTE.amberBright }),
        optsNorm,
      );
      expect(rec.paints).toHaveLength(0);
    }

    // Zero Tier-2 WITH_ALPHA_CACHE Map.set churn across all 5 elements x 3 relations x 3 modes
    runSweep(false); // warm up
    const mapSetSpy = vi.spyOn(Map.prototype, 'set');
    try {
      runSweep(false);
      expect(mapSetSpy, 'All R5 colors must hit Tier-1 PALETTE_ALPHA_TABLES with 0 Map.set churn').not.toHaveBeenCalled();
    } finally {
      mapSetSpy.mockRestore();
    }

    // Static hygiene check on src/render/vfxElements.ts
    const src = fs.readFileSync(path.resolve(process.cwd(), 'src/render/vfxElements.ts'), 'utf8');
    expect(src).not.toMatch(/#(?:ffffff|000000)\b/i);
    expect(src).not.toMatch(/\bMath\.random\b/);
    expect(src).not.toMatch(/\bshadowBlur\b/);
    expect(src).not.toMatch(/setLineDash\s*\(\s*\[/);
    expect(src).not.toMatch(/@ts-ignore|eslint-disable|:\s*any\b|\bas\s+any\b|<any>/);
  });

  it('[P2-2] emits strictly 0 paint ops for pre-onset (ageMs < 0) and expired (ageMs >= durationMs) effects across drawCastSigil, drawElementProjectile, and drawAoeSweepEffect', () => {
    for (const opts of [optsNorm, optsStim, optsRm] as readonly ElementalDrawOptions[]) {
      for (const element of ALL_ELEMENTS) {
        for (const badAgeMs of [-50, -0.5, 250, 310] as const) {
          const eff = makeEffect(element, {
            ageMs: badAgeMs,
            durationMs: 250,
            spanX: BATTLE_STAGE_SLOTS.foeBackSlots[0]!.x,
            spanY: BATTLE_STAGE_SLOTS.foeBackSlots[0]!.y,
            skillTier: 'ultimate',
            isDetonate: true,
          });
          const sigilRec = createR5Recorder();
          const projRec = createR5Recorder();
          const aoeRec = createR5Recorder();
          drawCastSigil(sigilRec.ctx, eff, opts);
          drawElementProjectile(projRec.ctx, eff, opts);
          drawAoeSweepEffect(aoeRec.ctx, eff, opts);
          assertClean(sigilRec, `badAge=${badAgeMs} sigil ${element}`);
          assertClean(projRec, `badAge=${badAgeMs} proj ${element}`);
          assertClean(aoeRec, `badAge=${badAgeMs} aoe ${element}`);
          expect(sigilRec.paints, `drawCastSigil(${element}, ageMs=${badAgeMs}) must emit 0 paints`).toHaveLength(0);
          expect(projRec.paints, `drawElementProjectile(${element}, ageMs=${badAgeMs}) must emit 0 paints`).toHaveLength(
            0,
          );
          expect(aoeRec.paints, `drawAoeSweepEffect(${element}, ageMs=${badAgeMs}) must emit 0 paints`).toHaveLength(0);
        }

        // Exact onset ageMs === 0 still paints visibly
        const onsetEff = makeEffect(element, {
          ageMs: 0,
          durationMs: 250,
          spanX: BATTLE_STAGE_SLOTS.foeBackSlots[0]!.x,
          spanY: BATTLE_STAGE_SLOTS.foeBackSlots[0]!.y,
        });
        const sigilOnset = createR5Recorder();
        const projOnset = createR5Recorder();
        const aoeOnset = createR5Recorder();
        drawCastSigil(sigilOnset.ctx, onsetEff, opts);
        drawElementProjectile(projOnset.ctx, onsetEff, opts);
        drawAoeSweepEffect(aoeOnset.ctx, onsetEff, opts);
        expect(sigilOnset.paints.length).toBeGreaterThan(0);
        expect(projOnset.paints.length).toBeGreaterThan(0);
        expect(aoeOnset.paints.length).toBeGreaterThan(0);
      }
    }
  });

  it('[137a93b6 P2-1/P2-2/P2-3] guards null/primitive classifier inputs, omits crit residue notches, keeps resisted_deflect & drawResistedFractureAccent mutually exclusive across tiers, and tracks arc angles in geometrySignature', () => {
    // 1) [P2-2a] isResistedStrike & isAdvantageStrike safely return false on null, undefined, and primitives
    for (const bad of [null, undefined, 0, 42, 'fire', true, false] as readonly unknown[]) {
      expect(() => isResistedStrike(bad as ElementalEffectView)).not.toThrow();
      expect(() => isAdvantageStrike(bad as ElementalEffectView)).not.toThrow();
      expect(isResistedStrike(bad as ElementalEffectView)).toBe(false);
      expect(isAdvantageStrike(bad as ElementalEffectView)).toBe(false);
    }

    // 2) [P2-2b] drawElementResidue omits advantage piercing notches when isCrit === true (direct & via BattleVfxDirector)
    for (const element of ALL_ELEMENTS) {
      for (const opts of [optsNorm, optsStim, optsRm] as readonly ElementalDrawOptions[]) {
        const neutralRes = makeEffect(element, {
          ageMs: 180,
          durationMs: 440,
          color: ELEMENT_COLORS[element],
        });
        const critAmberRes = makeEffect(element, {
          ageMs: 180,
          durationMs: 440,
          color: PALETTE.amberBright,
          isCrit: true,
        });
        const nRec = createR5Recorder();
        const cRec = createR5Recorder();
        drawElementResidue(nRec.ctx, neutralRes, opts);
        drawElementResidue(cRec.ctx, critAmberRes, opts);
        assertClean(cRec, `crit residue ${element}`);
        expect(
          cRec.strokes.length,
          `${element} crit residue with amberBright must NOT emit advantage piercing notches`,
        ).toBe(nRec.strokes.length);
      }

      // Via BattleVfxDirector.trigger({ kind: 'crit' }) -> element_residue carries isCrit and skips advantage notches
      const critDir = new BattleVfxDirector({ maxParticles: 0 });
      critDir.trigger(
        makeBattleEvent({ id: `p2_crit_res_${element}`, kind: 'crit', effectiveness: 'neutral' }),
        {
          sourcePos: BATTLE_STAGE_SLOTS.allyFront,
          targetPos: BATTLE_STAGE_SLOTS.foeFront,
          element,
          skillTier: 'heavy',
        },
      );
      const internals = critDir as unknown as {
        stageEffects: Array<{ kind: string; ageMs: number; isCrit?: boolean }>;
      };
      const residues = internals.stageEffects.filter((fx) => fx.kind === 'element_residue');
      expect(residues).toHaveLength(1);
      expect(residues[0]!.isCrit).toBe(true);
      internals.stageEffects = residues;
      residues[0]!.ageMs = 180;
      const critRec = createR5Recorder();
      critDir.draw(critRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      const hasAdvNotch = critRec.strokes.some(
        (s, idx) =>
          idx > 0 &&
          s.pathId === critRec.strokes[idx - 1]!.pathId &&
          isHexStyle(critRec.strokes[idx - 1]!.style, PALETTE.inkDeep) &&
          isHexStyle(s.style, PALETTE.amberBright) &&
          s.pts.length === 6 &&
          s.arcs.length === 0 &&
          s.ellipses.length === 0,
      );
      expect(hasAdvNotch, `BattleVfxDirector crit residue (${element}) must not draw advantage notches`).toBe(false);
    }

    // 3) [P2-1] Mutual exclusion between resisted_deflect and drawResistedFractureAccent across ALL tiers
    for (const element of ALL_ELEMENTS) {
      // Plain light & unspecified tier elemental resisted hits -> spawn resisted_deflect, skip drawResistedFractureAccent
      for (const tier of [undefined, 'light'] as const) {
        const dir = new BattleVfxDirector({ maxParticles: 0 });
        dir.trigger(
          makeBattleEvent({
            id: `p2_dis_${element}_${String(tier)}`,
            kind: 'hit',
            effectiveness: 'disadvantage',
          }),
          {
            sourcePos: BATTLE_STAGE_SLOTS.allyFront,
            targetPos: BATTLE_STAGE_SLOTS.foeFront,
            element,
            ...(tier !== undefined ? { skillTier: tier } : {}),
          },
        );
        const internals = dir as unknown as { stageEffects: Array<{ kind: string; ageMs: number }> };
        const deflectCount = internals.stageEffects.filter((fx) => fx.kind === 'resisted_deflect').length;
        expect(deflectCount, `${element} tier=${String(tier)} spawns 1 resisted_deflect`).toBe(1);

        const strikeFx = internals.stageEffects.filter((fx) => fx.kind === 'strike_arc');
        expect(strikeFx).toHaveLength(1);
        internals.stageEffects = strikeFx;
        strikeFx[0]!.ageMs = 40;
        const strikeRec = createR5Recorder();
        dir.draw(strikeRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
        const hasFractureAccent = strikeRec.strokes.some(
          (s, idx) =>
            idx > 0 &&
            s.pathId === strikeRec.strokes[idx - 1]!.pathId &&
            isHexStyle(strikeRec.strokes[idx - 1]!.style, PALETTE.inkDeep) &&
            isHexStyle(s.style, PALETTE.textSecondary) &&
            s.pts.length >= 6 &&
            s.pts.every((pt) => pt.x < BATTLE_STAGE_SLOTS.foeFront.x - 2),
        );
        expect(
          hasFractureAccent,
          `${element} tier=${String(tier)} strike_arc must NOT double-stack drawResistedFractureAccent`,
        ).toBe(false);
      }

      // Heavy & ultimate elemental resisted hits -> skip resisted_deflect, draw drawResistedFractureAccent on strike_arc
      for (const tier of ['heavy', 'ultimate'] as const) {
        const dir = new BattleVfxDirector({ maxParticles: 0 });
        dir.trigger(
          makeBattleEvent({
            id: `p2_dis_${element}_${tier}`,
            kind: 'hit',
            effectiveness: 'disadvantage',
          }),
          {
            sourcePos: BATTLE_STAGE_SLOTS.allyFront,
            targetPos: BATTLE_STAGE_SLOTS.foeFront,
            element,
            skillTier: tier,
          },
        );
        const internals = dir as unknown as { stageEffects: Array<{ kind: string; ageMs: number }> };
        const deflectCount = internals.stageEffects.filter((fx) => fx.kind === 'resisted_deflect').length;
        expect(
          deflectCount,
          `${element} tier=${tier} must NOT spawn duplicate resisted_deflect alongside drawResistedFractureAccent`,
        ).toBe(0);
      }
    }

    // Same-beat coalescing of light resisted + heavy elemental resisted (both orders) leaves 0 resisted_deflect
    for (const heavyFirst of [false, true] as const) {
      const dir = new BattleVfxDirector({ maxParticles: 0 });
      const firstTier = heavyFirst ? ('heavy' as const) : ('light' as const);
      const secondTier = heavyFirst ? ('light' as const) : ('heavy' as const);
      dir.trigger(
        makeBattleEvent({ id: `p2_coal_1_${String(heavyFirst)}`, kind: 'hit', effectiveness: 'disadvantage' }),
        {
          sourcePos: BATTLE_STAGE_SLOTS.allyFront,
          targetPos: BATTLE_STAGE_SLOTS.foeFront,
          element: 'fire',
          skillTier: firstTier,
          delayMs: 0,
        },
      );
      dir.trigger(
        makeBattleEvent({ id: `p2_coal_2_${String(heavyFirst)}`, kind: 'hit', effectiveness: 'disadvantage' }),
        {
          sourcePos: BATTLE_STAGE_SLOTS.allyFront,
          targetPos: BATTLE_STAGE_SLOTS.foeFront,
          element: 'fire',
          skillTier: secondTier,
          delayMs: 10,
        },
      );
      const internals = dir as unknown as { stageEffects: Array<{ kind: string }> };
      expect(
        internals.stageEffects.filter((fx) => fx.kind === 'resisted_deflect').length,
        `coalesced light+heavy elemental resisted (heavyFirst=${String(heavyFirst)}) must leave 0 resisted_deflect`,
      ).toBe(0);
    }

    // Untyped heavy resisted still spawns 1 resisted_deflect (no elemental fracture accent exists)
    const untypedHeavy = new BattleVfxDirector({ maxParticles: 0 });
    untypedHeavy.trigger(
      makeBattleEvent({ id: 'p2_untyped_heavy_dis', kind: 'hit', effectiveness: 'disadvantage' }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        skillTier: 'heavy',
      },
    );
    expect(
      (untypedHeavy as unknown as { stageEffects: Array<{ kind: string }> }).stageEffects.filter(
        (fx) => fx.kind === 'resisted_deflect',
      ).length,
    ).toBe(1);

    // 4) [P2-3] geometrySignature distinguishes arcs with identical center/radius but different sa/ea
    const arcRecA = createR5Recorder();
    const arcRecB = createR5Recorder();
    arcRecA.ctx.beginPath();
    arcRecA.ctx.arc(10, 20, 15, 0, Math.PI * 0.5);
    arcRecB.ctx.beginPath();
    arcRecB.ctx.arc(10, 20, 15, Math.PI, Math.PI * 1.5);
    expect(geometrySignature(arcRecA)).not.toBe(geometrySignature(arcRecB));
  });

  it('[83b670dd P1-1] plumbs event.effectiveness === disadvantage in triggerCrit without breaking normal/advantage crits or mutual exclusivity', () => {
    interface InspectableStageEffect {
      kind: string;
      ageMs: number;
      isCrit?: boolean;
      isDisadvantage?: boolean;
      isHeavy?: boolean;
    }

    for (const element of ALL_ELEMENTS) {
      // 1) Resisted crit carries isDisadvantage: true on both strike_arc and element_residue
      for (const tier of ['heavy', 'ultimate'] as const) {
        const disCritDir = new BattleVfxDirector({ maxParticles: 0 });
        disCritDir.trigger(
          makeBattleEvent({
            id: `83b6_crit_dis_${element}_${tier}`,
            kind: 'crit',
            effectiveness: 'disadvantage',
          }),
          {
            sourcePos: BATTLE_STAGE_SLOTS.allyFront,
            targetPos: BATTLE_STAGE_SLOTS.foeFront,
            element,
            skillTier: tier,
          },
        );
        const internals = disCritDir as unknown as { stageEffects: InspectableStageEffect[] };
        const strikes = internals.stageEffects.filter((fx) => fx.kind === 'strike_arc');
        const residues = internals.stageEffects.filter((fx) => fx.kind === 'element_residue');
        const deflects = internals.stageEffects.filter((fx) => fx.kind === 'resisted_deflect');
        expect(strikes, `${element} ${tier} resisted crit spawns 1 strike_arc`).toHaveLength(1);
        expect(residues, `${element} ${tier} resisted crit spawns 1 element_residue`).toHaveLength(1);
        expect(deflects, `${element} ${tier} resisted crit must spawn 0 resisted_deflect`).toHaveLength(0);
        expect(strikes[0]!.isCrit, `${element} ${tier} resisted crit strike_arc.isCrit`).toBe(true);
        expect(
          strikes[0]!.isDisadvantage,
          `${element} ${tier} resisted crit strike_arc.isDisadvantage must be true`,
        ).toBe(true);
        expect(residues[0]!.isCrit, `${element} ${tier} resisted crit element_residue.isCrit`).toBe(true);
        expect(
          residues[0]!.isDisadvantage,
          `${element} ${tier} resisted crit element_residue.isDisadvantage must be true`,
        ).toBe(true);
      }

      // 2) Neutral & advantage crits must NOT carry isDisadvantage: true
      for (const effRel of ['neutral', 'advantage'] as const) {
        const okCritDir = new BattleVfxDirector({ maxParticles: 0 });
        okCritDir.trigger(
          makeBattleEvent({
            id: `83b6_crit_${effRel}_${element}`,
            kind: 'crit',
            effectiveness: effRel,
          }),
          {
            sourcePos: BATTLE_STAGE_SLOTS.allyFront,
            targetPos: BATTLE_STAGE_SLOTS.foeFront,
            element,
            skillTier: 'heavy',
          },
        );
        const internals = okCritDir as unknown as { stageEffects: InspectableStageEffect[] };
        const strike = internals.stageEffects.find((fx) => fx.kind === 'strike_arc')!;
        const residue = internals.stageEffects.find((fx) => fx.kind === 'element_residue')!;
        expect(strike.isCrit).toBe(true);
        expect(strike.isDisadvantage).not.toBe(true);
        expect(residue.isCrit).toBe(true);
        expect(residue.isDisadvantage).not.toBe(true);
      }
    }

    // 3) Same-beat coalescing of resisted hit + resisted crit (both orders) preserves isCrit & isDisadvantage with 0 resisted_deflect
    for (const critFirst of [false, true] as const) {
      const dir = new BattleVfxDirector({ maxParticles: 0 });
      const firstKind = critFirst ? ('crit' as const) : ('hit' as const);
      const secondKind = critFirst ? ('hit' as const) : ('crit' as const);
      dir.trigger(
        makeBattleEvent({
          id: `83b6_coal_1_${String(critFirst)}`,
          kind: firstKind,
          effectiveness: 'disadvantage',
        }),
        {
          sourcePos: BATTLE_STAGE_SLOTS.allyFront,
          targetPos: BATTLE_STAGE_SLOTS.foeFront,
          element: 'fire',
          skillTier: 'light',
          delayMs: 0,
        },
      );
      dir.trigger(
        makeBattleEvent({
          id: `83b6_coal_2_${String(critFirst)}`,
          kind: secondKind,
          effectiveness: 'disadvantage',
        }),
        {
          sourcePos: BATTLE_STAGE_SLOTS.allyFront,
          targetPos: BATTLE_STAGE_SLOTS.foeFront,
          element: 'fire',
          skillTier: 'light',
          delayMs: 10,
        },
      );
      const internals = dir as unknown as { stageEffects: InspectableStageEffect[] };
      expect(
        internals.stageEffects.filter((fx) => fx.kind === 'resisted_deflect'),
        `coalesced resisted hit+crit (critFirst=${String(critFirst)}) must leave 0 resisted_deflect`,
      ).toHaveLength(0);
      const strike = internals.stageEffects.find((fx) => fx.kind === 'strike_arc')!;
      const residue = internals.stageEffects.find((fx) => fx.kind === 'element_residue')!;
      expect(strike.isCrit).toBe(true);
      expect(strike.isDisadvantage, `coalesced strike_arc preserves isDisadvantage (critFirst=${String(critFirst)})`).toBe(
        true,
      );
      expect(residue.isCrit).toBe(true);
      expect(
        residue.isDisadvantage,
        `coalesced element_residue preserves isDisadvantage (critFirst=${String(critFirst)})`,
      ).toBe(true);
    }
  });

  it('[83b670dd P1-2] attenuates resisted ultimate/detonate hits across drawStrikeArc (no bright 4-point star), drawUltimateSealRing, and drawElementResidue with 0 #FFF6DF', () => {
    for (const element of ALL_ELEMENTS) {
      // 1) BattleVfxDirector.drawStrikeArc: resisted ultimate/detonate must suppress #FFF6DF and omit the filled 4-point star
      for (const isDetonate of [false, true] as const) {
        const resDir = new BattleVfxDirector({ maxParticles: 0 });
        resDir.trigger(
          makeBattleEvent({
            id: `83b6_ult_dis_${element}_${String(isDetonate)}`,
            kind: 'hit',
            effectiveness: 'disadvantage',
          }),
          {
            sourcePos: BATTLE_STAGE_SLOTS.allyFront,
            targetPos: BATTLE_STAGE_SLOTS.foeFront,
            element,
            skillTier: 'ultimate',
            isDetonate,
          },
        );
        const resInternals = resDir as unknown as {
          stageEffects: Array<
            ElementalEffectView & { kind: string; ageMs: number; suppressCoreFlare?: boolean }
          >;
        };
        const resStrikes = resInternals.stageEffects.filter((fx) => fx.kind === 'strike_arc');
        expect(resStrikes).toHaveLength(1);
        const resStrike = resStrikes[0]!;
        expect(resStrike.isHeavy).toBe(true);
        expect(resStrike.isDisadvantage).toBe(true);
        resInternals.stageEffects = [resStrike];
        resStrike.ageMs = 40;
        // Exercise BOTH default suppressCoreFlare and forced suppressCoreFlare=false to prove bright filled 4-point star is suppressed
        for (const forcedUnSuppressed of [false, true] as const) {
          if (forcedUnSuppressed) {
            resStrike.suppressCoreFlare = false;
          }
          const resRec = createR5Recorder();
          resDir.draw(resRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
          assertClean(resRec, `director resisted ult ${element} det=${String(isDetonate)}`);
          expect(
            resRec.paints.filter((p) => isHexStyle(p.style, WARM_IVORY_GLOW)),
            `director resisted ult ${element} det=${String(isDetonate)} emits 0 #FFF6DF`,
          ).toHaveLength(0);

          // Compare against direct strike + seal ring (which has NO 4-point star) -> must have exact same stroke & fill count
          const directRec = createR5Recorder();
          const t = resStrike.ageMs / resStrike.durationMs;
          const e = 1 - Math.pow(1 - t, 3);
          const alpha = 1;
          directRec.ctx.save();
          directRec.ctx.translate(resStrike.x, resStrike.y);
          STRIKE_DRAWERS[element](directRec.ctx, resStrike, t, e, alpha, optsNorm);
          drawUltimateSealRing(directRec.ctx, resStrike, t, e, alpha, optsNorm);
          directRec.ctx.restore();
          expect(
            resRec.fills.length,
            `resisted ult ${element} det=${String(isDetonate)} (forced=${String(forcedUnSuppressed)}) must NOT emit filled 4-point star`,
          ).toBe(directRec.fills.length);
          expect(
            resRec.strokes.length,
            `resisted ult ${element} det=${String(isDetonate)} (forced=${String(forcedUnSuppressed)}) must NOT emit 4-point star stroke`,
          ).toBe(directRec.strokes.length);
        }

        // Positive control: neutral ultimate STILL emits the +1 filled 4-point star (1 extra fill & 1 extra stroke)
        const neuDir = new BattleVfxDirector({ maxParticles: 0 });
        neuDir.trigger(
          makeBattleEvent({
            id: `83b6_ult_neu_${element}_${String(isDetonate)}`,
            kind: 'hit',
            effectiveness: 'neutral',
          }),
          {
            sourcePos: BATTLE_STAGE_SLOTS.allyFront,
            targetPos: BATTLE_STAGE_SLOTS.foeFront,
            element,
            skillTier: 'ultimate',
            isDetonate,
          },
        );
        const neuInternals = neuDir as unknown as {
          stageEffects: Array<ElementalEffectView & { kind: string; ageMs: number }>;
        };
        const neuStrike = neuInternals.stageEffects.find((fx) => fx.kind === 'strike_arc')!;
        neuInternals.stageEffects = [neuStrike];
        neuStrike.ageMs = 40;
        const neuRec = createR5Recorder();
        neuDir.draw(neuRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
        const neuDirect = createR5Recorder();
        const nt = neuStrike.ageMs / neuStrike.durationMs;
        const ne = 1 - Math.pow(1 - nt, 3);
        neuDirect.ctx.save();
        neuDirect.ctx.translate(neuStrike.x, neuStrike.y);
        STRIKE_DRAWERS[element](neuDirect.ctx, neuStrike, nt, ne, 1, optsNorm);
        drawUltimateSealRing(neuDirect.ctx, neuStrike, nt, ne, 1, optsNorm);
        neuDirect.ctx.restore();
        expect(
          neuRec.fills.length,
          `neutral ult ${element} det=${String(isDetonate)} preserves filled 4-point star`,
        ).toBe(neuDirect.fills.length + 1);
      }

      // 2) drawUltimateSealRing: resisted attenuates strokes ~0.74x across all modes & suppresses #FFF6DF
      for (const opts of [optsNorm, optsStim, optsRm] as readonly ElementalDrawOptions[]) {
        const neutralSeal = makeEffect(element, {
          skillTier: 'ultimate',
          isHeavy: true,
          isDetonate: true,
          secondaryColor: ELEMENT_COLORS[element],
        });
        const resistedSeal = makeEffect(element, {
          skillTier: 'ultimate',
          isHeavy: true,
          isDetonate: true,
          isDisadvantage: true,
          secondaryColor: ELEMENT_COLORS[element],
        });
        const resistedIvorySeal = makeEffect(element, {
          skillTier: 'ultimate',
          isHeavy: true,
          isDetonate: true,
          isDisadvantage: true,
          secondaryColor: WARM_IVORY_GLOW,
        });
        const nsRec = createR5Recorder();
        const rsRec = createR5Recorder();
        const riRec = createR5Recorder();
        drawUltimateSealRing(nsRec.ctx, neutralSeal, 0.2, 0.5, 0.9, opts);
        drawUltimateSealRing(rsRec.ctx, resistedSeal, 0.2, 0.5, 0.9, opts);
        drawUltimateSealRing(riRec.ctx, resistedIvorySeal, 0.2, 0.5, 0.9, opts);
        assertClean(rsRec, `resisted seal ${element}`);
        assertClean(riRec, `resisted ivory seal ${element}`);
        const nsMax = Math.max(...nsRec.strokes.map((s) => s.effectiveAlpha));
        const rsMax = Math.max(...rsRec.strokes.map((s) => s.effectiveAlpha));
        expect(
          rsMax,
          `resisted drawUltimateSealRing(${element}) stroke alpha must attenuate (~0.74x)`,
        ).toBeLessThanOrEqual(nsMax * 0.76 + 1e-4);
        expect(
          rsRec.paints.filter((p) => isHexStyle(p.style, WARM_IVORY_GLOW)),
          `resisted drawUltimateSealRing(${element}) emits 0 #FFF6DF`,
        ).toHaveLength(0);
        expect(
          riRec.paints.filter((p) => isHexStyle(p.style, WARM_IVORY_GLOW)),
          `resisted drawUltimateSealRing(${element}) suppresses WARM_IVORY_GLOW secondaryColor`,
        ).toHaveLength(0);
      }

      // 3) drawElementResidue: resisted suppresses #FFF6DF and attenuates fills (0.68x) & strokes (0.74x)
      for (const opts of [optsNorm, optsStim, optsRm] as readonly ElementalDrawOptions[]) {
        const neutralRes = makeEffect(element, {
          ageMs: 140,
          durationMs: 440,
          skillTier: 'ultimate',
          isHeavy: true,
          isDetonate: true,
          suppressCoreFlare: false,
        });
        const resistedRes = makeEffect(element, {
          ageMs: 140,
          durationMs: 440,
          skillTier: 'ultimate',
          isHeavy: true,
          isDetonate: true,
          isDisadvantage: true,
          suppressCoreFlare: false,
        });
        const nrRec = createR5Recorder();
        const rrRec = createR5Recorder();
        drawElementResidue(nrRec.ctx, neutralRes, opts);
        drawElementResidue(rrRec.ctx, resistedRes, opts);
        assertClean(rrRec, `resisted residue ${element}`);
        expect(
          rrRec.paints.filter((p) => isHexStyle(p.style, WARM_IVORY_GLOW)),
          `resisted drawElementResidue(${element}) must emit 0 #FFF6DF`,
        ).toHaveLength(0);

        const nrMaxStroke = Math.max(...nrRec.strokes.map((s) => s.effectiveAlpha));
        const rrMaxStroke = Math.max(...rrRec.strokes.map((s) => s.effectiveAlpha));
        expect(
          rrMaxStroke,
          `resisted drawElementResidue(${element}) peak stroke must attenuate (~0.74x)`,
        ).toBeLessThanOrEqual(nrMaxStroke * 0.76 + 1e-4);

        if (nrRec.fills.length > 0) {
          const nrMaxFill = Math.max(...nrRec.fills.map((f) => f.effectiveAlpha));
          const rrMaxFill = Math.max(...rrRec.fills.map((f) => f.effectiveAlpha));
          expect(
            rrMaxFill,
            `resisted drawElementResidue(${element}) peak fill must attenuate (~0.68x)`,
          ).toBeLessThanOrEqual(nrMaxFill * 0.7 + 1e-4);
        }
      }
    }

    // Calm metal residue monotonic decay preserved across t=0.30 -> 0.40 -> 0.75 for resisted hits too
    const activeDur = 440 - 55;
    const sampleMetalStimAlpha = (t: number): number => {
      const rec = createR5Recorder();
      drawElementResidue(
        rec.ctx,
        makeEffect('metal', {
          ageMs: 55 + activeDur * t,
          durationMs: 440,
          isDisadvantage: true,
        }),
        optsStim,
      );
      return Math.max(...rec.strokes.map((s) => s.effectiveAlpha));
    };
    const m30 = sampleMetalStimAlpha(0.3);
    const m40 = sampleMetalStimAlpha(0.4);
    const m75 = sampleMetalStimAlpha(0.75);
    expect(m40).toBeLessThanOrEqual(m30);
    expect(m75).toBeLessThanOrEqual(m40);
  });

  it('[83b670dd P2-2] freezes lineWidth and metal scar color threshold via geomT under reducedStimulus in drawUltimateSealRing and drawElementResidue while keeping alpha fade', () => {
    const activeDur = 440 - 55;
    const strokeStyleAndWidthSig = (rec: R5Recorder): string =>
      JSON.stringify(
        rec.strokes.map((s) => ({
          lw: s.lineWidth.toFixed(3),
          rgb: parseRgb(s.style),
        })),
      );

    for (const element of ALL_ELEMENTS) {
      for (const rel of ['neutral', 'advantage', 'resisted'] as const) {
        const eff = makeEffect(element, {
          isHeavy: true,
          color: rel === 'advantage' ? PALETTE.amberBright : ELEMENT_COLORS[element],
          secondaryColor: ELEMENT_COLORS[element],
          isDisadvantage: rel === 'resisted',
          skillTier: 'ultimate',
          isDetonate: true,
        });

        // 1) drawUltimateSealRing: geometry, lineWidth, and stroke RGB frozen between t=0.2 and t=0.7; alpha fades
        const uEarly = createR5Recorder();
        const uLate = createR5Recorder();
        drawUltimateSealRing(uEarly.ctx, eff, 0.2, 0.488, 0.9, optsStim);
        drawUltimateSealRing(uLate.ctx, eff, 0.7, 0.973, 0.45, optsStim);
        expect(geometrySignature(uLate), `seal(${element},${rel}) geometry frozen`).toBe(
          geometrySignature(uEarly),
        );
        expect(
          strokeStyleAndWidthSig(uLate),
          `seal(${element},${rel}) lineWidth & RGB frozen between t=0.2 and t=0.7 under reducedStimulus`,
        ).toBe(strokeStyleAndWidthSig(uEarly));
        expect(Math.max(...uLate.strokes.map((s) => s.effectiveAlpha))).toBeLessThan(
          Math.max(...uEarly.strokes.map((s) => s.effectiveAlpha)),
        );

        // 2) drawElementResidue: geometry, lineWidth, and metal scar RGB frozen between t=0.2 and t=0.7 (and t=0.75); alpha fades
        const rEarly = createR5Recorder();
        const rLate = createR5Recorder();
        const rVeryLate = createR5Recorder();
        drawElementResidue(rEarly.ctx, { ...eff, ageMs: 55 + activeDur * 0.2, durationMs: 440 }, optsStim);
        drawElementResidue(rLate.ctx, { ...eff, ageMs: 55 + activeDur * 0.7, durationMs: 440 }, optsStim);
        drawElementResidue(rVeryLate.ctx, { ...eff, ageMs: 55 + activeDur * 0.75, durationMs: 440 }, optsStim);
        expect(geometrySignature(rLate), `residue(${element},${rel}) geometry frozen t=0.2 vs t=0.7`).toBe(
          geometrySignature(rEarly),
        );
        expect(
          strokeStyleAndWidthSig(rLate),
          `residue(${element},${rel}) lineWidth & RGB frozen t=0.2 vs t=0.7 under reducedStimulus`,
        ).toBe(strokeStyleAndWidthSig(rEarly));
        expect(
          strokeStyleAndWidthSig(rVeryLate),
          `residue(${element},${rel}) lineWidth & RGB frozen t=0.2 vs t=0.75 under reducedStimulus`,
        ).toBe(strokeStyleAndWidthSig(rEarly));
        expect(Math.max(...rLate.strokes.map((s) => s.effectiveAlpha))).toBeLessThan(
          Math.max(...rEarly.strokes.map((s) => s.effectiveAlpha)),
        );
      }
    }
  });
});
