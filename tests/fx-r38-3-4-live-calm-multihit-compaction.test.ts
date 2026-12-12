import { describe, expect, it } from 'vitest';

import { BATTLE_STAGE_SLOTS, VIEWPORT } from '../src/render/coords';
import { PALETTE, type ElementId } from '../src/render/palette';
import { BattleVfxDirector, type UnitVfxTransform } from '../src/render/vfx';
import type { BattleEventKind, BattleEventView } from '../src/ui/viewModel';

interface InternalStageEffect {
  kind: string;
  ageMs: number;
  durationMs: number;
  x: number;
  y: number;
  sourceX: number;
  sourceY: number;
  color: string;
  secondaryColor: string;
  angle: number;
  scale: number;
  targetId: string | null;
  sourceId?: string | null;
  isHeavy: boolean;
  element?: ElementId | null;
  skillTier?: string;
  isDetonate?: boolean;
  isCrit?: boolean;
  isDisadvantage?: boolean;
  hasShieldOverlay?: boolean;
  suppressCoreFlare?: boolean;
  multiHitIndex?: number;
  isMultiHitFollowUpShield?: boolean;
  arcCurvature?: number;
  strikeTiltOffsetRad?: number;
}

interface InternalUnitMotion {
  unitId: string;
  kind: string;
  ageMs: number;
  durationMs: number;
  delayMs: number;
  distance: number;
  isMultiHit?: boolean;
}

interface InternalPendingHitstop {
  delayRemainingMs: number;
  durationMs: number;
}

interface InternalMultiHitBurstState {
  startClockMs: number;
  claimed: boolean;
  critHitstopExecuted: boolean;
}

interface InternalParticleSlot {
  active: boolean;
  kind: string;
  ageMs: number;
}

interface DirectorInternals {
  stageEffects: InternalStageEffect[];
  unitMotions: InternalUnitMotion[];
  pendingHitstops: InternalPendingHitstop[];
  multiHitCritHitstopBursts: Map<string, InternalMultiHitBurstState>;
  hitFlashes: unknown[];
  shakes: unknown[];
  particles: InternalParticleSlot[];
  activeParticleCount: number;
}

const IDENTITY_TRANSFORM: UnitVfxTransform = {
  offsetX: 0,
  offsetY: 0,
  scaleX: 1,
  scaleY: 1,
  hitFlash: 0,
  alpha: 1,
};

function getInternals(dir: BattleVfxDirector): DirectorInternals {
  return dir as unknown as DirectorInternals;
}

function makeEvent(
  overrides: Partial<BattleEventView> & { readonly id: string; readonly kind: BattleEventKind },
): BattleEventView {
  return {
    sourceId: 'ally_1',
    targetId: 'foe_1',
    value: 28,
    effectiveness: 'neutral',
    label: '',
    ...overrides,
  };
}

interface TrackedGradient {
  readonly stops: string[];
  addColorStop(_offset: number, color: string): void;
}

type PaintStyle = string | TrackedGradient;

interface RecordedPaint {
  readonly op: 'fill' | 'stroke';
  readonly style: PaintStyle;
  readonly effectiveAlpha: number;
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
  const geomOps: string[] = [];
  const state = {
    globalAlpha: 1,
    fillStyle: '#000000' as PaintStyle,
    strokeStyle: '#000000' as PaintStyle,
    lineWidth: 1,
  };
  const stack: Array<typeof state> = [];
  const noop = (): void => {};

  const record = (op: 'fill' | 'stroke', style: PaintStyle): void => {
    paints.push({
      op,
      style,
      effectiveAlpha: state.globalAlpha * parseColorAlpha(style),
    });
  };

  const makeGrad = (): TrackedGradient => {
    const stops: string[] = [];
    return {
      stops,
      addColorStop(_offset: number, color: string): void {
        stops.push(color);
      },
    };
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
        state.globalAlpha = prev.globalAlpha;
        state.fillStyle = prev.fillStyle;
        state.strokeStyle = prev.strokeStyle;
        state.lineWidth = prev.lineWidth;
      }
    },
    translate(x: number, y: number): void {
      geomOps.push(`translate(${x.toFixed(3)},${y.toFixed(3)})`);
    },
    rotate(rad: number): void {
      geomOps.push(`rotate(${rad.toFixed(4)})`);
    },
    scale(sx: number, sy: number): void {
      geomOps.push(`scale(${sx.toFixed(3)},${sy.toFixed(3)})`);
    },
    setTransform: noop,
    resetTransform: noop,
    beginPath: noop,
    closePath: noop,
    moveTo(x: number, y: number): void {
      geomOps.push(`moveTo(${x.toFixed(3)},${y.toFixed(3)})`);
    },
    lineTo(x: number, y: number): void {
      geomOps.push(`lineTo(${x.toFixed(3)},${y.toFixed(3)})`);
    },
    quadraticCurveTo: noop,
    bezierCurveTo: noop,
    arc(x: number, y: number, r: number, sa: number, ea: number): void {
      geomOps.push(
        `arc(${x.toFixed(3)},${y.toFixed(3)},${r.toFixed(3)},${sa.toFixed(3)},${ea.toFixed(3)})`,
      );
    },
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
    createLinearGradient: () => makeGrad(),
    createRadialGradient: () => makeGrad(),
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
    geomOps,
    fills: () => paints.filter((p) => p.op === 'fill'),
    strokes: () => paints.filter((p) => p.op === 'stroke'),
    saveDepth: (): number => stack.length,
  };
}

function isolateStageKind(dir: BattleVfxDirector, kind: string): void {
  const internals = getInternals(dir);
  internals.stageEffects = internals.stageEffects.filter((e) => e.kind === kind);
  internals.activeParticleCount = 0;
  for (const p of internals.particles) {
    if (p !== undefined) {
      p.active = false;
    }
  }
}

