import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { BATTLE_STAGE_SLOTS, type Point2D } from '../src/render/coords';
import { ELEMENT_COLORS, hexToRgb, PALETTE, type ElementId } from '../src/render/palette';
import {
  drawUnitStatusAuras,
  type UnitStatusAuraInput,
} from '../src/render/statusAura';
import {
  WARM_IVORY_GLOW,
  drawAoeSweepEffect,
  drawCastSigil,
  drawFireStrike,
  drawWaterStrike,
  drawWoodStrike,
  getElementalDrawOptions,
  type ElementalDrawOptions,
  type ElementalEffectView,
} from '../src/render/vfxElements';
import type { UnitClanTelemetryView } from '../src/ui/viewModel';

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
}

interface SampledPoint {
  readonly x: number;
  readonly y: number;
  readonly pad: number;
}

interface RecordedArcSpan {
  readonly worldX: number;
  readonly worldY: number;
  readonly worldR: number;
  readonly startAngle: number;
  readonly endAngle: number;
  readonly pad: number;
}

interface RecordedPaint {
  readonly op: 'fill' | 'stroke';
  readonly style: string;
  readonly lineWidth: number;
  readonly effectiveAlpha: number;
  readonly samples: readonly SampledPoint[];
  readonly arcs: readonly RecordedArcSpan[];
}

interface AuditRecorder {
  readonly ctx: CanvasRenderingContext2D;
  readonly opNames: string[];
  readonly paints: RecordedPaint[];
  readonly fills: RecordedPaint[];
  readonly strokes: RecordedPaint[];
  readonly samples: SampledPoint[];
  readonly arcs: RecordedArcSpan[];
  readonly rotations: number[];
  readonly lineWidths: number[];
  readonly nonFinite: string[];
  readonly saveDepth: () => number;
  readonly minSaveDepth: () => number;
}

// allyBackSlots[0] (196, 222) sprite + [2] / [2] ✕ keycap protection box
// Safe clearance requires every painted sample + stroke half-width to stay outside [158..234] x [184..296]
// (x - pad >= 235 || x + pad <= 157 || y - pad >= 297 || y + pad <= 183).
const KEYCAP_2_BOX = {
  minX: 158,
  maxX: 234,
  minY: 184,
  maxY: 296,
  safeRightX: 235,
  safeBottomY: 297,
} as const;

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

function parseRgb(style: string): readonly [number, number, number] | null {
  const s = style.trim().toLowerCase();
  if (s.startsWith('#') && s.length === 7) {
    const { r, g, b } = hexToRgb(s);
    return [r, g, b];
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

function createAuditRecorder(minimal = false): AuditRecorder {
  const opNames: string[] = [];
  const paints: RecordedPaint[] = [];
  const fills: RecordedPaint[] = [];
  const strokes: RecordedPaint[] = [];
  const samples: SampledPoint[] = [];
  const arcs: RecordedArcSpan[] = [];
  const rotations: number[] = [];
  const lineWidths: number[] = [];
  const nonFinite: string[] = [];

  let depth = 0;
  let minDepth = 0;
  let curLocal: Point2D | null = null;
  let curPathPts: Point2D[] = [];
  let curPathArcs: Array<{
    readonly worldX: number;
    readonly worldY: number;
    readonly worldR: number;
    readonly startAngle: number;
    readonly endAngle: number;
  }> = [];

  let m: AffineMatrix = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };
  let state: CanvasState = {
    fillStyle: PALETTE.inkDeep,
    strokeStyle: PALETTE.inkDeep,
    globalAlpha: 1,
    lineWidth: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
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

  const commitPaint = (op: 'fill' | 'stroke', style: string): void => {
    const pad = op === 'stroke' ? state.lineWidth * 0.5 : 0;
    const paintSamples: SampledPoint[] = curPathPts.map((p) => ({ x: p.x, y: p.y, pad }));
    const paintArcs: RecordedArcSpan[] = curPathArcs.map((a) => ({ ...a, pad }));
    for (const sp of paintSamples) samples.push(sp);
    for (const ar of paintArcs) arcs.push(ar);
    const rec: RecordedPaint = {
      op,
      style,
      lineWidth: state.lineWidth,
      effectiveAlpha: state.globalAlpha * parseAlpha(style),
      samples: paintSamples,
      arcs: paintArcs,
    };
    paints.push(rec);
    if (op === 'fill') fills.push(rec);
    else strokes.push(rec);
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
    miterLimit: 10,
    lineDashOffset: 0,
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
      curLocal = null;
      curPathPts = [];
      curPathArcs = [];
      opNames.push('beginPath');
    },
    closePath() {
      opNames.push('closePath');
    },
    moveTo(x: number, y: number) {
      checkFinite('moveTo', [x, y]);
      curLocal = { x, y };
      curPathPts.push(toWorld(x, y));
      opNames.push('moveTo');
    },
    lineTo(x: number, y: number) {
      checkFinite('lineTo', [x, y]);
      if (curLocal) {
        const steps = 10;
        for (let i = 1; i <= steps; i += 1) {
          const u = i / steps;
          curPathPts.push(
            toWorld(curLocal.x + (x - curLocal.x) * u, curLocal.y + (y - curLocal.y) * u),
          );
        }
      } else {
        curPathPts.push(toWorld(x, y));
      }
      curLocal = { x, y };
      opNames.push('lineTo');
    },
    arc(x: number, y: number, r: number, sa: number, ea: number) {
      checkFinite('arc', [x, y, r, sa, ea]);
      const c = toWorld(x, y);
      const sf = Math.max(Math.hypot(m.a, m.b), Math.hypot(m.c, m.d));
      const worldR = r * sf;
      curPathArcs.push({ worldX: c.x, worldY: c.y, worldR, startAngle: sa, endAngle: ea });
      const steps = 64;
      for (let i = 0; i <= steps; i += 1) {
        const ang = sa + (ea - sa) * (i / steps);
        curPathPts.push(toWorld(x + Math.cos(ang) * r, y + Math.sin(ang) * r));
      }
      curLocal = { x: x + Math.cos(ea) * r, y: y + Math.sin(ea) * r };
      opNames.push('arc');
    },
    stroke() {
      lineWidths.push(state.lineWidth);
      commitPaint('stroke', state.strokeStyle);
      opNames.push('stroke');
    },
    fill() {
      commitPaint('fill', state.fillStyle);
      opNames.push('fill');
    },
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
      const cosR = Math.cos(rot);
      const sinR = Math.sin(rot);
      const steps = 32;
      for (let i = 0; i <= steps; i += 1) {
        const ang = sa + (ea - sa) * (i / steps);
        const ex = Math.cos(ang) * rx;
        const ey = Math.sin(ang) * ry;
        curPathPts.push(toWorld(x + ex * cosR - ey * sinR, y + ex * sinR + ey * cosR));
      }
      opNames.push('ellipse');
    };
    ctxObj.quadraticCurveTo = (cpx: number, cpy: number, x: number, y: number) => {
      checkFinite('quadraticCurveTo', [cpx, cpy, x, y]);
      if (curLocal) {
        const steps = 28;
        for (let i = 1; i <= steps; i += 1) {
          const u = i / steps;
          const inv = 1 - u;
          const qx = inv * inv * curLocal.x + 2 * inv * u * cpx + u * u * x;
          const qy = inv * inv * curLocal.y + 2 * inv * u * cpy + u * u * y;
          curPathPts.push(toWorld(qx, qy));
        }
      } else {
        curPathPts.push(toWorld(x, y));
      }
      curLocal = { x, y };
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
      if (curLocal) {
        const steps = 32;
        for (let i = 1; i <= steps; i += 1) {
          const u = i / steps;
          const inv = 1 - u;
          const bx =
            inv * inv * inv * curLocal.x +
            3 * inv * inv * u * c1x +
            3 * inv * u * u * c2x +
            u * u * u * x;
          const by =
            inv * inv * inv * curLocal.y +
            3 * inv * inv * u * c1y +
            3 * inv * u * u * c2y +
            u * u * u * y;
          curPathPts.push(toWorld(bx, by));
        }
      } else {
        curPathPts.push(toWorld(x, y));
      }
      curLocal = { x, y };
      opNames.push('bezierCurveTo');
    };
    ctxObj.setLineDash = () => {};
  }

  return {
    ctx: ctxObj as unknown as CanvasRenderingContext2D,
    opNames,
    paints,
    fills,
    strokes,
    samples,
    arcs,
    rotations,
    lineWidths,
    nonFinite,
    saveDepth: () => depth,
    minSaveDepth: () => minDepth,
  };
}

