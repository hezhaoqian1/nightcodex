/**
 * R20 Red-Team Audit Hardening Regression Suite (RED-first -> GREEN):
 * 1. [P1] src/render/vfx.ts — non-string / null / undefined event.label normalization across
 *    triggerBossIntro, triggerHit, triggerWeaknessAdd, triggerCorrodeTick, triggerEchoDischarge,
 *    triggerEmberRecoil (and extractLabelNumberSum).
 * 2. [P1] src/audio/elementSfx.ts — CombatBurstLimiter.pruneAfter(cutoffSec) semantics for
 *    NaN, +Infinity, -Infinity, and negative finite cutoffs.
 * 3. [P2] src/audio/elementSfx.ts — resolveCombatPriority null/undefined/primitive guard.
 * 4. [P2] src/ui/baseCampView.ts — resolveBaseCampCodexMetrics safeMeta consistency closure.
 * 5. [P2] src/render/tiles.ts — traceCorrodeTideCornerTicks non-degenerate single-arm branching
 *    and drawCorrodeTideOverlay surge ripple pad >= 0.5 boundary guard for tiny tileSize (2.78, 3.57).
 */

import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import {
  CombatBurstLimiter,
  resolveCombatPriority,
  type ElementalCombatSfxParams,
} from '../src/audio/elementSfx';
import { CONTENT_PACK } from '../src/data/content-pack';
import { BATTLE_STAGE_SLOTS, VIEWPORT } from '../src/render/coords';
import { FLOOR_THEMES } from '../src/render/floorThemes';
import { PALETTE } from '../src/render/palette';
import {
  disposeTileCaches,
  drawCorrodeTideOverlay,
  traceCorrodeTideCornerTicks,
  type DungeonRenderCell,
} from '../src/render/tiles';
import { BattleVfxDirector } from '../src/render/vfx';
import { createDefaultMetaProgress, type MetaProgress } from '../src/save/storage';
import {
  buildBaseCampView,
  buildLiveBaseCampView,
  type BaseCampMetaInput,
} from '../src/ui/baseCampView';
import type { BattleEventKind, BattleEventView } from '../src/ui/viewModel';

const WORKTREE_ROOT = path.resolve(__dirname, '..');

// =============================================================================
// Minimal Headless Canvas2D Recorders (palette tokens only, strict typing)
// =============================================================================

interface VfxCanvasRecorder {
  readonly ctx: CanvasRenderingContext2D;
  readonly texts: string[];
  readonly getSaveDepth: () => number;
}

function createVfxCanvasRecorder(): VfxCanvasRecorder {
  const texts: string[] = [];
  let saveDepth = 0;
  const noop = (): void => {};
  const grad = { addColorStop: noop };
  const ctx = {
    font: '16px sans-serif',
    fillStyle: PALETTE.inkDeep,
    strokeStyle: PALETTE.inkDeep,
    lineWidth: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
    miterLimit: 10,
    globalAlpha: 1,
    globalCompositeOperation: 'source-over',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    shadowColor: PALETTE.inkDeep,
    shadowBlur: 0,
    shadowOffsetX: 0,
    shadowOffsetY: 0,
    save(): void {
      saveDepth += 1;
    },
    restore(): void {
      saveDepth -= 1;
    },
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
    fill: noop,
    stroke: noop,
    fillRect: noop,
    strokeRect: noop,
    clearRect: noop,
    translate: noop,
    scale: noop,
    rotate: noop,
    setTransform: noop,
    resetTransform: noop,
    setLineDash: noop,
    drawImage: noop,
    fillText(text: string): void {
      texts.push(String(text));
    },
    strokeText: noop,
    measureText(t: string): { readonly width: number } {
      return { width: String(t).length * 9 };
    },
    createLinearGradient(): CanvasGradient {
      return grad as unknown as CanvasGradient;
    },
    createRadialGradient(): CanvasGradient {
      return grad as unknown as CanvasGradient;
    },
  };
  return {
    ctx: ctx as unknown as CanvasRenderingContext2D,
    texts,
    getSaveDepth: () => saveDepth,
  };
}

