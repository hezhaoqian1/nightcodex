import { describe, expect, it } from 'vitest';
import { BATTLE_STAGE_SLOTS, VIEWPORT, type Point2D } from '../src/render/coords';
import { PALETTE, type ElementId } from '../src/render/palette';
import { BattleVfxDirector, type VfxTriggerContext } from '../src/render/vfx';
import { getElementalDrawOptions, type ElementalDrawOptions } from '../src/render/vfxElements';
import type { BattleEventKind, BattleEventView } from '../src/ui/viewModel';

interface RectBox {
  readonly minX: number;
  readonly maxX: number;
  readonly minY: number;
  readonly maxY: number;
}

interface RecordedSeg {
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
  readonly sampleWorldPts: readonly Point2D[];
}

interface RecordedPaint {
  readonly op: 'fill' | 'stroke';
  readonly style: string;
  readonly globalAlpha: number;
  readonly effectiveAlpha: number;
  readonly lineWidth: number;
  readonly segs: readonly RecordedSeg[];
  readonly arcSamples: readonly Point2D[];
  readonly isArcPath: boolean;
  readonly arcRadius: number;
}

interface AuditRecorder {
  readonly ctx: CanvasRenderingContext2D;
  readonly paints: RecordedPaint[];
  readonly fills: RecordedPaint[];
  readonly strokes: RecordedPaint[];
  readonly arcs: RecordedArc[];
  readonly nonFiniteCalls: string[];
  readonly shadowBlurViolations: number[];
  readonly transformCalls: string[];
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
  color: string;
  secondaryColor: string;
  angle: number;
  scale: number;
  seedPhase: number;
  bindChancePct: number;
  targetId: string | null;
  sourceId?: string | null;
  label: string;
  isHeavy: boolean;
  element?: ElementId | null;
  isCrit?: boolean;
  isBackRow?: boolean;
  suppressCoreFlare?: boolean;
}

interface InternalParticle {
  active: boolean;
}

interface DirectorInternals {
  stageEffects: InternalStageEffect[];
  particles: InternalParticle[];
  activeParticleCount: number;
  drawCritBreakthroughSlash(
    ctx: CanvasRenderingContext2D,
    effect: InternalStageEffect,
    t: number,
    e: number,
    alpha: number,
    opts: ElementalDrawOptions,
    tier?: 'crit' | 'climax',
  ): void;
  drawShieldAbsorb(ctx: CanvasRenderingContext2D, effect: InternalStageEffect): void;
  drawShieldPierce(ctx: CanvasRenderingContext2D, effect: InternalStageEffect): void;
}

// allyBackSlots[0] (196, 222) sprite + [2] keycap tight protection box
const ALLY_BACK_0_KEYCAP_BOX: RectBox = {
  minX: 158,
  maxX: 234,
  minY: 184,
  maxY: 296,
};

// allyBackSlots[1] [3] keycap upper edge clearance ceiling
const ALLY_BACK_1_LOWER_CAP_Y = 370;

function getInternals(dir: BattleVfxDirector): DirectorInternals {
  return dir as unknown as DirectorInternals;
}

function isolateStageKind(dir: BattleVfxDirector, kind: string): InternalStageEffect {
  const internals = getInternals(dir);
  internals.stageEffects = internals.stageEffects.filter((fx) => fx.kind === kind);
  internals.activeParticleCount = 0;
  for (const p of internals.particles) {
    if (p !== undefined) {
      p.active = false;
    }
  }
  expect(internals.stageEffects.length, `expected exactly 1 isolated ${kind}`).toBe(1);
  return internals.stageEffects[0]!;
}

function makeEvent(
  overrides: Partial<BattleEventView> & { readonly id: string; readonly kind: BattleEventKind },
): BattleEventView {
  return {
    id: overrides.id,
    kind: overrides.kind,
    sourceId: overrides.sourceId !== undefined ? overrides.sourceId : 'foe_1',
    targetId: overrides.targetId !== undefined ? overrides.targetId : 'ally_3',
    value: overrides.value !== undefined ? overrides.value : 0,
    effectiveness: overrides.effectiveness !== undefined ? overrides.effectiveness : 'neutral',
    label: overrides.label !== undefined ? overrides.label : '',
  };
}

function parseStyleAlpha(style: string): number {
  const m = /rgba\(\s*[\d.]+\s*,\s*[\d.]+\s*,\s*[\d.]+\s*,\s*([\d.]+)\s*\)/i.exec(style);
  if (m?.[1] !== undefined) {
    const parsed = Number(m[1]);
    return Number.isFinite(parsed) ? parsed : 1;
  }
  return 1;
}