function assertClean(rec: AuditRecorder, label: string): void {
  expect(rec.saveDepth(), `${label}: balanced save/restore`).toBe(0);
  expect(rec.minSaveDepth(), `${label}: no save underflow`).toBe(0);
  expect(rec.nonFinite, `${label}: zero non-finite coords`).toEqual([]);
  for (const p of rec.paints) {
    expect(isHexStyle(p.style, '#FFFFFF'), `${label}: zero #FFFFFF`).toBe(false);
    expect(isHexStyle(p.style, '#000000'), `${label}: zero #000000`).toBe(false);
  }
}

function findKeycap2Intrusions(rec: AuditRecorder): SampledPoint[] {
  const hits: SampledPoint[] = [];
  for (const sp of rec.samples) {
    const overlapsX = sp.x - sp.pad < KEYCAP_2_BOX.safeRightX && sp.x + sp.pad > KEYCAP_2_BOX.minX - 1;
    const overlapsY = sp.y - sp.pad < KEYCAP_2_BOX.safeBottomY && sp.y + sp.pad > KEYCAP_2_BOX.minY - 1;
    if (overlapsX && overlapsY) {
      hits.push(sp);
    }
  }
  return hits;
}

function paintedBounds(rec: AuditRecorder): {
  readonly minX: number;
  readonly maxX: number;
  readonly minY: number;
  readonly maxY: number;
} {
  let minX = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  for (const sp of rec.samples) {
    if (sp.x - sp.pad < minX) minX = sp.x - sp.pad;
    if (sp.x + sp.pad > maxX) maxX = sp.x + sp.pad;
    if (sp.y - sp.pad < minY) minY = sp.y - sp.pad;
    if (sp.y + sp.pad > maxY) maxY = sp.y + sp.pad;
  }
  return { minX, maxX, minY, maxY };
}

function geometryAndWidthSignature(rec: AuditRecorder): string {
  const fmt = (n: number): string => (Object.is(n, -0) ? '0.000' : n.toFixed(3));
  return JSON.stringify({
    ops: rec.opNames,
    pts: rec.samples.map((p) => `${fmt(p.x)},${fmt(p.y)},${fmt(p.pad)}`),
    rot: rec.rotations.map((r) => fmt(r)),
    lw: rec.lineWidths.map((w) => fmt(w)),
  });
}

