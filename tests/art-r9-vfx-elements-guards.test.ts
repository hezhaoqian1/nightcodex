import { describe, expect, it, vi } from 'vitest';
import { ELEMENT_COLORS, PALETTE, type ElementId } from '../src/render/palette';
import {
  drawAoeSweepEffect,
  drawCastSigil,
  drawEarthStrike,
  drawElementProjectile,
  drawElementResidue,
  drawFireStrike,
  drawMetalStrike,
  drawUltimateSealRing,
  drawWaterStrike,
  drawWoodStrike,
  getElementalDrawOptions,
  traceDiamond,
  traceEllipseSafe,
  traceFourPointStar,
  traceLeafShape,
  traceWoodRibbon,
  traceWoodVine,
  type ElementalDrawOptions,
  type ElementalEffectView,
} from '../src/render/vfxElements';

const ALL_ELEMENTS: readonly ElementId[] = ['metal', 'wood', 'water', 'fire', 'earth'];

const CORE_PRIMITIVES = [
  'save',
  'restore',
  'translate',
  'rotate',
  'scale',
  'beginPath',
  'moveTo',
  'lineTo',
  'closePath',
  'arc',
  'stroke',
  'fill',
] as const;

type CorePrimitive = (typeof CORE_PRIMITIVES)[number];

interface GuardCanvasOptions {
  readonly omit?: readonly (
    | CorePrimitive
    | 'ellipse'
    | 'quadraticCurveTo'
    | 'bezierCurveTo'
    | 'setLineDash'
  )[];
  readonly throwOn?: 'stroke' | 'fill' | 'arc';
  readonly throwAfter?: number;
}

interface GuardCanvasRecorder {
  readonly ctx: CanvasRenderingContext2D;
  readonly ops: string[];
  readonly drawOps: string[];
  readonly nonFinite: string[];
  readonly shadowBlurViolations: number[];
  readonly pureBlackWhiteStyles: string[];
  readonly getSaveCalls: () => number;
  readonly getRestoreCalls: () => number;
  readonly getSaveDepth: () => number;
  readonly getMinSaveDepth: () => number;
  readonly reset: () => void;
}

function isPureBlackOrWhite(style: unknown): boolean {
  if (typeof style !== 'string') return false;
  const s = style.trim().toLowerCase().replace(/\s+/g, '');
  return (
    s === '#000' ||
    s === '#000000' ||
    s === '#fff' ||
    s === '#ffffff' ||
    s === 'rgb(0,0,0)' ||
    s === 'rgb(255,255,255)' ||
    s.startsWith('rgba(0,0,0,') ||
    s.startsWith('rgba(255,255,255,')
  );
}

