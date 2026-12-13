import { describe, expect, it } from 'vitest';
import { BATTLE_STAGE_SLOTS, VIEWPORT, type Point2D } from '../src/render/coords';
import type { SkillVisualTier } from '../src/render/fxSkillCatalog';
import { PALETTE, withAlpha, type ElementId } from '../src/render/palette';
import { BattleVfxDirector } from '../src/render/vfx';
import { getElementalDrawOptions, type ElementalDrawOptions } from '../src/render/vfxElements';
import type { BattleEventView } from '../src/ui/viewModel';

interface TrackedGradient {
  readonly kind: 'linear' | 'radial';
  readonly stops: string[];
  addColorStop(_offset: number, color: string): void;
}

type PaintStyle = string | TrackedGradient;

interface RecordedPaint {
  readonly op: 'fill' | 'stroke';
  readonly style: PaintStyle;
  readonly globalAlpha: number;
  readonly lineWidth: number;
}

interface RecordedArc {
  readonly x: number;
  readonly y: number;
  readonly radius: number;
  readonly startAngle: number;
  readonly endAngle: number;
}

interface RecordedLine {
  readonly op: 'moveTo' | 'lineTo';
  readonly x: number;
  readonly y: number;
}

interface StageEffectInternal {
  kind: string;
  ageMs: number;
  durationMs: number;
  x: number;
  y: number;
  scale: number;
  color: string;
  secondaryColor: string;
  targetId: string | null;
  element?: ElementId | null;
  isCrit?: boolean;
  isBackRow?: boolean;
  suppressCoreFlare?: boolean;
}

interface DirectorInternals {
  stageEffects: StageEffectInternal[];
  drawCritImpactOverlay(
    ctx: CanvasRenderingContext2D,
    effect: StageEffectInternal,
    t: number,
    e: number,
    alpha: number,
    opts: ElementalDrawOptions,
  ): void;
}

function getInternals(dir: BattleVfxDirector): DirectorInternals {
  return dir as unknown as DirectorInternals;
}

function isolateStrikeArcs(dir: BattleVfxDirector): StageEffectInternal[] {
  const internals = getInternals(dir);
  internals.stageEffects = internals.stageEffects.filter((fx) => fx.kind === 'strike_arc');
  return internals.stageEffects;
}

function createTrackedGradient(kind: 'linear' | 'radial'): TrackedGradient {
  const stops: string[] = [];
  return {
    kind,
    stops,
    addColorStop(_offset: number, color: string): void {
      stops.push(color);
    },
  };
}