function countWarmIvoryPaints(rec: AuditRecorder): number {
  let count = 0;
  for (const p of rec.paints) {
    if (isHexStyle(p.style, WARM_IVORY_GLOW) && p.effectiveAlpha > 0.001) {
      count += 1;
    }
  }
  return count;
}

function makeEffect(
  element: ElementId | null,
  overrides: Partial<ElementalEffectView> = {},
): ElementalEffectView {
  const anchor = overrides.isBackRow ? BATTLE_STAGE_SLOTS.allyBackSlots[1] : BATTLE_STAGE_SLOTS.foeFront;
  return {
    ageMs: 60,
    durationMs: 240,
    x: anchor.x,
    y: anchor.y,
    sourceX: BATTLE_STAGE_SLOTS.foeFront.x,
    sourceY: BATTLE_STAGE_SLOTS.foeFront.y,
    color: element !== null ? ELEMENT_COLORS[element] : WARM_IVORY_GLOW,
    secondaryColor: PALETTE.amberBright,
    angle: Math.PI,
    scale: 1.0,
    seedPhase: 0.4,
    isHeavy: false,
    element,
    skillTier: 'light',
    isDetonate: false,
    isBackRow: false,
    isCrit: false,
    isDisadvantage: false,
    suppressCoreFlare: false,
    ...overrides,
  };
}

function makeAuraInput(overrides: Partial<UnitStatusAuraInput> = {}): UnitStatusAuraInput {
  const size = overrides.size ?? 84;
  const x = overrides.x ?? BATTLE_STAGE_SLOTS.allyBackSlots[1].x;
  const y = overrides.y ?? BATTLE_STAGE_SLOTS.allyBackSlots[1].y;
  return {
    x,
    y,
    plinthX: overrides.plinthX ?? x,
    plinthY: overrides.plinthY ?? y + size * 0.37,
    size,
    isFront: overrides.isFront ?? false,
    shield: overrides.shield ?? 0,
    maxHp: overrides.maxHp ?? 100,
    weakness: overrides.weakness ?? 0,
    statuses: overrides.statuses,
    clanTelemetry: overrides.clanTelemetry,
    animTimeSec: overrides.animTimeSec ?? 0.45,
    reducedMotion: overrides.reducedMotion ?? false,
    reducedStimulus: overrides.reducedStimulus ?? false,
    layer: overrides.layer,
  };
}