interface RecordedStrokeOp {
  readonly style: string;
  readonly lineWidth: number;
  readonly lineCap: CanvasLineCap;
  readonly segments: readonly (readonly [number, number, number, number])[];
}

interface TileCanvasRecorder {
  readonly ctx: CanvasRenderingContext2D;
  readonly strokes: RecordedStrokeOp[];
  readonly getSaveDepth: () => number;
}

function createTileCanvasRecorder(): TileCanvasRecorder {
  const strokes: RecordedStrokeOp[] = [];
  let saveDepth = 0;
  let fillStyle: string = PALETTE.inkDeep;
  let strokeStyle: string = PALETTE.inkDeep;
  let lineWidth = 1;
  let globalAlpha = 1;
  let lineCap: CanvasLineCap = 'butt';
  let lineJoin: CanvasLineJoin = 'miter';
  let curX = 0;
  let curY = 0;
  let pendingSegments: Array<readonly [number, number, number, number]> = [];
  const stack: Array<{
    fillStyle: string;
    strokeStyle: string;
    lineWidth: number;
    globalAlpha: number;
    lineCap: CanvasLineCap;
    lineJoin: CanvasLineJoin;
  }> = [];

  const ctx = {
    get fillStyle(): string {
      return fillStyle;
    },
    set fillStyle(v: string) {
      fillStyle = v;
    },
    get strokeStyle(): string {
      return strokeStyle;
    },
    set strokeStyle(v: string) {
      strokeStyle = v;
    },
    get lineWidth(): number {
      return lineWidth;
    },
    set lineWidth(v: number) {
      lineWidth = v;
    },
    get globalAlpha(): number {
      return globalAlpha;
    },
    set globalAlpha(v: number) {
      globalAlpha = v;
    },
    get lineCap(): CanvasLineCap {
      return lineCap;
    },
    set lineCap(v: CanvasLineCap) {
      lineCap = v;
    },
    get lineJoin(): CanvasLineJoin {
      return lineJoin;
    },
    set lineJoin(v: CanvasLineJoin) {
      lineJoin = v;
    },
    save(): void {
      saveDepth += 1;
      stack.push({ fillStyle, strokeStyle, lineWidth, globalAlpha, lineCap, lineJoin });
    },
    restore(): void {
      saveDepth -= 1;
      const prev = stack.pop();
      if (prev !== undefined) {
        fillStyle = prev.fillStyle;
        strokeStyle = prev.strokeStyle;
        lineWidth = prev.lineWidth;
        globalAlpha = prev.globalAlpha;
        lineCap = prev.lineCap;
        lineJoin = prev.lineJoin;
      }
    },
    beginPath(): void {
      pendingSegments = [];
    },
    closePath(): void {},
    clip(): void {},
    moveTo(x: number, y: number): void {
      curX = x;
      curY = y;
    },
    lineTo(x: number, y: number): void {
      pendingSegments.push([curX, curY, x, y]);
      curX = x;
      curY = y;
    },
    rect(): void {},
    arc(): void {},
    ellipse(): void {},
    quadraticCurveTo(): void {},
    bezierCurveTo(): void {},
    translate(): void {},
    scale(): void {},
    setLineDash(): void {},
    fillRect(): void {},
    strokeRect(): void {},
    fill(): void {},
    stroke(): void {
      strokes.push({
        style: String(strokeStyle),
        lineWidth,
        lineCap,
        segments: [...pendingSegments],
      });
    },
  };
  return {
    ctx: ctx as unknown as CanvasRenderingContext2D,
    strokes,
    getSaveDepth: () => saveDepth,
  };
}

function makeBattleEvent(
  kind: BattleEventKind,
  label: unknown,
  value: number | null = null,
): BattleEventView {
  return {
    id: `r20_${kind}_${String(value)}`,
    kind,
    sourceId: 'ally_1',
    targetId: 'foe_1',
    value,
    effectiveness: null,
    label: label as unknown as string,
  };
}

// =============================================================================
// 1. [P1] src/render/vfx.ts — Non-string / null / undefined event.label guards
// =============================================================================