function createRecorder() {
  const paints: RecordedPaint[] = [];
  const arcs: RecordedArc[] = [];
  const lines: RecordedLine[] = [];
  const gradients: TrackedGradient[] = [];
  let strokeStyle: PaintStyle = '';
  let fillStyle: PaintStyle = '';
  let globalAlpha = 1;
  let lineWidth = 1;
  const alphaStack: number[] = [];

  const noop = (): void => {};
  const ctx = {
    lineCap: 'butt',
    lineJoin: 'miter',
    font: '14px sans-serif',
    textAlign: 'center',
    textBaseline: 'middle',
    get strokeStyle(): PaintStyle {
      return strokeStyle;
    },
    set strokeStyle(v: PaintStyle) {
      strokeStyle = v;
    },
    get fillStyle(): PaintStyle {
      return fillStyle;
    },
    set fillStyle(v: PaintStyle) {
      fillStyle = v;
    },
    get globalAlpha(): number {
      return globalAlpha;
    },
    set globalAlpha(v: number) {
      globalAlpha = v;
    },
    get lineWidth(): number {
      return lineWidth;
    },
    set lineWidth(v: number) {
      lineWidth = v;
    },
    save(): void {
      alphaStack.push(globalAlpha);
    },
    restore(): void {
      const prev = alphaStack.pop();
      if (prev !== undefined) {
        globalAlpha = prev;
      }
    },
    translate: noop,
    rotate: noop,
    scale: noop,
    setTransform: noop,
    resetTransform: noop,
    beginPath: noop,
    closePath: noop,
    moveTo(x: number, y: number): void {
      lines.push({ op: 'moveTo', x: Number(x.toFixed(3)), y: Number(y.toFixed(3)) });
    },
    lineTo(x: number, y: number): void {
      lines.push({ op: 'lineTo', x: Number(x.toFixed(3)), y: Number(y.toFixed(3)) });
    },
    quadraticCurveTo: noop,
    bezierCurveTo: noop,
    arc(x: number, y: number, radius: number, startAngle: number, endAngle: number): void {
      arcs.push({
        x: Number(x.toFixed(3)),
        y: Number(y.toFixed(3)),
        radius: Number(radius.toFixed(3)),
        startAngle: Number(startAngle.toFixed(4)),
        endAngle: Number(endAngle.toFixed(4)),
      });
    },
    ellipse: noop,
    rect: noop,
    roundRect: noop,
    clip: noop,
    setLineDash: noop,
    clearRect: noop,
    fillRect: noop,
    strokeRect: noop,
    drawImage: noop,
    fillText: noop,
    strokeText: noop,
    measureText: (t: string) => ({ width: t.length * 10 }),
    createLinearGradient(): TrackedGradient {
      const g = createTrackedGradient('linear');
      gradients.push(g);
      return g;
    },
    createRadialGradient(): TrackedGradient {
      const g = createTrackedGradient('radial');
      gradients.push(g);
      return g;
    },
    stroke(): void {
      paints.push({
        op: 'stroke',
        style: strokeStyle,
        globalAlpha: Number(globalAlpha.toFixed(4)),
        lineWidth: Number(lineWidth.toFixed(4)),
      });
    },
    fill(): void {
      paints.push({
        op: 'fill',
        style: fillStyle,
        globalAlpha: Number(globalAlpha.toFixed(4)),
        lineWidth: Number(lineWidth.toFixed(4)),
      });
    },
  } as unknown as CanvasRenderingContext2D;

  return {
    ctx,
    paints,
    arcs,
    lines,
    gradients,
  };
}

function isWarmIvoryColorString(style: string): boolean {
  const normalized = style.trim().toLowerCase();
  return normalized === '#fff6df' || normalized.includes('255, 246, 223');
}

function isWarmIvoryStyle(style: PaintStyle): boolean {
  if (typeof style === 'string') {
    return isWarmIvoryColorString(style);
  }
  return style.stops.some((stop) => isWarmIvoryColorString(stop));
}

function extractEffectiveAlpha(paint: RecordedPaint): number {
  if (typeof paint.style !== 'string') {
    return paint.globalAlpha;
  }
  const rgbaMatch = paint.style.match(/rgba\(\s*\d+\s*,\s*\d+\s*,\s*\d+\s*,\s*([0-9.]+)\s*\)/i);
  const styleAlpha = rgbaMatch !== null ? Number(rgbaMatch[1]) : 1;
  return styleAlpha * paint.globalAlpha;
}

function rgbPrefixOf(hex: string): string {
  return withAlpha(hex, 1).replace(/,\s*1(?:\.0+)?\)$/, ',');
}

function easeOutQuad(t: number): number {
  return 1 - (1 - t) * (1 - t);
}

function easeOutCubic(t: number): number {
  const inv = 1 - t;
  return 1 - inv * inv * inv;
}

function drawOverlayAtFraction(
  dir: BattleVfxDirector,
  fx: StageEffectInternal,
  frac: number,
  opts: ElementalDrawOptions,
) {
  const t = Math.max(0, Math.min(1, frac));
  const alpha = t < 0.24 ? 1 : 1 - easeOutQuad((t - 0.24) / 0.76);
  const calm = opts.reducedMotion || opts.reducedStimulus;
  const e = calm ? 0.45 : easeOutCubic(t);
  const rec = createRecorder();
  getInternals(dir).drawCritImpactOverlay(rec.ctx, fx, t, e, alpha, opts);
  return rec;
}

interface CritScenario {
  readonly label: string;
  readonly event: BattleEventView;
  readonly element?: ElementId;
  readonly skillTier?: SkillVisualTier;
  readonly targetPos?: Point2D;
}

