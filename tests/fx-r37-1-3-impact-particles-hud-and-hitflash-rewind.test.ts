import { describe, expect, it } from 'vitest';
import { BATTLE_STAGE_SLOTS, VIEWPORT, type Point2D } from '../src/render/coords';
import type { SkillVisualTier } from '../src/render/fxSkillCatalog';
import type { ElementId } from '../src/render/palette';
import { BattleVfxDirector, VFX_TIMING_MS } from '../src/render/vfx';
import type { BattleEventKind, BattleEventView } from '../src/ui/viewModel';

interface InternalParticle {
  active: boolean;
  kind: string;
  ageMs: number;
  durationMs: number;
  x: number;
  y: number;
  vx: number;
  vy: number;
  ay: number;
  drag: number;
  size: number;
  spin: number;
  isMultiHitFollowUp?: boolean;
}

interface InternalHitFlash {
  readonly unitId: string;
  ageMs: number;
  durationMs: number;
  isMultiHit?: boolean;
}

interface DirectorInternals {
  particles: InternalParticle[];
  stageEffects: Array<{ kind: string }>;
  hitFlashes: InternalHitFlash[];
}

interface AffineMatrix {
  readonly a: number;
  readonly b: number;
  readonly c: number;
  readonly d: number;
  readonly e: number;
  readonly f: number;
}

interface WorldVertexRecorder {
  readonly ctx: CanvasRenderingContext2D;
  readonly worldPts: Point2D[];
  readonly bezierCount: () => number;
  readonly quadraticCount: () => number;
  readonly arcCount: () => number;
  readonly ellipseCount: () => number;
  readonly curveArcCount: () => number;
  readonly saveDepth: () => number;
  readonly nonFiniteCount: () => number;
  readonly resetFrame: () => void;
}

const ALL_ELEMENTS: readonly (ElementId | null)[] = ['metal', 'wood', 'water', 'fire', 'earth', null];
const ALL_TIERS: readonly SkillVisualTier[] = ['light', 'heavy', 'ultimate'];

function getInternals(dir: BattleVfxDirector): DirectorInternals {
  return dir as unknown as DirectorInternals;
}

function makeEvent(
  overrides: Partial<BattleEventView> & { readonly id: string; readonly kind: BattleEventKind },
): BattleEventView {
  return {
    sourceId: 'ally_1',
    targetId: 'foe_1',
    value: 42,
    effectiveness: 'neutral',
    label: '',
    ...overrides,
  };
}

