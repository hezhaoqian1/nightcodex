import { afterEach, describe, expect, it } from 'vitest';

import { BATTLE_STAGE_SLOTS, VIEWPORT, type Point2D } from '../src/render/coords';
import {
  DEFAULT_HALO_ATLAS_HEIGHT,
  DEFAULT_HALO_ATLAS_MAX_ENTRIES,
  DEFAULT_HALO_ATLAS_WIDTH,
  HaloTextAtlas,
  canUseRealCanvasHaloAtlas,
  createHaloTextAtlas,
  type HaloTextAtlasOptions,
  type HaloTextDrawParams,
} from '../src/render/haloTextAtlas';
import {
  BattleVfxDirector,
  releaseVfxContextCaches,
  type BossChargeInterruptOptions,
  type VfxDirectorOptions,
  type VfxTriggerContext,
} from '../src/render/vfx';
import type { BattleEventView } from '../src/ui/viewModel';

interface StubOffscreenCanvas {
  width: number;
  height: number;
  getContext: (kind: string) => unknown;
}

interface InstalledMockDom {
  readonly createdCanvases: StubOffscreenCanvas[];
  readonly restore: () => void;
}

const FONT_SANS_12 = '700 12px "Noto Sans SC", sans-serif';
const COLOR_TEXT = '#EDE6D6';
const COLOR_INK = '#0E1422';

function makeHaloParams(overrides: Partial<HaloTextDrawParams> = {}): HaloTextDrawParams {
  return {
    text: '第1层 幽廊',
    x: 160,
    y: 48,
    font: FONT_SANS_12,
    fillColor: COLOR_TEXT,
    strokeColor: COLOR_INK,
    strokeWidth: 2,
    textAlign: 'center',
    textBaseline: 'middle',
    ...overrides,
  };
}

function createHealthyOffscreen2dCtx(): CanvasRenderingContext2D {
  const noop = (): void => {};
  return {
    font: FONT_SANS_12,
    textAlign: 'left',
    textBaseline: 'middle',
    fillStyle: COLOR_TEXT,
    strokeStyle: COLOR_INK,
    lineWidth: 1,
    lineJoin: 'round',
    lineCap: 'round',
    miterLimit: 2,
    clearRect: noop,
    fillRect: noop,
    strokeText: noop,
    fillText: noop,
    measureText: (text: string) => ({
      width: Math.max(8, text.length * 8),
      actualBoundingBoxAscent: 7,
      actualBoundingBoxDescent: 5,
      actualBoundingBoxLeft: 0,
      actualBoundingBoxRight: Math.max(8, text.length * 8),
    }),
    createRadialGradient: () => ({ addColorStop: noop }),
  } as unknown as CanvasRenderingContext2D;
}

function installMockDom(): InstalledMockDom {
  const prevDocDesc = Object.getOwnPropertyDescriptor(globalThis, 'document');
  const createdCanvases: StubOffscreenCanvas[] = [];

  Object.defineProperty(globalThis, 'document', {
    value: {
      createElement(tag: string): unknown {
        if (tag.toLowerCase() !== 'canvas') {
          return {};
        }
        const offCtx = createHealthyOffscreen2dCtx();
        const canvas: StubOffscreenCanvas = {
          width: 0,
          height: 0,
          getContext: (kind: string) => (kind === '2d' ? offCtx : null),
        };
        createdCanvases.push(canvas);
        return canvas;
      },
    },
    configurable: true,
    writable: true,
  });

  return {
    createdCanvases,
    restore: () => {
      if (prevDocDesc) {
        Object.defineProperty(globalThis, 'document', prevDocDesc);
      } else {
        Reflect.deleteProperty(globalThis, 'document');
      }
    },
  };
}

interface RecordedVfxCtx {
  readonly ctx: CanvasRenderingContext2D;
  readonly measuredTexts: string[];
  readonly drawnTexts: string[];
  readonly drawImageCalls: Array<{ readonly argsLen: number; readonly w?: number; readonly h?: number }>;
}

function createVfxMockCtx(options: { readonly omitMeasureText?: boolean } = {}): RecordedVfxCtx {
  const measuredTexts: string[] = [];
  const drawnTexts: string[] = [];
  const drawImageCalls: Array<{ readonly argsLen: number; readonly w?: number; readonly h?: number }> = [];
  const noop = (): void => {};
  const grad = { addColorStop: noop };

  const raw: Record<string, unknown> = {
    globalAlpha: 1,
    fillStyle: COLOR_INK,
    strokeStyle: COLOR_INK,
    font: FONT_SANS_12,
    textAlign: 'left',
    textBaseline: 'middle',
    lineWidth: 1,
    lineJoin: 'miter',
    lineCap: 'butt',
    miterLimit: 10,
    lineDashOffset: 0,
    globalCompositeOperation: 'source-over',
    save: noop,
    restore: noop,
    translate: noop,
    scale: noop,
    rotate: noop,
    setTransform: noop,
    resetTransform: noop,
    beginPath: noop,
    closePath: noop,
    moveTo: noop,
    lineTo: noop,
    bezierCurveTo: noop,
    quadraticCurveTo: noop,
    arc: noop,
    ellipse: noop,
    rect: noop,
    clip: noop,
    clearRect: noop,
    setLineDash: noop,
    strokeRect: noop,
    fillRect: noop,
    fill: noop,
    stroke: noop,
    createLinearGradient: () => grad,
    createRadialGradient: () => grad,
    fillText: (text: string) => {
      drawnTexts.push(text);
    },
    strokeText: (text: string) => {
      drawnTexts.push(text);
    },
    drawImage: (...args: unknown[]) => {
      drawImageCalls.push({
        argsLen: args.length,
        w: typeof args[3] === 'number' ? args[3] : undefined,
        h: typeof args[4] === 'number' ? args[4] : undefined,
      });
    },
  };

  if (!options.omitMeasureText) {
    raw.measureText = (text: string) => {
      measuredTexts.push(text);
      return { width: Math.max(8, text.length * 8) };
    };
  }

  return {
    ctx: raw as unknown as CanvasRenderingContext2D,
    measuredTexts,
    drawnTexts,
    drawImageCalls,
  };
}