const CRIT_SCENARIOS: readonly CritScenario[] = [
  {
    label: 'untyped crit (front)',
    event: {
      id: 'r28_crit_untyped_front',
      kind: 'crit',
      sourceId: 'ally_1',
      targetId: 'foe_1',
      value: 76,
      effectiveness: 'neutral',
      label: '76 暴击',
    },
  },
  {
    label: 'fire crit (heavy advantage, front)',
    event: {
      id: 'r28_crit_fire_heavy',
      kind: 'crit',
      sourceId: 'ally_1',
      targetId: 'foe_1',
      value: 92,
      effectiveness: 'advantage',
      label: '92 暴击 克▲',
    },
    element: 'fire',
    skillTier: 'heavy',
  },
  {
    label: 'metal crit (ultimate advantage, front)',
    event: {
      id: 'r28_crit_metal_ult',
      kind: 'crit',
      sourceId: 'ally_1',
      targetId: 'foe_1',
      value: 108,
      effectiveness: 'advantage',
      label: '108 暴击 克▲',
    },
    element: 'metal',
    skillTier: 'ultimate',
  },
  {
    label: 'untyped crit (back row)',
    event: {
      id: 'r28_crit_untyped_back',
      kind: 'crit',
      sourceId: 'ally_1',
      targetId: 'foe_2',
      value: 68,
      effectiveness: 'neutral',
      label: '68 暴击',
    },
    targetPos: BATTLE_STAGE_SLOTS.foeBackSlots[0],
  },
];

function triggerCrit(dir: BattleVfxDirector, sc: CritScenario): void {
  dir.trigger(sc.event, {
    sourcePos: BATTLE_STAGE_SLOTS.allyFront,
    targetPos: sc.targetPos ?? BATTLE_STAGE_SLOTS.foeFront,
    element: sc.element,
    skillTier: sc.skillTier,
  });
}

