import { describe, expect, it } from 'vitest';

import { BATTLE_STAGE_SLOTS, VIEWPORT } from '../src/render/coords';
import { PALETTE } from '../src/render/palette';
import { BattleVfxDirector, type VfxTriggerContext } from '../src/render/vfx';
import { WARM_IVORY_GLOW } from '../src/render/vfxElements';
import type { BattleEventView } from '../src/ui/viewModel';

interface TrackedGradient {
  readonly stops: string[];
  addColorStop(_offset: number, color: string): void;
}

type PaintStyle = string | TrackedGradient;

interface RecordedPaint {
  readonly op: 'fill' | 'stroke';
  readonly style: PaintStyle;
  readonly globalAlpha: number;
  readonly effectiveAlpha: number;
}

interface InternalParticleSlot {
  active: boolean;
  kind: string;
  ageMs: number;
  durationMs: number;
  color: string;
  accentColor: string;
  alpha: number;
  suppressCoreFlare: boolean;
}

interface DirectorInternals {
  particles: InternalParticleSlot[];
  activeParticleCount: number;
  stageEffects: Array<{ kind: string; suppressCoreFlare?: boolean }>;
}

function getInternals(dir: BattleVfxDirector): DirectorInternals {
  return dir as unknown as DirectorInternals;
}

function getActiveParticles(dir: BattleVfxDirector): InternalParticleSlot[] {
  return getInternals(dir).particles.filter((p) => p !== undefined && p.active);
}

function createTrackedGradient(): TrackedGradient {
  const stops: string[] = [];
  return {
    stops,
    addColorStop(_offset: number, color: string): void {
      stops.push(color);
    },
  };
}

function parseColorAlpha(style: PaintStyle): number {
  if (typeof style !== 'string') {
    return 1;
  }
  const rgbaMatch = /rgba\(\s*[\d.]+\s*,\s*[\d.]+\s*,\s*[\d.]+\s*,\s*([\d.]+)\s*\)/i.exec(style);
  if (rgbaMatch?.[1] !== undefined) {
    const parsed = Number.parseFloat(rgbaMatch[1]);
    return Number.isFinite(parsed) ? parsed : 1;
  }
  return 1;
}

function normalizeStyle(style: PaintStyle): string {
  if (typeof style === 'string') {
    return style.trim().toLowerCase().replace(/\s+/g, '');
  }
  return `grad(${style.stops.map((s) => s.trim().toLowerCase()).join('|')})`;
}

function isWarmIvoryColorString(style: string): boolean {
  const normalized = style.trim().toLowerCase().replace(/\s+/g, '');
  return (
    normalized === '#fff6df' ||
    normalized.startsWith('rgba(255,246,223,') ||
    normalized === 'rgb(255,246,223)'
  );
}

function isWarmIvoryStyle(style: PaintStyle): boolean {
  if (typeof style === 'string') {
    return isWarmIvoryColorString(style);
  }
  return style.stops.some((stop) => isWarmIvoryColorString(stop));
}

