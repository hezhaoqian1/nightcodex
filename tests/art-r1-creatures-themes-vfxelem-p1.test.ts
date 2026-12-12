import { afterEach, describe, expect, it } from 'vitest';
import {
  disposeCreatureCaches,
  drawCreature,
  prewarmCreatureRenderer,
  type CreatureRenderSpec,
} from '../src/render/creatures';
import {
  drawThemedFloorSurface,
  drawThemedWallCapRelief,
  getFloorTheme,
  type CorridorAxis,
  type FloorNumber,
} from '../src/render/floorThemes';
import type { ClanId, ElementId } from '../src/render/palette';
import {
  drawAoeSweepEffect,
  drawCastSigil,
  drawElementProjectile,
  drawElementResidue,
  drawEarthStrike,
  drawFireStrike,
  drawMetalStrike,
  drawUltimateSealRing,
  drawWaterStrike,
  drawWoodStrike,
  getElementalDrawOptions,
  traceEllipseSafe,
  type ElementalEffectView,
} from '../src/render/vfxElements';

// =============================================================================
// Minimal / Fault-Injecting Canvas2D Recorders
// =============================================================================

interface MinimalCanvasOptions {
  readonly omitEllipse?: boolean;
  readonly omitSetLineDash?: boolean;
  readonly omitQuadraticCurveTo?: boolean;
  readonly omitBezierCurveTo?: boolean;
  readonly omitRect?: boolean;
  readonly omitStrokeRect?: boolean;
  readonly omitClip?: boolean;
  readonly throwOnSetLineDash?: boolean;
  readonly throwOnMethod?: 'stroke' | 'fill' | 'arc' | 'translate' | 'rotate';
  readonly throwAfterCalls?: number;
}

interface MinimalCanvasHandle {
  readonly ctx: CanvasRenderingContext2D;
  readonly ops: string[];
  readonly drawOps: string[];
  readonly nonFinite: string[];
  readonly shadowBlurWrites: number[];
  readonly getSaveDepth: () => number;
  readonly reset: () => void;
}