function createGuardCanvas(options: GuardCanvasOptions = {}): GuardCanvasRecorder {
  const omitted = new Set<string>(options.omit ?? []);
  const ops: string[] = [];
  const drawOps: string[] = [];
  const nonFinite: string[] = [];
  const shadowBlurViolations: number[] = [];
  const pureBlackWhiteStyles: string[] = [];

  let saveCalls = 0;
  let restoreCalls = 0;
  let saveDepth = 0;
  let minSaveDepth = 0;
  let targetThrowCount = 0;

  let fillStyle: unknown = PALETTE.inkDeep;
  let strokeStyle: unknown = PALETTE.inkDeep;
  let lineWidth = 1;
  let globalAlpha = 1;
  let shadowBlur = 0;

  const checkFinite = (label: string, vals: readonly number[]): void => {
    for (let i = 0; i < vals.length; i += 1) {
      if (!Number.isFinite(vals[i])) {
        nonFinite.push(`${label}[${i}]=${String(vals[i])}`);
      }
    }
  };

  const maybeThrow = (method: 'stroke' | 'fill' | 'arc'): void => {
    if (options.throwOn !== method) return;
    targetThrowCount += 1;
    if (targetThrowCount >= (options.throwAfter ?? 1)) {
      throw new Error(`injected-${method}-failure`);
    }
  };

  const raw: Record<string, unknown> = {
    get fillStyle(): unknown {
      return fillStyle;
    },
    set fillStyle(v: unknown) {
      fillStyle = v;
      if (isPureBlackOrWhite(v)) {
        pureBlackWhiteStyles.push(`fillStyle=${String(v)}`);
      }
    },
    get strokeStyle(): unknown {
      return strokeStyle;
    },
    set strokeStyle(v: unknown) {
      strokeStyle = v;
      if (isPureBlackOrWhite(v)) {
        pureBlackWhiteStyles.push(`strokeStyle=${String(v)}`);
      }
    },
    get lineWidth(): number {
      return lineWidth;
    },
    set lineWidth(v: number) {
      checkFinite('lineWidth', [v]);
      lineWidth = v;
    },
    get globalAlpha(): number {
      return globalAlpha;
    },
    set globalAlpha(v: number) {
      checkFinite('globalAlpha', [v]);
      globalAlpha = v;
    },
    get shadowBlur(): number {
      return shadowBlur;
    },
    set shadowBlur(v: number) {
      shadowBlur = v;
      if (v > 0) shadowBlurViolations.push(v);
    },
    lineCap: 'butt',
    lineJoin: 'miter',
    miterLimit: 10,
    globalCompositeOperation: 'source-over',
  };

  if (!omitted.has('save')) {
    raw.save = () => {
      saveCalls += 1;
      saveDepth += 1;
      ops.push('save');
    };
  }
  if (!omitted.has('restore')) {
    raw.restore = () => {
      restoreCalls += 1;
      saveDepth -= 1;
      if (saveDepth < minSaveDepth) minSaveDepth = saveDepth;
      ops.push('restore');
    };
  }
  if (!omitted.has('translate')) {
    raw.translate = (x: number, y: number) => {
      checkFinite('translate', [x, y]);
      ops.push(`translate(${x.toFixed(2)},${y.toFixed(2)})`);
    };
  }
  if (!omitted.has('rotate')) {
    raw.rotate = (a: number) => {
      checkFinite('rotate', [a]);
      ops.push(`rotate(${a.toFixed(3)})`);
    };
  }
  if (!omitted.has('scale')) {
    raw.scale = (sx: number, sy: number) => {
      checkFinite('scale', [sx, sy]);
      ops.push(`scale(${sx.toFixed(3)},${sy.toFixed(3)})`);
    };
  }
  if (!omitted.has('beginPath')) {
    raw.beginPath = () => {
      ops.push('beginPath');
    };
  }
  if (!omitted.has('moveTo')) {
    raw.moveTo = (x: number, y: number) => {
      checkFinite('moveTo', [x, y]);
      ops.push(`moveTo(${x.toFixed(2)},${y.toFixed(2)})`);
    };
  }
  if (!omitted.has('lineTo')) {
    raw.lineTo = (x: number, y: number) => {
      checkFinite('lineTo', [x, y]);
      ops.push(`lineTo(${x.toFixed(2)},${y.toFixed(2)})`);
    };
  }
  if (!omitted.has('closePath')) {
    raw.closePath = () => {
      ops.push('closePath');
    };
  }
  if (!omitted.has('arc')) {
    raw.arc = (x: number, y: number, r: number, sa: number, ea: number) => {
      checkFinite('arc', [x, y, r, sa, ea]);
      maybeThrow('arc');
      ops.push(`arc(${x.toFixed(2)},${y.toFixed(2)},${r.toFixed(2)})`);
    };
  }
  if (!omitted.has('stroke')) {
    raw.stroke = () => {
      maybeThrow('stroke');
      ops.push('stroke');
      drawOps.push('stroke');
    };
  }
  if (!omitted.has('fill')) {
    raw.fill = () => {
      maybeThrow('fill');
      ops.push('fill');
      drawOps.push('fill');
    };
  }
  if (!omitted.has('ellipse')) {
    raw.ellipse = (x: number, y: number, rx: number, ry: number, rot: number, sa: number, ea: number) => {
      checkFinite('ellipse', [x, y, rx, ry, rot, sa, ea]);
      ops.push(`ellipse(${x.toFixed(2)},${y.toFixed(2)},${rx.toFixed(2)},${ry.toFixed(2)})`);
    };
  }
  if (!omitted.has('quadraticCurveTo')) {
    raw.quadraticCurveTo = (cpx: number, cpy: number, x: number, y: number) => {
      checkFinite('quadraticCurveTo', [cpx, cpy, x, y]);
      ops.push(`quad(${cpx.toFixed(2)},${cpy.toFixed(2)},${x.toFixed(2)},${y.toFixed(2)})`);
    };
  }
  if (!omitted.has('bezierCurveTo')) {
    raw.bezierCurveTo = (
      cp1x: number,
      cp1y: number,
      cp2x: number,
      cp2y: number,
      x: number,
      y: number,
    ) => {
      checkFinite('bezierCurveTo', [cp1x, cp1y, cp2x, cp2y, x, y]);
      ops.push(
        `bezier(${cp1x.toFixed(2)},${cp1y.toFixed(2)},${cp2x.toFixed(2)},${cp2y.toFixed(2)},${x.toFixed(2)},${y.toFixed(2)})`,
      );
    };
  }
  if (!omitted.has('setLineDash')) {
    raw.setLineDash = () => {
      ops.push('setLineDash');
    };
  }

  return {
    ctx: raw as unknown as CanvasRenderingContext2D,
    ops,
    drawOps,
    nonFinite,
    shadowBlurViolations,
    pureBlackWhiteStyles,
    getSaveCalls: () => saveCalls,
    getRestoreCalls: () => restoreCalls,
    getSaveDepth: () => saveDepth,
    getMinSaveDepth: () => minSaveDepth,
    reset: () => {
      ops.length = 0;
      drawOps.length = 0;
      nonFinite.length = 0;
      shadowBlurViolations.length = 0;
      pureBlackWhiteStyles.length = 0;
      saveCalls = 0;
      restoreCalls = 0;
      saveDepth = 0;
      minSaveDepth = 0;
      targetThrowCount = 0;
    },
  };
}