function createWorldVertexRecorder(): WorldVertexRecorder {
  const worldPts: Point2D[] = [];
  let beziers = 0;
  let quadratics = 0;
  let arcs = 0;
  let ellipses = 0;
  let depth = 0;
  let nonFinite = 0;

  let m: AffineMatrix = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };
  const stack: AffineMatrix[] = [];

  const checkNums = (...vals: number[]): void => {
    for (const v of vals) {
      if (!Number.isFinite(v)) {
        nonFinite += 1;
      }
    }
  };

  const recordLocal = (x: number, y: number): void => {
    checkNums(x, y);
    worldPts.push({
      x: m.a * x + m.c * y + m.e,
      y: m.b * x + m.d * y + m.f,
    });
  };

  const ctx = {
    fillStyle: '#000000',
    strokeStyle: '#000000',
    globalAlpha: 1,
    globalCompositeOperation: 'source-over',
    lineWidth: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
    miterLimit: 10,
    font: '12px sans-serif',
    textAlign: 'center',
    textBaseline: 'middle',
    save(): void {
      depth += 1;
      stack.push({ ...m });
    },
    restore(): void {
      depth -= 1;
      const prev = stack.pop();
      if (prev !== undefined) {
        m = prev;
      }
    },
    translate(tx: number, ty: number): void {
      checkNums(tx, ty);
      m = {
        a: m.a,
        b: m.b,
        c: m.c,
        d: m.d,
        e: m.a * tx + m.c * ty + m.e,
        f: m.b * tx + m.d * ty + m.f,
      };
    },
    rotate(rad: number): void {
      checkNums(rad);
      const cos = Math.cos(rad);
      const sin = Math.sin(rad);
      m = {
        a: m.a * cos + m.c * sin,
        b: m.b * cos + m.d * sin,
        c: -m.a * sin + m.c * cos,
        d: -m.b * sin + m.d * cos,
        e: m.e,
        f: m.f,
      };
    },
    scale(sx: number, sy: number): void {
      checkNums(sx, sy);
      m = {
        a: m.a * sx,
        b: m.b * sx,
        c: m.c * sy,
        d: m.d * sy,
        e: m.e,
        f: m.f,
      };
    },
    beginPath(): void {},
    closePath(): void {},
    moveTo(x: number, y: number): void {
      recordLocal(x, y);
    },
    lineTo(x: number, y: number): void {
      recordLocal(x, y);
    },
    quadraticCurveTo(cx: number, cy: number, x: number, y: number): void {
      quadratics += 1;
      // Sample quadratic midpoint (t=0.5) & endpoint for tight rendered hull bounds
      recordLocal(x, y);
      // Record conservative control-hull sample (midpoint between control and endpoint)
      recordLocal((cx + x) * 0.5, (cy + y) * 0.5);
    },
    bezierCurveTo(
      c1x: number,
      c1y: number,
      c2x: number,
      c2y: number,
      x: number,
      y: number,
    ): void {
      beziers += 1;
      recordLocal(c1x, c1y);
      recordLocal(c2x, c2y);
      recordLocal(x, y);
    },
    arc(x: number, y: number, r: number): void {
      arcs += 1;
      checkNums(x, y, r);
      recordLocal(x, y - r);
      recordLocal(x, y + r);
    },
    ellipse(x: number, y: number, rx: number, ry: number): void {
      ellipses += 1;
      checkNums(x, y, rx, ry);
      recordLocal(x, y - ry);
      recordLocal(x, y + ry);
    },
    rect(x: number, y: number, w: number, h: number): void {
      recordLocal(x, y);
      recordLocal(x + w, y + h);
    },
    clip(): void {},
    fill(): void {},
    stroke(): void {},
    fillRect(x: number, y: number, w: number, h: number): void {
      recordLocal(x, y);
      recordLocal(x + w, y + h);
    },
    strokeRect(x: number, y: number, w: number, h: number): void {
      recordLocal(x, y);
      recordLocal(x + w, y + h);
    },
    setLineDash(): void {},
    measureText(text: string): { width: number } {
      return { width: text.length * 10 };
    },
    fillText(): void {},
    strokeText(): void {},
    createLinearGradient(): { addColorStop: () => void } {
      return { addColorStop: () => {} };
    },
    createRadialGradient(): { addColorStop: () => void } {
      return { addColorStop: () => {} };
    },
  } as unknown as CanvasRenderingContext2D;

  return {
    ctx,
    worldPts,
    bezierCount: () => beziers,
    quadraticCount: () => quadratics,
    arcCount: () => arcs,
    ellipseCount: () => ellipses,
    curveArcCount: () => beziers + quadratics + arcs + ellipses,
    saveDepth: () => depth,
    nonFiniteCount: () => nonFinite,
    resetFrame: () => {
      worldPts.length = 0;
    },
  };
}

interface CorridorCase {
  readonly label: string;
  readonly sourcePos: Point2D;
  readonly targetPos: Point2D;
  readonly minY: number;
  readonly maxY: number;
}

