import { describe, expect, it } from 'vitest';
import { BATTLE_STAGE_SLOTS, VIEWPORT } from '../src/render/coords';
import { PALETTE, hexToRgb } from '../src/render/palette';
import { BattleVfxDirector } from '../src/render/vfx';
import type { BattleEventKind, BattleEventView } from '../src/ui/viewModel';
import {
  WARM_IVORY_GLOW,
  drawElementProjectile,
  getElementalDrawOptions,
  type ElementalEffectView,
} from '../src/render/vfxElements';

interface RecordedPaint {
  readonly op: 'fill' | 'stroke';
  readonly style: string;
  readonly effectiveAlpha: number;
  readonly lineWidth: number;
  readonly pathIndex: number;
}

interface MetalProjRecorder {
  readonly ctx: CanvasRenderingContext2D;
  readonly paints: RecordedPaint[];
  readonly fills: RecordedPaint[];
  readonly strokes: RecordedPaint[];
  readonly geomOps: string[];
  beziers: number;
  quadratics: number;
  saveDepth: () => number;
}

function parseAlpha(style: string): number {
  const rgba = style.match(/rgba\(\s*\d+\s*,\s*\d+\s*,\s*\d+\s*,\s*([0-9.]+)\s*\)/i);
  if (rgba?.[1] !== undefined) {
    const parsed = Number(rgba[1]);
    return Number.isFinite(parsed) ? parsed : 1;
  }
  return 1;
}

function isHexStyle(style: string, hex: string): boolean {
  const low = style.trim().toLowerCase().replace(/\s+/g, '');
  if (low === hex.toLowerCase()) return true;
  const { r, g, b } = hexToRgb(hex);
  return low.startsWith(`rgba(${r},${g},${b},`) || low === `rgb(${r},${g},${b})`;
}