function makeEffect(
  element: ElementId,
  overrides: Partial<ElementalEffectView> = {},
): ElementalEffectView {
  return {
    x: 780,
    y: 340,
    sourceX: 380,
    sourceY: 340,
    spanX: 980,
    spanY: 340,
    ageMs: 140,
    durationMs: 420,
    scale: 1,
    angle: 0.2,
    seedPhase: 0.45,
    color: ELEMENT_COLORS[element],
    secondaryColor: PALETTE.amberBright,
    element,
    isHeavy: true,
    skillTier: 'ultimate',
    isDetonate: true,
    strikeTiltOffsetRad: 0.25,
    arcCurvature: 18,
    ...overrides,
  };
}

interface DrawEntryPointCase {
  readonly name: string;
  readonly invoke: (
    ctx: CanvasRenderingContext2D,
    element?: ElementId,
    opts?: ElementalDrawOptions,
  ) => void;
}

const NORMAL_OPTS = getElementalDrawOptions(false, false);
const STIM_OPTS = getElementalDrawOptions(false, true);
const RM_OPTS = getElementalDrawOptions(true, false);

const ALL_DRAW_ENTRY_POINTS: readonly DrawEntryPointCase[] = [
  {
    name: 'drawCastSigil',
    invoke: (ctx, element = 'water', opts = NORMAL_OPTS) =>
      drawCastSigil(ctx, makeEffect(element), opts),
  },
  {
    name: 'drawElementProjectile',
    invoke: (ctx, element = 'wood', opts = NORMAL_OPTS) =>
      drawElementProjectile(ctx, makeEffect(element), opts),
  },
  {
    name: 'drawFireStrike',
    invoke: (ctx, _element = 'fire', opts = NORMAL_OPTS) =>
      drawFireStrike(ctx, makeEffect('fire'), 0.3, 0.55, 0.9, opts),
  },
  {
    name: 'drawWaterStrike',
    invoke: (ctx, _element = 'water', opts = NORMAL_OPTS) =>
      drawWaterStrike(ctx, makeEffect('water'), 0.3, 0.55, 0.9, opts),
  },
  {
    name: 'drawWoodStrike',
    invoke: (ctx, _element = 'wood', opts = NORMAL_OPTS) =>
      drawWoodStrike(ctx, makeEffect('wood'), 0.3, 0.55, 0.9, opts),
  },
  {
    name: 'drawMetalStrike',
    invoke: (ctx, _element = 'metal', opts = NORMAL_OPTS) =>
      drawMetalStrike(ctx, makeEffect('metal'), 0.3, 0.55, 0.9, opts),
  },
  {
    name: 'drawEarthStrike',
    invoke: (ctx, _element = 'earth', opts = NORMAL_OPTS) =>
      drawEarthStrike(ctx, makeEffect('earth'), 0.3, 0.55, 0.9, opts),
  },
  {
    name: 'drawUltimateSealRing',
    invoke: (ctx, element = 'fire', opts = NORMAL_OPTS) =>
      drawUltimateSealRing(ctx, makeEffect(element), 0.3, 0.55, 0.9, opts),
  },
  {
    name: 'drawElementResidue',
    invoke: (ctx, element = 'fire', opts = NORMAL_OPTS) =>
      drawElementResidue(ctx, makeEffect(element), opts),
  },
  {
    name: 'drawAoeSweepEffect',
    invoke: (ctx, element = 'water', opts = NORMAL_OPTS) =>
      drawAoeSweepEffect(ctx, makeEffect(element), opts),
  },
];