const CORRIDOR_CASES: readonly CorridorCase[] = [
  {
    label: 'foeFront (780, 312) from allyFront',
    sourcePos: BATTLE_STAGE_SLOTS.allyFront,
    targetPos: BATTLE_STAGE_SLOTS.foeFront,
    minY: 219,
    maxY: 382,
  },
  {
    label: 'foeFront (780, 312) from allyBack[0]',
    sourcePos: BATTLE_STAGE_SLOTS.allyBackSlots[0],
    targetPos: BATTLE_STAGE_SLOTS.foeFront,
    minY: 219,
    maxY: 382,
  },
  {
    label: 'allyFront (430, 312) from foeFront',
    sourcePos: BATTLE_STAGE_SLOTS.foeFront,
    targetPos: BATTLE_STAGE_SLOTS.allyFront,
    minY: 219,
    maxY: 382,
  },
  {
    label: 'foeBackSlots[0] (966, 334) from allyFront',
    sourcePos: BATTLE_STAGE_SLOTS.allyFront,
    targetPos: BATTLE_STAGE_SLOTS.foeBackSlots[0],
    minY: 288,
    maxY: 384,
  },
  {
    label: 'foeBackSlots[1] (1156, 334) from allyFront',
    sourcePos: BATTLE_STAGE_SLOTS.allyFront,
    targetPos: BATTLE_STAGE_SLOTS.foeBackSlots[1],
    minY: 288,
    maxY: 384,
  },
  {
    label: 'allyBackSlots[0] (196, 222) from foeFront',
    sourcePos: BATTLE_STAGE_SLOTS.foeFront,
    targetPos: BATTLE_STAGE_SLOTS.allyBackSlots[0],
    minY: 174,
    maxY: 275,
  },
  {
    label: 'allyBackSlots[1] (256, 318) from foeFront',
    sourcePos: BATTLE_STAGE_SLOTS.foeFront,
    targetPos: BATTLE_STAGE_SLOTS.allyBackSlots[1],
    minY: 270,
    maxY: 370,
  },
];