function makeEvent(overrides: Partial<BattleEventView> = {}): BattleEventView {
  return {
    id: 'ev_r159_base',
    kind: 'corrode_tick',
    sourceId: 'ally_1',
    targetId: 'foe_1',
    value: 14,
    effectiveness: 'neutral',
    label: '蚀 -14',
    ...overrides,
  };
}

let activeDom: InstalledMockDom | null = null;

afterEach(() => {
  if (activeDom !== null) {
    activeDom.restore();
    activeDom = null;
  }
  releaseVfxContextCaches(null);
});

// =============================================================================
// [R159-3][P1] src/render/haloTextAtlas.ts hardening
// =============================================================================

describe('[R159-3][P1] HaloTextAtlas Proxy, TOCTOU Symbol, style-length, and dimension hardening', () => {
  it('fails closed cleanly without throwing on revoked Proxy / throwing getters for targetCtx, params, canUseRealCanvasHaloAtlas, and createHaloTextAtlas', () => {
    activeDom = installMockDom();
    const healthyTarget = createVfxMockCtx().ctx;

    // 1. Revoked Proxy options on createHaloTextAtlas & new HaloTextAtlas
    const { proxy: revokedOpts, revoke: revokeOpts } = Proxy.revocable<HaloTextAtlasOptions>({}, {});
    revokeOpts();
    let atlasFromRevoked: HaloTextAtlas | null = null;
    expect(() => {
      atlasFromRevoked = createHaloTextAtlas(revokedOpts);
    }).not.toThrow();
    expect(atlasFromRevoked!.width).toBe(DEFAULT_HALO_ATLAS_WIDTH);
    expect(atlasFromRevoked!.height).toBe(DEFAULT_HALO_ATLAS_HEIGHT);
    expect(atlasFromRevoked!.maxEntries).toBe(DEFAULT_HALO_ATLAS_MAX_ENTRIES);

    const throwingOpts = {
      get width(): number {
        throw new Error('throwing width getter');
      },
      get height(): number {
        throw new Error('throwing height getter');
      },
      get maxEntries(): number {
        throw new Error('throwing maxEntries getter');
      },
    } as unknown as HaloTextAtlasOptions;
    let atlasFromThrowing: HaloTextAtlas | null = null;
    expect(() => {
      atlasFromThrowing = new HaloTextAtlas(throwingOpts);
    }).not.toThrow();
    expect(atlasFromThrowing!.width).toBe(DEFAULT_HALO_ATLAS_WIDTH);
    expect(atlasFromThrowing!.height).toBe(DEFAULT_HALO_ATLAS_HEIGHT);
    expect(atlasFromThrowing!.maxEntries).toBe(DEFAULT_HALO_ATLAS_MAX_ENTRIES);

    // 2. Revoked Proxy & throwing drawImage getter on canUseRealCanvasHaloAtlas
    const prevHtmlCanvasDesc = Object.getOwnPropertyDescriptor(globalThis, 'HTMLCanvasElement');
    class FakeHTMLCanvasElement {}
    Object.defineProperty(globalThis, 'HTMLCanvasElement', {
      value: FakeHTMLCanvasElement,
      configurable: true,
      writable: true,
    });
    try {
      const { proxy: revokedCtx, revoke: revokeCtx } = Proxy.revocable<CanvasRenderingContext2D>(
        {} as CanvasRenderingContext2D,
        {},
      );
      revokeCtx();
      expect(() => canUseRealCanvasHaloAtlas(revokedCtx)).not.toThrow();
      expect(canUseRealCanvasHaloAtlas(revokedCtx)).toBe(false);

      const throwingDrawImageCtx = {
        get drawImage(): unknown {
          throw new Error('throwing drawImage getter');
        },
        canvas: new FakeHTMLCanvasElement(),
      } as unknown as CanvasRenderingContext2D;
      expect(() => canUseRealCanvasHaloAtlas(throwingDrawImageCtx)).not.toThrow();
      expect(canUseRealCanvasHaloAtlas(throwingDrawImageCtx)).toBe(false);

      // 3. Revoked Proxy & throwing getter targetCtx on tryDrawHaloText
      const atlas = createHaloTextAtlas();
      expect(() => atlas.tryDrawHaloText(revokedCtx, makeHaloParams())).not.toThrow();
      expect(atlas.tryDrawHaloText(revokedCtx, makeHaloParams())).toBe(false);
      expect(() => atlas.tryDrawHaloText(throwingDrawImageCtx, makeHaloParams())).not.toThrow();
      expect(atlas.tryDrawHaloText(throwingDrawImageCtx, makeHaloParams())).toBe(false);
      expect(atlas.getStats().hasCanvas).toBe(false);
      expect(activeDom.createdCanvases).toHaveLength(0);

      // 4. Revoked Proxy & throwing getter params on tryDrawHaloText
      const { proxy: revokedParams, revoke: revokeParams } = Proxy.revocable<HaloTextDrawParams>(
        makeHaloParams(),
        {},
      );
      revokeParams();
      expect(() => atlas.tryDrawHaloText(healthyTarget, revokedParams)).not.toThrow();
      expect(atlas.tryDrawHaloText(healthyTarget, revokedParams)).toBe(false);

      const throwingParams = {
        ...makeHaloParams(),
        get font(): string {
          throw new Error('throwing font getter');
        },
      } as unknown as HaloTextDrawParams;
      expect(() => atlas.tryDrawHaloText(healthyTarget, throwingParams)).not.toThrow();
      expect(atlas.tryDrawHaloText(healthyTarget, throwingParams)).toBe(false);
      expect(atlas.getStats().hasCanvas).toBe(false);
    } finally {
      if (prevHtmlCanvasDesc) {
        Object.defineProperty(globalThis, 'HTMLCanvasElement', prevHtmlCanvasDesc);
      } else {
        Reflect.deleteProperty(globalThis, 'HTMLCanvasElement');
      }
    }
  });

  it('uses single-read locals so TOCTOU getters flipping to Symbol on 2nd read never re-read params or throw in buildEntryKey', () => {
    activeDom = installMockDom();
    const target = createVfxMockCtx().ctx;
    const atlas = createHaloTextAtlas();

    const base = makeHaloParams({ text: '单次读取校验', maxWidth: 120 });
    const fields = [
      'font',
      'fillColor',
      'strokeColor',
      'text',
      'maxWidth',
      'strokeWidth',
      'textBaseline',
    ] as const;

    for (const field of fields) {
      let reads = 0;
      const toctouParams: Record<string, unknown> = { ...base, text: `校验_${field}` };
      const initialVal = toctouParams[field];
      Object.defineProperty(toctouParams, field, {
        enumerable: true,
        get() {
          reads += 1;
          return reads === 1 ? initialVal : Symbol(`toctou_${field}`);
        },
      });

      let drawn = false;
      expect(() => {
        drawn = atlas.tryDrawHaloText(target, toctouParams as unknown as HaloTextDrawParams);
      }, `TOCTOU Symbol flip on params.${field}`).not.toThrow();
      expect(drawn, `params.${field} should succeed via single-read local`).toBe(true);
      expect(reads, `params.${field} must be read strictly once`).toBe(1);
    }
  });

  it('rejects oversized font, fillColor, and strokeColor strings (> 128 chars) so huge strings never pin inside atlas entry keys', () => {
    activeDom = installMockDom();
    const target = createVfxMockCtx().ctx;
    const atlas = createHaloTextAtlas();

    const hugeFont = `700 12px ${'A'.repeat(200_000)}`;
    const hugeColor = `#${'0'.repeat(200_000)}`;
    const justOverFont = `700 12px ${'f'.repeat(120)}`; // 129 chars
    const justOverColor = `#${'a'.repeat(128)}`; // 129 chars

    expect(atlas.tryDrawHaloText(target, makeHaloParams({ font: hugeFont }))).toBe(false);
    expect(atlas.tryDrawHaloText(target, makeHaloParams({ font: justOverFont }))).toBe(false);
    expect(atlas.tryDrawHaloText(target, makeHaloParams({ fillColor: hugeColor }))).toBe(false);
    expect(atlas.tryDrawHaloText(target, makeHaloParams({ fillColor: justOverColor }))).toBe(false);
    expect(
      atlas.tryDrawHaloText(target, makeHaloParams({ strokeColor: hugeColor, strokeWidth: 2 })),
    ).toBe(false);
    // Even with strokeWidth === 0, huge strokeColor must not enter the Map key!
    expect(
      atlas.tryDrawHaloText(target, makeHaloParams({ strokeColor: hugeColor, strokeWidth: 0 })),
    ).toBe(false);
    expect(
      atlas.tryDrawHaloText(target, makeHaloParams({ strokeColor: justOverColor, strokeWidth: 0 })),
    ).toBe(false);

    expect(atlas.getStats().entries).toBe(0);
    expect(atlas.getStats().hasCanvas).toBe(false);

    // Exact 128-char font/color strings remain accepted cleanly
    const exact128Font = `700 12px ${'a'.repeat(128 - 9)}`;
    expect(exact128Font.length).toBe(128);
    expect(atlas.tryDrawHaloText(target, makeHaloParams({ font: exact128Font }))).toBe(true);
    expect(atlas.getStats().entries).toBe(1);
  });

  it('clamps atlas width, height, and maxEntries to safe upper bounds (<= 4096) so 1_000_000x1_000_000 never allocates a 4 TB canvas', () => {
    activeDom = installMockDom();
    const target = createVfxMockCtx().ctx;
    const atlas = createHaloTextAtlas({
      width: 1_000_000,
      height: 1_000_000,
      maxEntries: 1_000_000,
    });

    expect(atlas.width).toBeLessThanOrEqual(4096);
    expect(atlas.height).toBeLessThanOrEqual(4096);
    expect(atlas.maxEntries).toBeLessThanOrEqual(4096);
    expect(atlas.width).toBe(4096);
    expect(atlas.height).toBe(4096);

    expect(atlas.tryDrawHaloText(target, makeHaloParams())).toBe(true);
    expect(activeDom.createdCanvases).toHaveLength(1);
    expect(activeDom.createdCanvases[0]!.width).toBeLessThanOrEqual(4096);
    expect(activeDom.createdCanvases[0]!.height).toBeLessThanOrEqual(4096);
  });
});