function createAuditRecorder(): AuditRecorder {
  const paints: RecordedPaint[] = [];
  const fills: RecordedPaint[] = [];
  const strokes: RecordedPaint[] = [];
  const arcs: RecordedArc[] = [];
  const nonFiniteCalls: string[] = [];
  const shadowBlurViolations: number[] = [];
  const transformCalls: string[] = [];

  interface Mat {
    a: number;
    b: number;
    c: number;
    d: number;
    e: number;
    f: number;
  }

  interface Snap {
    mat: Mat;
    fillStyle: string;
    strokeStyle: string;
    globalAlpha: number;
    lineWidth: number;
    lineCap: string;
    lineJoin: string;
  }

  let cur: Snap = {
    mat: { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 },
    fillStyle: PALETTE.inkDeep,
    strokeStyle: PALETTE.inkDeep,
    globalAlpha: 1,
    lineWidth: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
  };
  const stack: Snap[] = [];
  let depth = 0;
  let minDepth = 0;

  let hasCur = false;
  let curX = 0;
  let curY = 0;
  let subStartX = 0;
  let subStartY = 0;
  let curSegs: RecordedSeg[] = [];
  let curArcSamples: Point2D[] = [];
  let curPathIsArc = false;
  let curArcRadius = 0;

  const toWorld = (x: number, y: number): Point2D => ({
    x: cur.mat.a * x + cur.mat.c * y + cur.mat.e,
    y: cur.mat.b * x + cur.mat.d * y + cur.mat.f,
  });

  const scaleMag = (): number => Math.max(Math.hypot(cur.mat.a, cur.mat.b), Math.hypot(cur.mat.c, cur.mat.d));

  const checkNums = (op: string, ...nums: number[]): void => {
    for (const n of nums) {
      if (!Number.isFinite(n)) {
        nonFiniteCalls.push(`${op}:${String(n)}`);
      }
    }
  };

  const rawCtx: Record<string, unknown> = {
    get fillStyle(): string {
      return cur.fillStyle;
    },
    set fillStyle(v: unknown) {
      cur.fillStyle = typeof v === 'string' ? v : 'gradient';
    },
    get strokeStyle(): string {
      return cur.strokeStyle;
    },
    set strokeStyle(v: unknown) {
      cur.strokeStyle = typeof v === 'string' ? v : 'gradient';
    },
    get globalAlpha(): number {
      return cur.globalAlpha;
    },
    set globalAlpha(v: number) {
      checkNums('globalAlpha', v);
      cur.globalAlpha = v;
    },
    get lineWidth(): number {
      return cur.lineWidth;
    },
    set lineWidth(v: number) {
      checkNums('lineWidth', v);
      cur.lineWidth = v;
    },
    get lineCap(): string {
      return cur.lineCap;
    },
    set lineCap(v: string) {
      cur.lineCap = v;
    },
    get lineJoin(): string {
      return cur.lineJoin;
    },
    set lineJoin(v: string) {
      cur.lineJoin = v;
    },
    get shadowBlur(): number {
      return 0;
    },
    set shadowBlur(v: number) {
      checkNums('shadowBlur', v);
      if (v > 0) shadowBlurViolations.push(v);
    },
    miterLimit: 10,
    font: '14px sans-serif',
    textAlign: 'center',
    textBaseline: 'middle',
    save(): void {
      depth += 1;
      stack.push({
        mat: { ...cur.mat },
        fillStyle: cur.fillStyle,
        strokeStyle: cur.strokeStyle,
        globalAlpha: cur.globalAlpha,
        lineWidth: cur.lineWidth,
        lineCap: cur.lineCap,
        lineJoin: cur.lineJoin,
      });
    },
    restore(): void {
      depth -= 1;
      if (depth < minDepth) minDepth = depth;
      const prev = stack.pop();
      if (prev !== undefined) {
        cur = prev;
      }
    },
    translate(x: number, y: number): void {
      checkNums('translate', x, y);
      transformCalls.push(`translate(${x},${y})`);
      cur.mat = {
        ...cur.mat,
        e: cur.mat.a * x + cur.mat.c * y + cur.mat.e,
        f: cur.mat.b * x + cur.mat.d * y + cur.mat.f,
      };
    },
    scale(sx: number, sy: number): void {
      checkNums('scale', sx, sy);
      transformCalls.push(`scale(${sx},${sy})`);
      cur.mat = {
        a: cur.mat.a * sx,
        b: cur.mat.b * sx,
        c: cur.mat.c * sy,
        d: cur.mat.d * sy,
        e: cur.mat.e,
        f: cur.mat.f,
      };
    },
    rotate(rad: number): void {
      checkNums('rotate', rad);
      transformCalls.push(`rotate(${rad})`);
      const cos = Math.cos(rad);
      const sin = Math.sin(rad);
      const { a, b, c, d, e, f } = cur.mat;
      cur.mat = {
        a: a * cos + c * sin,
        b: b * cos + d * sin,
        c: -a * sin + c * cos,
        d: -b * sin + d * cos,
        e,
        f,
      };
    },
    beginPath(): void {
      hasCur = false;
      curSegs = [];
      curArcSamples = [];
      curPathIsArc = false;
      curArcRadius = 0;
    },
    closePath(): void {
      if (hasCur && (Math.abs(curX - subStartX) > 1e-6 || Math.abs(curY - subStartY) > 1e-6)) {
        curSegs.push({ x0: curX, y0: curY, x1: subStartX, y1: subStartY });
        curX = subStartX;
        curY = subStartY;
      }
    },
    moveTo(x: number, y: number): void {
      checkNums('moveTo', x, y);
      const wp = toWorld(x, y);
      curX = wp.x;
      curY = wp.y;
      subStartX = wp.x;
      subStartY = wp.y;
      hasCur = true;
    },
    lineTo(x: number, y: number): void {
      checkNums('lineTo', x, y);
      const wp = toWorld(x, y);
      if (hasCur) {
        curSegs.push({ x0: curX, y0: curY, x1: wp.x, y1: wp.y });
      } else {
        subStartX = wp.x;
        subStartY = wp.y;
      }
      curX = wp.x;
      curY = wp.y;
      hasCur = true;
    },
    arc(x: number, y: number, r: number, startAngle: number, endAngle: number): void {
      checkNums('arc', x, y, r, startAngle, endAngle);
      const center = toWorld(x, y);
      const worldRadius = r * scaleMag();
      const steps = 24;
      const samples: Point2D[] = [];
      let prevPt: Point2D | null = null;
      for (let i = 0; i <= steps; i += 1) {
        const a = startAngle + ((endAngle - startAngle) * i) / steps;
        const pt = toWorld(x + Math.cos(a) * r, y + Math.sin(a) * r);
        samples.push(pt);
        curArcSamples.push(pt);
        if (prevPt !== null) {
          curSegs.push({ x0: prevPt.x, y0: prevPt.y, x1: pt.x, y1: pt.y });
        }
        prevPt = pt;
      }
      curPathIsArc = true;
      curArcRadius = worldRadius;
      arcs.push({
        worldX: center.x,
        worldY: center.y,
        worldRadius,
        startAngle,
        endAngle,
        sampleWorldPts: samples,
      });
    },
    fill(): void {
      const rec: RecordedPaint = {
        op: 'fill',
        style: cur.fillStyle,
        globalAlpha: cur.globalAlpha,
        effectiveAlpha: cur.globalAlpha * parseStyleAlpha(cur.fillStyle),
        lineWidth: cur.lineWidth,
        segs: curSegs.slice(),
        arcSamples: curArcSamples.slice(),
        isArcPath: curPathIsArc,
        arcRadius: curArcRadius,
      };
      paints.push(rec);
      fills.push(rec);
    },
    stroke(): void {
      const rec: RecordedPaint = {
        op: 'stroke',
        style: cur.strokeStyle,
        globalAlpha: cur.globalAlpha,
        effectiveAlpha: cur.globalAlpha * parseStyleAlpha(cur.strokeStyle),
        lineWidth: cur.lineWidth,
        segs: curSegs.slice(),
        arcSamples: curArcSamples.slice(),
        isArcPath: curPathIsArc,
        arcRadius: curArcRadius,
      };
      paints.push(rec);
      strokes.push(rec);
    },
    setLineDash(): void {},
  };

  return {
    ctx: rawCtx as unknown as CanvasRenderingContext2D,
    paints,
    fills,
    strokes,
    arcs,
    nonFiniteCalls,
    shadowBlurViolations,
    transformCalls,
    saveDepth: () => depth,
    minSaveDepth: () => minDepth,
  };
}

