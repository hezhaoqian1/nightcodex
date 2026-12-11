import { describe, expect, it } from 'vitest';

import { BATTLE_STAGE_SLOTS, VIEWPORT } from '../src/render/coords';
import { PALETTE } from '../src/render/palette';
import { BattleVfxDirector, VFX_TIMING_MS, type UnitVfxTransform } from '../src/render/vfx';
import type { BattleEventView } from '../src/ui/viewModel';

interface InternalParticleSlot {
  active: boolean;
  kind: string;
  ageMs: number;
  durationMs: number;
  color: string;
  accentColor: string;
  alpha: number;
  suppressCoreFlare: boolean;
  isLevelUpMote?: boolean;
  isBindSuccessMote?: boolean;
  isMultiHitFollowUp?: boolean;
}

interface InternalStageEffect {
  kind: string;
  ageMs: number;
  durationMs: number;
  scale: number;
  angle: number;
  targetId: string | null;
  sourceId?: string | null;
  suppressCoreFlare?: boolean;
  multiHitIndex?: number;
  isMultiHitFollowUpShield?: boolean;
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
  critHitstopExecuted?: boolean;
}

interface InternalCameraShake {
  ageMs: number;
  durationMs: number;
  amplitude: number;
  isMultiHit?: boolean;
}

interface InternalUnitHitFlash {
  unitId: string;
  ageMs: number;
  durationMs: number;
  isMultiHit?: boolean;
}

