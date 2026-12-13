import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { BATTLE_STAGE_SLOTS } from '../src/render/coords';
import { ELEMENT_COLORS, PALETTE } from '../src/render/palette';
import {
  drawElementProjectile,
  getElementalDrawOptions,
  type ElementalDrawOptions,
  type ElementalEffectView,
} from '../src/render/vfxElements';

interface WoodProjRecorder {
  readonly ctx: CanvasRenderingContext2D;
  readonly lineWidths: number[];
  readonly nonFinite: string[];
  readonly quadratics: () => number;
  readonly saveDepth: () => number;
  readonly minSaveDepth: () => number;
}

const ALL_TIERS = ['light', 'heavy', 'ultimate'] as const;

const OPTS_NORM: ElementalDrawOptions = getElementalDrawOptions(false, false);
const OPTS_STIM: ElementalDrawOptions = getElementalDrawOptions(false, true);
const OPTS_RM: ElementalDrawOptions = getElementalDrawOptions(true, false);
const OPTS_BOTH: ElementalDrawOptions = getElementalDrawOptions(true, true);

function createWoodProjRecorder(minimal = false): WoodProjRecorder {
  const lineWidths: number[] = [];
  const nonFinite: string[] = [];

  let depth = 0;
  let minDepth = 0;
  let quadCount = 0;

  let fillStyle: string = PALETTE.inkDeep;
  let strokeStyle: string = PALETTE.inkDeep;
  let globalAlpha = 1;
  let lineWidth = 1;
  let lineCap = 'butt';
  let lineJoin = 'miter';

  const stack: Array<{
    fillStyle: string;
    strokeStyle: string;
    globalAlpha: number;
    lineWidth: number;
    lineCap: string;
    lineJoin: string;
  }> = [];

  const checkFinite = (label: string, vals: readonly number[]): void => {
    for (let i = 0; i < vals.length; i += 1) {
      if (!Number.isFinite(vals[i])) {
        nonFinite.push(`${label}[${i}]=${String(vals[i])}`);
      }
    }
  };

  const ctxObj: Record<string, unknown> = {
    get fillStyle(): string {
      return fillStyle;
    },
    set fillStyle(v: unknown) {
      fillStyle = typeof v === 'string' ? v : '[gradient]';
    },
    get strokeStyle(): string {
      return strokeStyle;
    },
    set strokeStyle(v: unknown) {
      strokeStyle = typeof v === 'string' ? v : '[gradient]';
    },
    get globalAlpha(): number {
      return globalAlpha;
    },
    set globalAlpha(v: number) {
      checkFinite('globalAlpha', [v]);
      globalAlpha = v;
    },
    get lineWidth(): number {
      return lineWidth;
    },
    set lineWidth(v: number) {
      checkFinite('lineWidth', [v]);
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
    miterLimit: 10,
    lineDashOffset: 0,
    globalCompositeOperation: 'source-over',
    save() {
      depth += 1;
      stack.push({ fillStyle, strokeStyle, globalAlpha, lineWidth, lineCap, lineJoin });
    },
    restore() {
      depth -= 1;
      if (depth < minDepth) minDepth = depth;
      const prev = stack.pop();
      if (prev) {
        fillStyle = prev.fillStyle;
        strokeStyle = prev.strokeStyle;
        globalAlpha = prev.globalAlpha;
        lineWidth = prev.lineWidth;
        lineCap = prev.lineCap;
        lineJoin = prev.lineJoin;
      }
    },
    translate(tx: number, ty: number) {
      checkFinite('translate', [tx, ty]);
    },
    scale(sx: number, sy: number) {
      checkFinite('scale', [sx, sy]);
    },
    rotate(ang: number) {
      checkFinite('rotate', [ang]);
    },
    beginPath() {},
    closePath() {},
    moveTo(x: number, y: number) {
      checkFinite('moveTo', [x, y]);
    },
    lineTo(x: number, y: number) {
      checkFinite('lineTo', [x, y]);
    },
    arc(x: number, y: number, r: number, sa: number, ea: number) {
      checkFinite('arc', [x, y, r, sa, ea]);
    },
    rect(x: number, y: number, w: number, h: number) {
      checkFinite('rect', [x, y, w, h]);
    },
    setLineDash() {},
    stroke() {
      lineWidths.push(lineWidth);
    },
    fill() {},
  };

  if (!minimal) {
    ctxObj.quadraticCurveTo = (cpx: number, cpy: number, x: number, y: number) => {
      checkFinite('quadraticCurveTo', [cpx, cpy, x, y]);
      quadCount += 1;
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
    };
  }

  return {
    ctx: ctxObj as unknown as CanvasRenderingContext2D,
    lineWidths,
    nonFinite,
    quadratics: () => quadCount,
    saveDepth: () => depth,
    minSaveDepth: () => minDepth,
  };
}

function assertClean(rec: WoodProjRecorder, label: string): void {
  expect(rec.nonFinite, `${label}: zero non-finite coordinates/widths`).toEqual([]);
  expect(rec.saveDepth(), `${label}: balanced ctx.save/restore`).toBe(0);
  expect(rec.minSaveDepth(), `${label}: never over-restores`).toBeGreaterThanOrEqual(0);
}

function makeWoodProjectileEffect(
  overrides: Partial<ElementalEffectView> = {},
): ElementalEffectView {
  return {
    ageMs: 20,
    durationMs: 200,
    x: BATTLE_STAGE_SLOTS.foeFront.x,
    y: BATTLE_STAGE_SLOTS.foeFront.y,
    sourceX: BATTLE_STAGE_SLOTS.allyFront.x,
    sourceY: BATTLE_STAGE_SLOTS.allyFront.y,
    color: ELEMENT_COLORS.wood,
    secondaryColor: PALETTE.amberBright,
    angle: 0,
    scale: 1.05,
    seedPhase: 0.35,
    isHeavy: false,
    element: 'wood',
    skillTier: 'light',
    isDetonate: false,
    isBackRow: false,
    isCrit: false,
    isDisadvantage: false,
    ...overrides,
  };
}

describe('R45-5 [P1] — wood projectile geomT calm lineWidth freeze (straight & arc)', () => {
  it('freezes all wood projectile lineWidths (straight & arc inputs) across active lifecycle under reducedStimulus & reducedMotion and cleanly culls t=0.85 fade tail', () => {
    const calmModes = [
      { label: 'reducedStimulus', opts: OPTS_STIM },
      { label: 'reducedMotion', opts: OPTS_RM },
      { label: 'both', opts: OPTS_BOTH },
    ] as const;

    const trajectories = [
      {
        label: 'straight-front',
        arcCurvature: 0,
        sourceX: BATTLE_STAGE_SLOTS.allyFront.x,
        sourceY: BATTLE_STAGE_SLOTS.allyFront.y,
        x: BATTLE_STAGE_SLOTS.foeFront.x,
        y: BATTLE_STAGE_SLOTS.foeFront.y,
        isBackRow: false,
      },
      {
        label: 'arc-pos-front',
        arcCurvature: 42,
        sourceX: BATTLE_STAGE_SLOTS.allyFront.x,
        sourceY: BATTLE_STAGE_SLOTS.allyFront.y,
        x: BATTLE_STAGE_SLOTS.foeFront.x,
        y: BATTLE_STAGE_SLOTS.foeFront.y,
        isBackRow: false,
      },
      {
        label: 'arc-neg-backrow',
        arcCurvature: -36,
        sourceX: BATTLE_STAGE_SLOTS.allyBackSlots[0].x,
        sourceY: BATTLE_STAGE_SLOTS.allyBackSlots[0].y,
        x: BATTLE_STAGE_SLOTS.foeBackSlots[1].x,
        y: BATTLE_STAGE_SLOTS.foeBackSlots[1].y,
        isBackRow: true,
      },
    ] as const;

    // Active non-culled projectile lifecycle: t = 0.10..0.80 (alpha > 0.01)
    const activeFracs = [0.1, 0.45, 0.65, 0.75, 0.8] as const;
    const durationMs = 200;

    for (const traj of trajectories) {
      for (const tier of ALL_TIERS) {
        for (const mode of calmModes) {
          const baseline = createWoodProjRecorder(false);
          drawElementProjectile(
            baseline.ctx,
            makeWoodProjectileEffect({
              ageMs: durationMs * activeFracs[0],
              durationMs,
              sourceX: traj.sourceX,
              sourceY: traj.sourceY,
              x: traj.x,
              y: traj.y,
              isBackRow: traj.isBackRow,
              arcCurvature: traj.arcCurvature,
              skillTier: tier,
              isHeavy: tier !== 'light',
              isDetonate: tier === 'ultimate',
            }),
            mode.opts,
          );
          assertClean(baseline, `wood ${traj.label} ${tier} ${mode.label} t=0.10`);
          expect(
            baseline.lineWidths.length,
            `wood ${traj.label} ${tier} ${mode.label} draws strokes at t=0.10`,
          ).toBeGreaterThan(0);

          for (const frac of activeFracs.slice(1)) {
            const rec = createWoodProjRecorder(false);
            drawElementProjectile(
              rec.ctx,
              makeWoodProjectileEffect({
                ageMs: durationMs * frac,
                durationMs,
                sourceX: traj.sourceX,
                sourceY: traj.sourceY,
                x: traj.x,
                y: traj.y,
                isBackRow: traj.isBackRow,
                arcCurvature: traj.arcCurvature,
                skillTier: tier,
                isHeavy: tier !== 'light',
                isDetonate: tier === 'ultimate',
              }),
              mode.opts,
            );
            assertClean(rec, `wood ${traj.label} ${tier} ${mode.label} t=${frac}`);
            expect(
              rec.lineWidths,
              `wood ${traj.label} ${tier} ${mode.label}: lineWidth must stay 100% frozen between t=0.10 and t=${frac}`,
            ).toEqual(baseline.lineWidths);
          }

          // Deep fade tail t=0.85: alpha = 0.78 * (1 - easeOutCubic(0.70/0.85)) = 0.00429 <= 0.01 -> cleanly culls
          const tailRec = createWoodProjRecorder(false);
          drawElementProjectile(
            tailRec.ctx,
            makeWoodProjectileEffect({
              ageMs: durationMs * 0.85,
              durationMs,
              sourceX: traj.sourceX,
              sourceY: traj.sourceY,
              x: traj.x,
              y: traj.y,
              isBackRow: traj.isBackRow,
              arcCurvature: traj.arcCurvature,
              skillTier: tier,
              isHeavy: tier !== 'light',
              isDetonate: tier === 'ultimate',
            }),
            mode.opts,
          );
          assertClean(tailRec, `wood ${traj.label} ${tier} ${mode.label} t=0.85`);
          expect(tailRec.lineWidths.length).toBe(0);
        }

        // Minimal Canvas2D fallback (lacking quadraticCurveTo/bezierCurveTo) stays equally frozen
        const minEarly = createWoodProjRecorder(true);
        const minLate = createWoodProjRecorder(true);
        drawElementProjectile(
          minEarly.ctx,
          makeWoodProjectileEffect({
            ageMs: durationMs * 0.1,
            durationMs,
            sourceX: traj.sourceX,
            sourceY: traj.sourceY,
            x: traj.x,
            y: traj.y,
            isBackRow: traj.isBackRow,
            arcCurvature: traj.arcCurvature,
            skillTier: tier,
            isHeavy: tier !== 'light',
            isDetonate: tier === 'ultimate',
          }),
          OPTS_STIM,
        );
        drawElementProjectile(
          minLate.ctx,
          makeWoodProjectileEffect({
            ageMs: durationMs * 0.8,
            durationMs,
            sourceX: traj.sourceX,
            sourceY: traj.sourceY,
            x: traj.x,
            y: traj.y,
            isBackRow: traj.isBackRow,
            arcCurvature: traj.arcCurvature,
            skillTier: tier,
            isHeavy: tier !== 'light',
            isDetonate: tier === 'ultimate',
          }),
          OPTS_STIM,
        );
        assertClean(minEarly, `wood minimal ${traj.label} ${tier} t=0.10`);
        assertClean(minLate, `wood minimal ${traj.label} ${tier} t=0.80`);
        expect(minLate.lineWidths).toEqual(minEarly.lineWidths);
      }
    }
  });

  it('preserves full-mode (!calm) dynamic lineWidth tapering across both straight and arc wood projectiles with zero degradation', () => {
    const durationMs = 200;
    const straightCurveCases = [
      { label: 'straight', arcCurvature: 0, expectCurved: false },
      { label: 'arc-pos', arcCurvature: 42, expectCurved: true },
      { label: 'arc-neg', arcCurvature: -42, expectCurved: true },
    ] as const;

    for (const sc of straightCurveCases) {
      for (const tier of ALL_TIERS) {
        const early = createWoodProjRecorder(false);
        const mid = createWoodProjRecorder(false);
        const late = createWoodProjRecorder(false);

        for (const [rec, frac] of [
          [early, 0.1],
          [mid, 0.45],
          [late, 0.8],
        ] as const) {
          drawElementProjectile(
            rec.ctx,
            makeWoodProjectileEffect({
              ageMs: durationMs * frac,
              durationMs,
              arcCurvature: sc.arcCurvature,
              skillTier: tier,
              isHeavy: tier !== 'light',
              isDetonate: tier === 'ultimate',
              scale: 1.05,
            }),
            OPTS_NORM,
          );
          assertClean(rec, `wood full ${sc.label} ${tier} t=${frac}`);
        }

        if (sc.expectCurved) {
          expect(
            early.quadratics(),
            `wood full ${sc.label} ${tier} executes curved quadratic branch`,
          ).toBeGreaterThan(0);
        }

        // First two strokes per vine are outer inkDeep outline & inner wood ribbon; both taper monotonically with t
        const earlyOuter = early.lineWidths[0]!;
        const midOuter = mid.lineWidths[0]!;
        const lateOuter = late.lineWidths[0]!;
        const earlyInner = early.lineWidths[1]!;
        const midInner = mid.lineWidths[1]!;
        const lateInner = late.lineWidths[1]!;

        expect(midOuter, `wood full ${sc.label} ${tier} outer lineWidth tapers 0.1->0.45`).toBeLessThan(earlyOuter);
        expect(lateOuter, `wood full ${sc.label} ${tier} outer lineWidth tapers 0.45->0.80`).toBeLessThan(midOuter);
        expect(midInner, `wood full ${sc.label} ${tier} inner lineWidth tapers 0.1->0.45`).toBeLessThan(earlyInner);
        expect(lateInner, `wood full ${sc.label} ${tier} inner lineWidth tapers 0.45->0.80`).toBeLessThan(midInner);

        // Exact taper ratio: (1 - 0.80 * 0.35) / (1 - 0.10 * 0.35) = 0.72 / 0.965
        const expectedRatio = (1 - 0.8 * 0.35) / (1 - 0.1 * 0.35);
        expect(lateOuter / earlyOuter).toBeCloseTo(expectedRatio, 5);
        expect(lateInner / earlyInner).toBeCloseTo(expectedRatio, 5);
      }
    }
  });

  it('freezes all 4 wood ribbon lineWidth tapers via geomT (2 arc + 2 straight), stays free of forbidden blur token, and incurs zero steady-state Map.set churn', () => {
    const src = readFileSync(resolve(process.cwd(), 'src/render/vfxElements.ts'), 'utf8');
    const forbiddenBlurToken = 'shadow' + 'Blur';
    expect(src.includes(forbiddenBlurToken), 'vfxElements.ts must contain zero blur-glow token').toBe(false);

    const projStart = src.indexOf('export function drawElementProjectile(');
    const projEnd = src.indexOf('export function drawFireStrike(');
    expect(projStart).toBeGreaterThan(0);
    expect(projEnd).toBeGreaterThan(projStart);
    const projSrc = src.slice(projStart, projEnd);

    const woodStart = projSrc.indexOf("case 'wood':");
    const waterStart = projSrc.indexOf("case 'water':");
    expect(woodStart).toBeGreaterThan(0);
    expect(waterStart).toBeGreaterThan(woodStart);
    const woodSrc = projSrc.slice(woodStart, waterStart);

    const rawTMatches = woodSrc.match(/\(1\s*-\s*t\s*\*\s*0\.35\)/g) ?? [];
    const geomTMatches = woodSrc.match(/\(1\s*-\s*geomT\s*\*\s*0\.35\)/g) ?? [];

    expect(
      rawTMatches.length,
      'case wood must have zero raw (1 - t * 0.35) lineWidth tapers',
    ).toBe(0);
    expect(
      geomTMatches.length,
      'case wood must freeze all 4 ribbon lineWidth tapers (2 arc + 2 straight) via (1 - geomT * 0.35)',
    ).toBe(4);

    // Steady-state zero Map.set churn after warm-up
    const woodEff = makeWoodProjectileEffect({
      ageMs: 40,
      durationMs: 200,
      arcCurvature: 42,
      skillTier: 'ultimate',
      isHeavy: true,
      isDetonate: true,
    });
    for (const [label, opts] of [
      ['wood projectile reducedStimulus', OPTS_STIM],
      ['wood projectile full curved', OPTS_NORM],
    ] as const) {
      const warm = createWoodProjRecorder(false);
      drawElementProjectile(warm.ctx, woodEff, opts);
      const spy = vi.spyOn(Map.prototype, 'set');
      try {
        const hot = createWoodProjRecorder(false);
        drawElementProjectile(hot.ctx, woodEff, opts);
        expect(spy.mock.calls.length, `${label}: zero steady-state Map.set churn`).toBe(0);
      } finally {
        spy.mockRestore();
      }
    }
  });
});
