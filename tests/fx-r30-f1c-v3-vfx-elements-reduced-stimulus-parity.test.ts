import { describe, expect, it } from 'vitest';
import { BATTLE_STAGE_SLOTS, VIEWPORT } from '../src/render/coords';
import type { SkillVisualTier } from '../src/render/fxSkillCatalog';
import { ELEMENT_COLORS, PALETTE, hexToRgb, type ElementId } from '../src/render/palette';
import { BattleVfxDirector } from '../src/render/vfx';
import {
  REDUCED_STIMULUS_IVORY_FACTOR,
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
  resolveIvoryAlpha,
  type ElementalDrawOptions,
  type ElementalEffectView,
} from '../src/render/vfxElements';
import type { BattleEventKind, BattleEventView } from '../src/ui/viewModel';

interface RecordedGradientStop {
  readonly offset: number;
  readonly color: string;
}

interface TrackedGradient {
  readonly kind: 'linear' | 'radial';
  readonly stops: RecordedGradientStop[];
  addColorStop(offset: number, color: string): void;
}

interface RecordedPaint {
  readonly op: 'fill' | 'stroke';
  readonly style: string;
  readonly gradientStops: readonly RecordedGradientStop[];
  readonly effectiveAlpha: number;
  readonly lineWidth: number;
  readonly pathIndex: number;
}

interface PaintRecorder {
  readonly ctx: CanvasRenderingContext2D;
  readonly paints: RecordedPaint[];
  readonly fills: RecordedPaint[];
  readonly strokes: RecordedPaint[];
  readonly gradients: TrackedGradient[];
  readonly gradientStops: RecordedGradientStop[];
  readonly geomOps: string[];
  readonly beziers: () => number;
  readonly quadratics: () => number;
  readonly arcs: () => number;
  readonly saveDepth: () => number;
}

const ALL_ELEMENTS: readonly ElementId[] = ['metal', 'wood', 'water', 'fire', 'earth'];
const ALL_TIERS: readonly SkillVisualTier[] = ['light', 'heavy', 'ultimate'];

function parseAlpha(style: string): number {
  const m = style.match(/rgba\(\s*\d+\s*,\s*\d+\s*,\s*\d+\s*,\s*([0-9.]+)\s*\)/i);
  if (m?.[1] !== undefined) {
    const n = Number(m[1]);
    return Number.isFinite(n) ? n : 1;
  }
  return 1;
}

function isHexStyle(style: string, hex: string): boolean {
  const norm = style.trim().toLowerCase().replace(/\s+/g, '');
  if (norm === hex.toLowerCase()) return true;
  const { r, g, b } = hexToRgb(hex);
  return norm.startsWith(`rgba(${r},${g},${b},`) || norm === `rgb(${r},${g},${b})`;
}

function isWarmIvoryStyle(style: string): boolean {
  return isHexStyle(style, WARM_IVORY_GLOW);
}

function isTrackedGradient(value: unknown): value is TrackedGradient {
  return (
    typeof value === 'object' &&
    value !== null &&
    'kind' in value &&
    'stops' in value &&
    Array.isArray((value as { stops: unknown }).stops)
  );
}

function collectWarmIvoryLeaks(rec: PaintRecorder): string[] {
  const leaks: string[] = [];
  for (const paint of rec.paints) {
    if (isWarmIvoryStyle(paint.style)) {
      leaks.push(`${paint.op}:${paint.style}`);
    }
    for (const stop of paint.gradientStops) {
      if (isWarmIvoryStyle(stop.color)) {
        leaks.push(`${paint.op}:gradient@${stop.offset}:${stop.color}`);
      }
    }
  }
  for (const stop of rec.gradientStops) {
    if (isWarmIvoryStyle(stop.color)) {
      leaks.push(`gradient-stop@${stop.offset}:${stop.color}`);
    }
  }
  return leaks;
}

function createRecorder(minimal = false): PaintRecorder {
  const paints: RecordedPaint[] = [];
  const fills: RecordedPaint[] = [];
  const strokes: RecordedPaint[] = [];
  const gradients: TrackedGradient[] = [];
  const gradientStops: RecordedGradientStop[] = [];
  const geomOps: string[] = [];
  let pathIndex = 0;
  let fillStyle = '#000000';
  let fillGradient: TrackedGradient | null = null;
  let strokeStyle = '#000000';
  let strokeGradient: TrackedGradient | null = null;
  let lineWidth = 1;
  let globalAlpha = 1;
  const alphaStack: number[] = [];
  let depth = 0;
  let bezierCount = 0;
  let quadCount = 0;
  let arcCount = 0;

  const fmt = (n: number): string => n.toFixed(3);
  const makeTrackedGradient = (kind: 'linear' | 'radial'): TrackedGradient => {
    const stops: RecordedGradientStop[] = [];
    const grad: TrackedGradient = {
      kind,
      stops,
      addColorStop(offset: number, color: string) {
        const entry: RecordedGradientStop = { offset, color };
        stops.push(entry);
        gradientStops.push(entry);
      },
    };
    gradients.push(grad);
    return grad;
  };

  const ctxObj: Record<string, unknown> = {
    get fillStyle() {
      return fillGradient ?? fillStyle;
    },
    set fillStyle(v: unknown) {
      if (typeof v === 'string') {
        fillStyle = v;
        fillGradient = null;
      } else if (isTrackedGradient(v)) {
        fillStyle = `[${v.kind}-gradient]`;
        fillGradient = v;
      } else {
        fillStyle = '[gradient]';
        fillGradient = null;
      }
    },
    get strokeStyle() {
      return strokeGradient ?? strokeStyle;
    },
    set strokeStyle(v: unknown) {
      if (typeof v === 'string') {
        strokeStyle = v;
        strokeGradient = null;
      } else if (isTrackedGradient(v)) {
        strokeStyle = `[${v.kind}-gradient]`;
        strokeGradient = v;
      } else {
        strokeStyle = '[gradient]';
        strokeGradient = null;
      }
    },
    get lineWidth() {
      return lineWidth;
    },
    set lineWidth(v: number) {
      lineWidth = v;
    },
    get globalAlpha() {
      return globalAlpha;
    },
    set globalAlpha(v: number) {
      globalAlpha = v;
    },
    lineCap: 'butt',
    lineJoin: 'miter',
    font: '14px sans-serif',
    textAlign: 'center',
    textBaseline: 'middle',
    save() {
      depth += 1;
      alphaStack.push(globalAlpha);
    },
    restore() {
      depth -= 1;
      globalAlpha = alphaStack.pop() ?? 1;
    },
    translate(x: number, y: number) {
      geomOps.push(`T(${fmt(x)},${fmt(y)})`);
    },
    rotate(a: number) {
      geomOps.push(`R(${a.toFixed(4)})`);
    },
    scale(x: number, y: number) {
      geomOps.push(`S(${fmt(x)},${fmt(y)})`);
    },
    setTransform() {},
    resetTransform() {},
    beginPath() {
      pathIndex += 1;
      geomOps.push('BP');
    },
    closePath() {
      geomOps.push('CP');
    },
    moveTo(x: number, y: number) {
      geomOps.push(`M(${fmt(x)},${fmt(y)})`);
    },
    lineTo(x: number, y: number) {
      geomOps.push(`L(${fmt(x)},${fmt(y)})`);
    },
    arc(x: number, y: number, r: number, sa: number, ea: number) {
      arcCount += 1;
      geomOps.push(`A(${fmt(x)},${fmt(y)},${fmt(r)},${sa.toFixed(3)},${ea.toFixed(3)})`);
    },
    rect() {},
    roundRect() {},
    clip() {},
    clearRect() {},
    fillRect() {},
    strokeRect() {},
    drawImage() {},
    fillText() {},
    strokeText() {},
    measureText: (t: string) => ({ width: t.length * 10 }),
    createLinearGradient: () => makeTrackedGradient('linear'),
    createRadialGradient: () => makeTrackedGradient('radial'),
    fill() {
      const rec: RecordedPaint = {
        op: 'fill',
        style: fillStyle,
        gradientStops: fillGradient !== null ? [...fillGradient.stops] : [],
        effectiveAlpha: Number((parseAlpha(fillStyle) * globalAlpha).toFixed(5)),
        lineWidth: Number(lineWidth.toFixed(4)),
        pathIndex,
      };
      paints.push(rec);
      fills.push(rec);
    },
    stroke() {
      const rec: RecordedPaint = {
        op: 'stroke',
        style: strokeStyle,
        gradientStops: strokeGradient !== null ? [...strokeGradient.stops] : [],
        effectiveAlpha: Number((parseAlpha(strokeStyle) * globalAlpha).toFixed(5)),
        lineWidth: Number(lineWidth.toFixed(4)),
        pathIndex,
      };
      paints.push(rec);
      strokes.push(rec);
    },
  };

  if (!minimal) {
    ctxObj.bezierCurveTo = (
      cp1x: number,
      cp1y: number,
      cp2x: number,
      cp2y: number,
      x: number,
      y: number,
    ) => {
      bezierCount += 1;
      geomOps.push(`B(${fmt(cp1x)},${fmt(cp1y)},${fmt(cp2x)},${fmt(cp2y)},${fmt(x)},${fmt(y)})`);
    };
    ctxObj.quadraticCurveTo = (cpx: number, cpy: number, x: number, y: number) => {
      quadCount += 1;
      geomOps.push(`Q(${fmt(cpx)},${fmt(cpy)},${fmt(x)},${fmt(y)})`);
    };
    ctxObj.ellipse = (x: number, y: number, rx: number, ry: number) => {
      geomOps.push(`E(${fmt(x)},${fmt(y)},${fmt(rx)},${fmt(ry)})`);
    };
    ctxObj.setLineDash = () => {};
  }

  return {
    ctx: ctxObj as unknown as CanvasRenderingContext2D,
    paints,
    fills,
    strokes,
    gradients,
    gradientStops,
    geomOps,
    beziers: () => bezierCount,
    quadratics: () => quadCount,
    arcs: () => arcCount,
    saveDepth: () => depth,
  };
}

function makeEffect(
  element: ElementId,
  overrides: Partial<ElementalEffectView> = {},
): ElementalEffectView {
  return {
    ageMs: 55,
    durationMs: 220,
    x: BATTLE_STAGE_SLOTS.foeFront.x,
    y: BATTLE_STAGE_SLOTS.foeFront.y,
    sourceX: BATTLE_STAGE_SLOTS.allyFront.x,
    sourceY: BATTLE_STAGE_SLOTS.allyFront.y,
    color: ELEMENT_COLORS[element],
    secondaryColor: PALETTE.amberBright,
    angle: 0.12,
    scale: 1.05,
    seedPhase: 0.35,
    isHeavy: false,
    element,
    skillTier: 'light',
    isDetonate: false,
    isBackRow: false,
    isCrit: false,
    isDisadvantage: false,
    suppressCoreFlare: false,
    arcCurvature: 0,
    ...overrides,
  };
}

function makeEvent(
  id: string,
  kind: BattleEventKind,
  effectiveness: BattleEventView['effectiveness'] = 'advantage',
  value = 88,
): BattleEventView {
  return {
    id,
    kind,
    sourceId: 'ally_1',
    targetId: 'foe_1',
    value,
    effectiveness,
    label: kind === 'crit' ? `${value} 暴击` : `${value}`,
  };
}

interface StageEffectInternal {
  kind: string;
  ageMs: number;
  durationMs: number;
  suppressCoreFlare?: boolean;
  element?: ElementId | null;
  isCrit?: boolean;
  isDisadvantage?: boolean;
  skillTier?: SkillVisualTier;
}

interface DirectorInternals {
  stageEffects: StageEffectInternal[];
  activeParticleCount: number;
  particles: Array<{ active: boolean } | undefined>;
}