describe('[R20 #1 P1] src/render/vfx.ts non-string & nullish event.label hardening', () => {
  const malformedLabels: readonly unknown[] = [
    undefined,
    null,
    '   ',
    123,
    [1, 2, 3],
    { length: 3 },
    true,
  ];

  it('triggerBossIntro falls back to 镇庭首领 when event.label is undefined, null, number, array, or object', () => {
    for (const badLabel of malformedLabels) {
      const director = new BattleVfxDirector();
      expect(() =>
        director.trigger(makeBattleEvent('boss_intro', badLabel, null)),
      ).not.toThrow();
      director.update(0.5);
      const rec = createVfxCanvasRecorder();
      director.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height);
      expect(rec.getSaveDepth()).toBe(0);
      expect(rec.texts).toContain('镇庭首领');
    }

    const validDirector = new BattleVfxDirector();
    validDirector.trigger(makeBattleEvent('boss_intro', '  第 4 层 · 蚀潮兽尊  ', null));
    validDirector.update(0.5);
    const validRec = createVfxCanvasRecorder();
    validDirector.draw(validRec.ctx, VIEWPORT.width, VIEWPORT.height);
    expect(validRec.texts).toContain('第 4 层 · 蚀潮兽尊');
  });

  it('triggerHit, triggerWeaknessAdd, triggerCorrodeTick, triggerEchoDischarge, and triggerEmberRecoil never crash on malformed event.label', () => {
    const ctxOpts = {
      sourcePos: BATTLE_STAGE_SLOTS.allyFront,
      targetPos: BATTLE_STAGE_SLOTS.foeFront,
      element: 'fire' as const,
    };

    for (const calloutClarity of [false, true] as const) {
      for (const badLabel of malformedLabels) {
        // hit (value: null hits event.label fallback; array/object with length would crash estimateCalloutTextUnits)
        {
          const director = new BattleVfxDirector({ calloutClarity });
          expect(() =>
            director.trigger(makeBattleEvent('hit', badLabel, null), ctxOpts),
          ).not.toThrow();
          director.update(0.15);
          const rec = createVfxCanvasRecorder();
          director.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height);
          expect(rec.texts).toContain('命中');
        }

        // weakness_add (value: 2 -> falls back to '弱+2')
        {
          const director = new BattleVfxDirector({ calloutClarity });
          expect(() =>
            director.trigger(makeBattleEvent('weakness_add', badLabel, 2), ctxOpts),
          ).not.toThrow();
          director.update(0.15);
          const rec = createVfxCanvasRecorder();
          director.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height);
          expect(rec.texts).toContain('弱+2');
        }

        // corrode_tick (value: null hits extractLabelNumberSum AND fallback; value: 7 hits formatted fallback)
        for (const val of [null, 7] as const) {
          const director = new BattleVfxDirector({ calloutClarity });
          expect(() =>
            director.trigger(makeBattleEvent('corrode_tick', badLabel, val), ctxOpts),
          ).not.toThrow();
          director.update(0.15);
          const rec = createVfxCanvasRecorder();
          director.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height);
          expect(rec.texts).toContain(val === null ? '蚀' : '蚀 -7');
        }

        // echo_discharge (value: null hits extractLabelNumberSum AND fallback; value: 15 hits formatted fallback)
        for (const val of [null, 15] as const) {
          const director = new BattleVfxDirector({ calloutClarity });
          expect(() =>
            director.trigger(makeBattleEvent('echo_discharge', badLabel, val), ctxOpts),
          ).not.toThrow();
          director.update(0.15);
          const rec = createVfxCanvasRecorder();
          director.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height);
          const expected = calloutClarity
            ? val === null
              ? '回声'
              : '回声 15'
            : val === null
              ? '余响'
              : '余响 15';
          expect(rec.texts).toContain(expected);
        }

        // ember_recoil (value: null / 6)
        for (const val of [null, 6] as const) {
          const director = new BattleVfxDirector({ calloutClarity });
          expect(() =>
            director.trigger(makeBattleEvent('ember_recoil', badLabel, val), ctxOpts),
          ).not.toThrow();
          director.update(0.15);
          const rec = createVfxCanvasRecorder();
          director.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height);
          expect(rec.texts).toContain(val === null ? '燃血' : '燃血 -6');
        }
      }
    }
  });
});

