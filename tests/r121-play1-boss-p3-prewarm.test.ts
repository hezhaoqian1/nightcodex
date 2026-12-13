import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { findForbiddenTerm } from '../src/data/index';
import {
  BOSS_PRESENTATION_CATALOG,
  BOSS_STAGE_PREWARM_SLICE_COUNT,
  BossStageDirector,
  drawBossEntranceWarning,
  drawBossHudBar,
  formatChargeTargetSummary,
  formatInterruptInstruction,
  getBossPresentationMeta,
  prewarmBossStageGraphics,
  prewarmBossStageMetrics,
  releaseBossStageContextCaches,
  type BossStageArchetypeId,
  type BossStageHudView,
} from '../src/render/bossStage';
import { BATTLE_STAGE_SLOTS, VIEWPORT } from '../src/render/coords';
import { PALETTE, type ClanId, type ElementId } from '../src/render/palette';
import { BOSS_ARCHETYPE_REGISTRY } from '../src/sim/boss/registry';

interface ColdMeasureMiss {
  readonly font: string;
  readonly text: string;
}

interface ColdGlyphMiss {
  readonly kind: 'fill' | 'stroke';
  readonly font: string;
  readonly glyph: string;
  readonly text: string;
}

interface InstrumentedCanvas {
  readonly ctx: CanvasRenderingContext2D;
  saveDepth: number;
  minSaveDepth: number;
  measureCalls: number;
  pixelDrawCalls: number;
  readonly measureHistory: ColdMeasureMiss[];
  readonly warmedFillGlyphs: Set<string>;
  readonly warmedStrokeGlyphs: Set<string>;
  readonly drawnTexts: string[];
  trackingColdGlyphs: boolean;
  readonly coldGlyphMisses: ColdGlyphMiss[];
  resetMeasureCounter(): void;
  resetFrameTelemetry(): void;
  beginColdGlyphTracking(): void;
}

function createInstrumentedCanvas(
  sharedWarmedFill?: Set<string>,
  sharedWarmedStroke?: Set<string>,
): InstrumentedCanvas {
  const warmedFillGlyphs = sharedWarmedFill ?? new Set<string>();
  const warmedStrokeGlyphs = sharedWarmedStroke ?? new Set<string>();
  const measureHistory: ColdMeasureMiss[] = [];
  const drawnTexts: string[] = [];
  const coldGlyphMisses: ColdGlyphMiss[] = [];

  const stack: Array<{ font: string; globalAlpha: number }> = [];
  let currentFont = '600 12px sans-serif';
  let globalAlpha = 1;

  const rec: InstrumentedCanvas = {
    ctx: null as unknown as CanvasRenderingContext2D,
    saveDepth: 0,
    minSaveDepth: 0,
    measureCalls: 0,
    pixelDrawCalls: 0,
    measureHistory,
    warmedFillGlyphs,
    warmedStrokeGlyphs,
    drawnTexts,
    trackingColdGlyphs: false,
    coldGlyphMisses,
    resetMeasureCounter() {
      this.measureCalls = 0;
      this.measureHistory.length = 0;
    },
    resetFrameTelemetry() {
      this.measureCalls = 0;
      this.pixelDrawCalls = 0;
      this.measureHistory.length = 0;
      this.drawnTexts.length = 0;
      this.coldGlyphMisses.length = 0;
    },
    beginColdGlyphTracking() {
      this.trackingColdGlyphs = true;
      this.coldGlyphMisses.length = 0;
    },
  };

  const recordGlyphs = (kind: 'fill' | 'stroke', text: string): void => {
    const cache = kind === 'fill' ? warmedFillGlyphs : warmedStrokeGlyphs;
    for (const ch of text) {
      if (ch.trim().length === 0) continue;
      const key = `${currentFont}\0${ch}`;
      if (rec.trackingColdGlyphs) {
        if (!cache.has(key)) {
          coldGlyphMisses.push({ kind, font: currentFont, glyph: ch, text });
        }
      } else {
        cache.add(key);
      }
    }
  };

  const noop = (): void => {};
  const raw: Record<string, unknown> = {
    fillStyle: PALETTE.inkDeep,
    strokeStyle: PALETTE.inkDeep,
    textAlign: 'left',
    textBaseline: 'middle',
    lineWidth: 1,
    lineJoin: 'miter',
    lineCap: 'butt',
    miterLimit: 10,
    get font(): string {
      return currentFont;
    },
    set font(v: string) {
      currentFont = v;
    },
    get globalAlpha(): number {
      return globalAlpha;
    },
    set globalAlpha(v: number) {
      globalAlpha = v;
    },
    save(): void {
      rec.saveDepth += 1;
      stack.push({ font: currentFont, globalAlpha });
    },
    restore(): void {
      rec.saveDepth -= 1;
      if (rec.saveDepth < rec.minSaveDepth) rec.minSaveDepth = rec.saveDepth;
      const prev = stack.pop();
      if (prev !== undefined) {
        currentFont = prev.font;
        globalAlpha = prev.globalAlpha;
      }
    },
    setLineDash: noop,
    translate: noop,
    scale: noop,
    rotate: noop,
    beginPath: noop,
    closePath: noop,
    moveTo: noop,
    lineTo: noop,
    arc: noop,
    ellipse: noop,
    rect: noop,
    clip: noop,
    fill(): void {
      rec.pixelDrawCalls += 1;
    },
    stroke(): void {
      rec.pixelDrawCalls += 1;
    },
    fillRect(): void {
      rec.pixelDrawCalls += 1;
    },
    strokeRect(): void {
      rec.pixelDrawCalls += 1;
    },
    strokeText(text: string): void {
      rec.pixelDrawCalls += 1;
      recordGlyphs('stroke', text);
    },
    fillText(text: string): void {
      rec.pixelDrawCalls += 1;
      drawnTexts.push(text);
      recordGlyphs('fill', text);
    },
    measureText(text: string): { width: number } {
      rec.measureCalls += 1;
      measureHistory.push({ font: currentFont, text });
      const pxMatch = /(\d+(?:\.\d+)?)px/.exec(currentFont);
      const px = pxMatch !== null ? Number(pxMatch[1]) : 12;
      let width = 0;
      for (let i = 0; i < text.length; i += 1) {
        width += text.charCodeAt(i) > 0x2e7f ? px : px * 0.6;
      }
      return { width: Math.ceil(width) };
    },
  };

  (rec as { ctx: CanvasRenderingContext2D }).ctx = raw as unknown as CanvasRenderingContext2D;
  return rec;
}

