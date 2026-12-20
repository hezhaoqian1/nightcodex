import { afterEach, describe, expect, it } from 'vitest';

import { BATTLE_STAGE_SLOTS, VIEWPORT } from '../src/render/coords';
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