function createMinimalCanvas(opts: MinimalCanvasOptions = {}): MinimalCanvasHandle {
  const ops: string[] = [];
  const drawOps: string[] = [];
  const nonFinite: string[] = [];
  const shadowBlurWrites: number[] = [];
  let saveDepth = 0;
  let methodCallCount = 0;
  let shadowBlur = 0;

  const checkFinite = (label: string, values: readonly number[]): void => {
    for (const v of values) {
      if (!Number.isFinite(v)) {
        nonFinite.push(`${label}:${String(v)}`);
      }
    }
  };

  const maybeThrow = (methodName: MinimalCanvasOptions['throwOnMethod']): void => {
    if (opts.throwOnMethod !== methodName) return;
    methodCallCount += 1;
    const threshold = opts.throwAfterCalls ?? 1;
    if (methodCallCount >= threshold) {
      throw new Error(`injected-${methodName}-failure`);
    }
  };

  const raw: Record<string, unknown> = {
    fillStyle: '#12192B',
    strokeStyle: '#12192B',
    lineWidth: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
    miterLimit: 10,
    globalAlpha: 1,
    globalCompositeOperation: 'source-over',
    get shadowBlur() {
      return shadowBlur;
    },
    set shadowBlur(v: number) {
      shadowBlur = v;
      shadowBlurWrites.push(v);
    },
    save(): void {
      saveDepth += 1;
      ops.push('save');
    },
    restore(): void {
      saveDepth -= 1;
      ops.push('restore');
    },
    translate(x: number, y: number): void {
      checkFinite('translate', [x, y]);
      maybeThrow('translate');
      ops.push('translate');
    },
    rotate(a: number): void {
      checkFinite('rotate', [a]);
      maybeThrow('rotate');
      ops.push('rotate');
    },
    scale(x: number, y: number): void {
      checkFinite('scale', [x, y]);
      ops.push('scale');
    },
    setTransform(a: number, b: number, c: number, d: number, e: number, f: number): void {
      checkFinite('setTransform', [a, b, c, d, e, f]);
      ops.push('setTransform');
    },
    clearRect(x: number, y: number, w: number, h: number): void {
      checkFinite('clearRect', [x, y, w, h]);
      ops.push('clearRect');
    },
    beginPath(): void {
      ops.push('beginPath');
    },
    closePath(): void {
      ops.push('closePath');
    },
    moveTo(x: number, y: number): void {
      checkFinite('moveTo', [x, y]);
      ops.push('moveTo');
    },
    lineTo(x: number, y: number): void {
      checkFinite('lineTo', [x, y]);
      ops.push('lineTo');
    },
    arc(x: number, y: number, r: number, sa: number, ea: number): void {
      checkFinite('arc', [x, y, r, sa, ea]);
      maybeThrow('arc');
      ops.push('arc');
    },
    fill(): void {
      maybeThrow('fill');
      ops.push('fill');
      drawOps.push('fill');
    },
    stroke(): void {
      maybeThrow('stroke');
      ops.push('stroke');
      drawOps.push('stroke');
    },
    fillRect(x: number, y: number, w: number, h: number): void {
      checkFinite('fillRect', [x, y, w, h]);
      ops.push('fillRect');
      drawOps.push('fillRect');
    },
    createLinearGradient(x0: number, y0: number, x1: number, y1: number): CanvasGradient {
      checkFinite('createLinearGradient', [x0, y0, x1, y1]);
      return {
        addColorStop(offset: number): void {
          checkFinite('addColorStop', [offset]);
        },
      } as unknown as CanvasGradient;
    },
    createRadialGradient(
      x0: number,
      y0: number,
      r0: number,
      x1: number,
      y1: number,
      r1: number,
    ): CanvasGradient {
      checkFinite('createRadialGradient', [x0, y0, r0, x1, y1, r1]);
      return {
        addColorStop(offset: number): void {
          checkFinite('addColorStop', [offset]);
        },
      } as unknown as CanvasGradient;
    },
  };

  if (!opts.omitEllipse) {
    raw.ellipse = (
      x: number,
      y: number,
      rx: number,
      ry: number,
      rot: number,
      sa: number,
      ea: number,
    ): void => {
      checkFinite('ellipse', [x, y, rx, ry, rot, sa, ea]);
      ops.push('ellipse');
    };
  }
  if (opts.throwOnSetLineDash) {
    raw.setLineDash = (): void => {
      throw new Error('setLineDash unsupported');
    };
  } else if (!opts.omitSetLineDash) {
    raw.setLineDash = (segments: readonly number[]): void => {
      checkFinite('setLineDash', segments);
      ops.push('setLineDash');
    };
  }
  if (!opts.omitQuadraticCurveTo) {
    raw.quadraticCurveTo = (cpx: number, cpy: number, x: number, y: number): void => {
      checkFinite('quadraticCurveTo', [cpx, cpy, x, y]);
      ops.push('quadraticCurveTo');
    };
  }
  if (!opts.omitBezierCurveTo) {
    raw.bezierCurveTo = (
      cp1x: number,
      cp1y: number,
      cp2x: number,
      cp2y: number,
      x: number,
      y: number,
    ): void => {
      checkFinite('bezierCurveTo', [cp1x, cp1y, cp2x, cp2y, x, y]);
      ops.push('bezierCurveTo');
    };
  }
  if (!opts.omitRect) {
    raw.rect = (x: number, y: number, w: number, h: number): void => {
      checkFinite('rect', [x, y, w, h]);
      ops.push('rect');
    };
  }
  if (!opts.omitStrokeRect) {
    raw.strokeRect = (x: number, y: number, w: number, h: number): void => {
      checkFinite('strokeRect', [x, y, w, h]);
      ops.push('strokeRect');
      drawOps.push('strokeRect');
    };
  }
  if (!opts.omitClip) {
    raw.clip = (): void => {
      ops.push('clip');
    };
  }

  return {
    ctx: raw as unknown as CanvasRenderingContext2D,
    ops,
    drawOps,
    nonFinite,
    shadowBlurWrites,
    getSaveDepth: () => saveDepth,
    reset: () => {
      ops.length = 0;
      drawOps.length = 0;
      nonFinite.length = 0;
      shadowBlurWrites.length = 0;
      methodCallCount = 0;
    },
  };
}