const ARCHETYPE_CLAN: Readonly<Record<BossStageArchetypeId, ClanId>> = {
  f3_abyss: 'corrode',
  f3_kiln: 'ember',
  f3_fume: 'corrode',
  f5_warden_brazier: 'ember',
  f5_abyss_fume: 'corrode',
};

const ALL_FIVE_ARCHETYPES: readonly BossStageArchetypeId[] = [
  'f3_abyss',
  'f3_kiln',
  'f3_fume',
  'f5_warden_brazier',
  'f5_abyss_fume',
];

function buildAllCanonicalBossPhaseViews(options?: {
  readonly remainingTurns?: 1 | 2;
  readonly isSelectedTarget?: boolean;
  readonly hasLivingAdds?: boolean;
  readonly estimatedPower?: number;
  readonly useZeroShield?: boolean;
}): BossStageHudView[] {
  const views: BossStageHudView[] = [];
  const rem = options?.remainingTurns ?? 2;
  const sel = options?.isSelectedTarget ?? true;
  const hasAdds = options?.hasLivingAdds ?? true;

  for (const archId of ALL_FIVE_ARCHETYPES) {
    const spec = BOSS_ARCHETYPE_REGISTRY[archId];
    if (spec === undefined) {
      throw new Error(`Missing BossArchetypeSpec for ${archId}`);
    }
    const phases: readonly (1 | 2 | 3)[] = spec.maxPhases === 3 ? [1, 2, 3] : [1, 2];
    for (const phase of phases) {
      const chargeSpec = spec.phaseCharges[phase];
      if (chargeSpec === undefined) {
        throw new Error(`Missing phaseCharges[${phase}] for ${archId}`);
      }
      const meta = getBossPresentationMeta(archId, phase, chargeSpec.ultimateId, chargeSpec.element);
      const hp = phase === 1 ? 100 : phase === 2 ? 50 : 25;
      const maxHp = 100;
      const shield = options?.useZeroShield ? 0 : chargeSpec.chargeShieldGain;
      views.push({
        archetypeId: archId,
        bossName: meta.bossName,
        bossTitle: meta.bossTitle,
        clan: ARCHETYPE_CLAN[archId],
        element: chargeSpec.element as ElementId,
        hp,
        maxHp,
        shield,
        phase,
        maxPhases: spec.maxPhases,
        phaseTitle: meta.phaseTitle,
        phaseThresholdsBp: spec.phaseThresholdsBp,
        weakness: 1,
        enrageStacks: phase === spec.maxPhases ? 1 : 0,
        effectiveHostility: 15,
        statuses: [{ id: 'vulnerable', label: '易伤', stacks: 1 }],
        isSelectedTarget: sel,
        hasLivingAdds: hasAdds,
        charge: {
          ultimateId: chargeSpec.ultimateId,
          ultimateName: meta.ultimateName,
          element: chargeSpec.element as ElementId,
          remainingTurns: rem,
          interruptLabel: formatInterruptInstruction(
            chargeSpec.interruptKinds,
            chargeSpec.element,
            chargeSpec.interruptMinWeakness,
            hasAdds,
          ),
          targetSummary: formatChargeTargetSummary(chargeSpec.targetRow),
          targetRow: chargeSpec.targetRow,
          pierceShield: chargeSpec.pierceShield,
          ...(options?.estimatedPower !== undefined ? { estimatedPower: options.estimatedPower } : {}),
        },
        intentSummary: null,
      });
    }
  }
  return views;
}

function buildF5WardenBrazierPhase3View(options?: {
  readonly remainingTurns?: 1 | 2;
  readonly shield?: number;
  readonly estimatedPower?: number;
}): BossStageHudView {
  const spec = BOSS_ARCHETYPE_REGISTRY.f5_warden_brazier!;
  const p3 = spec.phaseCharges[3]!;
  const meta = getBossPresentationMeta('f5_warden_brazier', 3, p3.ultimateId, p3.element);
  return {
    archetypeId: 'f5_warden_brazier',
    bossName: meta.bossName,
    bossTitle: meta.bossTitle,
    clan: 'ember',
    element: 'earth',
    hp: 25,
    maxHp: 100,
    shield: options?.shield ?? p3.chargeShieldGain,
    phase: 3,
    maxPhases: 3,
    phaseTitle: meta.phaseTitle, // 终夜融炉
    phaseThresholdsBp: spec.phaseThresholdsBp, // [6500, 3000]
    weakness: 1,
    enrageStacks: 1,
    effectiveHostility: 15,
    statuses: [{ id: 'vulnerable', label: '易伤', stacks: 1 }],
    isSelectedTarget: true,
    hasLivingAdds: false,
    charge: {
      ultimateId: p3.ultimateId,
      ultimateName: meta.ultimateName, // 破晓熔灾
      element: 'earth',
      remainingTurns: options?.remainingTurns ?? 2,
      interruptLabel: formatInterruptInstruction(p3.interruptKinds, 'earth', p3.interruptMinWeakness, false),
      targetSummary: formatChargeTargetSummary(p3.targetRow),
      targetRow: p3.targetRow,
      pierceShield: p3.pierceShield, // true -> 穿盾
      ...(options?.estimatedPower !== undefined ? { estimatedPower: options.estimatedPower } : {}),
    },
    intentSummary: null,
  };
}