describe('R37-1: spawnElementalImpactParticles row scaling & vertical HUD corridor bounds', () => {
  it('keeps simulated particle centers and rendered drawParticles geometry strictly inside front (219, 382) and back (288, 384) / (174, 275) / (270, 370) HUD corridors across all 5 elements + untyped, all tiers, and hit/crit', () => {
    const seeds = [0, 1, 2, 3, 4];

    for (const corridor of CORRIDOR_CASES) {
      for (const element of ALL_ELEMENTS) {
        for (const kind of ['hit', 'crit'] as const) {
          for (const tier of ALL_TIERS) {
            for (const seedIdx of seeds) {
              const dir = new BattleVfxDirector();
              dir.trigger(
                makeEvent({
                  id: `r37_1_${corridor.label}_${String(element)}_${kind}_${tier}_${seedIdx}`,
                  kind,
                  effectiveness: kind === 'crit' ? 'advantage' : 'neutral',
                }),
                {
                  sourcePos: corridor.sourcePos,
                  targetPos: corridor.targetPos,
                  element: element ?? undefined,
                  skillTier: tier,
                  isAoe: seedIdx === 4,
                },
              );

              // Isolate ONLY spawned impact particles for world-space draw inspection
              const internals = getInternals(dir);
              internals.stageEffects.length = 0;

              expect(
                dir.getActiveParticleCount(),
                `${corridor.label} ${String(element)} ${kind} ${tier} must spawn impact particles`,
              ).toBeGreaterThan(0);

              const rec = createWorldVertexRecorder();
              let observedMinY = Number.POSITIVE_INFINITY;
              let observedMaxY = Number.NEGATIVE_INFINITY;

              // Simulate from frame 0 through hitstop + full 400ms lifetime at 10ms steps
              for (let step = 0; step <= 52; step++) {
                rec.resetFrame();
                dir.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');

                for (const p of internals.particles) {
                  if (!p.active || p.ageMs < 0) continue;
                  if (p.y < observedMinY) observedMinY = p.y;
                  if (p.y > observedMaxY) observedMaxY = p.y;
                }
                for (const pt of rec.worldPts) {
                  if (pt.y < observedMinY) observedMinY = pt.y;
                  if (pt.y > observedMaxY) observedMaxY = pt.y;
                }

                expect(rec.saveDepth()).toBe(0);
                expect(rec.nonFiniteCount()).toBe(0);
                dir.update(0.01);
              }

              expect(dir.getActiveParticleCount()).toBe(0);
              expect(
                observedMinY,
                `${corridor.label} [${String(element)} ${kind} ${tier} #${seedIdx}] minY=${observedMinY.toFixed(1)} breached top HUD <= ${corridor.minY}`,
              ).toBeGreaterThan(corridor.minY);
              expect(
                observedMaxY,
                `${corridor.label} [${String(element)} ${kind} ${tier} #${seedIdx}] maxY=${observedMaxY.toFixed(1)} breached bottom HUD >= ${corridor.maxY}`,
              ).toBeLessThan(corridor.maxY);

              if (element === 'metal') {
                expect(rec.bezierCount(), 'metal_gleam must emit 0 bezierCurveTo').toBe(0);
                expect(rec.quadraticCount(), 'metal_gleam must emit 0 quadraticCurveTo').toBe(0);
                expect(rec.arcCount(), 'metal_gleam must emit 0 arc').toBe(0);
                expect(rec.ellipseCount(), 'metal_gleam must emit 0 ellipse').toBe(0);
                expect(
                  rec.curveArcCount(),
                  'metal_gleam must remain strictly angular (0 curves/arcs/ellipses)',
                ).toBe(0);
              }
            }
          }
        }
      }
    }
  });

  it('applies targetRowScale to back-row particle size/spread while preserving elemental motion signatures, locked burst counts, and Commit #51 isMultiHitFollowUp tagging', () => {
    const frontMetal = new BattleVfxDirector();
    const backMetal = new BattleVfxDirector();

    frontMetal.trigger(
      makeEvent({ id: 'r37_1_scale_metal', kind: 'crit', effectiveness: 'advantage' }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'metal',
        skillTier: 'ultimate',
      },
    );
    backMetal.trigger(
      makeEvent({ id: 'r37_1_scale_metal', kind: 'crit', effectiveness: 'advantage' }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeBackSlots[0],
        element: 'metal',
        skillTier: 'ultimate',
      },
    );

    const frontParticles = getInternals(frontMetal).particles.filter((p) => p.active);
    const backParticles = getInternals(backMetal).particles.filter((p) => p.active);

    // Locked ultimate crit particle count (24) preserved on both rows
    expect(frontParticles).toHaveLength(24);
    expect(backParticles).toHaveLength(24);

    const avgSize = (list: readonly InternalParticle[]): number =>
      list.reduce((acc, p) => acc + p.size, 0) / Math.max(1, list.length);
    const maxAbsVx = (list: readonly InternalParticle[]): number =>
      list.reduce((acc, p) => Math.max(acc, Math.abs(p.vx)), 0);

    // Back-row metal particles scale cleanly by targetRowScale (~0.74x) while retaining crisp horizontal punch
    expect(avgSize(backParticles) / avgSize(frontParticles)).toBeCloseTo(0.74, 2);
    expect(maxAbsVx(frontParticles), 'front metal crit must retain fast horizontal streak speed').toBeGreaterThanOrEqual(250);
    expect(maxAbsVx(backParticles), 'back metal crit must retain fast scaled horizontal streak speed').toBeGreaterThanOrEqual(180);

    // Fire embers retain upward velocity & negative anti-gravity
    const fireDir = new BattleVfxDirector();
    fireDir.trigger(makeEvent({ id: 'r37_1_sig_fire', kind: 'crit' }), {
      sourcePos: BATTLE_STAGE_SLOTS.allyFront,
      targetPos: BATTLE_STAGE_SLOTS.foeBackSlots[0],
      element: 'fire',
      skillTier: 'heavy',
    });
    const fireParticles = getInternals(fireDir).particles.filter((p) => p.active);
    expect(fireParticles).toHaveLength(21);
    for (const p of fireParticles) {
      expect(p.kind).toBe('ember_spark');
      expect(p.vy).toBeLessThan(0);
      expect(p.ay).toBeLessThan(0);
    }

    // Earth rock chunks still erupt upward and arc back under positive basalt gravity
    const earthDir = new BattleVfxDirector();
    earthDir.trigger(makeEvent({ id: 'r37_1_sig_earth', kind: 'crit' }), {
      sourcePos: BATTLE_STAGE_SLOTS.allyFront,
      targetPos: BATTLE_STAGE_SLOTS.foeBackSlots[0],
      element: 'earth',
      skillTier: 'heavy',
    });
    const earthParticles = getInternals(earthDir).particles.filter((p) => p.active);
    expect(earthParticles).toHaveLength(21);
    for (const p of earthParticles) {
      expect(p.kind).toBe('rock_chunk');
      expect(p.vy).toBeLessThan(0);
      expect(p.ay).toBeGreaterThan(0);
    }

    // Commit #51 parity: multi-hit follow-up particles keep isMultiHitFollowUp=true across all 5 elements + untyped
    for (const element of ALL_ELEMENTS) {
      const mhDir = new BattleVfxDirector();
      mhDir.trigger(makeEvent({ id: `r37_1_mh0_${String(element)}`, kind: 'hit' }), {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeBackSlots[0],
        element: element ?? undefined,
        skillTier: 'light',
        delayMs: 200,
        multiHitIndex: 0,
        multiHitTotal: 2,
      });
      mhDir.trigger(makeEvent({ id: `r37_1_mh1_${String(element)}`, kind: 'hit' }), {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeBackSlots[0],
        element: element ?? undefined,
        skillTier: 'light',
        delayMs: 245,
        multiHitIndex: 1,
        multiHitTotal: 2,
      });
      const beforeToggle = getInternals(mhDir).particles.filter((p) => p.active);
      expect(beforeToggle.filter((p) => p.isMultiHitFollowUp === true).length).toBeGreaterThan(0);
      mhDir.setReducedStimulus(true);
      const afterToggle = getInternals(mhDir).particles.filter((p) => p.active);
      expect(
        afterToggle.filter((p) => p.isMultiHitFollowUp === true),
        `${String(element)}: live setReducedStimulus(true) must prune queued multi-hit follow-up particles`,
      ).toHaveLength(0);
      expect(afterToggle.length).toBeGreaterThan(0);
    }
  });

  it('holds vertical HUD corridor bounds under fine 2ms high-FPS integration across all 5 elements + untyped crits on front and back rows', () => {
    const tightCases: readonly CorridorCase[] = [
      CORRIDOR_CASES[0]!, // foeFront (780, 312) -> (219, 382)
      CORRIDOR_CASES[3]!, // foeBackSlots[0] (966, 334) -> (288, 384)
      CORRIDOR_CASES[4]!, // foeBackSlots[1] (1156, 334) -> (288, 384)
      CORRIDOR_CASES[5]!, // allyBackSlots[0] (196, 222) -> (174, 275)
      CORRIDOR_CASES[6]!, // allyBackSlots[1] (256, 318) -> (270, 370)
    ];

    for (const corridor of tightCases) {
      for (const element of ALL_ELEMENTS) {
        const dir = new BattleVfxDirector();
        dir.trigger(
          makeEvent({
            id: `r37_1_fine_${corridor.label}_${String(element)}`,
            kind: 'crit',
            effectiveness: 'advantage',
          }),
          {
            sourcePos: corridor.sourcePos,
            targetPos: corridor.targetPos,
            element: element ?? undefined,
            skillTier: 'ultimate',
          },
        );
        const internals = getInternals(dir);
        internals.stageEffects.length = 0;

        const rec = createWorldVertexRecorder();
        let minY = Number.POSITIVE_INFINITY;
        let maxY = Number.NEGATIVE_INFINITY;

        for (let step = 0; step <= 260; step++) {
          rec.resetFrame();
          dir.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
          for (const p of internals.particles) {
            if (!p.active || p.ageMs < 0) continue;
            if (p.y < minY) minY = p.y;
            if (p.y > maxY) maxY = p.y;
          }
          for (const pt of rec.worldPts) {
            if (pt.y < minY) minY = pt.y;
            if (pt.y > maxY) maxY = pt.y;
          }
          dir.update(0.002);
        }

        expect(dir.getActiveParticleCount()).toBe(0);
        expect(
          minY,
          `2ms fine-step ${corridor.label} [${String(element)}] minY=${minY.toFixed(1)} breached <= ${corridor.minY}`,
        ).toBeGreaterThan(corridor.minY);
        expect(
          maxY,
          `2ms fine-step ${corridor.label} [${String(element)}] maxY=${maxY.toFixed(1)} breached >= ${corridor.maxY}`,
        ).toBeLessThan(corridor.maxY);

        if (element === 'metal') {
          expect(rec.curveArcCount(), '2ms fine-step metal_gleam must emit 0 curves/arcs/ellipses').toBe(0);
        }
      }
    }
  });
});