function createMetalProjRecorder(): MetalProjRecorder {
  const paints: RecordedPaint[] = [];
  const fills: RecordedPaint[] = [];
  const strokes: RecordedPaint[] = [];
  const geomOps: string[] = [];
  let pathIndex = 0;
  let fillStyle = '#000000';
  let strokeStyle = '#000000';
  let lineWidth = 1;
  let globalAlpha = 1;
  const alphaStack: number[] = [];
  let depth = 0;
  let beziers = 0;
  let quadratics = 0;

  const fmt = (n: number): string => n.toFixed(2);

  const ctx = {
    get fillStyle() {
      return fillStyle;
    },
    set fillStyle(v: string) {
      fillStyle = String(v);
    },
    get strokeStyle() {
      return strokeStyle;
    },
    set strokeStyle(v: string) {
      strokeStyle = String(v);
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
    lineCap: 'butt' as CanvasLineCap,
    lineJoin: 'miter' as CanvasLineJoin,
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
    bezierCurveTo() {
      beziers += 1;
    },
    quadraticCurveTo() {
      quadratics += 1;
    },
    arc() {},
    ellipse() {},
    rect() {},
    setLineDash() {},
    fill() {
      const rec: RecordedPaint = {
        op: 'fill',
        style: fillStyle,
        effectiveAlpha: parseAlpha(fillStyle) * globalAlpha,
        lineWidth,
        pathIndex,
      };
      paints.push(rec);
      fills.push(rec);
    },
    stroke() {
      const rec: RecordedPaint = {
        op: 'stroke',
        style: strokeStyle,
        effectiveAlpha: parseAlpha(strokeStyle) * globalAlpha,
        lineWidth,
        pathIndex,
      };
      paints.push(rec);
      strokes.push(rec);
    },
    fillRect() {},
    strokeRect() {},
    fillText() {},
    strokeText() {},
    measureText: (text: string) => ({ width: text.length * 10 }),
    createLinearGradient: () => ({ addColorStop() {} }),
    createRadialGradient: () => ({ addColorStop() {} }),
  } as unknown as CanvasRenderingContext2D;

  return {
    ctx,
    paints,
    fills,
    strokes,
    geomOps,
    get beziers() {
      return beziers;
    },
    set beziers(v: number) {
      beziers = v;
    },
    get quadratics() {
      return quadratics;
    },
    set quadratics(v: number) {
      quadratics = v;
    },
    saveDepth: () => depth,
  };
}

function makeMetalProjectileEffect(
  overrides: Partial<ElementalEffectView> = {},
): ElementalEffectView {
  return {
    ageMs: 55,
    durationMs: 165,
    x: BATTLE_STAGE_SLOTS.foeFront.x,
    y: BATTLE_STAGE_SLOTS.foeFront.y,
    sourceX: BATTLE_STAGE_SLOTS.allyFront.x,
    sourceY: BATTLE_STAGE_SLOTS.allyFront.y,
    color: PALETTE.elMetal,
    secondaryColor: PALETTE.amberBright,
    angle: 0,
    scale: 1,
    seedPhase: 0.4,
    isHeavy: false,
    element: 'metal',
    skillTier: 'light',
    arcCurvature: 0,
    suppressCoreFlare: false,
    ...overrides,
  };
}

function makeHitEvent(id: string, kind: BattleEventKind = 'hit', value = 54): BattleEventView {
  return {
    id,
    kind,
    sourceId: 'ally_1',
    targetId: 'foe_1',
    value,
    effectiveness: 'neutral',
    label: '',
  };
}

describe('[R26-4 + D4-metal][P1] Metal projectile ivory glare elimination, reducedStimulus parity, and crisp contrast', () => {
  const optsFull = getElementalDrawOptions(false, false);
  const optsStim = getElementalDrawOptions(false, true);
  const optsMotion = getElementalDrawOptions(true, false);

  it('emits 0 #FFF6DF beam-body fills/double-strokes across straight & curved metal (light/heavy/ultimate, front & back row)', () => {
    const tiers = [
      { skillTier: 'light' as const, isHeavy: false, beamCount: 2 },
      { skillTier: 'heavy' as const, isHeavy: true, beamCount: 2 },
      { skillTier: 'ultimate' as const, isHeavy: true, beamCount: 3 },
    ];
    const targets = [
      { label: 'foeFront', pos: BATTLE_STAGE_SLOTS.foeFront, isBackRow: false },
      { label: 'foeBack1', pos: BATTLE_STAGE_SLOTS.foeBackSlots[1], isBackRow: true },
    ];

    for (const tier of tiers) {
      for (const target of targets) {
        // 1. Straight metal projectile in full mode
        const straightEff = makeMetalProjectileEffect({
          x: target.pos.x,
          y: target.pos.y,
          isBackRow: target.isBackRow,
          skillTier: tier.skillTier,
          isHeavy: tier.isHeavy,
          arcCurvature: 0,
        });
        const straightRec = createMetalProjRecorder();
        drawElementProjectile(straightRec.ctx, straightEff, optsFull);

        expect(straightRec.saveDepth(), `straight ${tier.skillTier}/${target.label} balanced save/restore`).toBe(0);
        expect(straightRec.beziers, `straight ${tier.skillTier}/${target.label} 0 bezier`).toBe(0);
        expect(straightRec.quadratics, `straight ${tier.skillTier}/${target.label} 0 quadratic`).toBe(0);

        // Zero #FFF6DF beam-body fills; fills alternate elMetal (even) and amberBright (odd)
        expect(straightRec.fills.length, `straight ${tier.skillTier}/${target.label} beam fill count`).toBe(
          tier.beamCount,
        );
        expect(
          straightRec.fills.filter((p) => isHexStyle(p.style, WARM_IVORY_GLOW)),
          `straight ${tier.skillTier}/${target.label} must emit 0 #FFF6DF body fills`,
        ).toHaveLength(0);
        expect(
          straightRec.fills.filter((p) => isHexStyle(p.style, PALETTE.amberBright)).length,
          `straight ${tier.skillTier}/${target.label} odd beam uses PALETTE.amberBright`,
        ).toBe(1);
        expect(
          straightRec.fills.filter((p) => isHexStyle(p.style, PALETTE.elMetal)).length,
          `straight ${tier.skillTier}/${target.label} even beams use PALETTE.elMetal`,
        ).toBe(tier.beamCount - 1);

        // Firmer PALETTE.inkDeep contrast outline (>= 1.5px) for back-row crispness
        const inkOutlines = straightRec.strokes.filter((p) => isHexStyle(p.style, PALETTE.inkDeep));
        expect(inkOutlines.length).toBe(tier.beamCount);
        for (const outline of inkOutlines) {
          expect(
            outline.lineWidth,
            `straight ${tier.skillTier}/${target.label} inkDeep outline must be >= 1.5px`,
          ).toBeGreaterThanOrEqual(1.5);
        }

        // Exactly 1 #FFF6DF centerline needle stroke per beam (never double-stacked)
        const straightIvoryStrokes = straightRec.strokes.filter((p) => isHexStyle(p.style, WARM_IVORY_GLOW));
        expect(
          straightIvoryStrokes.length,
          `straight ${tier.skillTier}/${target.label} emits exactly 1 #FFF6DF needle stroke per beam`,
        ).toBe(tier.beamCount);
        expect(
          new Set(straightIvoryStrokes.map((p) => p.pathIndex)).size,
          `straight ${tier.skillTier}/${target.label} never double-strokes #FFF6DF on the same path`,
        ).toBe(straightIvoryStrokes.length);

        // 2. Curved metal projectile in full mode (positive & negative curvature)
        for (const curvature of [28, -28] as const) {
          const curvedEff = makeMetalProjectileEffect({
            x: target.pos.x,
            y: target.pos.y,
            isBackRow: target.isBackRow,
            skillTier: tier.skillTier,
            isHeavy: tier.isHeavy,
            arcCurvature: curvature,
          });
          const curvedRec = createMetalProjRecorder();
          drawElementProjectile(curvedRec.ctx, curvedEff, optsFull);

          expect(curvedRec.saveDepth(), `curved(${curvature}) ${tier.skillTier}/${target.label} balanced save/restore`).toBe(0);
          expect(curvedRec.beziers, `curved(${curvature}) ${tier.skillTier}/${target.label} 0 bezier`).toBe(0);
          expect(curvedRec.quadratics, `curved(${curvature}) ${tier.skillTier}/${target.label} 0 quadratic`).toBe(0);

          // Strictly 1 thin #FFF6DF needle stroke per beam — NEVER double-stroked on the same beam path!
          const curvedIvoryStrokes = curvedRec.strokes.filter((p) => isHexStyle(p.style, WARM_IVORY_GLOW));
          expect(
            curvedIvoryStrokes.length,
            `curved(${curvature}) ${tier.skillTier}/${target.label} emits exactly 1 #FFF6DF needle stroke per beam (0 #FFF6DF body strokes)`,
          ).toBe(tier.beamCount);
          expect(
            new Set(curvedIvoryStrokes.map((p) => p.pathIndex)).size,
            `curved(${curvature}) ${tier.skillTier}/${target.label} must never double-stroke #FFF6DF on the same path`,
          ).toBe(curvedIvoryStrokes.length);

          // Odd beam body uses PALETTE.amberBright on the same path as its needle (wider than needle)
          for (const ivoryStroke of curvedIvoryStrokes) {
            const samePathStrokes = curvedRec.strokes.filter((p) => p.pathIndex === ivoryStroke.pathIndex);
            const bodyStroke = samePathStrokes.find(
              (p) => isHexStyle(p.style, PALETTE.elMetal) || isHexStyle(p.style, PALETTE.amberBright),
            );
            expect(bodyStroke, `curved beam path ${ivoryStroke.pathIndex} must have non-ivory metallic body stroke`).toBeDefined();
            expect(bodyStroke!.lineWidth).toBeGreaterThan(ivoryStroke.lineWidth);
          }
          const amberBeamBodyStrokes = curvedRec.strokes.filter(
            (p) =>
              isHexStyle(p.style, PALETTE.amberBright) &&
              curvedIvoryStrokes.some((iv) => iv.pathIndex === p.pathIndex),
          );
          expect(
            amberBeamBodyStrokes.length,
            `curved(${curvature}) ${tier.skillTier}/${target.label} odd beam body uses PALETTE.amberBright`,
          ).toBe(1);
        }
      }
    }
  });

  it('maintains exact steady-state reducedStimulus vs live-toggled suppressCoreFlare parity (0 #FFF6DF, identical fill count & attenuated strokes)', () => {
    const tiers = [
      { skillTier: 'light' as const, isHeavy: false, beamCount: 2 },
      { skillTier: 'heavy' as const, isHeavy: true, beamCount: 2 },
      { skillTier: 'ultimate' as const, isHeavy: true, beamCount: 3 },
    ];

    for (const tier of tiers) {
      for (const arcCurvature of [0, 28] as const) {
        const base = makeMetalProjectileEffect({
          skillTier: tier.skillTier,
          isHeavy: tier.isHeavy,
          arcCurvature,
        });

        // Full straight reference for fill count & stroke attenuation comparison
        const fullStraightRec = createMetalProjRecorder();
        drawElementProjectile(fullStraightRec.ctx, { ...base, arcCurvature: 0, suppressCoreFlare: false }, optsFull);

        // Steady-state reducedStimulus (suppressCoreFlare: false)
        const steadyStimRec = createMetalProjRecorder();
        drawElementProjectile(steadyStimRec.ctx, { ...base, suppressCoreFlare: false }, optsStim);

        // Live-toggled setReducedStimulus(true) (suppressCoreFlare: true)
        const liveStimRec = createMetalProjRecorder();
        drawElementProjectile(liveStimRec.ctx, { ...base, suppressCoreFlare: true }, optsStim);

        // Full suppressed (e.g. <3Hz Beat-1 governor on curved or straight metal)
        const fullSuppressedRec = createMetalProjRecorder();
        drawElementProjectile(fullSuppressedRec.ctx, { ...base, suppressCoreFlare: true }, optsFull);

        expect(steadyStimRec.saveDepth()).toBe(0);
        expect(liveStimRec.saveDepth()).toBe(0);
        expect(fullSuppressedRec.saveDepth()).toBe(0);
        expect(steadyStimRec.beziers + steadyStimRec.quadratics).toBe(0);
        expect(liveStimRec.beziers + liveStimRec.quadratics).toBe(0);
        expect(fullSuppressedRec.beziers + fullSuppressedRec.quadratics).toBe(0);

        // 0 #FFF6DF across steady-state reducedStimulus, live-toggled reducedStimulus, and full suppressCoreFlare
        expect(
          steadyStimRec.paints.filter((p) => isHexStyle(p.style, WARM_IVORY_GLOW)),
          `steady reducedStimulus (${tier.skillTier}, curv=${arcCurvature}) must emit 0 #FFF6DF`,
        ).toHaveLength(0);
        expect(
          liveStimRec.paints.filter((p) => isHexStyle(p.style, WARM_IVORY_GLOW)),
          `live-toggled reducedStimulus (${tier.skillTier}, curv=${arcCurvature}) must emit 0 #FFF6DF`,
        ).toHaveLength(0);
        expect(
          fullSuppressedRec.paints.filter((p) => isHexStyle(p.style, WARM_IVORY_GLOW)),
          `full suppressCoreFlare (${tier.skillTier}, curv=${arcCurvature}) must emit 0 #FFF6DF`,
        ).toHaveLength(0);

        // Exact 1:1 parity between steady-state and live-toggled reducedStimulus
        expect(steadyStimRec.paints, `steady vs live reducedStimulus paint parity (${tier.skillTier}, curv=${arcCurvature})`).toEqual(
          liveStimRec.paints,
        );
        expect(steadyStimRec.geomOps).toEqual(liveStimRec.geomOps);

        // Exact fill() count parity with full-mode straight metal (comfortFills === fullFills)
        expect(steadyStimRec.fills.length).toBe(fullStraightRec.fills.length);
        expect(liveStimRec.fills.length).toBe(fullStraightRec.fills.length);
        expect(steadyStimRec.fills.length).toBe(tier.beamCount);

        // Non-ivory stroke attenuation <= 0.74x of full mode (strokeMul = 0.72)
        const maxNonIvoryStroke = (rec: MetalProjRecorder): number =>
          Math.max(0, ...rec.strokes.filter((p) => !isHexStyle(p.style, WARM_IVORY_GLOW)).map((p) => p.effectiveAlpha));
        expect(maxNonIvoryStroke(steadyStimRec)).toBeGreaterThan(0);
        expect(maxNonIvoryStroke(steadyStimRec)).toBeLessThanOrEqual(maxNonIvoryStroke(fullStraightRec) * 0.74 + 1e-4);

        // Frozen geometry between t=0.2 and t=0.7 under reducedStimulus
        const earlyStimRec = createMetalProjRecorder();
        const lateStimRec = createMetalProjRecorder();
        drawElementProjectile(earlyStimRec.ctx, { ...base, ageMs: 185 * 0.2, durationMs: 185 }, optsStim);
        drawElementProjectile(lateStimRec.ctx, { ...base, ageMs: 185 * 0.7, durationMs: 185 }, optsStim);
        expect(lateStimRec.geomOps).toEqual(earlyStimRec.geomOps);
      }
    }

    // End-to-end BattleVfxDirector parity: steady-state reducedStimulus vs live setReducedStimulus(true)
    // across both single-hit (straight) and multi-hit (curved-to-straight) metal projectiles.
    const directorCases = [
      {
        label: 'single-hit ultimate',
        ctx: {
          sourcePos: BATTLE_STAGE_SLOTS.allyFront,
          targetPos: BATTLE_STAGE_SLOTS.foeBackSlots[1],
          element: 'metal' as const,
          skillTier: 'ultimate' as const,
        },
        expectFullFillParity: true,
      },
      {
        label: 'multi-hit curved heavy',
        ctx: {
          sourcePos: BATTLE_STAGE_SLOTS.allyFront,
          targetPos: BATTLE_STAGE_SLOTS.foeFront,
          element: 'metal' as const,
          skillTier: 'heavy' as const,
          multiHitIndex: 0,
          multiHitTotal: 2,
        },
        expectFullFillParity: false,
      },
    ];

    const drawIsolatedProjectiles = (dir: BattleVfxDirector): MetalProjRecorder => {
      const internal = dir as unknown as {
        stageEffects: Array<{ kind: string }>;
        activeParticleCount: number;
      };
      internal.stageEffects = internal.stageEffects.filter((e) => e.kind === 'element_projectile');
      internal.activeParticleCount = 0;
      expect(internal.stageEffects.length).toBeGreaterThan(0);
      const rec = createMetalProjRecorder();
      dir.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      return rec;
    };

    for (const tc of directorCases) {
      const steadyDir = new BattleVfxDirector({ reducedMotion: false, reducedStimulus: true });
      const liveDir = new BattleVfxDirector({ reducedMotion: false, reducedStimulus: false });
      const fullDir = new BattleVfxDirector({ reducedMotion: false, reducedStimulus: false });

      steadyDir.trigger(makeHitEvent(`r26_steady_${tc.label}`, 'crit', 88), tc.ctx);
      liveDir.trigger(makeHitEvent(`r26_live_${tc.label}`, 'crit', 88), tc.ctx);
      fullDir.trigger(makeHitEvent(`r26_full_${tc.label}`, 'crit', 88), tc.ctx);

      // Live-toggle reducedStimulus mid-flight (flips fx.suppressCoreFlare = true on liveDir)
      liveDir.setReducedStimulus(true);

      const steadyProjRec = drawIsolatedProjectiles(steadyDir);
      const liveProjRec = drawIsolatedProjectiles(liveDir);
      const fullProjRec = drawIsolatedProjectiles(fullDir);

      expect(
        steadyProjRec.paints.filter((p) => isHexStyle(p.style, WARM_IVORY_GLOW)),
        `${tc.label} steady reducedStimulus must emit 0 #FFF6DF`,
      ).toHaveLength(0);
      expect(
        liveProjRec.paints.filter((p) => isHexStyle(p.style, WARM_IVORY_GLOW)),
        `${tc.label} live-toggled reducedStimulus must emit 0 #FFF6DF`,
      ).toHaveLength(0);
      expect(steadyProjRec.paints, `${tc.label} steady vs live reducedStimulus parity`).toEqual(liveProjRec.paints);
      expect(steadyProjRec.geomOps, `${tc.label} steady vs live geometry parity`).toEqual(liveProjRec.geomOps);
      if (tc.expectFullFillParity) {
        expect(steadyProjRec.fills.length).toBe(fullProjRec.fills.length);
      }
    }
  });

  it('keeps reducedMotion metal projectiles static with 0 #FFF6DF, 0 curves, and balanced save/restore', () => {
    for (const skillTier of ['light', 'heavy', 'ultimate'] as const) {
      for (const arcCurvature of [0, 28] as const) {
        const earlyRec = createMetalProjRecorder();
        const lateRec = createMetalProjRecorder();
        const base = makeMetalProjectileEffect({
          skillTier,
          isHeavy: skillTier !== 'light',
          arcCurvature,
          durationMs: 185,
        });
        drawElementProjectile(earlyRec.ctx, { ...base, ageMs: 185 * 0.2 }, optsMotion);
        drawElementProjectile(lateRec.ctx, { ...base, ageMs: 185 * 0.7 }, optsMotion);

        expect(earlyRec.saveDepth()).toBe(0);
        expect(lateRec.saveDepth()).toBe(0);
        expect(earlyRec.beziers + earlyRec.quadratics).toBe(0);
        expect(lateRec.beziers + lateRec.quadratics).toBe(0);
        expect(earlyRec.fills).toHaveLength(0);
        expect(earlyRec.paints.filter((p) => isHexStyle(p.style, WARM_IVORY_GLOW))).toHaveLength(0);
        expect(lateRec.paints.filter((p) => isHexStyle(p.style, WARM_IVORY_GLOW))).toHaveLength(0);
        expect(lateRec.geomOps).toEqual(earlyRec.geomOps);
      }
    }
  });
});