function assertCleanRecorder(rec: AuditRecorder, label: string): void {
  expect(rec.nonFiniteCalls, `${label}: zero non-finite Canvas2D args`).toEqual([]);
  expect(rec.shadowBlurViolations, `${label}: zero blur glow violations`).toEqual([]);
  expect(rec.saveDepth(), `${label}: balanced ctx.save()/restore()`).toBe(0);
  expect(rec.minSaveDepth(), `${label}: no ctx.restore() underflow`).toBeGreaterThanOrEqual(0);
}

/**
 * Computes minimum Euclidean distance from a segment P0->P1 to an axis-aligned rectangle.
 * Returns 0 if the segment intersects or touches the rectangle.
 */
function segmentToBoxDistance(seg: RecordedSeg, box: RectBox): number {
  const sampleCount = 32;
  let minDist = Number.POSITIVE_INFINITY;
  for (let i = 0; i <= sampleCount; i += 1) {
    const u = i / sampleCount;
    const px = seg.x0 + (seg.x1 - seg.x0) * u;
    const py = seg.y0 + (seg.y1 - seg.y0) * u;
    const dx = px < box.minX ? box.minX - px : px > box.maxX ? px - box.maxX : 0;
    const dy = py < box.minY ? box.minY - py : py > box.maxY ? py - box.maxY : 0;
    const d = Math.hypot(dx, dy);
    if (d < minDist) {
      minDist = d;
    }
  }
  return minDist;
}

/**
 * Verifies every stroked segment (including half-lineWidth inflation) stays strictly
 * clear of the [2] keycap tight box [158..234] x [184..296] AND clears [3] lower cap < 370.
 */
function assertClearsAllyBack0Keycap(rec: AuditRecorder, label: string): void {
  for (let si = 0; si < rec.strokes.length; si += 1) {
    const st = rec.strokes[si]!;
    const hw = st.lineWidth * 0.5;
    for (let gi = 0; gi < st.segs.length; gi += 1) {
      const seg = st.segs[gi]!;
      const dist = segmentToBoxDistance(seg, ALLY_BACK_0_KEYCAP_BOX);
      expect(
        dist,
        `${label} stroke#${si} seg#${gi} (${seg.x0.toFixed(1)},${seg.y0.toFixed(1)})->(${seg.x1.toFixed(1)},${seg.y1.toFixed(1)}) hw=${hw.toFixed(2)} intruded into [2] box [158..234]x[184..296] (dist=${dist.toFixed(2)})`,
      ).toBeGreaterThan(hw + 0.01);

      // Verify axis-aligned half-width margin on sampled points along every segment
      const steps = 16;
      for (let k = 0; k <= steps; k += 1) {
        const u = k / steps;
        const px = seg.x0 + (seg.x1 - seg.x0) * u;
        const py = seg.y0 + (seg.y1 - seg.y0) * u;
        const hitsTightBoxWithHw =
          px + hw >= ALLY_BACK_0_KEYCAP_BOX.minX &&
          px - hw <= ALLY_BACK_0_KEYCAP_BOX.maxX &&
          py + hw >= ALLY_BACK_0_KEYCAP_BOX.minY &&
          py - hw <= ALLY_BACK_0_KEYCAP_BOX.maxY;
        expect(
          hitsTightBoxWithHw,
          `${label} stroke#${si} seg#${gi} sample (${px.toFixed(1)},${py.toFixed(1)}) +/- hw=${hw.toFixed(2)} overlaps [2] keycap box`,
        ).toBe(false);
        expect(
          px - hw > 235 || py - hw > 297,
          `${label} stroke#${si} seg#${gi} sample (${px.toFixed(1)},${py.toFixed(1)}) hw=${hw.toFixed(2)} must satisfy x - hw > 235 || y - hw > 297`,
        ).toBe(true);
        expect(
          py + hw,
          `${label} stroke#${si} seg#${gi} sample bottom ${(py + hw).toFixed(1)} must clear [3] keycap < ${ALLY_BACK_1_LOWER_CAP_Y}`,
        ).toBeLessThan(ALLY_BACK_1_LOWER_CAP_Y);
      }
    }
  }
}