let restoreDocument: (() => void) | null = null;

afterEach(() => {
  disposeCreatureCaches();
  if (restoreDocument !== null) {
    restoreDocument();
    restoreDocument = null;
  }
});

// =============================================================================
// [P1-1] src/render/creatures.ts
// =============================================================================

describe('[P1-1] creatures.ts: ctx guards, minimal-mock helpers, save/restore unwinding & prewarm clip', () => {
  const sampleSpec: CreatureRenderSpec = {
    speciesId: 'p1_corrode_01',
    clan: 'corrode',
    element: 'water',
    facing: 'right',
    isBoss: true,
  };

  it('safely no-ops drawCreature when ctx is null, undefined, or non-object', () => {
    expect(() =>
      drawCreature(null as unknown as CanvasRenderingContext2D, sampleSpec, 64, 64, 64, 0),
    ).not.toThrow();
    expect(() =>
      drawCreature(undefined as unknown as CanvasRenderingContext2D, sampleSpec, 64, 64, 64, 0),
    ).not.toThrow();
    expect(() =>
      drawCreature('bad-ctx' as unknown as CanvasRenderingContext2D, sampleSpec, 64, 64, 64, 0),
    ).not.toThrow();
  });

  it('renders all 4 clans (discovered, undiscovered, boss, flash) across diverse genomes on minimal mocks missing ellipse, setLineDash, and quadraticCurveTo', () => {
    const clans: readonly ClanId[] = ['corrode', 'seal', 'echo', 'ember'];
    const elements: readonly ElementId[] = ['metal', 'wood', 'water', 'fire', 'earth'];
    const rec = createMinimalCanvas({
      omitEllipse: true,
      omitSetLineDash: true,
      omitQuadraticCurveTo: true,
      omitBezierCurveTo: true,
    });

    for (const clan of clans) {
      for (let i = 0; i < 16; i += 1) {
        const element = elements[i % elements.length]!;
        const spec: CreatureRenderSpec = {
          speciesId: `p1_minimal_${clan}_${i}`,
          clan,
          element,
          isBoss: i % 4 === 0,
          undiscovered: i % 5 === 1,
          hitFlash: i % 6 === 2 ? 0.65 : 0,
          affixes: i % 3 === 0 ? ['affix_a', 'affix_b'] : undefined,
          facing: i % 2 === 0 ? 'right' : 'left',
        };
        for (const size of [32, 64, 128]) {
          rec.reset();
          expect(() => drawCreature(rec.ctx, spec, 100, 100, size, 1.25)).not.toThrow();
          expect(rec.getSaveDepth()).toBe(0);
          expect(rec.nonFinite).toEqual([]);
          expect(rec.shadowBlurWrites).toEqual([]);
          expect(rec.drawOps.length).toBeGreaterThan(0);
        }
      }
    }
  });

  it('degrades cleanly without throwing or leaking saveDepth when ctx.setLineDash throws', () => {
    const rec = createMinimalCanvas({ throwOnSetLineDash: true });
    const specs: readonly CreatureRenderSpec[] = [
      { speciesId: 'p1_dash_boss', clan: 'corrode', element: 'water', isBoss: true },
      { speciesId: 'p1_dash_undisc', clan: 'echo', element: 'metal', undiscovered: true, isBoss: true },
    ];
    for (const spec of specs) {
      rec.reset();
      expect(() => drawCreature(rec.ctx, spec, 80, 80, 96, 0.5)).not.toThrow();
      expect(rec.getSaveDepth()).toBe(0);
      expect(rec.drawOps.length).toBeGreaterThan(0);
    }
  });

  it('unwinds saveDepth to 0 via try/finally when mid-draw canvas methods throw across shadow, undiscovered, boss, crown, and clan layers', () => {
    const scenarios: ReadonlyArray<{
      readonly label: string;
      readonly spec: CreatureRenderSpec;
      readonly size: number;
      readonly throwOnMethod: MinimalCanvasOptions['throwOnMethod'];
      readonly throwAfterCalls: number;
    }> = [
      {
        label: 'ground-shadow-fill',
        spec: { speciesId: 'p1_unwind_shadow', clan: 'corrode', element: 'water' },
        size: 96,
        throwOnMethod: 'fill',
        throwAfterCalls: 1,
      },
      {
        label: 'undiscovered-hull-stroke',
        spec: { speciesId: 'p1_unwind_undisc', clan: 'corrode', element: 'wood', undiscovered: true },
        size: 96,
        throwOnMethod: 'stroke',
        throwAfterCalls: 1,
      },
      {
        label: 'boss-back-halo-arc',
        spec: { speciesId: 'p1_unwind_boss', clan: 'seal', element: 'earth', isBoss: true },
        size: 128,
        throwOnMethod: 'arc',
        throwAfterCalls: 1,
      },
      {
        label: 'inner-layer-stroke',
        spec: { speciesId: 'p1_unwind_echo', clan: 'echo', element: 'metal', isBoss: true },
        size: 128,
        throwOnMethod: 'stroke',
        throwAfterCalls: 6,
      },
    ];

    for (const sc of scenarios) {
      const rec = createMinimalCanvas({
        throwOnMethod: sc.throwOnMethod,
        throwAfterCalls: sc.throwAfterCalls,
      });
      expect(() => drawCreature(rec.ctx, sc.spec, 96, 96, sc.size, 0.4)).toThrow(
        `injected-${sc.throwOnMethod}-failure`,
      );
      expect(rec.getSaveDepth(), `${sc.label} must unwind saveDepth to 0`).toBe(0);
    }
  });

  it('never paints unclipped geometry onto live targetCtx in prewarmCreatureRenderer when targetCtx lacks clip or rect', () => {
    const specs: readonly CreatureRenderSpec[] = [
      { speciesId: 'p1_prewarm_a', clan: 'ember', element: 'fire' },
      { speciesId: 'p1_prewarm_b', clan: 'seal', element: 'earth', isBoss: true },
    ];

    // Non-DOM: targetCtx missing clip -> 0 draw ops on targetCtx, returns 0
    const noClipTarget = createMinimalCanvas({ omitClip: true });
    const warmedNoClip = prewarmCreatureRenderer(specs, [64, 128], noClipTarget.ctx);
    expect(warmedNoClip).toBe(0);
    expect(noClipTarget.drawOps).toHaveLength(0);
    expect(noClipTarget.getSaveDepth()).toBe(0);

    // Non-DOM: targetCtx missing rect -> 0 draw ops on targetCtx, returns 0
    const noRectTarget = createMinimalCanvas({ omitRect: true });
    const warmedNoRect = prewarmCreatureRenderer(specs, [64, 128], noRectTarget.ctx);
    expect(warmedNoRect).toBe(0);
    expect(noRectTarget.drawOps).toHaveLength(0);
    expect(noRectTarget.getSaveDepth()).toBe(0);

    // With DOM available: falls back to offscreen scratch canvas, leaving targetCtx untouched
    const scratchCanvases: Array<{ width: number; height: number; handle: MinimalCanvasHandle }> = [];
    const prevDoc = Object.getOwnPropertyDescriptor(globalThis, 'document');
    Object.defineProperty(globalThis, 'document', {
      value: {
        createElement(tag: string) {
          if (tag.toLowerCase() !== 'canvas') {
            throw new Error(`Unexpected tag: ${tag}`);
          }
          const handle = createMinimalCanvas();
          const canvas = {
            width: 0,
            height: 0,
            handle,
            getContext(kind: string) {
              return kind === '2d' ? handle.ctx : null;
            },
          };
          scratchCanvases.push(canvas);
          return canvas;
        },
      },
      configurable: true,
      writable: true,
    });
    restoreDocument = () => {
      if (prevDoc === undefined) {
        Reflect.deleteProperty(globalThis, 'document');
      } else {
        Object.defineProperty(globalThis, 'document', prevDoc);
      }
    };

    const domNoClipTarget = createMinimalCanvas({ omitClip: true });
    const warmedDomFallback = prewarmCreatureRenderer(specs, [64, 128], domNoClipTarget.ctx);
    expect(warmedDomFallback).toBe(specs.length);
    expect(domNoClipTarget.drawOps).toHaveLength(0);
    expect(domNoClipTarget.getSaveDepth()).toBe(0);
    expect(scratchCanvases).toHaveLength(1);
    expect(scratchCanvases[0]!.handle.drawOps.length).toBeGreaterThan(0);
    expect(scratchCanvases[0]!.width).toBe(0);
    expect(scratchCanvases[0]!.height).toBe(0);
  });
});