describe('[R91-4b][P1] vfxElements.ts Canvas2D entry-point & trace* guards', () => {
  it.each(ALL_DRAW_ENTRY_POINTS)(
    'cleanly no-ops $name on null, undefined, primitives, empty {} stub, and { save, restore }-only stub before ctx.save()',
    (entry) => {
      const invalidContexts: readonly unknown[] = [null, undefined, '', 'ctx', 42, true, {}];

      for (const badCtx of invalidContexts) {
        expect(
          () => entry.invoke(badCtx as CanvasRenderingContext2D),
          `${entry.name} must not throw on ${JSON.stringify(badCtx)}`,
        ).not.toThrow();
      }

      let saves = 0;
      let restores = 0;
      const saveRestoreOnly = {
        save() {
          saves += 1;
        },
        restore() {
          restores += 1;
        },
      } as unknown as CanvasRenderingContext2D;

      expect(
        () => entry.invoke(saveRestoreOnly),
        `${entry.name} must not throw on { save, restore }-only stub`,
      ).not.toThrow();
      expect(saves, `${entry.name} must return before ctx.save()`).toBe(0);
      expect(restores, `${entry.name} must not call ctx.restore()`).toBe(0);
    },
  );

  it('cleanly no-ops all 10 exported draw* entry points with 0 ops and 0 save/restore when ANY single core Canvas2D primitive is missing', () => {
    for (const missingKey of CORE_PRIMITIVES) {
      const rec = createGuardCanvas({
        omit: [missingKey, 'ellipse', 'quadraticCurveTo', 'bezierCurveTo', 'setLineDash'],
      });

      for (const entry of ALL_DRAW_ENTRY_POINTS) {
        for (const opts of [NORMAL_OPTS, RM_OPTS]) {
          for (const element of ['fire', 'water', 'metal', 'earth', 'wood'] as const) {
            rec.reset();
            expect(
              () => entry.invoke(rec.ctx, element, opts),
              `${entry.name}(${element}, rm=${String(opts.reducedMotion)}) missing ${missingKey} must not throw`,
            ).not.toThrow();
            expect(
              rec.drawOps,
              `${entry.name}(${element}) missing ${missingKey} must emit 0 draw ops`,
            ).toHaveLength(0);
            expect(
              rec.getSaveCalls(),
              `${entry.name}(${element}) missing ${missingKey} must not call save()`,
            ).toBe(0);
            expect(
              rec.getRestoreCalls(),
              `${entry.name}(${element}) missing ${missingKey} must not call restore()`,
            ).toBe(0);
            expect(rec.getSaveDepth()).toBe(0);
          }
        }
      }
    }
  });

  it('guards all 6 exported trace* helpers on null, undefined, {}, missing primitives, and non-finite inputs', () => {
    const invalidContexts: readonly unknown[] = [null, undefined, 'bad', 0, {}];

    for (const bad of invalidContexts) {
      const badCtx = bad as CanvasRenderingContext2D;
      expect(() => traceDiamond(badCtx, 0, 0, 10, 10)).not.toThrow();
      expect(() => traceFourPointStar(badCtx, 0, 0, 12, 4)).not.toThrow();
      expect(() => traceLeafShape(badCtx, 10, 6, 4, true)).not.toThrow();
      expect(() => traceLeafShape(badCtx, 10, 6, 4, false)).not.toThrow();
      expect(() => traceWoodRibbon(badCtx, -20, 20, 0, -10, 10, 6, true)).not.toThrow();
      expect(() => traceWoodRibbon(badCtx, -20, 20, 0, -10, 10, 6, false)).not.toThrow();
      expect(() => traceWoodVine(badCtx, -20, 0, -10, -8, 0, 0, 10, 8, 20, 0, true)).not.toThrow();
      expect(() => traceWoodVine(badCtx, -20, 0, -10, -8, 0, 0, 10, 8, 20, 0, false)).not.toThrow();
      expect(() => traceEllipseSafe(badCtx, 0, 0, 12, 6)).not.toThrow();
    }

    // traceDiamond & traceFourPointStar missing moveTo / lineTo / closePath
    for (const missing of ['moveTo', 'lineTo', 'closePath'] as const) {
      const rec = createGuardCanvas({ omit: [missing] });
      expect(() => traceDiamond(rec.ctx, 0, 0, 10, 10)).not.toThrow();
      expect(() => traceFourPointStar(rec.ctx, 0, 0, 12, 4)).not.toThrow();
      expect(rec.ops, `traceDiamond/traceFourPointStar missing ${missing} must emit 0 ops`).toHaveLength(0);
    }

    // traceLeafShape / traceWoodRibbon / traceWoodVine:
    // 1) hasQuad=true but quadraticCurveTo missing -> gracefully falls back to lineTo
    const noQuadRec = createGuardCanvas({ omit: ['quadraticCurveTo'] });
    expect(() => traceLeafShape(noQuadRec.ctx, 10, 6, 4, true)).not.toThrow();
    expect(() => traceWoodRibbon(noQuadRec.ctx, -20, 20, 0, -10, 10, 6, true)).not.toThrow();
    expect(() => traceWoodVine(noQuadRec.ctx, -20, 0, -10, -8, 0, 0, 10, 8, 20, 0, true)).not.toThrow();
    expect(noQuadRec.ops.some((op) => op.startsWith('lineTo('))).toBe(true);

    // 2) Both quadraticCurveTo & lineTo missing -> cleanly no-ops with 0 ops
    const noQuadNoLineRec = createGuardCanvas({ omit: ['quadraticCurveTo', 'lineTo'] });
    expect(() => traceLeafShape(noQuadNoLineRec.ctx, 10, 6, 4, true)).not.toThrow();
    expect(() => traceWoodRibbon(noQuadNoLineRec.ctx, -20, 20, 0, -10, 10, 6, true)).not.toThrow();
    expect(() =>
      traceWoodVine(noQuadNoLineRec.ctx, -20, 0, -10, -8, 0, 0, 10, 8, 20, 0, true),
    ).not.toThrow();
    expect(noQuadNoLineRec.ops).toHaveLength(0);

    // 3) Missing beginPath/moveTo/closePath -> cleanly no-ops
    const noBeginRec = createGuardCanvas({ omit: ['beginPath'] });
    expect(() => traceWoodRibbon(noBeginRec.ctx, -20, 20, 0, -10, 10, 6, true)).not.toThrow();
    expect(() => traceWoodVine(noBeginRec.ctx, -20, 0, -10, -8, 0, 0, 10, 8, 20, 0, true)).not.toThrow();
    expect(noBeginRec.ops).toHaveLength(0);

    const noCloseRec = createGuardCanvas({ omit: ['closePath'] });
    expect(() => traceLeafShape(noCloseRec.ctx, 10, 6, 4, true)).not.toThrow();
    expect(noCloseRec.ops).toHaveLength(0);

    // traceEllipseSafe fallback (without ctx.ellipse) missing save / restore / translate / scale / arc
    for (const missing of ['save', 'restore', 'translate', 'scale', 'arc'] as const) {
      const rec = createGuardCanvas({ omit: ['ellipse', missing] });
      expect(
        () => traceEllipseSafe(rec.ctx, 10, 20, 30, 12),
        `traceEllipseSafe missing ellipse + ${missing} must not throw`,
      ).not.toThrow();
      expect(rec.ops).toHaveLength(0);
      expect(rec.getSaveCalls()).toBe(0);
      expect(rec.getRestoreCalls()).toBe(0);
      expect(rec.getSaveDepth()).toBe(0);
    }

    // traceEllipseSafe with native ctx.ellipse works even if fallback transform methods are absent
    let ellipseCalls = 0;
    const ellipseOnlyCtx = {
      ellipse() {
        ellipseCalls += 1;
      },
    } as unknown as CanvasRenderingContext2D;
    expect(() => traceEllipseSafe(ellipseOnlyCtx, 10, 20, 30, 12)).not.toThrow();
    expect(ellipseCalls).toBe(1);

    // Non-finite arguments cleanly no-op on valid ctx
    const validRec = createGuardCanvas();
    traceDiamond(validRec.ctx, Number.NaN, 0, 10, 10);
    traceFourPointStar(validRec.ctx, 0, 0, Number.POSITIVE_INFINITY, 4);
    traceLeafShape(validRec.ctx, Number.NaN, 6, 4, true);
    traceWoodRibbon(validRec.ctx, -20, Number.NaN, 0, -10, 10, 6, true);
    traceWoodVine(validRec.ctx, -20, 0, -10, -8, 0, 0, 10, 8, Number.NaN, 0, true);
    traceEllipseSafe(validRec.ctx, 0, 0, Number.NaN, 5);
    expect(validRec.ops).toHaveLength(0);
  });

  it('preserves full & minimal-mock rendering with 0 semantic regression, 0 save/restore imbalance, 0 shadowBlur, 0 Math.random, 0 pure black/white, and 0 WITH_ALPHA_CACHE churn', () => {
    const randomSpy = vi.spyOn(Math, 'random');

    const runAllEntryPoints = (
      rec: GuardCanvasRecorder,
      opts: ElementalDrawOptions,
    ): void => {
      for (const element of ALL_ELEMENTS) {
        for (const entry of ALL_DRAW_ENTRY_POINTS) {
          entry.invoke(rec.ctx, element, opts);
        }
      }
    };

    try {
      for (const minimal of [false, true]) {
        const omit = minimal
          ? (['ellipse', 'quadraticCurveTo', 'bezierCurveTo', 'setLineDash'] as const)
          : ([] as const);

        // Warmup sweep so WITH_ALPHA_CACHE is primed for steady-state verification
        const warmupRec = createGuardCanvas({ omit });
        for (const opts of [NORMAL_OPTS, STIM_OPTS, RM_OPTS]) {
          runAllEntryPoints(warmupRec, opts);
        }

        // Steady-state sweep: 0 Map.prototype.set churn, deterministic ops, all invariants hold
        const mapSetSpy = vi.spyOn(Map.prototype, 'set');
        try {
          for (const opts of [NORMAL_OPTS, STIM_OPTS, RM_OPTS]) {
            const first = createGuardCanvas({ omit });
            const second = createGuardCanvas({ omit });
            runAllEntryPoints(first, opts);
            runAllEntryPoints(second, opts);

            expect(first.drawOps.length).toBeGreaterThan(0);
            expect(first.ops).toEqual(second.ops);
            expect(first.getSaveDepth()).toBe(0);
            expect(first.getMinSaveDepth()).toBe(0);
            expect(first.getSaveCalls()).toBe(first.getRestoreCalls());
            expect(first.nonFinite).toEqual([]);
            expect(first.shadowBlurViolations).toEqual([]);
            expect(first.pureBlackWhiteStyles).toEqual([]);
          }
          expect(mapSetSpy).not.toHaveBeenCalled();
        } finally {
          mapSetSpy.mockRestore();
        }
      }

      expect(randomSpy).not.toHaveBeenCalled();
    } finally {
      randomSpy.mockRestore();
    }
  });

  it('keeps save/restore strictly balanced (depth === 0) when a valid context throws mid-draw', () => {
    const statefulEntries = ALL_DRAW_ENTRY_POINTS.filter((e) => e.name !== 'drawUltimateSealRing');

    for (const entry of statefulEntries) {
      const rec = createGuardCanvas({ throwOn: 'stroke', throwAfter: 2 });
      expect(() => entry.invoke(rec.ctx)).toThrow('injected-stroke-failure');
      expect(rec.getSaveDepth(), `${entry.name} must unwind saveDepth to 0`).toBe(0);
      expect(rec.getSaveCalls(), `${entry.name} save/restore count must match`).toBe(
        rec.getRestoreCalls(),
      );
    }

    const ellipseThrowRec = createGuardCanvas({
      omit: ['ellipse'],
      throwOn: 'arc',
      throwAfter: 1,
    });
    expect(() => traceEllipseSafe(ellipseThrowRec.ctx, 10, 20, 30, 12)).toThrow(
      'injected-arc-failure',
    );
    expect(ellipseThrowRec.getSaveDepth()).toBe(0);
    expect(ellipseThrowRec.getSaveCalls()).toBe(ellipseThrowRec.getRestoreCalls());
  });
});