function formatMeasureMissSummary(misses: readonly ColdMeasureMiss[]): string {
  return misses
    .slice(0, 12)
    .map((m) => `[${m.font}] "${m.text}"`)
    .join(', ');
}

function formatGlyphMissSummary(misses: readonly ColdGlyphMiss[]): string {
  const uniq = new Set<string>();
  for (const m of misses) {
    uniq.add(`${m.kind}:[${m.font}] "${m.glyph}" (in "${m.text}")`);
    if (uniq.size >= 16) break;
  }
  return [...uniq].join(', ');
}

afterEach(() => {
  releaseBossStageContextCaches();
});

describe('[R121-Play-1] Phase-3 Boss CJK Glyph & Charge-Strip Prewarm', () => {
  it('1. yields 0 cold measureText and 0 cold CJK glyph raster misses on first f5_warden_brazier Phase-3 charge (破晓熔灾 + 穿盾) at 1280px & 1024px', () => {
    const rec = createInstrumentedCanvas();
    prewarmBossStageGraphics(rec.ctx, VIEWPORT.width, VIEWPORT.height);
    expect(rec.saveDepth).toBe(0);
    expect(rec.minSaveDepth).toBe(0);

    rec.resetFrameTelemetry();
    rec.beginColdGlyphTracking();

    const p3Rem2 = buildF5WardenBrazierPhase3View({ remainingTurns: 2 });
    const p3Rem1 = buildF5WardenBrazierPhase3View({ remainingTurns: 1 });
    const p3ZeroShield = buildF5WardenBrazierPhase3View({ remainingTurns: 2, shield: 0 });

    // First live Phase-3 charge frame (R121 seed=20270131 Turn 33 culprit: 破晓熔灾 + 穿盾)
    drawBossHudBar(rec.ctx, p3Rem2, 0.25, false, 1280);
    expect(rec.drawnTexts.some((t) => t.includes('破晓熔灾'))).toBe(true);
    expect(rec.drawnTexts).toContain('穿盾');
    expect(rec.drawnTexts).toContain('终夜融炉');
    expect(
      rec.measureCalls,
      `Cold measureText misses on f5_warden_brazier P3 (1280px): ${formatMeasureMissSummary(rec.measureHistory)}`,
    ).toBe(0);
    expect(
      rec.coldGlyphMisses,
      `Cold glyph raster misses on f5_warden_brazier P3 (1280px): ${formatGlyphMissSummary(rec.coldGlyphMisses)}`,
    ).toEqual([]);

    // Compact laptop viewport (1024px) + final turn release (rem=1) + 0-shield base interrupt label
    drawBossHudBar(rec.ctx, p3Rem2, 0.5, false, 1024);
    drawBossHudBar(rec.ctx, p3Rem1, 0.75, false, 1280);
    drawBossHudBar(rec.ctx, p3Rem1, 1.0, false, 1024);
    drawBossHudBar(rec.ctx, p3ZeroShield, 1.25, false, 1280);

    expect(
      rec.measureCalls,
      `Cold measureText misses across f5_warden_brazier P3 variants: ${formatMeasureMissSummary(rec.measureHistory)}`,
    ).toBe(0);
    expect(
      rec.coldGlyphMisses,
      `Cold glyph raster misses across f5_warden_brazier P3 variants: ${formatGlyphMissSummary(rec.coldGlyphMisses)}`,
    ).toEqual([]);

    // Dynamic estimatedPower (e.g. Turn-33 power=58) still hits 0 cold glyph raster misses across fill & stroke
    const p3WithPower = buildF5WardenBrazierPhase3View({ remainingTurns: 2, estimatedPower: 58 });
    rec.coldGlyphMisses.length = 0;
    drawBossHudBar(rec.ctx, p3WithPower, 1.5, false, 1280);
    drawBossHudBar(rec.ctx, p3WithPower, 1.75, false, 1024);
    expect(
      rec.coldGlyphMisses,
      `Cold glyph raster misses with estimatedPower=58: ${formatGlyphMissSummary(rec.coldGlyphMisses)}`,
    ).toEqual([]);
  });

  it('2. prewarms ALL 5 boss archetypes × Phases 1-3 (HUD bar + charge strip + entrance warning) with 0 cold measureText & 0 cold glyph raster misses', () => {
    const rec = createInstrumentedCanvas();
    prewarmBossStageGraphics(rec.ctx, VIEWPORT.width, VIEWPORT.height);
    rec.resetFrameTelemetry();
    rec.beginColdGlyphTracking();

    const allViews = [
      ...buildAllCanonicalBossPhaseViews({ remainingTurns: 2, isSelectedTarget: true, hasLivingAdds: true }),
      ...buildAllCanonicalBossPhaseViews({ remainingTurns: 1, isSelectedTarget: false, hasLivingAdds: false }),
      ...buildAllCanonicalBossPhaseViews({ remainingTurns: 2, isSelectedTarget: true, hasLivingAdds: true, useZeroShield: true }),
    ];
    expect(allViews).toHaveLength(36); // 12 boss-phase combinations × 3 matrices

    for (let i = 0; i < allViews.length; i += 1) {
      const view = allViews[i]!;
      drawBossHudBar(rec.ctx, view, i * 0.05, false, 1280);
      drawBossHudBar(rec.ctx, view, i * 0.05 + 0.02, false, 1024);
    }
    for (const archId of ALL_FIVE_ARCHETYPES) {
      drawBossEntranceWarning(rec.ctx, archId, 0.25, false, 1280, 720, 1);
    }

    // Verify all 5 bosses & key P1-P3 ultimate/phase strings were actually rendered
    const joined = rec.drawnTexts.join('\n');
    for (const expected of [
      '渊潮凝盾',
      '浊渊唤潮',
      '渊潮覆坛',
      '古窑封土',
      '开窑焚火',
      '窑烬焚坛',
      '赤瘴布阵',
      '焦瘴合围',
      '赤瘴狙阵',
      '焦瘴覆阵',
      '铸铜镇殿',
      '赤炉焚渊',
      '终夜融炉',
      '熔铜镇压',
      '焚渊赤炉',
      '破晓熔灾',
      '赤瘴狙渊',
      '浊潮返噬',
      '终夜归瘴',
      '双瘴狙渊',
      '冥渊覆潮',
      '破晓毒渊',
      '穿盾',
      '后排狙击',
    ]) {
      expect(joined, `Expected boss HUD/charge text "${expected}" to be rendered`).toContain(expected);
    }

    expect(
      rec.measureCalls,
      `Cold measureText misses across 5 bosses × Phases 1-3: ${formatMeasureMissSummary(rec.measureHistory)}`,
    ).toBe(0);
    expect(
      rec.coldGlyphMisses,
      `Cold glyph raster misses across 5 bosses × Phases 1-3: ${formatGlyphMissSummary(rec.coldGlyphMisses)}`,
    ).toEqual([]);
  });

  it('3. production sequence (6 slices on detached wCtx + prewarmBossStageMetrics on live stageCtx) incurs 0 pixel draws during metrics warmup, 0 cold measureText misses across all 5 bosses × P1-P3 HUD bars at 1280/1024px, and 0 cold Skia glyph misses across HUD + ceremonies', () => {
    // Shared Skia process-global glyph strike cache across detached warmup wCtx -> live stageCtx
    const skiaFillCache = new Set<string>();
    const skiaStrokeCache = new Set<string>();
    const warmCtx = createInstrumentedCanvas(skiaFillCache, skiaStrokeCache);

    expect(BOSS_STAGE_PREWARM_SLICE_COUNT).toBe(6);
    for (let s = 0; s < BOSS_STAGE_PREWARM_SLICE_COUNT; s += 1) {
      prewarmBossStageGraphics(warmCtx.ctx, VIEWPORT.width, VIEWPORT.height, s);
      expect(warmCtx.saveDepth).toBe(0);
    }

    // Separate live stageCtx (simulating ExploreScene main canvas on Floor 5 Turn 33)
    const stageCtx = createInstrumentedCanvas(skiaFillCache, skiaStrokeCache);
    stageCtx.ctx.font = '700 15px custom-stage-font';
    prewarmBossStageMetrics(stageCtx.ctx);
    expect(stageCtx.saveDepth).toBe(0);
    expect(stageCtx.minSaveDepth).toBe(0);
    expect(stageCtx.ctx.font, 'prewarmBossStageMetrics must restore caller ctx.font').toBe(
      '700 15px custom-stage-font',
    );
    expect(
      stageCtx.pixelDrawCalls,
      'prewarmBossStageMetrics must perform ZERO pixel draws on live stageCtx',
    ).toBe(0);
    expect(stageCtx.drawnTexts).toEqual([]);
    expect(
      stageCtx.measureCalls,
      'prewarmBossStageMetrics must warm WIDTH_CACHE cleanly within MAX_TEXT_WIDTH_CACHE (<= 256)',
    ).toBeGreaterThan(0);
    expect(stageCtx.measureCalls).toBeLessThanOrEqual(200);

    stageCtx.resetMeasureCounter();
    stageCtx.beginColdGlyphTracking();

    const canonicalMatrixViews = [
      ...buildAllCanonicalBossPhaseViews({ remainingTurns: 2, isSelectedTarget: true, hasLivingAdds: true }),
      ...buildAllCanonicalBossPhaseViews({ remainingTurns: 1, isSelectedTarget: false, hasLivingAdds: false }),
      ...buildAllCanonicalBossPhaseViews({
        remainingTurns: 2,
        isSelectedTarget: true,
        hasLivingAdds: true,
        useZeroShield: true,
      }),
    ];
    expect(canonicalMatrixViews).toHaveLength(36);
    for (let i = 0; i < canonicalMatrixViews.length; i += 1) {
      drawBossHudBar(stageCtx.ctx, canonicalMatrixViews[i]!, i * 0.05, false, 1280);
      drawBossHudBar(stageCtx.ctx, canonicalMatrixViews[i]!, i * 0.05 + 0.02, false, 1024);
    }
    for (const archId of ALL_FIVE_ARCHETYPES) {
      drawBossEntranceWarning(stageCtx.ctx, archId, 0.25, false, 1280, 720, 1);
    }
    expect(
      stageCtx.measureCalls,
      `Cold measureText misses on live stageCtx after 6-slice + prewarmBossStageMetrics: ${formatMeasureMissSummary(stageCtx.measureHistory)}`,
    ).toBe(0);

    const viewsWithPower = buildAllCanonicalBossPhaseViews({
      remainingTurns: 2,
      isSelectedTarget: true,
      hasLivingAdds: true,
      estimatedPower: 52,
    });
    for (let i = 0; i < viewsWithPower.length; i += 1) {
      drawBossHudBar(stageCtx.ctx, viewsWithPower[i]!, i * 0.1, false, 1280);
      drawBossHudBar(stageCtx.ctx, viewsWithPower[i]!, i * 0.1 + 0.05, false, 1024);
    }

    // Also render f5_warden_brazier Phase-3 transition + element shift + charge interrupt + unleash + defeat ceremonies
    const dir = new BossStageDirector({ reducedMotion: false });
    dir.beginStep();
    dir.triggerPhaseChange({
      fromPhase: 2,
      toPhase: 3,
      phaseTitle: BOSS_PRESENTATION_CATALOG.f5_warden_brazier.phaseTitles[3]!,
      detailTag: '护盾 +36 · 速度 +2',
      bossPos: BATTLE_STAGE_SLOTS.foeFront,
      viewportWidth: 1280,
      viewportHeight: 720,
      seed: 33,
    });
    dir.triggerElementShift({
      fromElement: 'fire',
      toElement: 'earth',
      bossPos: BATTLE_STAGE_SLOTS.foeFront,
      seed: 33,
    });
    dir.triggerChargeInterrupt({
      ultimateName: '破晓熔灾',
      selfDamage: 14,
      vulnerableApplied: 2,
      bossPos: BATTLE_STAGE_SLOTS.foeFront,
      seed: 33,
    });
    dir.triggerUltimateUnleashed({
      archetypeId: 'f5_warden_brazier',
      ultimateId: 'brazier_cataclysm',
      phase: 3,
      element: 'earth',
      totalDamage: 64,
      targetsHit: 3,
      targetRow: 'all',
    });
    dir.update(120);
    dir.drawOverlay(stageCtx.ctx, 1280, 720);

    dir.beginStep();
    dir.triggerBossDefeated({
      isFinalBoss: true,
      archetypeId: 'f5_warden_brazier',
      maxPhases: 3,
      outcome: 'slain',
      bossName: BOSS_PRESENTATION_CATALOG.f5_warden_brazier.bossTitle,
      rewardSummary: '全队回血 +24 · 获赠遗物',
      viewportWidth: 1280,
      viewportHeight: 720,
    });
    dir.update(120);
    dir.drawOverlay(stageCtx.ctx, 1280, 720);

    expect(
      stageCtx.coldGlyphMisses,
      `Cold Skia glyph misses on stageCtx after 6-slice warmup: ${formatGlyphMissSummary(stageCtx.coldGlyphMisses)}`,
    ).toEqual([]);
  });

  it('4. prewarmBossStageGraphics is fast (<= 5ms), idempotent (0 repeat measureText/draw calls), recovers cleanly after releaseBossStageContextCaches, preserves visual parity, and passes hygiene / chunk-DAG checks', () => {
    const rec = createInstrumentedCanvas();

    // First call warms caches cleanly
    prewarmBossStageGraphics(rec.ctx, VIEWPORT.width, VIEWPORT.height);
    expect(rec.saveDepth).toBe(0);

    // Cold full prewarm on a fresh lightweight context (post-JIT, without per-char test spy overhead) stays <= 5ms
    const noop = (): void => {};
    const fastCtx = {
      fillStyle: PALETTE.inkDeep,
      strokeStyle: PALETTE.inkDeep,
      font: '600 12px sans-serif',
      textAlign: 'left',
      textBaseline: 'middle',
      lineWidth: 1,
      lineJoin: 'miter',
      lineCap: 'butt',
      miterLimit: 10,
      globalAlpha: 1,
      save: noop,
      restore: noop,
      setLineDash: noop,
      translate: noop,
      scale: noop,
      rotate: noop,
      beginPath: noop,
      closePath: noop,
      moveTo: noop,
      lineTo: noop,
      arc: noop,
      ellipse: noop,
      rect: noop,
      clip: noop,
      fill: noop,
      stroke: noop,
      fillRect: noop,
      strokeRect: noop,
      strokeText: noop,
      fillText: noop,
      measureText: (text: string): { width: number } => ({ width: text.length * 10 }),
    } as unknown as CanvasRenderingContext2D;
    const tFresh = performance.now();
    prewarmBossStageGraphics(fastCtx, VIEWPORT.width, VIEWPORT.height);
    const freshPrewarmMs = performance.now() - tFresh;
    expect(freshPrewarmMs).toBeLessThanOrEqual(5);

    // Repeat call on same ctx must be an O(1) idempotent no-op with 0 measureText / 0 draw calls & <= 1ms
    rec.resetFrameTelemetry();
    rec.beginColdGlyphTracking();
    const tRepeat = performance.now();
    prewarmBossStageGraphics(rec.ctx, VIEWPORT.width, VIEWPORT.height);
    const repeatMs = performance.now() - tRepeat;

    expect(rec.saveDepth).toBe(0);
    expect(
      rec.measureCalls,
      `Repeat prewarmBossStageGraphics should incur 0 measureText misses: ${formatMeasureMissSummary(rec.measureHistory)}`,
    ).toBe(0);
    expect(rec.drawnTexts).toEqual([]);
    expect(rec.coldGlyphMisses).toEqual([]);
    expect(repeatMs).toBeLessThanOrEqual(1);

    // contextrestored recovery: releaseBossStageContextCaches(ctx) allows clean re-prewarm
    releaseBossStageContextCaches(rec.ctx);
    rec.resetFrameTelemetry();
    rec.trackingColdGlyphs = false;
    prewarmBossStageGraphics(rec.ctx, VIEWPORT.width, VIEWPORT.height);
    expect(rec.drawnTexts.length).toBeGreaterThan(0);
    rec.resetFrameTelemetry();
    const p3View = buildF5WardenBrazierPhase3View({ remainingTurns: 2 });
    drawBossHudBar(rec.ctx, p3View, 0.25, false, 1280);
    expect(rec.measureCalls).toBe(0);

    // Visual parity: identical rendered text output between cold ctx and prewarmed ctx
    const coldCtx = createInstrumentedCanvas();
    drawBossHudBar(coldCtx.ctx, p3View, 0.25, false, 1280);
    expect(rec.drawnTexts).toEqual(coldCtx.drawnTexts);

    // Source hygiene & strict Vite chunk-DAG boundary on src/render/bossStage.ts
    const src = fs.readFileSync(path.resolve(process.cwd(), 'src/render/bossStage.ts'), 'utf8');
    const codeOnly = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
    expect(findForbiddenTerm(src)).toBeNull();
    expect(codeOnly).not.toMatch(/:\s*any\b|\bas\s+any\b|<any>|@ts-ignore|eslint-disable|Math\.random/);
    expect(codeOnly).not.toMatch(/#(?:000000|ffffff)\b/i);
    expect(src).not.toContain('★');
    expect(src).not.toContain('掉血');
    // render-fx must never pull in ui-core / ui-modals / game-data / scenes
    expect(codeOnly).not.toMatch(/from\s+['"]\.\.\/(?:ui|data|scenes)\//);
  });

  it('5. [Audit eea5faaf] preserves ctx.font, keeps slice 0 & slice 5 lightweight, warms weakness>=2 (期/即) glyphs, and survives boundary/failure/sibling-ctx inputs', () => {
    // 5a. [P1-1] ctx.font invariance across unsliced & slice 0 prewarm
    const fontRec = createInstrumentedCanvas();
    fontRec.ctx.font = '700 16px custom-caller-font';
    prewarmBossStageGraphics(fontRec.ctx, VIEWPORT.width, VIEWPORT.height);
    expect(fontRec.ctx.font, 'Unsliced prewarm must restore caller ctx.font').toBe(
      '700 16px custom-caller-font',
    );
    expect(fontRec.saveDepth).toBe(0);

    const slice0FontRec = createInstrumentedCanvas();
    slice0FontRec.ctx.font = '700 16px custom-caller-font';
    prewarmBossStageGraphics(slice0FontRec.ctx, VIEWPORT.width, VIEWPORT.height, 0);
    expect(slice0FontRec.ctx.font, 'Slice 0 prewarm must restore caller ctx.font').toBe(
      '700 16px custom-caller-font',
    );
    expect(slice0FontRec.saveDepth).toBe(0);

    // 5b. [P1-2] Micro-slice 0 must stay lightweight (no discarded 140-measure bulk pass in boot Stage 21),
    //     and slice 5 must not bundle 3 full CJK font rows (~619 fill chars) into one boot tick
    expect(
      slice0FontRec.measureCalls,
      `Slice 0 measureCalls (${slice0FontRec.measureCalls}) must stay lightweight (<= 45)`,
    ).toBeLessThanOrEqual(45);
    expect(
      slice0FontRec.drawnTexts.length,
      `Slice 0 fillText count (${slice0FontRec.drawnTexts.length}) must stay lightweight (<= 60)`,
    ).toBeLessThanOrEqual(60);

    const slice5Rec = createInstrumentedCanvas();
    prewarmBossStageGraphics(slice5Rec.ctx, VIEWPORT.width, VIEWPORT.height, 5);
    const slice5FillChars = slice5Rec.drawnTexts.reduce((sum, t) => sum + t.length, 0);
    expect(
      slice5FillChars,
      `Slice 5 fill chars (${slice5FillChars}) must not pack 3 full CJK font rows (<= 520)`,
    ).toBeLessThanOrEqual(520);

    // 5c. [P2-1] weakness >= 2 interrupt copy ('蓄力期再施弱即破(已有2层)' & compacted '再施弱即破(已有2层)')
    //     must incur 0 cold CJK glyph misses after 6-slice warmup (covers '期' and '即')
    const skiaFill = new Set<string>();
    const skiaStroke = new Set<string>();
    const warmW = createInstrumentedCanvas(skiaFill, skiaStroke);
    for (let s = 0; s < BOSS_STAGE_PREWARM_SLICE_COUNT; s += 1) {
      prewarmBossStageGraphics(warmW.ctx, VIEWPORT.width, VIEWPORT.height, s);
    }
    const stageWeak = createInstrumentedCanvas(skiaFill, skiaStroke);
    stageWeak.beginColdGlyphTracking();
    const kilnP2WeakView: BossStageHudView = {
      ...buildAllCanonicalBossPhaseViews({ remainingTurns: 2 }).find(
        (v) => v.archetypeId === 'f3_kiln' && v.phase === 2,
      )!,
      weakness: 2,
      charge: {
        ...buildAllCanonicalBossPhaseViews({ remainingTurns: 2 }).find(
          (v) => v.archetypeId === 'f3_kiln' && v.phase === 2,
        )!.charge!,
        interruptLabel: '蓄力期再施弱即破(已有2层)',
      },
    };
    drawBossHudBar(stageWeak.ctx, kilnP2WeakView, 0.2, false, 1280);
    drawBossHudBar(stageWeak.ctx, kilnP2WeakView, 0.4, false, 1024);
    expect(
      stageWeak.coldGlyphMisses,
      `Cold glyph misses on weakness>=2 interrupt copy: ${formatGlyphMissSummary(stageWeak.coldGlyphMisses)}`,
    ).toEqual([]);

    // 5d. [P2-2] Boundary guards: sub-1px width/height must NOT poison PREWARMED_CTX;
    //     invalid/out-of-range slices must NOT wipe an already-warmed live ctx cache!
    const subPxRec = createInstrumentedCanvas();
    prewarmBossStageGraphics(subPxRec.ctx, 0.5, 720);
    prewarmBossStageGraphics(subPxRec.ctx, 1280, 0.5);
    prewarmBossStageGraphics(subPxRec.ctx, 0, 720);
    prewarmBossStageGraphics(subPxRec.ctx, -10, 720);
    prewarmBossStageGraphics(subPxRec.ctx, Number.NaN, 720);
    expect(subPxRec.drawnTexts).toEqual([]);
    // Subsequent valid call on same ctx MUST still warm normally (not poisoned!)
    prewarmBossStageGraphics(subPxRec.ctx, VIEWPORT.width, VIEWPORT.height);
    expect(subPxRec.measureCalls).toBeGreaterThan(0);

    // Invalid slices on an already-warmed ctx must NOT evict WIDTH_CACHE or PREWARMED_CTX
    subPxRec.resetFrameTelemetry();
    prewarmBossStageGraphics(subPxRec.ctx, VIEWPORT.width, VIEWPORT.height, Number.NaN);
    prewarmBossStageGraphics(subPxRec.ctx, VIEWPORT.width, VIEWPORT.height, -1);
    prewarmBossStageGraphics(
      subPxRec.ctx,
      VIEWPORT.width,
      VIEWPORT.height,
      BOSS_STAGE_PREWARM_SLICE_COUNT,
    );
    prewarmBossStageGraphics(subPxRec.ctx, VIEWPORT.width, VIEWPORT.height, Number.POSITIVE_INFINITY);
    drawBossHudBar(subPxRec.ctx, buildF5WardenBrazierPhase3View({ remainingTurns: 2 }), 0.25, false, 1280);
    expect(
      subPxRec.measureCalls,
      'Invalid slice values must NOT wipe WIDTH_CACHE on an already-warmed live ctx',
    ).toBe(0);

    // 5e. [P2-3] Failure safety & sibling-context isolation
    expect(() =>
      prewarmBossStageGraphics(null as unknown as CanvasRenderingContext2D, 1280, 720),
    ).not.toThrow();
    expect(() =>
      prewarmBossStageGraphics({} as unknown as CanvasRenderingContext2D, 1280, 720),
    ).not.toThrow();
    const hostileCtx = {
      ...createInstrumentedCanvas().ctx,
      measureText(): never {
        throw new Error('hostile measureText');
      },
    };
    Object.defineProperty(hostileCtx, 'font', {
      get: () => '600 12px sans-serif',
      set: () => {
        throw new Error('read-only font');
      },
    });
    expect(() =>
      prewarmBossStageGraphics(hostileCtx as unknown as CanvasRenderingContext2D, 1280, 720),
    ).not.toThrow();

    const sib1 = createInstrumentedCanvas();
    const sib2 = createInstrumentedCanvas();
    prewarmBossStageGraphics(sib1.ctx, VIEWPORT.width, VIEWPORT.height);
    prewarmBossStageGraphics(sib2.ctx, VIEWPORT.width, VIEWPORT.height);
    releaseBossStageContextCaches(sib1.ctx);
    sib2.resetFrameTelemetry();
    drawBossHudBar(sib2.ctx, buildF5WardenBrazierPhase3View({ remainingTurns: 2 }), 0.25, false, 1280);
    expect(sib2.measureCalls, 'Releasing sib1 cache must preserve sib2 WIDTH_CACHE').toBe(0);
  });

  it('6. [Audit a347843b #3] prewarmBossStageMetrics is fast (<= 5ms), idempotent, recovers cleanly after releaseBossStageContextCaches, survives hostile/minimal mocks, and is wired in ExploreScene deferred warmup & flushPendingPrewarmForBattle', () => {
    const rec = createInstrumentedCanvas();
    const tFirst = performance.now();
    prewarmBossStageMetrics(rec.ctx);
    const firstMs = performance.now() - tFirst;
    expect(rec.saveDepth).toBe(0);
    expect(rec.minSaveDepth).toBe(0);
    expect(rec.pixelDrawCalls).toBe(0);
    expect(rec.measureCalls).toBeGreaterThan(0);

    // Cold timing on a fresh lightweight metrics-only context stays <= 5ms
    const noop = (): void => {};
    const fastMetricsCtx = {
      font: '600 12px sans-serif',
      save: noop,
      restore: noop,
      measureText: (text: string): { width: number } => ({ width: text.length * 10 }),
    } as unknown as CanvasRenderingContext2D;
    const tFast = performance.now();
    prewarmBossStageMetrics(fastMetricsCtx);
    const fastMs = performance.now() - tFast;
    expect(fastMs).toBeLessThanOrEqual(5);
    expect(firstMs).toBeLessThanOrEqual(50);

    // Idempotency: 2nd call incurs 0 measureText calls & 0 pixel draws
    rec.resetFrameTelemetry();
    const tRepeat = performance.now();
    prewarmBossStageMetrics(rec.ctx);
    const repeatMs = performance.now() - tRepeat;
    expect(rec.saveDepth).toBe(0);
    expect(rec.measureCalls).toBe(0);
    expect(rec.pixelDrawCalls).toBe(0);
    expect(repeatMs).toBeLessThanOrEqual(1);

    // Recovery after releaseBossStageContextCaches(ctx) (contextrestored) while preserving sibling ctx
    const sibling = createInstrumentedCanvas();
    prewarmBossStageMetrics(sibling.ctx);
    releaseBossStageContextCaches(rec.ctx);
    rec.resetFrameTelemetry();
    prewarmBossStageMetrics(rec.ctx);
    expect(rec.measureCalls).toBeGreaterThan(0);
    expect(rec.pixelDrawCalls).toBe(0);

    rec.resetMeasureCounter();
    sibling.resetMeasureCounter();
    const p3View = buildF5WardenBrazierPhase3View({ remainingTurns: 2 });
    drawBossHudBar(rec.ctx, p3View, 0.25, false, 1280);
    drawBossHudBar(sibling.ctx, p3View, 0.25, false, 1280);
    expect(rec.measureCalls).toBe(0);
    expect(sibling.measureCalls).toBe(0);

    // Global reset releaseBossStageContextCaches() also clears METRICS_PREWARMED_CTX
    releaseBossStageContextCaches();
    sibling.resetFrameTelemetry();
    prewarmBossStageMetrics(sibling.ctx);
    expect(sibling.measureCalls).toBeGreaterThan(0);

    // Minimal & hostile mock safety (no throws, no METRICS_PREWARMED_CTX poisoning)
    expect(() =>
      prewarmBossStageMetrics(null as unknown as CanvasRenderingContext2D),
    ).not.toThrow();
    expect(() =>
      prewarmBossStageMetrics(undefined as unknown as CanvasRenderingContext2D),
    ).not.toThrow();
    expect(() =>
      prewarmBossStageMetrics({} as unknown as CanvasRenderingContext2D),
    ).not.toThrow();
    expect(() =>
      prewarmBossStageMetrics({ save: noop, restore: noop } as unknown as CanvasRenderingContext2D),
    ).not.toThrow();
    expect(() =>
      prewarmBossStageMetrics({ measureText: () => ({ width: 10 }) } as unknown as CanvasRenderingContext2D),
    ).not.toThrow();

    let transientThrow = true;
    let flakyMeasureCalls = 0;
    const flakyCtx = {
      font: '600 12px sans-serif',
      save: noop,
      restore: noop,
      measureText(text: string): { width: number } {
        flakyMeasureCalls += 1;
        if (transientThrow) throw new Error('transient measureText failure');
        return { width: text.length * 10 };
      },
    } as unknown as CanvasRenderingContext2D;
    expect(() => prewarmBossStageMetrics(flakyCtx)).not.toThrow();
    transientThrow = false;
    flakyMeasureCalls = 0;
    prewarmBossStageMetrics(flakyCtx);
    expect(
      flakyMeasureCalls,
      'Transient measureText failure must not poison METRICS_PREWARMED_CTX before recovery',
    ).toBeGreaterThan(0);
    flakyMeasureCalls = 0;
    prewarmBossStageMetrics(flakyCtx);
    expect(flakyMeasureCalls, 'Recovered flakyCtx must be idempotent on repeat call').toBe(0);

    const readOnlyFontMetricsCtx = {
      save: noop,
      restore: noop,
      measureText: (text: string): { width: number } => ({ width: text.length * 10 }),
    };
    Object.defineProperty(readOnlyFontMetricsCtx, 'font', {
      get: () => '600 12px sans-serif',
      set: () => {
        throw new Error('read-only font');
      },
    });
    expect(() =>
      prewarmBossStageMetrics(readOnlyFontMetricsCtx as unknown as CanvasRenderingContext2D),
    ).not.toThrow();

    const throwingSaveCtx = {
      font: '600 12px sans-serif',
      save(): never {
        throw new Error('save failed');
      },
      restore: noop,
      measureText: (text: string): { width: number } => ({ width: text.length * 10 }),
    } as unknown as CanvasRenderingContext2D;
    expect(() => prewarmBossStageMetrics(throwingSaveCtx)).not.toThrow();

    // Unsliced prewarmBossStageGraphics(ctx) also marks METRICS_PREWARMED_CTX so follow-up prewarmBossStageMetrics is a 0-measure no-op
    const unslicedRec = createInstrumentedCanvas();
    prewarmBossStageGraphics(unslicedRec.ctx, VIEWPORT.width, VIEWPORT.height);
    unslicedRec.resetFrameTelemetry();
    prewarmBossStageMetrics(unslicedRec.ctx);
    expect(unslicedRec.measureCalls).toBe(0);
    expect(unslicedRec.pixelDrawCalls).toBe(0);

    // Production wiring in ExploreScene.ts: deferred warmup stage 26 & flushPendingPrewarmForBattle
    const sceneSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/scenes/ExploreScene.ts'), 'utf8');
    expect(sceneSrc).toMatch(/import\s*\{[\s\S]*?\bprewarmBossStageMetrics\b[\s\S]*?\}\s*from\s*'\.\.\/render\/bossStage'/);
    const flushMatch = sceneSrc.match(
      /private flushPendingPrewarmForBattle\(state: RunState\): void \{[\s\S]*?\n  \}/,
    );
    expect(flushMatch, 'flushPendingPrewarmForBattle method must exist in ExploreScene.ts').not.toBeNull();
    expect(flushMatch![0]).toMatch(/state\.battle\.isBoss === true[\s\S]*?prewarmBossStageMetrics\(this\.stageCtx\)/);
    const warmupMatch = sceneSrc.match(
      /prewarmBossStageGraphics\(wCtx, VIEWPORT\.width, VIEWPORT\.height, stage - 21\);[\s\S]*?if \(stage >= GPU_WARMUP_TOTAL_STAGES\)/,
    );
    expect(warmupMatch, 'deferred warmup stage 21..26 block must exist in ExploreScene.ts').not.toBeNull();
    expect(warmupMatch![0]).toMatch(/stage === 26 && this\.stageCtx != null[\s\S]*?prewarmBossStageMetrics\(this\.stageCtx\)/);
  });
});