describe('[R38-3][P1] Live setReducedMotion(true) merges queued multi-hit shield overlays and prunes/clamps multi-hit lunge/recoil', () => {
  it('matches steady-state reducedMotion 1:1 for a delayed 3-hit crit burst (50/95/140ms) with shieldAbsorbed > 0', () => {
    const steadyDir = new BattleVfxDirector({ reducedMotion: true, maxParticles: 80 });
    const liveDir = new BattleVfxDirector({ reducedMotion: false, maxParticles: 80 });

    const delays = [50, 95, 140] as const;
    for (let i = 0; i < delays.length; i += 1) {
      const ev = makeEvent({
        id: `r38_3_crit_abs_${i}`,
        kind: 'crit',
        sourceId: 'ally_1',
        targetId: 'foe_1',
        value: 36,
      });
      const ctx = {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'fire' as const,
        skillTier: 'heavy' as const,
        delayMs: delays[i],
        multiHitIndex: i,
        multiHitTotal: 3,
        shieldAbsorbed: 12 + i * 8,
      };
      steadyDir.trigger(ev, ctx);
      liveDir.trigger(ev, ctx);
    }

    const steadyInt = getInternals(steadyDir);
    const liveInt = getInternals(liveDir);

    // Pre-toggle full mode queues 3 shield_absorb overlays (hits 1-2 tagged follow-up),
    // 1 multi-hit 44px lunge, and a 20px / 160ms Hit #0 recoil.
    const preLiveShields = liveInt.stageEffects.filter((fx) => fx.kind === 'shield_absorb');
    expect(preLiveShields).toHaveLength(3);
    expect(preLiveShields[0]!.isMultiHitFollowUpShield).toBeUndefined();
    expect(preLiveShields[1]!.isMultiHitFollowUpShield).toBe(true);
    expect(preLiveShields[2]!.isMultiHitFollowUpShield).toBe(true);
    expect(liveInt.unitMotions.filter((m) => m.kind === 'lunge')).toHaveLength(1);
    expect(liveInt.unitMotions.find((m) => m.kind === 'lunge')?.distance).toBe(44);
    expect(liveInt.unitMotions.find((m) => m.kind === 'recoil' && m.delayMs === 50)?.distance).toBe(
      20,
    );
    expect(
      liveInt.unitMotions.find((m) => m.kind === 'recoil' && m.delayMs === 50)?.durationMs,
    ).toBe(160);

    // Steady-state reducedMotion has strictly 1 merged shield_absorb, 0 lunge, and 8px / 110ms recoils.
    const steadyShields = steadyInt.stageEffects.filter((fx) => fx.kind === 'shield_absorb');
    expect(steadyShields).toHaveLength(1);
    expect(steadyInt.unitMotions.filter((m) => m.kind === 'lunge')).toHaveLength(0);
    for (const m of steadyInt.unitMotions.filter((u) => u.kind === 'recoil')) {
      expect(m.distance).toBe(8);
      expect(m.durationMs).toBe(110);
    }

    // Advance 20ms (still before t = 50ms) and live-toggle reducedMotion ON.
    steadyDir.update(0.02);
    liveDir.update(0.02);
    liveDir.setReducedMotion(true);

    const postLiveShields = liveInt.stageEffects.filter((fx) => fx.kind === 'shield_absorb');
    expect(
      postLiveShields,
      'live setReducedMotion(true) must merge queued staggered 3-hit shield_absorb overlays to 1',
    ).toHaveLength(1);
    expect(postLiveShields[0]!.ageMs).toBeCloseTo(steadyShields[0]!.ageMs, 4);
    expect(postLiveShields[0]!.durationMs).toBeCloseTo(steadyShields[0]!.durationMs, 4);
    expect(postLiveShields[0]!.scale).toBeCloseTo(steadyShields[0]!.scale, 4);
    expect(postLiveShields[0]!.suppressCoreFlare).toBe(true);

    expect(
      liveInt.unitMotions.filter((m) => m.kind === 'lunge'),
      'live setReducedMotion(true) must prune queued multi-hit lunge',
    ).toHaveLength(0);
    const liveRecoils = liveInt.unitMotions.filter((m) => m.kind === 'recoil');
    expect(liveRecoils).toHaveLength(3);
    for (const r of liveRecoils) {
      expect(r.distance, 'queued multi-hit recoil clamped to 8px').toBe(8);
      expect(r.durationMs, 'queued multi-hit recoil clamped to 110ms').toBe(110);
    }
    expect(liveInt.pendingHitstops).toHaveLength(0);
    expect(liveInt.multiHitCritHitstopBursts.size).toBe(0);
    expect(liveInt.hitFlashes).toHaveLength(0);
    expect(liveInt.stageEffects.filter((fx) => fx.kind === 'impact_flash')).toHaveLength(0);
    expect(liveDir.getActiveParticleCount()).toBe(0);

    // Idempotent second call keeps exact same merged state.
    liveDir.setReducedMotion(true);
    expect(liveInt.stageEffects.filter((fx) => fx.kind === 'shield_absorb')).toHaveLength(1);
    expect(liveInt.unitMotions.filter((m) => m.kind === 'lunge')).toHaveLength(0);

    // Step across 50..250ms impact window and assert 1:1 unit transform parity with steady-state reducedMotion.
    for (let step = 0; step < 12; step += 1) {
      steadyDir.update(0.02);
      liveDir.update(0.02);
      expect(liveDir.getHitstopRemainingMs()).toBe(0);
      expect(liveDir.getCameraOffset()).toEqual({ x: 0, y: 0 });
      expect(liveDir.getUnitTransform('ally_1')).toEqual(IDENTITY_TRANSFORM);
      expect(liveDir.getUnitTransform('foe_1')).toEqual(steadyDir.getUnitTransform('foe_1'));
      expect(liveDir.getUnitTransform('foe_1').hitFlash).toBe(0);
    }

    // Rendered stroke-only shield_absorb parity at t = 160ms (fresh directors stepped cleanly to 160ms).
    const renderSteady = new BattleVfxDirector({ reducedMotion: true, maxParticles: 80 });
    const renderLive = new BattleVfxDirector({ reducedMotion: false, maxParticles: 80 });
    for (let i = 0; i < delays.length; i += 1) {
      const ev = makeEvent({
        id: `r38_3_render_abs_${i}`,
        kind: 'crit',
        sourceId: 'ally_1',
        targetId: 'foe_1',
        value: 36,
      });
      const ctx = {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'fire' as const,
        skillTier: 'heavy' as const,
        delayMs: delays[i],
        multiHitIndex: i,
        multiHitTotal: 3,
        shieldAbsorbed: 12 + i * 8,
      };
      renderSteady.trigger(ev, ctx);
      renderLive.trigger(ev, ctx);
    }
    renderSteady.update(0.02);
    renderLive.update(0.02);
    renderLive.setReducedMotion(true);
    isolateStageKind(renderSteady, 'shield_absorb');
    isolateStageKind(renderLive, 'shield_absorb');
    renderSteady.update(0.14);
    renderLive.update(0.14);

    const steadyRec = createPaintRecorder();
    const liveRec = createPaintRecorder();
    renderSteady.draw(steadyRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    renderLive.draw(liveRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    expect(liveRec.saveDepth()).toBe(0);
    expect(liveRec.fills()).toHaveLength(0);
    expect(liveRec.strokes().length).toBe(steadyRec.strokes().length);
    expect(liveRec.geomOps).toEqual(steadyRec.geomOps);
    expect(liveRec.paints.filter((p) => isWarmIvoryStyle(p.style))).toHaveLength(0);
  });

  it('merges queued staggered shield_pierce overlays, clamps hit recoil (14px -> 8px), and preserves visible Hit #0, uni_rubble_ward, evicted Hit #0, and distinct-cast guards', () => {
    // 1. All-queued 3-hit hit burst with piercesShield: true (50/95/140ms)
    const steadyPierce = new BattleVfxDirector({ reducedMotion: true, maxParticles: 80 });
    const livePierce = new BattleVfxDirector({ reducedMotion: false, maxParticles: 80 });
    for (let i = 0; i < 3; i += 1) {
      const ev = makeEvent({
        id: `r38_3_pierce_${i}`,
        kind: 'hit',
        sourceId: 'ally_1',
        targetId: 'foe_1',
        value: 20,
      });
      const ctx = {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'water' as const,
        skillTier: 'light' as const,
        delayMs: 50 + i * 45,
        multiHitIndex: i,
        multiHitTotal: 3,
        piercesShield: true,
      };
      steadyPierce.trigger(ev, ctx);
      livePierce.trigger(ev, ctx);
    }

    steadyPierce.update(0.02);
    livePierce.update(0.02);
    livePierce.setReducedMotion(true);

    const steadyPierces = getInternals(steadyPierce).stageEffects.filter(
      (fx) => fx.kind === 'shield_pierce',
    );
    const livePierces = getInternals(livePierce).stageEffects.filter(
      (fx) => fx.kind === 'shield_pierce',
    );
    expect(livePierces).toHaveLength(1);
    expect(livePierces[0]!.ageMs).toBeCloseTo(steadyPierces[0]!.ageMs, 4);
    expect(livePierces[0]!.durationMs).toBeCloseTo(steadyPierces[0]!.durationMs, 4);
    expect(getInternals(livePierce).unitMotions.filter((m) => m.kind === 'lunge')).toHaveLength(0);
    for (const r of getInternals(livePierce).unitMotions.filter((m) => m.kind === 'recoil')) {
      expect(r.distance).toBe(8);
      expect(r.durationMs).toBe(110);
    }

    isolateStageKind(steadyPierce, 'shield_pierce');
    isolateStageKind(livePierce, 'shield_pierce');
    steadyPierce.update(0.14);
    livePierce.update(0.14);
    const sPrcRec = createPaintRecorder();
    const lPrcRec = createPaintRecorder();
    steadyPierce.draw(sPrcRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    livePierce.draw(lPrcRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    expect(lPrcRec.fills()).toHaveLength(0);
    expect(lPrcRec.strokes().length).toBe(sPrcRec.strokes().length);
    expect(lPrcRec.geomOps).toEqual(sPrcRec.geomOps);

    // 2. Visible decaying Hit #0 (ageMs > 0): never mutate Hit #0 shield ageMs/durationMs/scale or already-started lunge
    const decayingDir = new BattleVfxDirector({ maxParticles: 80 });
    for (let i = 0; i < 3; i += 1) {
      decayingDir.trigger(
        makeEvent({ id: `r38_3_decay_${i}`, kind: 'hit', value: 0 }),
        {
          sourcePos: BATTLE_STAGE_SLOTS.allyFront,
          targetPos: BATTLE_STAGE_SLOTS.foeFront,
          element: 'water',
          skillTier: 'light',
          delayMs: i * 80,
          multiHitIndex: i,
          multiHitTotal: 3,
          shieldAbsorbed: i === 0 ? 10 : 30,
        },
      );
    }
    decayingDir.update(0.065); // past 45ms hitstop -> Hit #0 shield ageMs = 20 > 0; Hit #0 lunge started
    const hit0Before = getInternals(decayingDir).stageEffects.find(
      (fx) => fx.kind === 'shield_absorb',
    )!;
    const hit0AgeBefore = hit0Before.ageMs;
    const hit0DurBefore = hit0Before.durationMs;
    const hit0ScaleBefore = hit0Before.scale;
    expect(hit0AgeBefore).toBeGreaterThan(0);

    decayingDir.setReducedMotion(true);
    const decShields = getInternals(decayingDir).stageEffects.filter(
      (fx) => fx.kind === 'shield_absorb',
    );
    expect(decShields).toHaveLength(1);
    expect(decShields[0]!.ageMs).toBeCloseTo(hit0AgeBefore, 6);
    expect(decShields[0]!.durationMs).toBe(hit0DurBefore);
    expect(decShields[0]!.scale).toBe(hit0ScaleBefore);
    expect(
      getInternals(decayingDir).unitMotions.filter((m) => m.kind === 'lunge'),
      'already-started Hit #0 lunge survives without snapping',
    ).toHaveLength(1);

    // 3. uni_rubble_ward (Hit #0 unshielded, Hit #1/#2 shielded) + distinct-caster Beat-1 + >180ms Turn N+1
    const wardDir = new BattleVfxDirector({ maxParticles: 80 });
    wardDir.trigger(
      makeEvent({ id: 'r38_3_dc_a1', kind: 'hit', sourceId: 'ally_1', targetId: 'foe_1', value: 0 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'water',
        skillTier: 'light',
        delayMs: 0,
        shieldAbsorbed: 20,
      },
    );
    for (let i = 0; i < 3; i += 1) {
      wardDir.trigger(
        makeEvent({
          id: `r38_3_dc_a2_${i}`,
          kind: 'hit',
          sourceId: 'ally_2',
          targetId: 'foe_1',
          value: i === 0 ? 12 : 6,
        }),
        {
          sourcePos: BATTLE_STAGE_SLOTS.allyBack,
          targetPos: BATTLE_STAGE_SLOTS.foeFront,
          element: 'water',
          skillTier: 'light',
          delayMs: 150 + i * 45,
          multiHitIndex: i,
          multiHitTotal: 3,
          shieldAbsorbed: i === 0 ? 0 : 7,
        },
      );
    }
    wardDir.update(0.016);
    wardDir.setReducedMotion(true);
    const wardShields = getInternals(wardDir).stageEffects.filter(
      (fx) => fx.kind === 'shield_absorb',
    );
    expect(wardShields).toHaveLength(2);
    expect(wardShields.filter((fx) => fx.sourceId === 'ally_1')).toHaveLength(1);
    expect(wardShields.filter((fx) => fx.sourceId === 'ally_2')).toHaveLength(1);
    expect(wardShields.find((fx) => fx.sourceId === 'ally_2')?.durationMs).toBeCloseTo(365, 4);

    // 4. Evicted Hit #0 fallback: Hit #1 survives and absorbs Hit #2
    const evictDir = new BattleVfxDirector({ maxParticles: 80 });
    for (let i = 0; i < 3; i += 1) {
      evictDir.trigger(
        makeEvent({ id: `r38_3_evict_${i}`, kind: 'hit', value: 0 }),
        {
          sourcePos: BATTLE_STAGE_SLOTS.allyFront,
          targetPos: BATTLE_STAGE_SLOTS.foeFront,
          element: 'water',
          skillTier: 'light',
          delayMs: 200 + i * 45,
          multiHitIndex: i,
          multiHitTotal: 3,
          shieldAbsorbed: 20,
        },
      );
    }
    const evInt = getInternals(evictDir);
    const firstIdx = evInt.stageEffects.findIndex((fx) => fx.kind === 'shield_absorb');
    evInt.stageEffects.splice(firstIdx, 1);
    evictDir.setReducedMotion(true);
    const remainingEv = evInt.stageEffects.filter((fx) => fx.kind === 'shield_absorb');
    expect(remainingEv).toHaveLength(1);
    expect(remainingEv[0]!.ageMs).toBe(-245);
    expect(remainingEv[0]!.durationMs).toBe(365);
  });

  it('preserves single-hit lunge/recoil, preserves locked fx-r27 defeat swap_enter (delayMs === 235), and never resurrects pruned hitstops or lunges on toggle-back', () => {
    const dir = new BattleVfxDirector({ maxParticles: 80 });
    const internals = getInternals(dir);

    // Single-hit crit on foe_2 (delayMs: 220)
    dir.trigger(
      makeEvent({ id: 'r38_3_single', kind: 'crit', targetId: 'foe_2', value: 50 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeBackSlots[0],
        element: 'fire',
        skillTier: 'light',
        delayMs: 220,
      },
    );
    // Multi-hit crit on foe_1 (delayMs: 50/95/140)
    for (let i = 0; i < 3; i += 1) {
      dir.trigger(
        makeEvent({ id: `r38_3_mh_${i}`, kind: 'crit', targetId: 'foe_1', value: 30 }),
        {
          sourcePos: BATTLE_STAGE_SLOTS.allyFront,
          targetPos: BATTLE_STAGE_SLOTS.foeFront,
          element: 'water',
          skillTier: 'heavy',
          delayMs: 50 + i * 45,
          multiHitIndex: i,
          multiHitTotal: 3,
          shieldAbsorbed: 18,
        },
      );
    }
    // Locked fx-r27 defeat + swap_enter at delayMs === 235
    dir.triggerUnitDefeat('f0', BATTLE_STAGE_SLOTS.foeFront, 235);
    dir.triggerUnitSwap('f1', 'in', { delayMs: 235 });

    dir.update(0.04);
    dir.setReducedMotion(true);

    // Single-hit lunge (44px) & recoil (20px / 160ms) survive intact
    const lunges = internals.unitMotions.filter((m) => m.kind === 'lunge');
    expect(lunges).toHaveLength(1);
    expect(lunges[0]!.delayMs).toBe(220);
    expect(lunges[0]!.distance).toBe(44);
    const singleRecoil = internals.unitMotions.find(
      (m) => m.kind === 'recoil' && m.unitId === 'foe_2',
    );
    expect(singleRecoil?.distance).toBe(20);
    expect(singleRecoil?.durationMs).toBe(160);

    // Multi-hit recoils on foe_1 are clamped to 8px / 110ms
    for (const r of internals.unitMotions.filter(
      (m) => m.kind === 'recoil' && m.unitId === 'foe_1',
    )) {
      expect(r.distance).toBe(8);
      expect(r.durationMs).toBe(110);
    }

    // Locked fx-r27 defeat swap_enter remains untouched at delayMs === 235 (195ms remaining)
    const swap = internals.unitMotions.find((m) => m.kind === 'swap_enter' && m.unitId === 'f1');
    expect(swap?.delayMs).toBe(235);
    expect(swap!.delayMs - swap!.ageMs).toBeCloseTo(195, 4);

    // Toggle back OFF must NOT resurrect pruned multi-hit pendingHitstops, lunges, or shield overlays
    dir.setReducedMotion(false);
    expect(internals.pendingHitstops).toHaveLength(0);
    expect(internals.multiHitCritHitstopBursts.size).toBe(0);
    expect(internals.stageEffects.filter((fx) => fx.kind === 'shield_absorb')).toHaveLength(1);
    expect(internals.unitMotions.filter((m) => m.kind === 'lunge')).toHaveLength(1);
    for (let step = 0; step < 8; step += 1) {
      dir.update(0.02);
      expect(dir.getHitstopRemainingMs()).toBe(0);
    }
  });

  it('[P1-1] prevents double 75ms crit hitstop freeze when an executed Hit #0 crit toggles reducedMotion true -> false before follow-up Hit #1 crit', () => {
    const dir = new BattleVfxDirector({ maxParticles: 80 });
    const internals = getInternals(dir);

    // Hit #0 crit executes immediately at delayMs: 0 -> critHitstopExecuted === true
    dir.trigger(
      makeEvent({
        id: 'r38_3_p1_1_hit0_crit',
        kind: 'crit',
        sourceId: 'ally_1',
        targetId: 'foe_1',
        value: 42,
      }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'fire',
        skillTier: 'heavy',
        delayMs: 0,
        multiHitIndex: 0,
        multiHitTotal: 3,
      },
    );
    expect(dir.getHitstopRemainingMs()).toBe(75);
    const burstBefore = internals.multiHitCritHitstopBursts.get('ally_1');
    expect(burstBefore?.claimed).toBe(true);
    expect(burstBefore?.critHitstopExecuted).toBe(true);

    // Advance 20ms into the executed Hit #0 crit freeze, then toggle reducedMotion ON -> OFF
    dir.update(0.02);
    dir.setReducedMotion(true);
    expect(dir.getHitstopRemainingMs()).toBe(0);
    expect(internals.pendingHitstops).toHaveLength(0);
    expect(internals.multiHitCritHitstopBursts.size).toBe(0);

    dir.setReducedMotion(false);

    // Follow-up Hit #1 crit in the same burst MUST schedule 0 hitstops (no double 75ms freeze)
    dir.trigger(
      makeEvent({
        id: 'r38_3_p1_1_hit1_crit',
        kind: 'crit',
        sourceId: 'ally_1',
        targetId: 'foe_1',
        value: 44,
      }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'fire',
        skillTier: 'heavy',
        delayMs: 40,
        multiHitIndex: 1,
        multiHitTotal: 3,
      },
    );
    expect(
      internals.pendingHitstops,
      'already-executed multi-hit crit burst must not schedule a second 75ms crit hitstop after reducedMotion toggle-back',
    ).toHaveLength(0);
    expect(dir.getHitstopRemainingMs()).toBe(0);

    // Immediate follow-up Hit #2 crit also schedules 0 hitstops
    dir.trigger(
      makeEvent({
        id: 'r38_3_p1_1_hit2_crit',
        kind: 'crit',
        sourceId: 'ally_1',
        targetId: 'foe_1',
        value: 46,
      }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'fire',
        skillTier: 'heavy',
        delayMs: 0,
        multiHitIndex: 2,
        multiHitTotal: 3,
      },
    );
    expect(internals.pendingHitstops).toHaveLength(0);
    expect(dir.getHitstopRemainingMs()).toBe(0);

    // Idempotent second reducedMotion(true) -> reducedMotion(false) still blocks same-burst follow-up
    dir.setReducedMotion(true);
    dir.setReducedMotion(false);
    dir.trigger(
      makeEvent({
        id: 'r38_3_p1_1_hit3_crit',
        kind: 'crit',
        sourceId: 'ally_1',
        targetId: 'foe_1',
        value: 48,
      }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'fire',
        skillTier: 'heavy',
        delayMs: 40,
        multiHitIndex: 3,
        multiHitTotal: 4,
      },
    );
    expect(internals.pendingHitstops).toHaveLength(0);
    expect(dir.getHitstopRemainingMs()).toBe(0);

    // Brand-new multi-hit cast (multiHitIndex: 0) still earns its full 75ms crit hitstop
    dir.trigger(
      makeEvent({
        id: 'r38_3_p1_1_new_cast_hit0',
        kind: 'crit',
        sourceId: 'ally_1',
        targetId: 'foe_1',
        value: 50,
      }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'fire',
        skillTier: 'heavy',
        delayMs: 0,
        multiHitIndex: 0,
        multiHitTotal: 2,
      },
    );
    expect(dir.getHitstopRemainingMs()).toBe(75);
  });

  it('[P1-1] cancelling an unexecuted queued Hit #1 crit via setReducedMotion(true) releases burst claim so Hit #2 crit is not starved on toggle-back', () => {
    const dir = new BattleVfxDirector({ maxParticles: 80 });
    const internals = getInternals(dir);

    // Hit #0 non-crit starts immediately (burst startClockMs = 0, claimed = false, critHitstopExecuted = false)
    dir.trigger(
      makeEvent({
        id: 'r38_3_p1_1_nonstarve_0',
        kind: 'hit',
        sourceId: 'ally_1',
        targetId: 'foe_1',
        value: 20,
      }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'water',
        skillTier: 'light',
        delayMs: 0,
        multiHitIndex: 0,
        multiHitTotal: 3,
      },
    );
    // Hit #1 crit is queued at 90ms (claims burst, critHitstopExecuted remains false)
    dir.trigger(
      makeEvent({
        id: 'r38_3_p1_1_nonstarve_1',
        kind: 'crit',
        sourceId: 'ally_1',
        targetId: 'foe_1',
        value: 38,
      }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'water',
        skillTier: 'light',
        delayMs: 90,
        multiHitIndex: 1,
        multiHitTotal: 3,
      },
    );
    expect(internals.pendingHitstops).toHaveLength(1);
    expect(internals.pendingHitstops[0]!.durationMs).toBe(75);
    expect(internals.multiHitCritHitstopBursts.get('ally_1')?.claimed).toBe(true);
    expect(internals.multiHitCritHitstopBursts.get('ally_1')?.critHitstopExecuted).toBe(false);

    // Advance 20ms (Hit #1 crit still pending at 70ms), toggle reducedMotion ON -> OFF
    dir.update(0.02);
    dir.setReducedMotion(true);
    expect(internals.pendingHitstops).toHaveLength(0);
    expect(internals.multiHitCritHitstopBursts.size).toBe(0);

    dir.setReducedMotion(false);

    // Follow-up Hit #2 crit MUST still receive its 1 crit hitstop (not starved)
    dir.trigger(
      makeEvent({
        id: 'r38_3_p1_1_nonstarve_2',
        kind: 'crit',
        sourceId: 'ally_1',
        targetId: 'foe_1',
        value: 40,
      }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'water',
        skillTier: 'light',
        delayMs: 40,
        multiHitIndex: 2,
        multiHitTotal: 3,
      },
    );
    expect(internals.pendingHitstops).toHaveLength(1);
    expect(internals.pendingHitstops[0]!.durationMs).toBe(75);
    expect(internals.multiHitCritHitstopBursts.get('ally_1')?.claimed).toBe(true);

    // Step past 40ms so Hit #2 crit executes its 75ms freeze and locks critHitstopExecuted = true
    dir.update(0.045);
    expect(dir.getHitstopRemainingMs()).toBeCloseTo(70, 4);
    expect(internals.multiHitCritHitstopBursts.get('ally_1')?.critHitstopExecuted).toBe(true);

    // Subsequent Hit #3 crit is still capped at 0 additional crit hitstops (even across another toggle)
    dir.setReducedMotion(true);
    dir.setReducedMotion(false);
    dir.trigger(
      makeEvent({
        id: 'r38_3_p1_1_nonstarve_3',
        kind: 'crit',
        sourceId: 'ally_1',
        targetId: 'foe_1',
        value: 42,
      }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'water',
        skillTier: 'light',
        delayMs: 40,
        multiHitIndex: 3,
        multiHitTotal: 4,
      },
    );
    expect(internals.pendingHitstops).toHaveLength(0);
    expect(dir.getHitstopRemainingMs()).toBe(0);
  });
});

describe('[R38-4][P1] Live setReducedStimulus(true) & setReducedMotion(true) coalesce queued same-beat (<= 30ms) multi-hit element_projectile & strike_arc', () => {
  for (const mode of [
    {
      label: 'reducedStimulus',
      steadyOpts: { reducedMotion: false, reducedStimulus: true, maxParticles: 80 },
      toggleOn: (d: BattleVfxDirector) => d.setReducedStimulus(true),
      toggleOff: (d: BattleVfxDirector) => d.setReducedStimulus(false),
    },
    {
      label: 'reducedMotion',
      steadyOpts: { reducedMotion: true, reducedStimulus: false, maxParticles: 80 },
      toggleOn: (d: BattleVfxDirector) => d.setReducedMotion(true),
      toggleOff: (d: BattleVfxDirector) => d.setReducedMotion(false),
    },
  ] as const) {
    it(`${mode.label}: coalesces queued same-beat (80/95/110ms) 3-hit elemental burst into 1 element_projectile + 1 strike_arc with exact steady-state fill/stroke parity`, () => {
      for (const element of ['fire', 'metal', 'water'] as const) {
        const steadyDir = new BattleVfxDirector(mode.steadyOpts);
        const liveDir = new BattleVfxDirector({
          reducedMotion: false,
          reducedStimulus: false,
          maxParticles: 80,
        });

        const delays = [80, 95, 110] as const;
        for (let i = 0; i < delays.length; i += 1) {
          const ev = makeEvent({
            id: `r38_4_${mode.label}_${element}_${i}`,
            kind: 'hit',
            sourceId: 'ally_1',
            targetId: 'foe_1',
            value: 24,
          });
          const ctx = {
            sourcePos: BATTLE_STAGE_SLOTS.allyFront,
            targetPos: BATTLE_STAGE_SLOTS.foeFront,
            element,
            skillTier: 'heavy' as const,
            delayMs: delays[i],
            multiHitIndex: i,
            multiHitTotal: 3,
          };
          steadyDir.trigger(ev, ctx);
          liveDir.trigger(ev, ctx);
        }

        const steadyInt = getInternals(steadyDir);
        const liveInt = getInternals(liveDir);

        // Pre-toggle full mode keeps all 3 projectiles (curved) & 3 strike arcs (tilted) separate
        expect(liveInt.stageEffects.filter((fx) => fx.kind === 'element_projectile')).toHaveLength(
          3,
        );
        expect(liveInt.stageEffects.filter((fx) => fx.kind === 'strike_arc')).toHaveLength(3);
        expect(
          steadyInt.stageEffects.filter((fx) => fx.kind === 'element_projectile'),
        ).toHaveLength(1);
        expect(steadyInt.stageEffects.filter((fx) => fx.kind === 'strike_arc')).toHaveLength(1);

        // Advance 20ms (all 3 still queued: -60, -75, -90ms) and live-toggle calm mode ON
        steadyDir.update(0.02);
        liveDir.update(0.02);
        mode.toggleOn(liveDir);

        const steadyProjs = steadyInt.stageEffects.filter((fx) => fx.kind === 'element_projectile');
        const liveProjs = liveInt.stageEffects.filter((fx) => fx.kind === 'element_projectile');
        const steadyStrikes = steadyInt.stageEffects.filter((fx) => fx.kind === 'strike_arc');
        const liveStrikes = liveInt.stageEffects.filter((fx) => fx.kind === 'strike_arc');

        expect(
          liveProjs,
          `${mode.label}/${element}: coalesced to strictly 1 element_projectile (no 3x overdraw)`,
        ).toHaveLength(1);
        expect(
          liveStrikes,
          `${mode.label}/${element}: coalesced to strictly 1 strike_arc (no 3x overdraw)`,
        ).toHaveLength(1);

        expect(liveProjs[0]!.ageMs).toBeCloseTo(steadyProjs[0]!.ageMs, 4);
        expect(liveProjs[0]!.durationMs).toBe(steadyProjs[0]!.durationMs);
        expect(liveProjs[0]!.scale).toBeCloseTo(steadyProjs[0]!.scale, 6);
        expect(liveProjs[0]!.suppressCoreFlare).toBe(true);

        expect(liveStrikes[0]!.ageMs).toBeCloseTo(steadyStrikes[0]!.ageMs, 4);
        expect(liveStrikes[0]!.durationMs).toBe(steadyStrikes[0]!.durationMs);
        expect(liveStrikes[0]!.scale).toBeCloseTo(steadyStrikes[0]!.scale, 6);
        expect(liveStrikes[0]!.multiHitIndex).toBe(0);
        expect(liveStrikes[0]!.suppressCoreFlare).toBe(true);

        // Idempotent second call
        mode.toggleOn(liveDir);
        expect(liveInt.stageEffects.filter((fx) => fx.kind === 'element_projectile')).toHaveLength(
          1,
        );
        expect(liveInt.stageEffects.filter((fx) => fx.kind === 'strike_arc')).toHaveLength(1);

        // Rendered fill & stroke parity for element_projectile at t = 90ms (ageMs = 10ms)
        const projSteady = new BattleVfxDirector(mode.steadyOpts);
        const projLive = new BattleVfxDirector({ maxParticles: 80 });
        for (let i = 0; i < delays.length; i += 1) {
          const ev = makeEvent({
            id: `r38_4_draw_${mode.label}_${element}_${i}`,
            kind: 'hit',
            sourceId: 'ally_1',
            targetId: 'foe_1',
            value: 24,
          });
          const ctx = {
            sourcePos: BATTLE_STAGE_SLOTS.allyFront,
            targetPos: BATTLE_STAGE_SLOTS.foeFront,
            element,
            skillTier: 'heavy' as const,
            delayMs: delays[i],
            multiHitIndex: i,
            multiHitTotal: 3,
          };
          projSteady.trigger(ev, ctx);
          projLive.trigger(ev, ctx);
        }
        projSteady.update(0.02);
        projLive.update(0.02);
        mode.toggleOn(projLive);
        isolateStageKind(projSteady, 'element_projectile');
        isolateStageKind(projLive, 'element_projectile');
        projSteady.update(0.07);
        projLive.update(0.07);

        const sProjRec = createPaintRecorder();
        const lProjRec = createPaintRecorder();
        projSteady.draw(sProjRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
        projLive.draw(lProjRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
        expect(lProjRec.saveDepth()).toBe(0);
        expect(lProjRec.fills().length).toBe(sProjRec.fills().length);
        expect(lProjRec.strokes().length).toBe(sProjRec.strokes().length);
        expect(lProjRec.strokes().length + lProjRec.fills().length).toBeGreaterThan(0);
        expect(lProjRec.paints.filter((p) => isWarmIvoryStyle(p.style))).toHaveLength(0);

        // Rendered fill & stroke parity for strike_arc at t = 90ms (ageMs = 10ms)
        isolateStageKind(steadyDir, 'strike_arc');
        isolateStageKind(liveDir, 'strike_arc');
        steadyDir.update(0.07);
        liveDir.update(0.07);

        const sStrikeRec = createPaintRecorder();
        const lStrikeRec = createPaintRecorder();
        steadyDir.draw(sStrikeRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
        liveDir.draw(lStrikeRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
        expect(lStrikeRec.saveDepth()).toBe(0);
        expect(lStrikeRec.fills().length).toBe(sStrikeRec.fills().length);
        expect(lStrikeRec.strokes().length).toBe(sStrikeRec.strokes().length);
        expect(lStrikeRec.strokes().length + lStrikeRec.fills().length).toBeGreaterThan(0);
        expect(lStrikeRec.paints.filter((p) => isWarmIvoryStyle(p.style))).toHaveLength(0);

        // Toggle back OFF never resurrects coalesced entries
        mode.toggleOff(liveDir);
        expect(liveInt.stageEffects.filter((fx) => fx.kind === 'strike_arc')).toHaveLength(1);
      }
    });

    it(`${mode.label}: matches pushStageEffect exact priority/tier/crit/disadvantage/hasShieldOverlay/untyped/reverse-order merge rules`, () => {
      // 1. Mixed same-beat (80/95/110ms): Hit 0 light disadvantage -> Hit 1 crit -> Hit 2 heavy advantage with shieldAbsorbed
      const steadyDir = new BattleVfxDirector(mode.steadyOpts);
      const liveDir = new BattleVfxDirector({ maxParticles: 80 });
      const specs = [
        {
          id: 'r38_4_mix_0',
          kind: 'hit' as const,
          effectiveness: 'disadvantage' as const,
          skillTier: 'light' as const,
          delayMs: 80,
          shieldAbsorbed: 0,
        },
        {
          id: 'r38_4_mix_1',
          kind: 'crit' as const,
          effectiveness: 'neutral' as const,
          skillTier: 'light' as const,
          delayMs: 95,
          shieldAbsorbed: 0,
        },
        {
          id: 'r38_4_mix_2',
          kind: 'hit' as const,
          effectiveness: 'advantage' as const,
          skillTier: 'heavy' as const,
          delayMs: 110,
          shieldAbsorbed: 14,
        },
      ];
      for (let i = 0; i < specs.length; i += 1) {
        const s = specs[i]!;
        const ev = makeEvent({
          id: `${mode.label}_${s.id}`,
          kind: s.kind,
          effectiveness: s.effectiveness,
        });
        const ctx = {
          sourcePos: BATTLE_STAGE_SLOTS.allyFront,
          targetPos: BATTLE_STAGE_SLOTS.foeFront,
          element: 'wood' as const,
          skillTier: s.skillTier,
          delayMs: s.delayMs,
          multiHitIndex: i,
          multiHitTotal: 3,
          shieldAbsorbed: s.shieldAbsorbed,
        };
        steadyDir.trigger(ev, ctx);
        liveDir.trigger(ev, ctx);
      }

      steadyDir.update(0.02);
      liveDir.update(0.02);
      mode.toggleOn(liveDir);

      const sProj = getInternals(steadyDir).stageEffects.filter(
        (fx) => fx.kind === 'element_projectile',
      );
      const lProj = getInternals(liveDir).stageEffects.filter(
        (fx) => fx.kind === 'element_projectile',
      );
      expect(lProj).toHaveLength(1);
      expect(lProj[0]!.color).toBe(PALETTE.amberBright);
      expect(lProj[0]!.color).toBe(sProj[0]!.color);
      expect(lProj[0]!.secondaryColor).toBe(sProj[0]!.secondaryColor);
      expect(lProj[0]!.skillTier).toBe('heavy');
      expect(lProj[0]!.skillTier).toBe(sProj[0]!.skillTier);
      expect(lProj[0]!.isCrit).toBe(true);
      expect(lProj[0]!.isHeavy).toBe(true);
      expect(lProj[0]!.isDisadvantage).toBeUndefined();
      expect(lProj[0]!.scale).toBeCloseTo(sProj[0]!.scale, 6);
      expect(lProj[0]!.durationMs).toBe(sProj[0]!.durationMs);
      expect(lProj[0]!.ageMs).toBeCloseTo(sProj[0]!.ageMs, 4);
      expect(lProj[0]!.suppressCoreFlare).toBe(true);

      const sArc = getInternals(steadyDir).stageEffects.filter((fx) => fx.kind === 'strike_arc');
      const lArc = getInternals(liveDir).stageEffects.filter((fx) => fx.kind === 'strike_arc');
      expect(lArc).toHaveLength(1);
      expect(lArc[0]!.color).toBe(PALETTE.amberBright);
      expect(lArc[0]!.color).toBe(sArc[0]!.color);
      expect(lArc[0]!.secondaryColor).toBe(sArc[0]!.secondaryColor);
      expect(lArc[0]!.skillTier).toBe('heavy');
      expect(lArc[0]!.skillTier).toBe(sArc[0]!.skillTier);
      expect(lArc[0]!.isCrit).toBe(true);
      expect(lArc[0]!.isHeavy).toBe(true);
      expect(lArc[0]!.isDisadvantage).toBe(false);
      expect(lArc[0]!.hasShieldOverlay).toBe(true);
      expect(lArc[0]!.multiHitIndex).toBe(0);
      expect(lArc[0]!.scale).toBeCloseTo(sArc[0]!.scale, 6);
      expect(lArc[0]!.durationMs).toBe(sArc[0]!.durationMs);
      expect(lArc[0]!.ageMs).toBeCloseTo(sArc[0]!.ageMs, 4);
      expect(lArc[0]!.suppressCoreFlare).toBe(true);
      expect(
        getInternals(liveDir).stageEffects.filter((fx) => fx.kind === 'resisted_deflect'),
      ).toHaveLength(0);

      // 2. Untyped (element: undefined) same-beat 3-hit strike_arc coalesces to 1 with stroke parity
      const untypedSteady = new BattleVfxDirector(mode.steadyOpts);
      const untypedLive = new BattleVfxDirector({ maxParticles: 80 });
      for (let i = 0; i < 3; i += 1) {
        const ev = makeEvent({ id: `r38_4_untyped_${mode.label}_${i}`, kind: 'hit' });
        const ctx = {
          sourcePos: BATTLE_STAGE_SLOTS.allyFront,
          targetPos: BATTLE_STAGE_SLOTS.foeFront,
          delayMs: 80 + i * 15,
          multiHitIndex: i,
          multiHitTotal: 3,
        };
        untypedSteady.trigger(ev, ctx);
        untypedLive.trigger(ev, ctx);
      }
      expect(getInternals(untypedLive).stageEffects.filter((fx) => fx.kind === 'strike_arc')).toHaveLength(3);
      untypedSteady.update(0.02);
      untypedLive.update(0.02);
      mode.toggleOn(untypedLive);
      expect(getInternals(untypedLive).stageEffects.filter((fx) => fx.kind === 'strike_arc')).toHaveLength(1);
      untypedSteady.update(0.07);
      untypedLive.update(0.07);
      const suRec = createPaintRecorder();
      const luRec = createPaintRecorder();
      untypedSteady.draw(suRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      untypedLive.draw(luRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      expect(luRec.strokes().length).toBe(suRec.strokes().length);

      // 3. Reverse delay order (110/95/80ms) merges ageMs to earliest onset (-80ms) matching steady-state
      const revSteady = new BattleVfxDirector(mode.steadyOpts);
      const revLive = new BattleVfxDirector({ maxParticles: 80 });
      const revDelays = [110, 95, 80] as const;
      for (let i = 0; i < revDelays.length; i += 1) {
        const ev = makeEvent({ id: `r38_4_rev_${mode.label}_${i}`, kind: 'hit' });
        const ctx = {
          sourcePos: BATTLE_STAGE_SLOTS.allyFront,
          targetPos: BATTLE_STAGE_SLOTS.foeFront,
          element: 'earth' as const,
          delayMs: revDelays[i],
          multiHitIndex: i,
          multiHitTotal: 3,
        };
        revSteady.trigger(ev, ctx);
        revLive.trigger(ev, ctx);
      }
      mode.toggleOn(revLive);
      const revLProj = getInternals(revLive).stageEffects.filter(
        (fx) => fx.kind === 'element_projectile',
      );
      const revSProj = getInternals(revSteady).stageEffects.filter(
        (fx) => fx.kind === 'element_projectile',
      );
      expect(revLProj).toHaveLength(1);
      expect(revLProj[0]!.ageMs).toBe(-80);
      expect(revLProj[0]!.ageMs).toBe(revSProj[0]!.ageMs);
    });

    it(`${mode.label}: never mutates an already-started existing.ageMs > 0 entry backward (zero alpha pop / zero geometry snap) and preserves >30ms staggered & distinct-key entries`, () => {
      // 1. Already-started visible Hit #0 (ageMs = 15 > 0 after 45ms hitstop) + queued same-beat Hit #1 (ageMs = -10 < 0, diff 25ms <= 30ms)
      const startedDir = new BattleVfxDirector({ maxParticles: 80 });
      startedDir.trigger(
        makeEvent({ id: `r38_4_started_0_${mode.label}`, kind: 'hit' }),
        {
          sourcePos: BATTLE_STAGE_SLOTS.allyFront,
          targetPos: BATTLE_STAGE_SLOTS.foeFront,
          element: 'fire',
          skillTier: 'light',
          delayMs: 0,
          multiHitIndex: 0,
          multiHitTotal: 2,
        },
      );
      startedDir.trigger(
        makeEvent({ id: `r38_4_started_1_${mode.label}`, kind: 'crit' }),
        {
          sourcePos: BATTLE_STAGE_SLOTS.allyFront,
          targetPos: BATTLE_STAGE_SLOTS.foeFront,
          element: 'fire',
          skillTier: 'ultimate',
          delayMs: 70,
          multiHitIndex: 1,
          multiHitTotal: 2,
        },
      );
      // Advance 60ms: 45ms hitstop expires at t=45ms, so Hit #0 ages to +15ms (> 0) while Hit #1 is at -10ms (< 0).
      // |15 - (-10)| = 25ms <= 30ms!
      startedDir.update(0.06);
      const sInt = getInternals(startedDir);
      const proj0Before = sInt.stageEffects.find(
        (fx) => fx.kind === 'element_projectile' && fx.ageMs > 0,
      )!;
      const strike0Before = sInt.stageEffects.find(
        (fx) => fx.kind === 'strike_arc' && fx.ageMs > 0,
      )!;
      expect(proj0Before.ageMs).toBeCloseTo(15, 4);
      expect(strike0Before.ageMs).toBeCloseTo(15, 4);
      const proj0Snap = {
        ageMs: proj0Before.ageMs,
        durationMs: proj0Before.durationMs,
        scale: proj0Before.scale,
        color: proj0Before.color,
      };
      const strike0Snap = {
        ageMs: strike0Before.ageMs,
        durationMs: strike0Before.durationMs,
        scale: strike0Before.scale,
        color: strike0Before.color,
      };

      mode.toggleOn(startedDir);

      const projAfter = sInt.stageEffects.filter((fx) => fx.kind === 'element_projectile');
      const strikeAfter = sInt.stageEffects.filter((fx) => fx.kind === 'strike_arc');
      expect(projAfter).toHaveLength(1);
      expect(strikeAfter).toHaveLength(1);
      expect(projAfter[0]!.ageMs, 'visible element_projectile ageMs NEVER rewound backward').toBeCloseTo(
        proj0Snap.ageMs,
        6,
      );
      expect(projAfter[0]!.durationMs).toBe(proj0Snap.durationMs);
      expect(projAfter[0]!.scale).toBe(proj0Snap.scale);
      expect(projAfter[0]!.color).toBe(proj0Snap.color);
      expect(strikeAfter[0]!.ageMs, 'visible strike_arc ageMs NEVER rewound backward').toBeCloseTo(
        strike0Snap.ageMs,
        6,
      );
      expect(strikeAfter[0]!.durationMs).toBe(strike0Snap.durationMs);
      expect(strikeAfter[0]!.scale).toBe(strike0Snap.scale);
      expect(strikeAfter[0]!.color).toBe(strike0Snap.color);

      // 1b. Already-started pair (both ageMs >= 0): neither dropped mid-flight
      const bothStartedDir = new BattleVfxDirector({ maxParticles: 80 });
      bothStartedDir.trigger(
        makeEvent({ id: `r38_4_both_0_${mode.label}`, kind: 'hit' }),
        {
          sourcePos: BATTLE_STAGE_SLOTS.allyFront,
          targetPos: BATTLE_STAGE_SLOTS.foeFront,
          element: 'fire',
          delayMs: 0,
          multiHitIndex: 0,
          multiHitTotal: 2,
        },
      );
      bothStartedDir.trigger(
        makeEvent({ id: `r38_4_both_1_${mode.label}`, kind: 'hit' }),
        {
          sourcePos: BATTLE_STAGE_SLOTS.allyFront,
          targetPos: BATTLE_STAGE_SLOTS.foeFront,
          element: 'fire',
          delayMs: 15,
          multiHitIndex: 1,
          multiHitTotal: 2,
        },
      );
      bothStartedDir.update(0.06); // both have ageMs > 0
      expect(
        getInternals(bothStartedDir).stageEffects.filter(
          (fx) => fx.kind === 'element_projectile' && fx.ageMs > 0,
        ),
      ).toHaveLength(2);
      mode.toggleOn(bothStartedDir);
      expect(
        getInternals(bothStartedDir).stageEffects.filter((fx) => fx.kind === 'element_projectile'),
        'already-started (ageMs >= 0) pair is not abruptly deleted mid-render',
      ).toHaveLength(2);
      expect(
        getInternals(bothStartedDir).stageEffects.filter((fx) => fx.kind === 'strike_arc'),
        'already-started (ageMs >= 0) strike_arc pair is not abruptly deleted mid-render',
      ).toHaveLength(2);

      // 2. Staggered 3-hit (> 30ms gap: 80/125/170ms) MUST stay 3 separate projectiles & 3 strike arcs (matching steady-state)
      const stagSteady = new BattleVfxDirector(mode.steadyOpts);
      const stagLive = new BattleVfxDirector({ maxParticles: 80 });
      for (let i = 0; i < 3; i += 1) {
        const ev = makeEvent({ id: `r38_4_stag_${mode.label}_${i}`, kind: 'hit' });
        const ctx = {
          sourcePos: BATTLE_STAGE_SLOTS.allyFront,
          targetPos: BATTLE_STAGE_SLOTS.foeFront,
          element: 'water' as const,
          delayMs: 80 + i * 45,
          multiHitIndex: i,
          multiHitTotal: 3,
        };
        stagSteady.trigger(ev, ctx);
        stagLive.trigger(ev, ctx);
      }
      mode.toggleOn(stagLive);
      expect(getInternals(stagSteady).stageEffects.filter((fx) => fx.kind === 'element_projectile')).toHaveLength(3);
      expect(getInternals(stagLive).stageEffects.filter((fx) => fx.kind === 'element_projectile')).toHaveLength(3);
      expect(getInternals(stagSteady).stageEffects.filter((fx) => fx.kind === 'strike_arc')).toHaveLength(3);
      expect(getInternals(stagLive).stageEffects.filter((fx) => fx.kind === 'strike_arc')).toHaveLength(3);

      // 3. Distinct casters, distinct targets, and distinct elements at same beat (80/95ms) NEVER falsely coalesce
      const distinctDir = new BattleVfxDirector({ maxParticles: 80 });
      distinctDir.trigger(
        makeEvent({ id: `r38_4_dist_base_${mode.label}`, kind: 'hit', sourceId: 'ally_1', targetId: 'foe_1' }),
        {
          sourcePos: BATTLE_STAGE_SLOTS.allyFront,
          targetPos: BATTLE_STAGE_SLOTS.foeFront,
          element: 'fire',
          delayMs: 80,
          multiHitIndex: 0,
          multiHitTotal: 2,
        },
      );
      // Distinct caster
      distinctDir.trigger(
        makeEvent({ id: `r38_4_dist_caster_${mode.label}`, kind: 'hit', sourceId: 'ally_2', targetId: 'foe_1' }),
        {
          sourcePos: BATTLE_STAGE_SLOTS.allyBack,
          targetPos: BATTLE_STAGE_SLOTS.foeFront,
          element: 'fire',
          delayMs: 95,
          multiHitIndex: 1,
          multiHitTotal: 2,
        },
      );
      // Distinct target
      distinctDir.trigger(
        makeEvent({ id: `r38_4_dist_target_${mode.label}`, kind: 'hit', sourceId: 'ally_1', targetId: 'foe_2' }),
        {
          sourcePos: BATTLE_STAGE_SLOTS.allyFront,
          targetPos: BATTLE_STAGE_SLOTS.foeBackSlots[0],
          element: 'fire',
          delayMs: 95,
          multiHitIndex: 1,
          multiHitTotal: 2,
        },
      );
      // Distinct element
      distinctDir.trigger(
        makeEvent({ id: `r38_4_dist_elem_${mode.label}`, kind: 'hit', sourceId: 'ally_1', targetId: 'foe_1' }),
        {
          sourcePos: BATTLE_STAGE_SLOTS.allyFront,
          targetPos: BATTLE_STAGE_SLOTS.foeFront,
          element: 'water',
          delayMs: 95,
          multiHitIndex: 1,
          multiHitTotal: 2,
        },
      );
      mode.toggleOn(distinctDir);
      expect(
        getInternals(distinctDir).stageEffects.filter((fx) => fx.kind === 'element_projectile'),
      ).toHaveLength(4);
      expect(
        getInternals(distinctDir).stageEffects.filter((fx) => fx.kind === 'strike_arc'),
      ).toHaveLength(4);
    });

    it(`${mode.label}: [P2-2] chained reverse-order coalescing (120ms crit [idx 1] -> 100ms disadv [idx 2] -> 80ms disadv [idx 0]) non-vacuously prunes queued resisted_deflect`, () => {
      const steadyDir = new BattleVfxDirector(mode.steadyOpts);
      const liveDir = new BattleVfxDirector({ maxParticles: 80 });
      const sequence = [
        {
          id: `r38_4_p2_2_chain_1_${mode.label}`,
          kind: 'crit' as const,
          effectiveness: 'neutral' as const,
          delayMs: 120,
          multiHitIndex: 1,
        },
        {
          id: `r38_4_p2_2_chain_2_${mode.label}`,
          kind: 'hit' as const,
          effectiveness: 'disadvantage' as const,
          delayMs: 100,
          multiHitIndex: 2,
        },
        {
          id: `r38_4_p2_2_chain_0_${mode.label}`,
          kind: 'hit' as const,
          effectiveness: 'disadvantage' as const,
          delayMs: 80,
          multiHitIndex: 0,
        },
      ] as const;

      for (const s of sequence) {
        const ev = makeEvent({
          id: s.id,
          kind: s.kind,
          sourceId: 'ally_1',
          targetId: 'foe_1',
          effectiveness: s.effectiveness,
          value: 26,
        });
        const ctx = {
          sourcePos: BATTLE_STAGE_SLOTS.allyFront,
          targetPos: BATTLE_STAGE_SLOTS.foeFront,
          element: 'wood' as const,
          skillTier: 'light' as const,
          delayMs: s.delayMs,
          multiHitIndex: s.multiHitIndex,
          multiHitTotal: 3,
        };
        steadyDir.trigger(ev, ctx);
        liveDir.trigger(ev, ctx);
      }

      const steadyInt = getInternals(steadyDir);
      const liveInt = getInternals(liveDir);

      // Before toggle: full mode did not coalesce multi-hit arcs, and |-80 - (-120)| = 40 > 30,
      // so the queued resisted_deflect at -80ms MUST exist (non-vacuous precondition).
      const preDeflects = liveInt.stageEffects.filter((fx) => fx.kind === 'resisted_deflect');
      expect(preDeflects).toHaveLength(1);
      expect(preDeflects[0]!.ageMs).toBe(-80);
      expect(liveInt.stageEffects.filter((fx) => fx.kind === 'strike_arc')).toHaveLength(3);
      expect(steadyInt.stageEffects.filter((fx) => fx.kind === 'resisted_deflect')).toHaveLength(0);

      // Live toggle chains -120 crit <- -100 disadv (pulls to -100) <- -80 disadv (pulls to -80),
      // then pruneResistedDeflectsForUpgradedStrikes() prunes the queued -80ms resisted_deflect.
      mode.toggleOn(liveDir);

      const postStrikes = liveInt.stageEffects.filter((fx) => fx.kind === 'strike_arc');
      const steadyStrikes = steadyInt.stageEffects.filter((fx) => fx.kind === 'strike_arc');
      expect(postStrikes).toHaveLength(1);
      expect(postStrikes[0]!.ageMs).toBe(-80);
      expect(postStrikes[0]!.ageMs).toBe(steadyStrikes[0]!.ageMs);
      expect(postStrikes[0]!.isCrit).toBe(true);
      expect(postStrikes[0]!.isDisadvantage).toBe(false);
      expect(
        liveInt.stageEffects.filter((fx) => fx.kind === 'resisted_deflect'),
        'queued resisted_deflect at -80ms must be pruned once chained coalescing pulls upgraded crit to -80ms',
      ).toHaveLength(0);
    });

    it(`${mode.label}: [P2-1] preserves an already-visible resisted_deflect (ageMs >= 0) frozen under hitstop when an unrelated multi-hit live toggle triggers upgraded-strike pruning`, () => {
      const dir = new BattleVfxDirector({ maxParticles: 80 });
      const internals = getInternals(dir);

      // Unit foe_2: immediate disadvantage hit spawns visible resisted_deflect at ageMs === 0 (frozen under 45ms hitstop)
      dir.trigger(
        makeEvent({
          id: `r38_4_p2_1_foe2_disadv_${mode.label}`,
          kind: 'hit',
          sourceId: 'ally_2',
          targetId: 'foe_2',
          effectiveness: 'disadvantage',
          value: 14,
        }),
        {
          sourcePos: BATTLE_STAGE_SLOTS.allyBack,
          targetPos: BATTLE_STAGE_SLOTS.foeBackSlots[0],
          element: 'wood',
          skillTier: 'light',
          delayMs: 0,
        },
      );
      // Unit foe_2: later crit queued at 50ms (|0 - (-50)| = 50 > 30 so visible resisted_deflect survives trigger)
      dir.trigger(
        makeEvent({
          id: `r38_4_p2_1_foe2_crit_${mode.label}`,
          kind: 'crit',
          sourceId: 'ally_2',
          targetId: 'foe_2',
          effectiveness: 'neutral',
          value: 44,
        }),
        {
          sourcePos: BATTLE_STAGE_SLOTS.allyBack,
          targetPos: BATTLE_STAGE_SLOTS.foeBackSlots[0],
          element: 'wood',
          skillTier: 'light',
          delayMs: 50,
        },
      );
      // Unrelated unit foe_1: queued same-beat 2-hit burst that upgrades on live toggle, invoking pruneResistedDeflectsForUpgradedStrikes()
      dir.trigger(
        makeEvent({
          id: `r38_4_p2_1_foe1_mh0_${mode.label}`,
          kind: 'hit',
          sourceId: 'ally_1',
          targetId: 'foe_1',
          effectiveness: 'disadvantage',
          value: 12,
        }),
        {
          sourcePos: BATTLE_STAGE_SLOTS.allyFront,
          targetPos: BATTLE_STAGE_SLOTS.foeFront,
          element: 'fire',
          skillTier: 'light',
          delayMs: 80,
          multiHitIndex: 0,
          multiHitTotal: 2,
        },
      );
      dir.trigger(
        makeEvent({
          id: `r38_4_p2_1_foe1_mh1_${mode.label}`,
          kind: 'crit',
          sourceId: 'ally_1',
          targetId: 'foe_1',
          effectiveness: 'neutral',
          value: 36,
        }),
        {
          sourcePos: BATTLE_STAGE_SLOTS.allyFront,
          targetPos: BATTLE_STAGE_SLOTS.foeFront,
          element: 'fire',
          skillTier: 'light',
          delayMs: 95,
          multiHitIndex: 1,
          multiHitTotal: 2,
        },
      );

      // Advance 30ms inside the 45ms hitstop:
      // - foe_2's visible resisted_deflect stays frozen at ageMs === 0 (ageMs >= 0)
      // - foe_2's queued crit strike_arc advances in real time from -50ms to -20ms (|0 - (-20)| = 20 <= 30ms!)
      dir.update(0.03);
      const foe2DeflectBefore = internals.stageEffects.find(
        (fx) => fx.kind === 'resisted_deflect' && fx.targetId === 'foe_2',
      );
      const foe2CritBefore = internals.stageEffects.find(
        (fx) => fx.kind === 'strike_arc' && fx.targetId === 'foe_2' && fx.isCrit === true,
      );
      expect(foe2DeflectBefore?.ageMs).toBe(0);
      expect(foe2CritBefore?.ageMs).toBeCloseTo(-20, 4);

      mode.toggleOn(dir);

      const foe2DeflectsAfter = internals.stageEffects.filter(
        (fx) => fx.kind === 'resisted_deflect' && fx.targetId === 'foe_2',
      );
      expect(
        foe2DeflectsAfter,
        'already-visible resisted_deflect (ageMs >= 0) on an unrelated unit must NEVER be deleted mid-render',
      ).toHaveLength(1);
      expect(foe2DeflectsAfter[0]!.ageMs).toBe(0);
      expect(
        internals.stageEffects.filter(
          (fx) => fx.kind === 'resisted_deflect' && fx.targetId === 'foe_1',
        ),
        'queued resisted_deflect on foe_1 is still pruned cleanly',
      ).toHaveLength(0);
    });
  }
});
