import { afterEach, describe, expect, it } from 'vitest';

import { BATTLE_STAGE_SLOTS, VIEWPORT } from '../src/render/coords';
import { BattleVfxDirector, type VfxTriggerContext } from '../src/render/vfx';
import type { BattleEventView } from '../src/ui/viewModel';

interface StubOffscreenCanvas {
  width: number;
  height: number;
  getContext: (kind: string) => unknown;
}

interface BossVignetteCacheInternals {
  bossVignetteCache: { canvas: StubOffscreenCanvas; w: number; h: number } | null;
  vignetteOffscreenFailures: number;
}

function getVignetteInternals(director: BattleVfxDirector): BossVignetteCacheInternals {
  return director as unknown as BossVignetteCacheInternals;
}

interface RecordedOp {
  readonly op: string;
  readonly alpha: number;
  readonly fillStyle: unknown;
  readonly rectW?: number;
  readonly rectH?: number;
}

interface MockDrawContextOptions {
  readonly initialAlpha?: number;
  readonly restoreAlpha?: boolean;
  readonly shouldThrowDrawImage?: () => boolean;
  readonly omitCreateRadialGradient?: boolean;
}

interface MockDrawContext {
  readonly ctx: CanvasRenderingContext2D;
  readonly ops: RecordedOp[];
  readonly drawnSources: unknown[];
  getDrawImageAttempts: () => number;
  getDrawImageSuccesses: () => number;
  getRadialGradientCalls: () => number;
  getSaveDepth: () => number;
  getMinSaveDepth: () => number;
}

function createMockDrawContext(options: MockDrawContextOptions = {}): MockDrawContext {
  const restoreAlpha = options.restoreAlpha ?? true;
  const ops: RecordedOp[] = [];
  const drawnSources: unknown[] = [];

  let globalAlpha = options.initialAlpha ?? 1;
  let fillStyle: unknown = '#0E1422';
  let strokeStyle: unknown = '#0E1422';
  let saveDepth = 0;
  let minSaveDepth = 0;
  let drawImageAttempts = 0;
  let drawImageSuccesses = 0;
  let radialGradientCalls = 0;
  const alphaStack: number[] = [];

  const noop = (): void => {};
  const grad = { addColorStop: noop };

  const raw: Record<string, unknown> = {
    get globalAlpha() {
      return globalAlpha;
    },
    set globalAlpha(v: number) {
      globalAlpha = v;
    },
    get fillStyle() {
      return fillStyle;
    },
    set fillStyle(v: unknown) {
      fillStyle = v;
    },
    get strokeStyle() {
      return strokeStyle;
    },
    set strokeStyle(v: unknown) {
      strokeStyle = v;
    },
    font: '600 12px sans-serif',
    textAlign: 'left',
    textBaseline: 'middle',
    lineWidth: 1,
    lineJoin: 'miter',
    lineCap: 'butt',
    miterLimit: 10,
    lineDashOffset: 0,
    globalCompositeOperation: 'source-over',
    save: () => {
      saveDepth += 1;
      alphaStack.push(globalAlpha);
    },
    restore: () => {
      saveDepth -= 1;
      if (saveDepth < minSaveDepth) {
        minSaveDepth = saveDepth;
      }
      const prev = alphaStack.pop();
      if (restoreAlpha && prev !== undefined) {
        globalAlpha = prev;
      }
    },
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
    fill: noop,
    stroke: noop,
    fillText: noop,
    strokeText: noop,
    measureText: (text: string) => ({ width: text.length * 10 }),
    createLinearGradient: () => grad,
    drawImage: (source: unknown) => {
      drawImageAttempts += 1;
      if (options.shouldThrowDrawImage?.()) {
        throw new Error('drawImage rejected offscreen surface');
      }
      drawImageSuccesses += 1;
      drawnSources.push(source);
      ops.push({ op: 'drawImage', alpha: globalAlpha, fillStyle });
    },
    fillRect: (_x: number, _y: number, w: number, h: number) => {
      ops.push({ op: 'fillRect', alpha: globalAlpha, fillStyle, rectW: w, rectH: h });
    },
  };

  if (!options.omitCreateRadialGradient) {
    raw.createRadialGradient = () => {
      radialGradientCalls += 1;
      return grad;
    };
  }

  return {
    ctx: raw as unknown as CanvasRenderingContext2D,
    ops,
    drawnSources,
    getDrawImageAttempts: () => drawImageAttempts,
    getDrawImageSuccesses: () => drawImageSuccesses,
    getRadialGradientCalls: () => radialGradientCalls,
    getSaveDepth: () => saveDepth,
    getMinSaveDepth: () => minSaveDepth,
  };
}