describe('[R28-2][P1] drawCritImpactOverlay reducedStimulus #FFF6DF leak, live-toggle parity, and comfortFills === fullFills', () => {
  it('(a) emits strictly 0 #FFF6DF fills/strokes from drawCritImpactOverlay under steady-state reducedStimulus across untyped, fire, and metal crits', () => {
    const rsOpts = getElementalDrawOptions(false, true);
    const fullOpts = getElementalDrawOptions(false, false);
    const amberPrimaryPrefix = rgbPrefixOf(PALETTE.amberPrimary);
    const amberBrightPrefix = rgbPrefixOf(PALETTE.amberBright);

    for (const sc of CRIT_SCENARIOS) {
      const dir = new BattleVfxDirector({
        reducedMotion: false,
        reducedStimulus: true,
        maxParticles: 0,
      });
      triggerCrit(dir, sc);

      const strikes = isolateStrikeArcs(dir);
      expect(strikes.length, `${sc.label}: expected 1 strike_arc`).toBe(1);
      const fx = strikes[0]!;
      expect(fx.isCrit).toBe(true);
      expect(fx.suppressCoreFlare).toBe(false);

      const recPeak = drawOverlayAtFraction(dir, fx, 0.15, rsOpts);
      const recDecay = drawOverlayAtFraction(dir, fx, 0.45, rsOpts);
      const recFullPeak = drawOverlayAtFraction(dir, fx, 0.15, fullOpts);

      for (const [phase, rec] of [
        ['peak t=0.15', recPeak],
        ['decay t=0.45', recDecay],
      ] as const) {
        expect(
          rec.paints.filter((p) => isWarmIvoryStyle(p.style)),
          `${sc.label} ${phase}: strictly 0 #FFF6DF fills/strokes`,
        ).toHaveLength(0);

        const fills = rec.paints.filter((p) => p.op === 'fill');
        const strokes = rec.paints.filter((p) => p.op === 'stroke');
        expect(fills, `${sc.label} ${phase}: 2 damped non-ivory fills (8-pt star + 4-pt core)`).toHaveLength(2);
        expect(strokes, `${sc.label} ${phase}: 3 non-ivory strokes (2 rings + 8-pt outline)`).toHaveLength(3);

        expect(typeof fills[0]!.style).toBe('string');
        expect(fills[0]!.style as string).toContain(amberBrightPrefix);
        expect(typeof fills[1]!.style).toBe('string');
        expect(fills[1]!.style as string).toContain(amberPrimaryPrefix);
        expect(extractEffectiveAlpha(fills[0]!)).toBeLessThanOrEqual(0.25);
        expect(extractEffectiveAlpha(fills[1]!)).toBeLessThanOrEqual(0.25);
      }

      // Stroke alpha attenuation vs full mode must stay <= 0.74x
      const rsMaxStroke = Math.max(
        ...recPeak.paints.filter((p) => p.op === 'stroke').map((p) => extractEffectiveAlpha(p)),
      );
      const fullMaxStroke = Math.max(
        ...recFullPeak.paints.filter((p) => p.op === 'stroke').map((p) => extractEffectiveAlpha(p)),
      );
      expect(rsMaxStroke).toBeLessThanOrEqual(fullMaxStroke * 0.74 + 1e-4);

      // Frozen geometry across decay while alpha smoothly decays
      expect(recDecay.arcs, `${sc.label}: shockwave ring geometry frozen under reducedStimulus`).toEqual(
        recPeak.arcs,
      );
      expect(recDecay.lines, `${sc.label}: starburst geometry frozen under reducedStimulus`).toEqual(
        recPeak.lines,
      );
      expect(
        extractEffectiveAlpha(recDecay.paints.filter((p) => p.op === 'fill')[1]!),
      ).toBeLessThan(extractEffectiveAlpha(recPeak.paints.filter((p) => p.op === 'fill')[1]!));
    }

    // End-to-end BattleVfxDirector.draw() on untyped crit (isolated strike_arc AND full pool + impact_flash)
    const endToEndDir = new BattleVfxDirector({
      reducedMotion: false,
      reducedStimulus: true,
    });
    triggerCrit(endToEndDir, CRIT_SCENARIOS[0]!);
    endToEndDir.update(0.016);
    const fullWorldRec = createRecorder();
    endToEndDir.draw(fullWorldRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    expect(
      fullWorldRec.paints.filter((p) => isWarmIvoryStyle(p.style)),
      'steady-state reducedStimulus untyped crit full world draw must emit 0 #FFF6DF paints',
    ).toHaveLength(0);
  });

  it('(b) maintains exact 1:1 drawCritImpactOverlay paint sequence, geometry, and fills.length parity between steady-state reducedStimulus and live setReducedStimulus(true)', () => {
    const rsOpts = getElementalDrawOptions(false, true);

    for (const sc of CRIT_SCENARIOS) {
      const steadyDir = new BattleVfxDirector({
        reducedMotion: false,
        reducedStimulus: true,
        maxParticles: 0,
      });
      const liveDir = new BattleVfxDirector({
        reducedMotion: false,
        reducedStimulus: false,
        maxParticles: 0,
      });

      triggerCrit(steadyDir, sc);
      triggerCrit(liveDir, sc);
      liveDir.setReducedStimulus(true);

      const steadyStrikes = isolateStrikeArcs(steadyDir);
      const liveStrikes = isolateStrikeArcs(liveDir);
      expect(steadyStrikes).toHaveLength(1);
      expect(liveStrikes).toHaveLength(1);
      expect(steadyStrikes[0]!.suppressCoreFlare).toBe(false);
      expect(liveStrikes[0]!.suppressCoreFlare).toBe(true);

      for (const frac of [0.15, 0.45]) {
        const steadyRec = drawOverlayAtFraction(steadyDir, steadyStrikes[0]!, frac, rsOpts);
        const liveRec = drawOverlayAtFraction(liveDir, liveStrikes[0]!, frac, rsOpts);

        const steadyFills = steadyRec.paints.filter((p) => p.op === 'fill');
        const liveFills = liveRec.paints.filter((p) => p.op === 'fill');
        expect(steadyFills).toHaveLength(2);
        expect(liveFills.length, `${sc.label} t=${frac}: live fills.length must match steady`).toBe(
          steadyFills.length,
        );
        expect(steadyRec.paints.filter((p) => isWarmIvoryStyle(p.style))).toHaveLength(0);
        expect(liveRec.paints.filter((p) => isWarmIvoryStyle(p.style))).toHaveLength(0);
        expect(liveRec.paints, `${sc.label} t=${frac}: 1:1 paint sequence parity`).toEqual(steadyRec.paints);
        expect(liveRec.arcs, `${sc.label} t=${frac}: 1:1 arc geometry parity`).toEqual(steadyRec.arcs);
        expect(liveRec.lines, `${sc.label} t=${frac}: 1:1 starburst line parity`).toEqual(steadyRec.lines);
      }
    }

    // End-to-end BattleVfxDirector.draw() parity for untyped crit isolated strike_arc
    const steadyEnd = new BattleVfxDirector({
      reducedMotion: false,
      reducedStimulus: true,
      maxParticles: 0,
    });
    const liveEnd = new BattleVfxDirector({
      reducedMotion: false,
      reducedStimulus: false,
      maxParticles: 0,
    });
    triggerCrit(steadyEnd, CRIT_SCENARIOS[0]!);
    triggerCrit(liveEnd, CRIT_SCENARIOS[0]!);
    liveEnd.setReducedStimulus(true);
    isolateStrikeArcs(steadyEnd);
    isolateStrikeArcs(liveEnd);

    for (const dt of [0.016, 0.12]) {
      steadyEnd.update(dt);
      liveEnd.update(dt);
      const steadyRec = createRecorder();
      const liveRec = createRecorder();
      steadyEnd.draw(steadyRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      liveEnd.draw(liveRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');

      expect(steadyRec.paints.filter((p) => isWarmIvoryStyle(p.style))).toHaveLength(0);
      expect(liveRec.paints.filter((p) => isWarmIvoryStyle(p.style))).toHaveLength(0);
      expect(liveRec.paints, `end-to-end untyped strike_arc dt=${dt}: 1:1 paint parity`).toEqual(
        steadyRec.paints,
      );
      expect(liveRec.arcs, `end-to-end untyped strike_arc dt=${dt}: 1:1 arc parity`).toEqual(steadyRec.arcs);
      expect(liveRec.lines, `end-to-end untyped strike_arc dt=${dt}: 1:1 line parity`).toEqual(
        steadyRec.lines,
      );
    }
  });

  it('(c) preserves comfortFills === fullFills with full particle pool and keeps reducedMotion at strictly 0 fills and 0 #FFF6DF', () => {
    // 1. comfortFills === fullFills across untyped, fire, metal, and back-row crits with full particle pool
    for (const sc of CRIT_SCENARIOS) {
      const fullVfx = new BattleVfxDirector({ reducedMotion: false, reducedStimulus: false });
      const comfortVfx = new BattleVfxDirector({ reducedMotion: false, reducedStimulus: true });
      triggerCrit(fullVfx, sc);
      triggerCrit(comfortVfx, sc);

      for (const dt of [0, 0.016, 0.09]) {
        if (dt > 0) {
          fullVfx.update(dt);
          comfortVfx.update(dt);
        }
        const fullRec = createRecorder();
        const comfortRec = createRecorder();
        fullVfx.draw(fullRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
        comfortVfx.draw(comfortRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');

        const fullFills = fullRec.paints.filter((p) => p.op === 'fill').length;
        const comfortFills = comfortRec.paints.filter((p) => p.op === 'fill').length;
        expect(fullFills, `${sc.label} dt=${dt}: full mode must emit fills`).toBeGreaterThan(0);
        expect(comfortFills, `${sc.label} dt=${dt}: comfortFills must equal fullFills`).toBe(fullFills);
      }
    }

    // 2. reducedMotion: true emits strictly 0 fills and 0 #FFF6DF in drawCritImpactOverlay (and untyped strike_arc)
    const rmOptsBoth = getElementalDrawOptions(true, true);
    const rmOptsOnly = getElementalDrawOptions(true, false);
    for (const sc of CRIT_SCENARIOS) {
      const rmDir = new BattleVfxDirector({
        reducedMotion: true,
        reducedStimulus: true,
        maxParticles: 0,
      });
      triggerCrit(rmDir, sc);
      const strikes = isolateStrikeArcs(rmDir);
      expect(strikes).toHaveLength(1);

      for (const opts of [rmOptsBoth, rmOptsOnly]) {
        const rec = drawOverlayAtFraction(rmDir, strikes[0]!, 0.15, opts);
        expect(rec.paints.filter((p) => p.op === 'fill'), `${sc.label}: reducedMotion 0 fills`).toHaveLength(0);
        expect(
          rec.paints.filter((p) => isWarmIvoryStyle(p.style)),
          `${sc.label}: reducedMotion 0 #FFF6DF`,
        ).toHaveLength(0);
        expect(
          rec.paints.filter((p) => p.op === 'stroke'),
          `${sc.label}: reducedMotion preserves 3 calm strokes`,
        ).toHaveLength(3);
      }
    }

    // End-to-end reducedMotion untyped crit world draw: 0 fills & 0 #FFF6DF
    const rmEnd = new BattleVfxDirector({ reducedMotion: true, reducedStimulus: true });
    triggerCrit(rmEnd, CRIT_SCENARIOS[0]!);
    rmEnd.update(0.016);
    const rmEndRec = createRecorder();
    rmEnd.draw(rmEndRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    expect(rmEndRec.paints.filter((p) => p.op === 'fill')).toHaveLength(0);
    expect(rmEndRec.paints.filter((p) => isWarmIvoryStyle(p.style))).toHaveLength(0);
  });

  it('(d) preserves full-mode suppressCoreFlare 0-fill/0-#FFF6DF contract, toggle-back suppression, secondaryColor ivory guard, and unsuppressed #FFF6DF core flare', () => {
    const fullOpts = getElementalDrawOptions(false, false);
    const rsOpts = getElementalDrawOptions(false, true);

    // 1. Full mode unsuppressed control keeps 2 fills + 3 strokes and emits #FFF6DF starburst stroke + 4-pt core fill
    for (const sc of CRIT_SCENARIOS.slice(0, 3)) {
      const ctrlDir = new BattleVfxDirector({
        reducedMotion: false,
        reducedStimulus: false,
        maxParticles: 0,
      });
      triggerCrit(ctrlDir, sc);
      const strikes = isolateStrikeArcs(ctrlDir);
      expect(strikes).toHaveLength(1);
      expect(strikes[0]!.suppressCoreFlare).toBe(false);

      const rec = drawOverlayAtFraction(ctrlDir, strikes[0]!, 0.15, fullOpts);
      const fills = rec.paints.filter((p) => p.op === 'fill');
      const strokes = rec.paints.filter((p) => p.op === 'stroke');
      const ivoryFills = fills.filter((p) => isWarmIvoryStyle(p.style));
      const ivoryStrokes = strokes.filter((p) => isWarmIvoryStyle(p.style));

      expect(fills, `${sc.label} full control: 2 fills`).toHaveLength(2);
      expect(strokes, `${sc.label} full control: 3 strokes`).toHaveLength(3);
      expect(ivoryFills, `${sc.label} full control: 1 #FFF6DF 4-point core fill`).toHaveLength(1);
      expect(ivoryStrokes, `${sc.label} full control: 1 #FFF6DF 8-point starburst stroke`).toHaveLength(1);
    }

    // 2. Full mode <3Hz governor-suppressed crit (Beat 0 -> +200ms Beat 1):
    //    suppressCoreFlare === true must keep 0 fills, 3 non-ivory strokes, 0 #FFF6DF
    for (const sc of CRIT_SCENARIOS.slice(0, 3)) {
      const govDir = new BattleVfxDirector({
        reducedMotion: false,
        reducedStimulus: false,
        maxParticles: 0,
      });
      govDir.trigger(
        {
          id: `${sc.event.id}_b0`,
          kind: 'crit',
          sourceId: 'ally_1',
          targetId: 'foe_1',
          value: 80,
          effectiveness: 'neutral',
          label: '80 暴击',
        },
        {
          sourcePos: BATTLE_STAGE_SLOTS.allyFront,
          targetPos: BATTLE_STAGE_SLOTS.foeFront,
          element: sc.element,
        },
      );
      govDir.update(0.2);
      govDir.trigger(
        {
          ...sc.event,
          id: `${sc.event.id}_b1`,
          targetId: 'foe_2',
        },
        {
          sourcePos: BATTLE_STAGE_SLOTS.allyFront,
          targetPos: BATTLE_STAGE_SLOTS.foeBackSlots[0],
          element: sc.element,
          skillTier: sc.skillTier,
        },
      );

      const suppressedFx = getInternals(govDir).stageEffects.find(
        (fx) => fx.kind === 'strike_arc' && fx.targetId === 'foe_2',
      )!;
      expect(suppressedFx, `${sc.label} beat-1 strike_arc must exist`).toBeDefined();
      expect(suppressedFx.suppressCoreFlare, `${sc.label} beat-1 must be <3Hz suppressed`).toBe(true);

      const rec = drawOverlayAtFraction(govDir, suppressedFx, 0.15, fullOpts);
      expect(rec.paints.filter((p) => p.op === 'fill'), `${sc.label} governor: 0 fills`).toHaveLength(0);
      expect(rec.paints.filter((p) => p.op === 'stroke'), `${sc.label} governor: 3 non-ivory strokes`).toHaveLength(3);
      expect(
        rec.paints.filter((p) => isWarmIvoryStyle(p.style)),
        `${sc.label} governor: 0 #FFF6DF`,
      ).toHaveLength(0);
    }

    // 3. Live toggle full -> setReducedStimulus(true) -> setReducedStimulus(false) stays suppressed (0 fills, 0 #FFF6DF)
    const toggleBackDir = new BattleVfxDirector({
      reducedMotion: false,
      reducedStimulus: false,
      maxParticles: 0,
    });
    triggerCrit(toggleBackDir, CRIT_SCENARIOS[0]!);
    toggleBackDir.setReducedStimulus(true);
    toggleBackDir.setReducedStimulus(false);
    const tbStrikes = isolateStrikeArcs(toggleBackDir);
    expect(tbStrikes).toHaveLength(1);
    expect(tbStrikes[0]!.suppressCoreFlare).toBe(true);

    toggleBackDir.update(0.016);
    const tbRec = createRecorder();
    toggleBackDir.draw(tbRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    expect(tbRec.paints.filter((p) => p.op === 'fill')).toHaveLength(0);
    expect(tbRec.paints.filter((p) => isWarmIvoryStyle(p.style))).toHaveLength(0);

    // 4. Defensive secondaryColor === '#FFF6DF' fallback under reducedStimulus & governor suppression
    const ivorySecondaryDir = new BattleVfxDirector({
      reducedMotion: false,
      reducedStimulus: true,
      maxParticles: 0,
    });
    triggerCrit(ivorySecondaryDir, CRIT_SCENARIOS[0]!);
    const ivoryFx = isolateStrikeArcs(ivorySecondaryDir)[0]!;
    ivoryFx.secondaryColor = '#FFF6DF';

    const recRsGuard = drawOverlayAtFraction(ivorySecondaryDir, ivoryFx, 0.15, rsOpts);
    expect(recRsGuard.paints.filter((p) => isWarmIvoryStyle(p.style))).toHaveLength(0);
    expect(recRsGuard.paints[1]!.style as string).toContain(rgbPrefixOf(PALETTE.amberPrimary));

    ivoryFx.suppressCoreFlare = true;
    const recGovGuard = drawOverlayAtFraction(ivorySecondaryDir, ivoryFx, 0.15, fullOpts);
    expect(recGovGuard.paints.filter((p) => isWarmIvoryStyle(p.style))).toHaveLength(0);

    // 5. Low/zero/NaN alpha boundary matches full-mode core-fill threshold & emits 0 #FFF6DF
    for (const edgeAlpha of [0, 0.005, 0.015, Number.NaN]) {
      const recRsEdge = createRecorder();
      const recFullEdge = createRecorder();
      ivoryFx.suppressCoreFlare = false;
      ivoryFx.secondaryColor = PALETTE.elFire;
      getInternals(ivorySecondaryDir).drawCritImpactOverlay(
        recRsEdge.ctx,
        ivoryFx,
        0.95,
        0.45,
        edgeAlpha,
        rsOpts,
      );
      getInternals(ivorySecondaryDir).drawCritImpactOverlay(
        recFullEdge.ctx,
        ivoryFx,
        0.95,
        0.45,
        edgeAlpha,
        fullOpts,
      );
      expect(recRsEdge.paints.filter((p) => isWarmIvoryStyle(p.style))).toHaveLength(0);
      expect(recRsEdge.paints.filter((p) => p.op === 'fill').length).toBe(
        recFullEdge.paints.filter((p) => p.op === 'fill').length,
      );
    }
  });
});
