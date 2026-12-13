import { describe, expect, it } from 'vitest';
import { BATTLE_STAGE_SLOTS, VIEWPORT } from '../src/render/coords';
import type { SkillVisualTier } from '../src/render/fxSkillCatalog';
import { PALETTE, withAlpha, type ElementId } from '../src/render/palette';
import { BattleVfxDirector } from '../src/render/vfx';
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
  secondaryColor: string;
  suppressCoreFlare?: boolean;
}

interface DirectorInternals {
  stageEffects: StageEffectInternal[];
}

function getInternals(dir: BattleVfxDirector): DirectorInternals {
  return dir as unknown as DirectorInternals;
}

function isolateImpactFlash(dir: BattleVfxDirector): StageEffectInternal[] {
  const internals = getInternals(dir);
  internals.stageEffects = internals.stageEffects.filter((fx) => fx.kind === 'impact_flash');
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
  let radialGradientCalls = 0;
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
      radialGradientCalls += 1;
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
    get radialGradientCalls(): number {
      return radialGradientCalls;
    },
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

interface TriggerScenario {
  readonly label: string;
  readonly event: BattleEventView;
  readonly element?: ElementId;
  readonly skillTier?: SkillVisualTier;
}

const IMPACT_FLASH_SCENARIOS: readonly TriggerScenario[] = [
  {
    label: 'hit (fire advantage)',
    event: {
      id: 'r27_hit_fire_adv',
      kind: 'hit',
      sourceId: 'ally_1',
      targetId: 'foe_1',
      value: 44,
      effectiveness: 'advantage',
      label: '44 克▲',
    },
    element: 'fire',
    skillTier: 'heavy',
  },
  {
    label: 'hit (water neutral default)',
    event: {
      id: 'r27_hit_water_default',
      kind: 'hit',
      sourceId: 'ally_1',
      targetId: 'foe_1',
      value: 32,
      effectiveness: 'neutral',
      label: '32',
    },
    element: 'water',
  },
  {
    label: 'crit (metal ultimate)',
    event: {
      id: 'r27_crit_metal_ult',
      kind: 'crit',
      sourceId: 'ally_1',
      targetId: 'foe_1',
      value: 88,
      effectiveness: 'advantage',
      label: '88 暴击 克▲',
    },
    element: 'metal',
    skillTier: 'ultimate',
  },
  {
    label: 'shield_break',
    event: {
      id: 'r27_shield_break',
      kind: 'shield_break',
      sourceId: 'ally_1',
      targetId: 'foe_1',
      value: null,
      effectiveness: 'neutral',
      label: '破盾',
    },
  },
];

function triggerScenario(dir: BattleVfxDirector, sc: TriggerScenario): void {
  dir.trigger(sc.event, {
    sourcePos: BATTLE_STAGE_SLOTS.allyFront,
    targetPos: BATTLE_STAGE_SLOTS.foeFront,
    element: sc.element,
    skillTier: sc.skillTier,
  });
}

describe('[R27-3][P1] drawImpactFlash reducedStimulus #FFF6DF leak, live-toggle parity, and comfortFills === fullFills', () => {
  it('emits 0 #FFF6DF paints and 0 radial gradients from impact_flash under steady-state reducedStimulus across hit, crit, and shield_break', () => {
    for (const sc of IMPACT_FLASH_SCENARIOS) {
      const dir = new BattleVfxDirector({
        reducedMotion: false,
        reducedStimulus: true,
        maxParticles: 0,
      });
      triggerScenario(dir, sc);

      const flashes = isolateImpactFlash(dir);
      expect(flashes.length, `${sc.label}: expected 1 spawned impact_flash`).toBe(1);

      dir.update(0.016);
      const rec16 = createRecorder();
      dir.draw(rec16.ctx, VIEWPORT.width, VIEWPORT.height, 'world');

      expect(rec16.radialGradientCalls, `${sc.label} t=16ms: 0 createRadialGradient`).toBe(0);
      const ivoryPaints16 = rec16.paints.filter((p) => isWarmIvoryStyle(p.style));
      expect(ivoryPaints16, `${sc.label} t=16ms: 0 #FFF6DF fills/strokes`).toHaveLength(0);

      const fills16 = rec16.paints.filter((p) => p.op === 'fill');
      const strokes16 = rec16.paints.filter((p) => p.op === 'stroke');
      expect(fills16.length, `${sc.label} t=16ms: 1 gentle non-ivory core fill`).toBe(1);
      expect(strokes16.length, `${sc.label} t=16ms: 2 non-ivory strokes (ring + cross)`).toBe(2);
      expect(
        extractEffectiveAlpha(fills16[0]!),
        `${sc.label} t=16ms: damped core fill alpha must remain <= 0.15`,
      ).toBeLessThanOrEqual(0.15);

      // Advance into decay phase: geometry stays statically frozen while alpha smoothly decays, still 0 #FFF6DF
      dir.update(0.044); // t = 60ms
      const rec60 = createRecorder();
      dir.draw(rec60.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      expect(rec60.radialGradientCalls, `${sc.label} t=60ms: 0 createRadialGradient`).toBe(0);
      expect(
        rec60.paints.filter((p) => isWarmIvoryStyle(p.style)),
        `${sc.label} t=60ms: 0 #FFF6DF fills/strokes`,
      ).toHaveLength(0);
      expect(rec60.arcs, `${sc.label}: arc geometry must remain frozen under reducedStimulus`).toEqual(
        rec16.arcs,
      );
      expect(rec60.lines, `${sc.label}: cross geometry must remain frozen under reducedStimulus`).toEqual(
        rec16.lines,
      );
      const fills60 = rec60.paints.filter((p) => p.op === 'fill');
      expect(fills60.length).toBe(1);
      expect(extractEffectiveAlpha(fills60[0]!)).toBeLessThan(extractEffectiveAlpha(fills16[0]!));
    }
  });

  it('maintains exact 1:1 impact_flash paint, fill, and geometry parity between steady-state reducedStimulus and live setReducedStimulus(true)', () => {
    for (const sc of IMPACT_FLASH_SCENARIOS) {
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

      triggerScenario(steadyDir, sc);
      triggerScenario(liveDir, sc);
      liveDir.setReducedStimulus(true);

      expect(isolateImpactFlash(steadyDir).length).toBe(1);
      expect(isolateImpactFlash(liveDir).length).toBe(1);

      for (const dt of [0.016, 0.044]) {
        steadyDir.update(dt);
        liveDir.update(dt);

        const steadyRec = createRecorder();
        const liveRec = createRecorder();
        steadyDir.draw(steadyRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
        liveDir.draw(liveRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');

        expect(steadyRec.radialGradientCalls, `${sc.label} dt=${dt}: steady 0 radial gradients`).toBe(0);
        expect(liveRec.radialGradientCalls, `${sc.label} dt=${dt}: live 0 radial gradients`).toBe(0);
        expect(steadyRec.paints.filter((p) => isWarmIvoryStyle(p.style))).toHaveLength(0);
        expect(liveRec.paints.filter((p) => isWarmIvoryStyle(p.style))).toHaveLength(0);

        expect(steadyRec.paints, `${sc.label} dt=${dt}: 1:1 paint ops/styles/alphas parity`).toEqual(
          liveRec.paints,
        );
        expect(steadyRec.arcs, `${sc.label} dt=${dt}: 1:1 arc parity`).toEqual(liveRec.arcs);
        expect(steadyRec.lines, `${sc.label} dt=${dt}: 1:1 line parity`).toEqual(liveRec.lines);
      }
    }
  });

  it('falls back to PALETTE.amberPrimary (0 #FFF6DF) even if an impact_flash carries WARM_IVORY_GLOW as secondaryColor under reducedStimulus', () => {
    const dir = new BattleVfxDirector({
      reducedMotion: false,
      reducedStimulus: true,
      maxParticles: 0,
    });
    triggerScenario(dir, IMPACT_FLASH_SCENARIOS[0]!);
    const flashes = isolateImpactFlash(dir);
    expect(flashes.length).toBe(1);
    flashes[0]!.secondaryColor = '#FFF6DF';

    dir.update(0.016);
    const rec = createRecorder();
    dir.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');

    expect(rec.paints.length).toBe(3);
    expect(rec.paints.filter((p) => isWarmIvoryStyle(p.style))).toHaveLength(0);
    const expectedAmberRgbPrefix = withAlpha(PALETTE.amberPrimary, 1).replace(/,\s*1(?:\.0+)?\)$/, ',');
    for (const p of rec.paints) {
      expect(typeof p.style).toBe('string');
      expect(p.style as string).toContain(expectedAmberRgbPrefix);
    }
  });

  it('preserves full-mode comfortFills === fullFills across hit, crit, and shield_break while keeping full-mode radial glare and governor-suppressed 0-fill contracts intact', () => {
    // 1. comfortFills === fullFills with full particle pool active
    for (const sc of IMPACT_FLASH_SCENARIOS) {
      const fullVfx = new BattleVfxDirector({ reducedMotion: false, reducedStimulus: false });
      const comfortVfx = new BattleVfxDirector({ reducedMotion: false, reducedStimulus: true });
      triggerScenario(fullVfx, sc);
      triggerScenario(comfortVfx, sc);
      fullVfx.update(0.016);
      comfortVfx.update(0.016);

      const fullRec = createRecorder();
      const comfortRec = createRecorder();
      fullVfx.draw(fullRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      comfortVfx.draw(comfortRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');

      const fullFills = fullRec.paints.filter((p) => p.op === 'fill').length;
      const comfortFills = comfortRec.paints.filter((p) => p.op === 'fill').length;
      expect(comfortFills, `${sc.label}: comfortFills must equal fullFills`).toBe(fullFills);
    }

    // 2. Full-mode unsuppressed impact_flash still uses warm ivory-gold radial gradient burst (1 fill + 2 ivory strokes)
    const fullDir = new BattleVfxDirector({
      reducedMotion: false,
      reducedStimulus: false,
      maxParticles: 0,
    });
    triggerScenario(fullDir, IMPACT_FLASH_SCENARIOS[2]!);
    expect(isolateImpactFlash(fullDir).length).toBe(1);
    fullDir.update(0.016);
    const fullFlashRec = createRecorder();
    fullDir.draw(fullFlashRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');

    expect(fullFlashRec.radialGradientCalls).toBe(1);
    const fullFlashFills = fullFlashRec.paints.filter((p) => p.op === 'fill');
    expect(fullFlashFills).toHaveLength(1);
    expect(isWarmIvoryStyle(fullFlashFills[0]!.style)).toBe(true);
    expect(fullFlashRec.paints.filter((p) => p.op === 'stroke' && isWarmIvoryStyle(p.style))).toHaveLength(2);

    // 3. Full-mode governor-suppressed impact_flash (suppressCoreFlare === true, reducedStimulus === false):
    //    must keep 0 fills, 0 radial gradients, 0 #FFF6DF, 2 non-ivory strokes
    const govDir = new BattleVfxDirector({
      reducedMotion: false,
      reducedStimulus: false,
      maxParticles: 0,
    });
    triggerScenario(govDir, IMPACT_FLASH_SCENARIOS[2]!);
    const govFlashes = isolateImpactFlash(govDir);
    expect(govFlashes).toHaveLength(1);
    govFlashes[0]!.suppressCoreFlare = true;
    govDir.update(0.016);
    const govRec = createRecorder();
    govDir.draw(govRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');

    expect(govRec.radialGradientCalls).toBe(0);
    expect(govRec.paints.filter((p) => p.op === 'fill')).toHaveLength(0);
    expect(govRec.paints.filter((p) => p.op === 'stroke')).toHaveLength(2);
    expect(govRec.paints.filter((p) => isWarmIvoryStyle(p.style))).toHaveLength(0);

    // 4. Live toggle full -> reducedStimulus -> full stays suppressed with 0 fills & 0 #FFF6DF
    const toggleBackDir = new BattleVfxDirector({
      reducedMotion: false,
      reducedStimulus: false,
      maxParticles: 0,
    });
    triggerScenario(toggleBackDir, IMPACT_FLASH_SCENARIOS[2]!);
    expect(isolateImpactFlash(toggleBackDir)).toHaveLength(1);
    toggleBackDir.setReducedStimulus(true);
    toggleBackDir.setReducedStimulus(false);
    toggleBackDir.update(0.016);
    const toggleBackRec = createRecorder();
    toggleBackDir.draw(toggleBackRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');

    expect(toggleBackRec.radialGradientCalls).toBe(0);
    expect(toggleBackRec.paints.filter((p) => p.op === 'fill')).toHaveLength(0);
    expect(toggleBackRec.paints.filter((p) => isWarmIvoryStyle(p.style))).toHaveLength(0);

    // 5. Explicit reducedMotion suppresses impact_flash completely (0 spawned, 0 fills, 0 gradients)
    const rmDir = new BattleVfxDirector({
      reducedMotion: true,
      reducedStimulus: true,
      maxParticles: 0,
    });
    triggerScenario(rmDir, IMPACT_FLASH_SCENARIOS[2]!);
    expect(isolateImpactFlash(rmDir)).toHaveLength(0);
    rmDir.update(0.016);
    const rmRec = createRecorder();
    rmDir.draw(rmRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    expect(rmRec.paints).toHaveLength(0);
    expect(rmRec.radialGradientCalls).toBe(0);
  });
});