function makeBreakthroughEffect(
  pos: Point2D,
  overrides: Partial<InternalStageEffect> = {},
): InternalStageEffect {
  return {
    kind: 'strike_arc',
    ageMs: 36,
    durationMs: 260,
    x: pos.x,
    y: pos.y,
    sourceX: BATTLE_STAGE_SLOTS.foeFront.x,
    sourceY: BATTLE_STAGE_SLOTS.foeFront.y,
    auxX: -1,
    auxY: 0,
    color: PALETTE.amberBright,
    secondaryColor: PALETTE.elFire,
    angle: Math.PI,
    scale: 0.85,
    seedPhase: 0,
    bindChancePct: 0,
    targetId: 'ally_3',
    sourceId: 'foe_1',
    label: '',
    isHeavy: true,
    element: 'fire',
    isCrit: true,
    isBackRow: pos.x <= 320 || pos.x >= 900,
    suppressCoreFlare: false,
    ...overrides,
  };
}

describe('[R42-3a][P1] drawCritBreakthroughSlash clears allyBack[0] [2] keycap box at allyBackSlots[1] (256, 318)', () => {
  it('keeps cross slash, upper spark sp0, and primary slash + half-lineWidth strictly outside [158..234]x[184..296] across t in [0,1], scales 0.85/1.0/1.5, and crit/climax tiers', () => {
    const dir = new BattleVfxDirector({ reducedMotion: false, reducedStimulus: false });
    const internals = getInternals(dir);
    const opts = getElementalDrawOptions(false, false);
    const allyBack1 = BATTLE_STAGE_SLOTS.allyBackSlots[1]; // (256, 318)

    const scales = [0.85, 1.0, 1.5] as const;
    const tiers = ['crit', 'climax'] as const;
    const angles = [Math.PI, 0] as const;
    const times = [0, 0.08, 0.15, 0.24, 0.35, 0.5, 0.57, 0.7, 1.0] as const;

    for (const tier of tiers) {
      for (const scale of scales) {
        for (const angle of angles) {
          for (const t of times) {
            const e = 1 - (1 - t) * (1 - t) * (1 - t);
            const alpha = t < 0.24 ? 1 : 1 - (1 - (1 - (t - 0.24) / 0.76) * (1 - (t - 0.24) / 0.76));
            const fx = makeBreakthroughEffect(allyBack1, {
              angle,
              scale,
              isCrit: tier === 'crit',
            });

            const rec = createAuditRecorder();
            rec.ctx.save();
            rec.ctx.translate(fx.x, fx.y);
            internals.drawCritBreakthroughSlash(rec.ctx, fx, t, e, alpha, opts, tier);
            rec.ctx.restore();

            const tag = `breakthrough ${tier} s=${scale} ang=${angle === 0 ? '0' : 'pi'} t=${t}`;
            assertCleanRecorder(rec, tag);
            expect(rec.fills.length, `${tag}: pure stroke (0 fills)`).toBe(0);

            if (t < 0.58) {
              expect(
                rec.strokes.length,
                `${tag}: active snap window must draw breakthrough strokes`,
              ).toBeGreaterThanOrEqual(tier === 'crit' ? 8 : 7);
              assertClearsAllyBack0Keycap(rec, tag);
            } else {
              expect(rec.strokes.length, `${tag}: dissipated past t>=0.58`).toBe(0);
            }
          }
        }
      }
    }
  });

  it('preserves 100% bit-identical breakthrough geometry on front-row and foeBackSlots[0]/[1] canonical slots', () => {
    const dir = new BattleVfxDirector({ reducedMotion: false, reducedStimulus: false });
    const internals = getInternals(dir);
    const opts = getElementalDrawOptions(false, false);

    const unchangedSlots: ReadonlyArray<{
      readonly label: string;
      readonly pos: Point2D;
      readonly backRow: boolean;
      readonly angle: number;
      readonly scale: number;
    }> = [
      { label: 'allyFront', pos: BATTLE_STAGE_SLOTS.allyFront, backRow: false, angle: Math.PI, scale: 1.0 },
      { label: 'foeFront', pos: BATTLE_STAGE_SLOTS.foeFront, backRow: false, angle: 0, scale: 1.0 },
      { label: 'foeBack[0]', pos: BATTLE_STAGE_SLOTS.foeBackSlots[0], backRow: true, angle: 0, scale: 0.85 },
      { label: 'foeBack[1]', pos: BATTLE_STAGE_SLOTS.foeBackSlots[1], backRow: true, angle: 0, scale: 0.85 },
      { label: 'allyBack[0]', pos: BATTLE_STAGE_SLOTS.allyBackSlots[0], backRow: true, angle: Math.PI, scale: 0.85 },
    ];

    for (const slot of unchangedSlots) {
      const t = 0.15;
      const e = 1 - (1 - t) * (1 - t) * (1 - t);
      const fx = makeBreakthroughEffect(slot.pos, {
        angle: slot.angle,
        scale: slot.scale,
        isBackRow: slot.backRow,
      });

      const rec = createAuditRecorder();
      rec.ctx.save();
      rec.ctx.translate(fx.x, fx.y);
      internals.drawCritBreakthroughSlash(rec.ctx, fx, t, e, 1, opts, 'crit');
      rec.ctx.restore();
      assertCleanRecorder(rec, slot.label);

      const dirSign = Math.cos(slot.angle) >= 0 ? 1 : -1;
      const expectedCrossReach = slot.backRow ? Math.min(48, 40 * slot.scale) : Math.min(76, 62 * slot.scale);
      const expectedCrossY0 = Math.min(slot.backRow ? 36 : 60, expectedCrossReach * 0.72);
      const crossStroke = rec.strokes[0]!;
      expect(crossStroke.segs.length).toBe(1);
      expect(crossStroke.segs[0]!.x0).toBeCloseTo(slot.pos.x - dirSign * expectedCrossReach, 6);
      expect(crossStroke.segs[0]!.y0).toBeCloseTo(slot.pos.y + expectedCrossY0, 6);
      expect(crossStroke.segs[0]!.x1).toBeCloseTo(slot.pos.x + dirSign * expectedCrossReach, 6);
      expect(crossStroke.segs[0]!.y1).toBeCloseTo(slot.pos.y - expectedCrossY0, 6);

      // sp0 remains at exact -0.44 rad on all other 5 slots
      const maxOuterR = slot.backRow ? 44 : 68;
      const outerRingR = Math.min(maxOuterR, (34 + 66 * e) * slot.scale);
      const sp0R1 = outerRingR * (1.46 + 0.16 * e);
      const sparkMaxY = slot.backRow ? 38 : 62;
      const expectedSp0X1 = slot.pos.x + dirSign * Math.cos(-0.44) * sp0R1;
      const expectedSp0Y1 = slot.pos.y + Math.max(-sparkMaxY, Math.min(sparkMaxY, Math.sin(-0.44) * sp0R1));
      const sparkBatch = rec.strokes[2]!;
      expect(sparkBatch.segs.length).toBe(3);
      expect(sparkBatch.segs[0]!.x1).toBeCloseTo(expectedSp0X1, 6);
      expect(sparkBatch.segs[0]!.y1).toBeCloseTo(expectedSp0Y1, 6);
    }
  });
});

