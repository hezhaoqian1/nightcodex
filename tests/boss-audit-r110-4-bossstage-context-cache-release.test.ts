import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { findForbiddenTerm } from '../src/data/index';
import {
  drawBossHudBar,
  prewarmBossStageGraphics,
  releaseBossStageContextCaches,
  type BossStageHudView,
} from '../src/render/bossStage';

interface SpyCanvas2D {
  readonly ctx: CanvasRenderingContext2D;
  charWidthPx: number;
  measureTextCalls: number;
  readonly measuredTexts: string[];
  readonly fillTexts: string[];
  resetFrameTexts(): void;
}

function createSpyCanvas2D(initialCharWidthPx = 20): SpyCanvas2D {
  let font = '600 12px sans-serif';
  let globalAlpha = 1;
  const noop = (): void => {};

  const spy: SpyCanvas2D = {
    ctx: null as unknown as CanvasRenderingContext2D,
    charWidthPx: initialCharWidthPx,
    measureTextCalls: 0,
    measuredTexts: [],
    fillTexts: [],
    resetFrameTexts() {
      this.fillTexts.length = 0;
    },
  };

  const raw: Record<string, unknown> = {
    fillStyle: '#0E1422',
    strokeStyle: '#0E1422',
    textAlign: 'left',
    textBaseline: 'middle',
    lineWidth: 1,
    lineJoin: 'miter',
    lineCap: 'butt',
    miterLimit: 10,
    get font(): string {
      return font;
    },
    set font(value: string) {
      font = value;
    },
    get globalAlpha(): number {
      return globalAlpha;
    },
    set globalAlpha(value: number) {
      globalAlpha = value;
    },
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
    fillText(text: string): void {
      spy.fillTexts.push(text);
    },
    measureText(text: string): { width: number } {
      spy.measureTextCalls += 1;
      spy.measuredTexts.push(text);
      return { width: text.length * spy.charWidthPx };
    },
  };

  (spy as { ctx: CanvasRenderingContext2D }).ctx = raw as unknown as CanvasRenderingContext2D;
  return spy;
}

/**
 * Compact viewport (`520px` -> `sw = 280`, `maxPillW = 126`, `availW = 102`) with a long
 * interrupt label (always clamped to `maxPillW`) so `availW` stays constant across font
 * metric changes while `chgShortL` (`⚠ 本回合释放·主战52伤`, 13 chars) exercises BOTH
 * `WIDTH_CACHE` and `TRUNC_CACHE` at `charWidthPx = 20` and `charWidthPx = 12`.
 */
const COMPACT_TRUNCATION_VIEWPORT_W = 520;

function makeTruncatingBossHudView(): BossStageHudView {
  return {
    archetypeId: 'f5_abyss_fume',
    bossName: '瘴蚀兽',
    bossTitle: '双瘴渊主 · 瘴蚀兽',
    clan: 'corrode',
    element: 'wood',
    hp: 42,
    maxHp: 120,
    shield: 30,
    phase: 2,
    maxPhases: 3,
    phaseTitle: '浊潮返噬',
    phaseThresholdsBp: [7000, 4500],
    weakness: 1,
    enrageStacks: 1,
    effectiveHostility: 25,
    statuses: [{ id: 'vulnerable', label: '易伤', stacks: 1 }],
    isSelectedTarget: true,
    charge: {
      ultimateId: 'abyss_fume_cataclysm',
      ultimateName: '破晓毒渊灭世绝境终末灾变',
      element: 'wood',
      remainingTurns: 1,
      interruptLabel: '打断：持续击破双层古渊寒甲护盾并压制核心',
      targetSummary: '',
      estimatedPower: 52,
      pierceShield: false,
      targetRow: 'all',
    },
    intentSummary: null,
  };
}

function findDrawnTruncatedChargeText(fillTexts: readonly string[]): string | undefined {
  return fillTexts.find((t) => t.startsWith('⚠') && t.endsWith('…'));
}

afterEach(() => {
  releaseBossStageContextCaches();
});