function createPaintRecorder() {
  const paints: RecordedPaint[] = [];
  interface CtxState {
    globalAlpha: number;
    fillStyle: PaintStyle;
    strokeStyle: PaintStyle;
    lineWidth: number;
  }
  let state: CtxState = {
    globalAlpha: 1,
    fillStyle: '#000000',
    strokeStyle: '#000000',
    lineWidth: 1,
  };
  const stack: CtxState[] = [];
  const noop = (): void => {};

  const record = (op: 'fill' | 'stroke', style: PaintStyle): void => {
    paints.push({
      op,
      style,
      globalAlpha: state.globalAlpha,
      effectiveAlpha: state.globalAlpha * parseColorAlpha(style),
    });
  };

  const ctx = {
    lineCap: 'butt',
    lineJoin: 'miter',
    font: '14px sans-serif',
    textAlign: 'center',
    textBaseline: 'middle',
    get globalAlpha(): number {
      return state.globalAlpha;
    },
    set globalAlpha(v: number) {
      state.globalAlpha = v;
    },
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
    get lineWidth(): number {
      return state.lineWidth;
    },
    set lineWidth(v: number) {
      state.lineWidth = v;
    },
    save(): void {
      stack.push({ ...state });
    },
    restore(): void {
      const prev = stack.pop();
      if (prev !== undefined) {
        state = prev;
      }
    },
    translate: noop,
    rotate: noop,
    scale: noop,
    setTransform: noop,
    resetTransform: noop,
    beginPath: noop,
    closePath: noop,
    moveTo: noop,
    lineTo: noop,
    quadraticCurveTo: noop,
    bezierCurveTo: noop,
    arc: noop,
    ellipse: noop,
    rect: noop,
    roundRect: noop,
    clip: noop,
    setLineDash: noop,
    clearRect: noop,
    drawImage: noop,
    fillText: noop,
    strokeText: noop,
    measureText: (t: string) => ({ width: t.length * 10 }),
    createLinearGradient: () => createTrackedGradient(),
    createRadialGradient: () => createTrackedGradient(),
    fill(): void {
      record('fill', state.fillStyle);
    },
    stroke(): void {
      record('stroke', state.strokeStyle);
    },
    fillRect(): void {
      record('fill', state.fillStyle);
    },
    strokeRect(): void {
      record('stroke', state.strokeStyle);
    },
  } as unknown as CanvasRenderingContext2D;

  return {
    ctx,
    paints,
    saveDepth: (): number => stack.length,
  };
}

function makeEvent(overrides: Partial<BattleEventView> & Pick<BattleEventView, 'id' | 'kind'>): BattleEventView {
  return {
    sourceId: 'ally_1',
    targetId: 'foe_1',
    value: null,
    effectiveness: 'neutral',
    label: '',
    ...overrides,
  };
}

interface ParticleParityScenario {
  readonly name: string;
  readonly expectedFullAlpha: number;
  readonly expectedReducedAlpha: number;
  readonly sameCountInSteadyState: boolean;
  readonly hasIvorySlots: boolean;
  readonly trigger: (dir: BattleVfxDirector) => void;
}