interface DirectorInternals {
  particles: InternalParticleSlot[];
  activeParticleCount: number;
  particleCursor: number;
  stageEffects: InternalStageEffect[];
  unitMotions: InternalUnitMotion[];
  pendingHitstops: InternalPendingHitstop[];
  multiHitCritHitstopBursts: Map<string, InternalMultiHitBurstState>;
  shakes: InternalCameraShake[];
  hitFlashes: InternalUnitHitFlash[];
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

function getActiveParticles(dir: BattleVfxDirector): InternalParticleSlot[] {
  return getInternals(dir).particles.filter((p) => p !== undefined && p.active);
}

function makeEvent(
  overrides: Partial<BattleEventView> & Pick<BattleEventView, 'id' | 'kind'>,
): BattleEventView {
  return {
    sourceId: 'ally_1',
    targetId: 'foe_1',
    value: 24,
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
      geomOps.push(`arc(${x.toFixed(3)},${y.toFixed(3)},${r.toFixed(3)},${sa.toFixed(3)},${ea.toFixed(3)})`);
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

function isolateStageKind(dir: BattleVfxDirector, kind: 'shield_absorb' | 'shield_pierce'): void {
  const internals = getInternals(dir);
  internals.stageEffects = internals.stageEffects.filter((e) => e.kind === kind);
  internals.activeParticleCount = 0;
  for (const p of internals.particles) {
    if (p !== undefined) {
      p.active = false;
    }
  }
}

describe('[R35-5][P2] Live setReducedStimulus(true) prunes queued bind_success particles (28 -> 6)', () => {
  it('prunes queued bind_success particles (ageMs < 0) to exact steady-state 6 (3 diamond + 3 codex_shard), recycles slots cleanly, and never resurrects on toggle-back', () => {
    const codexPos = { x: 1060, y: 24 };
    const steadyDir = new BattleVfxDirector({
      reducedMotion: false,
      reducedStimulus: true,
      maxParticles: 80,
    });
    const liveDir = new BattleVfxDirector({
      reducedMotion: false,
      reducedStimulus: false,
      maxParticles: 80,
    });

    const ev = makeEvent({ id: 'r35_5_v2_bind_ok', kind: 'bind_success', targetId: 'foe_1', value: 88 });
    const ctx = {
      targetPos: BATTLE_STAGE_SLOTS.foeFront,
      codexButtonPos: codexPos,
      delayMs: 360,
    };

    steadyDir.trigger(ev, ctx);
    liveDir.trigger(ev, ctx);

    expect(steadyDir.getActiveParticleCount()).toBe(6);
    expect(liveDir.getActiveParticleCount()).toBe(28);
    expect(getActiveParticles(liveDir).filter((p) => p.kind === 'diamond')).toHaveLength(14);
    expect(getActiveParticles(liveDir).filter((p) => p.kind === 'codex_shard')).toHaveLength(14);

    steadyDir.update(0.06);
    liveDir.update(0.06);

    liveDir.setReducedStimulus(true);

    const activeAfter = getActiveParticles(liveDir);
    expect(liveDir.getActiveParticleCount(), 'activeParticleCount matches 6 kept particles').toBe(6);
    expect(activeAfter, 'exact 6 active particle slots').toHaveLength(6);
    expect(activeAfter.filter((p) => p.kind === 'diamond')).toHaveLength(3);
    expect(activeAfter.filter((p) => p.kind === 'codex_shard')).toHaveLength(3);
    for (const p of activeAfter) {
      expect(p.ageMs).toBeCloseTo(-300, 4);
      expect(p.suppressCoreFlare).toBe(true);
    }

    const inactiveSlots = getInternals(liveDir).particles.filter((p) => !p.active);
    expect(inactiveSlots).toHaveLength(74);
    for (const s of inactiveSlots) {
      expect(s.ageMs).toBe(0);
      expect(s.suppressCoreFlare).toBe(false);
      expect(s.isLevelUpMote).toBe(false);
      expect(s.isBindSuccessMote).toBe(false);
      expect(s.isMultiHitFollowUp).toBe(false);
    }

    // Idempotent second call keeps exact 6
    liveDir.setReducedStimulus(true);
    expect(liveDir.getActiveParticleCount()).toBe(6);
    expect(getActiveParticles(liveDir)).toHaveLength(6);

    // Advance across onset (+316ms -> ageMs = 16ms) and verify draw parity (0 #FFF6DF, alpha 0.65)
    steadyDir.update(0.316);
    liveDir.update(0.316);
    expect(liveDir.getActiveParticleCount()).toBe(6);
    expect(steadyDir.getActiveParticleCount()).toBe(6);

    getInternals(steadyDir).stageEffects.length = 0;
    getInternals(liveDir).stageEffects.length = 0;
    const steadyRec = createPaintRecorder();
    const liveRec = createPaintRecorder();
    steadyDir.draw(steadyRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    liveDir.draw(liveRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    expect(steadyRec.saveDepth()).toBe(0);
    expect(liveRec.saveDepth()).toBe(0);
    expect(liveRec.paints.filter((p) => isWarmIvoryStyle(p.style))).toHaveLength(0);
    expect(liveRec.fills()).toHaveLength(steadyRec.fills().length);
    for (const fill of liveRec.fills()) {
      expect(fill.effectiveAlpha).toBeCloseTo(0.65, 6);
    }

    // Toggle back OFF must NEVER resurrect pruned particles
    liveDir.setReducedStimulus(false);
    liveDir.update(0.016);
    expect(liveDir.getActiveParticleCount()).toBe(6);
    expect(getActiveParticles(liveDir)).toHaveLength(6);
  });

  it('preserves already-started bind_success (ageMs >= 0), unrelated queued diamond bursts at the same beat, multi-burst queues, and wrapped/small pools', () => {
    const startedDir = new BattleVfxDirector({ maxParticles: 80 });
    startedDir.trigger(
      makeEvent({ id: 'r35_5_v2_started', kind: 'bind_success', targetId: 'foe_1', value: 90 }),
      { targetPos: BATTLE_STAGE_SLOTS.foeFront, delayMs: 0 },
    );
    expect(startedDir.getActiveParticleCount()).toBe(28);
    startedDir.setReducedStimulus(true);
    expect(startedDir.getActiveParticleCount()).toBe(28);
    expect(getActiveParticles(startedDir)).toHaveLength(28);

    const mixedDir = new BattleVfxDirector({ maxParticles: 80 });
    mixedDir.trigger(
      makeEvent({ id: 'r35_5_v2_heal', kind: 'heal', targetId: 'ally_1', value: 22 }),
      { targetPos: BATTLE_STAGE_SLOTS.allyFront, delayMs: 300 },
    );
    mixedDir.triggerLevelUp(4, BATTLE_STAGE_SLOTS.allyFront, '气血+3', 300);
    mixedDir.trigger(
      makeEvent({ id: 'r35_5_v2_bind_mixed', kind: 'bind_success', targetId: 'foe_1', value: 90 }),
      { targetPos: BATTLE_STAGE_SLOTS.foeFront, delayMs: 300 },
    );
    expect(mixedDir.getActiveParticleCount()).toBe(9 + 14 + 28);

    mixedDir.setReducedStimulus(true);
    expect(mixedDir.getActiveParticleCount()).toBe(9 + 14 + 6);
    const mixedActive = getActiveParticles(mixedDir);
    expect(mixedActive).toHaveLength(29);
    expect(mixedActive.filter((p) => p.isLevelUpMote)).toHaveLength(14);
    expect(mixedActive.filter((p) => p.kind === 'codex_shard')).toHaveLength(3);
    expect(mixedActive.filter((p) => p.isBindSuccessMote)).toHaveLength(3);

    mixedDir.trigger(
      makeEvent({ id: 'r35_5_v2_post_prune_heal', kind: 'heal', targetId: 'ally_1', value: 15 }),
      { targetPos: BATTLE_STAGE_SLOTS.allyFront, delayMs: 0 },
    );
    expect(mixedDir.getActiveParticleCount()).toBe(29 + 9);
    expect(getActiveParticles(mixedDir)).toHaveLength(38);

    const dualDir = new BattleVfxDirector({ maxParticles: 80 });
    dualDir.trigger(
      makeEvent({ id: 'r35_5_v2_dual_1', kind: 'bind_success', targetId: 'foe_1', value: 90 }),
      { targetPos: BATTLE_STAGE_SLOTS.foeFront, delayMs: 200 },
    );
    dualDir.trigger(
      makeEvent({ id: 'r35_5_v2_dual_2', kind: 'bind_success', targetId: 'foe_2', value: 90 }),
      { targetPos: BATTLE_STAGE_SLOTS.foeBackSlots[0], delayMs: 440 },
    );
    expect(dualDir.getActiveParticleCount()).toBe(56);
    dualDir.setReducedStimulus(true);
    expect(dualDir.getActiveParticleCount()).toBe(12);
    expect(getActiveParticles(dualDir).filter((p) => p.ageMs === -200)).toHaveLength(6);
    expect(getActiveParticles(dualDir).filter((p) => p.ageMs === -440)).toHaveLength(6);

    const wrapDir = new BattleVfxDirector({ maxParticles: 80 });
    getInternals(wrapDir).particleCursor = 73;
    wrapDir.trigger(
      makeEvent({ id: 'r35_5_v2_wrap', kind: 'bind_success', targetId: 'foe_1', value: 90 }),
      { targetPos: BATTLE_STAGE_SLOTS.foeFront, delayMs: 320 },
    );
    wrapDir.setReducedStimulus(true);
    expect(wrapDir.getActiveParticleCount()).toBe(6);
    expect(getActiveParticles(wrapDir).filter((p) => p.kind === 'diamond')).toHaveLength(3);
    expect(getActiveParticles(wrapDir).filter((p) => p.kind === 'codex_shard')).toHaveLength(3);

    const tinyDir = new BattleVfxDirector({ maxParticles: 6 });
    tinyDir.trigger(
      makeEvent({ id: 'r35_5_v2_tiny', kind: 'bind_success', targetId: 'foe_1', value: 90 }),
      { targetPos: BATTLE_STAGE_SLOTS.foeFront, delayMs: 320 },
    );
    tinyDir.setReducedStimulus(true);
    expect(tinyDir.getActiveParticleCount()).toBeGreaterThan(0);
    expect(tinyDir.getActiveParticleCount()).toBeLessThanOrEqual(6);
    expect(tinyDir.getActiveParticleCount()).toBe(getActiveParticles(tinyDir).length);
  });
});

describe('[R36-5 Part B][P1] Live setReducedStimulus(true) clamps defeat-paired swap_enter (> 280ms) to 280ms', () => {
  it('clamps queued defeat-paired swap_enter in exact lockstep with clamped defeat_ring & defeat_fade (280ms) and preserves activeAge < 0 identity', () => {
    const dir = new BattleVfxDirector({ maxParticles: 80 });
    const internals = getInternals(dir);

    dir.triggerUnitDefeat('f0', BATTLE_STAGE_SLOTS.foeFront, 500, { element: 'fire' });
    dir.triggerUnitSwap('f1', 'in', {
      fromPos: BATTLE_STAGE_SLOTS.foeBackSlots[0],
      toPos: BATTLE_STAGE_SLOTS.foeFront,
      delayMs: 500,
    });

    dir.update(0.04);
    expect(dir.getUnitTransform('f1')).toEqual(IDENTITY_TRANSFORM);

    dir.setReducedStimulus(true);

    const ring = internals.stageEffects.find((fx) => fx.kind === 'defeat_ring');
    const fade = internals.unitMotions.find((m) => m.kind === 'defeat_fade' && m.unitId === 'f0');
    const swap = internals.unitMotions.find((m) => m.kind === 'swap_enter' && m.unitId === 'f1');
    expect(ring?.ageMs).toBe(-280);
    expect(fade).toBeDefined();
    expect(fade!.delayMs - fade!.ageMs).toBeCloseTo(280, 4);
    expect(swap).toBeDefined();
    expect(swap!.delayMs).toBeCloseTo(320, 4);
    expect(swap!.delayMs - swap!.ageMs).toBeCloseTo(280, 4);
    expect(dir.getUnitTransform('f1')).toEqual(IDENTITY_TRANSFORM);

    dir.update(0.279);
    expect(dir.getUnitTransform('f1')).toEqual(IDENTITY_TRANSFORM);
    expect(internals.stageEffects.find((fx) => fx.kind === 'defeat_ring')?.ageMs).toBeCloseTo(-1, 4);

    dir.update(0.001);
    expect(internals.stageEffects.find((fx) => fx.kind === 'defeat_ring')?.ageMs).toBeCloseTo(0, 4);
    const onsetTransform = dir.getUnitTransform('f1');
    expect(Math.hypot(onsetTransform.offsetX, onsetTransform.offsetY)).toBeGreaterThan(10);

    // Fallback when defeat_ring was omitted (non-finite pos): defeat_fade still clamps paired swap_enter
    const noRingDir = new BattleVfxDirector({ maxParticles: 80 });
    const noRingInt = getInternals(noRingDir);
    noRingDir.triggerUnitDefeat('f0', { x: Number.NaN, y: Number.NaN }, 520);
    noRingDir.triggerUnitSwap('f1', 'in', { delayMs: 520 });
    noRingDir.update(0.04);
    noRingDir.setReducedStimulus(true);
    const noRingSwap = noRingInt.unitMotions.find((m) => m.kind === 'swap_enter' && m.unitId === 'f1');
    expect(noRingInt.stageEffects.some((fx) => fx.kind === 'defeat_ring')).toBe(false);
    expect(noRingSwap!.delayMs - noRingSwap!.ageMs).toBeCloseTo(280, 4);
  });

  it('never clamps <= 280ms defeats (fx-r27 235ms range), standalone/off-beat/started swap_enter, or setReducedMotion(true) defeat_ring swaps', () => {
    const shortDefeatDir = new BattleVfxDirector({ maxParticles: 80 });
    shortDefeatDir.triggerUnitDefeat('f0', BATTLE_STAGE_SLOTS.foeFront, 235);
    shortDefeatDir.triggerUnitSwap('f1', 'in', { delayMs: 235 });
    shortDefeatDir.update(0.04);
    shortDefeatDir.setReducedStimulus(true);
    const shortSwap = getInternals(shortDefeatDir).unitMotions.find(
      (m) => m.kind === 'swap_enter' && m.unitId === 'f1',
    );
    expect(shortSwap!.delayMs).toBe(235);
    expect(shortSwap!.delayMs - shortSwap!.ageMs).toBeCloseTo(195, 4);

    const soloDir = new BattleVfxDirector({ maxParticles: 80 });
    soloDir.triggerUnitSwap('f1', 'in', { delayMs: 500 });
    soloDir.update(0.04);
    soloDir.setReducedStimulus(true);
    const soloSwap = getInternals(soloDir).unitMotions.find(
      (m) => m.kind === 'swap_enter' && m.unitId === 'f1',
    );
    expect(soloSwap!.delayMs).toBe(500);
    expect(soloSwap!.delayMs - soloSwap!.ageMs).toBeCloseTo(460, 4);

    const beatDir = new BattleVfxDirector({ maxParticles: 80 });
    beatDir.triggerUnitDefeat('f0', BATTLE_STAGE_SLOTS.foeFront, 500);
    beatDir.triggerUnitSwap('off_late', 'in', { delayMs: 531 });
    beatDir.triggerUnitSwap('off_early', 'in', { delayMs: 469 });
    beatDir.triggerUnitSwap('edge_late', 'in', { delayMs: 530 });
    beatDir.triggerUnitSwap('edge_early', 'in', { delayMs: 470 });
    beatDir.triggerUnitSwap('already_started', 'in', { delayMs: 0 });
    beatDir.update(0.04);
    const startedBefore = { ...beatDir.getUnitTransform('already_started') };
    beatDir.setReducedStimulus(true);

    const remainingOf = (unitId: string): number => {
      const m = getInternals(beatDir).unitMotions.find(
        (e) => e.kind === 'swap_enter' && e.unitId === unitId,
      );
      expect(m).toBeDefined();
      return m!.delayMs - m!.ageMs;
    };
    expect(remainingOf('off_late')).toBeCloseTo(491, 4);
    expect(remainingOf('off_early')).toBeCloseTo(429, 4);
    expect(remainingOf('edge_late')).toBeCloseTo(280, 4);
    expect(remainingOf('edge_early')).toBeCloseTo(280, 4);
    expect(beatDir.getUnitTransform('already_started')).toEqual(startedBefore);

    const rmDir = new BattleVfxDirector({ maxParticles: 80 });
    rmDir.triggerUnitDefeat('f0', BATTLE_STAGE_SLOTS.foeFront, 235);
    rmDir.triggerUnitSwap('f1', 'in', { delayMs: 235 });
    rmDir.update(0.04);
    rmDir.setReducedMotion(true);
    rmDir.setReducedStimulus(true);
    const rmSwap = getInternals(rmDir).unitMotions.find(
      (m) => m.kind === 'swap_enter' && m.unitId === 'f1',
    );
    expect(rmSwap!.delayMs).toBe(235);
    expect(rmSwap!.delayMs - rmSwap!.ageMs).toBeCloseTo(195, 4);
  });
});

describe('[R36-5 Part A][P0/P1/P2] Live setReducedStimulus(true) full steady-state isCalmMultiHit parity', () => {
  it('[P0-1][P0-2][P2-1] prunes queued multi-hit pendingHitstops (without mutating PendingHitstop shape), shakes, hitFlashes, impact_flash, lunge, follow-up particles, and clamps Hit #0 recoil', () => {
    const steadyDir = new BattleVfxDirector({
      reducedMotion: false,
      reducedStimulus: true,
      maxParticles: 80,
    });
    const liveDir = new BattleVfxDirector({
      reducedMotion: false,
      reducedStimulus: false,
      maxParticles: 80,
    });

    // Wave-0 neutral heavy hit + Hit #1 crit + Hit #2 crit (under R32-5 v3: pre-toggle pendingHitstops.length === 2!)
    const delays = [200, 245, 290] as const;
    for (let i = 0; i < 3; i += 1) {
      const ev = makeEvent({
        id: `r36_5a_v2_mix_${i}`,
        kind: i === 0 ? 'hit' : 'crit',
        sourceId: 'ally_1',
        targetId: 'foe_1',
        value: i === 0 ? 22 : 44,
        effectiveness: 'neutral',
      });
      const baseCtx = {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'water' as const,
        skillTier: 'heavy' as const,
        multiHitIndex: i,
        multiHitTotal: 3,
      };
      steadyDir.trigger(ev, { ...baseCtx, delayMs: delays[i] });
      liveDir.trigger(ev, { ...baseCtx, delayMs: delays[i] });
    }

    const steadyInt = getInternals(steadyDir);
    const liveInt = getInternals(liveDir);

    // Pre-toggle full mode queued 2 multi-hit hitstops under R32-5 v3 (45ms wave-0 light + 75ms hit#1 crit)
    // AND PendingHitstop objects MUST remain strictly { delayRemainingMs, durationMs } (no enumerable isMultiHit!)
    expect(liveInt.pendingHitstops).toEqual([
      { delayRemainingMs: 200, durationMs: VFX_TIMING_MS.hitstopLight },
      { delayRemainingMs: 245, durationMs: VFX_TIMING_MS.hitstopCrit },
    ]);
    for (const h of liveInt.pendingHitstops) {
      expect(Object.keys(h).sort()).toEqual(['delayRemainingMs', 'durationMs']);
    }
    expect(liveInt.shakes).toHaveLength(3);
    expect(liveInt.hitFlashes).toHaveLength(1);
    expect(liveInt.stageEffects.filter((fx) => fx.kind === 'impact_flash')).toHaveLength(1);
    expect(liveInt.unitMotions.filter((m) => m.kind === 'lunge')).toHaveLength(1);
    expect(liveInt.unitMotions.find((m) => m.kind === 'recoil' && m.delayMs === 200)?.distance).toBe(14);
    expect(liveInt.unitMotions.find((m) => m.kind === 'recoil' && m.delayMs === 200)?.durationMs).toBe(160);
    expect(liveDir.getActiveParticleCount()).toBe(11 + 12 + 12); // heavy hit 11 + 2 * round(21*0.55)=12

    // Steady-state reducedStimulus queued 0 hitstops/shakes/hitFlashes/impact_flash/lunge, clamped recoil (8px/110ms), and 11 Hit #0 particles
    expect(steadyInt.pendingHitstops).toHaveLength(0);
    expect(steadyInt.shakes).toHaveLength(0);
    expect(steadyInt.hitFlashes).toHaveLength(0);
    expect(steadyInt.stageEffects.filter((fx) => fx.kind === 'impact_flash')).toHaveLength(0);
    expect(steadyInt.unitMotions.filter((m) => m.kind === 'lunge')).toHaveLength(0);
    expect(steadyInt.unitMotions.find((m) => m.kind === 'recoil' && m.delayMs === 200)?.distance).toBe(8);
    expect(steadyInt.unitMotions.find((m) => m.kind === 'recoil' && m.delayMs === 200)?.durationMs).toBe(110);
    expect(steadyDir.getActiveParticleCount()).toBe(11);

    // Advance 20ms (all 3 hits still queued) then live toggle ON
    steadyDir.update(0.02);
    liveDir.update(0.02);
    liveDir.setReducedStimulus(true);

    expect(liveInt.pendingHitstops, 'queued multi-hit pendingHitstops pruned to 0').toHaveLength(0);
    expect(liveInt.multiHitCritHitstopBursts.size, 'queued future burst state deleted').toBe(0);
    expect(liveInt.shakes, 'queued multi-hit shakes pruned to 0').toHaveLength(0);
    expect(liveInt.hitFlashes, 'queued multi-hit hitFlashes pruned to 0').toHaveLength(0);
    expect(
      liveInt.stageEffects.filter((fx) => fx.kind === 'impact_flash'),
      'queued multi-hit impact_flash pruned to 0',
    ).toHaveLength(0);
    expect(
      liveInt.unitMotions.filter((m) => m.kind === 'lunge'),
      'queued multi-hit lunge pruned to 0',
    ).toHaveLength(0);
    const liveHit0Recoil = liveInt.unitMotions.find((m) => m.kind === 'recoil' && m.delayMs === 200);
    expect(liveHit0Recoil?.distance, 'queued Hit #0 recoil clamped to 8px').toBe(8);
    expect(liveHit0Recoil?.durationMs, 'queued Hit #0 recoil clamped to 110ms').toBe(110);
    expect(
      liveDir.getActiveParticleCount(),
      'queued multi-hit follow-up particles pruned to exact Hit #0 count (11)',
    ).toBe(11);
    expect(getActiveParticles(liveDir)).toHaveLength(11);

    // Advancing across the 200..320ms impact window matches steady-state reducedStimulus transform & zero stimulus
    const rec = createPaintRecorder();
    for (let step = 0; step < 12; step += 1) {
      steadyDir.update(0.02);
      liveDir.update(0.02);
      expect(liveDir.getHitstopRemainingMs()).toBe(0);
      expect(liveDir.getCameraOffset()).toEqual({ x: 0, y: 0 });
      expect(liveDir.getUnitTransform('ally_1')).toEqual(IDENTITY_TRANSFORM);
      expect(liveDir.getUnitTransform('foe_1')).toEqual(steadyDir.getUnitTransform('foe_1'));
      expect(liveDir.getUnitTransform('foe_1').hitFlash).toBe(0);
      liveDir.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    }
    expect(rec.saveDepth()).toBe(0);
    expect(rec.paints.filter((p) => isWarmIvoryStyle(p.style))).toHaveLength(0);

    // Toggle back OFF does not resurrect pruned entries
    liveDir.setReducedStimulus(false);
    expect(liveInt.pendingHitstops).toHaveLength(0);
    expect(liveInt.shakes).toHaveLength(0);
    expect(liveInt.hitFlashes).toHaveLength(0);
    expect(liveInt.stageEffects.filter((fx) => fx.kind === 'impact_flash')).toHaveLength(0);
    expect(liveInt.unitMotions.filter((m) => m.kind === 'lunge')).toHaveLength(0);
  });

  it('[P1-1] deduplicates/merges queued staggered shield_pierce & shield_absorb StageEffects with exact rendered-stroke parity while keeping already-started Hit #0 intact and preserving uni_rubble_ward first shield', () => {
    // 1. Mid-flight 3-hit pierce (0/45/90ms): toggle at t=16ms keeps Hit #0 intact (0 alpha pop / 0 geometry snap),
    //    merges/compacts queued Hit #1 & Hit #2 shield_pierce StageEffects -> strictly 1 overlay + 4 metal_gleam + exact stroke parity!
    const singlePierceSteady = new BattleVfxDirector({ reducedMotion: false, reducedStimulus: true, maxParticles: 80 });
    singlePierceSteady.trigger(
      makeEvent({ id: 'r36_5a_v2_prc_base', kind: 'hit', value: 18 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'water',
        skillTier: 'light',
        delayMs: 0,
        piercesShield: true,
      },
    );

    const pierceDir = new BattleVfxDirector({ maxParticles: 80 });
    for (let i = 0; i < 3; i += 1) {
      pierceDir.trigger(
        makeEvent({ id: `r36_5a_v2_pierce_${i}`, kind: 'hit', value: 18 }),
        {
          sourcePos: BATTLE_STAGE_SLOTS.allyFront,
          targetPos: BATTLE_STAGE_SLOTS.foeFront,
          element: 'water',
          skillTier: 'light',
          delayMs: i * 45,
          multiHitIndex: i,
          multiHitTotal: 3,
          piercesShield: true,
        },
      );
    }
    expect(getInternals(pierceDir).stageEffects.filter((fx) => fx.kind === 'shield_pierce')).toHaveLength(3);
    expect(pierceDir.getActiveParticleCount()).toBe(28); // Hit #0: 8+4, Hit #1: 4+4, Hit #2: 4+4

    singlePierceSteady.update(0.016);
    pierceDir.update(0.016); // Hit #0 started (frozen in 45ms hitstop -> ageMs=0), Hit #1 (-29) & Hit #2 (-74) queued
    const hit0Before = getInternals(pierceDir).stageEffects.find((fx) => fx.kind === 'shield_pierce')!;
    const hit0ScaleBefore = hit0Before.scale;
    const hit0AgeBefore = hit0Before.ageMs;

    pierceDir.setReducedStimulus(true);

    const pierceInt = getInternals(pierceDir);
    const survivingPierces = pierceInt.stageEffects.filter((fx) => fx.kind === 'shield_pierce');
    expect(survivingPierces, 'mid-flight staggered 3-hit shield_pierce deduplicated to 1 StageEffect').toHaveLength(1);
    expect(survivingPierces[0]!.ageMs, 'Hit #0 ageMs unchanged (zero alpha pop)').toBeCloseTo(hit0AgeBefore, 6);
    expect(survivingPierces[0]!.durationMs, 'Hit #0 extended duration bounded within calm cap <= 520ms').toBeGreaterThanOrEqual(360);
    expect(survivingPierces[0]!.durationMs).toBeLessThanOrEqual(520);
    expect(survivingPierces[0]!.scale, 'Hit #0 scale unchanged').toBe(hit0ScaleBefore);
    expect(pierceInt.shakes, 'already-started Hit #0 shake survives while queued Hit #1/#2 shakes are pruned').toHaveLength(1);
    expect(pierceInt.shakes[0]!.ageMs).toBeGreaterThanOrEqual(0);
    expect(pierceInt.hitFlashes, 'already-started Hit #0 hitFlash survives').toHaveLength(1);
    expect(pierceInt.unitMotions.filter((m) => m.kind === 'lunge'), 'already-started Hit #0 lunge survives').toHaveLength(1);
    expect(pierceDir.getActiveParticleCount(), 'matches steady-state pierce particle count (12)').toBe(12);
    expect(getActiveParticles(pierceDir).filter((p) => p.kind === 'metal_gleam')).toHaveLength(4);

    // Advance to t=110ms (when uncoalesced 0/45/90ms pierce overlays would all stack) -> exact 1:1 rendered-stroke parity
    isolateStageKind(singlePierceSteady, 'shield_pierce');
    isolateStageKind(pierceDir, 'shield_pierce');
    singlePierceSteady.update(0.094);
    pierceDir.update(0.094);
    const steadyPrcRec = createPaintRecorder();
    const livePrcRec = createPaintRecorder();
    singlePierceSteady.draw(steadyPrcRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    pierceDir.draw(livePrcRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    expect(livePrcRec.saveDepth()).toBe(0);
    expect(livePrcRec.strokes().length, 'exact single-overlay shield_pierce rendered stroke count').toBe(
      steadyPrcRec.strokes().length,
    );
    expect(livePrcRec.fills().length).toBe(steadyPrcRec.fills().length);

    // 1b. Post-hitstop visible & decaying Hit #0 (ageMs > 0) with larger queued follow-up shieldAbsorbed:
    //     mergeCalmShieldOverlay MUST NOT mutate prior.durationMs/scale/ageMs -> zero alpha pop & zero geometry snap!
    const decayingDir = new BattleVfxDirector({ maxParticles: 80 });
    for (let i = 0; i < 3; i += 1) {
      decayingDir.trigger(
        makeEvent({ id: `r36_5a_v2_decay_${i}`, kind: 'hit', value: 0 }),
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
    decayingDir.update(0.065); // past 45ms hitstop -> Hit #0 ageMs = 20 > 0; Hit #1 (-15) & Hit #2 (-95) still queued
    const decHit0Before = getInternals(decayingDir).stageEffects.find((fx) => fx.kind === 'shield_absorb')!;
    expect(decHit0Before.ageMs).toBeGreaterThan(0);
    const decDurBefore = decHit0Before.durationMs;
    const decScaleBefore = decHit0Before.scale;
    const decAgeBefore = decHit0Before.ageMs;

    decayingDir.setReducedStimulus(true);
    const decAfter = getInternals(decayingDir).stageEffects.filter((fx) => fx.kind === 'shield_absorb');
    expect(decAfter, 'visible decaying Hit #0 + 2 queued follow-ups deduplicated to 1 StageEffect').toHaveLength(1);
    expect(decAfter[0]!.ageMs, 'visible Hit #0 ageMs strictly unchanged').toBeCloseTo(decAgeBefore, 6);
    expect(decAfter[0]!.durationMs, 'visible Hit #0 durationMs strictly unchanged (no t rewind)').toBe(decDurBefore);
    expect(decAfter[0]!.scale, 'visible Hit #0 scale strictly unchanged (no geometry snap)').toBe(decScaleBefore);

    // 2. All-queued staggered 3-hit shield_absorb (200/245/290ms): live toggle merges duration to exact steady-state parity
    const steadyAbsDir = new BattleVfxDirector({ reducedMotion: false, reducedStimulus: true, maxParticles: 80 });
    const liveAbsDir = new BattleVfxDirector({ reducedMotion: false, reducedStimulus: false, maxParticles: 80 });
    for (let i = 0; i < 3; i += 1) {
      const ev = makeEvent({ id: `r36_5a_v2_qabs_${i}`, kind: 'hit', value: 0 });
      const ctx = {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'water' as const,
        skillTier: 'light' as const,
        delayMs: 200 + i * 45,
        multiHitIndex: i,
        multiHitTotal: 3,
        shieldAbsorbed: 12 + i * 8,
      };
      steadyAbsDir.trigger(ev, ctx);
      liveAbsDir.trigger(ev, ctx);
    }
    expect(getInternals(liveAbsDir).stageEffects.filter((fx) => fx.kind === 'shield_absorb')).toHaveLength(3);
    steadyAbsDir.update(0.02);
    liveAbsDir.update(0.02);
    liveAbsDir.setReducedStimulus(true);

    const steadyAbsFx = getInternals(steadyAbsDir).stageEffects.filter((fx) => fx.kind === 'shield_absorb');
    const liveAbsFx = getInternals(liveAbsDir).stageEffects.filter((fx) => fx.kind === 'shield_absorb');
    expect(steadyAbsFx).toHaveLength(1);
    expect(liveAbsFx, 'all-queued 3-hit shield_absorb merged into strictly 1 StageEffect').toHaveLength(1);
    expect(liveAbsFx[0]!.ageMs).toBeCloseTo(steadyAbsFx[0]!.ageMs, 4);
    expect(liveAbsFx[0]!.durationMs, 'extended calm duration matches steady-state (410ms)').toBeCloseTo(
      steadyAbsFx[0]!.durationMs,
      4,
    );
    expect(liveAbsFx[0]!.scale).toBeCloseTo(steadyAbsFx[0]!.scale, 4);

    // Advance to t=310ms (all 3 uncoalesced 200/245/290ms overlays would be visible!) -> exact stroke & geom parity
    isolateStageKind(steadyAbsDir, 'shield_absorb');
    isolateStageKind(liveAbsDir, 'shield_absorb');
    steadyAbsDir.update(0.29);
    liveAbsDir.update(0.29);
    const steadyAbsRec = createPaintRecorder();
    const liveAbsRec = createPaintRecorder();
    steadyAbsDir.draw(steadyAbsRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    liveAbsDir.draw(liveAbsRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    expect(liveAbsRec.fills().length).toBe(0);
    expect(liveAbsRec.strokes().length).toBe(steadyAbsRec.strokes().length);
    expect(liveAbsRec.geomOps).toEqual(steadyAbsRec.geomOps);

    // 3. uni_rubble_ward: Hit #0 unshielded (0ms), Hit #1 shielded (45ms), Hit #2 shielded (90ms)
    //    Toggle at t=16ms merges Hit #2 into Hit #1 -> strictly 1 shield_absorb (durationMs=365), 12 particles (8 water + 4 shard)!
    const wardDir = new BattleVfxDirector({ maxParticles: 80 });
    for (let i = 0; i < 3; i += 1) {
      wardDir.trigger(
        makeEvent({ id: `r36_5a_v2_ward_${i}`, kind: 'hit', value: i === 0 ? 14 : 6 }),
        {
          sourcePos: BATTLE_STAGE_SLOTS.allyFront,
          targetPos: BATTLE_STAGE_SLOTS.foeFront,
          element: 'water',
          skillTier: 'light',
          delayMs: i * 45,
          multiHitIndex: i,
          multiHitTotal: 3,
          shieldAbsorbed: i === 0 ? 0 : 7,
        },
      );
    }
    expect(getInternals(wardDir).stageEffects.filter((fx) => fx.kind === 'shield_absorb')).toHaveLength(2);
    expect(wardDir.getActiveParticleCount()).toBe(24);
    wardDir.update(0.016);
    wardDir.setReducedStimulus(true);

    const wardShields = getInternals(wardDir).stageEffects.filter((fx) => fx.kind === 'shield_absorb');
    expect(wardShields, 'uni_rubble_ward Hit #2 merges into Hit #1 -> strictly 1 shield_absorb').toHaveLength(1);
    expect(wardShields[0]!.ageMs).toBeCloseTo(-29, 4);
    expect(wardShields[0]!.durationMs).toBeCloseTo(365, 4);
    expect(wardDir.getActiveParticleCount(), 'matches steady-state uni_rubble_ward count (12)').toBe(12);
    expect(getActiveParticles(wardDir).filter((p) => p.kind === 'shard')).toHaveLength(4);
    expect(getActiveParticles(wardDir).filter((p) => p.kind === 'water_drop')).toHaveLength(8);

    // 4. Evicted Hit #0 fallback: if Hit #0 shield_absorb was evicted before toggle, Hit #1 MUST survive and absorb Hit #2 (never 0 overlays!)
    const evictedDir = new BattleVfxDirector({ maxParticles: 80 });
    for (let i = 0; i < 3; i += 1) {
      evictedDir.trigger(
        makeEvent({ id: `r36_5a_v2_evict_${i}`, kind: 'hit', value: 0 }),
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
    const evInt = getInternals(evictedDir);
    const firstAbsIdx = evInt.stageEffects.findIndex((fx) => fx.kind === 'shield_absorb');
    expect(firstAbsIdx).toBeGreaterThanOrEqual(0);
    evInt.stageEffects.splice(firstAbsIdx, 1);
    expect(evInt.stageEffects.filter((fx) => fx.kind === 'shield_absorb')).toHaveLength(2);

    evictedDir.setReducedStimulus(true);
    const remainingEvicted = evInt.stageEffects.filter((fx) => fx.kind === 'shield_absorb');
    expect(remainingEvicted, 'when Hit #0 was evicted, Hit #1 survives and absorbs Hit #2 -> 1 overlay').toHaveLength(1);
    expect(remainingEvicted[0]!.ageMs).toBe(-245);
    expect(remainingEvicted[0]!.durationMs).toBe(365);
  });

  it('[P1-2] preserves distinct-caster Beat-1 uni_rubble_ward and >180ms Turn-N+1 first shield overlays & rebound shards via findActiveShieldOverlay guards', () => {
    // 1. Distinct caster Beat-1 uni_rubble_ward:
    //    Beat-0 (0ms): ally_1 hits shielded foe_1
    //    Beat-1 (150/195/240ms): ally_2 executes 3-hit uni_rubble_ward (Hit #0 unshielded, Hit #1/#2 shielded)
    //    Hit #1 is ally_2's FIRST shield_absorb -> MUST survive (not falsely tagged against ally_1!)
    //    Hit #2 is ally_2's duplicate follow-up -> merges into ally_2's Hit #1 and prunes its 4 duplicate shards!
    const distinctDir = new BattleVfxDirector({ maxParticles: 80 });
    distinctDir.trigger(
      makeEvent({ id: 'r36_5a_v2_dc_a1', kind: 'hit', sourceId: 'ally_1', targetId: 'foe_1', value: 0 }),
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
      distinctDir.trigger(
        makeEvent({
          id: `r36_5a_v2_dc_a2_${i}`,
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

    distinctDir.update(0.016);
    distinctDir.setReducedStimulus(true);

    const distinctShields = getInternals(distinctDir).stageEffects.filter(
      (fx) => fx.kind === 'shield_absorb',
    );
    expect(distinctShields, 'both ally_1 and ally_2 retain their own shield_absorb overlay').toHaveLength(2);
    expect(distinctShields.filter((fx) => fx.sourceId === 'ally_1')).toHaveLength(1);
    expect(distinctShields.filter((fx) => fx.sourceId === 'ally_2')).toHaveLength(1);
    expect(
      getActiveParticles(distinctDir).filter((p) => p.kind === 'shard'),
      'ally_1 (4) + ally_2 first uni_rubble_ward (4) = 8 rebound shards (ally_2 Hit #2 4 duplicate shards pruned)',
    ).toHaveLength(8);

    // 2. Same-caster Turn-N+1 (> 180ms gap: Turn N @0ms, Turn N+1 Hit #0 unshielded @180ms, Hit #1 shielded @225ms, Hit #2 shielded @270ms)
    const turnGapDir = new BattleVfxDirector({ maxParticles: 80 });
    turnGapDir.trigger(
      makeEvent({ id: 'r36_5a_v2_tg_n', kind: 'hit', sourceId: 'ally_1', targetId: 'foe_1', value: 0 }),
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
      turnGapDir.trigger(
        makeEvent({
          id: `r36_5a_v2_tg_n1_${i}`,
          kind: 'hit',
          sourceId: 'ally_1',
          targetId: 'foe_1',
          value: i === 0 ? 12 : 6,
        }),
        {
          sourcePos: BATTLE_STAGE_SLOTS.allyFront,
          targetPos: BATTLE_STAGE_SLOTS.foeFront,
          element: 'water',
          skillTier: 'light',
          delayMs: 180 + i * 45,
          multiHitIndex: i,
          multiHitTotal: 3,
          shieldAbsorbed: i === 0 ? 0 : 7,
        },
      );
    }

    turnGapDir.update(0.016);
    turnGapDir.setReducedStimulus(true);

    expect(
      getInternals(turnGapDir).stageEffects.filter((fx) => fx.kind === 'shield_absorb'),
      'gap 225ms > 180ms separates Turn N+1 first uni_rubble_ward from Turn N -> 2 overlays',
    ).toHaveLength(2);
    expect(
      getActiveParticles(turnGapDir).filter((p) => p.kind === 'shard'),
      'Turn N (4) + Turn N+1 first uni_rubble_ward (4) = 8 rebound shards',
    ).toHaveLength(8);
  });

  it('[P1-3] cleans up queued multiHitCritHitstopBursts and unexecuted follow-up crit claims on setReducedStimulus(true) while never allowing double-freeze after toggle-back', () => {
    // Case A: Already-started Wave-0 neutral (0ms, 45ms light) + queued Hit #1 crit (45ms, 75ms crit)
    //         Toggle ON at t=16ms prunes Hit #1's unexecuted crit hitstop AND clears burst.claimed = false.
    //         Toggle OFF at t=60ms -> live Hit #2 crit at t=90ms MUST earn its 1 crit hitstop, Hit #3 suppressed!
    const unexecDir = new BattleVfxDirector({ maxParticles: 80 });
    unexecDir.trigger(
      makeEvent({ id: 'r36_5a_v2_p13_a0', kind: 'hit', effectiveness: 'neutral' }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'metal',
        skillTier: 'light',
        delayMs: 0,
        multiHitIndex: 0,
        multiHitTotal: 4,
      },
    );
    unexecDir.trigger(
      makeEvent({ id: 'r36_5a_v2_p13_a1', kind: 'crit' }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'metal',
        skillTier: 'light',
        delayMs: 45,
        multiHitIndex: 1,
        multiHitTotal: 4,
      },
    );
    expect(getInternals(unexecDir).pendingHitstops).toEqual([
      { delayRemainingMs: 45, durationMs: VFX_TIMING_MS.hitstopCrit },
    ]);
    expect(getInternals(unexecDir).multiHitCritHitstopBursts.get('ally_1')?.claimed).toBe(true);

    unexecDir.update(0.016);
    unexecDir.setReducedStimulus(true);
    expect(getInternals(unexecDir).pendingHitstops).toHaveLength(0);
    expect(
      getInternals(unexecDir).multiHitCritHitstopBursts.get('ally_1')?.claimed,
      'pruning unexecuted follow-up crit hitstop clears claimed so toggle-back does not starve later crits',
    ).toBe(false);

    unexecDir.update(0.044); // t = 60ms (past Wave-0 45ms light hitstop; pruned Hit #1 did NOT fire)
    expect(unexecDir.getHitstopRemainingMs()).toBe(0);
    unexecDir.setReducedStimulus(false);
    unexecDir.update(0.03); // t = 90ms

    unexecDir.trigger(
      makeEvent({ id: 'r36_5a_v2_p13_a2', kind: 'crit' }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'metal',
        skillTier: 'light',
        delayMs: 0,
        multiHitIndex: 2,
        multiHitTotal: 4,
      },
    );
    expect(
      unexecDir.getHitstopRemainingMs(),
      'Hit #2 earns the cast crit hitstop after Hit #1 was pruned before execution',
    ).toBe(VFX_TIMING_MS.hitstopCrit);

    // Hit #3 crit (delay=45ms) MUST be suppressed since Hit #2 now claimed & executed the cast crit hitstop
    unexecDir.trigger(
      makeEvent({ id: 'r36_5a_v2_p13_a3', kind: 'crit' }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'metal',
        skillTier: 'light',
        delayMs: 45,
        multiHitIndex: 3,
        multiHitTotal: 4,
      },
    );
    expect(getInternals(unexecDir).pendingHitstops).toHaveLength(0);

    // Case B: Wave-0 ALREADY EXECUTED a crit hitstop (0ms, 75ms) -> toggle ON -> toggle OFF -> Hit #2 crit MUST NOT double-freeze!
    const execWave0Dir = new BattleVfxDirector({ maxParticles: 80 });
    execWave0Dir.trigger(
      makeEvent({ id: 'r36_5a_v2_p13_b0', kind: 'crit' }),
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
    expect(execWave0Dir.getHitstopRemainingMs()).toBe(VFX_TIMING_MS.hitstopCrit);
    execWave0Dir.update(0.016);
    execWave0Dir.setReducedStimulus(true);
    expect(getInternals(execWave0Dir).multiHitCritHitstopBursts.get('ally_1')?.claimed).toBe(true);
    execWave0Dir.update(0.064); // t = 80ms -> Wave-0 crit hitstop finished
    expect(execWave0Dir.getHitstopRemainingMs()).toBe(0);
    execWave0Dir.setReducedStimulus(false);
    execWave0Dir.update(0.01); // t = 90ms
    execWave0Dir.trigger(
      makeEvent({ id: 'r36_5a_v2_p13_b2', kind: 'crit' }),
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
    expect(
      execWave0Dir.getHitstopRemainingMs(),
      'Wave-0 already executed crit hitstop -> toggle-back Hit #2 MUST NOT double-freeze',
    ).toBe(0);

    // Case C: Wave-0 neutral + Hit #1 crit ALREADY EXECUTED at t=45ms -> toggle ON at t=60ms -> toggle OFF at t=125ms -> Hit #2 crit MUST NOT double-freeze!
    const execFollowDir = new BattleVfxDirector({ maxParticles: 80 });
    execFollowDir.trigger(
      makeEvent({ id: 'r36_5a_v2_p13_c0', kind: 'hit', effectiveness: 'neutral' }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'metal',
        skillTier: 'light',
        delayMs: 0,
        multiHitIndex: 0,
        multiHitTotal: 3,
      },
    );
    execFollowDir.trigger(
      makeEvent({ id: 'r36_5a_v2_p13_c1', kind: 'crit' }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'metal',
        skillTier: 'light',
        delayMs: 45,
        multiHitIndex: 1,
        multiHitTotal: 3,
      },
    );
    execFollowDir.update(0.05); // t = 50ms -> Hit #1 crit hitstop ALREADY fired!
    expect(execFollowDir.getHitstopRemainingMs()).toBeGreaterThan(0);
    execFollowDir.update(0.01); // t = 60ms
    execFollowDir.setReducedStimulus(true);
    execFollowDir.update(0.065); // t = 125ms -> hitstop expired
    expect(execFollowDir.getHitstopRemainingMs()).toBe(0);
    execFollowDir.setReducedStimulus(false);
    execFollowDir.update(0.01); // t = 135ms
    execFollowDir.trigger(
      makeEvent({ id: 'r36_5a_v2_p13_c2', kind: 'crit' }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'metal',
        skillTier: 'light',
        delayMs: 0,
        multiHitIndex: 2,
        multiHitTotal: 3,
      },
    );
    expect(
      execFollowDir.getHitstopRemainingMs(),
      'Hit #1 already executed crit hitstop -> toggle-back Hit #2 MUST NOT double-freeze',
    ).toBe(0);
  });

  it('[P2-2] preserves unrelated queued non-multi-hit items, exact 30ms same-beat shield_break upgrades, and parallel hitstop lockstep across overflow', () => {
    // 1. Single-hit crit (delayMs: 220 on foe_2) alongside queued 3-hit crit (delayMs: 600/645/690 on foe_1)
    const dir = new BattleVfxDirector({ maxParticles: 80 });
    const internals = getInternals(dir);

    dir.trigger(
      makeEvent({ id: 'r36_5a_v2_single_crit', kind: 'crit', targetId: 'foe_2', value: 50 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeBackSlots[0],
        element: 'fire',
        skillTier: 'light',
        delayMs: 220,
      },
    );
    for (let i = 0; i < 3; i += 1) {
      dir.trigger(
        makeEvent({ id: `r36_5a_v2_mh_${i}`, kind: 'crit', targetId: 'foe_1', value: 30 }),
        {
          sourcePos: BATTLE_STAGE_SLOTS.allyFront,
          targetPos: BATTLE_STAGE_SLOTS.foeFront,
          element: 'water',
          skillTier: 'light',
          delayMs: 600 + i * 45,
          multiHitIndex: i,
          multiHitTotal: 3,
        },
      );
    }

    dir.setReducedStimulus(true);

    expect(internals.pendingHitstops, 'single-hit pendingHitstop preserved with exact shape').toEqual([
      { delayRemainingMs: 220, durationMs: VFX_TIMING_MS.hitstopCrit },
    ]);
    expect(internals.shakes, 'single-hit shake preserved').toHaveLength(1);
    expect(internals.shakes[0]!.ageMs).toBe(-220);
    expect(internals.hitFlashes, 'single-hit hitFlash preserved').toHaveLength(1);
    expect(internals.hitFlashes[0]!.unitId).toBe('foe_2');
    expect(
      internals.unitMotions.filter((m) => m.kind === 'lunge'),
      'single-hit lunge preserved while multi-hit lunge is pruned',
    ).toHaveLength(1);
    expect(internals.unitMotions.find((m) => m.kind === 'lunge')?.delayMs).toBe(220);
    expect(internals.unitMotions.find((m) => m.kind === 'recoil' && m.unitId === 'foe_2')?.distance).toBe(20);
    const survivingFlashes = internals.stageEffects.filter((fx) => fx.kind === 'impact_flash');
    expect(survivingFlashes, 'single-hit impact_flash preserved').toHaveLength(1);
    expect(survivingFlashes[0]!.targetId).toBe('foe_2');
    expect(survivingFlashes[0]!.suppressCoreFlare).toBe(true);
    expect(dir.getActiveParticleCount()).toBe(36);

    // 2. Exact 30ms (UNIT_HIT_FLASH_SAME_BEAT_MS) shield_break coalescing onto queued multi-hit Hit #0
    //    MUST preserve BOTH impact_flash AND hitFlash (P2-2: <= 30ms parity!)
    for (const beatDeltaMs of [0, 30] as const) {
      const breakDir = new BattleVfxDirector({ maxParticles: 80 });
      const breakInt = getInternals(breakDir);
      breakDir.trigger(
        makeEvent({ id: `r36_5a_v2_sb_hit0_${beatDeltaMs}`, kind: 'crit', targetId: 'foe_1', value: 42 }),
        {
          sourcePos: BATTLE_STAGE_SLOTS.allyFront,
          targetPos: BATTLE_STAGE_SLOTS.foeFront,
          element: 'metal',
          skillTier: 'light',
          delayMs: 200,
          multiHitIndex: 0,
          multiHitTotal: 2,
        },
      );
      breakDir.trigger(
        makeEvent({ id: `r36_5a_v2_sb_ev_${beatDeltaMs}`, kind: 'shield_break', targetId: 'foe_1', label: '破盾' }),
        {
          targetPos: BATTLE_STAGE_SLOTS.foeFront,
          delayMs: 200 + beatDeltaMs,
        },
      );
      breakDir.setReducedStimulus(true);

      expect(
        breakInt.stageEffects.filter((fx) => fx.kind === 'impact_flash'),
        `delta=${beatDeltaMs}ms: shield_break-upgraded impact_flash survives`,
      ).toHaveLength(1);
      expect(
        breakInt.hitFlashes,
        `delta=${beatDeltaMs}ms: shield_break-upgraded hitFlash survives (<= 30ms coalescing parity)`,
      ).toHaveLength(1);
      expect(breakInt.pendingHitstops).toEqual([
        { delayRemainingMs: 200 + beatDeltaMs, durationMs: VFX_TIMING_MS.hitstopBreak },
      ]);
      expect(breakInt.shakes).toHaveLength(1);
    }

    // 3. MAX_PENDING_HITSTOPS (16) overflow lockstep: push 18 alternating multi-hit & single-hit hitstops,
    //    verify parallel flag shifts in exact lockstep so live setReducedStimulus(true) keeps ONLY the single-hit entries!
    const overflowDir = new BattleVfxDirector({ maxParticles: 80 });
    for (let i = 0; i < 18; i += 1) {
      const isMh = i % 2 === 0;
      overflowDir.trigger(
        makeEvent({
          id: `r36_5a_v2_ovf_${i}`,
          kind: 'crit',
          sourceId: `caster_${i}`,
          targetId: 'foe_1',
        }),
        {
          sourcePos: BATTLE_STAGE_SLOTS.allyFront,
          targetPos: BATTLE_STAGE_SLOTS.foeFront,
          element: 'fire',
          delayMs: 100 + i * 20,
          ...(isMh ? { multiHitIndex: 0, multiHitTotal: 2 } : {}),
        },
      );
    }
    expect(getInternals(overflowDir).pendingHitstops).toHaveLength(16);
    // Advance past the first surviving entry (i=2 -> delay=140ms) so update() compaction also tests parallel lockstep!
    overflowDir.update(0.15);
    expect(getInternals(overflowDir).pendingHitstops).toHaveLength(15);

    overflowDir.setReducedStimulus(true);
    // Surviving indices before toggle were i=3..17 (15 entries): odd i are single-hit (3,5,7,9,11,13,15,17 => 8 entries)
    expect(getInternals(overflowDir).pendingHitstops).toHaveLength(8);
    expect(PALETTE.inkDeep).toBeTruthy();
  });
});