describe('R37-3: setUnitHitFlash never rewinds decaying flashes on delayed follow-ups or chains refreshes past single beat', () => {
  it('never rewinds an already-decaying UnitHitFlash (ageMs=16ms) to 0 or snaps brightness to 1.0 when a delayed follow-up (delayMs=10) arrives', () => {
    const dir = new BattleVfxDirector();
    dir.trigger(makeEvent({ id: 'r37_3_base_hit', kind: 'hit', targetId: 'foe_1' }), {
      sourcePos: BATTLE_STAGE_SLOTS.allyFront,
      targetPos: BATTLE_STAGE_SLOTS.foeFront,
      element: 'metal',
    });

    // Advance 16ms into the 33ms flash window (mid-decay)
    dir.update(0.016);
    const internals = getInternals(dir);
    expect(internals.hitFlashes).toHaveLength(1);
    expect(internals.hitFlashes[0]!.ageMs).toBeCloseTo(16, 4);
    const flashBefore = dir.getUnitTransform('foe_1').hitFlash;
    expect(flashBefore).toBeCloseTo(1 - (16 / VFX_TIMING_MS.hitFlash) * 0.25, 4);

    // Delayed follow-up (delayMs=10 -> startAge=-10, |16 - (-10)|=26 <= 30) arrives
    dir.trigger(makeEvent({ id: 'r37_3_delayed_followup', kind: 'hit', targetId: 'foe_1' }), {
      sourcePos: BATTLE_STAGE_SLOTS.allyFront,
      targetPos: BATTLE_STAGE_SLOTS.foeFront,
      element: 'metal',
      delayMs: 10,
    });

    // Must NOT rewind ageMs to 0 or snap brightness back up to 1.0!
    expect(internals.hitFlashes).toHaveLength(1);
    expect(
      internals.hitFlashes[0]!.ageMs,
      'delayed follow-up must NOT rewind already-decaying UnitHitFlash ageMs to 0',
    ).toBeCloseTo(16, 4);
    expect(
      dir.getUnitTransform('foe_1').hitFlash,
      'brightness must stay at decaying 0.879 rather than snapping back to 1.0',
    ).toBeCloseTo(flashBefore, 4);

    // Monotonic decay continues through t=26ms and expires strictly by t=34ms (NOT extended to 49ms!)
    dir.update(0.01); // t=26ms
    const flashAt26 = dir.getUnitTransform('foe_1').hitFlash;
    expect(flashAt26).toBeGreaterThan(0);
    expect(flashAt26).toBeLessThan(flashBefore);

    dir.update(0.008); // t=34ms (> 33ms)
    expect(
      dir.getUnitTransform('foe_1').hitFlash,
      'UnitHitFlash must expire at 33ms instead of extending to 49ms',
    ).toBe(0);
  });

  it('prevents continuous 25ms-spaced and 10ms-spaced immediate hits from chaining UnitHitFlash past the single <=30ms beat anchor window', () => {
    // 1. 25ms-spaced barrage: t = 0, 25, 50, 75, 100, 125, 150ms
    const dir25 = new BattleVfxDirector();
    dir25.trigger(makeEvent({ id: 'r37_3_chain25_0', kind: 'hit', targetId: 'foe_1' }), {
      sourcePos: BATTLE_STAGE_SLOTS.allyFront,
      targetPos: BATTLE_STAGE_SLOTS.foeFront,
    });
    expect(dir25.getUnitTransform('foe_1').hitFlash).toBeCloseTo(1, 4);

    // t = 25ms (within <=30ms beat anchor from t=0)
    dir25.update(0.025);
    dir25.trigger(makeEvent({ id: 'r37_3_chain25_1', kind: 'hit', targetId: 'foe_1' }), {
      sourcePos: BATTLE_STAGE_SLOTS.allyFront,
      targetPos: BATTLE_STAGE_SLOTS.foeFront,
    });

    // t = 50ms (> 30ms past beat anchor t=0): MUST NOT reset existing.ageMs back to 0!
    dir25.update(0.025);
    dir25.trigger(makeEvent({ id: 'r37_3_chain25_2', kind: 'hit', targetId: 'foe_1' }), {
      sourcePos: BATTLE_STAGE_SLOTS.allyFront,
      targetPos: BATTLE_STAGE_SLOTS.foeFront,
    });
    const flashesAt50 = getInternals(dir25).hitFlashes;
    expect(flashesAt50).toHaveLength(1);
    expect(
      flashesAt50[0]!.ageMs,
      'hit at t=50ms (>30ms past beat anchor) must NOT reset ageMs back to 0',
    ).toBeCloseTo(25, 4);

    // Advance 10ms to t=60ms (35ms after t=25ms refresh -> strictly expired!)
    dir25.update(0.01);
    expect(dir25.getUnitTransform('foe_1').hitFlash, 'flash must expire by t=60ms').toBe(0);

    // Subsequent 25ms-spaced hits at t=75, 100, 125, 150ms must stay dark (governed by <3Hz)
    for (const [idx, dtSec] of [
      [3, 0.015], // t=75ms
      [4, 0.025], // t=100ms
      [5, 0.025], // t=125ms
      [6, 0.025], // t=150ms
    ] as const) {
      dir25.update(dtSec);
      dir25.trigger(makeEvent({ id: `r37_3_chain25_${idx}`, kind: 'hit', targetId: 'foe_1' }), {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
      });
      expect(
        dir25.getUnitTransform('foe_1').hitFlash,
        `chained hit #${idx} must stay strictly dark (0) instead of sustaining white flash`,
      ).toBe(0);
    }

    // 2. Dense 10ms-spaced barrage: t = 0, 10, 20, 30, 40, 50, 60, 70, 80, 90, 100ms
    const dir10 = new BattleVfxDirector();
    let maxLitClockMs = 0;
    for (let step = 0; step <= 10; step++) {
      if (step > 0) {
        dir10.update(0.01);
      }
      dir10.trigger(makeEvent({ id: `r37_3_chain10_${step}`, kind: 'hit', targetId: 'foe_1' }), {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
      });
      const hf = dir10.getUnitTransform('foe_1').hitFlash;
      if (hf > 0) {
        maxLitClockMs = step * 10;
      }
    }
    // Single beat window cap: <= 30ms beat anchor + 33ms duration = 63ms (so at t=70..100ms MUST be 0!)
    expect(maxLitClockMs).toBeLessThanOrEqual(63);
    expect(dir10.getUnitTransform('foe_1').hitFlash).toBe(0);
  });

  it('enforces cross-unit globalFlashBeatAnchorMs anti-chaining in 2-target AoE (foe_1 at t=0, foe_2 at t=25ms, follow-up on foe_2 at t=40ms) and preserves Commit #51 isMultiHit clearing', () => {
    // 1. 2-target AoE cross-unit beat anchor:
    //    foe_1 @ t=0ms anchors globalFlashBeatAnchorMs=0;
    //    foe_2 @ t=25ms lights up within the <=30ms beat window without shifting the beat anchor;
    //    foe_2 follow-up @ t=40ms (>30ms past t=0 anchor) MUST NOT rewind foe_2.ageMs (15ms) to 0!
    const aoeDir = new BattleVfxDirector();
    aoeDir.trigger(makeEvent({ id: 'r37_3_aoe_foe1', kind: 'hit', targetId: 'foe_1' }), {
      sourcePos: BATTLE_STAGE_SLOTS.allyFront,
      targetPos: BATTLE_STAGE_SLOTS.foeFront,
      isAoe: true,
    });
    expect(aoeDir.getUnitTransform('foe_1').hitFlash).toBeCloseTo(1, 4);

    // Advance 25ms -> foe_2 AoE stagger lands within <=30ms of beat anchor t=0
    aoeDir.update(0.025);
    aoeDir.trigger(makeEvent({ id: 'r37_3_aoe_foe2', kind: 'hit', targetId: 'foe_2' }), {
      sourcePos: BATTLE_STAGE_SLOTS.allyFront,
      targetPos: BATTLE_STAGE_SLOTS.foeBackSlots[0],
      isAoe: true,
    });
    expect(aoeDir.getUnitTransform('foe_2').hitFlash).toBeCloseTo(1, 4);

    // Advance 15ms -> t=40ms: foe_1 expired (>33ms), foe_2 mid-decay at ageMs=15ms
    aoeDir.update(0.015);
    expect(aoeDir.getUnitTransform('foe_1').hitFlash).toBe(0);
    const foe2FlashBefore = aoeDir.getUnitTransform('foe_2').hitFlash;
    expect(foe2FlashBefore).toBeCloseTo(1 - (15 / VFX_TIMING_MS.hitFlash) * 0.25, 4);

    // Follow-up immediate hit on foe_2 at t=40ms (|15 - 0|=15 <= 30, but sinceBeatAnchor=40 > 30!)
    aoeDir.trigger(makeEvent({ id: 'r37_3_aoe_foe2_followup', kind: 'hit', targetId: 'foe_2' }), {
      sourcePos: BATTLE_STAGE_SLOTS.allyFront,
      targetPos: BATTLE_STAGE_SLOTS.foeBackSlots[0],
    });
    const foe2Entries = getInternals(aoeDir).hitFlashes.filter((h) => h.unitId === 'foe_2');
    expect(foe2Entries).toHaveLength(1);
    expect(
      foe2Entries[0]!.ageMs,
      'foe_2 follow-up at t=40ms (>30ms past foe_1 beat anchor t=0) must NOT rewind ageMs to 0',
    ).toBeCloseTo(15, 4);
    expect(
      aoeDir.getUnitTransform('foe_2').hitFlash,
      'foe_2 brightness must stay at decaying value rather than snapping back to 1.0',
    ).toBeCloseTo(foe2FlashBefore, 4);

    // Advance 19ms -> t=59ms (34ms since foe_2 lit at t=25ms): strictly expired, NOT extended to t=73ms!
    aoeDir.update(0.019);
    expect(
      aoeDir.getUnitTransform('foe_2').hitFlash,
      'foe_2 flash must expire by t=59ms instead of chaining to t=73ms',
    ).toBe(0);

    // 2. Commit #51 parity: decaying multi-hit flash + delayed non-multi-hit shield_break clears isMultiHit
    //    WITHOUT rewinding ageMs, and queued <=30ms non-multi-hit upgrade survives live setReducedStimulus(true).
    const parityDir = new BattleVfxDirector();
    parityDir.trigger(makeEvent({ id: 'r37_3_mh_decay', kind: 'crit', targetId: 'foe_1' }), {
      sourcePos: BATTLE_STAGE_SLOTS.allyFront,
      targetPos: BATTLE_STAGE_SLOTS.foeFront,
      element: 'metal',
      delayMs: 0,
      multiHitIndex: 0,
      multiHitTotal: 2,
    });
    parityDir.update(0.016);
    expect(getInternals(parityDir).hitFlashes[0]!.isMultiHit).toBe(true);
    parityDir.trigger(makeEvent({ id: 'r37_3_mh_sb_delayed', kind: 'shield_break', targetId: 'foe_1' }), {
      targetPos: BATTLE_STAGE_SLOTS.foeFront,
      delayMs: 10,
    });
    expect(getInternals(parityDir).hitFlashes[0]!.ageMs).toBeCloseTo(16, 4);
    expect(
      getInternals(parityDir).hitFlashes[0]!.isMultiHit,
      'non-multi-hit follow-up still clears isMultiHit without rewinding ageMs',
    ).toBeUndefined();

    const queuedDir = new BattleVfxDirector();
    queuedDir.trigger(makeEvent({ id: 'r37_3_mh_q0', kind: 'crit', targetId: 'foe_1' }), {
      sourcePos: BATTLE_STAGE_SLOTS.allyFront,
      targetPos: BATTLE_STAGE_SLOTS.foeFront,
      element: 'metal',
      delayMs: 200,
      multiHitIndex: 0,
      multiHitTotal: 2,
    });
    queuedDir.trigger(makeEvent({ id: 'r37_3_mh_qsb', kind: 'shield_break', targetId: 'foe_1' }), {
      targetPos: BATTLE_STAGE_SLOTS.foeFront,
      delayMs: 230,
    });
    queuedDir.setReducedStimulus(true);
    expect(
      getInternals(queuedDir).hitFlashes,
      'exact 30ms same-beat non-multi-hit shield_break upgrade survives live setReducedStimulus(true)',
    ).toHaveLength(1);
  });
});