const SCENARIOS: readonly ParticleParityScenario[] = [
  {
    name: 'heal',
    expectedFullAlpha: 0.95,
    expectedReducedAlpha: 0.95 * 0.65, // 0.6175
    sameCountInSteadyState: true,
    hasIvorySlots: false,
    trigger: (dir) => {
      dir.trigger(
        makeEvent({ id: 'aud5_2_heal', kind: 'heal', targetId: 'ally_1', value: 24 }),
        { targetPos: BATTLE_STAGE_SLOTS.allyFront },
      );
    },
  },
  {
    name: 'metal crit',
    expectedFullAlpha: 1,
    expectedReducedAlpha: 0.65,
    sameCountInSteadyState: true,
    hasIvorySlots: true,
    trigger: (dir) => {
      dir.trigger(
        makeEvent({
          id: 'aud5_2_metal_crit',
          kind: 'crit',
          value: 88,
          effectiveness: 'advantage',
          label: '88 暴击 克▲',
        }),
        {
          sourcePos: BATTLE_STAGE_SLOTS.allyFront,
          targetPos: BATTLE_STAGE_SLOTS.foeFront,
          element: 'metal',
          skillTier: 'ultimate',
        },
      );
    },
  },
  {
    name: 'fire advantage hit',
    expectedFullAlpha: 1,
    expectedReducedAlpha: 0.65,
    sameCountInSteadyState: true,
    hasIvorySlots: true,
    trigger: (dir) => {
      dir.trigger(
        makeEvent({
          id: 'aud5_2_fire_adv_hit',
          kind: 'hit',
          value: 52,
          effectiveness: 'advantage',
          label: '52 克▲',
        }),
        {
          sourcePos: BATTLE_STAGE_SLOTS.allyFront,
          targetPos: BATTLE_STAGE_SLOTS.foeFront,
          element: 'fire',
          skillTier: 'heavy',
        },
      );
    },
  },
  {
    name: 'water crit',
    expectedFullAlpha: 1,
    expectedReducedAlpha: 0.65,
    sameCountInSteadyState: true,
    hasIvorySlots: true,
    trigger: (dir) => {
      dir.trigger(
        makeEvent({
          id: 'aud5_2_water_crit',
          kind: 'crit',
          value: 76,
          effectiveness: 'neutral',
          label: '76 暴击',
        }),
        {
          sourcePos: BATTLE_STAGE_SLOTS.allyFront,
          targetPos: BATTLE_STAGE_SLOTS.foeFront,
          element: 'water',
          skillTier: 'heavy',
        },
      );
    },
  },
  {
    name: 'shield_break',
    expectedFullAlpha: 1,
    expectedReducedAlpha: 0.65,
    sameCountInSteadyState: true,
    hasIvorySlots: true,
    trigger: (dir) => {
      dir.trigger(
        makeEvent({ id: 'aud5_2_shield_break', kind: 'shield_break', label: '破盾' }),
        { targetPos: BATTLE_STAGE_SLOTS.foeFront },
      );
    },
  },
  {
    name: 'level_up',
    expectedFullAlpha: 0.96,
    expectedReducedAlpha: 0.96 * 0.65, // 0.624
    sameCountInSteadyState: true,
    hasIvorySlots: true,
    trigger: (dir) => {
      dir.triggerLevelUp(5, BATTLE_STAGE_SLOTS.allyFront, '气血+3 · 攻+1 · 防+1', 0);
    },
  },
  {
    name: 'bind_success',
    expectedFullAlpha: 1,
    expectedReducedAlpha: 0.65,
    sameCountInSteadyState: false,
    hasIvorySlots: false,
    trigger: (dir) => {
      const ctx: VfxTriggerContext = {
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        codexButtonPos: { x: 84, y: 492 },
      };
      dir.trigger(
        makeEvent({ id: 'aud5_2_bind_success', kind: 'bind_success', label: '结契成功' }),
        ctx,
      );
    },
  },
];