// =============================================================================
// [P1-3] src/render/floorThemes.ts
// =============================================================================

describe('[P1-3] floorThemes.ts: ctx guards & rect-free minimal Canvas2D fallback', () => {
  it('safely no-ops drawThemedFloorSurface and drawThemedWallCapRelief when ctx is null, undefined, or non-object', () => {
    const theme = getFloorTheme(1);
    for (const badCtx of [null, undefined, 42, 'ctx']) {
      expect(() =>
        drawThemedFloorSurface(
          badCtx as unknown as CanvasRenderingContext2D,
          theme,
          1,
          1,
          0,
          0,
          48,
          'none',
        ),
      ).not.toThrow();
      expect(() =>
        drawThemedWallCapRelief(
          badCtx as unknown as CanvasRenderingContext2D,
          theme,
          0,
          0,
          48,
          16,
          1,
          0,
        ),
      ).not.toThrow();
    }
  });

  it('renders all 5 floor surfaces and all wall-cap relief variants cleanly on minimal mocks omitting ctx.rect', () => {
    const floors: readonly FloorNumber[] = [1, 2, 3, 4, 5];
    const axes: readonly CorridorAxis[] = ['none', 'horizontal', 'vertical'];
    const rec = createMinimalCanvas({ omitRect: true });

    for (const floor of floors) {
      const theme = getFloorTheme(floor);
      for (const axis of axes) {
        for (let gy = 0; gy < 6; gy += 1) {
          for (let gx = 0; gx < 6; gx += 1) {
            rec.reset();
            expect(() =>
              drawThemedFloorSurface(rec.ctx, theme, gx, gy, gx * 48, gy * 48, 48, axis),
            ).not.toThrow();
            expect(rec.getSaveDepth()).toBe(0);
            expect(rec.nonFinite).toEqual([]);
            expect(rec.drawOps.length).toBeGreaterThan(0);
          }
        }
      }

      for (const variant of [0, 1]) {
        rec.reset();
        expect(() =>
          drawThemedWallCapRelief(rec.ctx, theme, 16, 16, 48, 16, 1, variant),
        ).not.toThrow();
        expect(rec.getSaveDepth()).toBe(0);
        expect(rec.nonFinite).toEqual([]);
        expect(rec.drawOps.length).toBeGreaterThan(0);
      }
    }
  });

  it('[P2-3] falls back cleanly via traceRectPath + stroke on 4F aqueduct iron-grate tiles when ctx.strokeRect is omitted, while preserving strokeRect when present', () => {
    const theme4 = getFloorTheme(4);
    const control = createMinimalCanvas();
    const grateTiles: Array<{ readonly gx: number; readonly gy: number; readonly baselineStrokes: number }> = [];

    for (let gy = 0; gy < 6; gy += 1) {
      for (let gx = 0; gx < 6; gx += 1) {
        control.reset();
        drawThemedFloorSurface(control.ctx, theme4, gx, gy, gx * 48, gy * 48, 48, 'none');
        const strokeRectCount = control.ops.filter((op) => op === 'strokeRect').length;
        if (strokeRectCount > 0) {
          grateTiles.push({
            gx,
            gy,
            baselineStrokes: control.ops.filter((op) => op === 'stroke').length,
          });
        }
      }
    }

    // Non-vacuous: Floor 4 must emit iron-grate tiles via strokeRect on standard Canvas2D
    expect(grateTiles.length).toBeGreaterThan(0);

    // (a) Omitting strokeRect (with rect present): falls back to beginPath -> traceRectPath(rect) -> stroke
    const noStrokeRect = createMinimalCanvas({ omitStrokeRect: true });
    // (b) Omitting BOTH strokeRect & rect: falls back to beginPath -> traceRectPath(moveTo/lineTo/closePath) -> stroke
    const noStrokeOrRect = createMinimalCanvas({ omitStrokeRect: true, omitRect: true });

    for (const tile of grateTiles) {
      noStrokeRect.reset();
      expect(() =>
        drawThemedFloorSurface(
          noStrokeRect.ctx,
          theme4,
          tile.gx,
          tile.gy,
          tile.gx * 48,
          tile.gy * 48,
          48,
          'none',
        ),
      ).not.toThrow();
      expect(noStrokeRect.getSaveDepth()).toBe(0);
      expect(noStrokeRect.nonFinite).toEqual([]);
      expect(noStrokeRect.ops).not.toContain('strokeRect');
      expect(noStrokeRect.ops).toContain('rect');
      expect(noStrokeRect.ops.filter((op) => op === 'stroke').length).toBe(tile.baselineStrokes + 1);

      noStrokeOrRect.reset();
      expect(() =>
        drawThemedFloorSurface(
          noStrokeOrRect.ctx,
          theme4,
          tile.gx,
          tile.gy,
          tile.gx * 48,
          tile.gy * 48,
          48,
          'none',
        ),
      ).not.toThrow();
      expect(noStrokeOrRect.getSaveDepth()).toBe(0);
      expect(noStrokeOrRect.nonFinite).toEqual([]);
      expect(noStrokeOrRect.ops).not.toContain('strokeRect');
      expect(noStrokeOrRect.ops).not.toContain('rect');
      expect(noStrokeOrRect.ops).toContain('closePath');
      expect(noStrokeOrRect.ops.filter((op) => op === 'stroke').length).toBe(tile.baselineStrokes + 1);
    }
  });
});

