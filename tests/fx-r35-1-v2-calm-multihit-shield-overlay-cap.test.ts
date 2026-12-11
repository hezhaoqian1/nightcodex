import { describe, expect, it } from 'vitest';

import { BATTLE_STAGE_SLOTS, VIEWPORT, type Point2D } from '../src/render/coords';
import { PALETTE, type ElementId } from '../src/render/palette';
import { BattleVfxDirector, type VfxTriggerContext } from '../src/render/vfx';
import type { BattleEventKind, BattleEventView } from '../src/ui/viewModel';

interface InternalStageEffect {
  kind: string;
  ageMs: number;
  durationMs: number;
  x: number;
  y: number;
  sourceX: number;
  sourceY: number;
  scale: number;
  angle: number;
  targetId: string | null;
  sourceId?: string | null;
}

interface InternalParticle {
  active: boolean;
  kind: string;
  ageMs: number;
  durationMs: number;
}

interface DirectorInternals {
  stageEffects: InternalStageEffect[];
  particles: InternalParticle[];
  activeParticleCount: number;
}

interface RecordedPaint {
  readonly op: 'fill' | 'stroke';
  readonly style: string;
  readonly globalAlpha: number;
  readonly effectiveAlpha: number;
}

interface CanvasRecorder {
  readonly ctx: CanvasRenderingContext2D;
  readonly paints: RecordedPaint[];
  readonly fills: RecordedPaint[];
  readonly strokes: RecordedPaint[];
  readonly geomOps: string[];
  readonly maxEffectiveAlpha: () => number;
  readonly arcCount: () => number;
  readonly nonFiniteCalls: string[];
  readonly saveDepth: () => number;
  readonly minSaveDepth: () => number;
}

function getInternals(dir: BattleVfxDirector): DirectorInternals {
  return dir as unknown as DirectorInternals;
}

function makeEvent(
  overrides: Partial<BattleEventView> & { readonly id: string; readonly kind: BattleEventKind },
): BattleEventView {
  return {
    id: overrides.id,
    kind: overrides.kind,
    sourceId: overrides.sourceId !== undefined ? overrides.sourceId : 'ally_1',
    targetId: overrides.targetId !== undefined ? overrides.targetId : 'foe_1',
    value: overrides.value !== undefined ? overrides.value : 18,
    effectiveness: overrides.effectiveness !== undefined ? overrides.effectiveness : 'neutral',
    label: overrides.label !== undefined ? overrides.label : '',
  };
}

function parseStyleAlpha(style: string): number {
  const m = style.match(/rgba\(\s*[\d.]+\s*,\s*[\d.]+\s*,\s*[\d.]+\s*,\s*([\d.]+)\s*\)/i);
  if (m?.[1] !== undefined) {
    const a = Number(m[1]);
    return Number.isFinite(a) ? a : 1;
  }
  return 1;
}

function createCanvasRecorder(): CanvasRecorder {
  const paints: RecordedPaint[] = [];
  const fills: RecordedPaint[] = [];
  const strokes: RecordedPaint[] = [];
  const geomOps: string[] = [];
  const nonFiniteCalls: string[] = [];

  interface CtxSnap {
    fillStyle: string;
    strokeStyle: string;
    globalAlpha: number;
    lineWidth: number;
  }

  let cur: CtxSnap = {
    fillStyle: PALETTE.inkDeep,
    strokeStyle: PALETTE.inkDeep,
    globalAlpha: 1,
    lineWidth: 1,
  };
  const stack: CtxSnap[] = [];
  let depth = 0;
  let minDepth = 0;
  let arcs = 0;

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
    lineCap: 'butt',
    lineJoin: 'miter',
    miterLimit: 10,
    save() {
      depth += 1;
      stack.push({ ...cur });
    },
    restore() {
      depth -= 1;
      if (depth < minDepth) minDepth = depth;
      const prev = stack.pop();
      if (prev !== undefined) {
        cur = prev;
      }
    },
    translate(x: number, y: number) {
      checkNums('translate', x, y);
      geomOps.push(`translate(${x.toFixed(4)},${y.toFixed(4)})`);
    },
    scale(sx: number, sy: number) {
      checkNums('scale', sx, sy);
      geomOps.push(`scale(${sx.toFixed(4)},${sy.toFixed(4)})`);
    },
    rotate(rad: number) {
      checkNums('rotate', rad);
      geomOps.push(`rotate(${rad.toFixed(4)})`);
    },
    beginPath() {},
    closePath() {},
    moveTo(x: number, y: number) {
      checkNums('moveTo', x, y);
      geomOps.push(`moveTo(${x.toFixed(4)},${y.toFixed(4)})`);
    },
    lineTo(x: number, y: number) {
      checkNums('lineTo', x, y);
      geomOps.push(`lineTo(${x.toFixed(4)},${y.toFixed(4)})`);
    },
    arc(x: number, y: number, r: number, startAngle: number, endAngle: number) {
      checkNums('arc', x, y, r, startAngle, endAngle);
      arcs += 1;
      geomOps.push(
        `arc(${x.toFixed(4)},${y.toFixed(4)},${r.toFixed(4)},${startAngle.toFixed(4)},${endAngle.toFixed(4)})`,
      );
    },
    fill() {
      const rec: RecordedPaint = {
        op: 'fill',
        style: cur.fillStyle,
        globalAlpha: cur.globalAlpha,
        effectiveAlpha: cur.globalAlpha * parseStyleAlpha(cur.fillStyle),
      };
      paints.push(rec);
      fills.push(rec);
    },
    stroke() {
      const rec: RecordedPaint = {
        op: 'stroke',
        style: cur.strokeStyle,
        globalAlpha: cur.globalAlpha,
        effectiveAlpha: cur.globalAlpha * parseStyleAlpha(cur.strokeStyle),
      };
      paints.push(rec);
      strokes.push(rec);
    },
    setLineDash() {},
  };

  return {
    ctx: rawCtx as unknown as CanvasRenderingContext2D,
    paints,
    fills,
    strokes,
    geomOps,
    maxEffectiveAlpha: () => paints.reduce((mx, p) => Math.max(mx, p.effectiveAlpha), 0),
    arcCount: () => arcs,
    nonFiniteCalls,
    saveDepth: () => depth,
    minSaveDepth: () => minDepth,
  };
}

function isolateStageKind(dir: BattleVfxDirector, kind: 'shield_absorb' | 'shield_pierce'): void {
  const internals = getInternals(dir);
  internals.stageEffects = internals.stageEffects.filter((e) => e.kind === kind);
  internals.activeParticleCount = 0;
  for (const p of internals.particles) {
    p.active = false;
  }
}