describe('@mon-core [R110-4][P2] releaseBossStageContextCaches per-context & global eviction', () => {
  it('populates WIDTH_CACHE & TRUNC_CACHE (steady-state 0 measureText), evicts only target ctx on release, preserves sibling ctx, and supports null/undefined global reset', () => {
    const view = makeTruncatingBossHudView();

    const spyA = createSpyCanvas2D(20);
    const spyB = createSpyCanvas2D(20);

    // 1. Cold draw populates both WIDTH_CACHE and TRUNC_CACHE on ctxA and ctxB
    drawBossHudBar(spyA.ctx, view, 0.25, false, COMPACT_TRUNCATION_VIEWPORT_W);
    drawBossHudBar(spyB.ctx, view, 0.25, false, COMPACT_TRUNCATION_VIEWPORT_W);

    const aWarmMeasures = spyA.measureTextCalls;
    const bWarmMeasures = spyB.measureTextCalls;
    expect(aWarmMeasures).toBeGreaterThan(0);
    expect(bWarmMeasures).toBeGreaterThan(0);

    const aInitialTrunc = findDrawnTruncatedChargeText(spyA.fillTexts);
    const bInitialTrunc = findDrawnTruncatedChargeText(spyB.fillTexts);
    expect(aInitialTrunc).toBe('⚠ 本回…');
    expect(bInitialTrunc).toBe('⚠ 本回…');

    // 2. Steady-state repeat draws hit WIDTH_CACHE & TRUNC_CACHE -> 0 new measureText calls
    spyA.resetFrameTexts();
    spyB.resetFrameTexts();
    drawBossHudBar(spyA.ctx, view, 0.5, false, COMPACT_TRUNCATION_VIEWPORT_W);
    drawBossHudBar(spyB.ctx, view, 0.5, false, COMPACT_TRUNCATION_VIEWPORT_W);
    expect(spyA.measureTextCalls).toBe(aWarmMeasures);
    expect(spyB.measureTextCalls).toBe(bWarmMeasures);
    expect(findDrawnTruncatedChargeText(spyA.fillTexts)).toBe('⚠ 本回…');
    expect(findDrawnTruncatedChargeText(spyB.fillTexts)).toBe('⚠ 本回…');

    // 3. Simulate context loss/restore on ctxA with changed glyph metrics (20px -> 12px/char).
    // Before release, stale WIDTH_CACHE & TRUNC_CACHE still serve old metrics without re-measuring.
    spyA.charWidthPx = 12;
    spyB.charWidthPx = 12;
    spyA.resetFrameTexts();
    drawBossHudBar(spyA.ctx, view, 0.75, false, COMPACT_TRUNCATION_VIEWPORT_W);
    expect(spyA.measureTextCalls).toBe(aWarmMeasures);
    expect(findDrawnTruncatedChargeText(spyA.fillTexts)).toBe('⚠ 本回…');

    // 4. Per-context release evicts ONLY ctxA (both WIDTH_CACHE and TRUNC_CACHE); ctxB stays cached!
    releaseBossStageContextCaches(spyA.ctx);

    spyA.resetFrameTexts();
    spyB.resetFrameTexts();
    drawBossHudBar(spyA.ctx, view, 1.0, false, COMPACT_TRUNCATION_VIEWPORT_W);
    drawBossHudBar(spyB.ctx, view, 1.0, false, COMPACT_TRUNCATION_VIEWPORT_W);

    // ctxA re-measured cleanly and TRUNC_CACHE recomputed longer prefix for 12px glyphs
    expect(spyA.measureTextCalls).toBeGreaterThan(aWarmMeasures);
    const aAfterReleaseTrunc = findDrawnTruncatedChargeText(spyA.fillTexts);
    expect(aAfterReleaseTrunc).toBe('⚠ 本回合释放…');
    expect((aAfterReleaseTrunc ?? '').length).toBeGreaterThan((aInitialTrunc ?? '').length);

    // ctxB suffered ZERO cross-context cache thrash (0 new measureText + stale 20px truncation retained)
    expect(spyB.measureTextCalls).toBe(bWarmMeasures);
    expect(findDrawnTruncatedChargeText(spyB.fillTexts)).toBe('⚠ 本回…');

    // Steady-state restored immediately on ctxA after re-warm (R69-B7J zero measureText per frame)
    const aRewarmedMeasures = spyA.measureTextCalls;
    spyA.resetFrameTexts();
    drawBossHudBar(spyA.ctx, view, 1.25, false, COMPACT_TRUNCATION_VIEWPORT_W);
    expect(spyA.measureTextCalls).toBe(aRewarmedMeasures);
    expect(findDrawnTruncatedChargeText(spyA.fillTexts)).toBe('⚠ 本回合释放…');

    // 5. Global reset via no-arg (`undefined`) evicts ctxB as well
    releaseBossStageContextCaches();
    spyB.resetFrameTexts();
    drawBossHudBar(spyB.ctx, view, 1.5, false, COMPACT_TRUNCATION_VIEWPORT_W);
    expect(spyB.measureTextCalls).toBeGreaterThan(bWarmMeasures);
    expect(findDrawnTruncatedChargeText(spyB.fillTexts)).toBe('⚠ 本回合释放…');

    // 6. Global reset via `null` also evicts all contexts
    const bAfterUndefinedMeasures = spyB.measureTextCalls;
    spyB.charWidthPx = 20;
    releaseBossStageContextCaches(null);
    spyB.resetFrameTexts();
    drawBossHudBar(spyB.ctx, view, 1.75, false, COMPACT_TRUNCATION_VIEWPORT_W);
    expect(spyB.measureTextCalls).toBeGreaterThan(bAfterUndefinedMeasures);
    expect(findDrawnTruncatedChargeText(spyB.fillTexts)).toBe('⚠ 本回…');
  });

  it('is a safe, idempotent no-op on null, undefined, primitives, revoked proxies, and repeated calls', () => {
    const view = makeTruncatingBossHudView();
    const spy = createSpyCanvas2D(20);

    drawBossHudBar(spy.ctx, view, 0.25, false, COMPACT_TRUNCATION_VIEWPORT_W);
    const warmMeasures = spy.measureTextCalls;
    expect(warmMeasures).toBeGreaterThan(0);

    // Primitives must be safe no-ops and MUST NOT wipe live ctx caches
    expect(() =>
      releaseBossStageContextCaches(42 as unknown as CanvasRenderingContext2D),
    ).not.toThrow();
    expect(() =>
      releaseBossStageContextCaches('bad-ctx' as unknown as CanvasRenderingContext2D),
    ).not.toThrow();
    expect(() =>
      releaseBossStageContextCaches(true as unknown as CanvasRenderingContext2D),
    ).not.toThrow();
    expect(() =>
      releaseBossStageContextCaches(Symbol('bad') as unknown as CanvasRenderingContext2D),
    ).not.toThrow();

    drawBossHudBar(spy.ctx, view, 0.5, false, COMPACT_TRUNCATION_VIEWPORT_W);
    expect(spy.measureTextCalls).toBe(warmMeasures);

    // Hostile / revoked proxy must never throw
    const revocable = Proxy.revocable({}, {});
    revocable.revoke();
    expect(() =>
      releaseBossStageContextCaches(revocable.proxy as unknown as CanvasRenderingContext2D),
    ).not.toThrow();

    // Repeated per-context and global calls must be idempotent and safe
    expect(() => {
      releaseBossStageContextCaches(spy.ctx);
      releaseBossStageContextCaches(spy.ctx);
      releaseBossStageContextCaches(undefined);
      releaseBossStageContextCaches(undefined);
      releaseBossStageContextCaches(null);
      releaseBossStageContextCaches(null);
    }).not.toThrow();
  });

  it('prewarmBossStageGraphics releases both WIDTH_CACHE and TRUNC_CACHE for its warmup ctx without affecting sibling ctx', () => {
    const view = makeTruncatingBossHudView();
    const warmSpy = createSpyCanvas2D(20);
    const siblingSpy = createSpyCanvas2D(20);

    // Populate siblingSpy first
    drawBossHudBar(siblingSpy.ctx, view, 0.25, false, COMPACT_TRUNCATION_VIEWPORT_W);
    const siblingWarmMeasures = siblingSpy.measureTextCalls;

    // Seed warmSpy with stale truncation & widths, then run prewarmBossStageGraphics (slice 1 does
    // not overwrite TRUNC_CACHE with a different key, so only an explicit TRUNC_CACHE eviction clears it)
    drawBossHudBar(warmSpy.ctx, view, 0.25, false, COMPACT_TRUNCATION_VIEWPORT_W);
    expect(findDrawnTruncatedChargeText(warmSpy.fillTexts)).toBe('⚠ 本回…');
    prewarmBossStageGraphics(warmSpy.ctx, COMPACT_TRUNCATION_VIEWPORT_W, 720, 1);

    // After prewarm finally cleanup, warmSpy must re-measure & recompute truncation for updated metrics
    warmSpy.charWidthPx = 12;
    const warmMeasuresAfterPrewarm = warmSpy.measureTextCalls;
    warmSpy.resetFrameTexts();
    drawBossHudBar(warmSpy.ctx, view, 0.5, false, COMPACT_TRUNCATION_VIEWPORT_W);
    expect(warmSpy.measureTextCalls).toBeGreaterThan(warmMeasuresAfterPrewarm);
    expect(findDrawnTruncatedChargeText(warmSpy.fillTexts)).toBe('⚠ 本回合释放…');

    // Sibling ctx remained completely untouched
    drawBossHudBar(siblingSpy.ctx, view, 0.5, false, COMPACT_TRUNCATION_VIEWPORT_W);
    expect(siblingSpy.measureTextCalls).toBe(siblingWarmMeasures);
  });

  it('upholds R69-B7J & source hygiene redlines in src/render/bossStage.ts (zero shadowBlur, zero any, zero @ts-ignore, zero forbidden terms)', () => {
    const src = fs.readFileSync(path.resolve(process.cwd(), 'src/render/bossStage.ts'), 'utf8');
    expect(src).not.toContain('shadowBlur');
    expect(src).not.toMatch(/:\s*any\b|\bas\s+any\b|<any>|@ts-ignore|eslint-disable/);
    expect(findForbiddenTerm(src)).toBeNull();
  });
});