describe('[R42-3b][P1] drawShieldAbsorb & drawShieldPierce clear [2] keycap box at allyBackSlots[1] (256, 318)', () => {
  it('keeps drawShieldAbsorb hex, facing arcs, contact wedge, and graze ticks + inkDeep half-lineWidth clear of [158..234]x[184..296] across high absorption (shieldAbsorbed=25) & preserves last two ctx.arc() contract', () => {
    const allyBack1 = BATTLE_STAGE_SLOTS.allyBackSlots[1]; // (256, 318)
    const modeConfigs = [
      { label: 'full', reducedMotion: false, reducedStimulus: false },
      { label: 'rs', reducedMotion: false, reducedStimulus: true },
      { label: 'rm', reducedMotion: true, reducedStimulus: false },
    ] as const;
    const sources: ReadonlyArray<{ readonly label: string; readonly sourcePos?: Point2D; readonly kind: BattleEventKind }> = [
      { label: 'foeFront->allyBack1', sourcePos: BATTLE_STAGE_SLOTS.foeFront, kind: 'hit' },
      { label: 'foeBack0->allyBack1', sourcePos: BATTLE_STAGE_SLOTS.foeBackSlots[0], kind: 'hit' },
      { label: 'foeBack1->allyBack1', sourcePos: BATTLE_STAGE_SLOTS.foeBackSlots[1], kind: 'hit' },
      { label: 'corrode_tick@allyBack1', kind: 'corrode_tick' },
    ];
    const sampleFracs = [0, 0.08, 0.25, 0.55, 0.85, 0.88, 1.0] as const;

    for (const mode of modeConfigs) {
      for (const src of sources) {
        const dir = new BattleVfxDirector({
          reducedMotion: mode.reducedMotion,
          reducedStimulus: mode.reducedStimulus,
        });
        const triggerCtx: VfxTriggerContext = {
          sourcePos: src.sourcePos,
          targetPos: allyBack1,
          element: 'water',
          skillTier: 'heavy',
          shieldAbsorbed: 25,
        };
        dir.trigger(makeEvent({ id: `r42_abs_${mode.label}_${src.label}`, kind: src.kind }), triggerCtx);
        const fx = isolateStageKind(dir, 'shield_absorb');
        // High absorption yields absorbScale ~ 0.82 * 1.18 = 0.9676
        expect(fx.scale).toBeGreaterThan(0.95);

        for (const frac of sampleFracs) {
          fx.ageMs = fx.durationMs * frac;
          const rec = createAuditRecorder();
          dir.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
          const tag = `shield_absorb ${mode.label} ${src.label} t=${frac}`;
          assertCleanRecorder(rec, tag);
          if (frac < 0.9) {
            expect(rec.strokes.length, `${tag}: renders visible shield_absorb strokes`).toBeGreaterThanOrEqual(3);
            // Preserve existing contract: exactly two ctx.arc calls (outer & inner facing arcs)
            expect(rec.arcs.length, `${tag}: preserves exact 2 facing ctx.arc() calls`).toBe(2);
            expect(rec.arcs[1]!.worldRadius).toBeCloseTo(rec.arcs[0]!.worldRadius * 0.84, 4);
            assertClearsAllyBack0Keycap(rec, tag);
          } else {
            expect(rec.strokes.length, `${tag}: fully faded at t=1.0`).toBe(0);
          }
        }
      }
    }

    // Also verify adversarial left/upper-left facing angles (pi, -0.75*pi) & extreme scale = 1.5 stay clear
    const advDir = new BattleVfxDirector({ reducedMotion: false, reducedStimulus: false });
    advDir.trigger(makeEvent({ id: 'r42_abs_adv', kind: 'hit' }), {
      sourcePos: BATTLE_STAGE_SLOTS.foeFront,
      targetPos: allyBack1,
      element: 'water',
      shieldAbsorbed: 25,
    });
    const advFx = isolateStageKind(advDir, 'shield_absorb');
    advFx.scale = 1.5;
    for (const advAngle of [Math.PI, -Math.PI * 0.75] as const) {
      advFx.angle = advAngle;
      for (const frac of [0.05, 0.25, 0.65] as const) {
        advFx.ageMs = advFx.durationMs * frac;
        const rec = createAuditRecorder();
        advDir.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
        assertCleanRecorder(rec, `shield_absorb adversarial ang=${advAngle.toFixed(2)} t=${frac}`);
        expect(rec.arcs.length).toBe(2);
        assertClearsAllyBack0Keycap(rec, `shield_absorb adversarial ang=${advAngle.toFixed(2)} t=${frac}`);
      }
    }
  });

  it('keeps drawShieldPierce bisected hexagon halves & piercing lance + half-lineWidth clear of [158..234]x[184..296] across horizontal angle=pi & real enemy angles', () => {
    const allyBack1 = BATTLE_STAGE_SLOTS.allyBackSlots[1]; // (256, 318)
    const modeConfigs = [
      { label: 'full', reducedMotion: false, reducedStimulus: false },
      { label: 'rs', reducedMotion: false, reducedStimulus: true },
      { label: 'rm', reducedMotion: true, reducedStimulus: false },
    ] as const;
    const sampleFracs = [0, 0.08, 0.14, 0.35, 0.65, 0.88, 1.0] as const;

    for (const mode of modeConfigs) {
      for (const sourcePos of [
        BATTLE_STAGE_SLOTS.foeFront,
        BATTLE_STAGE_SLOTS.foeBackSlots[0],
        BATTLE_STAGE_SLOTS.foeBackSlots[1],
      ]) {
        const dir = new BattleVfxDirector({
          reducedMotion: mode.reducedMotion,
          reducedStimulus: mode.reducedStimulus,
        });
        dir.trigger(makeEvent({ id: `r42_prc_${mode.label}_${sourcePos.x}`, kind: 'hit', value: 24 }), {
          sourcePos,
          targetPos: allyBack1,
          element: 'fire',
          piercesShield: true,
        });
        const fx = isolateStageKind(dir, 'shield_pierce');

        for (const scaleOverride of [fx.scale, 1.0] as const) {
          fx.scale = scaleOverride;
          for (const angleOverride of [fx.angle, Math.PI] as const) {
            fx.angle = angleOverride;
            for (const frac of sampleFracs) {
              fx.ageMs = fx.durationMs * frac;
              const rec = createAuditRecorder();
              dir.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
              const tag = `shield_pierce ${mode.label} src=${sourcePos.x} s=${scaleOverride} ang=${angleOverride.toFixed(2)} t=${frac}`;
              assertCleanRecorder(rec, tag);
              if (frac < 0.9) {
                expect(rec.strokes.length, `${tag}: renders bisected hex + lance + spearhead`).toBe(6);
                assertClearsAllyBack0Keycap(rec, tag);
              } else {
                expect(rec.strokes.length, `${tag}: fully faded at t=1.0`).toBe(0);
              }
            }
          }
        }
      }
    }
  });

  it('keeps foeFront, allyFront, foeBackSlots[0]/[1], and allyBackSlots[0] 100% bit-identical for drawShieldAbsorb & drawShieldPierce', () => {
    const unchangedSlots: ReadonlyArray<{
      readonly label: string;
      readonly pos: Point2D;
      readonly backRow: boolean;
    }> = [
      { label: 'allyFront', pos: BATTLE_STAGE_SLOTS.allyFront, backRow: false },
      { label: 'foeFront', pos: BATTLE_STAGE_SLOTS.foeFront, backRow: false },
      { label: 'foeBack[0]', pos: BATTLE_STAGE_SLOTS.foeBackSlots[0], backRow: true },
      { label: 'foeBack[1]', pos: BATTLE_STAGE_SLOTS.foeBackSlots[1], backRow: true },
      { label: 'allyBack[0]', pos: BATTLE_STAGE_SLOTS.allyBackSlots[0], backRow: true },
    ];

    for (const slot of unchangedSlots) {
      // 1. drawShieldAbsorb retains exact maxHexR=46/64 & arcR=50/68 at high scale
      const absDir = new BattleVfxDirector({ reducedMotion: false, reducedStimulus: false });
      absDir.trigger(makeEvent({ id: `r42_keep_abs_${slot.label}`, kind: 'hit' }), {
        sourcePos: slot.pos.x < 640 ? BATTLE_STAGE_SLOTS.foeFront : BATTLE_STAGE_SLOTS.allyFront,
        targetPos: slot.pos,
        element: 'water',
        shieldAbsorbed: 25,
      });
      const absFx = isolateStageKind(absDir, 'shield_absorb');
      absFx.scale = 2.0;
      absFx.ageMs = absFx.durationMs * 0.5;
      const absRec = createAuditRecorder();
      absDir.draw(absRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      assertCleanRecorder(absRec, `keep absorb ${slot.label}`);
      const expectedMaxHexR = slot.backRow ? 46 : 64;
      expect(absRec.arcs.length).toBe(2);
      expect(absRec.arcs[0]!.worldRadius).toBeCloseTo(expectedMaxHexR + 4, 6);
      // Hex v=0 vertex sits at (pos.x + maxHexR, pos.y)
      expect(absRec.strokes[0]!.segs[0]!.x0).toBeCloseTo(slot.pos.x + expectedMaxHexR, 6);

      // 2. drawShieldPierce retains exact maxHexR=42/58, splitGap=(4+14*e)*s, lanceHalf=min(54/78,(44+24*e)*s)
      const prcDir = new BattleVfxDirector({ reducedMotion: false, reducedStimulus: false });
      prcDir.trigger(makeEvent({ id: `r42_keep_prc_${slot.label}`, kind: 'hit', value: 20 }), {
        sourcePos: slot.pos.x < 640 ? BATTLE_STAGE_SLOTS.foeFront : BATTLE_STAGE_SLOTS.allyFront,
        targetPos: slot.pos,
        element: 'fire',
        piercesShield: true,
      });
      const prcFx = isolateStageKind(prcDir, 'shield_pierce');
      prcFx.angle = 0;
      prcFx.scale = 1.0;
      prcFx.ageMs = prcFx.durationMs * 0.5;
      const prcRec = createAuditRecorder();
      prcDir.draw(prcRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      assertCleanRecorder(prcRec, `keep pierce ${slot.label}`);
      const e = 1 - 0.5 * 0.5 * 0.5;
      const expectedHexR = Math.min(slot.backRow ? 42 : 58, 34);
      const expectedSplitGap = 4 + 14 * e;
      const expectedLanceHalf = Math.min(slot.backRow ? 54 : 78, 44 + 24 * e);
      // First stroke is outer split hex sideIdx=0 (sign=-1): moveTo(-hexR, -splitGap)
      expect(prcRec.strokes[0]!.segs[0]!.x0).toBeCloseTo(slot.pos.x - expectedHexR, 6);
      expect(prcRec.strokes[0]!.segs[0]!.y0).toBeCloseTo(slot.pos.y - expectedSplitGap, 6);
      // Fifth stroke (index 4) is the piercing lance: moveTo(-lanceHalf*0.92, 0) -> lineTo(lanceHalf, 0)
      expect(prcRec.strokes[4]!.segs[0]!.x1).toBeCloseTo(slot.pos.x + expectedLanceHalf, 6);
    }
  });
});

describe('[R42-7a][P2] drawShieldPierce entrance finiteness & positivity guards', () => {
  it('safely no-ops without throwing or polluting ctx transform on ageMs<0, durationMs<=0, scale<=0, or non-finite coordinates, and falls back NaN/Infinity angle to 0', () => {
    const dir = new BattleVfxDirector({ reducedMotion: false, reducedStimulus: false });
    const internals = getInternals(dir);
    dir.trigger(makeEvent({ id: 'r42_7a_base', kind: 'hit', value: 20 }), {
      sourcePos: BATTLE_STAGE_SLOTS.allyFront,
      targetPos: BATTLE_STAGE_SLOTS.foeFront,
      element: 'metal',
      piercesShield: true,
    });
    const fx = isolateStageKind(dir, 'shield_pierce');
    fx.ageMs = 90;
    fx.angle = 0;
    const validSnap: InternalStageEffect = { ...fx };

    // Baseline valid draw at angle = 0
    const baselineRec = createAuditRecorder();
    internals.drawShieldPierce(baselineRec.ctx, { ...validSnap });
    assertCleanRecorder(baselineRec, 'shield_pierce baseline');
    expect(baselineRec.strokes.length).toBe(6);

    // 1. Degenerate / invalid fields must early-return with 0 draws, 0 transform calls, 0 non-finite calls
    const degeneratePatches: ReadonlyArray<Partial<InternalStageEffect>> = [
      { ageMs: -1 },
      { ageMs: -120 },
      { ageMs: Number.NaN },
      { ageMs: Number.POSITIVE_INFINITY },
      { durationMs: 0 },
      { durationMs: -50 },
      { durationMs: Number.NaN },
      { durationMs: Number.POSITIVE_INFINITY },
      { x: Number.NaN },
      { x: Number.POSITIVE_INFINITY },
      { y: Number.NaN },
      { y: Number.NEGATIVE_INFINITY },
      { scale: 0 },
      { scale: -1 },
      { scale: Number.NaN },
      { scale: Number.POSITIVE_INFINITY },
    ];

    for (const patch of degeneratePatches) {
      const badEffect: InternalStageEffect = { ...validSnap, ...patch };
      const rec = createAuditRecorder();
      expect(
        () => internals.drawShieldPierce(rec.ctx, badEffect),
        `drawShieldPierce(${JSON.stringify(patch)}) must not throw`,
      ).not.toThrow();
      assertCleanRecorder(rec, `degenerate direct ${JSON.stringify(patch)}`);
      expect(rec.strokes.length, `degenerate ${JSON.stringify(patch)} must draw 0 strokes`).toBe(0);
      expect(rec.fills.length, `degenerate ${JSON.stringify(patch)} must draw 0 fills`).toBe(0);
      expect(
        rec.transformCalls.length,
        `degenerate ${JSON.stringify(patch)} must not touch ctx transform`,
      ).toBe(0);

      // Also verify through public dir.draw() pipeline
      Object.assign(fx, validSnap, patch);
      const pubRec = createAuditRecorder();
      expect(() => dir.draw(pubRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world')).not.toThrow();
      assertCleanRecorder(pubRec, `degenerate public ${JSON.stringify(patch)}`);
      expect(pubRec.strokes.length).toBe(0);
      expect(pubRec.fills.length).toBe(0);
    }

    // 2. Non-finite angle (NaN / +Inf / -Inf) safely falls back to angle = 0 with exact geometry match
    for (const badAngle of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      Object.assign(fx, validSnap, { angle: badAngle });
      const nanAngRec = createAuditRecorder();
      expect(() => dir.draw(nanAngRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world')).not.toThrow();
      assertCleanRecorder(nanAngRec, `non-finite angle=${String(badAngle)}`);
      expect(nanAngRec.strokes.length).toBe(baselineRec.strokes.length);
      expect(nanAngRec.fills.length).toBe(baselineRec.fills.length);
      for (let i = 0; i < baselineRec.strokes.length; i += 1) {
        expect(nanAngRec.strokes[i]!.segs).toEqual(baselineRec.strokes[i]!.segs);
        expect(nanAngRec.strokes[i]!.lineWidth).toBeCloseTo(baselineRec.strokes[i]!.lineWidth, 6);
      }
    }
  });
});

describe('[R42-7b][P2] drawShieldPierce freezes stroke lineWidth across time in steady reducedStimulus', () => {
  it('keeps identical stroke lineWidths (frozen at 0.82 decay factor) and geometry at t=0.1 vs t=0.8 in reducedStimulus while calmly decaying alpha', () => {
    const slots = [
      { label: 'foeFront', src: BATTLE_STAGE_SLOTS.allyFront, dst: BATTLE_STAGE_SLOTS.foeFront },
      { label: 'allyBack1', src: BATTLE_STAGE_SLOTS.foeFront, dst: BATTLE_STAGE_SLOTS.allyBackSlots[1] },
    ] as const;

    for (const slot of slots) {
      const rsDir = new BattleVfxDirector({ reducedMotion: false, reducedStimulus: true });
      rsDir.trigger(makeEvent({ id: `r42_7b_rs_${slot.label}`, kind: 'hit', value: 24 }), {
        sourcePos: slot.src,
        targetPos: slot.dst,
        element: 'fire',
        piercesShield: true,
      });
      const rsFx = isolateStageKind(rsDir, 'shield_pierce');

      rsFx.ageMs = rsFx.durationMs * 0.1;
      const earlyRec = createAuditRecorder();
      rsDir.draw(earlyRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      assertCleanRecorder(earlyRec, `rs ${slot.label} t=0.1`);

      rsFx.ageMs = rsFx.durationMs * 0.8;
      const lateRec = createAuditRecorder();
      rsDir.draw(lateRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      assertCleanRecorder(lateRec, `rs ${slot.label} t=0.8`);

      expect(earlyRec.strokes.length).toBe(6);
      expect(lateRec.strokes.length).toBe(earlyRec.strokes.length);

      for (let i = 0; i < earlyRec.strokes.length; i += 1) {
        expect(
          lateRec.strokes[i]!.lineWidth,
          `${slot.label} stroke#${i}: reducedStimulus lineWidth must stay strictly frozen between t=0.1 and t=0.8`,
        ).toBe(earlyRec.strokes[i]!.lineWidth);
        expect(
          lateRec.strokes[i]!.segs,
          `${slot.label} stroke#${i}: reducedStimulus vertices must stay strictly frozen`,
        ).toEqual(earlyRec.strokes[i]!.segs);
      }

      // Verify exact 0.82 frozen width decay (matching drawShieldAbsorb)
      expect(earlyRec.strokes[0]!.lineWidth).toBeCloseTo(2.2 * 0.82, 6);
      expect(earlyRec.strokes[1]!.lineWidth).toBeCloseTo(1.1, 6);
      expect(earlyRec.strokes[2]!.lineWidth).toBeCloseTo(2.2 * 0.82, 6);
      expect(earlyRec.strokes[3]!.lineWidth).toBeCloseTo(1.1, 6);
      expect(earlyRec.strokes[4]!.lineWidth).toBeCloseTo(3.4 * 0.82, 6);
      expect(earlyRec.strokes[5]!.lineWidth).toBeCloseTo(1.3, 6);

      // Alpha still decays calmly past peak
      expect(lateRec.strokes[4]!.effectiveAlpha).toBeLessThan(earlyRec.strokes[4]!.effectiveAlpha);

      // Full mode continues to taper stroke widths dynamically across t=0.1 -> t=0.8
      const fullDir = new BattleVfxDirector({ reducedMotion: false, reducedStimulus: false });
      fullDir.trigger(makeEvent({ id: `r42_7b_full_${slot.label}`, kind: 'hit', value: 24 }), {
        sourcePos: slot.src,
        targetPos: slot.dst,
        element: 'fire',
        piercesShield: true,
      });
      const fullFx = isolateStageKind(fullDir, 'shield_pierce');
      fullFx.ageMs = fullFx.durationMs * 0.1;
      const fullEarly = createAuditRecorder();
      fullDir.draw(fullEarly.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      fullFx.ageMs = fullFx.durationMs * 0.8;
      const fullLate = createAuditRecorder();
      fullDir.draw(fullLate.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      expect(fullLate.strokes[0]!.lineWidth).toBeLessThan(fullEarly.strokes[0]!.lineWidth);
      expect(fullLate.strokes[4]!.lineWidth).toBeLessThan(fullEarly.strokes[4]!.lineWidth);
    }
  });
});