describe('R43-1, R43-4, R43-5a — allyBack[1] [2] Keycap Clearance, Resisted Ivory Guard & Calm LineWidth Freeze', () => {
  const optsNorm: ElementalDrawOptions = getElementalDrawOptions(false, false);
  const optsStim: ElementalDrawOptions = getElementalDrawOptions(false, true);
  const optsRm: ElementalDrawOptions = getElementalDrawOptions(true, false);
  const optsBoth: ElementalDrawOptions = getElementalDrawOptions(true, true);

  describe('R43-1 [P1] — allyBackSlots[1] (256, 318) clears [2]/[2] ✕ keycap box [158..234] x [184..296] without harming allyFront (430, 312)', () => {
    it('drawFireStrike clears [2] keycap box across tiers, scales, seeds, tilts, advantage/resisted & minimal fallback while preserving flame tier progression and allyFront geometry', () => {
      const allyBack1 = BATTLE_STAGE_SLOTS.allyBackSlots[1];
      const tiers = [
        { label: 'light', skillTier: 'light' as const, isHeavy: false, isDetonate: false },
        { label: 'heavy', skillTier: 'heavy' as const, isHeavy: true, isDetonate: false },
        { label: 'ultimate', skillTier: 'ultimate' as const, isHeavy: true, isDetonate: true },
      ] as const;

      for (const tier of tiers) {
        for (const scale of [0.74, 1.05, 1.45, 3.0] as const) {
          for (const seedPhase of [0, 1.1, 2.5, 4.2, 5.4] as const) {
            for (const tilt of [0, -0.1, -0.34, 0.34, -0.6] as const) {
              for (const mode of [optsNorm, optsStim, optsRm] as const) {
                const eff = makeEffect('fire', {
                  x: allyBack1.x,
                  y: allyBack1.y,
                  sourceX: BATTLE_STAGE_SLOTS.foeFront.x,
                  sourceY: BATTLE_STAGE_SLOTS.foeFront.y,
                  isBackRow: true,
                  scale,
                  seedPhase,
                  skillTier: tier.skillTier,
                  isHeavy: tier.isHeavy,
                  isDetonate: tier.isDetonate,
                  strikeTiltOffsetRad: tilt,
                  angle: Math.PI,
                });
                const rec = createAuditRecorder(false);
                rec.ctx.save();
                rec.ctx.translate(allyBack1.x, allyBack1.y);
                drawFireStrike(rec.ctx, eff, 0.1, 1.0, 0.95, mode);
                rec.ctx.restore();

                const label = `fire allyBack1 ${tier.label} s=${scale} seed=${seedPhase} tilt=${tilt} rm=${mode.reducedMotion} rs=${mode.reducedStimulus}`;
                assertClean(rec, label);

                const hits = findKeycap2Intrusions(rec);
                expect(
                  hits,
                  `${label}: intruded [2] keycap box [158..234]x[184..296] (first=(${hits[0]?.x.toFixed(2)},${hits[0]?.y.toFixed(2)},pad=${hits[0]?.pad.toFixed(2)}))`,
                ).toEqual([]);

                const b = paintedBounds(rec);
                expect(b.minY, `${label}: minY > 270`).toBeGreaterThan(270);
                expect(b.maxY, `${label}: maxY < 370 ([3] badge)`).toBeLessThan(370);
                expect(rec.arcs.length, `${label}: preserves >=2 corona arcs`).toBeGreaterThanOrEqual(2);
              }
            }
          }
        }
      }

      // Verify advantage & resisted accents + minimal Canvas2D fallback (no bezierCurveTo) also clear [2]
      for (const variant of [
        { label: 'advantage', isHeavy: true, isDisadvantage: false, color: PALETTE.amberBright, angle: Math.PI + 0.38 },
        { label: 'resisted', isHeavy: true, isDisadvantage: true, color: PALETTE.elFire, angle: 0.78 },
      ] as const) {
        for (const minimal of [false, true] as const) {
          const eff = makeEffect('fire', {
            x: allyBack1.x,
            y: allyBack1.y,
            isBackRow: true,
            scale: 1.45,
            skillTier: 'ultimate',
            isHeavy: variant.isHeavy,
            isDetonate: true,
            isDisadvantage: variant.isDisadvantage,
            color: variant.color,
            angle: variant.angle,
            strikeTiltOffsetRad: -0.34,
          });
          const rec = createAuditRecorder(minimal);
          rec.ctx.save();
          rec.ctx.translate(allyBack1.x, allyBack1.y);
          drawFireStrike(rec.ctx, eff, 0.15, 1.0, 0.95, optsNorm);
          rec.ctx.restore();
          assertClean(rec, `fire allyBack1 ${variant.label} minimal=${minimal}`);
          expect(findKeycap2Intrusions(rec), `fire allyBack1 ${variant.label} minimal=${minimal} clears [2]`).toEqual([]);
        }
      }

      // Tier progression on allyBackSlots[1]: light < heavy < ultimate (tongue count + peak height)
      const tierFills: number[] = [];
      const tierMinY: number[] = [];
      for (const tier of tiers) {
        const eff = makeEffect('fire', {
          x: allyBack1.x,
          y: allyBack1.y,
          isBackRow: true,
          scale: 0.9,
          seedPhase: 0.2,
          skillTier: tier.skillTier,
          isHeavy: tier.isHeavy,
          isDetonate: tier.isDetonate,
        });
        const rec = createAuditRecorder(false);
        rec.ctx.save();
        rec.ctx.translate(allyBack1.x, allyBack1.y);
        drawFireStrike(rec.ctx, eff, 0.2, 0.85, 0.95, optsNorm);
        rec.ctx.restore();
        tierFills.push(rec.fills.length);
        tierMinY.push(paintedBounds(rec).minY);
      }
      expect(tierFills[0]!).toBeLessThan(tierFills[1]!);
      expect(tierFills[1]!).toBeLessThan(tierFills[2]!);
      expect(tierMinY[2]!).toBeLessThan(tierMinY[1]!);
      expect(tierMinY[1]!).toBeLessThan(tierMinY[0]!);

      // Positive control: allyFront (430, 312) keeps full front-row scale (coronaR > 43, untouched!)
      const frontRec = createAuditRecorder(false);
      const frontEff = makeEffect('fire', {
        x: BATTLE_STAGE_SLOTS.allyFront.x,
        y: BATTLE_STAGE_SLOTS.allyFront.y,
        isBackRow: false,
        scale: 1.45,
        skillTier: 'ultimate',
        isHeavy: true,
        isDetonate: true,
      });
      frontRec.ctx.save();
      frontRec.ctx.translate(BATTLE_STAGE_SLOTS.allyFront.x, BATTLE_STAGE_SLOTS.allyFront.y);
      drawFireStrike(frontRec.ctx, frontEff, 0.2, 1.0, 0.95, optsNorm);
      frontRec.ctx.restore();
      assertClean(frontRec, 'fire allyFront positive control');
      expect(Math.max(...frontRec.arcs.map((a) => a.worldR))).toBeCloseTo(66, 2);
    });

    it('drawWoodStrike clears [2] keycap box across lashCount=2/3, tiers, scales, seeds, tilts & minimal fallback while preserving vine/thorn/whorl silhouette and allyFront geometry', () => {
      const allyBack1 = BATTLE_STAGE_SLOTS.allyBackSlots[1];
      const tiers = [
        { label: 'light', skillTier: 'light' as const, isHeavy: false, isDetonate: false },
        { label: 'heavy', skillTier: 'heavy' as const, isHeavy: true, isDetonate: false },
        { label: 'ultimate', skillTier: 'ultimate' as const, isHeavy: true, isDetonate: true },
      ] as const;

      for (const tier of tiers) {
        for (const source of [BATTLE_STAGE_SLOTS.foeFront, BATTLE_STAGE_SLOTS.foeBackSlots[0]] as const) {
          for (const scale of [0.74, 1.08, 1.45, 3.0] as const) {
            for (const seedPhase of [0, 1.5, 3.1, 4.7] as const) {
              for (const tilt of [0, -0.34, 0.34, -0.6, 0.6] as const) {
                for (const mode of [optsNorm, optsStim, optsRm] as const) {
                  const eff = makeEffect('wood', {
                    x: allyBack1.x,
                    y: allyBack1.y,
                    sourceX: source.x,
                    sourceY: source.y,
                    isBackRow: true,
                    scale,
                    seedPhase,
                    skillTier: tier.skillTier,
                    isHeavy: tier.isHeavy,
                    isDetonate: tier.isDetonate,
                    strikeTiltOffsetRad: tilt,
                    angle: Math.PI,
                  });
                  const rec = createAuditRecorder(false);
                  rec.ctx.save();
                  rec.ctx.translate(allyBack1.x, allyBack1.y);
                  drawWoodStrike(rec.ctx, eff, 0.08, 1.0, 0.95, mode);
                  rec.ctx.restore();

                  const label = `wood allyBack1 ${tier.label} s=${scale} seed=${seedPhase} tilt=${tilt} rm=${mode.reducedMotion} rs=${mode.reducedStimulus}`;
                  assertClean(rec, label);

                  const hits = findKeycap2Intrusions(rec);
                  expect(
                    hits,
                    `${label}: intruded [2] keycap box [158..234]x[184..296] (first=(${hits[0]?.x.toFixed(2)},${hits[0]?.y.toFixed(2)},pad=${hits[0]?.pad.toFixed(2)}))`,
                  ).toEqual([]);

                  const b = paintedBounds(rec);
                  expect(b.minY, `${label}: minY > 270`).toBeGreaterThan(270);
                  expect(b.maxY, `${label}: maxY < 370 ([3] badge)`).toBeLessThan(370);
                  expect(rec.arcs.length, `${label}: keeps petal whorl ring`).toBeGreaterThanOrEqual(2);
                  expect(rec.fills.length, `${label}: keeps thorn triangles`).toBeGreaterThanOrEqual(6);
                }
              }
            }
          }
        }
      }

      // Minimal mock fallback (no quadraticCurveTo) + advantage/resisted accents
      const minRec = createAuditRecorder(true);
      minRec.ctx.save();
      minRec.ctx.translate(allyBack1.x, allyBack1.y);
      drawWoodStrike(
        minRec.ctx,
        makeEffect('wood', {
          x: allyBack1.x,
          y: allyBack1.y,
          isBackRow: true,
          scale: 1.45,
          skillTier: 'ultimate',
          isHeavy: true,
          isDetonate: true,
          color: PALETTE.amberBright,
          angle: Math.PI + 0.38,
          strikeTiltOffsetRad: 0.34,
        }),
        0.1,
        1.0,
        0.95,
        optsNorm,
      );
      minRec.ctx.restore();
      assertClean(minRec, 'wood allyBack1 minimal fallback');
      expect(findKeycap2Intrusions(minRec)).toEqual([]);

      // Positive control: allyFront (430, 312) keeps full front-row scale (outer whorlR = 68, untouched!)
      const frontRec = createAuditRecorder(false);
      frontRec.ctx.save();
      frontRec.ctx.translate(BATTLE_STAGE_SLOTS.allyFront.x, BATTLE_STAGE_SLOTS.allyFront.y);
      drawWoodStrike(
        frontRec.ctx,
        makeEffect('wood', {
          x: BATTLE_STAGE_SLOTS.allyFront.x,
          y: BATTLE_STAGE_SLOTS.allyFront.y,
          isBackRow: false,
          scale: 1.45,
          skillTier: 'ultimate',
          isHeavy: true,
          isDetonate: true,
        }),
        0.12,
        1.0,
        0.95,
        optsNorm,
      );
      frontRec.ctx.restore();
      assertClean(frontRec, 'wood allyFront positive control');
      expect(Math.max(...frontRec.arcs.map((a) => a.worldR))).toBeCloseTo(68, 2);
    });

    it('drawEchoAura at allyBackSlots[1] (size=84..96) clears [2] keycap box across 1..3 stacks, pendingEcho, dense & all anim phases while preserving face clearance, stack progression & allyFront exact radius', () => {
      const allyBack1 = BATTLE_STAGE_SLOTS.allyBackSlots[1];

      for (const size of [84, 86, 96] as const) {
        const r = size * 0.46;
        const faceCoreR = 0.75 * r;

        for (const echoStacks of [1, 2, 3] as const) {
          for (const pendingEcho of [0, 14] as const) {
            for (const mode of [
              { label: 'normal', reducedMotion: false, reducedStimulus: false },
              { label: 'reducedStimulus', reducedMotion: false, reducedStimulus: true },
              { label: 'reducedMotion', reducedMotion: true, reducedStimulus: false },
            ] as const) {
              // Includes peak pulse phase sin(animTime * 3.4) = +1 -> animTime ≈ 0.462
              const times = mode.reducedMotion || mode.reducedStimulus ? [0.1, 3.7] : [0, 0.462, 1.39, 2.31];
              for (const animTimeSec of times) {
                const rec = createAuditRecorder(false);
                drawUnitStatusAuras(
                  rec.ctx,
                  makeAuraInput({
                    x: allyBack1.x,
                    y: allyBack1.y,
                    size,
                    isFront: false,
                    clanTelemetry: { ...ZERO_TELEMETRY, echoStacks, pendingEcho },
                    animTimeSec,
                    reducedMotion: mode.reducedMotion,
                    reducedStimulus: mode.reducedStimulus,
                    layer: 'overlay',
                  }),
                );

                const label = `echo allyBack1 size=${size} stacks=${echoStacks} pend=${pendingEcho} ${mode.label} t=${animTimeSec}`;
                assertClean(rec, label);

                const hits = findKeycap2Intrusions(rec);
                expect(
                  hits,
                  `${label}: intruded [2] keycap box [158..234]x[184..296] (first=(${hits[0]?.x.toFixed(2)},${hits[0]?.y.toFixed(2)},pad=${hits[0]?.pad.toFixed(2)}))`,
                ).toEqual([]);

                // Face core clearance (> 0.75 * r) for all arcs & diamond nodes
                for (const a of rec.arcs) {
                  expect(a.worldR, `${label}: arc radius stays outside creature face core`).toBeGreaterThan(faceCoreR);
                }
                const b = paintedBounds(rec);
                expect(b.maxY, `${label}: clears [3] keycap y=370`).toBeLessThan(370);
              }
            }
          }
        }
      }

      // Stack progression on allyBackSlots[1] (size=84): distinct concentric rings 1 < 2 < 3
      const maxRadii: number[] = [];
      for (const echoStacks of [1, 2, 3] as const) {
        const rec = createAuditRecorder(false);
        drawUnitStatusAuras(
          rec.ctx,
          makeAuraInput({
            x: allyBack1.x,
            y: allyBack1.y,
            size: 84,
            isFront: false,
            clanTelemetry: { ...ZERO_TELEMETRY, echoStacks, pendingEcho: 0 },
            reducedMotion: true,
            layer: 'overlay',
          }),
        );
        maxRadii.push(Math.max(...rec.arcs.map((a) => a.worldR)));
      }
      expect(maxRadii[0]!).toBeLessThan(maxRadii[1]!);
      expect(maxRadii[1]!).toBeLessThan(maxRadii[2]!);

      // Positive control: allyFront (430, 312, size=128, isFront=true) keeps exact 1.06*r primary radius & full +-PI/4 span
      const frontRec = createAuditRecorder(false);
      const frontSize = 128;
      const frontR = frontSize * 0.46;
      drawUnitStatusAuras(
        frontRec.ctx,
        makeAuraInput({
          x: BATTLE_STAGE_SLOTS.allyFront.x,
          y: BATTLE_STAGE_SLOTS.allyFront.y,
          size: frontSize,
          isFront: true,
          clanTelemetry: { ...ZERO_TELEMETRY, echoStacks: 3, pendingEcho: 14 },
          reducedMotion: true,
          layer: 'overlay',
        }),
      );
      assertClean(frontRec, 'echo allyFront positive control');
      const frontEchoStrokes = frontRec.strokes.filter(
        (p) => p.arcs.length === 1 && isHexStyle(p.style, PALETTE.clanEcho),
      );
      expect(frontEchoStrokes.length).toBeGreaterThanOrEqual(4);
      expect(frontEchoStrokes[0]!.arcs[0]!.worldR).toBeCloseTo(frontR * 1.06, 2);
      const leftPrimaryFront = frontEchoStrokes[1]!.arcs[0]!;
      expect(leftPrimaryFront.endAngle - leftPrimaryFront.startAngle).toBeCloseTo(Math.PI * 0.5, 3);
    });
  });

  describe('R43-4 [P1] — drawCastSigil & drawAoeSweepEffect suppress #FFF6DF on isResistedStrike without degrading neutral/advantage/crit', () => {
    it('drawCastSigil emits 0 #FFF6DF when isDisadvantage=true (non-crit) even when suppressCoreFlare=false, while preserving #FFF6DF on neutral/advantage/crit', () => {
      for (const element of ALL_ELEMENTS) {
        for (const tier of ['light', 'heavy', 'ultimate'] as const) {
          const resistedEff = makeEffect(element, {
            ageMs: 40,
            durationMs: 240,
            skillTier: tier,
            isHeavy: tier !== 'light',
            isDetonate: tier === 'ultimate',
            isDisadvantage: true,
            isCrit: false,
            suppressCoreFlare: false,
          });
          const rec = createAuditRecorder(false);
          drawCastSigil(rec.ctx, resistedEff, optsNorm);
          assertClean(rec, `castSigil resisted ${element} ${tier}`);
          expect(rec.paints.length, `castSigil resisted ${element} ${tier} still renders`).toBeGreaterThan(0);
          expect(
            countWarmIvoryPaints(rec),
            `castSigil resisted ${element} ${tier} must emit 0 #FFF6DF`,
          ).toBe(0);
        }
      }

      // Positive control: neutral / advantage / crit keep #FFF6DF on metal & water
      for (const element of ['metal', 'water'] as const) {
        for (const variant of [
          { label: 'neutral', isDisadvantage: false, isCrit: false, isHeavy: false, color: ELEMENT_COLORS[element] },
          { label: 'advantage', isDisadvantage: false, isCrit: false, isHeavy: true, color: PALETTE.amberBright },
          { label: 'resisted_crit', isDisadvantage: true, isCrit: true, isHeavy: true, color: PALETTE.amberBright },
        ] as const) {
          const eff = makeEffect(element, {
            ageMs: 40,
            durationMs: 240,
            skillTier: 'heavy',
            isHeavy: variant.isHeavy,
            isDisadvantage: variant.isDisadvantage,
            isCrit: variant.isCrit,
            color: variant.color,
            suppressCoreFlare: false,
          });
          const rec = createAuditRecorder(false);
          drawCastSigil(rec.ctx, eff, optsNorm);
          assertClean(rec, `castSigil ${variant.label} ${element}`);
          expect(
            countWarmIvoryPaints(rec),
            `castSigil ${variant.label} ${element} must retain #FFF6DF ivory accent`,
          ).toBeGreaterThan(0);
        }
      }
    });

    it('drawAoeSweepEffect emits 0 #FFF6DF when isDisadvantage=true (non-crit) across all 5 elements + untyped WARM_IVORY_GLOW, while preserving #FFF6DF on neutral/advantage/crit', () => {
      const targets: readonly (ElementId | null)[] = [...ALL_ELEMENTS, null];
      for (const element of targets) {
        for (const tier of ['light', 'heavy', 'ultimate'] as const) {
          const resistedEff = makeEffect(element, {
            ageMs: 50,
            durationMs: 280,
            x: BATTLE_STAGE_SLOTS.foeFront.x,
            y: BATTLE_STAGE_SLOTS.foeFront.y,
            spanX: BATTLE_STAGE_SLOTS.foeBackSlots[1].x,
            spanY: BATTLE_STAGE_SLOTS.foeBackSlots[1].y,
            color: element !== null ? ELEMENT_COLORS[element] : WARM_IVORY_GLOW,
            skillTier: tier,
            isHeavy: tier !== 'light',
            isDetonate: tier === 'ultimate',
            isDisadvantage: true,
            isCrit: false,
            suppressCoreFlare: false,
          });
          const rec = createAuditRecorder(false);
          drawAoeSweepEffect(rec.ctx, resistedEff, optsNorm);
          assertClean(rec, `aoeSweep resisted ${String(element)} ${tier}`);
          expect(rec.paints.length, `aoeSweep resisted ${String(element)} ${tier} still renders`).toBeGreaterThan(0);
          expect(
            countWarmIvoryPaints(rec),
            `aoeSweep resisted ${String(element)} ${tier} must emit 0 #FFF6DF`,
          ).toBe(0);
        }
      }

      // Positive control: neutral / advantage / crit keep #FFF6DF on metal, water, fire
      for (const element of ['metal', 'water', 'fire'] as const) {
        for (const variant of [
          { label: 'neutral', isDisadvantage: false, isCrit: false, isHeavy: false, color: ELEMENT_COLORS[element] },
          { label: 'advantage', isDisadvantage: false, isCrit: false, isHeavy: true, color: PALETTE.amberBright },
          { label: 'resisted_crit', isDisadvantage: true, isCrit: true, isHeavy: true, color: PALETTE.amberBright },
        ] as const) {
          const eff = makeEffect(element, {
            ageMs: 50,
            durationMs: 280,
            x: BATTLE_STAGE_SLOTS.foeFront.x,
            y: BATTLE_STAGE_SLOTS.foeFront.y,
            spanX: BATTLE_STAGE_SLOTS.foeBackSlots[1].x,
            spanY: BATTLE_STAGE_SLOTS.foeBackSlots[1].y,
            skillTier: 'heavy',
            isHeavy: variant.isHeavy,
            isDisadvantage: variant.isDisadvantage,
            isCrit: variant.isCrit,
            color: variant.color,
            suppressCoreFlare: false,
          });
          const rec = createAuditRecorder(false);
          drawAoeSweepEffect(rec.ctx, eff, optsNorm);
          assertClean(rec, `aoeSweep ${variant.label} ${element}`);
          expect(
            countWarmIvoryPaints(rec),
            `aoeSweep ${variant.label} ${element} must retain #FFF6DF ivory highlight`,
          ).toBeGreaterThan(0);
        }
      }
    });
  });

  describe('R43-5a [P1] — calm modes (reducedMotion || reducedStimulus) freeze lineWidth across drawCastSigil, drawFireStrike, drawWaterStrike, drawWoodStrike (t=0.1 vs t=0.85)', () => {
    it('freezes all lineWidths and full geometry in calm modes (t=0.1 vs t=0.85) while keeping full-mode time-decaying lineWidths intact', () => {
      const calmModes = [
        { label: 'reducedStimulus', opts: optsStim },
        { label: 'reducedMotion', opts: optsRm },
        { label: 'both', opts: optsBoth },
      ] as const;

      // 1. drawCastSigil across all 5 elements (ultimate tier exercises all stroke layers)
      for (const element of ALL_ELEMENTS) {
        const earlyFx = makeEffect(element, {
          ageMs: 24, // t = 0.10
          durationMs: 240,
          skillTier: 'ultimate',
          isHeavy: true,
          isDetonate: true,
        });
        const lateFx = makeEffect(element, {
          ageMs: 156, // t = 0.65 (non-culled late phase where even 0.2*alpha > 0.005 diamond fill draws)
          durationMs: 240,
          skillTier: 'ultimate',
          isHeavy: true,
          isDetonate: true,
        });
        const tailFx = makeEffect(element, {
          ageMs: 180, // t = 0.75 (deep fade tail where alpha = 0.0165 > 0.01)
          durationMs: 240,
          skillTier: 'ultimate',
          isHeavy: true,
          isDetonate: true,
        });

        for (const mode of calmModes) {
          const early = createAuditRecorder(false);
          const late = createAuditRecorder(false);
          const tail = createAuditRecorder(false);
          drawCastSigil(early.ctx, earlyFx, mode.opts);
          drawCastSigil(late.ctx, lateFx, mode.opts);
          drawCastSigil(tail.ctx, tailFx, mode.opts);
          assertClean(early, `castSigil ${element} ${mode.label} early`);
          assertClean(late, `castSigil ${element} ${mode.label} late`);
          assertClean(tail, `castSigil ${element} ${mode.label} tail`);
          expect(early.lineWidths.length, `castSigil ${element} ${mode.label} draws strokes`).toBeGreaterThan(0);
          expect(
            late.lineWidths,
            `castSigil ${element} ${mode.label}: lineWidth must stay frozen between t=0.1 and t=0.65`,
          ).toEqual(early.lineWidths);
          expect(
            tail.lineWidths,
            `castSigil ${element} ${mode.label}: lineWidth must stay frozen between t=0.1 and t=0.75`,
          ).toEqual(early.lineWidths);
          expect(
            geometryAndWidthSignature(late),
            `castSigil ${element} ${mode.label}: full geometry+lineWidth frozen`,
          ).toBe(geometryAndWidthSignature(early));
        }

        // Full-mode positive control: lineWidths still decay from t=0.1 to t=0.85
        const fullEarly = createAuditRecorder(false);
        const fullLate = createAuditRecorder(false);
        drawCastSigil(fullEarly.ctx, earlyFx, optsNorm);
        drawCastSigil(fullLate.ctx, lateFx, optsNorm);
        expect(Math.max(...fullLate.lineWidths), `castSigil ${element} full mode decays lineWidth`).toBeLessThan(
          Math.max(...fullEarly.lineWidths),
        );
      }

      // 2. drawFireStrike, drawWaterStrike, drawWoodStrike across light & ultimate tiers
      const strikeCases = [
        { name: 'drawFireStrike', element: 'fire' as const, fn: drawFireStrike },
        { name: 'drawWaterStrike', element: 'water' as const, fn: drawWaterStrike },
        { name: 'drawWoodStrike', element: 'wood' as const, fn: drawWoodStrike },
      ] as const;

      for (const sc of strikeCases) {
        for (const tier of ['light', 'ultimate'] as const) {
          const fx = makeEffect(sc.element, {
            skillTier: tier,
            isHeavy: tier === 'ultimate',
            isDetonate: tier === 'ultimate',
            scale: 1.15,
          });
          for (const mode of calmModes) {
            const early = createAuditRecorder(false);
            const late = createAuditRecorder(false);
            sc.fn(early.ctx, fx, 0.1, 0.271, 0.9, mode.opts);
            sc.fn(late.ctx, fx, 0.85, 0.996, 0.45, mode.opts);
            assertClean(early, `${sc.name} ${tier} ${mode.label} early`);
            assertClean(late, `${sc.name} ${tier} ${mode.label} late`);
            expect(early.lineWidths.length, `${sc.name} ${tier} ${mode.label} draws strokes`).toBeGreaterThan(0);
            expect(
              late.lineWidths,
              `${sc.name} ${tier} ${mode.label}: lineWidth must stay frozen between t=0.1 and t=0.85`,
            ).toEqual(early.lineWidths);
            expect(
              geometryAndWidthSignature(late),
              `${sc.name} ${tier} ${mode.label}: full geometry+lineWidth frozen`,
            ).toBe(geometryAndWidthSignature(early));
          }

          // Full-mode positive control: lineWidths still decay from t=0.1 to t=0.85
          const fullEarly = createAuditRecorder(false);
          const fullLate = createAuditRecorder(false);
          sc.fn(fullEarly.ctx, fx, 0.1, 0.271, 0.9, optsNorm);
          sc.fn(fullLate.ctx, fx, 0.85, 0.996, 0.45, optsNorm);
          expect(
            Math.max(...fullLate.lineWidths),
            `${sc.name} ${tier} full mode still decays lineWidth`,
          ).toBeLessThan(Math.max(...fullEarly.lineWidths));
        }
      }
    });
  });

  describe('Perf & Redline Guards — zero blur-glow token, zero Map.set churn on steady-state draw', () => {
    it('keeps src/render/vfxElements.ts and src/render/statusAura.ts free of forbidden blur token and incurs zero Map.set churn after warm-up', () => {
      const forbiddenToken = 'shadow' + 'Blur';
      for (const rel of ['src/render/vfxElements.ts', 'src/render/statusAura.ts'] as const) {
        const src = readFileSync(resolve(process.cwd(), rel), 'utf8');
        expect(src.includes(forbiddenToken), `${rel} must contain zero forbidden blur token`).toBe(false);
      }

      const allyBack1 = BATTLE_STAGE_SLOTS.allyBackSlots[1];
      const warmAndMeasure = (drawOnce: () => void, label: string): void => {
        drawOnce();
        const setSpy = vi.spyOn(Map.prototype, 'set');
        try {
          drawOnce();
          expect(setSpy.mock.calls.length, `${label}: zero steady-state Map.set churn`).toBe(0);
        } finally {
          setSpy.mockRestore();
        }
      };

      const fireFx = makeEffect('fire', {
        x: allyBack1.x,
        y: allyBack1.y,
        isBackRow: true,
        skillTier: 'ultimate',
        isHeavy: true,
        isDetonate: true,
        strikeTiltOffsetRad: -0.1,
      });
      warmAndMeasure(() => {
        const r = createAuditRecorder(false);
        drawFireStrike(r.ctx, fireFx, 0.2, 0.6, 0.9, optsStim);
      }, 'drawFireStrike allyBack1 calm');

      const woodFx = makeEffect('wood', {
        x: allyBack1.x,
        y: allyBack1.y,
        isBackRow: true,
        skillTier: 'ultimate',
        isHeavy: true,
        isDetonate: true,
        strikeTiltOffsetRad: 0.34,
      });
      warmAndMeasure(() => {
        const r = createAuditRecorder(false);
        drawWoodStrike(r.ctx, woodFx, 0.2, 0.6, 0.9, optsStim);
      }, 'drawWoodStrike allyBack1 calm');

      const echoInput = makeAuraInput({
        x: allyBack1.x,
        y: allyBack1.y,
        size: 84,
        isFront: false,
        clanTelemetry: { ...ZERO_TELEMETRY, echoStacks: 3, pendingEcho: 14 },
        animTimeSec: 0.462,
      });
      warmAndMeasure(() => {
        const r = createAuditRecorder(false);
        drawUnitStatusAuras(r.ctx, echoInput);
      }, 'drawEchoAura allyBack1');
    });
  });
});