describe('[R35-1][P1] Calm-mode staggered multi-hit shield_absorb & shield_pierce overlay cap', () => {
  it('caps reducedStimulus 3-hit & 4-hit staggered shield_absorb (0/45/90[/135]ms) to 1 StageEffect, 4 rebound shards, and single-overlay rendered stroke opacity', () => {
    const calmOpts = { reducedMotion: false, reducedStimulus: true } as const;

    // Single-hit baseline under reducedStimulus
    const singleDir = new BattleVfxDirector(calmOpts);
    singleDir.trigger(
      makeEvent({ id: 'r35_1_rs_abs_single', kind: 'hit', value: 0 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'water',
        skillTier: 'light',
        delayMs: 0,
        shieldAbsorbed: 25,
      },
    );
    const singleTotalParticles = singleDir.getActiveParticleCount();
    const singleShardCount = getInternals(singleDir).particles.filter(
      (p) => p.active && p.kind === 'shard',
    ).length;
    expect(singleShardCount).toBe(4);
    expect(singleTotalParticles).toBe(12);

    // 3-hit staggered (0, 45, 90ms) under reducedStimulus
    const multi3Dir = new BattleVfxDirector(calmOpts);
    const delays3 = [0, 45, 90] as const;
    for (let i = 0; i < delays3.length; i += 1) {
      multi3Dir.trigger(
        makeEvent({ id: `r35_1_rs_abs_3_${i}`, kind: 'hit', value: 0 }),
        {
          sourcePos: BATTLE_STAGE_SLOTS.allyFront,
          targetPos: BATTLE_STAGE_SLOTS.foeFront,
          element: 'water',
          skillTier: 'light',
          delayMs: delays3[i],
          multiHitIndex: i,
          multiHitTotal: 3,
          shieldAbsorbed: 25,
        },
      );
    }

    const absEffects3 = getInternals(multi3Dir).stageEffects.filter(
      (e) => e.kind === 'shield_absorb',
    );
    const absShards3 = getInternals(multi3Dir).particles.filter(
      (p) => p.active && p.kind === 'shard',
    );
    expect(
      absEffects3.length,
      'reducedStimulus 3-hit staggered shield_absorb must keep strictly 1 StageEffect (not 3 stacked overlays)',
    ).toBe(1);
    expect(
      absShards3.length,
      'reducedStimulus 3-hit staggered shield_absorb must emit strictly 4 rebound shards (not 12)',
    ).toBe(4);
    expect(
      multi3Dir.getActiveParticleCount(),
      'reducedStimulus 3-hit staggered shield_absorb total particle count must match single-hit baseline (12)',
    ).toBe(singleTotalParticles);
    expect(absEffects3[0]!.ageMs).toBe(0);
    expect(absEffects3[0]!.durationMs).toBeGreaterThanOrEqual(320);
    expect(absEffects3[0]!.durationMs).toBeLessThanOrEqual(480);

    // Visual render check at t=110ms (when 0/45/90ms uncoalesced overlays would all draw simultaneously!)
    isolateStageKind(singleDir, 'shield_absorb');
    isolateStageKind(multi3Dir, 'shield_absorb');
    singleDir.update(0.11);
    multi3Dir.update(0.11);

    const singleRec = createCanvasRecorder();
    const multi3Rec = createCanvasRecorder();
    singleDir.draw(singleRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    multi3Dir.draw(multi3Rec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');

    expect(multi3Rec.nonFiniteCalls).toEqual([]);
    expect(multi3Rec.saveDepth()).toBe(0);
    expect(multi3Rec.minSaveDepth()).toBeGreaterThanOrEqual(0);
    expect(multi3Rec.fills.length, 'reducedStimulus shield_absorb remains 0 fills').toBe(0);
    expect(
      multi3Rec.strokes.length,
      'staggered 3-hit reducedStimulus must emit exact single-overlay stroke count (no 3x frozen stacking)',
    ).toBe(singleRec.strokes.length);
    expect(multi3Rec.arcCount()).toBe(singleRec.arcCount());
    for (const s of multi3Rec.strokes) {
      expect(s.effectiveAlpha).toBeLessThanOrEqual(0.72 + 1e-6);
    }

    // 4-hit staggered (0, 45, 90, 135ms) with ascending shieldAbsorbed stays strictly capped at 1 overlay + 4 shards
    const multi4Dir = new BattleVfxDirector(calmOpts);
    for (let i = 0; i < 4; i += 1) {
      multi4Dir.trigger(
        makeEvent({ id: `r35_1_rs_abs_4_${i}`, kind: i === 2 ? 'crit' : 'hit', value: 0 }),
        {
          sourcePos: BATTLE_STAGE_SLOTS.allyFront,
          targetPos: BATTLE_STAGE_SLOTS.foeFront,
          element: 'water',
          skillTier: 'light',
          delayMs: i * 45,
          multiHitIndex: i,
          multiHitTotal: 4,
          shieldAbsorbed: 10 + i * 6,
        },
      );
    }
    const absEffects4 = getInternals(multi4Dir).stageEffects.filter(
      (e) => e.kind === 'shield_absorb',
    );
    expect(absEffects4.length).toBe(1);
    expect(absEffects4[0]!.durationMs).toBeLessThanOrEqual(480);
    expect(
      getInternals(multi4Dir).particles.filter((p) => p.active && p.kind === 'shard').length,
      '4-hit reducedStimulus shield_absorb must emit strictly 4 rebound shards (not 16)',
    ).toBe(4);
  });

  it('caps reducedStimulus 3-hit staggered shield_pierce (0/45/90ms) to 1 StageEffect, 4 pierce sparks, and single-overlay rendered strokes', () => {
    const calmOpts = { reducedMotion: false, reducedStimulus: true } as const;

    const singleDir = new BattleVfxDirector(calmOpts);
    singleDir.trigger(
      makeEvent({ id: 'r35_1_rs_prc_single', kind: 'hit', value: 24 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'water',
        skillTier: 'light',
        delayMs: 0,
        piercesShield: true,
      },
    );
    const singleTotalParticles = singleDir.getActiveParticleCount();
    expect(
      getInternals(singleDir).particles.filter((p) => p.active && p.kind === 'metal_gleam').length,
    ).toBe(4);
    expect(singleTotalParticles).toBe(12);

    const multi3Dir = new BattleVfxDirector(calmOpts);
    const delays3 = [0, 45, 90] as const;
    for (let i = 0; i < delays3.length; i += 1) {
      multi3Dir.trigger(
        makeEvent({ id: `r35_1_rs_prc_3_${i}`, kind: 'hit', value: 24 }),
        {
          sourcePos: BATTLE_STAGE_SLOTS.allyFront,
          targetPos: BATTLE_STAGE_SLOTS.foeFront,
          element: 'water',
          skillTier: 'light',
          delayMs: delays3[i],
          multiHitIndex: i,
          multiHitTotal: 3,
          piercesShield: true,
        },
      );
    }

    const prcEffects3 = getInternals(multi3Dir).stageEffects.filter(
      (e) => e.kind === 'shield_pierce',
    );
    const prcSparks3 = getInternals(multi3Dir).particles.filter(
      (p) => p.active && p.kind === 'metal_gleam',
    );
    expect(
      prcEffects3.length,
      'reducedStimulus 3-hit staggered shield_pierce must keep strictly 1 StageEffect (not 3)',
    ).toBe(1);
    expect(
      prcSparks3.length,
      'reducedStimulus 3-hit staggered shield_pierce must emit strictly 4 metal_gleam sparks (not 12)',
    ).toBe(4);
    expect(multi3Dir.getActiveParticleCount()).toBe(singleTotalParticles);
    expect(prcEffects3[0]!.ageMs).toBe(0);
    expect(prcEffects3[0]!.durationMs).toBeGreaterThanOrEqual(360);
    expect(prcEffects3[0]!.durationMs).toBeLessThanOrEqual(520);

    // Visual render check at t=110ms
    isolateStageKind(singleDir, 'shield_pierce');
    isolateStageKind(multi3Dir, 'shield_pierce');
    singleDir.update(0.11);
    multi3Dir.update(0.11);

    const singleRec = createCanvasRecorder();
    const multi3Rec = createCanvasRecorder();
    singleDir.draw(singleRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    multi3Dir.draw(multi3Rec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');

    expect(multi3Rec.nonFiniteCalls).toEqual([]);
    expect(multi3Rec.saveDepth()).toBe(0);
    expect(multi3Rec.strokes.length).toBe(singleRec.strokes.length);
    expect(multi3Rec.fills.length).toBe(singleRec.fills.length);
  });

  it('caps reducedMotion 3-hit staggered shield_absorb & shield_pierce (0/45/90ms) to 1 stroke-only StageEffect and 0 particles', () => {
    const rmOpts = { reducedMotion: true, reducedStimulus: false } as const;

    // 1. shield_absorb under reducedMotion
    const rmAbsSingle = new BattleVfxDirector(rmOpts);
    rmAbsSingle.trigger(
      makeEvent({ id: 'r35_1_rm_abs_single', kind: 'hit', value: 0 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'water',
        skillTier: 'light',
        delayMs: 0,
        shieldAbsorbed: 25,
      },
    );

    const rmAbsMulti = new BattleVfxDirector(rmOpts);
    for (let i = 0; i < 3; i += 1) {
      rmAbsMulti.trigger(
        makeEvent({ id: `r35_1_rm_abs_${i}`, kind: 'hit', value: 0 }),
        {
          sourcePos: BATTLE_STAGE_SLOTS.allyFront,
          targetPos: BATTLE_STAGE_SLOTS.foeFront,
          element: 'water',
          skillTier: 'light',
          delayMs: i * 45,
          multiHitIndex: i,
          multiHitTotal: 3,
          shieldAbsorbed: 25,
        },
      );
    }
    expect(
      getInternals(rmAbsMulti).stageEffects.filter((e) => e.kind === 'shield_absorb').length,
      'reducedMotion 3-hit staggered shield_absorb must keep strictly 1 StageEffect',
    ).toBe(1);
    expect(rmAbsMulti.getActiveParticleCount()).toBe(0);

    isolateStageKind(rmAbsSingle, 'shield_absorb');
    isolateStageKind(rmAbsMulti, 'shield_absorb');
    rmAbsSingle.update(0.11);
    rmAbsMulti.update(0.11);
    const rmAbsSingleRec = createCanvasRecorder();
    const rmAbsMultiRec = createCanvasRecorder();
    rmAbsSingle.draw(rmAbsSingleRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    rmAbsMulti.draw(rmAbsMultiRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    expect(rmAbsMultiRec.fills.length).toBe(0);
    expect(rmAbsMultiRec.strokes.length).toBe(rmAbsSingleRec.strokes.length);
    for (const s of rmAbsMultiRec.strokes) {
      expect(s.effectiveAlpha).toBeLessThanOrEqual(0.52 + 1e-6);
    }

    // 2. shield_pierce under reducedMotion
    const rmPrcSingle = new BattleVfxDirector(rmOpts);
    rmPrcSingle.trigger(
      makeEvent({ id: 'r35_1_rm_prc_single', kind: 'crit', value: 30 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'water',
        skillTier: 'light',
        delayMs: 0,
        piercesShield: true,
      },
    );

    const rmPrcMulti = new BattleVfxDirector(rmOpts);
    for (let i = 0; i < 3; i += 1) {
      rmPrcMulti.trigger(
        makeEvent({ id: `r35_1_rm_prc_${i}`, kind: 'crit', value: 30 }),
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
    expect(
      getInternals(rmPrcMulti).stageEffects.filter((e) => e.kind === 'shield_pierce').length,
      'reducedMotion 3-hit staggered shield_pierce must keep strictly 1 StageEffect',
    ).toBe(1);
    expect(rmPrcMulti.getActiveParticleCount()).toBe(0);

    isolateStageKind(rmPrcSingle, 'shield_pierce');
    isolateStageKind(rmPrcMulti, 'shield_pierce');
    rmPrcSingle.update(0.11);
    rmPrcMulti.update(0.11);
    const rmPrcSingleRec = createCanvasRecorder();
    const rmPrcMultiRec = createCanvasRecorder();
    rmPrcSingle.draw(rmPrcSingleRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    rmPrcMulti.draw(rmPrcMultiRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    expect(rmPrcMultiRec.fills.length).toBe(0);
    expect(rmPrcMultiRec.strokes.length).toBe(rmPrcSingleRec.strokes.length);
    for (const s of rmPrcMultiRec.strokes) {
      expect(s.effectiveAlpha).toBeLessThanOrEqual(0.54 + 1e-6);
    }
  });

  it('preserves full-mode staggered multi-hit (45ms), separate calm AoE targets, null-targetId matching, staggered uni_rubble_ward, and mixed shield_absorb/shield_pierce kinds', () => {
    const fullOpts = { reducedMotion: false, reducedStimulus: false } as const;
    const calmOpts = { reducedMotion: false, reducedStimulus: true } as const;

    // 1. Full mode (reducedMotion: false, reducedStimulus: false) stays 100% unchanged across 0/45/90ms
    const fullAbsDir = new BattleVfxDirector(fullOpts);
    const fullPrcDir = new BattleVfxDirector(fullOpts);
    for (let i = 0; i < 3; i += 1) {
      const baseCtx: VfxTriggerContext = {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'water' as ElementId,
        skillTier: 'light',
        delayMs: i * 45,
        multiHitIndex: i,
        multiHitTotal: 3,
      };
      fullAbsDir.trigger(
        makeEvent({ id: `r35_1_full_abs_${i}`, kind: 'hit', value: 0 }),
        { ...baseCtx, shieldAbsorbed: 25 },
      );
      fullPrcDir.trigger(
        makeEvent({ id: `r35_1_full_prc_${i}`, kind: 'hit', value: 24 }),
        { ...baseCtx, piercesShield: true },
      );
    }
    expect(
      getInternals(fullAbsDir).stageEffects.filter((e) => e.kind === 'shield_absorb').length,
      'full-mode staggered 3-hit shield_absorb must stay uncoalesced (3 StageEffects)',
    ).toBe(3);
    expect(
      getInternals(fullAbsDir).particles.filter((p) => p.active && p.kind === 'shard').length,
      'full-mode staggered 3-hit shield_absorb must keep all 12 rebound shards',
    ).toBe(12);
    expect(
      getInternals(fullPrcDir).stageEffects.filter((e) => e.kind === 'shield_pierce').length,
      'full-mode staggered 3-hit shield_pierce must stay uncoalesced (3 StageEffects)',
    ).toBe(3);
    expect(
      getInternals(fullPrcDir).particles.filter((p) => p.active && p.kind === 'metal_gleam').length,
      'full-mode staggered 3-hit shield_pierce must keep all 12 pierce sparks',
    ).toBe(12);

    // 2. Calm AoE hitting 2 separate shielded foes across 2 staggered hits (0/45ms): 1 overlay + 4 shards PER foe (2 overlays, 8 shards total)
    const aoeTargets: ReadonlyArray<{ readonly id: string; readonly pos: Point2D }> = [
      { id: 'foe_1', pos: BATTLE_STAGE_SLOTS.foeFront },
      { id: 'foe_2', pos: BATTLE_STAGE_SLOTS.foeBackSlots[0] },
    ];
    const calmAoeDir = new BattleVfxDirector(calmOpts);
    for (let hitIdx = 0; hitIdx < 2; hitIdx += 1) {
      for (let t = 0; t < aoeTargets.length; t += 1) {
        calmAoeDir.trigger(
          makeEvent({
            id: `r35_1_calm_aoe_${hitIdx}_${t}`,
            kind: 'hit',
            targetId: aoeTargets[t]!.id,
            value: 0,
          }),
          {
            sourcePos: BATTLE_STAGE_SLOTS.allyFront,
            targetPos: aoeTargets[t]!.pos,
            element: 'water',
            skillTier: 'light',
            isAoe: true,
            delayMs: hitIdx * 45,
            multiHitIndex: hitIdx,
            multiHitTotal: 2,
            aoeTargetIndex: t,
            aoeTargetCount: 2,
            aoeSpanPos: BATTLE_STAGE_SLOTS.foeBackSlots[0],
            shieldAbsorbed: 18,
          },
        );
      }
    }
    const calmAoeOverlays = getInternals(calmAoeDir).stageEffects.filter(
      (e) => e.kind === 'shield_absorb',
    );
    expect(calmAoeOverlays.length).toBe(2);
    expect(calmAoeOverlays.filter((e) => e.targetId === 'foe_1').length).toBe(1);
    expect(calmAoeOverlays.filter((e) => e.targetId === 'foe_2').length).toBe(1);
    expect(
      getInternals(calmAoeDir).particles.filter((p) => p.active && p.kind === 'shard').length,
    ).toBe(8);

    // 3. Null targetId proximity fallback: same coordinates coalesce across 45ms stagger; separate foes remain independent
    const nullTargetDir = new BattleVfxDirector(calmOpts);
    for (let i = 0; i < 3; i += 1) {
      nullTargetDir.trigger(
        makeEvent({ id: `r35_1_null_same_${i}`, kind: 'hit', targetId: null, value: 0 }),
        {
          sourcePos: BATTLE_STAGE_SLOTS.allyFront,
          targetPos: BATTLE_STAGE_SLOTS.foeFront,
          element: 'water',
          skillTier: 'light',
          delayMs: i * 45,
          multiHitIndex: i,
          multiHitTotal: 3,
          shieldAbsorbed: 20,
        },
      );
    }
    expect(
      getInternals(nullTargetDir).stageEffects.filter((e) => e.kind === 'shield_absorb').length,
    ).toBe(1);
    expect(
      getInternals(nullTargetDir).particles.filter((p) => p.active && p.kind === 'shard').length,
    ).toBe(4);

    // Second distinct target with targetId: null (>24px away) gets its own 1 overlay + 4 shards
    nullTargetDir.trigger(
      makeEvent({ id: 'r35_1_null_other_0', kind: 'hit', targetId: null, value: 0 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeBackSlots[0],
        element: 'water',
        skillTier: 'light',
        delayMs: 45,
        multiHitIndex: 1,
        multiHitTotal: 3,
        shieldAbsorbed: 20,
      },
    );
    expect(
      getInternals(nullTargetDir).stageEffects.filter((e) => e.kind === 'shield_absorb').length,
    ).toBe(2);
    expect(
      getInternals(nullTargetDir).particles.filter((p) => p.active && p.kind === 'shard').length,
    ).toBe(8);

    // 4. Staggered uni_rubble_ward (Hit #0 unshielded @0ms -> Hit #1 shielded @45ms -> Hit #2 shielded @90ms):
    //    Hit #1 pushes the FIRST shield_absorb + 4 shards; Hit #2 coalesces cleanly (0 dup overlays, 0 dup shards)
    const staggeredWardDir = new BattleVfxDirector(calmOpts);
    for (let i = 0; i < 3; i += 1) {
      staggeredWardDir.trigger(
        makeEvent({
          id: `r35_1_ward_${i}`,
          kind: 'hit',
          value: i === 0 ? 14 : 6,
        }),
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
    const wardOverlays = getInternals(staggeredWardDir).stageEffects.filter(
      (e) => e.kind === 'shield_absorb',
    );
    expect(wardOverlays.length).toBe(1);
    expect(wardOverlays[0]!.ageMs).toBe(-45);
    expect(wardOverlays[0]!.durationMs).toBeGreaterThanOrEqual(320);
    expect(wardOverlays[0]!.durationMs).toBeLessThanOrEqual(480);
    expect(
      getInternals(staggeredWardDir).particles.filter((p) => p.active && p.kind === 'shard').length,
    ).toBe(4);
    expect(staggeredWardDir.getActiveParticleCount()).toBe(12);

    // 5. Mixed semantic kinds (Hit #0 shield_absorb @0ms -> Hit #1 & #2 shield_pierce @45/90ms):
    //    Preserves 1 shield_absorb + 1 shield_pierce (distinct kinds), caps follow-up pierce duplicates
    const mixedDir = new BattleVfxDirector(calmOpts);
    mixedDir.trigger(
      makeEvent({ id: 'r35_1_mix_0', kind: 'hit', value: 0 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'water',
        skillTier: 'light',
        delayMs: 0,
        multiHitIndex: 0,
        multiHitTotal: 3,
        shieldAbsorbed: 20,
      },
    );
    for (let i = 1; i <= 2; i += 1) {
      mixedDir.trigger(
        makeEvent({ id: `r35_1_mix_${i}`, kind: 'hit', value: 24 }),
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
    expect(
      getInternals(mixedDir).stageEffects.filter((e) => e.kind === 'shield_absorb').length,
    ).toBe(1);
    expect(
      getInternals(mixedDir).stageEffects.filter((e) => e.kind === 'shield_pierce').length,
    ).toBe(1);
    expect(
      getInternals(mixedDir).particles.filter((p) => p.active && p.kind === 'shard').length,
    ).toBe(4);
    expect(
      getInternals(mixedDir).particles.filter((p) => p.active && p.kind === 'metal_gleam').length,
    ).toBe(4);

    // 6. Mid-flight live follow-up (Hit #0 elapsed 100ms -> Hit #1 arrives live):
    //    Never rewinds ageMs (zero alpha pop), stays 1 overlay, bounded durationMs <= 480, 0 dup shards
    const liveFollowDir = new BattleVfxDirector(calmOpts);
    liveFollowDir.trigger(
      makeEvent({ id: 'r35_1_live_0', kind: 'hit', value: 0 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'water',
        skillTier: 'light',
        delayMs: 0,
        multiHitIndex: 0,
        multiHitTotal: 2,
        shieldAbsorbed: 12,
      },
    );
    liveFollowDir.update(0.1);
    const ageBeforeFollowUp = getInternals(liveFollowDir).stageEffects.find(
      (e) => e.kind === 'shield_absorb',
    )!.ageMs;
    expect(ageBeforeFollowUp).toBeGreaterThan(0);

    liveFollowDir.trigger(
      makeEvent({ id: 'r35_1_live_1', kind: 'hit', value: 0 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'water',
        skillTier: 'light',
        delayMs: 0,
        multiHitIndex: 1,
        multiHitTotal: 2,
        shieldAbsorbed: 25,
      },
    );
    const liveOverlays = getInternals(liveFollowDir).stageEffects.filter(
      (e) => e.kind === 'shield_absorb',
    );
    expect(liveOverlays.length).toBe(1);
    expect(liveOverlays[0]!.ageMs).toBeCloseTo(ageBeforeFollowUp, 4);
    expect(liveOverlays[0]!.durationMs).toBeLessThanOrEqual(480);
    expect(
      getInternals(liveFollowDir).particles.filter((p) => p.active && p.kind === 'shard').length,
    ).toBe(4);
  });

  it('[P1-2][P2-1] never pops rendered alpha or snaps calm geometry/duration on live visible (prevAge = 100ms & 150ms) shield_absorb & shield_pierce follow-ups', () => {
    const calmModes = [
      { label: 'reducedStimulus', opts: { reducedMotion: false, reducedStimulus: true } },
      { label: 'reducedMotion', opts: { reducedMotion: true, reducedStimulus: false } },
    ] as const;

    for (const mode of calmModes) {
      for (const prevAgeMs of [100, 150] as const) {
        // 1. shield_absorb live follow-up with larger shieldAbsorbed (would snap scale & rewind t if mutated)
        const absDir = new BattleVfxDirector(mode.opts);
        absDir.trigger(
          makeEvent({ id: `r35_v2_live_abs0_${mode.label}_${prevAgeMs}`, kind: 'hit', value: 0 }),
          {
            sourcePos: BATTLE_STAGE_SLOTS.allyFront,
            targetPos: BATTLE_STAGE_SLOTS.foeFront,
            element: 'water',
            skillTier: 'light',
            delayMs: 0,
            multiHitIndex: 0,
            multiHitTotal: 2,
            shieldAbsorbed: 6,
          },
        );
        isolateStageKind(absDir, 'shield_absorb');
        absDir.update(prevAgeMs / 1000);

        const absBefore = getInternals(absDir).stageEffects[0]!;
        expect(absBefore.ageMs).toBeCloseTo(prevAgeMs, 4);
        const absBeforeSnap = {
          ageMs: absBefore.ageMs,
          durationMs: absBefore.durationMs,
          scale: absBefore.scale,
          angle: absBefore.angle,
        };
        const absBeforeRec = createCanvasRecorder();
        absDir.draw(absBeforeRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
        expect(absBeforeRec.strokes.length).toBeGreaterThan(0);

        // Live follow-up arrives while overlay is already visible & decaying
        absDir.trigger(
          makeEvent({ id: `r35_v2_live_abs1_${mode.label}_${prevAgeMs}`, kind: 'hit', value: 0 }),
          {
            sourcePos: BATTLE_STAGE_SLOTS.allyFront,
            targetPos: BATTLE_STAGE_SLOTS.foeFront,
            element: 'water',
            skillTier: 'light',
            delayMs: 0,
            multiHitIndex: 1,
            multiHitTotal: 2,
            shieldAbsorbed: 35,
          },
        );
        const absOverlaysAfter = getInternals(absDir).stageEffects.filter(
          (e) => e.kind === 'shield_absorb',
        );
        expect(absOverlaysAfter.length).toBe(1);
        expect(
          getInternals(absDir).particles.filter((p) => p.active && p.kind === 'shard').length,
          `${mode.label} shield_absorb live follow-up at ${prevAgeMs}ms must emit 0 duplicate shards`,
        ).toBe(0);

        isolateStageKind(absDir, 'shield_absorb');
        const absAfterRec = createCanvasRecorder();
        absDir.draw(absAfterRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
        expect(absAfterRec.nonFiniteCalls).toEqual([]);
        expect(absAfterRec.saveDepth()).toBe(0);
        expect(
          absAfterRec.maxEffectiveAlpha(),
          `${mode.label} shield_absorb at ${prevAgeMs}ms must have zero alpha pop`,
        ).toBeLessThanOrEqual(absBeforeRec.maxEffectiveAlpha() + 1e-6);
        expect(
          absAfterRec.geomOps,
          `${mode.label} shield_absorb at ${prevAgeMs}ms must keep identical rendered geometry`,
        ).toEqual(absBeforeRec.geomOps);

        const absAfter = absOverlaysAfter[0]!;
        expect(absAfter.ageMs).toBeCloseTo(absBeforeSnap.ageMs, 6);
        expect(
          absAfter.durationMs,
          `${mode.label} shield_absorb at ${prevAgeMs}ms must not extend durationMs (rewinding t)`,
        ).toBe(absBeforeSnap.durationMs);
        expect(
          absAfter.scale,
          `${mode.label} shield_absorb at ${prevAgeMs}ms must not snap static calm scale`,
        ).toBe(absBeforeSnap.scale);
        expect(absAfter.angle).toBe(absBeforeSnap.angle);

        // 2. shield_pierce live follow-up at prevAgeMs
        const prcDir = new BattleVfxDirector(mode.opts);
        prcDir.trigger(
          makeEvent({ id: `r35_v2_live_prc0_${mode.label}_${prevAgeMs}`, kind: 'hit', value: 24 }),
          {
            sourcePos: BATTLE_STAGE_SLOTS.allyFront,
            targetPos: BATTLE_STAGE_SLOTS.foeFront,
            element: 'water',
            skillTier: 'light',
            delayMs: 0,
            multiHitIndex: 0,
            multiHitTotal: 2,
            piercesShield: true,
          },
        );
        isolateStageKind(prcDir, 'shield_pierce');
        prcDir.update(prevAgeMs / 1000);

        const prcBefore = getInternals(prcDir).stageEffects[0]!;
        expect(prcBefore.ageMs).toBeCloseTo(prevAgeMs, 4);
        const prcBeforeSnap = {
          ageMs: prcBefore.ageMs,
          durationMs: prcBefore.durationMs,
          scale: prcBefore.scale,
          angle: prcBefore.angle,
        };
        const prcBeforeRec = createCanvasRecorder();
        prcDir.draw(prcBeforeRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
        expect(prcBeforeRec.strokes.length).toBeGreaterThan(0);

        prcDir.trigger(
          makeEvent({ id: `r35_v2_live_prc1_${mode.label}_${prevAgeMs}`, kind: 'hit', value: 24 }),
          {
            sourcePos: BATTLE_STAGE_SLOTS.allyFront,
            targetPos: BATTLE_STAGE_SLOTS.foeFront,
            element: 'water',
            skillTier: 'light',
            delayMs: 0,
            multiHitIndex: 1,
            multiHitTotal: 2,
            piercesShield: true,
          },
        );
        const prcOverlaysAfter = getInternals(prcDir).stageEffects.filter(
          (e) => e.kind === 'shield_pierce',
        );
        expect(prcOverlaysAfter.length).toBe(1);
        expect(
          getInternals(prcDir).particles.filter((p) => p.active && p.kind === 'metal_gleam').length,
          `${mode.label} shield_pierce live follow-up at ${prevAgeMs}ms must emit 0 duplicate sparks`,
        ).toBe(0);

        isolateStageKind(prcDir, 'shield_pierce');
        const prcAfterRec = createCanvasRecorder();
        prcDir.draw(prcAfterRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
        expect(prcAfterRec.nonFiniteCalls).toEqual([]);
        expect(prcAfterRec.saveDepth()).toBe(0);
        expect(
          prcAfterRec.maxEffectiveAlpha(),
          `${mode.label} shield_pierce at ${prevAgeMs}ms must have zero alpha pop`,
        ).toBeLessThanOrEqual(prcBeforeRec.maxEffectiveAlpha() + 1e-6);
        expect(
          prcAfterRec.geomOps,
          `${mode.label} shield_pierce at ${prevAgeMs}ms must keep identical rendered geometry`,
        ).toEqual(prcBeforeRec.geomOps);

        const prcAfter = prcOverlaysAfter[0]!;
        expect(prcAfter.ageMs).toBeCloseTo(prcBeforeSnap.ageMs, 6);
        expect(
          prcAfter.durationMs,
          `${mode.label} shield_pierce at ${prevAgeMs}ms must not extend durationMs (rewinding t)`,
        ).toBe(prcBeforeSnap.durationMs);
        expect(prcAfter.scale).toBe(prcBeforeSnap.scale);
        expect(prcAfter.angle).toBe(prcBeforeSnap.angle);
      }
    }
  });

  it('[P1-1][P2-1] isolates disjoint same-turn beats (400ms/600ms), queued future beats (-400ms), cross-turn dying overlays (280/320ms), and distinct casters / Beat-1 2nd attackers', () => {
    const calmOpts = { reducedMotion: false, reducedStimulus: true } as const;

    // 1. Disjoint same-turn beats: Beat 0 (0ms) + Beat 2 (400ms and 600ms) uni_rubble_ward Hit #1 (+ Hit #2)
    for (const beat2DelayMs of [400, 600] as const) {
      const disjointDir = new BattleVfxDirector(calmOpts);
      // Beat 0 at 0ms
      disjointDir.trigger(
        makeEvent({ id: `r35_v2_disjoint_b0_${beat2DelayMs}`, kind: 'hit', value: 0 }),
        {
          sourcePos: BATTLE_STAGE_SLOTS.allyFront,
          targetPos: BATTLE_STAGE_SLOTS.foeFront,
          element: 'water',
          skillTier: 'light',
          delayMs: 0,
          multiHitIndex: 0,
          multiHitTotal: 1,
          shieldAbsorbed: 20,
        },
      );
      // Beat 2 uni_rubble_ward: Hit #0 unshielded, Hit #1 shielded (multiHitIndex=1), Hit #2 shielded (multiHitIndex=2)
      disjointDir.trigger(
        makeEvent({ id: `r35_v2_disjoint_b2_0_${beat2DelayMs}`, kind: 'hit', value: 14 }),
        {
          sourcePos: BATTLE_STAGE_SLOTS.allyFront,
          targetPos: BATTLE_STAGE_SLOTS.foeFront,
          element: 'water',
          skillTier: 'light',
          delayMs: beat2DelayMs,
          multiHitIndex: 0,
          multiHitTotal: 3,
          shieldAbsorbed: 0,
        },
      );
      disjointDir.trigger(
        makeEvent({ id: `r35_v2_disjoint_b2_1_${beat2DelayMs}`, kind: 'hit', value: 6 }),
        {
          sourcePos: BATTLE_STAGE_SLOTS.allyFront,
          targetPos: BATTLE_STAGE_SLOTS.foeFront,
          element: 'water',
          skillTier: 'light',
          delayMs: beat2DelayMs + 45,
          multiHitIndex: 1,
          multiHitTotal: 3,
          shieldAbsorbed: 12,
        },
      );
      disjointDir.trigger(
        makeEvent({ id: `r35_v2_disjoint_b2_2_${beat2DelayMs}`, kind: 'hit', value: 6 }),
        {
          sourcePos: BATTLE_STAGE_SLOTS.allyFront,
          targetPos: BATTLE_STAGE_SLOTS.foeFront,
          element: 'water',
          skillTier: 'light',
          delayMs: beat2DelayMs + 90,
          multiHitIndex: 2,
          multiHitTotal: 3,
          shieldAbsorbed: 16,
        },
      );

      const disjointOverlays = getInternals(disjointDir).stageEffects.filter(
        (e) => e.kind === 'shield_absorb',
      );
      expect(
        disjointOverlays.length,
        `Beat 2 at ${beat2DelayMs}ms must get its own fresh shield_absorb overlay (not hijack Beat 0)`,
      ).toBe(2);
      expect(disjointOverlays[0]!.ageMs).toBe(0);
      expect(disjointOverlays[0]!.durationMs).toBe(320);
      expect(disjointOverlays[1]!.ageMs).toBe(-(beat2DelayMs + 45));
      expect(disjointOverlays[1]!.durationMs).toBe(365);
      expect(
        getInternals(disjointDir).particles.filter((p) => p.active && p.kind === 'shard').length,
        `Beat 0 + Beat 2 (${beat2DelayMs}ms) must emit 8 total shards (4 per beat, Hit #2 coalesced)`,
      ).toBe(8);

      // Advance past Beat 0 expiry (320ms) and into Beat 2 active window: Beat 2 MUST still render visibly!
      isolateStageKind(disjointDir, 'shield_absorb');
      disjointDir.update((beat2DelayMs + 95) / 1000);
      const beat2Rec = createCanvasRecorder();
      disjointDir.draw(beat2Rec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      expect(
        beat2Rec.strokes.length,
        `Beat 2 (${beat2DelayMs}ms) overlay must be alive and visible when Beat 2 lands`,
      ).toBeGreaterThan(0);
    }

    // 2. Queued future beat (prevAge = -400) must NEVER be pulled forward onto t = 0
    const queuedFutureDir = new BattleVfxDirector(calmOpts);
    queuedFutureDir.trigger(
      makeEvent({ id: 'r35_v2_future_400', kind: 'hit', value: 0 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'water',
        skillTier: 'light',
        delayMs: 400,
        multiHitIndex: 0,
        multiHitTotal: 1,
        shieldAbsorbed: 20,
      },
    );
    queuedFutureDir.trigger(
      makeEvent({ id: 'r35_v2_now_0_followup', kind: 'hit', value: 0 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'water',
        skillTier: 'light',
        delayMs: 0,
        multiHitIndex: 1,
        multiHitTotal: 2,
        shieldAbsorbed: 15,
      },
    );
    const futureOverlays = getInternals(queuedFutureDir).stageEffects.filter(
      (e) => e.kind === 'shield_absorb',
    );
    expect(futureOverlays.length).toBe(2);
    expect(
      futureOverlays[0]!.ageMs,
      'queued -400ms future beat must never be pulled forward onto t=0',
    ).toBe(-400);
    expect(futureOverlays[1]!.ageMs).toBe(0);
    expect(
      getInternals(queuedFutureDir).particles.filter((p) => p.active && p.kind === 'shard').length,
    ).toBe(8);

    // 3. Cross-turn dying overlay (Turn N at exact ageMs = 280/320, 310/320, and expired 325ms) + Turn N+1 uni_rubble_ward Hit #1 at startAge = 0
    for (const targetAgeMs of [280, 310, 325] as const) {
      const crossTurnDir = new BattleVfxDirector(calmOpts);
      crossTurnDir.trigger(
        makeEvent({ id: `r35_v2_turnN_${targetAgeMs}`, kind: 'hit', value: 0 }),
        {
          sourcePos: BATTLE_STAGE_SLOTS.allyFront,
          targetPos: BATTLE_STAGE_SLOTS.foeFront,
          element: 'water',
          skillTier: 'light',
          delayMs: 0,
          multiHitIndex: 0,
          multiHitTotal: 2,
          shieldAbsorbed: 20,
        },
      );
      crossTurnDir.update(targetAgeMs / 1000);
      const turnNBefore = getInternals(crossTurnDir).stageEffects.find(
        (e) => e.kind === 'shield_absorb',
      );
      if (targetAgeMs < 320) {
        expect(turnNBefore).toBeDefined();
        expect(turnNBefore!.ageMs).toBeCloseTo(targetAgeMs, 4);
      } else {
        expect(turnNBefore).toBeUndefined();
      }
      const shardsBeforeTurnN1 = getInternals(crossTurnDir).particles.filter(
        (p) => p.active && p.kind === 'shard',
      ).length;

      // Turn N+1 uni_rubble_ward: Hit #0 unshielded, Hit #1 shielded at startAge = 0
      crossTurnDir.trigger(
        makeEvent({ id: `r35_v2_turnN1_h0_${targetAgeMs}`, kind: 'hit', value: 14 }),
        {
          sourcePos: BATTLE_STAGE_SLOTS.allyFront,
          targetPos: BATTLE_STAGE_SLOTS.foeFront,
          element: 'water',
          skillTier: 'light',
          delayMs: 0,
          multiHitIndex: 0,
          multiHitTotal: 2,
          shieldAbsorbed: 0,
        },
      );
      crossTurnDir.trigger(
        makeEvent({ id: `r35_v2_turnN1_h1_${targetAgeMs}`, kind: 'hit', value: 6 }),
        {
          sourcePos: BATTLE_STAGE_SLOTS.allyFront,
          targetPos: BATTLE_STAGE_SLOTS.foeFront,
          element: 'water',
          skillTier: 'light',
          delayMs: 0,
          multiHitIndex: 1,
          multiHitTotal: 2,
          shieldAbsorbed: 14,
        },
      );

      const crossOverlays = getInternals(crossTurnDir).stageEffects.filter(
        (e) => e.kind === 'shield_absorb',
      );
      const freshOverlay = crossOverlays.find((e) => e.ageMs === 0 && e.durationMs === 320);
      expect(
        freshOverlay,
        `Turn N+1 after Turn N (ageMs=${targetAgeMs}) must spawn its own fresh 320ms overlay`,
      ).toBeDefined();
      expect(
        crossOverlays.length,
        `Turn N (ageMs=${targetAgeMs}) + Turn N+1 overlay count`,
      ).toBe(targetAgeMs < 320 ? 2 : 1);
      const shardsAfterTurnN1 = getInternals(crossTurnDir).particles.filter(
        (p) => p.active && p.kind === 'shard',
      ).length;
      expect(
        shardsAfterTurnN1 - shardsBeforeTurnN1,
        `Turn N+1 after Turn N (ageMs=${targetAgeMs}) must emit 4 fresh rebound shards`,
      ).toBe(4);
    }

    // 3b. Cross-turn dying shield_pierce (ageMs = 300/360) + Turn N+1 Hit #1 pierce at startAge = 0
    const crossPierceDir = new BattleVfxDirector(calmOpts);
    crossPierceDir.trigger(
      makeEvent({ id: 'r35_v2_turnN_prc', kind: 'hit', value: 24 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'water',
        skillTier: 'light',
        delayMs: 0,
        multiHitIndex: 0,
        multiHitTotal: 2,
        piercesShield: true,
      },
    );
    crossPierceDir.update(0.3);
    const sparksBeforeCrossPierce = getInternals(crossPierceDir).particles.filter(
      (p) => p.active && p.kind === 'metal_gleam',
    ).length;
    crossPierceDir.trigger(
      makeEvent({ id: 'r35_v2_turnN1_prc', kind: 'hit', value: 24 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'water',
        skillTier: 'light',
        delayMs: 0,
        multiHitIndex: 1,
        multiHitTotal: 2,
        piercesShield: true,
      },
    );
    const crossPierceOverlays = getInternals(crossPierceDir).stageEffects.filter(
      (e) => e.kind === 'shield_pierce',
    );
    expect(crossPierceOverlays.length).toBe(2);
    expect(crossPierceOverlays.some((e) => e.ageMs === 0 && e.durationMs === 360)).toBe(true);
    expect(
      getInternals(crossPierceDir).particles.filter((p) => p.active && p.kind === 'metal_gleam')
        .length - sparksBeforeCrossPierce,
    ).toBe(4);

    // 3c. Capped-lifetime coverage guard: an overlay expiring BEFORE incoming delayed impact
    //     (remaining 20ms vs incoming impact at 30ms, even within <=180ms gap) must NOT hijack incoming
    const shortLifeDir = new BattleVfxDirector(calmOpts);
    shortLifeDir.trigger(
      makeEvent({ id: 'r35_v2_short_0', kind: 'hit', value: 0 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'water',
        skillTier: 'light',
        delayMs: 0,
        multiHitIndex: 0,
        multiHitTotal: 2,
        shieldAbsorbed: 15,
      },
    );
    shortLifeDir.update(0.15);
    const shortOverlay = getInternals(shortLifeDir).stageEffects.find(
      (e) => e.kind === 'shield_absorb',
    )!;
    shortOverlay.durationMs = 170; // dies in 20ms, before incoming hit at delayMs=30 lands
    shortLifeDir.trigger(
      makeEvent({ id: 'r35_v2_short_1', kind: 'hit', value: 0 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'water',
        skillTier: 'light',
        delayMs: 30,
        multiHitIndex: 1,
        multiHitTotal: 2,
        shieldAbsorbed: 15,
      },
    );
    const shortOverlays = getInternals(shortLifeDir).stageEffects.filter(
      (e) => e.kind === 'shield_absorb',
    );
    expect(
      shortOverlays.length,
      'incoming impact at 30ms must not be dropped onto an overlay dying at 20ms',
    ).toBe(2);
    expect(shortOverlays[1]!.ageMs).toBe(-30);
    expect(shortOverlays[1]!.durationMs).toBe(320);

    // 4. Distinct caster / Beat-1 2nd attacker isolation (both multiHitIndex === 0 AND multiHitIndex > 0)
    for (const beat1DelayMs of [45, 200] as const) {
      // 4a. Beat-1 2nd attacker with multiHitIndex === 0 at 45ms / 200ms stays distinct
      const twoAttackersDir = new BattleVfxDirector(calmOpts);
      twoAttackersDir.trigger(
        makeEvent({ id: `r35_v2_att1_m0_${beat1DelayMs}`, sourceId: 'ally_1', kind: 'hit', value: 0 }),
        {
          sourcePos: BATTLE_STAGE_SLOTS.allyFront,
          targetPos: BATTLE_STAGE_SLOTS.foeFront,
          element: 'water',
          skillTier: 'light',
          delayMs: 0,
          multiHitIndex: 0,
          multiHitTotal: 2,
          shieldAbsorbed: 18,
        },
      );
      twoAttackersDir.trigger(
        makeEvent({ id: `r35_v2_att2_m0_${beat1DelayMs}`, sourceId: 'ally_2', kind: 'hit', value: 0 }),
        {
          sourcePos: BATTLE_STAGE_SLOTS.allyBack,
          targetPos: BATTLE_STAGE_SLOTS.foeFront,
          element: 'fire',
          skillTier: 'light',
          delayMs: beat1DelayMs,
          multiHitIndex: 0,
          multiHitTotal: 2,
          shieldAbsorbed: 18,
        },
      );
      expect(
        getInternals(twoAttackersDir).stageEffects.filter((e) => e.kind === 'shield_absorb').length,
        `Beat-1 2nd attacker (multiHitIndex=0 at ${beat1DelayMs}ms) must stay distinct`,
      ).toBe(2);
      expect(
        getInternals(twoAttackersDir).particles.filter((p) => p.active && p.kind === 'shard').length,
      ).toBe(8);

      // 4b. Beat-1 2nd attacker uni_rubble_ward Hit #1 (multiHitIndex=1 at 45ms/200ms) + Hit #2:
      //     Hit #1 MUST stay distinct from Attacker 1; Hit #2 coalesces into Attacker 2's own overlay!
      const twoWardDir = new BattleVfxDirector(calmOpts);
      twoWardDir.trigger(
        makeEvent({ id: `r35_v2_w1_${beat1DelayMs}`, sourceId: 'ally_1', kind: 'hit', value: 0 }),
        {
          sourcePos: BATTLE_STAGE_SLOTS.allyFront,
          targetPos: BATTLE_STAGE_SLOTS.foeFront,
          element: 'water',
          skillTier: 'light',
          delayMs: 0,
          multiHitIndex: 0,
          multiHitTotal: 1,
          shieldAbsorbed: 18,
        },
      );
      twoWardDir.trigger(
        makeEvent({ id: `r35_v2_w2_h1_${beat1DelayMs}`, sourceId: 'ally_2', kind: 'hit', value: 0 }),
        {
          sourcePos: BATTLE_STAGE_SLOTS.allyBack,
          targetPos: BATTLE_STAGE_SLOTS.foeFront,
          element: 'fire',
          skillTier: 'light',
          delayMs: beat1DelayMs,
          multiHitIndex: 1,
          multiHitTotal: 3,
          shieldAbsorbed: 14,
        },
      );
      twoWardDir.trigger(
        makeEvent({ id: `r35_v2_w2_h2_${beat1DelayMs}`, sourceId: 'ally_2', kind: 'hit', value: 0 }),
        {
          sourcePos: BATTLE_STAGE_SLOTS.allyBack,
          targetPos: BATTLE_STAGE_SLOTS.foeFront,
          element: 'fire',
          skillTier: 'light',
          delayMs: beat1DelayMs + 45,
          multiHitIndex: 2,
          multiHitTotal: 3,
          shieldAbsorbed: 20,
        },
      );
      expect(
        getInternals(twoWardDir).stageEffects.filter((e) => e.kind === 'shield_absorb').length,
        `Distinct caster Hit #1 at ${beat1DelayMs}ms must not hijack Attacker 1 (Hit #2 merges into Attacker 2)`,
      ).toBe(2);
      expect(
        getInternals(twoWardDir).particles.filter((p) => p.active && p.kind === 'shard').length,
      ).toBe(8);
    }

    // 4c. Same null sourceId but distinct caster coordinates (allyFront vs allyBack) stay distinct via sourcePos proximity
    const nullCasterPosDir = new BattleVfxDirector(calmOpts);
    nullCasterPosDir.trigger(
      makeEvent({ id: 'r35_v2_null_src_a', sourceId: null, kind: 'hit', value: 0 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'water',
        skillTier: 'light',
        delayMs: 0,
        multiHitIndex: 0,
        multiHitTotal: 2,
        shieldAbsorbed: 18,
      },
    );
    nullCasterPosDir.trigger(
      makeEvent({ id: 'r35_v2_null_src_b', sourceId: null, kind: 'hit', value: 0 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyBack,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'water',
        skillTier: 'light',
        delayMs: 45,
        multiHitIndex: 1,
        multiHitTotal: 2,
        shieldAbsorbed: 18,
      },
    );
    expect(
      getInternals(nullCasterPosDir).stageEffects.filter((e) => e.kind === 'shield_absorb').length,
    ).toBe(2);
    expect(
      getInternals(nullCasterPosDir).particles.filter((p) => p.active && p.kind === 'shard').length,
    ).toBe(8);

    // 4d. Distinct sourceIds at identical coordinates AND corrode_tick (null sourceId) + attacker stay distinct
    const diffSourceIdDir = new BattleVfxDirector(calmOpts);
    diffSourceIdDir.trigger(
      makeEvent({ id: 'r35_v2_srcid_a', sourceId: 'ally_1', kind: 'hit', value: 0 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'water',
        skillTier: 'light',
        delayMs: 0,
        multiHitIndex: 0,
        multiHitTotal: 2,
        shieldAbsorbed: 18,
      },
    );
    diffSourceIdDir.trigger(
      makeEvent({ id: 'r35_v2_srcid_b', sourceId: 'ally_2', kind: 'hit', value: 0 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'water',
        skillTier: 'light',
        delayMs: 45,
        multiHitIndex: 1,
        multiHitTotal: 2,
        shieldAbsorbed: 18,
      },
    );
    expect(
      getInternals(diffSourceIdDir).stageEffects.filter((e) => e.kind === 'shield_absorb').length,
    ).toBe(2);
    expect(
      getInternals(diffSourceIdDir).particles.filter((p) => p.active && p.kind === 'shard').length,
    ).toBe(8);

    const corrodePlusAttackerDir = new BattleVfxDirector(calmOpts);
    corrodePlusAttackerDir.trigger(
      makeEvent({ id: 'r35_v2_corrode_0', sourceId: null, kind: 'corrode_tick', value: 0 }),
      {
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        delayMs: 0,
        shieldAbsorbed: 10,
      },
    );
    corrodePlusAttackerDir.trigger(
      makeEvent({ id: 'r35_v2_att_after_corrode', sourceId: 'ally_1', kind: 'hit', value: 0 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'water',
        skillTier: 'light',
        delayMs: 45,
        multiHitIndex: 1,
        multiHitTotal: 2,
        shieldAbsorbed: 15,
      },
    );
    expect(
      getInternals(corrodePlusAttackerDir).stageEffects.filter((e) => e.kind === 'shield_absorb')
        .length,
    ).toBe(2);
    expect(
      getInternals(corrodePlusAttackerDir).particles.filter((p) => p.active && p.kind === 'shard')
        .length,
    ).toBe(8);
  });

  it('[P2-1] fully recycles merged calm shield_absorb (past 480ms) and shield_pierce (past 520ms) overlays and particles to zero', () => {
    const calmOpts = { reducedMotion: false, reducedStimulus: true } as const;

    // 1. Merged 5-hit staggered shield_absorb (0/45/90/135/180ms -> capped at 480ms)
    const absRecycleDir = new BattleVfxDirector(calmOpts);
    for (let i = 0; i < 5; i += 1) {
      absRecycleDir.trigger(
        makeEvent({ id: `r35_v2_rec_abs_${i}`, kind: 'hit', value: 0 }),
        {
          sourcePos: BATTLE_STAGE_SLOTS.allyFront,
          targetPos: BATTLE_STAGE_SLOTS.foeFront,
          element: 'water',
          skillTier: 'light',
          delayMs: i * 45,
          multiHitIndex: i,
          multiHitTotal: 5,
          shieldAbsorbed: 20,
        },
      );
    }
    const absPreRecycle = getInternals(absRecycleDir).stageEffects.filter(
      (e) => e.kind === 'shield_absorb',
    );
    expect(absPreRecycle.length).toBe(1);
    expect(absPreRecycle[0]!.durationMs).toBe(480);
    expect(getInternals(absRecycleDir).activeParticleCount).toBeGreaterThan(0);

    // Advance past 480ms in 50ms steps (total 550ms) and check shield_absorb + particles fully expire
    for (let step = 0; step < 11; step += 1) {
      absRecycleDir.update(0.05);
    }
    expect(
      getInternals(absRecycleDir).stageEffects.filter((e) => e.kind === 'shield_absorb').length,
      'merged calm shield_absorb must expire once elapsed > 480ms',
    ).toBe(0);
    // Advance through any remaining base hit effects so full director empties cleanly
    for (let step = 0; step < 10; step += 1) {
      absRecycleDir.update(0.05);
    }
    expect(getInternals(absRecycleDir).stageEffects.length).toBe(0);
    expect(getInternals(absRecycleDir).activeParticleCount).toBe(0);

    // 2. Merged 5-hit staggered shield_pierce (0/45/90/135/180ms -> capped at 520ms)
    const prcRecycleDir = new BattleVfxDirector(calmOpts);
    for (let i = 0; i < 5; i += 1) {
      prcRecycleDir.trigger(
        makeEvent({ id: `r35_v2_rec_prc_${i}`, kind: 'hit', value: 24 }),
        {
          sourcePos: BATTLE_STAGE_SLOTS.allyFront,
          targetPos: BATTLE_STAGE_SLOTS.foeFront,
          element: 'water',
          skillTier: 'light',
          delayMs: i * 45,
          multiHitIndex: i,
          multiHitTotal: 5,
          piercesShield: true,
        },
      );
    }
    const prcPreRecycle = getInternals(prcRecycleDir).stageEffects.filter(
      (e) => e.kind === 'shield_pierce',
    );
    expect(prcPreRecycle.length).toBe(1);
    expect(prcPreRecycle[0]!.durationMs).toBe(520);
    expect(getInternals(prcRecycleDir).activeParticleCount).toBeGreaterThan(0);

    // Advance past 520ms in 50ms steps (total 550ms)
    for (let step = 0; step < 11; step += 1) {
      prcRecycleDir.update(0.05);
    }
    expect(
      getInternals(prcRecycleDir).stageEffects.filter((e) => e.kind === 'shield_pierce').length,
      'merged calm shield_pierce must expire once elapsed > 520ms',
    ).toBe(0);
    for (let step = 0; step < 10; step += 1) {
      prcRecycleDir.update(0.05);
    }
    expect(getInternals(prcRecycleDir).stageEffects.length).toBe(0);
    expect(getInternals(prcRecycleDir).activeParticleCount).toBe(0);
  });
});