// =============================================================================
// 2. [P1] src/audio/elementSfx.ts — CombatBurstLimiter.pruneAfter boundaries
// =============================================================================

describe('[R20 #2 P1] src/audio/elementSfx.ts CombatBurstLimiter.pruneAfter edge semantics', () => {
  it('treats NaN and +Infinity as strict no-ops without wiping existing entries or accents', () => {
    for (const noopCutoff of [Number.NaN, Number.POSITIVE_INFINITY]) {
      const limiter = new CombatBurstLimiter();
      expect(limiter.tryAcquire('fire', 1.0, 'normal', 1.0).allowed).toBe(true);
      limiter.recordAccent(1.0, 1.0);
      const scaleBefore = limiter.getAccentGainScale(1.0, 1.0);
      expect(scaleBefore).toBeLessThan(1.0);

      limiter.pruneAfter(noopCutoff);

      const scaleAfter = limiter.getAccentGainScale(1.0, 1.0);
      expect(scaleAfter, `pruneAfter(${String(noopCutoff)}) must keep entries & accents`).toBe(
        scaleBefore,
      );
    }
  });

  it('empties entries and accents (including scheduledSec === 0) on -Infinity and negative finite cutoffs', () => {
    for (const negCutoff of [Number.NEGATIVE_INFINITY, -1, -0.01]) {
      // Entries-only check at t === 0
      const entryLimiter = new CombatBurstLimiter();
      expect(entryLimiter.tryAcquire('fire', 0, 'normal', 0).allowed).toBe(true);
      expect(entryLimiter.getAccentGainScale(0, 0)).toBeLessThan(1.0);
      entryLimiter.pruneAfter(negCutoff);
      expect(
        entryLimiter.getAccentGainScale(0, 0),
        `entries at t=0 must be cleared by pruneAfter(${String(negCutoff)})`,
      ).toBe(1.0);

      // Accents-only check at t === 0
      const accentLimiter = new CombatBurstLimiter();
      accentLimiter.recordAccent(0, 0);
      expect(accentLimiter.getAccentGainScale(0, 0)).toBeLessThan(1.0);
      accentLimiter.pruneAfter(negCutoff);
      expect(
        accentLimiter.getAccentGainScale(0, 0),
        `accents at t=0 must be cleared by pruneAfter(${String(negCutoff)})`,
      ).toBe(1.0);
    }
  });

  it('retains finite entries <= cutoffSec + 1e-6 and prunes entries strictly after cutoffSec + 1e-6', () => {
    const limiter = new CombatBurstLimiter();
    expect(limiter.tryAcquire('fire', 1.0, 'normal', 1.0).allowed).toBe(true);
    expect(limiter.tryAcquire('water', 1.05, 'normal', 1.0).allowed).toBe(true);
    const twoActiveScale = limiter.getAccentGainScale(1.0, 1.0);

    limiter.pruneAfter(1.0);

    const oneActiveScale = limiter.getAccentGainScale(1.0, 1.0);
    expect(oneActiveScale).toBeGreaterThan(twoActiveScale);
    expect(oneActiveScale).toBeLessThan(1.0);

    // cutoffSec === 0 boundary: retains entries & accents at scheduledSec === 0 and prunes > 1e-6
    const zeroEntryLimiter = new CombatBurstLimiter();
    expect(zeroEntryLimiter.tryAcquire('fire', 0, 'normal', 0).allowed).toBe(true);
    expect(zeroEntryLimiter.tryAcquire('water', 0.05, 'normal', 0).allowed).toBe(true);
    const twoAtZeroScale = zeroEntryLimiter.getAccentGainScale(0, 0);
    zeroEntryLimiter.pruneAfter(0);
    const oneAtZeroScale = zeroEntryLimiter.getAccentGainScale(0, 0);
    expect(oneAtZeroScale).toBeGreaterThan(twoAtZeroScale);
    expect(oneAtZeroScale).toBeLessThan(1.0);

    const zeroAccentLimiter = new CombatBurstLimiter();
    zeroAccentLimiter.recordAccent(0, 0);
    zeroAccentLimiter.recordAccent(0.05, 0);
    const twoAccentsAtZeroScale = zeroAccentLimiter.getAccentGainScale(0, 0);
    zeroAccentLimiter.pruneAfter(0);
    const oneAccentAtZeroScale = zeroAccentLimiter.getAccentGainScale(0, 0);
    expect(oneAccentAtZeroScale).toBeGreaterThan(twoAccentsAtZeroScale);
    expect(oneAccentAtZeroScale).toBeLessThan(1.0);
  });
});