describe('[AUD5-2] Reduced-stimulus particle parity (live toggle vs steady-state)', () => {
  it.each(SCENARIOS)(
    '$name: live setReducedStimulus(true) preserves slot fields, avoids double-dimming/0.35 mismatch, keeps inkDeep ivory outlines, and restores alpha on true -> false without ivory pop-back',
    (sc) => {
      const steadyDir = new BattleVfxDirector({
        reducedMotion: false,
        reducedStimulus: true,
        maxParticles: 60,
      });
      const liveDir = new BattleVfxDirector({
        reducedMotion: false,
        reducedStimulus: false,
        maxParticles: 60,
      });

      sc.trigger(steadyDir);
      sc.trigger(liveDir);

      const beforeSlots = getActiveParticles(liveDir).map((p) => ({
        kind: p.kind,
        color: p.color,
        accentColor: p.accentColor,
        alpha: p.alpha,
      }));
      expect(beforeSlots.length, `${sc.name}: must spawn active particles`).toBeGreaterThan(0);
      if (sc.hasIvorySlots) {
        expect(
          beforeSlots.some((p) => p.color === WARM_IVORY_GLOW),
          `${sc.name}: full mode must include WARM_IVORY_GLOW particle slots`,
        ).toBe(true);
      }

      // Live toggle ON while particles are active
      liveDir.setReducedStimulus(true);

      // 1. No destructive in-place mutation of slot color/accentColor/alpha
      const afterToggleSlots = getActiveParticles(liveDir);
      expect(afterToggleSlots.length).toBe(beforeSlots.length);
      for (let i = 0; i < beforeSlots.length; i++) {
        const before = beforeSlots[i]!;
        const after = afterToggleSlots[i]!;
        expect(after.suppressCoreFlare, `${sc.name}[${i}]: live toggle stamps suppressCoreFlare`).toBe(true);
        expect(after.color, `${sc.name}[${i}]: slot.color must NOT be mutated in place`).toBe(before.color);
        expect(after.accentColor, `${sc.name}[${i}]: slot.accentColor must NOT be mutated in place`).toBe(
          before.accentColor,
        );
        expect(after.alpha, `${sc.name}[${i}]: slot.alpha must NOT be mutated in place`).toBe(before.alpha);
      }

      // Advance 16ms (well within fadeIn=1, fadeOut=1 plateau for all particle durations >= 260ms)
      steadyDir.update(0.016);
      liveDir.update(0.016);

      // Verify full-world live-toggled frame emits 0 #FFF6DF (including gradients)
      const liveWorldRec = createPaintRecorder();
      liveDir.draw(liveWorldRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      expect(liveWorldRec.saveDepth()).toBe(0);
      expect(
        liveWorldRec.paints.filter((p) => isWarmIvoryStyle(p.style)),
        `${sc.name}: live setReducedStimulus(true) world draw emits 0 #FFF6DF`,
      ).toHaveLength(0);

      // Isolate pooled particles on both directors for exact parity comparison
      getInternals(steadyDir).stageEffects.length = 0;
      getInternals(liveDir).stageEffects.length = 0;

      const steadyRec = createPaintRecorder();
      const liveRec = createPaintRecorder();
      steadyDir.draw(steadyRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      liveDir.draw(liveRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      expect(steadyRec.saveDepth()).toBe(0);
      expect(liveRec.saveDepth()).toBe(0);

      const steadyFills = steadyRec.paints.filter((p) => p.op === 'fill');
      const liveFills = liveRec.paints.filter((p) => p.op === 'fill');
      expect(steadyFills.length).toBeGreaterThan(0);
      expect(liveFills.length).toBeGreaterThan(0);

      // 2. Zero #FFF6DF particle paints in both steady-state and live-toggle
      expect(
        steadyRec.paints.filter((p) => isWarmIvoryStyle(p.style)),
        `${sc.name}: steady-state reducedStimulus particles emit 0 #FFF6DF`,
      ).toHaveLength(0);
      expect(
        liveRec.paints.filter((p) => isWarmIvoryStyle(p.style)),
        `${sc.name}: live-toggled reducedStimulus particles emit 0 #FFF6DF`,
      ).toHaveLength(0);

      // 3. Exact per-paint alpha (no double-dimming to 0.4225, no 0.35 ivory mismatch)
      for (const fill of steadyFills) {
        expect(
          fill.effectiveAlpha,
          `${sc.name}: steady-state fill alpha must be ${sc.expectedReducedAlpha}`,
        ).toBeCloseTo(sc.expectedReducedAlpha, 6);
      }
      for (const fill of liveFills) {
        expect(
          fill.effectiveAlpha,
          `${sc.name}: live-toggled fill alpha must be ${sc.expectedReducedAlpha}`,
        ).toBeCloseTo(sc.expectedReducedAlpha, 6);
      }

      // 4. Full paint-stream parity where particle counts match
      if (sc.sameCountInSteadyState) {
        expect(liveRec.paints.length, `${sc.name}: live & steady particle paint count match`).toBe(
          steadyRec.paints.length,
        );
        for (let i = 0; i < liveRec.paints.length; i++) {
          const lp = liveRec.paints[i]!;
          const sp = steadyRec.paints[i]!;
          expect(lp.op, `${sc.name}: paint[${i}] op parity`).toBe(sp.op);
          expect(normalizeStyle(lp.style), `${sc.name}: paint[${i}] color parity`).toBe(
            normalizeStyle(sp.style),
          );
          expect(lp.effectiveAlpha, `${sc.name}: paint[${i}] alpha parity`).toBeCloseTo(
            sp.effectiveAlpha,
            6,
          );
        }
      }

      // 5. Ivory-slotted particles map outline stroke to PALETTE.inkDeep (preserving dark outline contrast)
      if (sc.hasIvorySlots) {
        const inkDeepNorm = PALETTE.inkDeep.toLowerCase();
        for (let slotIdx = 0; slotIdx < beforeSlots.length; slotIdx++) {
          if (beforeSlots[slotIdx]!.color !== WARM_IVORY_GLOW) {
            continue;
          }
          // Every active particle kind in these scenarios emits exactly 1 fill followed by 1 outline stroke when suppressed
          const fillPaint = liveRec.paints[slotIdx * 2];
          const strokePaint = liveRec.paints[slotIdx * 2 + 1];
          expect(fillPaint?.op).toBe('fill');
          expect(strokePaint?.op).toBe('stroke');
          expect(
            normalizeStyle(strokePaint!.style),
            `${sc.name}[${slotIdx}]: ivory-slotted particle must outline with PALETTE.inkDeep`,
          ).toBe(inkDeepNorm);
          expect(
            normalizeStyle(fillPaint!.style),
            `${sc.name}[${slotIdx}]: ivory-slotted particle fill must contrast with outline`,
          ).not.toBe(normalizeStyle(strokePaint!.style));
        }
      }

      // 6. Live toggle back (true -> false) restores original full alpha WITHOUT #FFF6DF pop-back
      liveDir.setReducedStimulus(false);
      liveDir.update(0.016);
      const restoredRec = createPaintRecorder();
      liveDir.draw(restoredRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      expect(restoredRec.saveDepth()).toBe(0);

      const restoredFills = restoredRec.paints.filter((p) => p.op === 'fill');
      expect(restoredFills.length).toBe(liveFills.length);
      expect(
        restoredRec.paints.filter((p) => isWarmIvoryStyle(p.style)),
        `${sc.name}: toggling true -> false must NOT pop particles back to #FFF6DF`,
      ).toHaveLength(0);
      for (const fill of restoredFills) {
        expect(
          fill.effectiveAlpha,
          `${sc.name}: toggling true -> false must restore full alpha ${sc.expectedFullAlpha}`,
        ).toBeCloseTo(sc.expectedFullAlpha, 6);
      }
      if (sc.hasIvorySlots) {
        const inkDeepNorm = PALETTE.inkDeep.toLowerCase();
        for (let slotIdx = 0; slotIdx < beforeSlots.length; slotIdx++) {
          if (beforeSlots[slotIdx]!.color !== WARM_IVORY_GLOW) {
            continue;
          }
          const strokePaint = restoredRec.paints[slotIdx * 2 + 1];
          expect(strokePaint?.op).toBe('stroke');
          expect(
            normalizeStyle(strokePaint!.style),
            `${sc.name}[${slotIdx}]: ivory-slotted outline stays PALETTE.inkDeep after true -> false`,
          ).toBe(inkDeepNorm);
        }
      }
    },
  );

  it('keeps steady-state reducedStimulus level_up (0.624) & bind_success (0.65) un-double-dimmed while preserving <3Hz governor 0.65 base dimming in both modes', () => {
    // 1. Fresh steady-state reducedStimulus: true (NOT governor-suppressed)
    const rsLevelUp = new BattleVfxDirector({ reducedMotion: false, reducedStimulus: true });
    rsLevelUp.triggerLevelUp(7, BATTLE_STAGE_SLOTS.allyFront, '气血+3', 0);
    const rsLevelSlots = getActiveParticles(rsLevelUp);
    expect(rsLevelSlots.length).toBe(14);
    for (const s of rsLevelSlots) {
      expect(s.alpha).toBeCloseTo(0.96, 6);
      expect(s.suppressCoreFlare).toBe(true);
    }
    rsLevelUp.update(0.016);
    getInternals(rsLevelUp).stageEffects.length = 0;
    const rsLevelRec = createPaintRecorder();
    rsLevelUp.draw(rsLevelRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    for (const p of rsLevelRec.paints.filter((op) => op.op === 'fill')) {
      expect(p.effectiveAlpha).toBeCloseTo(0.96 * 0.65, 6);
    }

    const rsBind = new BattleVfxDirector({ reducedMotion: false, reducedStimulus: true });
    rsBind.trigger(
      makeEvent({ id: 'aud5_2_rs_bind_fresh', kind: 'bind_success' }),
      { targetPos: BATTLE_STAGE_SLOTS.foeFront, codexButtonPos: { x: 84, y: 492 } },
    );
    const rsBindSlots = getActiveParticles(rsBind);
    expect(rsBindSlots.length).toBe(6);
    for (const s of rsBindSlots) {
      expect(s.alpha).toBeCloseTo(1, 6);
      expect(s.suppressCoreFlare).toBe(true);
    }
    rsBind.update(0.016);
    getInternals(rsBind).stageEffects.length = 0;
    const rsBindRec = createPaintRecorder();
    rsBind.draw(rsBindRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    for (const p of rsBindRec.paints.filter((op) => op.op === 'fill')) {
      expect(p.effectiveAlpha).toBeCloseTo(0.65, 6);
    }

    // 2. <3Hz governor suppression inside (30ms, 334ms) refractory band STILL applies 0.65 base alpha in BOTH modes
    for (const reducedStimulus of [false, true]) {
      const expectedFillAlpha = reducedStimulus ? 0.65 * 0.65 : 0.65;

      // level_up under <3Hz governor suppression
      const lvDir = new BattleVfxDirector({ reducedMotion: false, reducedStimulus });
      lvDir.trigger(
        makeEvent({ id: `aud5_2_gov_lv_seed_${String(reducedStimulus)}`, kind: 'crit', value: 75 }),
        {
          sourcePos: BATTLE_STAGE_SLOTS.allyFront,
          targetPos: BATTLE_STAGE_SLOTS.foeFront,
          element: 'fire',
        },
      );
      lvDir.update(0.15); // 150ms into refractory window (30ms < 150ms < 334ms)
      expect(lvDir.wouldExceedFlashRateAt(0)).toBe(true);
      // Clear seed crit particles & stageEffects while keeping flash-clock history intact
      for (const p of getInternals(lvDir).particles) {
        if (p !== undefined) p.active = false;
      }
      getInternals(lvDir).activeParticleCount = 0;
      getInternals(lvDir).stageEffects.length = 0;

      lvDir.triggerLevelUp(8, BATTLE_STAGE_SLOTS.allyFront, '全属性+1', 0);
      const govLvSlots = getActiveParticles(lvDir);
      expect(govLvSlots.length).toBe(14);
      for (const s of govLvSlots) {
        expect(s.alpha, `governor-suppressed level_up slot.alpha (rs=${String(reducedStimulus)})`).toBeCloseTo(
          0.65,
          6,
        );
        expect(s.suppressCoreFlare).toBe(true);
      }
      lvDir.update(0.016);
      getInternals(lvDir).stageEffects.length = 0;
      const govLvRec = createPaintRecorder();
      lvDir.draw(govLvRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      expect(govLvRec.paints.filter((p) => isWarmIvoryStyle(p.style))).toHaveLength(0);
      for (const fill of govLvRec.paints.filter((p) => p.op === 'fill')) {
        expect(fill.effectiveAlpha).toBeCloseTo(expectedFillAlpha, 6);
      }

      // bind_success under <3Hz governor suppression
      const bsDir = new BattleVfxDirector({ reducedMotion: false, reducedStimulus });
      bsDir.trigger(
        makeEvent({ id: `aud5_2_gov_bs_seed_${String(reducedStimulus)}`, kind: 'crit', value: 75 }),
        {
          sourcePos: BATTLE_STAGE_SLOTS.allyFront,
          targetPos: BATTLE_STAGE_SLOTS.foeFront,
          element: 'metal',
        },
      );
      bsDir.update(0.15);
      expect(bsDir.wouldExceedFlashRateAt(0)).toBe(true);
      for (const p of getInternals(bsDir).particles) {
        if (p !== undefined) p.active = false;
      }
      getInternals(bsDir).activeParticleCount = 0;
      getInternals(bsDir).stageEffects.length = 0;

      bsDir.trigger(
        makeEvent({ id: `aud5_2_gov_bs_${String(reducedStimulus)}`, kind: 'bind_success' }),
        { targetPos: BATTLE_STAGE_SLOTS.foeFront, codexButtonPos: { x: 84, y: 492 } },
      );
      const govBsSlots = getActiveParticles(bsDir);
      expect(govBsSlots.length).toBe(reducedStimulus ? 6 : 28);
      for (const s of govBsSlots) {
        expect(s.alpha, `governor-suppressed bind_success slot.alpha (rs=${String(reducedStimulus)})`).toBeCloseTo(
          0.65,
          6,
        );
        expect(s.suppressCoreFlare).toBe(true);
      }
      bsDir.update(0.016);
      getInternals(bsDir).stageEffects.length = 0;
      const govBsRec = createPaintRecorder();
      bsDir.draw(govBsRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      expect(govBsRec.paints.filter((p) => isWarmIvoryStyle(p.style))).toHaveLength(0);
      for (const fill of govBsRec.paints.filter((p) => p.op === 'fill')) {
        expect(fill.effectiveAlpha).toBeCloseTo(expectedFillAlpha, 6);
      }
    }
  });

  it('preserves locked steady-state reducedStimulus contracts (comfortFills === fullFills on fire crit & damped frost_ring ivory <= 0.36 on shield_break)', () => {
    // 1. comfortFills === fullFills on fire crit
    const fullDir = new BattleVfxDirector({ reducedMotion: false, reducedStimulus: false });
    const comfortDir = new BattleVfxDirector({ reducedMotion: false, reducedStimulus: true });
    const critEv = makeEvent({ id: 'aud5_2_contract_fire_crit', kind: 'crit', value: 90 });
    const critCtx: VfxTriggerContext = {
      sourcePos: BATTLE_STAGE_SLOTS.allyFront,
      targetPos: BATTLE_STAGE_SLOTS.foeFront,
      element: 'fire',
      skillTier: 'ultimate',
    };
    fullDir.trigger(critEv, critCtx);
    comfortDir.trigger(critEv, critCtx);

    const fullRec = createPaintRecorder();
    const comfortRec = createPaintRecorder();
    fullDir.draw(fullRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    comfortDir.draw(comfortRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');

    const fullFills = fullRec.paints.filter((p) => p.op === 'fill').length;
    const comfortFills = comfortRec.paints.filter((p) => p.op === 'fill').length;
    expect(fullFills).toBeGreaterThan(0);
    expect(comfortFills).toBe(fullFills);

    // 2. damped frost_ring ivory (<= 0.36) on shield_break under steady-state reducedStimulus: true
    const rsFrost = new BattleVfxDirector({ reducedMotion: false, reducedStimulus: true });
    rsFrost.trigger(
      makeEvent({ id: 'aud5_2_contract_frost_ring', kind: 'shield_break', label: '破盾' }),
      { targetPos: BATTLE_STAGE_SLOTS.foeFront },
    );
    rsFrost.update(0.15);
    const rsFrostRec = createPaintRecorder();
    rsFrost.draw(rsFrostRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    const ivoryPaints = rsFrostRec.paints.filter((p) => isWarmIvoryStyle(p.style));
    expect(ivoryPaints.length).toBeGreaterThan(0);
    for (const p of ivoryPaints) {
      expect(p.effectiveAlpha).toBeLessThanOrEqual(0.36);
    }
  });
});