function createHealthyOffscreenCtx(): CanvasRenderingContext2D {
  return {
    fillStyle: '',
    clearRect() {},
    fillRect() {},
    createRadialGradient() {
      return { addColorStop() {} };
    },
  } as unknown as CanvasRenderingContext2D;
}

function makeBossIntroEvent(): BattleEventView {
  return {
    id: 'ev_boss_intro_r93_2',
    kind: 'boss_intro',
    sourceId: 'foe_boss',
    targetId: 'foe_boss',
    value: 0,
    effectiveness: 'neutral',
    label: '渊蚀守坛 · 渊蚀兽',
  };
}

function makeVfxContext(): VfxTriggerContext {
  return {
    sourcePos: BATTLE_STAGE_SLOTS.allyFront,
    targetPos: BATTLE_STAGE_SLOTS.foeFront,
    codexButtonPos: { x: 1120, y: 620 },
    element: 'water',
  };
}

function startActiveBossIntro(director: BattleVfxDirector, dtSec = 0.16): void {
  director.trigger(makeBossIntroEvent(), makeVfxContext());
  director.update(dtSec);
}

const originalDocumentDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'document');

function setGlobalDocument(value: unknown): void {
  Object.defineProperty(globalThis, 'document', {
    value,
    configurable: true,
    writable: true,
    enumerable: true,
  });
}

afterEach(() => {
  if (originalDocumentDescriptor) {
    Object.defineProperty(globalThis, 'document', originalDocumentDescriptor);
  } else {
    Reflect.deleteProperty(globalThis, 'document');
  }
});