// =============================================================================
// [R159-4][P1] src/render/vfx.ts hardening
// =============================================================================

describe('[R159-4][P1] BattleVfxDirector text cache cap, Proxy guards, hash cap, and vignette ceiling', () => {
  it('caps oversized event.label into callouts/boss_intro and prevents huge strings from leaking into TEXT_WIDTH_CACHE or stalling measureText/fallback', () => {
    const hugeLabel = `蚀印${'X'.repeat(200_000)}`;

    // 1. Triggering corrode_tick, echo_discharge, ember_recoil, boss_intro with 200k-char event.label
    const vfx = new BattleVfxDirector({ calloutClarity: false });
    const kinds = ['corrode_tick', 'echo_discharge', 'ember_recoil', 'boss_intro'] as const;
    for (const kind of kinds) {
      vfx.trigger(
        makeEvent({
          id: `huge_lbl_${kind}`,
          kind,
          targetId: `foe_${kind}`,
          label: `${kind}_${hugeLabel}`,
        }),
        {
          sourcePos: BATTLE_STAGE_SLOTS.allyFront,
          targetPos: BATTLE_STAGE_SLOTS.foeFront,
          element: 'fire',
        },
      );
    }
    vfx.update(0.4);

    const internals = vfx as unknown as {
      callouts: Array<{
        text: string;
        cachedText?: string;
        cachedTextWidth?: number;
        cachedFont?: string;
        cachedCtxToken?: number;
      }>;
      stageEffects: Array<{ kind: string; label: string }>;
    };
    expect(internals.callouts.length).toBeGreaterThanOrEqual(3);
    for (const c of internals.callouts) {
      expect(c.text.length).toBeLessThanOrEqual(128);
    }
    const bossFx = internals.stageEffects.find((e) => e.kind === 'boss_intro');
    expect(bossFx).toBeDefined();
    expect(bossFx!.label.length).toBeLessThanOrEqual(128);

    const rec = createVfxMockCtx();
    vfx.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
    expect(rec.measuredTexts.length).toBeGreaterThan(0);
    for (const m of rec.measuredTexts) {
      expect(m.length).toBeLessThanOrEqual(256);
    }
    for (const d of rec.drawnTexts) {
      expect(d.length).toBeLessThanOrEqual(256);
    }

    // 2. Direct 200k-char callout.text bypass test: measureText input <= 256, NEVER cached in TEXT_WIDTH_CACHE
    const vfxDirect = new BattleVfxDirector({ calloutClarity: false });
    vfxDirect.trigger(makeEvent({ id: 'direct_text_cap', kind: 'corrode_tick', label: '短标' }), {
      targetPos: BATTLE_STAGE_SLOTS.foeFront,
    });
    vfxDirect.update(0.05);
    const directInternals = vfxDirect as unknown as {
      callouts: Array<{
        text: string;
        cachedText?: string;
        cachedTextWidth?: number;
        cachedFont?: string;
        cachedCtxToken?: number;
      }>;
    };
    const callout = directInternals.callouts[0]!;

    // First verify normal short text IS cached in TEXT_WIDTH_CACHE across invalidated per-callout cache
    const recShort = createVfxMockCtx();
    vfxDirect.draw(recShort.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
    expect(recShort.measuredTexts).toEqual(['短标']);
    callout.cachedTextWidth = undefined;
    callout.cachedText = undefined;
    vfxDirect.draw(recShort.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
    expect(
      recShort.measuredTexts,
      'Normal short callout with FONT_CALLOUT_NUM must still hit TEXT_WIDTH_CACHE',
    ).toEqual(['短标']);

    // Now inject an oversized 200k-char text directly on the callout
    callout.text = hugeLabel;
    callout.cachedTextWidth = undefined;
    callout.cachedText = undefined;

    const recHuge = createVfxMockCtx();
    vfxDirect.draw(recHuge.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
    expect(recHuge.measuredTexts).toHaveLength(1);
    expect(recHuge.measuredTexts[0]!.length).toBeLessThanOrEqual(256);
    for (const d of recHuge.drawnTexts) {
      expect(d.length).toBeLessThanOrEqual(256);
    }

    // Invalidate per-callout cache and draw again -> MUST re-invoke measureText (proving huge text was NOT pinned in TEXT_WIDTH_CACHE)
    callout.cachedTextWidth = undefined;
    callout.cachedText = undefined;
    vfxDirect.draw(recHuge.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
    expect(recHuge.measuredTexts).toHaveLength(2);
    expect(recHuge.measuredTexts[1]!.length).toBeLessThanOrEqual(256);

    // 3. Fallback path (no measureText) with 200k-char text must not scan full 200k chars
    callout.cachedTextWidth = undefined;
    callout.cachedText = undefined;
    const recFallback = createVfxMockCtx({ omitMeasureText: true });
    const t0 = performance.now();
    for (let i = 0; i < 40; i += 1) {
      vfxDirect.draw(recFallback.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
    }
    const elapsedFallbackMs = performance.now() - t0;
    expect(elapsedFallbackMs).toBeLessThan(80);
  });

  it('guards BattleVfxDirector.trigger against revoked Proxy / null / throwing getters and caps 500k-char event.id hashing', () => {
    const vfx = new BattleVfxDirector();
    const internals = vfx as unknown as {
      callouts: unknown[];
      stageEffects: unknown[];
      shakes: unknown[];
      hitFlashes: unknown[];
    };

    // 1. Revoked Proxy event -> fail closed cleanly
    const { proxy: revokedEvent, revoke: revokeEvent } = Proxy.revocable<BattleEventView>(
      makeEvent(),
      {},
    );
    revokeEvent();
    expect(() => vfx.trigger(revokedEvent)).not.toThrow();
    expect(internals.callouts).toHaveLength(0);
    expect(internals.stageEffects).toHaveLength(0);

    // 2. Throwing getters on event properties -> fail closed with 0 partial effects
    const throwingFields = ['id', 'kind', 'sourceId', 'targetId', 'value', 'effectiveness', 'label'] as const;
    for (const field of throwingFields) {
      const badEvent: Record<string, unknown> = { ...makeEvent({ kind: 'crit' }) };
      Object.defineProperty(badEvent, field, {
        enumerable: true,
        get() {
          throw new Error(`throwing event.${field}`);
        },
      });
      expect(() => vfx.trigger(badEvent as unknown as BattleEventView), `event.${field}`).not.toThrow();
    }
    expect(internals.callouts).toHaveLength(0);
    expect(internals.stageEffects).toHaveLength(0);
    expect(internals.shakes).toHaveLength(0);
    expect(internals.hitFlashes).toHaveLength(0);

    // 3. Revoked Proxy ctx & throwing ctx getter -> fail closed cleanly
    const { proxy: revokedCtx, revoke: revokeCtx } = Proxy.revocable<VfxTriggerContext>({}, {});
    revokeCtx();
    expect(() => vfx.trigger(makeEvent({ kind: 'hit' }), revokedCtx)).not.toThrow();

    const throwingCtx = {
      get sourcePos(): unknown {
        throw new Error('throwing ctx.sourcePos');
      },
    } as unknown as VfxTriggerContext;
    expect(() => vfx.trigger(makeEvent({ kind: 'hit' }), throwingCtx)).not.toThrow();

    // 4. Null / undefined event
    expect(() => vfx.trigger(null as unknown as BattleEventView)).not.toThrow();
    expect(() => vfx.trigger(undefined as unknown as BattleEventView)).not.toThrow();

    // 5. Revoked Proxy constructor options
    const { proxy: revokedDirOpts, revoke: revokeDirOpts } = Proxy.revocable<VfxDirectorOptions>({}, {});
    revokeDirOpts();
    expect(() => new BattleVfxDirector(revokedDirOpts)).not.toThrow();

    // 6. 500k-char event.id hash cap: bounded scan (<= 128 chars) completes quickly & deterministically
    const prefix128 = 'ev_prefix_'.padEnd(128, 'a');
    const hugeIdA = `${prefix128}${'1'.repeat(500_000)}`;
    const hugeIdB = `${prefix128}${'2'.repeat(500_000)}`;

    const vfxA = new BattleVfxDirector();
    const vfxB = new BattleVfxDirector();
    const startMs = performance.now();
    for (let i = 0; i < 20; i += 1) {
      vfxA.trigger(makeEvent({ id: hugeIdA, kind: 'hit' }));
    }
    const elapsedMs = performance.now() - startMs;
    // Uncapped 500k-char FNV-1a x20 takes ~1000ms+; capped <= 128 chars takes < 10ms.
    expect(elapsedMs).toBeLessThan(100);

    vfxA.clear(false);
    vfxA.trigger(makeEvent({ id: hugeIdA, kind: 'crit' }));
    vfxB.trigger(makeEvent({ id: hugeIdB, kind: 'crit' }));
    const aStages = (vfxA as unknown as { stageEffects: Array<{ seedPhase: number }> }).stageEffects;
    const bStages = (vfxB as unknown as { stageEffects: Array<{ seedPhase: number }> }).stageEffects;
    expect(aStages.length).toBeGreaterThan(0);
    expect(aStages[0]!.seedPhase).toBe(bStages[0]!.seedPhase);
  });

  it('clamps prewarm and ensureBossVignetteCache canvas dimensions to <= 4096 so 1_000_000x1_000_000 never allocates a 4 TB canvas', () => {
    activeDom = installMockDom();
    const vfx = new BattleVfxDirector();

    vfx.prewarm(1_000_000, 1_000_000);
    expect(activeDom.createdCanvases).toHaveLength(1);
    expect(activeDom.createdCanvases[0]!.width).toBeLessThanOrEqual(4096);
    expect(activeDom.createdCanvases[0]!.height).toBeLessThanOrEqual(4096);
    expect(activeDom.createdCanvases[0]!.width).toBe(4096);
    expect(activeDom.createdCanvases[0]!.height).toBe(4096);

    // Idempotent second call reuses clamped 4096x4096 canvas without reallocating
    vfx.prewarm(1_000_000, 1_000_000);
    expect(activeDom.createdCanvases).toHaveLength(1);

    // Drawing boss_intro at 1_000_000x1_000_000 reuses clamped cache safely without blowing up
    vfx.trigger(makeEvent({ id: 'boss_huge_vp', kind: 'boss_intro', label: '渊蚀兽' }));
    vfx.update(0.16);
    const rec = createVfxMockCtx();
    expect(() => vfx.draw(rec.ctx, 1_000_000, 1_000_000, 'overlay')).not.toThrow();
    expect(activeDom.createdCanvases).toHaveLength(1);
    expect(activeDom.createdCanvases[0]!.width).toBe(4096);
    expect(activeDom.createdCanvases[0]!.height).toBe(4096);
    expect(rec.drawImageCalls).toHaveLength(1);
  });

  it('fails closed cleanly in BattleVfxDirector.draw on revoked Proxy ctx and throwing capability getters', () => {
    const vfx = new BattleVfxDirector();
    vfx.trigger(makeEvent({ id: 'draw_guard_hit', kind: 'crit' }), {
      sourcePos: BATTLE_STAGE_SLOTS.allyFront,
      targetPos: BATTLE_STAGE_SLOTS.foeFront,
      element: 'water',
    });
    vfx.trigger(makeEvent({ id: 'draw_guard_boss', kind: 'boss_intro', label: '渊蚀兽' }));
    vfx.update(0.16);

    const { proxy: revokedCtx, revoke: revokeCtx } = Proxy.revocable<CanvasRenderingContext2D>(
      {} as CanvasRenderingContext2D,
      {},
    );
    revokeCtx();

    for (const layer of ['all', 'world', 'overlay'] as const) {
      expect(() => vfx.draw(revokedCtx, VIEWPORT.width, VIEWPORT.height, layer), `revoked ${layer}`).not.toThrow();
    }

    const noop = (): void => {};
    const throwingBaseCtx = {
      get save(): unknown {
        throw new Error('throwing ctx.save');
      },
    } as unknown as CanvasRenderingContext2D;
    expect(() => vfx.draw(throwingBaseCtx, VIEWPORT.width, VIEWPORT.height, 'all')).not.toThrow();

    const throwingCapCtx = {
      save: noop,
      restore: noop,
      translate: noop,
      scale: noop,
      rotate: noop,
      stroke: noop,
      fill: noop,
      beginPath: noop,
      moveTo: noop,
      lineTo: noop,
      closePath: noop,
      get fillRect(): unknown {
        throw new Error('throwing ctx.fillRect');
      },
    } as unknown as CanvasRenderingContext2D;
    expect(() => vfx.draw(throwingCapCtx, VIEWPORT.width, VIEWPORT.height, 'all')).not.toThrow();
  });
});

// =============================================================================
// R159 R2 Red-Team Findings (P1-1..P1-3, P2-1..P2-3)
// =============================================================================

describe('[R159 R2] Red-Team Hardening: Secondary Public Entrypoints, UnitId Caps, TransformReset & Single-Read Guards', () => {
  it('P1-1a: setRelicSynergyHudBounds fails closed on revoked Proxy / throwing getters and reads rect fields strictly once', () => {
    const vfx = new BattleVfxDirector();
    const internals = vfx as unknown as {
      hasRelicSynergyHudBounds: boolean;
      relicSynergyHudMinX: number;
      relicSynergyHudMaxX: number;
      relicSynergyHudMinY: number;
      relicSynergyHudMaxY: number;
    };

    // Prime valid HUD bounds first
    vfx.setRelicSynergyHudBounds({ x: 20, y: 500, width: 300, height: 80 });
    expect(internals.hasRelicSynergyHudBounds).toBe(true);

    // Revoked Proxy rect must clear bounds identically to null without throwing
    const { proxy: revokedRect, revoke: revokeRect } = Proxy.revocable(
      { x: 10, y: 10, width: 100, height: 40 },
      {},
    );
    revokeRect();
    expect(() => vfx.setRelicSynergyHudBounds(revokedRect)).not.toThrow();
    expect(internals.hasRelicSynergyHudBounds).toBe(false);

    // Re-prime, then throwing getter rect clears bounds cleanly
    vfx.setRelicSynergyHudBounds({ x: 20, y: 500, width: 300, height: 80 });
    expect(internals.hasRelicSynergyHudBounds).toBe(true);
    const throwingRect = {
      x: 20,
      y: 500,
      get width(): number {
        throw new Error('throwing rect.width');
      },
      height: 80,
    };
    expect(() => vfx.setRelicSynergyHudBounds(throwingRect)).not.toThrow();
    expect(internals.hasRelicSynergyHudBounds).toBe(false);

    // TOCTOU single-read rect: flipping to NaN on 2nd read must NOT corrupt bounds or re-read
    const reads = { x: 0, y: 0, width: 0, height: 0 };
    const toctouRect = {
      get x(): number {
        reads.x += 1;
        return reads.x === 1 ? 40 : Number.NaN;
      },
      get y(): number {
        reads.y += 1;
        return reads.y === 1 ? 480 : Number.NaN;
      },
      get width(): number {
        reads.width += 1;
        return reads.width === 1 ? 240 : Number.NaN;
      },
      get height(): number {
        reads.height += 1;
        return reads.height === 1 ? 60 : Number.NaN;
      },
    };
    expect(() => vfx.setRelicSynergyHudBounds(toctouRect)).not.toThrow();
    expect(reads).toEqual({ x: 1, y: 1, width: 1, height: 1 });
    expect(internals.hasRelicSynergyHudBounds).toBe(true);
    expect(internals.relicSynergyHudMinX).toBe(40);
    expect(internals.relicSynergyHudMaxX).toBe(280);
    expect(internals.relicSynergyHudMinY).toBe(480);
    expect(internals.relicSynergyHudMaxY).toBe(540);
  });

  it('P1-1b: triggerUnitDefeat, triggerBossChargeInterrupt, triggerLevelUp, and triggerUnitSwap reject Symbol/non-string IDs, guard revoked/throwing options, and single-read Point2D args', () => {
    const vfx = new BattleVfxDirector();
    const internals = vfx as unknown as {
      unitMotions: Array<{ unitId: string; kind: string }>;
      stageEffects: Array<{ kind: string; x: number; y: number; targetId: string | null }>;
      callouts: Array<{ text: string }>;
      hitFlashes: Array<{ unitId: string }>;
      shakes: unknown[];
    };

    const symId = Symbol('hostile_unit') as unknown as string;
    const objId = { toString() { throw new Error('hostile toString'); } } as unknown as string;

    // 1. Symbol / hostile object IDs must be rejected before any template literal
    expect(() => vfx.triggerUnitDefeat(symId, BATTLE_STAGE_SLOTS.foeFront)).not.toThrow();
    expect(() => vfx.triggerUnitDefeat(objId, BATTLE_STAGE_SLOTS.foeFront)).not.toThrow();
    expect(() => vfx.triggerBossChargeInterrupt(symId, BATTLE_STAGE_SLOTS.foeFront)).not.toThrow();
    expect(() => vfx.triggerBossChargeInterrupt(objId, BATTLE_STAGE_SLOTS.foeFront)).not.toThrow();
    expect(() => vfx.triggerUnitSwap(symId, 'in')).not.toThrow();
    expect(() => vfx.triggerUnitSwap(objId, 'out')).not.toThrow();
    expect(internals.unitMotions).toHaveLength(0);
    expect(internals.stageEffects).toHaveLength(0);

    // 2. Revoked Proxy & throwing options must fail closed with ZERO partial side effects
    const { proxy: revokedDefeatOpts, revoke: revokeDefeatOpts } = Proxy.revocable<{
      readonly element?: 'fire';
      readonly isBoss?: boolean;
    }>({}, {});
    revokeDefeatOpts();
    expect(() =>
      vfx.triggerUnitDefeat('foe_1', BATTLE_STAGE_SLOTS.foeFront, 0, revokedDefeatOpts),
    ).not.toThrow();

    const { proxy: revokedBossOpts, revoke: revokeBossOpts } =
      Proxy.revocable<BossChargeInterruptOptions>({}, {});
    revokeBossOpts();
    expect(() =>
      vfx.triggerBossChargeInterrupt('boss_1', BATTLE_STAGE_SLOTS.foeFront, 0, revokedBossOpts),
    ).not.toThrow();

    // Throwing options.label (formerly read at the end after mutating state) must leave 0 partial effects!
    const throwingBossOpts = {
      element: 'fire',
      get label(): string {
        throw new Error('throwing boss label');
      },
    } as unknown as BossChargeInterruptOptions;
    expect(() =>
      vfx.triggerBossChargeInterrupt('boss_1', BATTLE_STAGE_SLOTS.foeFront, 0, throwingBossOpts),
    ).not.toThrow();

    const { proxy: revokedSwapOpts, revoke: revokeSwapOpts } = Proxy.revocable<{
      readonly fromPos?: Point2D;
      readonly toPos?: Point2D;
      readonly delayMs?: number;
    }>({}, {});
    revokeSwapOpts();
    expect(() => vfx.triggerUnitSwap('foe_2', 'in', revokedSwapOpts)).not.toThrow();

    expect(internals.unitMotions).toHaveLength(0);
    expect(internals.stageEffects).toHaveLength(0);
    expect(internals.hitFlashes).toHaveLength(0);
    expect(internals.shakes).toHaveLength(0);
    expect(internals.callouts).toHaveLength(0);

    // 3. Revoked Proxy Point2D arguments never throw
    const { proxy: revokedPoint, revoke: revokePoint } = Proxy.revocable<Point2D>(
      { x: 500, y: 300 },
      {},
    );
    revokePoint();
    expect(() => vfx.triggerUnitDefeat('foe_revoked_pt', revokedPoint)).not.toThrow();
    expect(() => vfx.triggerBossChargeInterrupt('boss_revoked_pt', revokedPoint)).not.toThrow();
    expect(() => vfx.triggerLevelUp(3, revokedPoint, '攻+1')).not.toThrow();
    expect(() =>
      vfx.triggerUnitSwap('foe_revoked_swap', 'in', {
        fromPos: revokedPoint,
        toPos: revokedPoint,
      }),
    ).not.toThrow();

    // 4. TOCTOU single-read Point2D: getter flips to throwing/NaN on 2nd read -> MUST read x/y strictly once!
    const makeSingleReadPoint = (xVal: number, yVal: number) => {
      const reads = { x: 0, y: 0 };
      const point: Point2D = {
        get x(): number {
          reads.x += 1;
          if (reads.x > 1) {
            throw new Error('TOCTOU double read on Point2D.x');
          }
          return xVal;
        },
        get y(): number {
          reads.y += 1;
          if (reads.y > 1) {
            throw new Error('TOCTOU double read on Point2D.y');
          }
          return yVal;
        },
      };
      return { point, reads };
    };

    const pDefeat = makeSingleReadPoint(760, 310);
    expect(() => vfx.triggerUnitDefeat('foe_once', pDefeat.point)).not.toThrow();
    expect(pDefeat.reads).toEqual({ x: 1, y: 1 });

    const pBoss = makeSingleReadPoint(790, 305);
    expect(() => vfx.triggerBossChargeInterrupt('boss_once', pBoss.point)).not.toThrow();
    expect(pBoss.reads).toEqual({ x: 1, y: 1 });

    const pLevel = makeSingleReadPoint(420, 315);
    expect(() => vfx.triggerLevelUp(4, pLevel.point, '气血+3')).not.toThrow();
    expect(pLevel.reads).toEqual({ x: 1, y: 1 });

    const pSwapFrom = makeSingleReadPoint(966, 334);
    const pSwapTo = makeSingleReadPoint(780, 312);
    expect(() =>
      vfx.triggerUnitSwap('foe_swap_once', 'in', {
        fromPos: pSwapFrom.point,
        toPos: pSwapTo.point,
      }),
    ).not.toThrow();
    expect(pSwapFrom.reads).toEqual({ x: 1, y: 1 });
    expect(pSwapTo.reads).toEqual({ x: 1, y: 1 });
  });

  it('P1-2: caps 500k-char sourceId/targetId/unitId/bossUid to <= 128 chars before flash maps and template seeds', () => {
    const vfx = new BattleVfxDirector();
    const internals = vfx as unknown as {
      lastShownUnitHitFlashMs: Map<string, number>;
      lastShownImpactFlashByTargetMs: Map<string, number>;
      unitMotions: Array<{ unitId: string }>;
      stageEffects: Array<{ targetId: string | null }>;
    };

    const hugeSrc = `src_${'S'.repeat(500_000)}`;
    const hugeTgt = `tgt_${'T'.repeat(500_000)}`;
    const hugeDefeat = `def_${'D'.repeat(500_000)}`;
    const hugeBoss = `bos_${'B'.repeat(500_000)}`;
    const hugeSwap = `swp_${'W'.repeat(500_000)}`;

    const t0 = performance.now();
    vfx.trigger(
      makeEvent({
        id: 'ev_huge_unit_ids',
        kind: 'crit',
        sourceId: hugeSrc,
        targetId: hugeTgt,
        value: 42,
      }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'fire',
      },
    );
    vfx.update(0.02);

    for (let i = 0; i < 10; i += 1) {
      vfx.triggerUnitDefeat(hugeDefeat, BATTLE_STAGE_SLOTS.foeFront);
      vfx.triggerBossChargeInterrupt(hugeBoss, BATTLE_STAGE_SLOTS.foeFront);
      vfx.triggerUnitSwap(hugeSwap, 'in');
    }
    vfx.update(0.02);
    const elapsedMs = performance.now() - t0;

    expect(elapsedMs).toBeLessThan(100);
    expect(internals.lastShownUnitHitFlashMs.size).toBeGreaterThan(0);
    expect(internals.lastShownImpactFlashByTargetMs.size).toBeGreaterThan(0);

    for (const key of internals.lastShownUnitHitFlashMs.keys()) {
      expect(key.length).toBeLessThanOrEqual(128);
    }
    for (const key of internals.lastShownImpactFlashByTargetMs.keys()) {
      expect(key.length).toBeLessThanOrEqual(128);
    }
    for (const m of internals.unitMotions) {
      expect(m.unitId.length).toBeLessThanOrEqual(128);
    }
    for (const fx of internals.stageEffects) {
      if (fx.targetId !== null) {
        expect(fx.targetId.length).toBeLessThanOrEqual(128);
      }
    }
  });

  it('P1-3: draw() survives throwing ctx.lineCap and ctx.miterLimit getters on the useTransformReset path with butt/10 fallbacks', () => {
    const vfx = new BattleVfxDirector({ calloutClarity: false });
    vfx.trigger(makeEvent({ id: 'ev_linecap_1', kind: 'corrode_tick', targetId: 'foe_1', label: '蚀 -12' }), {
      targetPos: BATTLE_STAGE_SLOTS.foeFront,
    });
    vfx.trigger(makeEvent({ id: 'ev_linecap_2', kind: 'ember_recoil', targetId: 'ally_1', label: '燃血 -8' }), {
      targetPos: BATTLE_STAGE_SLOTS.allyFront,
    });
    vfx.update(0.05);

    const assignedLineCaps: string[] = [];
    const assignedMiterLimits: number[] = [];
    const baseRec = createVfxMockCtx();
    const raw = baseRec.ctx as unknown as Record<string, unknown>;
    raw.getTransform = () => ({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 });
    Object.defineProperty(raw, 'lineCap', {
      configurable: true,
      get() {
        throw new Error('throwing ctx.lineCap getter');
      },
      set(val: string) {
        assignedLineCaps.push(val);
      },
    });
    Object.defineProperty(raw, 'miterLimit', {
      configurable: true,
      get() {
        throw new Error('throwing ctx.miterLimit getter');
      },
      set(val: number) {
        assignedMiterLimits.push(val);
      },
    });

    expect(() => vfx.draw(baseRec.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay')).not.toThrow();
    expect(baseRec.drawnTexts.length).toBeGreaterThanOrEqual(2);
    expect(assignedLineCaps).toContain('butt');
    expect(assignedMiterLimits).toContain(10);
  });

  it('P2-1: triggerLevelUp bounds oversized statsNote BEFORE trim() and caps callout text length <= 96', () => {
    const vfx = new BattleVfxDirector();
    const internals = vfx as unknown as {
      callouts: Array<{ text: string; tier: string }>;
    };

    const hugeSpacesThenText = `${' '.repeat(200_000)}攻+1`;
    const t0 = performance.now();
    for (let i = 0; i < 20; i += 1) {
      vfx.triggerLevelUp(5, BATTLE_STAGE_SLOTS.allyFront, hugeSpacesThenText);
    }
    const elapsedSpacesMs = performance.now() - t0;
    expect(elapsedSpacesMs).toBeLessThan(80);
    // Bounded prefix of 200k leading spaces trims to empty -> no minor note callout spawned
    expect(internals.callouts.filter((c) => c.tier === 'minor')).toHaveLength(0);

    const hugeNote = `攻+3 · 防+2 ${'Z'.repeat(200_000)}`;
    vfx.triggerLevelUp(6, BATTLE_STAGE_SLOTS.allyFront, hugeNote);
    const minorCallouts = internals.callouts.filter((c) => c.tier === 'minor');
    expect(minorCallouts).toHaveLength(1);
    expect(minorCallouts[0]!.text.length).toBeLessThanOrEqual(96);
    expect(minorCallouts[0]!.text.startsWith('攻+3 · 防+2')).toBe(true);
  });

  it('P2-2: canUseRealCanvasHaloAtlas catches throwing HTMLCanvasElement getter and ensureAtlasContext invokes captured document.createElement strictly once', () => {
    // 1. Throwing globalThis.HTMLCanvasElement getter -> returns false without throwing
    const prevHtmlCanvasDesc = Object.getOwnPropertyDescriptor(globalThis, 'HTMLCanvasElement');
    Object.defineProperty(globalThis, 'HTMLCanvasElement', {
      configurable: true,
      get() {
        throw new Error('throwing HTMLCanvasElement getter');
      },
    });
    try {
      const target = createVfxMockCtx().ctx;
      expect(() => canUseRealCanvasHaloAtlas(target)).not.toThrow();
      expect(canUseRealCanvasHaloAtlas(target)).toBe(false);
    } finally {
      if (prevHtmlCanvasDesc) {
        Object.defineProperty(globalThis, 'HTMLCanvasElement', prevHtmlCanvasDesc);
      } else {
        Reflect.deleteProperty(globalThis, 'HTMLCanvasElement');
      }
    }

    // 2. TOCTOU document.createElement getter: returns valid factory on 1st read, throws on 2nd read
    const prevDocDesc = Object.getOwnPropertyDescriptor(globalThis, 'document');
    let createElementReads = 0;
    let createElementCalls = 0;
    const offCtx = createHealthyOffscreen2dCtx();
    const fakeDoc = {
      get createElement(): (tag: string) => unknown {
        createElementReads += 1;
        if (createElementReads > 1) {
          throw new Error('TOCTOU double read on document.createElement');
        }
        return function (this: unknown, tag: string): unknown {
          expect(this).toBe(fakeDoc);
          createElementCalls += 1;
          if (tag !== 'canvas') {
            return {};
          }
          return {
            width: 0,
            height: 0,
            getContext: (kind: string) => (kind === '2d' ? offCtx : null),
          };
        };
      },
    };
    Object.defineProperty(globalThis, 'document', {
      value: fakeDoc,
      configurable: true,
      writable: true,
    });
    try {
      const target = createVfxMockCtx().ctx;
      const atlas = createHaloTextAtlas();
      let ok = false;
      expect(() => {
        ok = atlas.tryDrawHaloText(target, makeHaloParams({ text: '单次创建' }));
      }).not.toThrow();
      expect(ok).toBe(true);
      expect(createElementReads).toBe(1);
      expect(createElementCalls).toBe(1);
    } finally {
      if (prevDocDesc) {
        Object.defineProperty(globalThis, 'document', prevDocDesc);
      } else {
        Reflect.deleteProperty(globalThis, 'document');
      }
    }
  });

  it('P2-3: enforces explicit 256-entry LRU eviction cap on TEXT_WIDTH_CACHE and shelf-reset maxEntries cap on HaloTextAtlas', () => {
    // 1. Explicit TEXT_WIDTH_CACHE 256-entry LRU eviction cap verification
    const vfx = new BattleVfxDirector({ calloutClarity: false });
    vfx.trigger(makeEvent({ id: 'lru_seed', kind: 'corrode_tick', label: 'lbl_000' }), {
      targetPos: BATTLE_STAGE_SLOTS.foeFront,
    });
    vfx.update(0.05);

    const internals = vfx as unknown as {
      callouts: Array<{
        text: string;
        cachedText?: string;
        cachedTextWidth?: number;
        cachedFont?: string;
        cachedCtxToken?: number;
      }>;
    };
    const callout = internals.callouts[0]!;
    const rec = createVfxMockCtx();

    const drawLabel = (label: string): void => {
      callout.text = label;
      callout.cachedTextWidth = undefined;
      callout.cachedText = undefined;
      callout.cachedFont = undefined;
      callout.cachedCtxToken = undefined;
      vfx.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
    };

    // Populate exactly 256 distinct entries (lbl_000 .. lbl_255)
    for (let i = 0; i < 256; i += 1) {
      drawLabel(`lbl_${String(i).padStart(3, '0')}`);
    }
    expect(rec.measuredTexts).toHaveLength(256);

    // Touch lbl_000 -> cache HIT (0 new measureText calls), promotes lbl_000 to MRU (making lbl_001 LRU)
    drawLabel('lbl_000');
    expect(rec.measuredTexts).toHaveLength(256);

    // Insert 257th distinct entry (lbl_256) -> evicts LRU entry (lbl_001), keeping cache capped at 256
    drawLabel('lbl_256');
    expect(rec.measuredTexts).toHaveLength(257);

    // lbl_000 was promoted to MRU -> still a cache HIT!
    drawLabel('lbl_000');
    expect(rec.measuredTexts).toHaveLength(257);

    // lbl_001 was evicted -> cache MISS triggers measureText!
    drawLabel('lbl_001');
    expect(rec.measuredTexts).toHaveLength(258);
    expect(rec.measuredTexts[257]).toBe('lbl_001');

    // 2. Explicit HaloTextAtlas maxEntries shelf-reset cap verification
    activeDom = installMockDom();
    const target = createVfxMockCtx().ctx;
    const boundedAtlas = createHaloTextAtlas({ width: 512, height: 512, maxEntries: 3 });
    expect(boundedAtlas.maxEntries).toBe(3);

    for (let i = 0; i < 3; i += 1) {
      expect(boundedAtlas.tryDrawHaloText(target, makeHaloParams({ text: `项${i}` }))).toBe(true);
    }
    expect(boundedAtlas.getStats().entries).toBe(3);
    expect(boundedAtlas.getStats().resets).toBe(0);

    // 4th distinct label triggers shelf reset, capping entries <= maxEntries
    expect(boundedAtlas.tryDrawHaloText(target, makeHaloParams({ text: '项3' }))).toBe(true);
    expect(boundedAtlas.getStats().resets).toBe(1);
    expect(boundedAtlas.getStats().entries).toBe(1);
    expect(activeDom.createdCanvases).toHaveLength(1);
  });
});