// =============================================================================
// 3. [P2] src/audio/elementSfx.ts — resolveCombatPriority null/primitive guard
// =============================================================================

describe('[R20 #3 P2] src/audio/elementSfx.ts resolveCombatPriority nullish guard', () => {
  it('returns normal safely on null, undefined, or primitive inputs without throwing', () => {
    for (const badParams of [null, undefined, 'fire', 42, true]) {
      expect(() =>
        resolveCombatPriority(badParams as unknown as ElementalCombatSfxParams),
      ).not.toThrow();
      expect(
        resolveCombatPriority(badParams as unknown as ElementalCombatSfxParams),
      ).toBe('normal');
    }

    expect(resolveCombatPriority({ element: 'fire', tier: 'light', relation: 'neutral' })).toBe(
      'normal',
    );
    expect(resolveCombatPriority({ element: 'fire', isCrit: true })).toBe('high');
    expect(resolveCombatPriority({ element: 'fire', tier: 'ultimate' })).toBe('high');
    expect(resolveCombatPriority({ element: 'fire', relation: 'advantage' })).toBe('high');
  });
});

// =============================================================================
// 4. [P2] src/ui/baseCampView.ts — resolveBaseCampCodexMetrics safeMeta closure
// =============================================================================

describe('[R20 #4 P2] src/ui/baseCampView.ts resolveBaseCampCodexMetrics safeMeta consistency', () => {
  it('reads boundSpeciesIds strictly through safeMeta (never raw meta) inside resolveBaseCampCodexMetrics', () => {
    const src = fs.readFileSync(path.resolve(WORKTREE_ROOT, 'src/ui/baseCampView.ts'), 'utf8');
    const fnStart = src.indexOf('function resolveBaseCampCodexMetrics(');
    expect(fnStart).toBeGreaterThan(-1);
    const fnEnd = src.indexOf('\nfunction safeNonNegInt(', fnStart);
    expect(fnEnd).toBeGreaterThan(fnStart);
    const body = src.slice(fnStart, fnEnd);

    const safeMetaDecl = 'const safeMeta = isSafeRecord(meta) ? meta : null;';
    const declIdx = body.indexOf(safeMetaDecl);
    expect(declIdx).toBeGreaterThan(-1);

    const afterSafeMeta = body.slice(declIdx + safeMetaDecl.length);
    expect(afterSafeMeta).toContain("safeMeta !== null ? safeProp(safeMeta, 'boundSpeciesIds') : null");
    expect(afterSafeMeta).toContain('isSafeArray(rawBoundIds)');
    expect(afterSafeMeta).toContain('safeBoundedLength(rawBoundIds, MAX_BASECAMP_VIEW_SPECIES)');
    expect(afterSafeMeta).not.toMatch(/\bmeta\./);
  });

  it('preserves boundSpeciesIds projection parity across buildBaseCampView and buildLiveBaseCampView', () => {
    const speciesA = CONTENT_PACK.species[0]!.id;
    const speciesB = CONTENT_PACK.species[1]!.id;
    const baseMeta = createDefaultMetaProgress();
    const metaWithBound: BaseCampMetaInput = {
      ...baseMeta,
      boundSpeciesIds: [
        ` ${speciesA} `,
        speciesB,
        'nonexistent_species',
        123 as unknown as string,
      ],
    };

    const direct = buildBaseCampView({ content: CONTENT_PACK, meta: metaWithBound });
    const live = buildLiveBaseCampView({ content: CONTENT_PACK, meta: metaWithBound });
    expect(direct.codexBoundCount).toBe(2);
    expect(live.codexBoundCount).toBe(2);
    expect(direct.globalBonusPct).toBe(live.globalBonusPct);
    expect(direct.globalBonusSummary).toBe(live.globalBonusSummary);

    for (const badMeta of [null, undefined, [], 42]) {
      const safeDirect = buildBaseCampView({
        content: CONTENT_PACK,
        meta: badMeta as unknown as BaseCampMetaInput,
      });
      const safeLive = buildLiveBaseCampView({
        content: CONTENT_PACK,
        meta: badMeta as unknown as MetaProgress,
      });
      expect(safeDirect.codexBoundCount).toBe(0);
      expect(safeLive.codexBoundCount).toBe(0);
    }
  });
});