describe('R93-2 [P1]: drawBossIntro ctx.drawImage failure cleanup & offscreen circuit breaker', () => {
  it('(a) detaches bossVignetteCache, zeroes failed canvas backing store, restores globalAlpha, and falls back to radial gradient on first drawImage throw', () => {
    const created: StubOffscreenCanvas[] = [];
    setGlobalDocument({
      createElement: (tag: string) => {
        if (tag.toLowerCase() !== 'canvas') return {};
        const canvas: StubOffscreenCanvas = {
          width: 0,
          height: 0,
          getContext: (kind: string) => (kind === '2d' ? createHealthyOffscreenCtx() : null),
        };
        created.push(canvas);
        return canvas;
      },
    });

    const vfx = new BattleVfxDirector();
    const internals = getVignetteInternals(vfx);

    // Prewarm first to also cover pre-cached canvas failing on first drawImage.
    vfx.prewarm(VIEWPORT.width, VIEWPORT.height);
    expect(created).toHaveLength(1);
    expect(created[0]!.width).toBe(VIEWPORT.width);
    expect(created[0]!.height).toBe(VIEWPORT.height);
    expect(internals.bossVignetteCache).not.toBeNull();

    startActiveBossIntro(vfx, 0.14); // age = 140ms (< 350ms ramp, vignetteAlpha / 0.72 < 1)

    const mock = createMockDrawContext({
      initialAlpha: 0.65,
      restoreAlpha: false,
      shouldThrowDrawImage: () => true,
    });

    expect(() => vfx.draw(mock.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay')).not.toThrow();

    // Cache detached and failed offscreen backing store zeroed immediately.
    expect(created).toHaveLength(1);
    expect(internals.bossVignetteCache).toBeNull();
    expect(created[0]!.width).toBe(0);
    expect(created[0]!.height).toBe(0);
    expect(internals.vignetteOffscreenFailures).toBe(1);

    // Attempted drawImage once, fell back cleanly to radial gradient fill without alpha corruption.
    expect(mock.getDrawImageAttempts()).toBe(1);
    expect(mock.getDrawImageSuccesses()).toBe(0);
    expect(mock.getRadialGradientCalls()).toBeGreaterThanOrEqual(1);
    const vignetteFills = mock.ops.filter(
      (op) => op.op === 'fillRect' && op.rectW === VIEWPORT.width && op.rectH === VIEWPORT.height,
    );
    expect(vignetteFills).toHaveLength(1);
    expect(vignetteFills[0]!.alpha).toBeCloseTo(0.65, 6);
    expect(mock.ctx.globalAlpha).toBeCloseTo(0.65, 6);
    expect(mock.getSaveDepth()).toBe(0);
    expect(mock.getMinSaveDepth()).toBe(0);
  });

  it('(a-edge) survives hostile width/height setters when zeroing the failed offscreen canvas during drawImage catch', () => {
    let observedHeight = -1;
    setGlobalDocument({
      createElement: () => {
        let w = 0;
        let h = 0;
        return {
          get width() {
            return w;
          },
          set width(next: number) {
            if (next === 0 && w > 0) {
              throw new Error('hostile width zeroing');
            }
            w = next;
          },
          get height() {
            return h;
          },
          set height(next: number) {
            h = next;
            observedHeight = next;
          },
          getContext: (kind: string) => (kind === '2d' ? createHealthyOffscreenCtx() : null),
        };
      },
    });

    const vfx = new BattleVfxDirector();
    const internals = getVignetteInternals(vfx);
    startActiveBossIntro(vfx, 0.14);

    const mock = createMockDrawContext({
      initialAlpha: 0.7,
      restoreAlpha: false,
      shouldThrowDrawImage: () => true,
    });

    expect(() => vfx.draw(mock.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay')).not.toThrow();
    expect(internals.bossVignetteCache).toBeNull();
    expect(internals.vignetteOffscreenFailures).toBe(1);
    expect(observedHeight).toBe(0);
    expect(mock.ctx.globalAlpha).toBeCloseTo(0.7, 6);
    expect(mock.getSaveDepth()).toBe(0);
    expect(
      mock.ops.some(
        (op) => op.op === 'fillRect' && op.rectW === VIEWPORT.width && op.rectH === VIEWPORT.height,
      ),
    ).toBe(true);
  });

  it('(b) latches circuit breaker after 5 consecutive drawImage throws even when createElement succeeds, with 0 allocations and 0 drawImage attempts from frame 6 onward', () => {
    const created: StubOffscreenCanvas[] = [];
    setGlobalDocument({
      createElement: (tag: string) => {
        if (tag.toLowerCase() !== 'canvas') return {};
        const canvas: StubOffscreenCanvas = {
          width: 0,
          height: 0,
          getContext: (kind: string) => (kind === '2d' ? createHealthyOffscreenCtx() : null),
        };
        created.push(canvas);
        return canvas;
      },
    });

    const vfx = new BattleVfxDirector();
    const internals = getVignetteInternals(vfx);
    startActiveBossIntro(vfx, 0.2);

    // Frames 1..5: createElement succeeds, drawImage throws -> each canvas is detached, zeroed, and counted.
    for (let frame = 1; frame <= 5; frame += 1) {
      const mock = createMockDrawContext({
        initialAlpha: 0.8,
        restoreAlpha: false,
        shouldThrowDrawImage: () => true,
      });
      expect(
        () => vfx.draw(mock.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay'),
        `failing frame ${frame}`,
      ).not.toThrow();
      expect(created, `allocation count after failing frame ${frame}`).toHaveLength(frame);
      expect(created[frame - 1]!.width, `frame ${frame} canvas width zeroed`).toBe(0);
      expect(created[frame - 1]!.height, `frame ${frame} canvas height zeroed`).toBe(0);
      expect(internals.bossVignetteCache, `frame ${frame} cache detached`).toBeNull();
      expect(mock.getDrawImageAttempts(), `frame ${frame} attempted drawImage once`).toBe(1);
      expect(mock.getRadialGradientCalls(), `frame ${frame} drew radial fallback`).toBeGreaterThanOrEqual(1);
      expect(mock.ctx.globalAlpha, `frame ${frame} globalAlpha restored`).toBeCloseTo(0.8, 6);
      expect(mock.getSaveDepth(), `frame ${frame} saveDepth balanced`).toBe(0);
    }

    expect(created).toHaveLength(5);
    expect(internals.vignetteOffscreenFailures).toBe(5);

    // Frames 6..15: breaker is latched -> 0 createElement allocations, 0 drawImage attempts, clean direct fallback.
    for (let frame = 6; frame <= 15; frame += 1) {
      const mock = createMockDrawContext({
        initialAlpha: 0.8,
        restoreAlpha: false,
        shouldThrowDrawImage: () => true,
      });
      expect(
        () => vfx.draw(mock.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay'),
        `latched frame ${frame}`,
      ).not.toThrow();
      expect(mock.getDrawImageAttempts(), `latched frame ${frame}: 0 drawImage attempts`).toBe(0);
      expect(mock.getRadialGradientCalls(), `latched frame ${frame}: direct radial fallback`).toBeGreaterThanOrEqual(1);
      expect(
        mock.ops.some(
          (op) => op.op === 'fillRect' && op.rectW === VIEWPORT.width && op.rectH === VIEWPORT.height,
        ),
        `latched frame ${frame}: vignette fillRect drawn`,
      ).toBe(true);
      expect(mock.ctx.globalAlpha, `latched frame ${frame}: globalAlpha preserved`).toBeCloseTo(0.8, 6);
      expect(mock.getSaveDepth(), `latched frame ${frame}: saveDepth balanced`).toBe(0);
    }

    expect(created, '0 new canvases created after 5-failure latch').toHaveLength(5);
    expect(internals.bossVignetteCache).toBeNull();

    // clear(false) must NOT clear the latched breaker; prewarm & draw still perform 0 allocations / 0 drawImage.
    vfx.clear(false);
    vfx.prewarm(VIEWPORT.width, VIEWPORT.height);
    expect(created, 'clear(false) + prewarm allocates 0 canvases while latched').toHaveLength(5);
    startActiveBossIntro(vfx, 0.2);
    const afterSoftClear = createMockDrawContext({ shouldThrowDrawImage: () => false });
    vfx.draw(afterSoftClear.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
    expect(created, 'clear(false) keeps latch active during draw').toHaveLength(5);
    expect(afterSoftClear.getDrawImageAttempts()).toBe(0);
  });

  it('(b-mixed) shares consecutive failure budget across offscreen-bake failures and drawImage failures without resetting on bake alone', () => {
    let bakeFailuresRemaining = 2;
    const created: StubOffscreenCanvas[] = [];
    setGlobalDocument({
      createElement: () => {
        const failBake = bakeFailuresRemaining > 0;
        if (failBake) {
          bakeFailuresRemaining -= 1;
        }
        const canvas: StubOffscreenCanvas = {
          width: 0,
          height: 0,
          getContext: (kind: string) =>
            kind === '2d' && !failBake ? createHealthyOffscreenCtx() : null,
        };
        created.push(canvas);
        return canvas;
      },
    });

    const vfx = new BattleVfxDirector();
    const internals = getVignetteInternals(vfx);
    startActiveBossIntro(vfx, 0.2);

    // 2 getContext(null) bake failures + 3 drawImage failures = 5 total -> latches!
    for (let i = 0; i < 5; i += 1) {
      const mock = createMockDrawContext({ shouldThrowDrawImage: () => true });
      vfx.draw(mock.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
    }
    expect(created).toHaveLength(5);
    expect(internals.vignetteOffscreenFailures).toBe(5);
    for (const c of created) {
      expect(c.width).toBe(0);
      expect(c.height).toBe(0);
    }

    // Frame 6: already latched -> 0 allocations, 0 drawImage attempts.
    const frame6 = createMockDrawContext({ shouldThrowDrawImage: () => true });
    vfx.draw(frame6.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
    expect(created).toHaveLength(5);
    expect(frame6.getDrawImageAttempts()).toBe(0);
  });

  it('(c) resets failure counter on drawImage recovery after transient failures and reuses the healthy cache without latching', () => {
    const created: StubOffscreenCanvas[] = [];
    setGlobalDocument({
      createElement: () => {
        const canvas: StubOffscreenCanvas = {
          width: 0,
          height: 0,
          getContext: (kind: string) => (kind === '2d' ? createHealthyOffscreenCtx() : null),
        };
        created.push(canvas);
        return canvas;
      },
    });

    const vfx = new BattleVfxDirector();
    const internals = getVignetteInternals(vfx);
    startActiveBossIntro(vfx, 0.2);

    // 1) Single transient drawImage throw -> detaches & zeroes canvas #1.
    const fail1 = createMockDrawContext({ shouldThrowDrawImage: () => true });
    vfx.draw(fail1.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
    expect(created).toHaveLength(1);
    expect(created[0]!.width).toBe(0);
    expect(created[0]!.height).toBe(0);
    expect(internals.bossVignetteCache).toBeNull();
    expect(internals.vignetteOffscreenFailures).toBe(1);

    // 2) Next frame drawImage succeeds -> rebuilds canvas #2, resets failure count to 0, and reuses canvas #2!
    const ok1 = createMockDrawContext({ shouldThrowDrawImage: () => false });
    vfx.draw(ok1.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
    expect(created).toHaveLength(2);
    expect(internals.vignetteOffscreenFailures).toBe(0);
    expect(internals.bossVignetteCache?.canvas).toBe(created[1]);
    expect(ok1.getDrawImageSuccesses()).toBe(1);
    expect(ok1.drawnSources).toEqual([created[1]]);

    // Subsequent healthy frames reuse canvas #2 with 0 extra allocations.
    for (let i = 0; i < 4; i += 1) {
      const reuse = createMockDrawContext({ shouldThrowDrawImage: () => false });
      vfx.draw(reuse.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
      expect(reuse.getDrawImageSuccesses()).toBe(1);
      expect(reuse.drawnSources).toEqual([created[1]]);
    }
    expect(created).toHaveLength(2);

    // 3) Prove recovery truly reset the counter to 0:
    //    4 consecutive drawImage failures -> 1 success -> 4 more consecutive failures -> 1 success (never latches!).
    for (let burst = 0; burst < 2; burst += 1) {
      for (let f = 0; f < 4; f += 1) {
        const bad = createMockDrawContext({ shouldThrowDrawImage: () => true });
        vfx.draw(bad.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
        expect(bad.getDrawImageAttempts(), `burst ${burst} fail ${f + 1}`).toBe(1);
      }
      expect(internals.vignetteOffscreenFailures, `burst ${burst} reached 4 failures`).toBe(4);
      const recover = createMockDrawContext({ shouldThrowDrawImage: () => false });
      vfx.draw(recover.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
      expect(recover.getDrawImageSuccesses(), `burst ${burst} recovered on 5th attempt`).toBe(1);
      expect(internals.vignetteOffscreenFailures, `burst ${burst} reset counter to 0`).toBe(0);
      expect(internals.bossVignetteCache).not.toBeNull();
    }
  });

  it('(d) recovers from drawImage-latched circuit breaker via either document.createElement factory swap or clear(true)', () => {
    // Subcase 1: Recovery via document.createElement factory swap (without clear(true))
    {
      const factoryACanvases: StubOffscreenCanvas[] = [];
      setGlobalDocument({
        createElement: () => {
          const canvas: StubOffscreenCanvas = {
            width: 0,
            height: 0,
            getContext: (kind: string) => (kind === '2d' ? createHealthyOffscreenCtx() : null),
          };
          factoryACanvases.push(canvas);
          return canvas;
        },
      });

      const vfx = new BattleVfxDirector();
      const internals = getVignetteInternals(vfx);
      startActiveBossIntro(vfx, 0.2);

      // Trigger 5 consecutive drawImage throws + 2 extra latched frames
      for (let i = 0; i < 7; i += 1) {
        const bad = createMockDrawContext({ shouldThrowDrawImage: () => true });
        vfx.draw(bad.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
      }
      expect(factoryACanvases).toHaveLength(5);
      expect(internals.vignetteOffscreenFailures).toBe(5);

      // Swap document.createElement to a new factory B -> breaker resets immediately without clear(true)
      const factoryBCanvases: StubOffscreenCanvas[] = [];
      setGlobalDocument({
        createElement: () => {
          const canvas: StubOffscreenCanvas = {
            width: 0,
            height: 0,
            getContext: (kind: string) => (kind === '2d' ? createHealthyOffscreenCtx() : null),
          };
          factoryBCanvases.push(canvas);
          return canvas;
        },
      });

      const okAfterSwap = createMockDrawContext({ shouldThrowDrawImage: () => false });
      vfx.draw(okAfterSwap.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
      expect(factoryBCanvases).toHaveLength(1);
      expect(okAfterSwap.getDrawImageSuccesses()).toBe(1);
      expect(okAfterSwap.drawnSources).toEqual([factoryBCanvases[0]]);
      expect(internals.bossVignetteCache?.canvas).toBe(factoryBCanvases[0]);
      expect(internals.vignetteOffscreenFailures).toBe(0);

      // Next frame reuses factory B's cached canvas cleanly
      const reuseAfterSwap = createMockDrawContext({ shouldThrowDrawImage: () => false });
      vfx.draw(reuseAfterSwap.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
      expect(factoryBCanvases).toHaveLength(1);
      expect(reuseAfterSwap.getDrawImageSuccesses()).toBe(1);
    }

    // Subcase 2: Recovery via clear(true) on the same document.createElement factory
    {
      const sameFactoryCanvases: StubOffscreenCanvas[] = [];
      setGlobalDocument({
        createElement: () => {
          const canvas: StubOffscreenCanvas = {
            width: 0,
            height: 0,
            getContext: (kind: string) => (kind === '2d' ? createHealthyOffscreenCtx() : null),
          };
          sameFactoryCanvases.push(canvas);
          return canvas;
        },
      });

      const vfx = new BattleVfxDirector();
      const internals = getVignetteInternals(vfx);
      startActiveBossIntro(vfx, 0.2);

      for (let i = 0; i < 7; i += 1) {
        const bad = createMockDrawContext({ shouldThrowDrawImage: () => true });
        vfx.draw(bad.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
      }
      expect(sameFactoryCanvases).toHaveLength(5);
      expect(internals.vignetteOffscreenFailures).toBe(5);

      vfx.clear(true);
      expect(internals.vignetteOffscreenFailures).toBe(0);
      expect(internals.bossVignetteCache).toBeNull();

      startActiveBossIntro(vfx, 0.2);
      const okAfterClear = createMockDrawContext({ shouldThrowDrawImage: () => false });
      vfx.draw(okAfterClear.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
      expect(sameFactoryCanvases).toHaveLength(6);
      expect(okAfterClear.getDrawImageSuccesses()).toBe(1);
      expect(okAfterClear.drawnSources).toEqual([sameFactoryCanvases[5]]);
      expect(internals.bossVignetteCache?.canvas).toBe(sameFactoryCanvases[5]);
      expect(internals.vignetteOffscreenFailures).toBe(0);

      // Subsequent clear(true) zeroes and releases the recovered canvas cleanly
      vfx.clear(true);
      expect(sameFactoryCanvases[5]!.width).toBe(0);
      expect(sameFactoryCanvases[5]!.height).toBe(0);
      expect(internals.bossVignetteCache).toBeNull();
    }
  });
});