function getInternals(dir: BattleVfxDirector): DirectorInternals {
  return dir as unknown as DirectorInternals;
}

function maxNonIvoryStrokeAlpha(rec: PaintRecorder): number {
  return Math.max(
    0,
    ...rec.strokes.filter((p) => !isWarmIvoryStyle(p.style)).map((p) => p.effectiveAlpha),
  );
}

describe('[R30-F1-C][P1] vfxElements steady-state reducedStimulus 0-#FFF6DF & steady/live 1:1 parity', () => {
  const optsFull: ElementalDrawOptions = getElementalDrawOptions(false, false);
  const optsStim: ElementalDrawOptions = getElementalDrawOptions(false, true);
  const optsRm: ElementalDrawOptions = getElementalDrawOptions(true, false);
  const optsBoth: ElementalDrawOptions = getElementalDrawOptions(true, true);

  it('preserves resolveIvoryAlpha 0.35x reducedStimulus contract without modifying the helper itself', () => {
    expect(REDUCED_STIMULUS_IVORY_FACTOR).toBe(0.35);
    expect(resolveIvoryAlpha(0.8, optsFull)).toBeCloseTo(0.8, 6);
    expect(resolveIvoryAlpha(0.8, optsStim)).toBeCloseTo(0.8 * 0.35, 6);
    expect(resolveIvoryAlpha(0.8, optsRm)).toBe(0);
    expect(resolveIvoryAlpha(0.8, optsBoth)).toBe(0);
    expect(resolveIvoryAlpha(Number.NaN, optsStim)).toBe(0);
  });

  it('drawCastSigil: eliminates #FFF6DF in steady/live reducedStimulus with 1:1 parity, metal mineral diamond fill (<=0.16), comfortFills === fullFills (including plain light, advantage light, resisted, and alpha boundary), and full-mode governor suppression', () => {
    for (const element of ALL_ELEMENTS) {
      for (const skillTier of ALL_TIERS) {
        for (const isBackRow of [false, true]) {
          // Non-plain cast sigil (crit on light tier; heavy/ultimate on heavy/ultimate tiers)
          const base = makeEffect(element, {
            x: isBackRow ? BATTLE_STAGE_SLOTS.allyBackSlots[0]!.x : BATTLE_STAGE_SLOTS.allyFront.x,
            y: isBackRow ? BATTLE_STAGE_SLOTS.allyBackSlots[0]!.y : BATTLE_STAGE_SLOTS.allyFront.y,
            ageMs: 45,
            durationMs: 240,
            skillTier,
            isHeavy: skillTier !== 'light',
            isCrit: skillTier === 'light',
            isDetonate: skillTier === 'ultimate',
            isBackRow,
          });
          const label = `drawCastSigil(${element}, ${skillTier}, backRow=${isBackRow})`;

          const fullRec = createRecorder();
          const steadyRec = createRecorder();
          const liveRec = createRecorder();
          const govRec = createRecorder();
          const rmRec = createRecorder();

          drawCastSigil(fullRec.ctx, { ...base, suppressCoreFlare: false }, optsFull);
          drawCastSigil(steadyRec.ctx, { ...base, suppressCoreFlare: false }, optsStim);
          drawCastSigil(liveRec.ctx, { ...base, suppressCoreFlare: true }, optsStim);
          drawCastSigil(govRec.ctx, { ...base, suppressCoreFlare: true }, optsFull);
          drawCastSigil(rmRec.ctx, { ...base, suppressCoreFlare: false }, optsRm);

          for (const rec of [fullRec, steadyRec, liveRec, govRec, rmRec]) {
            expect(rec.saveDepth(), `${label}: balanced save/restore`).toBe(0);
            expect(rec.paints.length, `${label}: non-empty draw`).toBeGreaterThan(0);
          }

          // Zero #FFF6DF across steady reducedStimulus, live reducedStimulus, full governor, and reducedMotion (paints & gradients)
          expect(collectWarmIvoryLeaks(steadyRec), `${label}: steady 0 #FFF6DF`).toHaveLength(0);
          expect(collectWarmIvoryLeaks(liveRec), `${label}: live 0 #FFF6DF`).toHaveLength(0);
          expect(collectWarmIvoryLeaks(govRec), `${label}: gov 0 #FFF6DF`).toHaveLength(0);
          expect(collectWarmIvoryLeaks(rmRec), `${label}: rm 0 #FFF6DF`).toHaveLength(0);

          // Exact 1:1 paint & geometry parity between steady and live reducedStimulus
          expect(liveRec.paints, `${label}: steady vs live paints 1:1`).toEqual(steadyRec.paints);
          expect(liveRec.geomOps, `${label}: steady vs live geom 1:1`).toEqual(steadyRec.geomOps);

          // Exact comfortFills === fullFills
          expect(steadyRec.fills.length, `${label}: comfortFills === fullFills`).toBe(fullRec.fills.length);

          // Non-ivory stroke attenuation <= 0.74x
          expect(maxNonIvoryStrokeAlpha(steadyRec)).toBeLessThanOrEqual(maxNonIvoryStrokeAlpha(fullRec) * 0.74 + 1e-4);

          if (element === 'metal') {
            // Metal 0 curves, 0 arcs
            for (const rec of [fullRec, steadyRec, liveRec, govRec, rmRec]) {
              expect(rec.beziers(), `${label}: metal 0 beziers`).toBe(0);
              expect(rec.quadratics(), `${label}: metal 0 quads`).toBe(0);
              expect(rec.arcs(), `${label}: metal 0 arcs`).toBe(0);
            }
            // Positive control: full unsuppressed metal emits #FFF6DF diamond fill + crosshair tick stroke
            expect(fullRec.fills.filter((p) => isWarmIvoryStyle(p.style))).toHaveLength(1);
            expect(fullRec.strokes.filter((p) => isWarmIvoryStyle(p.style))).toHaveLength(1);

            // Steady/live reducedStimulus diamond fill uses PALETTE.elMetal <= 0.16
            const diamondFill = steadyRec.fills.at(-1)!;
            expect(isHexStyle(diamondFill.style, PALETTE.elMetal), `${label}: calm diamond fill is PALETTE.elMetal`).toBe(
              true,
            );
            expect(diamondFill.effectiveAlpha).toBeGreaterThan(0);
            expect(diamondFill.effectiveAlpha).toBeLessThanOrEqual(0.16 + 1e-5);

            // Full-mode governor suppression drops the diamond fill (1 fewer fill than full)
            expect(govRec.fills.length, `${label}: full governor omits metal diamond fill`).toBe(
              fullRec.fills.length - 1,
            );
          }

          if (element === 'water') {
            // Positive control: full unsuppressed water emits #FFF6DF crest stroke
            expect(fullRec.strokes.filter((p) => isWarmIvoryStyle(p.style))).toHaveLength(1);
          }
        }
      }
    }

    // Metal advantage light sigil (color === PALETTE.amberBright, !isHeavy, !isCrit): keeps mineral diamond fill (3 fills)
    {
      const advLightMetal = makeEffect('metal', {
        ageMs: 45,
        durationMs: 240,
        skillTier: 'light',
        isHeavy: false,
        isCrit: false,
        isDetonate: false,
        color: PALETTE.amberBright,
      });
      const fRec = createRecorder();
      const sRec = createRecorder();
      const lRec = createRecorder();
      drawCastSigil(fRec.ctx, { ...advLightMetal, suppressCoreFlare: false }, optsFull);
      drawCastSigil(sRec.ctx, { ...advLightMetal, suppressCoreFlare: false }, optsStim);
      drawCastSigil(lRec.ctx, { ...advLightMetal, suppressCoreFlare: true }, optsStim);
      expect(fRec.fills.length).toBe(3);
      expect(sRec.fills.length, 'metal advantage light keeps diamond fill parity').toBe(3);
      expect(sRec.paints.filter((p) => isWarmIvoryStyle(p.style))).toHaveLength(0);
      expect(isHexStyle(sRec.fills.at(-1)!.style, PALETTE.elMetal)).toBe(true);
      expect(sRec.fills.at(-1)!.effectiveAlpha).toBeLessThanOrEqual(0.16 + 1e-5);
      expect(lRec.paints).toEqual(sRec.paints);
      expect(lRec.geomOps).toEqual(sRec.geomOps);
    }

    // Metal plain light neutral sigil: omits diamond fill in reducedStimulus (2 fills === full suppressed) without falling back to #FFF6DF
    {
      const plainLightMetal = makeEffect('metal', {
        ageMs: 45,
        durationMs: 240,
        skillTier: 'light',
        isHeavy: false,
        isCrit: false,
        isDetonate: false,
        color: ELEMENT_COLORS.metal,
      });
      const fRec = createRecorder();
      const sRec = createRecorder();
      const lRec = createRecorder();
      drawCastSigil(fRec.ctx, { ...plainLightMetal, suppressCoreFlare: true }, optsFull);
      drawCastSigil(sRec.ctx, { ...plainLightMetal, suppressCoreFlare: false }, optsStim);
      drawCastSigil(lRec.ctx, { ...plainLightMetal, suppressCoreFlare: true }, optsStim);
      expect(fRec.paints.length).toBeGreaterThan(0);
      expect(fRec.fills.length).toBe(2);
      expect(sRec.fills.length, 'metal plain light omits extra diamond fill').toBe(2);
      expect(sRec.paints.filter((p) => isWarmIvoryStyle(p.style))).toHaveLength(0);
      expect(lRec.paints.filter((p) => isWarmIvoryStyle(p.style))).toHaveLength(0);
      expect(lRec.paints).toEqual(sRec.paints);
      expect(lRec.geomOps).toEqual(sRec.geomOps);
    }

    // Metal resisted sigil (isDisadvantage: true, non-crit) across all tiers: omits diamond fill & emits 0 #FFF6DF even with suppressCoreFlare=false
    for (const [skillTier, expectedChevrons] of [
      ['light', 2],
      ['heavy', 3],
      ['ultimate', 4],
    ] as const) {
      const resMetal = makeEffect('metal', {
        ageMs: 45,
        durationMs: 240,
        skillTier,
        isHeavy: skillTier !== 'light',
        isCrit: false,
        isDetonate: skillTier === 'ultimate',
        isDisadvantage: true,
        color: ELEMENT_COLORS.metal,
      });
      const fRec = createRecorder();
      const sRec = createRecorder();
      const lRec = createRecorder();
      drawCastSigil(fRec.ctx, { ...resMetal, suppressCoreFlare: true }, optsFull);
      drawCastSigil(sRec.ctx, { ...resMetal, suppressCoreFlare: false }, optsStim);
      drawCastSigil(lRec.ctx, { ...resMetal, suppressCoreFlare: true }, optsStim);
      expect(fRec.paints.length).toBeGreaterThan(0);
      expect(fRec.fills.length).toBe(expectedChevrons);
      expect(sRec.fills.length, `metal resisted ${skillTier} omits diamond fill`).toBe(expectedChevrons);
      expect(sRec.paints.filter((p) => isWarmIvoryStyle(p.style))).toHaveLength(0);
      expect(lRec.paints.filter((p) => isWarmIvoryStyle(p.style))).toHaveLength(0);
      expect(lRec.paints).toEqual(sRec.paints);
      expect(lRec.geomOps).toEqual(sRec.geomOps);
    }

    // Boundary alpha check on metal sigil truly straddling alpha * 0.2 = 0.005 while alpha > 0.01 (durationMs=240: threshold at ~171.1ms, cutoff at ~189.2ms)
    for (const { ageMs, expectedFills, expectFullIvoryDiamond } of [
      { ageMs: 165, expectedFills: 4, expectFullIvoryDiamond: true },
      { ageMs: 178, expectedFills: 3, expectFullIvoryDiamond: false },
    ]) {
      const edgeMetal = makeEffect('metal', {
        ageMs,
        durationMs: 240,
        skillTier: 'heavy',
        isHeavy: true,
      });
      const fRec = createRecorder();
      const sRec = createRecorder();
      const lRec = createRecorder();
      drawCastSigil(fRec.ctx, { ...edgeMetal, suppressCoreFlare: false }, optsFull);
      drawCastSigil(sRec.ctx, { ...edgeMetal, suppressCoreFlare: false }, optsStim);
      drawCastSigil(lRec.ctx, { ...edgeMetal, suppressCoreFlare: true }, optsStim);
      expect(fRec.paints.length, `metal sigil ageMs=${ageMs} full non-empty`).toBeGreaterThan(0);
      expect(sRec.paints.length, `metal sigil ageMs=${ageMs} steady non-empty`).toBeGreaterThan(0);
      expect(fRec.fills.length, `metal sigil ageMs=${ageMs} full exact fill count`).toBe(expectedFills);
      expect(sRec.fills.length, `metal sigil ageMs=${ageMs} steady exact fill count`).toBe(expectedFills);
      expect(
        fRec.fills.filter((p) => isWarmIvoryStyle(p.style)),
        `metal sigil ageMs=${ageMs} full ivory diamond control`,
      ).toHaveLength(expectFullIvoryDiamond ? 1 : 0);
      expect(sRec.paints.filter((p) => isWarmIvoryStyle(p.style))).toHaveLength(0);
      expect(lRec.paints).toEqual(sRec.paints);
      expect(lRec.geomOps).toEqual(sRec.geomOps);
    }
  });

  it('drawElementProjectile: eliminates #FFF6DF in steady/live reducedStimulus across water/fire/metal (straight & curved, minimal mock) with 1:1 parity and comfortFills === fullFills', () => {
    for (const element of ALL_ELEMENTS) {
      for (const skillTier of ALL_TIERS) {
        for (const arcCurvature of [0, 28, -28] as const) {
          for (const minimal of [false, true]) {
            const base = makeEffect(element, {
              ageMs: 60,
              durationMs: 180,
              skillTier,
              isHeavy: skillTier !== 'light',
              isDetonate: skillTier === 'ultimate',
              arcCurvature,
            });
            const label = `drawElementProjectile(${element}, ${skillTier}, curv=${arcCurvature}, min=${minimal})`;

            const fullRec = createRecorder(minimal);
            const steadyRec = createRecorder(minimal);
            const liveRec = createRecorder(minimal);
            const govRec = createRecorder(minimal);

            drawElementProjectile(fullRec.ctx, { ...base, suppressCoreFlare: false }, optsFull);
            drawElementProjectile(steadyRec.ctx, { ...base, suppressCoreFlare: false }, optsStim);
            drawElementProjectile(liveRec.ctx, { ...base, suppressCoreFlare: true }, optsStim);
            drawElementProjectile(govRec.ctx, { ...base, suppressCoreFlare: true }, optsFull);

            for (const rec of [fullRec, steadyRec, liveRec, govRec]) {
              expect(rec.saveDepth(), `${label}: balanced save/restore`).toBe(0);
              expect(rec.paints.length, `${label}: non-empty draw`).toBeGreaterThan(0);
            }

            expect(collectWarmIvoryLeaks(steadyRec), `${label}: steady 0 #FFF6DF`).toHaveLength(0);
            expect(collectWarmIvoryLeaks(liveRec), `${label}: live 0 #FFF6DF`).toHaveLength(0);
            expect(collectWarmIvoryLeaks(govRec), `${label}: gov 0 #FFF6DF`).toHaveLength(0);

            expect(liveRec.paints, `${label}: steady vs live paints 1:1`).toEqual(steadyRec.paints);
            expect(liveRec.geomOps, `${label}: steady vs live geom 1:1`).toEqual(steadyRec.geomOps);

            if (arcCurvature === 0 && element !== 'earth') {
              expect(steadyRec.fills.length, `${label}: comfortFills === fullFills`).toBe(fullRec.fills.length);
            }

            if (element === 'water' || element === 'fire') {
              // Positive control: full unsuppressed water/fire projectiles still emit #FFF6DF foam/core stroke
              expect(
                fullRec.strokes.filter((p) => isWarmIvoryStyle(p.style)).length,
                `${label}: full control emits #FFF6DF stroke`,
              ).toBeGreaterThanOrEqual(1);
            }
          }
        }
      }
    }
  });

  it('drawFireStrike: eliminates #FFF6DF in steady/live reducedStimulus with PALETTE.amberPrimary damped core fills (<=0.22), comfortFills === fullFills, 1:1 parity, and intact governor / plain-light / resisted branches', () => {
    for (const skillTier of ALL_TIERS) {
      const expectedTongues = skillTier === 'ultimate' ? 5 : skillTier === 'heavy' ? 4 : 3;
      for (const isBackRow of [false, true]) {
        for (const minimal of [false, true]) {
          // Non-plain strike (crit on light tier; heavy/ultimate on heavy/ultimate tiers)
          const base = makeEffect('fire', {
            x: isBackRow ? BATTLE_STAGE_SLOTS.foeBackSlots[1]!.x : BATTLE_STAGE_SLOTS.foeFront.x,
            y: isBackRow ? BATTLE_STAGE_SLOTS.foeBackSlots[1]!.y : BATTLE_STAGE_SLOTS.foeFront.y,
            skillTier,
            isHeavy: skillTier !== 'light',
            isCrit: skillTier === 'light',
            isDetonate: skillTier === 'ultimate',
            isBackRow,
          });
          const label = `drawFireStrike(${skillTier}, backRow=${isBackRow}, min=${minimal})`;

          const fullRec = createRecorder(minimal);
          const steadyRec = createRecorder(minimal);
          const liveRec = createRecorder(minimal);
          const govRec = createRecorder(minimal);
          const rmRec = createRecorder(minimal);

          drawFireStrike(fullRec.ctx, { ...base, suppressCoreFlare: false }, 0.2, 0.48, 0.95, optsFull);
          drawFireStrike(steadyRec.ctx, { ...base, suppressCoreFlare: false }, 0.2, 0.48, 0.95, optsStim);
          drawFireStrike(liveRec.ctx, { ...base, suppressCoreFlare: true }, 0.2, 0.48, 0.95, optsStim);
          drawFireStrike(govRec.ctx, { ...base, suppressCoreFlare: true }, 0.2, 0.48, 0.95, optsFull);
          drawFireStrike(rmRec.ctx, { ...base, suppressCoreFlare: false }, 0.2, 0.48, 0.95, optsRm);

          // 0 #FFF6DF in steady, live, full governor, and reducedMotion (paints & gradients)
          expect(collectWarmIvoryLeaks(steadyRec), `${label}: steady 0 #FFF6DF`).toHaveLength(0);
          expect(collectWarmIvoryLeaks(liveRec), `${label}: live 0 #FFF6DF`).toHaveLength(0);
          expect(collectWarmIvoryLeaks(govRec), `${label}: gov 0 #FFF6DF`).toHaveLength(0);
          expect(collectWarmIvoryLeaks(rmRec), `${label}: rm 0 #FFF6DF`).toHaveLength(0);

          // Exact 1:1 steady vs live reducedStimulus parity
          expect(liveRec.paints, `${label}: steady vs live paints 1:1`).toEqual(steadyRec.paints);
          expect(liveRec.geomOps, `${label}: steady vs live geom 1:1`).toEqual(steadyRec.geomOps);

          // Exact comfortFills === fullFills (1 corona + tongues outer + tongues inner core)
          expect(fullRec.fills.length).toBe(1 + expectedTongues * 2);
          expect(steadyRec.fills.length, `${label}: comfortFills === fullFills`).toBe(fullRec.fills.length);

          // Positive control: full unsuppressed emits expectedTongues #FFF6DF core fills
          expect(fullRec.fills.filter((p) => isWarmIvoryStyle(p.style))).toHaveLength(expectedTongues);

          // Steady/live reducedStimulus replaces them with expectedTongues low-alpha PALETTE.amberPrimary fills (<= 0.22)
          // and does NOT emit extra mineral inner ridge strokes (preserving Moment F breakthrough stroke delta)
          const calmCoreFills = steadyRec.fills.filter((p) => isHexStyle(p.style, PALETTE.amberPrimary));
          expect(calmCoreFills, `${label}: damped amberPrimary core fills`).toHaveLength(expectedTongues);
          for (const fill of calmCoreFills) {
            expect(fill.effectiveAlpha).toBeGreaterThan(0);
            expect(fill.effectiveAlpha).toBeLessThanOrEqual(0.22 + 1e-5);
          }
          expect(
            steadyRec.strokes.filter((p) => isHexStyle(p.style, PALETTE.amberPrimary)),
            `${label}: non-plain reducedStimulus uses damped fill without extra ridge strokes`,
          ).toHaveLength(0);

          // Full-mode governor suppression keeps 0 inner core fills + expectedTongues stroke-only amberPrimary ridges (<= 0.32)
          expect(govRec.fills.length, `${label}: full governor omits inner core fills`).toBe(1 + expectedTongues);
          const govRidges = govRec.strokes.filter((p) => isHexStyle(p.style, PALETTE.amberPrimary));
          expect(govRidges).toHaveLength(expectedTongues);
          for (const r of govRidges) {
            expect(r.effectiveAlpha).toBeLessThanOrEqual(0.32 + 1e-5);
          }

          // Non-ivory peak stroke attenuation <= 0.74x
          expect(maxNonIvoryStrokeAlpha(steadyRec)).toBeLessThanOrEqual(maxNonIvoryStrokeAlpha(fullRec) * 0.74 + 1e-4);

          // Resisted fire (non-crit) under reducedStimulus: 0 #FFF6DF, 0 inner core fills, mineral ridges <= 0.24, 1:1 parity
          const resBase = { ...base, isCrit: false, isDisadvantage: true };
          const resFull = createRecorder(minimal);
          const resSteady = createRecorder(minimal);
          const resLive = createRecorder(minimal);
          drawFireStrike(resFull.ctx, { ...resBase, suppressCoreFlare: false }, 0.2, 0.48, 0.95, optsFull);
          drawFireStrike(resSteady.ctx, { ...resBase, suppressCoreFlare: false }, 0.2, 0.48, 0.95, optsStim);
          drawFireStrike(resLive.ctx, { ...resBase, suppressCoreFlare: true }, 0.2, 0.48, 0.95, optsStim);
          expect(resSteady.paints.filter((p) => isWarmIvoryStyle(p.style))).toHaveLength(0);
          expect(resSteady.fills.length, `${label}: resisted comfortFills === fullFills`).toBe(resFull.fills.length);
          expect(resLive.paints).toEqual(resSteady.paints);
        }
      }
    }

    // Plain light neutral fire strike under reducedStimulus: 0 #FFF6DF, mineral inner ridges <= 0.24, 1:1 steady/live parity
    const plainLight = makeEffect('fire', { skillTier: 'light', isHeavy: false, isCrit: false });
    const plFull = createRecorder();
    const plSteady = createRecorder();
    const plLive = createRecorder();
    drawFireStrike(plFull.ctx, { ...plainLight, suppressCoreFlare: true }, 0.15, 0.4, 1, optsFull);
    drawFireStrike(plSteady.ctx, { ...plainLight, suppressCoreFlare: false }, 0.15, 0.4, 1, optsStim);
    drawFireStrike(plLive.ctx, { ...plainLight, suppressCoreFlare: true }, 0.15, 0.4, 1, optsStim);
    expect(plSteady.paints.filter((p) => isWarmIvoryStyle(p.style))).toHaveLength(0);
    expect(plSteady.fills.length).toBe(plFull.fills.length);
    expect(plLive.paints).toEqual(plSteady.paints);
    const plRidges = plSteady.strokes.filter((p) => isHexStyle(p.style, PALETTE.amberPrimary));
    expect(plRidges).toHaveLength(3);
    for (const r of plRidges) {
      expect(r.effectiveAlpha).toBeLessThanOrEqual(0.24);
    }
  });

  it('drawMetalStrike: eliminates #FFF6DF strokes/fills in steady/live reducedStimulus with PALETTE.elMetal damped star fill (<=0.22), 0 curves/0 arcs, comfortFills === fullFills, and 1:1 parity', () => {
    for (const skillTier of ALL_TIERS) {
      const expectedBlades = skillTier === 'ultimate' ? 3 : 2;
      for (const isBackRow of [false, true]) {
        const base = makeEffect('metal', {
          x: isBackRow ? BATTLE_STAGE_SLOTS.foeBackSlots[1]!.x : BATTLE_STAGE_SLOTS.foeFront.x,
          y: isBackRow ? BATTLE_STAGE_SLOTS.foeBackSlots[1]!.y : BATTLE_STAGE_SLOTS.foeFront.y,
          skillTier,
          isHeavy: skillTier !== 'light',
          isCrit: skillTier === 'light',
          isDetonate: skillTier === 'ultimate',
          isBackRow,
        });
        const label = `drawMetalStrike(${skillTier}, backRow=${isBackRow})`;

        const fullRec = createRecorder();
        const steadyRec = createRecorder();
        const liveRec = createRecorder();
        const govRec = createRecorder();
        const rmRec = createRecorder();

        drawMetalStrike(fullRec.ctx, { ...base, suppressCoreFlare: false }, 0.2, 0.48, 0.95, optsFull);
        drawMetalStrike(steadyRec.ctx, { ...base, suppressCoreFlare: false }, 0.2, 0.48, 0.95, optsStim);
        drawMetalStrike(liveRec.ctx, { ...base, suppressCoreFlare: true }, 0.2, 0.48, 0.95, optsStim);
        drawMetalStrike(govRec.ctx, { ...base, suppressCoreFlare: true }, 0.2, 0.48, 0.95, optsFull);
        drawMetalStrike(rmRec.ctx, { ...base, suppressCoreFlare: false }, 0.2, 0.48, 0.95, optsRm);

        // Metal hard invariant: 0 bezierCurveTo, 0 quadraticCurveTo, 0 arc across all modes
        for (const rec of [fullRec, steadyRec, liveRec, govRec, rmRec]) {
          expect(rec.saveDepth(), `${label}: balanced save/restore`).toBe(0);
          expect(rec.beziers(), `${label}: 0 beziers`).toBe(0);
          expect(rec.quadratics(), `${label}: 0 quadratics`).toBe(0);
          expect(rec.arcs(), `${label}: 0 arcs`).toBe(0);
        }

        // Zero #FFF6DF in steady, live, full governor, and reducedMotion (paints & gradients)
        expect(collectWarmIvoryLeaks(steadyRec), `${label}: steady 0 #FFF6DF`).toHaveLength(0);
        expect(collectWarmIvoryLeaks(liveRec), `${label}: live 0 #FFF6DF`).toHaveLength(0);
        expect(collectWarmIvoryLeaks(govRec), `${label}: gov 0 #FFF6DF`).toHaveLength(0);
        expect(collectWarmIvoryLeaks(rmRec), `${label}: rm 0 #FFF6DF`).toHaveLength(0);

        // Exact 1:1 paint & geometry parity between steady and live reducedStimulus
        expect(liveRec.paints, `${label}: steady vs live paints 1:1`).toEqual(steadyRec.paints);
        expect(liveRec.geomOps, `${label}: steady vs live geom 1:1`).toEqual(steadyRec.geomOps);

        // Positive control: full unsuppressed emits #FFF6DF core strokes (+ outer gleams for heavy/ult) and 1 glint fill
        const expectedFullIvoryStrokes = skillTier === 'light' ? expectedBlades : expectedBlades * 2;
        expect(fullRec.strokes.filter((p) => isWarmIvoryStyle(p.style))).toHaveLength(expectedFullIvoryStrokes);
        expect(fullRec.fills.filter((p) => isWarmIvoryStyle(p.style))).toHaveLength(1);

        // Exact comfortFills === fullFills (blades + 1 glint star)
        expect(fullRec.fills.length).toBe(expectedBlades + 1);
        expect(steadyRec.fills.length, `${label}: comfortFills === fullFills`).toBe(fullRec.fills.length);

        // Glint fill in steady/live reducedStimulus is low-alpha PALETTE.elMetal (<= 0.22) and omits stroke-only cross branch
        const calmGlintFill = steadyRec.fills.at(-1)!;
        expect(isHexStyle(calmGlintFill.style, PALETTE.elMetal), `${label}: calm star glint is PALETTE.elMetal`).toBe(
          true,
        );
        expect(calmGlintFill.effectiveAlpha).toBeGreaterThan(0);
        expect(calmGlintFill.effectiveAlpha).toBeLessThanOrEqual(0.22 + 1e-5);
        expect(
          steadyRec.strokes.filter((p) => isHexStyle(p.style, PALETTE.elMetal)),
          `${label}: non-plain reducedStimulus omits extra inner cross stroke`,
        ).toHaveLength(expectedBlades + 1);

        // Full-mode governor suppression keeps 0 glint fill + subtle elMetal inner cross-edge stroke (<= 0.32)
        expect(govRec.fills.length, `${label}: full governor omits star glint fill`).toBe(expectedBlades);
        expect(
          govRec.strokes.filter(
            (p) => isHexStyle(p.style, PALETTE.elMetal) && p.effectiveAlpha > 0 && p.effectiveAlpha <= 0.321,
          ).length,
        ).toBeGreaterThanOrEqual(1);

        // Non-ivory peak stroke attenuation <= 0.74x
        expect(maxNonIvoryStrokeAlpha(steadyRec)).toBeLessThanOrEqual(maxNonIvoryStrokeAlpha(fullRec) * 0.74 + 1e-4);

        // Resisted metal (non-crit) under reducedStimulus: 0 #FFF6DF, 0 glint fill, 1:1 steady/live parity
        const resBase = { ...base, isCrit: false, isDisadvantage: true };
        const resFull = createRecorder();
        const resSteady = createRecorder();
        const resLive = createRecorder();
        drawMetalStrike(resFull.ctx, { ...resBase, suppressCoreFlare: false }, 0.2, 0.48, 0.95, optsFull);
        drawMetalStrike(resSteady.ctx, { ...resBase, suppressCoreFlare: false }, 0.2, 0.48, 0.95, optsStim);
        drawMetalStrike(resLive.ctx, { ...resBase, suppressCoreFlare: true }, 0.2, 0.48, 0.95, optsStim);
        expect(resSteady.paints.filter((p) => isWarmIvoryStyle(p.style))).toHaveLength(0);
        expect(resSteady.fills.length, `${label}: resisted comfortFills === fullFills`).toBe(resFull.fills.length);
        expect(resLive.paints).toEqual(resSteady.paints);
      }
    }

    // Plain light neutral metal strike under reducedStimulus: 0 #FFF6DF, 0 curves, mineral inner cross <= 0.24, 1:1 parity
    const plainLight = makeEffect('metal', { skillTier: 'light', isHeavy: false, isCrit: false });
    const plFull = createRecorder();
    const plSteady = createRecorder();
    const plLive = createRecorder();
    drawMetalStrike(plFull.ctx, { ...plainLight, suppressCoreFlare: true }, 0.15, 0.4, 1, optsFull);
    drawMetalStrike(plSteady.ctx, { ...plainLight, suppressCoreFlare: false }, 0.15, 0.4, 1, optsStim);
    drawMetalStrike(plLive.ctx, { ...plainLight, suppressCoreFlare: true }, 0.15, 0.4, 1, optsStim);
    expect(plSteady.beziers() + plSteady.quadratics() + plSteady.arcs()).toBe(0);
    expect(plSteady.paints.filter((p) => isWarmIvoryStyle(p.style))).toHaveLength(0);
    expect(plSteady.fills.length).toBe(plFull.fills.length);
    expect(plLive.paints).toEqual(plSteady.paints);
    expect(
      plSteady.strokes.filter(
        (p) => isHexStyle(p.style, PALETTE.elMetal) && p.effectiveAlpha > 0 && p.effectiveAlpha <= 0.24,
      ).length,
    ).toBeGreaterThanOrEqual(1);
  });

  it('drawWaterStrike: eliminates #FFF6DF foam strokes in steady/live reducedStimulus with 1:1 parity, comfortFills === fullFills, and full-mode positive control', () => {
    for (const skillTier of ALL_TIERS) {
      for (const isBackRow of [false, true]) {
        for (const minimal of [false, true]) {
          const base = makeEffect('water', {
            x: isBackRow ? BATTLE_STAGE_SLOTS.foeBackSlots[1]!.x : BATTLE_STAGE_SLOTS.foeFront.x,
            y: isBackRow ? BATTLE_STAGE_SLOTS.foeBackSlots[1]!.y : BATTLE_STAGE_SLOTS.foeFront.y,
            skillTier,
            isHeavy: skillTier !== 'light',
            isDetonate: skillTier === 'ultimate',
            isBackRow,
          });
          const label = `drawWaterStrike(${skillTier}, backRow=${isBackRow}, min=${minimal})`;

          const fullRec = createRecorder(minimal);
          const steadyRec = createRecorder(minimal);
          const liveRec = createRecorder(minimal);
          const govRec = createRecorder(minimal);

          drawWaterStrike(fullRec.ctx, { ...base, suppressCoreFlare: false }, 0.2, 0.48, 0.95, optsFull);
          drawWaterStrike(steadyRec.ctx, { ...base, suppressCoreFlare: false }, 0.2, 0.48, 0.95, optsStim);
          drawWaterStrike(liveRec.ctx, { ...base, suppressCoreFlare: true }, 0.2, 0.48, 0.95, optsStim);
          drawWaterStrike(govRec.ctx, { ...base, suppressCoreFlare: true }, 0.2, 0.48, 0.95, optsFull);

          expect(collectWarmIvoryLeaks(steadyRec), `${label}: steady 0 #FFF6DF`).toHaveLength(0);
          expect(collectWarmIvoryLeaks(liveRec), `${label}: live 0 #FFF6DF`).toHaveLength(0);
          expect(collectWarmIvoryLeaks(govRec), `${label}: gov 0 #FFF6DF`).toHaveLength(0);

          expect(liveRec.paints, `${label}: steady vs live paints 1:1`).toEqual(steadyRec.paints);
          expect(liveRec.geomOps, `${label}: steady vs live geom 1:1`).toEqual(steadyRec.geomOps);
          expect(steadyRec.fills.length, `${label}: comfortFills === fullFills`).toBe(fullRec.fills.length);
          expect(maxNonIvoryStrokeAlpha(steadyRec)).toBeLessThanOrEqual(maxNonIvoryStrokeAlpha(fullRec) * 0.74 + 1e-4);

          // Positive control: full unsuppressed emits 1 (light/heavy) or 2 (ultimate) #FFF6DF foam strokes
          expect(fullRec.strokes.filter((p) => isWarmIvoryStyle(p.style))).toHaveLength(
            skillTier === 'ultimate' ? 2 : 1,
          );
        }
      }
    }
  });

  it('drawUltimateSealRing, drawElementResidue, drawAoeSweepEffect, drawWoodStrike, and drawEarthStrike: 0 #FFF6DF and 1:1 steady/live parity (including defensive WARM_IVORY_GLOW color inputs)', () => {
    for (const element of ALL_ELEMENTS) {
      // 1. drawUltimateSealRing with defensive WARM_IVORY_GLOW secondaryColor
      const sealBase = makeEffect(element, {
        skillTier: 'ultimate',
        isHeavy: true,
        isDetonate: true,
        secondaryColor: '#fff6df',
      });
      const sealSteady = createRecorder();
      const sealLive = createRecorder();
      const sealGov = createRecorder();
      const sealRm = createRecorder();
      drawUltimateSealRing(sealSteady.ctx, { ...sealBase, suppressCoreFlare: false }, 0.2, 0.5, 0.9, optsStim);
      drawUltimateSealRing(sealLive.ctx, { ...sealBase, suppressCoreFlare: true }, 0.2, 0.5, 0.9, optsStim);
      drawUltimateSealRing(sealGov.ctx, { ...sealBase, suppressCoreFlare: true }, 0.2, 0.5, 0.9, optsFull);
      drawUltimateSealRing(sealRm.ctx, { ...sealBase, suppressCoreFlare: false }, 0.2, 0.5, 0.9, optsRm);
      expect(collectWarmIvoryLeaks(sealSteady)).toHaveLength(0);
      expect(collectWarmIvoryLeaks(sealLive)).toHaveLength(0);
      expect(collectWarmIvoryLeaks(sealGov)).toHaveLength(0);
      expect(collectWarmIvoryLeaks(sealRm)).toHaveLength(0);
      expect(sealLive.paints).toEqual(sealSteady.paints);

      // 2. drawElementResidue steady vs live parity
      const resBase = makeEffect(element, {
        ageMs: 130,
        durationMs: 440,
        skillTier: 'ultimate',
        isHeavy: true,
        isDetonate: true,
      });
      const resSteady = createRecorder();
      const resLive = createRecorder();
      drawElementResidue(resSteady.ctx, { ...resBase, suppressCoreFlare: false }, optsStim);
      drawElementResidue(resLive.ctx, { ...resBase, suppressCoreFlare: true }, optsStim);
      expect(resSteady.paints.filter((p) => isWarmIvoryStyle(p.style))).toHaveLength(0);
      expect(resLive.paints).toEqual(resSteady.paints);
      expect(resLive.geomOps).toEqual(resSteady.geomOps);

      // 3. drawAoeSweepEffect steady vs live parity
      const aoeBase = makeEffect(element, {
        ageMs: 80,
        durationMs: 320,
        spanX: BATTLE_STAGE_SLOTS.foeBackSlots[1]!.x,
        spanY: BATTLE_STAGE_SLOTS.foeBackSlots[1]!.y,
        skillTier: 'ultimate',
        isHeavy: true,
      });
      const aoeSteady = createRecorder();
      const aoeLive = createRecorder();
      drawAoeSweepEffect(aoeSteady.ctx, { ...aoeBase, suppressCoreFlare: false }, optsStim);
      drawAoeSweepEffect(aoeLive.ctx, { ...aoeBase, suppressCoreFlare: true }, optsStim);
      expect(aoeSteady.paints.filter((p) => isWarmIvoryStyle(p.style))).toHaveLength(0);
      expect(aoeLive.paints).toEqual(aoeSteady.paints);
      expect(aoeLive.geomOps).toEqual(aoeSteady.geomOps);
    }

    // Untyped drawAoeSweepEffect with WARM_IVORY_GLOW color stays 0 #FFF6DF in calm modes AND full-mode suppressCoreFlare
    for (const ivoryLiteral of [WARM_IVORY_GLOW, '#fff6df'] as const) {
      const untypedAoe: ElementalEffectView = {
        ...makeEffect('fire', { ageMs: 80, durationMs: 320 }),
        element: null,
        color: ivoryLiteral,
      };
      const calmRec = createRecorder();
      const fullSuppressedRec = createRecorder();
      const fullUnsuppressedRec = createRecorder();
      drawAoeSweepEffect(calmRec.ctx, { ...untypedAoe, suppressCoreFlare: false }, optsStim);
      drawAoeSweepEffect(fullSuppressedRec.ctx, { ...untypedAoe, suppressCoreFlare: true }, optsFull);
      drawAoeSweepEffect(fullUnsuppressedRec.ctx, { ...untypedAoe, suppressCoreFlare: false }, optsFull);

      expect(calmRec.paints.length).toBeGreaterThan(0);
      expect(calmRec.paints.filter((p) => isWarmIvoryStyle(p.style))).toHaveLength(0);
      expect(calmRec.strokes.some((p) => isHexStyle(p.style, PALETTE.amberPrimary))).toBe(true);

      expect(fullSuppressedRec.paints.length).toBeGreaterThan(0);
      expect(
        fullSuppressedRec.paints.filter((p) => isWarmIvoryStyle(p.style)),
        `untyped drawAoeSweepEffect(${ivoryLiteral}, suppressCoreFlare=true) must filter WARM_IVORY_GLOW`,
      ).toHaveLength(0);
      expect(
        fullSuppressedRec.strokes.some((p) => isHexStyle(p.style, PALETTE.amberPrimary)),
        `untyped drawAoeSweepEffect(${ivoryLiteral}, suppressCoreFlare=true) maps to PALETTE.amberPrimary`,
      ).toBe(true);

      // Positive control: unsuppressed full mode preserves caller color
      expect(fullUnsuppressedRec.strokes.filter((p) => isWarmIvoryStyle(p.style))).toHaveLength(1);
    }

    // Wood & Earth strikes: 0 #FFF6DF and 1:1 steady vs live parity
    for (const [element, fn] of [
      ['wood', drawWoodStrike],
      ['earth', drawEarthStrike],
    ] as const) {
      const base = makeEffect(element, { skillTier: 'ultimate', isHeavy: true, isDetonate: true });
      const sRec = createRecorder();
      const lRec = createRecorder();
      fn(sRec.ctx, { ...base, suppressCoreFlare: false }, 0.2, 0.5, 0.9, optsStim);
      fn(lRec.ctx, { ...base, suppressCoreFlare: true }, 0.2, 0.5, 0.9, optsStim);
      expect(sRec.paints.filter((p) => isWarmIvoryStyle(p.style))).toHaveLength(0);
      expect(lRec.paints).toEqual(sRec.paints);
      expect(lRec.geomOps).toEqual(sRec.geomOps);
    }
  });

  it('OPTS_BOTH (getElementalDrawOptions(true, true)): frozen singleton, 0 #FFF6DF, fill alpha <= 0.25, and 1:1 parity with OPTS_MOTION across all 10 elemental draw entry points', () => {
    expect(optsBoth).toBe(getElementalDrawOptions(true, true));
    expect(Object.isFrozen(optsBoth)).toBe(true);
    expect(optsBoth).toEqual({ reducedMotion: true, reducedStimulus: true });

    const strikeDrawers = {
      metal: drawMetalStrike,
      wood: drawWoodStrike,
      water: drawWaterStrike,
      fire: drawFireStrike,
      earth: drawEarthStrike,
    } as const;

    for (const element of ALL_ELEMENTS) {
      const base = makeEffect(element, {
        ageMs: 120,
        durationMs: 420,
        spanX: BATTLE_STAGE_SLOTS.foeBackSlots[1]!.x,
        spanY: BATTLE_STAGE_SLOTS.foeBackSlots[1]!.y,
        skillTier: 'ultimate',
        isHeavy: true,
        isDetonate: true,
        secondaryColor: WARM_IVORY_GLOW,
      });

      const entryPoints: readonly (readonly [
        string,
        (ctx: CanvasRenderingContext2D, fx: ElementalEffectView, opts: ElementalDrawOptions) => void,
      ])[] = [
        ['drawCastSigil', (ctx, fx, o) => drawCastSigil(ctx, fx, o)],
        ['drawElementProjectile', (ctx, fx, o) => drawElementProjectile(ctx, fx, o)],
        ['strike', (ctx, fx, o) => strikeDrawers[element](ctx, fx, 0.2, 0.5, 0.95, o)],
        ['drawUltimateSealRing', (ctx, fx, o) => drawUltimateSealRing(ctx, fx, 0.2, 0.5, 0.95, o)],
        ['drawElementResidue', (ctx, fx, o) => drawElementResidue(ctx, fx, o)],
        ['drawAoeSweepEffect', (ctx, fx, o) => drawAoeSweepEffect(ctx, fx, o)],
      ];

      for (const [name, drawFn] of entryPoints) {
        const label = `OPTS_BOTH ${name}(${element})`;
        const rmRec = createRecorder();
        const bothSteadyRec = createRecorder();
        const bothLiveRec = createRecorder();

        drawFn(rmRec.ctx, { ...base, suppressCoreFlare: false }, optsRm);
        drawFn(bothSteadyRec.ctx, { ...base, suppressCoreFlare: false }, optsBoth);
        drawFn(bothLiveRec.ctx, { ...base, suppressCoreFlare: true }, optsBoth);

        for (const rec of [rmRec, bothSteadyRec, bothLiveRec]) {
          expect(rec.saveDepth(), `${label}: balanced save/restore`).toBe(0);
          expect(rec.paints.length, `${label}: non-empty draw`).toBeGreaterThan(0);
          expect(collectWarmIvoryLeaks(rec), `${label}: 0 #FFF6DF`).toHaveLength(0);
          for (const fill of rec.fills) {
            expect(fill.effectiveAlpha, `${label}: fill alpha <= 0.25`).toBeLessThanOrEqual(0.25 + 1e-5);
          }
        }

        expect(bothSteadyRec.paints, `${label}: OPTS_BOTH matches OPTS_MOTION paints`).toEqual(rmRec.paints);
        expect(bothSteadyRec.geomOps, `${label}: OPTS_BOTH matches OPTS_MOTION geom`).toEqual(rmRec.geomOps);
        expect(bothLiveRec.paints, `${label}: OPTS_BOTH steady vs live paints`).toEqual(bothSteadyRec.paints);
        expect(bothLiveRec.geomOps, `${label}: OPTS_BOTH steady vs live geom`).toEqual(bothSteadyRec.geomOps);

        if (element === 'metal') {
          expect(bothSteadyRec.beziers(), `${label}: metal 0 beziers`).toBe(0);
          expect(bothSteadyRec.quadratics(), `${label}: metal 0 quads`).toBe(0);
          if (name === 'drawCastSigil' || name === 'strike' || name === 'drawAoeSweepEffect') {
            expect(bothSteadyRec.arcs(), `${label}: metal 0 arcs`).toBe(0);
          }
        }
      }
    }

    // Untyped drawAoeSweepEffect with WARM_IVORY_GLOW under OPTS_BOTH
    const untypedBoth = createRecorder();
    const untypedRm = createRecorder();
    const untypedFx: ElementalEffectView = {
      ...makeEffect('fire', { ageMs: 80, durationMs: 320 }),
      element: null,
      color: WARM_IVORY_GLOW,
    };
    drawAoeSweepEffect(untypedBoth.ctx, untypedFx, optsBoth);
    drawAoeSweepEffect(untypedRm.ctx, untypedFx, optsRm);
    expect(untypedBoth.paints.length).toBeGreaterThan(0);
    expect(untypedBoth.paints.filter((p) => isWarmIvoryStyle(p.style))).toHaveLength(0);
    expect(untypedBoth.paints).toEqual(untypedRm.paints);
  });

  it('end-to-end BattleVfxDirector: 0 #FFF6DF across all 5 elements under steady-state reducedStimulus, 1:1 steady vs live setReducedStimulus(true) parity, comfortFills === fullFills, and no toggle-back ivory pop', () => {
    for (const element of ALL_ELEMENTS) {
      for (const kind of ['crit', 'hit'] as const) {
        const ev = makeEvent(`r30_e2e_${element}_${kind}`, kind, 'advantage', kind === 'crit' ? 92 : 54);
        const trigCtx = {
          sourcePos: BATTLE_STAGE_SLOTS.allyFront,
          targetPos: BATTLE_STAGE_SLOTS.foeFront,
          element,
          skillTier: 'ultimate' as const,
        };

        // 1. Steady-state reducedStimulus world draw across cast / projectile / strike / residue emits strictly 0 #FFF6DF
        const steadyDir = new BattleVfxDirector({ reducedMotion: false, reducedStimulus: true });
        steadyDir.trigger(ev, trigCtx);
        for (const dt of [0, 0.016, 0.08, 0.14, 0.28]) {
          if (dt > 0) steadyDir.update(dt);
          const rec = createRecorder();
          steadyDir.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
          expect(
            collectWarmIvoryLeaks(rec),
            `steady reducedStimulus ${element} ${kind} dt=${dt}: 0 #FFF6DF (paints & gradients)`,
          ).toHaveLength(0);
        }

        // 2. comfortFills === fullFills on crits (dt=0/16/90ms) & heavy/ultimate hits (dt=0/16ms) with full particle pool
        const fullDir = new BattleVfxDirector({ reducedMotion: false, reducedStimulus: false });
        const comfortDir = new BattleVfxDirector({ reducedMotion: false, reducedStimulus: true });
        fullDir.trigger(ev, trigCtx);
        comfortDir.trigger(ev, trigCtx);
        const fillCheckSteps = kind === 'crit' ? [0, 0.016, 0.09] : [0, 0.016];
        for (const dt of fillCheckSteps) {
          if (dt > 0) {
            fullDir.update(dt);
            comfortDir.update(dt);
          }
          const fullRec = createRecorder();
          const comfortRec = createRecorder();
          fullDir.draw(fullRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
          comfortDir.draw(comfortRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
          expect(comfortRec.fills.length, `${element} ${kind} dt=${dt}: comfortFills === fullFills`).toBe(
            fullRec.fills.length,
          );
          expect(collectWarmIvoryLeaks(comfortRec)).toHaveLength(0);
        }

        // 3. Steady-state reducedStimulus vs live setReducedStimulus(true) 1:1 parity across vfxElements stage effects
        const steadyIso = new BattleVfxDirector({
          reducedMotion: false,
          reducedStimulus: true,
          maxParticles: 0,
        });
        const liveIso = new BattleVfxDirector({
          reducedMotion: false,
          reducedStimulus: false,
          maxParticles: 0,
        });
        steadyIso.trigger(ev, trigCtx);
        liveIso.trigger(ev, trigCtx);
        liveIso.setReducedStimulus(true);

        const elemKinds = new Set(['cast_sigil', 'element_projectile', 'strike_arc', 'element_residue']);
        getInternals(steadyIso).stageEffects = getInternals(steadyIso).stageEffects.filter((fx) =>
          elemKinds.has(fx.kind),
        );
        getInternals(liveIso).stageEffects = getInternals(liveIso).stageEffects.filter((fx) =>
          elemKinds.has(fx.kind),
        );

        // Confirm test is non-hollow: steady has suppressCoreFlare === false while live has suppressCoreFlare === true
        expect(
          getInternals(steadyIso).stageEffects.some((fx) => fx.suppressCoreFlare === false),
          `${element} ${kind}: steady has unsuppressed elemental stage effects`,
        ).toBe(true);
        expect(
          getInternals(liveIso).stageEffects.every((fx) => fx.suppressCoreFlare === true),
          `${element} ${kind}: live toggle stamped suppressCoreFlare=true`,
        ).toBe(true);

        for (const dt of [0, 0.04, 0.14]) {
          if (dt > 0) {
            steadyIso.update(dt);
            liveIso.update(dt);
          }
          const sRec = createRecorder();
          const lRec = createRecorder();
          steadyIso.draw(sRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
          liveIso.draw(lRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');

          expect(sRec.paints.length, `${element} ${kind} dt=${dt}: non-empty steady`).toBeGreaterThan(0);
          expect(collectWarmIvoryLeaks(sRec)).toHaveLength(0);
          expect(collectWarmIvoryLeaks(lRec)).toHaveLength(0);
          if (kind === 'crit') {
            expect(lRec.paints, `${element} crit dt=${dt}: 1:1 steady vs live paints`).toEqual(sRec.paints);
            expect(lRec.geomOps, `${element} crit dt=${dt}: 1:1 steady vs live geom`).toEqual(sRec.geomOps);
          } else {
            // Note: on non-crit heavy hit, vfx.ts's drawStrikeArc heavy 4-point star (outside vfxElements.ts)
            // still gates on !suppressFlare, so isolate cast_sigil/element_projectile/element_residue for strict 1:1
            // paints & geomOps parity while still asserting 0 #FFF6DF on the full elemental set above.
            const steadyAll = getInternals(steadyIso).stageEffects;
            const liveAll = getInternals(liveIso).stageEffects;
            const sNoStrike = createRecorder();
            const lNoStrike = createRecorder();
            try {
              getInternals(steadyIso).stageEffects = steadyAll.filter((fx) => fx.kind !== 'strike_arc');
              getInternals(liveIso).stageEffects = liveAll.filter((fx) => fx.kind !== 'strike_arc');
              expect(
                getInternals(steadyIso).stageEffects.length,
                `${element} hit dt=${dt}: non-empty cast/projectile/residue set`,
              ).toBeGreaterThan(0);
              steadyIso.draw(sNoStrike.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
              liveIso.draw(lNoStrike.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
            } finally {
              getInternals(steadyIso).stageEffects = steadyAll;
              getInternals(liveIso).stageEffects = liveAll;
            }
            expect(
              sNoStrike.paints.length,
              `${element} hit dt=${dt}: non-empty cast/proj/residue paints`,
            ).toBeGreaterThan(0);
            expect(
              lNoStrike.paints,
              `${element} hit dt=${dt}: 1:1 steady vs live paints (cast/proj/residue)`,
            ).toEqual(sNoStrike.paints);
            expect(
              lNoStrike.geomOps,
              `${element} hit dt=${dt}: 1:1 steady vs live geom (cast/proj/residue)`,
            ).toEqual(sNoStrike.geomOps);
          }
        }
      }
    }

    // 4. E2E BattleVfxDirector plain light (neutral + light), advantage light, and resisted (disadvantage) hits:
    //    comfortFills === fullFills & 0 #FFF6DF across all 5 elements (guards against drawCastSigil('metal') extra diamond fill)
    for (const element of ALL_ELEMENTS) {
      for (const scenario of [
        { label: 'plain_light', effectiveness: 'neutral' as const, skillTier: 'light' as const },
        { label: 'advantage_light', effectiveness: 'advantage' as const, skillTier: 'light' as const },
        { label: 'resisted_light', effectiveness: 'disadvantage' as const, skillTier: 'light' as const },
      ]) {
        const ev = makeEvent(
          `r30_e2e_${scenario.label}_${element}`,
          'hit',
          scenario.effectiveness,
          scenario.effectiveness === 'disadvantage' ? 18 : 34,
        );
        const trigCtx = {
          sourcePos: BATTLE_STAGE_SLOTS.allyFront,
          targetPos: BATTLE_STAGE_SLOTS.foeFront,
          element,
          skillTier: scenario.skillTier,
        };

        const fullDir = new BattleVfxDirector({ reducedMotion: false, reducedStimulus: false });
        const comfortDir = new BattleVfxDirector({ reducedMotion: false, reducedStimulus: true });
        fullDir.trigger(ev, trigCtx);
        comfortDir.trigger(ev, trigCtx);

        // Note: earth's drawElementProjectile progressively erupts basalt pillars as e(t) grows from 0 while calm
        // freezes e=0.45 (showing the 3rd light pillar = +2 fills during full-mode hitstop); non-projectile fills
        // (cast_sigil / strike_arc / element_residue / resisted_deflect / particles) match 1:1 immediately, and
        // all other 4 elements match 1:1 on the full world draw.
        for (const dt of [0, 0.016]) {
          if (dt > 0) {
            fullDir.update(dt);
            comfortDir.update(dt);
          }
          const fullRec = createRecorder();
          const comfortRec = createRecorder();
          fullDir.draw(fullRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
          comfortDir.draw(comfortRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
          expect(fullRec.fills.length, `${element} ${scenario.label} dt=${dt}: full non-empty fills`).toBeGreaterThan(
            0,
          );
          expect(
            collectWarmIvoryLeaks(comfortRec),
            `${element} ${scenario.label} dt=${dt}: 0 #FFF6DF (paints & gradients)`,
          ).toHaveLength(0);
          if (element !== 'earth') {
            expect(
              comfortRec.fills.length,
              `${element} ${scenario.label} dt=${dt}: comfortFills === fullFills`,
            ).toBe(fullRec.fills.length);
          } else {
            // Non-projectile world fills match 1:1 on earth; full-world delta at dt=0/0.016 is exclusively
            // earth's frozen e=0.45 3rd basalt pillar (+2 fills: outer monolith + inner facet).
            const fullFx = getInternals(fullDir).stageEffects;
            const comfortFx = getInternals(comfortDir).stageEffects;
            const fullNoProj = createRecorder();
            const comfortNoProj = createRecorder();
            try {
              getInternals(fullDir).stageEffects = fullFx.filter((fx) => fx.kind !== 'element_projectile');
              getInternals(comfortDir).stageEffects = comfortFx.filter((fx) => fx.kind !== 'element_projectile');
              fullDir.draw(fullNoProj.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
              comfortDir.draw(comfortNoProj.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
            } finally {
              getInternals(fullDir).stageEffects = fullFx;
              getInternals(comfortDir).stageEffects = comfortFx;
            }
            expect(
              comfortNoProj.fills.length,
              `${element} ${scenario.label} dt=${dt}: non-projectile comfortFills === fullFills`,
            ).toBe(fullNoProj.fills.length);
            expect(
              comfortRec.fills.length - fullRec.fills.length,
              `${element} ${scenario.label} dt=${dt}: earth projectile frozen-pillar delta`,
            ).toBe(2);
          }
        }
      }
    }

    // 5. Toggle-back full -> setReducedStimulus(true) -> setReducedStimulus(false) keeps 0 #FFF6DF (no ivory pop-back)
    for (const element of ['fire', 'water', 'metal'] as const) {
      const dir = new BattleVfxDirector({ reducedMotion: false, reducedStimulus: false });
      dir.trigger(makeEvent(`r30_toggle_back_${element}`, 'crit', 'advantage', 96), {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element,
        skillTier: 'ultimate',
      });
      dir.setReducedStimulus(true);
      dir.setReducedStimulus(false);
      dir.update(0.016);
      const rec = createRecorder();
      dir.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      expect(rec.paints.length).toBeGreaterThan(0);
      expect(
        collectWarmIvoryLeaks(rec),
        `${element} toggle-back must emit 0 #FFF6DF (paints & gradients)`,
      ).toHaveLength(0);
    }
  });

  it('end-to-end BattleVfxDirector (P2-1): resisted_heavy, resisted_ultimate, resisted_default, and disadvantage crit propagate isCrit/isDisadvantage to cast_sigil, emit 0 #FFF6DF in steady & live reducedStimulus (paints & gradients), match 1:1, and preserve comfortFills === fullFills', () => {
    interface P2Scenario {
      readonly label: string;
      readonly kind: BattleEventKind;
      readonly skillTier?: SkillVisualTier;
      readonly expectIsCrit: boolean;
      readonly expectIsDisadvantage: boolean;
      readonly expectedMetalCastFills: number;
      readonly expectCalmMetalDiamondFill: boolean;
    }

    const scenarios: readonly P2Scenario[] = [
      {
        label: 'resisted_heavy',
        kind: 'hit',
        skillTier: 'heavy',
        expectIsCrit: false,
        expectIsDisadvantage: true,
        expectedMetalCastFills: 3, // 3 chevrons, 0 diamond fill (resisted)
        expectCalmMetalDiamondFill: false,
      },
      {
        label: 'resisted_ultimate',
        kind: 'hit',
        skillTier: 'ultimate',
        expectIsCrit: false,
        expectIsDisadvantage: true,
        expectedMetalCastFills: 4, // 4 chevrons, 0 diamond fill (resisted)
        expectCalmMetalDiamondFill: false,
      },
      {
        label: 'resisted_default',
        kind: 'hit',
        skillTier: undefined,
        expectIsCrit: false,
        expectIsDisadvantage: true,
        expectedMetalCastFills: 2, // 2 chevrons, 0 diamond fill (resisted)
        expectCalmMetalDiamondFill: false,
      },
      {
        label: 'disadvantage_crit_light',
        kind: 'crit',
        skillTier: 'light',
        expectIsCrit: true,
        expectIsDisadvantage: true,
        expectedMetalCastFills: 3, // 2 chevrons + 1 damped elMetal diamond fill (crit overrides resisted)
        expectCalmMetalDiamondFill: true,
      },
      {
        label: 'disadvantage_crit_heavy',
        kind: 'crit',
        skillTier: 'heavy',
        expectIsCrit: true,
        expectIsDisadvantage: true,
        expectedMetalCastFills: 4, // 3 chevrons + 1 damped elMetal diamond fill
        expectCalmMetalDiamondFill: true,
      },
      {
        label: 'disadvantage_crit_ultimate',
        kind: 'crit',
        skillTier: 'ultimate',
        expectIsCrit: true,
        expectIsDisadvantage: true,
        expectedMetalCastFills: 5, // 4 chevrons + 1 damped elMetal diamond fill
        expectCalmMetalDiamondFill: true,
      },
      {
        label: 'disadvantage_crit_default',
        kind: 'crit',
        skillTier: undefined,
        expectIsCrit: true,
        expectIsDisadvantage: true,
        expectedMetalCastFills: 3, // 2 chevrons + 1 damped elMetal diamond fill
        expectCalmMetalDiamondFill: true,
      },
    ];

    const elemKinds = new Set(['cast_sigil', 'element_projectile', 'strike_arc', 'element_residue']);

    for (const element of ALL_ELEMENTS) {
      for (const sc of scenarios) {
        const tag = `${element}/${sc.label}`;
        const ev = makeEvent(
          `r30_p2_${element}_${sc.label}`,
          sc.kind,
          'disadvantage',
          sc.kind === 'crit' ? 76 : 24,
        );
        const trigCtx = {
          sourcePos: BATTLE_STAGE_SLOTS.allyFront,
          targetPos: BATTLE_STAGE_SLOTS.foeFront,
          element,
          ...(sc.skillTier !== undefined ? { skillTier: sc.skillTier } : {}),
        };

        // 1. Metadata propagation proof from real BattleVfxDirector (vfx.ts -> cast_sigil / projectile / strike / residue)
        const fullDir = new BattleVfxDirector({ reducedMotion: false, reducedStimulus: false });
        const steadyDir = new BattleVfxDirector({ reducedMotion: false, reducedStimulus: true });
        const liveDir = new BattleVfxDirector({ reducedMotion: false, reducedStimulus: false });
        fullDir.trigger(ev, trigCtx);
        steadyDir.trigger(ev, trigCtx);
        liveDir.trigger(ev, trigCtx);
        liveDir.setReducedStimulus(true);

        for (const [modeLabel, dir] of [
          ['full', fullDir],
          ['steady', steadyDir],
          ['live', liveDir],
        ] as const) {
          const effects = getInternals(dir).stageEffects;
          const castSigil = effects.find((fx) => fx.kind === 'cast_sigil');
          expect(castSigil, `${tag} [${modeLabel}]: spawns cast_sigil`).toBeDefined();
          expect(castSigil?.isDisadvantage === true, `${tag} [${modeLabel}]: cast_sigil.isDisadvantage`).toBe(
            sc.expectIsDisadvantage,
          );
          expect(castSigil?.isCrit === true, `${tag} [${modeLabel}]: cast_sigil.isCrit`).toBe(sc.expectIsCrit);
          expect(castSigil?.skillTier, `${tag} [${modeLabel}]: cast_sigil.skillTier`).toBe(sc.skillTier);

          const projectile = effects.find((fx) => fx.kind === 'element_projectile');
          expect(projectile, `${tag} [${modeLabel}]: spawns element_projectile`).toBeDefined();
          expect(projectile?.isDisadvantage === true, `${tag} [${modeLabel}]: projectile.isDisadvantage`).toBe(
            sc.expectIsDisadvantage,
          );
          expect(projectile?.isCrit === true, `${tag} [${modeLabel}]: projectile.isCrit`).toBe(sc.expectIsCrit);

          const strike = effects.find((fx) => fx.kind === 'strike_arc');
          expect(strike, `${tag} [${modeLabel}]: spawns strike_arc`).toBeDefined();
          expect(strike?.isDisadvantage === true, `${tag} [${modeLabel}]: strike_arc.isDisadvantage`).toBe(
            sc.expectIsDisadvantage,
          );
          expect(strike?.isCrit === true, `${tag} [${modeLabel}]: strike_arc.isCrit`).toBe(sc.expectIsCrit);

          const residue = effects.find((fx) => fx.kind === 'element_residue');
          expect(residue, `${tag} [${modeLabel}]: spawns element_residue`).toBeDefined();
          expect(residue?.isDisadvantage === true, `${tag} [${modeLabel}]: residue.isDisadvantage`).toBe(
            sc.expectIsDisadvantage,
          );
          expect(residue?.isCrit === true, `${tag} [${modeLabel}]: residue.isCrit`).toBe(sc.expectIsCrit);
        }

        // 2. Isolated cast_sigil exact fill parity & metal mineral diamond contract through real BattleVfxDirector
        {
          const fullCastRec = createRecorder();
          const steadyCastRec = createRecorder();
          const liveCastRec = createRecorder();
          const fullCastIso = new BattleVfxDirector({
            reducedMotion: false,
            reducedStimulus: false,
            maxParticles: 0,
          });
          const steadyCastIso = new BattleVfxDirector({
            reducedMotion: false,
            reducedStimulus: true,
            maxParticles: 0,
          });
          const liveCastIso = new BattleVfxDirector({
            reducedMotion: false,
            reducedStimulus: false,
            maxParticles: 0,
          });
          fullCastIso.trigger(ev, trigCtx);
          steadyCastIso.trigger(ev, trigCtx);
          liveCastIso.trigger(ev, trigCtx);
          liveCastIso.setReducedStimulus(true);
          getInternals(fullCastIso).stageEffects = getInternals(fullCastIso).stageEffects.filter(
            (fx) => fx.kind === 'cast_sigil',
          );
          getInternals(steadyCastIso).stageEffects = getInternals(steadyCastIso).stageEffects.filter(
            (fx) => fx.kind === 'cast_sigil',
          );
          getInternals(liveCastIso).stageEffects = getInternals(liveCastIso).stageEffects.filter(
            (fx) => fx.kind === 'cast_sigil',
          );
          fullCastIso.draw(fullCastRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
          steadyCastIso.draw(steadyCastRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
          liveCastIso.draw(liveCastRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');

          expect(steadyCastRec.fills.length, `${tag}: cast_sigil comfortFills === fullFills`).toBe(
            fullCastRec.fills.length,
          );
          expect(collectWarmIvoryLeaks(steadyCastRec), `${tag}: cast_sigil steady 0 #FFF6DF`).toHaveLength(0);
          expect(collectWarmIvoryLeaks(liveCastRec), `${tag}: cast_sigil live 0 #FFF6DF`).toHaveLength(0);
          expect(liveCastRec.paints, `${tag}: cast_sigil steady vs live paints 1:1`).toEqual(steadyCastRec.paints);
          expect(liveCastRec.geomOps, `${tag}: cast_sigil steady vs live geom 1:1`).toEqual(steadyCastRec.geomOps);

          if (element === 'metal') {
            expect(fullCastRec.fills.length, `${tag}: metal cast_sigil exact full fill count`).toBe(
              sc.expectedMetalCastFills,
            );
            expect(steadyCastRec.fills.length, `${tag}: metal cast_sigil exact steady fill count`).toBe(
              sc.expectedMetalCastFills,
            );
            if (sc.expectCalmMetalDiamondFill) {
              const diamondFill = steadyCastRec.fills.at(-1)!;
              expect(isHexStyle(diamondFill.style, PALETTE.elMetal), `${tag}: damped elMetal diamond fill`).toBe(true);
              expect(diamondFill.effectiveAlpha).toBeGreaterThan(0);
              expect(diamondFill.effectiveAlpha).toBeLessThanOrEqual(0.16 + 1e-5);
              expect(
                fullCastRec.fills.filter((p) => isWarmIvoryStyle(p.style)),
                `${tag}: positive control full metal disadvantage crit emits #FFF6DF diamond fill`,
              ).toHaveLength(1);
            } else {
              expect(
                fullCastRec.fills.filter((p) => isWarmIvoryStyle(p.style)),
                `${tag}: full metal resisted omits #FFF6DF diamond fill`,
              ).toHaveLength(0);
            }
          }
        }

        // 3. Full-world comfortFills === fullFills & 0 #FFF6DF (paints + gradients) across steady & live reducedStimulus
        for (const dt of [0, 0.016]) {
          if (dt > 0) {
            fullDir.update(dt);
            steadyDir.update(dt);
            liveDir.update(dt);
          }
          const fullRec = createRecorder();
          const steadyRec = createRecorder();
          const liveRec = createRecorder();
          fullDir.draw(fullRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
          steadyDir.draw(steadyRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
          liveDir.draw(liveRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');

          expect(fullRec.fills.length, `${tag} dt=${dt}: full non-empty fills`).toBeGreaterThan(0);
          expect(collectWarmIvoryLeaks(steadyRec), `${tag} dt=${dt}: steady 0 #FFF6DF`).toHaveLength(0);
          expect(collectWarmIvoryLeaks(liveRec), `${tag} dt=${dt}: live 0 #FFF6DF`).toHaveLength(0);

          if (sc.kind === 'crit') {
            // Positive control: full disadvantage crit genuinely emits #FFF6DF via radial impact_flash gradient
            expect(
              fullRec.gradientStops.some((stop) => isWarmIvoryStyle(stop.color)),
              `${tag} dt=${dt}: full disadvantage crit radial gradient emits #FFF6DF control stop`,
            ).toBe(true);
          }

          if (element !== 'earth' || sc.skillTier === 'ultimate') {
            expect(steadyRec.fills.length, `${tag} dt=${dt}: steady comfortFills === fullFills`).toBe(
              fullRec.fills.length,
            );
            expect(liveRec.fills.length, `${tag} dt=${dt}: live comfortFills === fullFills`).toBe(
              fullRec.fills.length,
            );
          } else {
            // Earth non-ultimate projectiles can erupt an extra basalt pillar under calm's frozen e=0.45 during hitstop;
            // verify non-projectile world fills (cast_sigil + strike_arc + residue + impact_flash + deflect + particles)
            // match 1:1 strictly.
            const fullFx = getInternals(fullDir).stageEffects;
            const steadyFx = getInternals(steadyDir).stageEffects;
            const liveFx = getInternals(liveDir).stageEffects;
            const fullNoProj = createRecorder();
            const steadyNoProj = createRecorder();
            const liveNoProj = createRecorder();
            try {
              getInternals(fullDir).stageEffects = fullFx.filter((fx) => fx.kind !== 'element_projectile');
              getInternals(steadyDir).stageEffects = steadyFx.filter((fx) => fx.kind !== 'element_projectile');
              getInternals(liveDir).stageEffects = liveFx.filter((fx) => fx.kind !== 'element_projectile');
              fullDir.draw(fullNoProj.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
              steadyDir.draw(steadyNoProj.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
              liveDir.draw(liveNoProj.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
            } finally {
              getInternals(fullDir).stageEffects = fullFx;
              getInternals(steadyDir).stageEffects = steadyFx;
              getInternals(liveDir).stageEffects = liveFx;
            }
            expect(
              steadyNoProj.fills.length,
              `${tag} dt=${dt}: earth non-projectile steady comfortFills === fullFills`,
            ).toBe(fullNoProj.fills.length);
            expect(
              liveNoProj.fills.length,
              `${tag} dt=${dt}: earth non-projectile live comfortFills === fullFills`,
            ).toBe(fullNoProj.fills.length);
            expect(
              [0, 2],
              `${tag} dt=${dt}: earth full-world delta bounded strictly to frozen basalt pillar (0 or +2)`,
            ).toContain(steadyRec.fills.length - fullRec.fills.length);
            expect(
              liveRec.fills.length,
              `${tag} dt=${dt}: earth live vs steady full-world fill parity`,
            ).toBe(steadyRec.fills.length);
          }
        }

        // 4. Isolated elemental stage effects (cast_sigil, element_projectile, strike_arc, element_residue):
        //    1:1 steady vs live reducedStimulus paints & geomOps parity across the full timeline
        const steadyIso = new BattleVfxDirector({
          reducedMotion: false,
          reducedStimulus: true,
          maxParticles: 0,
        });
        const liveIso = new BattleVfxDirector({
          reducedMotion: false,
          reducedStimulus: false,
          maxParticles: 0,
        });
        steadyIso.trigger(ev, trigCtx);
        liveIso.trigger(ev, trigCtx);
        liveIso.setReducedStimulus(true);

        getInternals(steadyIso).stageEffects = getInternals(steadyIso).stageEffects.filter((fx) =>
          elemKinds.has(fx.kind),
        );
        getInternals(liveIso).stageEffects = getInternals(liveIso).stageEffects.filter((fx) =>
          elemKinds.has(fx.kind),
        );

        if (sc.kind === 'crit') {
          expect(
            getInternals(steadyIso).stageEffects.some((fx) => fx.suppressCoreFlare === false),
            `${tag}: steady disadvantage crit has unsuppressed stage effects`,
          ).toBe(true);
          expect(
            getInternals(liveIso).stageEffects.every((fx) => fx.suppressCoreFlare === true),
            `${tag}: live toggle stamps suppressCoreFlare=true`,
          ).toBe(true);
        }

        for (const dt of [0, 0.04, 0.14]) {
          if (dt > 0) {
            steadyIso.update(dt);
            liveIso.update(dt);
          }
          const sRec = createRecorder();
          const lRec = createRecorder();
          steadyIso.draw(sRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
          liveIso.draw(lRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
          expect(sRec.paints.length, `${tag} iso dt=${dt}: non-empty draw`).toBeGreaterThan(0);
          expect(collectWarmIvoryLeaks(sRec), `${tag} iso dt=${dt}: steady 0 #FFF6DF`).toHaveLength(0);
          expect(collectWarmIvoryLeaks(lRec), `${tag} iso dt=${dt}: live 0 #FFF6DF`).toHaveLength(0);
          expect(lRec.paints, `${tag} iso dt=${dt}: 1:1 steady vs live paints`).toEqual(sRec.paints);
          expect(lRec.geomOps, `${tag} iso dt=${dt}: 1:1 steady vs live geom`).toEqual(sRec.geomOps);
        }
      }
    }
  });

  it('TrackedGradient CanvasGradient color-stop inspection: catches #FFF6DF in full-mode radial impact_flash gradients while proving 0 #FFF6DF stops across steady/live/toggle-back reducedStimulus (world + overlay + AoE)', () => {
    // 1. Self-check: TrackedGradient intercepts both createLinearGradient & createRadialGradient addColorStop calls
    {
      const probe = createRecorder();
      const lin = probe.ctx.createLinearGradient(0, 0, 10, 10);
      lin.addColorStop(0, WARM_IVORY_GLOW);
      lin.addColorStop(1, PALETTE.amberPrimary);
      probe.ctx.fillStyle = lin;
      probe.ctx.fill();

      const rad = probe.ctx.createRadialGradient(0, 0, 1, 0, 0, 10);
      rad.addColorStop(0, 'rgba(255, 246, 223, 0.78)');
      rad.addColorStop(1, 'rgba(218, 128, 42, 0)');
      probe.ctx.strokeStyle = rad;
      probe.ctx.stroke();

      expect(probe.gradients).toHaveLength(2);
      expect(probe.gradientStops).toHaveLength(4);
      expect(probe.fills[0]?.gradientStops).toEqual([
        { offset: 0, color: WARM_IVORY_GLOW },
        { offset: 1, color: PALETTE.amberPrimary },
      ]);
      expect(probe.strokes[0]?.gradientStops).toEqual([
        { offset: 0, color: 'rgba(255, 246, 223, 0.78)' },
        { offset: 1, color: 'rgba(218, 128, 42, 0)' },
      ]);
      expect(collectWarmIvoryLeaks(probe).length).toBeGreaterThanOrEqual(4);
    }

    // 2. End-to-end BattleVfxDirector gradient audit across all 5 elements, single-target + AoE, world + overlay
    for (const element of ALL_ELEMENTS) {
      for (const isAoe of [false, true]) {
        const ev = makeEvent(
          `r30_grad_${element}_${isAoe ? 'aoe' : 'single'}`,
          'crit',
          'advantage',
          98,
        );
        const trigCtx = {
          sourcePos: BATTLE_STAGE_SLOTS.allyFront,
          targetPos: BATTLE_STAGE_SLOTS.foeFront,
          element,
          skillTier: 'ultimate' as const,
          ...(isAoe
            ? { aoeTargetCount: 2, aoeSpanPos: BATTLE_STAGE_SLOTS.foeBackSlots[0] }
            : {}),
        };
        const label = `TrackedGradient(${element}, aoe=${isAoe})`;

        const fullDir = new BattleVfxDirector({ reducedMotion: false, reducedStimulus: false });
        const steadyDir = new BattleVfxDirector({ reducedMotion: false, reducedStimulus: true });
        const liveDir = new BattleVfxDirector({ reducedMotion: false, reducedStimulus: false });
        const toggleBackDir = new BattleVfxDirector({ reducedMotion: false, reducedStimulus: false });

        fullDir.trigger(ev, trigCtx);
        steadyDir.trigger(ev, trigCtx);
        liveDir.trigger(ev, trigCtx);
        liveDir.setReducedStimulus(true);
        toggleBackDir.trigger(ev, trigCtx);
        toggleBackDir.setReducedStimulus(true);
        toggleBackDir.setReducedStimulus(false);

        // Positive control on full mode: radial impact_flash gradient is created with a #FFF6DF stop and painted
        // (also verify WeakMap-cached gradient reuse on a second frame still exposes its #FFF6DF stop via fillStyle)
        const fullWorld = createRecorder();
        fullDir.draw(fullWorld.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
        const firstFrameGradCount = fullWorld.gradients.length;
        const firstFrameIvoryGradFills = fullWorld.fills.filter((f) =>
          f.gradientStops.some((stop) => isWarmIvoryStyle(stop.color)),
        ).length;
        expect(
          fullWorld.gradients.some((g) => g.kind === 'radial'),
          `${label}: full mode creates radial impact_flash gradient`,
        ).toBe(true);
        expect(
          fullWorld.gradientStops.some((stop) => isWarmIvoryStyle(stop.color)),
          `${label}: full mode radial gradient stop contains #FFF6DF`,
        ).toBe(true);
        expect(
          firstFrameIvoryGradFills,
          `${label}: full mode paints fill with #FFF6DF gradient stop`,
        ).toBeGreaterThanOrEqual(1);

        fullDir.update(0.016);
        fullDir.draw(fullWorld.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
        const secondFrameIvoryGradFills = fullWorld.fills.filter((f) =>
          f.gradientStops.some((stop) => isWarmIvoryStyle(stop.color)),
        ).length;
        expect(
          fullWorld.gradients.length,
          `${label}: full mode reuses WeakMap-cached gradient on second frame`,
        ).toBe(firstFrameGradCount);
        expect(
          secondFrameIvoryGradFills,
          `${label}: TrackedGradient still records #FFF6DF stops on cached gradient fill`,
        ).toBeGreaterThan(firstFrameIvoryGradFills);

        // Steady reducedStimulus, live setReducedStimulus(true), and toggle-back across world + overlay + timeline:
        // strictly ZERO #FFF6DF in paints OR gradient color stops!
        for (const dt of [0, 0.016, 0.08, 0.16]) {
          if (dt > 0) {
            steadyDir.update(dt);
            liveDir.update(dt);
            toggleBackDir.update(dt);
          }
          for (const pass of ['world', 'overlay'] as const) {
            for (const [modeLabel, dir] of [
              ['steady', steadyDir],
              ['live', liveDir],
              ['toggleBack', toggleBackDir],
            ] as const) {
              const rec = createRecorder();
              dir.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height, pass);
              expect(
                collectWarmIvoryLeaks(rec),
                `${label} [${modeLabel}/${pass}] dt=${dt}: 0 #FFF6DF in paints or CanvasGradients`,
              ).toHaveLength(0);
              expect(
                rec.gradientStops.filter((stop) => isWarmIvoryStyle(stop.color)),
                `${label} [${modeLabel}/${pass}] dt=${dt}: 0 #FFF6DF gradient stops`,
              ).toHaveLength(0);
            }
          }
        }

        // 3. Same-ctx mid-flight toggle: draw frame 0 in full mode (populating WeakMap gradient cache on sharedRec.ctx),
        //    then call setReducedStimulus(true) and draw onto the EXACT SAME ctx — must emit 0 #FFF6DF in new paints/stops
        const midFlightDir = new BattleVfxDirector({ reducedMotion: false, reducedStimulus: false });
        midFlightDir.trigger(ev, trigCtx);
        const sharedRec = createRecorder();
        midFlightDir.draw(sharedRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
        expect(
          sharedRec.gradientStops.some((stop) => isWarmIvoryStyle(stop.color)),
          `${label} mid-flight pre-toggle caches #FFF6DF radial gradient on shared ctx`,
        ).toBe(true);
        const paintsBeforeToggle = sharedRec.paints.length;
        const stopsBeforeToggle = sharedRec.gradientStops.length;

        midFlightDir.setReducedStimulus(true);
        midFlightDir.update(0.016);
        midFlightDir.draw(sharedRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
        midFlightDir.draw(sharedRec.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
        const postTogglePaints = sharedRec.paints.slice(paintsBeforeToggle);
        const postToggleStops = sharedRec.gradientStops.slice(stopsBeforeToggle);
        expect(postTogglePaints.length, `${label} mid-flight post-toggle non-empty draw`).toBeGreaterThan(0);
        expect(
          postTogglePaints.filter(
            (p) =>
              isWarmIvoryStyle(p.style) || p.gradientStops.some((stop) => isWarmIvoryStyle(stop.color)),
          ),
          `${label} mid-flight post-toggle on shared ctx emits 0 #FFF6DF paints or cached gradient fills`,
        ).toHaveLength(0);
        expect(
          postToggleStops.filter((stop) => isWarmIvoryStyle(stop.color)),
          `${label} mid-flight post-toggle on shared ctx adds 0 #FFF6DF gradient stops`,
        ).toHaveLength(0);
      }
    }
  });
});