// =============================================================================
// 5. [P2] src/render/tiles.ts — Corner tick single-arm & tiny tileSize ripple pad
// =============================================================================

describe('[R20 #5 P2] src/render/tiles.ts non-degenerate corner ticks & tiny tileSize ripple bounds', () => {
  afterEach(() => {
    disposeTileCaches();
  });

  it('traceCorrodeTideCornerTicks emits zero degenerate 0-length segments when one corner arm clamps to 0', () => {
    const tx = 10;
    const ty = 20;
    const tileSize = 24;
    const halfLw = 0.5;
    // dy/dx on non-sill edge = 12 - 1.66 = 10.34 => perp = 10.34 - 0.5 = 9.84 === 0.41 * 24 (clearRadius)
    // On sill edge (sillInset = 11.5): dist = 0.5 => perp = 0 => perpendicular arm clamps to 0 while parallel arm > 0.
    const inset = 1.66;
    const sillInset = 11.5;
    const tick = 4.0;
    const clearRadius = tileSize * 0.41;

    // Test all four cardinal single-edge doorway masks: E=1, W=2, N=4, S=8
    for (const edgeMask of [1, 2, 4, 8] as const) {
      const rec = createTileCanvasRecorder();
      rec.ctx.lineWidth = halfLw * 2;
      rec.ctx.lineCap = 'square';
      rec.ctx.beginPath();
      traceCorrodeTideCornerTicks(rec.ctx, tx, ty, tileSize, inset, tick, sillInset, halfLw, edgeMask);
      rec.ctx.stroke();

      const segs = rec.strokes[0]?.segments ?? [];
      expect(segs.length, `edgeMask=${edgeMask} still emits surviving non-zero arms`).toBeGreaterThan(0);
      for (const seg of segs) {
        const len = Math.hypot(seg[2] - seg[0], seg[3] - seg[1]);
        expect(len, `edgeMask=${edgeMask} must not emit degenerate 0-length segment`).toBeGreaterThan(0);
        expect(Math.min(seg[0], seg[2]) - halfLw).toBeGreaterThanOrEqual(tx - 1e-6);
        expect(Math.max(seg[0], seg[2]) + halfLw).toBeLessThanOrEqual(tx + tileSize + 1e-6);
        expect(Math.min(seg[1], seg[3]) - halfLw).toBeGreaterThanOrEqual(ty - 1e-6);
        expect(Math.max(seg[1], seg[3]) + halfLw).toBeLessThanOrEqual(ty + tileSize + 1e-6);

        const cx = tx + tileSize * 0.5;
        const cy = ty + tileSize * 0.5;
        const minX = Math.min(seg[0], seg[2]) - halfLw;
        const maxX = Math.max(seg[0], seg[2]) + halfLw;
        const minY = Math.min(seg[1], seg[3]) - halfLw;
        const maxY = Math.max(seg[1], seg[3]) + halfLw;
        const dx = cx < minX ? minX - cx : cx > maxX ? cx - maxX : 0;
        const dy = cy < minY ? minY - cy : cy > maxY ? cy - maxY : 0;
        expect(Math.hypot(dx, dy)).toBeGreaterThanOrEqual(clearRadius - 1e-6);
      }
    }

    // Standard tileSize >= 16 geometry stays 100% intact (8 segments for all 16 masks)
    for (const edgeMask of [0, 1, 2, 4, 8, 15] as const) {
      const rec = createTileCanvasRecorder();
      const ts = 48;
      const stdInset = ts * 0.08;
      const stdTick = ts * 0.14;
      const stdSill = ts * 0.13 + 0.675;
      const stdHalfLw = 0.675;
      rec.ctx.lineWidth = stdHalfLw * 2;
      rec.ctx.beginPath();
      traceCorrodeTideCornerTicks(rec.ctx, 0, 0, ts, stdInset, stdTick, stdSill, stdHalfLw, edgeMask);
      rec.ctx.stroke();
      expect(rec.strokes[0]?.segments).toHaveLength(8);
    }
  });

  it('drawCorrodeTideOverlay surge ripples stay strictly inside tile bounds for tiny tileSize in (2.78, 3.57)', () => {
    const p4 = FLOOR_THEMES[4].palette;
    const cells: DungeonRenderCell[] = [];
    for (let y = 0; y < 3; y += 1) {
      for (let x = 0; x < 3; x += 1) {
        cells.push({
          x,
          y,
          walkable: true,
          fog: 'visible',
          marker: 'none',
          hasLantern: false,
          isCorridor: false,
        });
      }
    }
    const floodCenter = [false, false, false, false, true, false, false, false, false];
    const tinySizes = [2.8, 3, 3.2, 3.5, 5.2, 6, 6.2, 8] as const;
    const times = [0, 0.25, 0.71, 1.43, 2.9] as const;

    for (const ts of tinySizes) {
      const tx = ts;
      const ty = ts;
      for (const sampleT of times) {
        const rec = createTileCanvasRecorder();
        drawCorrodeTideOverlay(
          rec.ctx,
          { phase: 'surge', floodedMask: floodCenter },
          3,
          3,
          cells,
          0,
          0,
          ts,
          FLOOR_THEMES[4],
          sampleT,
          cells,
          null,
        );
        expect(rec.getSaveDepth()).toBe(0);
        const ripple = rec.strokes.find(
          (s) => s.style === p4.accentBright && s.lineCap === 'round',
        );
        // Tiny-tile rim-clearance clamp: surgeRimLw>=1.5 -> rimHalfLw=0.75 -> tinyRimInner=1.5 -> pad=2.0 -> span=ts-4.0 > 2 iff ts > 6
        if (ts <= 6) {
          expect(
            ripple,
            `ts=${ts} t=${sampleT} span <= 2 must suppress surge ripples`,
          ).toBeUndefined();
        } else {
          expect(ripple, `ts=${ts} t=${sampleT} span > 2 must emit surge ripples`).toBeDefined();
          expect(
            ripple!.segments.length,
            `ts=${ts} t=${sampleT} must emit non-empty surge ripple segments`,
          ).toBeGreaterThan(0);
          const hw = ripple!.lineWidth * 0.5;
          for (const seg of ripple!.segments) {
            expect(
              Math.min(seg[0], seg[2]) - hw,
              `ts=${ts} t=${sampleT} left ripple cap must stay >= tx`,
            ).toBeGreaterThanOrEqual(tx - 1e-6);
            expect(
              Math.max(seg[0], seg[2]) + hw,
              `ts=${ts} t=${sampleT} right ripple cap must stay <= tx + ts`,
            ).toBeLessThanOrEqual(tx + ts + 1e-6);
            expect(
              Math.min(seg[1], seg[3]) - hw,
              `ts=${ts} t=${sampleT} top ripple cap must stay >= ty`,
            ).toBeGreaterThanOrEqual(ty - 1e-6);
            expect(
              Math.max(seg[1], seg[3]) + hw,
              `ts=${ts} t=${sampleT} bottom ripple cap must stay <= ty + ts`,
            ).toBeLessThanOrEqual(ty + ts + 1e-6);
          }
        }
      }
    }

    // tileSize = 16 (and >= DOORWAY_THRESHOLD_MIN_TILE_SIZE) preserves pad === tileSize * 0.14 with 0-ULP parity
    const rec16 = createTileCanvasRecorder();
    drawCorrodeTideOverlay(
      rec16.ctx,
      { phase: 'surge', floodedMask: floodCenter },
      3,
      3,
      cells,
      0,
      0,
      16,
      FLOOR_THEMES[4],
      0.25,
      cells,
      null,
    );
    const ripple16 = rec16.strokes.find(
      (s) => s.style === p4.accentBright && s.lineCap === 'round',
    );
    expect(ripple16).toBeDefined();
    expect((ripple16?.segments ?? []).length).toBeGreaterThanOrEqual(3);
  });
});