// =============================================================================
// [P1-5] src/render/vfxElements.ts
// =============================================================================

describe('[P1-5] vfxElements.ts: residue expiration, entrypoint guards & save/restore unwinding', () => {
  const baseEffect: ElementalEffectView = {
    x: 420,
    y: 260,
    sourceX: 220,
    sourceY: 260,
    spanX: 620,
    spanY: 260,
    ageMs: 120,
    durationMs: 420,
    scale: 1,
    angle: 0.25,
    seedPhase: 0.5,
    color: '#D8DEE9',
    secondaryColor: '#E2A44F',
    element: 'fire',
    isHeavy: false,
    skillTier: 'heavy',
    strikeTiltOffsetRad: 0.2,
    arcCurvature: 18,
  };

  it('renders 0 ops in drawElementResidue when effect is expired or durationMs <= RESIDUE_ONSET_DELAY_MS (e.g. durationMs: 50, ageMs: 55.5)', () => {
    const elements: readonly ElementId[] = ['metal', 'wood', 'water', 'fire', 'earth'];
    const optsList = [
      getElementalDrawOptions(false, false),
      getElementalDrawOptions(true, false),
      getElementalDrawOptions(false, true),
    ];

    for (const element of elements) {
      for (const opts of optsList) {
        const expiredCases: ReadonlyArray<{ readonly durationMs: number; readonly ageMs: number }> = [
          { durationMs: 50, ageMs: 55.5 },
          { durationMs: 55, ageMs: 55.5 },
          { durationMs: 30, ageMs: 55.2 },
          { durationMs: 220, ageMs: 220 },
          { durationMs: 220, ageMs: 260 },
        ];
        for (const c of expiredCases) {
          const rec = createMinimalCanvas();
          drawElementResidue(
            rec.ctx,
            { ...baseEffect, element, durationMs: c.durationMs, ageMs: c.ageMs },
            opts,
          );
          expect(
            rec.ops.length,
            `drawElementResidue(${element}, dur=${c.durationMs}, age=${c.ageMs}) must emit 0 ops`,
          ).toBe(0);
          expect(rec.getSaveDepth()).toBe(0);
        }

        // Control: active residue inside (55ms, durationMs) still renders cleanly
        const activeRec = createMinimalCanvas();
        drawElementResidue(
          activeRec.ctx,
          { ...baseEffect, element, durationMs: 420, ageMs: 140 },
          opts,
        );
        expect(activeRec.drawOps.length).toBeGreaterThan(0);
        expect(activeRec.getSaveDepth()).toBe(0);
      }
    }
  });

  it('safely no-ops all 10 exported draw* entrypoints and traceEllipseSafe on null/undefined ctx, effect, or opts', () => {
    const rec = createMinimalCanvas();
    const opts = getElementalDrawOptions(false, false);
    const bad = null as unknown;

    expect(() => traceEllipseSafe(bad as CanvasRenderingContext2D, 0, 0, 10, 5)).not.toThrow();

    const timedFns = [
      drawCastSigil,
      drawElementProjectile,
      drawElementResidue,
      drawAoeSweepEffect,
    ] as const;

    for (const fn of timedFns) {
      expect(() => fn(bad as CanvasRenderingContext2D, baseEffect, opts)).not.toThrow();
      expect(() => fn(rec.ctx, bad as ElementalEffectView, opts)).not.toThrow();
      expect(() =>
        fn(rec.ctx, baseEffect, bad as ReturnType<typeof getElementalDrawOptions>),
      ).not.toThrow();
    }

    const strikeFns = [
      drawFireStrike,
      drawWaterStrike,
      drawWoodStrike,
      drawMetalStrike,
      drawEarthStrike,
      drawUltimateSealRing,
    ] as const;

    for (const fn of strikeFns) {
      expect(() => fn(bad as CanvasRenderingContext2D, baseEffect, 0.3, 0.5, 0.8, opts)).not.toThrow();
      expect(() => fn(rec.ctx, bad as ElementalEffectView, 0.3, 0.5, 0.8, opts)).not.toThrow();
      expect(() =>
        fn(
          rec.ctx,
          baseEffect,
          0.3,
          0.5,
          0.8,
          bad as ReturnType<typeof getElementalDrawOptions>,
        ),
      ).not.toThrow();
    }

    expect(rec.ops).toHaveLength(0);
    expect(rec.getSaveDepth()).toBe(0);
  });

  it('unwinds saveDepth to 0 via try/finally across traceEllipseSafe and all stateful draw* functions when mid-draw canvas ops throw', () => {
    const opts = getElementalDrawOptions(false, false);
    const rmOpts = getElementalDrawOptions(true, false);

    // 1. traceEllipseSafe fallback (without ctx.ellipse) throwing on arc
    const ellRec = createMinimalCanvas({ omitEllipse: true, throwOnMethod: 'arc' });
    expect(() => traceEllipseSafe(ellRec.ctx, 10, 20, 30, 12)).toThrow('injected-arc-failure');
    expect(ellRec.getSaveDepth()).toBe(0);

    // 2. drawCastSigil (outer + nested metal save)
    for (const [label, el, drawOpts] of [
      ['cast-metal', 'metal', opts],
      ['cast-water', 'water', opts],
      ['cast-rm', 'fire', rmOpts],
    ] as const) {
      const rec = createMinimalCanvas({ throwOnMethod: 'stroke' });
      expect(() => drawCastSigil(rec.ctx, { ...baseEffect, element: el }, drawOpts)).toThrow(
        'injected-stroke-failure',
      );
      expect(rec.getSaveDepth(), `${label} must restore saveDepth to 0`).toBe(0);
    }

    // 3. drawElementProjectile (metal curved/straight, wood curved/straight, earth, reducedMotion)
    for (const [label, eff, drawOpts] of [
      ['proj-metal-curved', { ...baseEffect, element: 'metal' as const, arcCurvature: 18 }, opts],
      ['proj-metal-straight', { ...baseEffect, element: 'metal' as const, arcCurvature: 0 }, opts],
      ['proj-wood-curved', { ...baseEffect, element: 'wood' as const, arcCurvature: 18 }, opts],
      ['proj-wood-straight', { ...baseEffect, element: 'wood' as const, arcCurvature: 0 }, opts],
      ['proj-earth', { ...baseEffect, element: 'earth' as const }, opts],
      ['proj-rm', { ...baseEffect, element: 'fire' as const }, rmOpts],
    ] as const) {
      const rec = createMinimalCanvas({ throwOnMethod: 'stroke' });
      expect(() => drawElementProjectile(rec.ctx, eff, drawOpts)).toThrow(
        'injected-stroke-failure',
      );
      expect(rec.getSaveDepth(), `${label} must restore saveDepth to 0`).toBe(0);
    }

    // 4. Strikes with ctx.save() (fire tilted, water, wood, metal, earth tilted)
    const strikeChecks: ReadonlyArray<[string, (ctx: CanvasRenderingContext2D) => void]> = [
      ['fire-strike', (ctx) => drawFireStrike(ctx, { ...baseEffect, element: 'fire' }, 0.3, 0.5, 0.8, opts)],
      ['water-strike', (ctx) => drawWaterStrike(ctx, { ...baseEffect, element: 'water' }, 0.3, 0.5, 0.8, opts)],
      ['wood-strike', (ctx) => drawWoodStrike(ctx, { ...baseEffect, element: 'wood' }, 0.3, 0.5, 0.8, opts)],
      ['metal-strike', (ctx) => drawMetalStrike(ctx, { ...baseEffect, element: 'metal' }, 0.3, 0.5, 0.8, opts)],
      ['earth-strike', (ctx) => drawEarthStrike(ctx, { ...baseEffect, element: 'earth' }, 0.3, 0.5, 0.8, opts)],
    ];
    for (const [label, run] of strikeChecks) {
      const rec = createMinimalCanvas({ throwOnMethod: 'stroke', throwAfterCalls: 3 });
      expect(() => run(rec.ctx)).toThrow('injected-stroke-failure');
      expect(rec.getSaveDepth(), `${label} must restore saveDepth to 0`).toBe(0);
    }

    // 5. drawElementResidue (wood nested leaf save + reducedMotion)
    for (const [label, el, drawOpts, throwAfter] of [
      ['residue-wood-leaf', 'wood', opts, 2],
      ['residue-rm', 'metal', rmOpts, 1],
    ] as const) {
      const rec = createMinimalCanvas({ throwOnMethod: 'stroke', throwAfterCalls: throwAfter });
      expect(() => drawElementResidue(rec.ctx, { ...baseEffect, element: el }, drawOpts)).toThrow(
        'injected-stroke-failure',
      );
      expect(rec.getSaveDepth(), `${label} must restore saveDepth to 0`).toBe(0);
    }

    // 6. drawAoeSweepEffect (wood nested leaf save + calm mode)
    for (const [label, el, drawOpts, throwMethod, throwAfter] of [
      ['aoe-wood-leaf', 'wood', opts, 'fill' as const, 4],
      ['aoe-calm', 'metal', rmOpts, 'stroke' as const, 1],
    ] as const) {
      const rec = createMinimalCanvas({ throwOnMethod: throwMethod, throwAfterCalls: throwAfter });
      expect(() => drawAoeSweepEffect(rec.ctx, { ...baseEffect, element: el }, drawOpts)).toThrow(
        `injected-${throwMethod}-failure`,
      );
      expect(rec.getSaveDepth(), `${label} must restore saveDepth to 0`).toBe(0);
    }
  });
});
