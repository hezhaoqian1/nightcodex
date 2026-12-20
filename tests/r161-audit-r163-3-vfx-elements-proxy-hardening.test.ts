import { describe, expect, it } from 'vitest';
import { ELEMENT_COLORS, PALETTE, type ElementId } from '../src/render/palette';
import {
  WARM_IVORY_GLOW,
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
  isAdvantageStrike,
  isBackRowX,
  isResistedStrike,
  isValidElementId,
  resolveIvoryAlpha,
  targetRowScale,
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

const ALL_CTX_CAPABILITY_KEYS = [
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
  'bezierCurveTo',
  'quadraticCurveTo',
  'ellipse',
] as const;

const ALL_EFFECT_KEYS: readonly (keyof ElementalEffectView)[] = [
  'ageMs',
  'durationMs',
  'x',
  'y',
  'sourceX',
  'sourceY',
  'color',
  'secondaryColor',
  'angle',
  'scale',
  'seedPhase',
  'isHeavy',
  'element',
  'skillTier',
  'isDetonate',
  'isBackRow',
  'isCrit',
  'isDisadvantage',
  'suppressCoreFlare',
  'arcCurvature',
  'strikeTiltOffsetRad',
  'spanX',
  'spanY',
];

function makeRevokedProxy<T extends object = Record<string, unknown>>(target?: T): T {
  const { proxy, revoke } = Proxy.revocable((target ?? {}) as T, {});
  revoke();
  return proxy;
}

function makeRevokedFunctionProxy(): unknown {
  const { proxy, revoke } = Proxy.revocable(() => {}, {});
  revoke();
  return proxy;
}

function makeThrowingGetterObject<T extends object>(
  base: Record<string, unknown>,
  throwingKey: string,
): T {
  const obj: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(base)) {
    if (k !== throwingKey) {
      obj[k] = v;
    }
  }
  Object.defineProperty(obj, throwingKey, {
    enumerable: true,
    configurable: true,
    get() {
      throw new Error(`hostile_getter_${throwingKey}`);
    },
  });
  return obj as T;
}

function makeSingleReadTrackedObject<T extends object>(
  entries: Record<string, unknown>,
): { readonly obj: T; readonly counts: Record<string, number> } {
  const counts: Record<string, number> = {};
  const obj: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(entries)) {
    counts[key] = 0;
    Object.defineProperty(obj, key, {
      enumerable: true,
      configurable: true,
      get() {
        counts[key] = (counts[key] ?? 0) + 1;
        if (counts[key]! > 1) {
          throw new Error(`double_read_toctou_${key}`);
        }
        return value;
      },
    });
  }
  return { obj: obj as T, counts };
}

interface MockCanvasHandle {
  readonly ctx: CanvasRenderingContext2D;
  readonly raw: Record<string, unknown>;
  readonly ops: string[];
  readonly drawOps: string[];
  readonly nonFinite: string[];
  readonly saveCount: () => number;
  readonly restoreCount: () => number;
  readonly saveDepth: () => number;
  readonly reset: () => void;
}

function createRecordingCanvas(options?: {
  readonly omitEllipse?: boolean;
  readonly omitQuadraticCurveTo?: boolean;
  readonly onStroke?: () => void;
}): MockCanvasHandle {
  const ops: string[] = [];
  const drawOps: string[] = [];
  const nonFinite: string[] = [];
  let saves = 0;
  let restores = 0;
  let depth = 0;

  const checkFinite = (label: string, vals: readonly number[]): void => {
    for (let i = 0; i < vals.length; i += 1) {
      if (!Number.isFinite(vals[i])) {
        nonFinite.push(`${label}[${i}]=${String(vals[i])}`);
      }
    }
  };

  const raw: Record<string, unknown> = {
    fillStyle: PALETTE.inkDeep,
    strokeStyle: PALETTE.inkDeep,
    lineWidth: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
    globalAlpha: 1,
    save() {
      saves += 1;
      depth += 1;
      ops.push('save');
    },
    restore() {
      restores += 1;
      depth -= 1;
      ops.push('restore');
    },
    translate(x: number, y: number) {
      checkFinite('translate', [x, y]);
      ops.push('translate');
    },
    rotate(a: number) {
      checkFinite('rotate', [a]);
      ops.push('rotate');
    },
    scale(sx: number, sy: number) {
      checkFinite('scale', [sx, sy]);
      ops.push('scale');
    },
    beginPath() {
      ops.push('beginPath');
    },
    closePath() {
      ops.push('closePath');
    },
    moveTo(x: number, y: number) {
      checkFinite('moveTo', [x, y]);
      ops.push('moveTo');
    },
    lineTo(x: number, y: number) {
      checkFinite('lineTo', [x, y]);
      ops.push('lineTo');
    },
    arc(x: number, y: number, r: number, sa: number, ea: number) {
      checkFinite('arc', [x, y, r, sa, ea]);
      ops.push('arc');
    },
    bezierCurveTo(cp1x: number, cp1y: number, cp2x: number, cp2y: number, x: number, y: number) {
      checkFinite('bezierCurveTo', [cp1x, cp1y, cp2x, cp2y, x, y]);
      ops.push('bezierCurveTo');
    },
    stroke() {
      options?.onStroke?.();
      ops.push('stroke');
      drawOps.push('stroke');
    },
    fill() {
      ops.push('fill');
      drawOps.push('fill');
    },
  };

  if (!options?.omitQuadraticCurveTo) {
    raw['quadraticCurveTo'] = (cpx: number, cpy: number, x: number, y: number) => {
      checkFinite('quadraticCurveTo', [cpx, cpy, x, y]);
      ops.push('quadraticCurveTo');
    };
  }

  if (!options?.omitEllipse) {
    raw['ellipse'] = (
      x: number,
      y: number,
      rx: number,
      ry: number,
      rot: number,
      sa: number,
      ea: number,
    ) => {
      checkFinite('ellipse', [x, y, rx, ry, rot, sa, ea]);
      ops.push('ellipse');
    };
  }

  return {
    ctx: raw as unknown as CanvasRenderingContext2D,
    raw,
    ops,
    drawOps,
    nonFinite,
    saveCount: () => saves,
    restoreCount: () => restores,
    saveDepth: () => depth,
    reset() {
      ops.length = 0;
      drawOps.length = 0;
      nonFinite.length = 0;
      saves = 0;
      restores = 0;
      depth = 0;
    },
  };
}

function makeEffect(
  element: ElementId = 'fire',
  overrides: Partial<ElementalEffectView> = {},
): ElementalEffectView {
  return {
    ageMs: 140,
    durationMs: 420,
    x: 780,
    y: 340,
    sourceX: 380,
    sourceY: 340,
    color: PALETTE.amberBright,
    secondaryColor: WARM_IVORY_GLOW,
    angle: 0.25,
    scale: 1,
    seedPhase: 0.5,
    isHeavy: true,
    element,
    skillTier: 'ultimate',
    isDetonate: true,
    isBackRow: false,
    isCrit: false,
    isDisadvantage: false,
    suppressCoreFlare: false,
    arcCurvature: 18,
    strikeTiltOffsetRad: 0.2,
    spanX: 980,
    spanY: 340,
    ...overrides,
  };
}

interface DrawEntryCase {
  readonly name: string;
  readonly defaultElement: ElementId;
  readonly invoke: (
    ctx: CanvasRenderingContext2D,
    effect: ElementalEffectView,
    opts: ElementalDrawOptions,
    t?: number,
    e?: number,
    alpha?: number,
  ) => void;
}

const ALL_DRAW_ENTRIES: readonly DrawEntryCase[] = [
  {
    name: 'drawCastSigil',
    defaultElement: 'fire',
    invoke: (ctx, effect, opts) => drawCastSigil(ctx, effect, opts),
  },
  {
    name: 'drawElementProjectile',
    defaultElement: 'wood',
    invoke: (ctx, effect, opts) => drawElementProjectile(ctx, effect, opts),
  },
  {
    name: 'drawFireStrike',
    defaultElement: 'fire',
    invoke: (ctx, effect, opts, t = 0.3, e = 0.55, alpha = 0.9) =>
      drawFireStrike(ctx, effect, t, e, alpha, opts),
  },
  {
    name: 'drawWaterStrike',
    defaultElement: 'water',
    invoke: (ctx, effect, opts, t = 0.3, e = 0.55, alpha = 0.9) =>
      drawWaterStrike(ctx, effect, t, e, alpha, opts),
  },
  {
    name: 'drawWoodStrike',
    defaultElement: 'wood',
    invoke: (ctx, effect, opts, t = 0.3, e = 0.55, alpha = 0.9) =>
      drawWoodStrike(ctx, effect, t, e, alpha, opts),
  },
  {
    name: 'drawMetalStrike',
    defaultElement: 'metal',
    invoke: (ctx, effect, opts, t = 0.3, e = 0.55, alpha = 0.9) =>
      drawMetalStrike(ctx, effect, t, e, alpha, opts),
  },
  {
    name: 'drawEarthStrike',
    defaultElement: 'earth',
    invoke: (ctx, effect, opts, t = 0.3, e = 0.55, alpha = 0.9) =>
      drawEarthStrike(ctx, effect, t, e, alpha, opts),
  },
  {
    name: 'drawUltimateSealRing',
    defaultElement: 'fire',
    invoke: (ctx, effect, opts, t = 0.3, e = 0.55, alpha = 0.9) =>
      drawUltimateSealRing(ctx, effect, t, e, alpha, opts),
  },
  {
    name: 'drawElementResidue',
    defaultElement: 'water',
    invoke: (ctx, effect, opts) => drawElementResidue(ctx, effect, opts),
  },
  {
    name: 'drawAoeSweepEffect',
    defaultElement: 'fire',
    invoke: (ctx, effect, opts) => drawAoeSweepEffect(ctx, effect, opts),
  },
];

const NORMAL_OPTS = getElementalDrawOptions(false, false);

describe('[R163-3][P1] vfxElements.ts revoked Proxy, throwing getter, NaN/Infinity/Symbol & single-read hardening', () => {
  it('fails closed with 0 throws on revoked Proxy ctx across all 10 draw* functions and all 6 trace* helpers', () => {
    const revokedCtxs: readonly unknown[] = [
      makeRevokedProxy(),
      makeRevokedFunctionProxy(),
      Symbol('bad-ctx'),
    ];

    for (const badCtx of revokedCtxs) {
      const ctx = badCtx as CanvasRenderingContext2D;
      for (const entry of ALL_DRAW_ENTRIES) {
        expect(
          () => entry.invoke(ctx, makeEffect(entry.defaultElement), NORMAL_OPTS),
          `${entry.name} must not throw on revoked Proxy / Symbol ctx`,
        ).not.toThrow();
      }

      expect(() => traceDiamond(ctx, 10, 20, 8, 8)).not.toThrow();
      expect(() => traceFourPointStar(ctx, 10, 20, 12, 4)).not.toThrow();
      expect(() => traceLeafShape(ctx, 10, 6, 4, true)).not.toThrow();
      expect(() => traceLeafShape(ctx, 10, 6, 4, false)).not.toThrow();
      expect(() => traceWoodRibbon(ctx, -20, 20, 0, -10, 10, 6, true)).not.toThrow();
      expect(() => traceWoodRibbon(ctx, -20, 20, 0, -10, 10, 6, false)).not.toThrow();
      expect(() => traceWoodVine(ctx, -20, 0, -10, -8, 0, 0, 10, 8, 20, 0, true)).not.toThrow();
      expect(() => traceWoodVine(ctx, -20, 0, -10, -8, 0, 0, 10, 8, 20, 0, false)).not.toThrow();
      expect(() => traceEllipseSafe(ctx, 10, 20, 18, 9)).not.toThrow();
    }
  });

  it('fails closed with 0 throws, 0 save/restore, and 0 draw ops when ANY ctx capability getter throws', () => {
    for (const key of ALL_CTX_CAPABILITY_KEYS) {
      const rec = createRecordingCanvas();
      const hostileCtx = makeThrowingGetterObject<CanvasRenderingContext2D>(rec.raw, key);

      for (const entry of ALL_DRAW_ENTRIES) {
        rec.reset();
        expect(
          () => entry.invoke(hostileCtx, makeEffect(entry.defaultElement), NORMAL_OPTS),
          `${entry.name} throwing ctx.${key} must not throw`,
        ).not.toThrow();
        expect(rec.saveCount(), `${entry.name} throwing ctx.${key} saveCount`).toBe(0);
        expect(rec.restoreCount(), `${entry.name} throwing ctx.${key} restoreCount`).toBe(0);
        expect(rec.drawOps, `${entry.name} throwing ctx.${key} drawOps`).toHaveLength(0);
      }
    }

    // All 6 trace* helpers with throwing getters on every accessed ctx property
    for (const key of ['moveTo', 'lineTo', 'closePath'] as const) {
      const rec = createRecordingCanvas();
      const hostileCtx = makeThrowingGetterObject<CanvasRenderingContext2D>(rec.raw, key);
      expect(() => traceDiamond(hostileCtx, 0, 0, 10, 10)).not.toThrow();
      expect(() => traceFourPointStar(hostileCtx, 0, 0, 12, 4)).not.toThrow();
      expect(rec.ops).toHaveLength(0);
    }

    for (const key of ['moveTo', 'closePath', 'quadraticCurveTo', 'lineTo'] as const) {
      const rec = createRecordingCanvas();
      const hostileCtx = makeThrowingGetterObject<CanvasRenderingContext2D>(rec.raw, key);
      expect(() => traceLeafShape(hostileCtx, 10, 6, 4, true)).not.toThrow();
      if (key !== 'lineTo') {
        expect(rec.ops, `traceLeafShape(hasQuad=true) throwing ctx.${key}`).toHaveLength(0);
      }
      rec.reset();
      expect(() => traceLeafShape(hostileCtx, 10, 6, 4, false)).not.toThrow();
      if (key !== 'quadraticCurveTo') {
        expect(rec.ops, `traceLeafShape(hasQuad=false) throwing ctx.${key}`).toHaveLength(0);
      }
    }

    for (const key of ['beginPath', 'moveTo', 'quadraticCurveTo', 'lineTo'] as const) {
      const rec = createRecordingCanvas();
      const hostileCtx = makeThrowingGetterObject<CanvasRenderingContext2D>(rec.raw, key);
      expect(() => traceWoodRibbon(hostileCtx, -20, 20, 0, -10, 10, 6, true)).not.toThrow();
      expect(() => traceWoodVine(hostileCtx, -20, 0, -10, -8, 0, 0, 10, 8, 20, 0, true)).not.toThrow();
      if (key !== 'lineTo') {
        expect(rec.ops, `traceWood*(hasQuad=true) throwing ctx.${key}`).toHaveLength(0);
      }
      rec.reset();
      expect(() => traceWoodRibbon(hostileCtx, -20, 20, 0, -10, 10, 6, false)).not.toThrow();
      expect(() => traceWoodVine(hostileCtx, -20, 0, -10, -8, 0, 0, 10, 8, 20, 0, false)).not.toThrow();
      if (key !== 'quadraticCurveTo') {
        expect(rec.ops, `traceWood*(hasQuad=false) throwing ctx.${key}`).toHaveLength(0);
      }
    }

    for (const key of ['ellipse', 'save', 'restore', 'translate', 'scale', 'arc'] as const) {
      const rec = createRecordingCanvas({ omitEllipse: key !== 'ellipse' });
      const hostileCtx = makeThrowingGetterObject<CanvasRenderingContext2D>(rec.raw, key);
      expect(() => traceEllipseSafe(hostileCtx, 10, 20, 18, 9), `traceEllipseSafe throwing ctx.${key}`).not.toThrow();
      expect(rec.saveCount()).toBe(0);
      expect(rec.restoreCount()).toBe(0);
      expect(rec.ops).toHaveLength(0);
    }
  });

  it('fails closed with 0 throws, 0 save/restore, and 0 draw ops on revoked Proxy & throwing getters on effect and opts', () => {
    const rec = createRecordingCanvas();
    const revokedEffect = makeRevokedProxy<ElementalEffectView>();
    const revokedFnEffect = makeRevokedFunctionProxy() as ElementalEffectView;
    const revokedOpts = makeRevokedProxy<ElementalDrawOptions>();
    const revokedFnOpts = makeRevokedFunctionProxy() as ElementalDrawOptions;

    for (const entry of ALL_DRAW_ENTRIES) {
      // Revoked effect & Symbol effect
      for (const badEffect of [revokedEffect, revokedFnEffect, Symbol('effect') as unknown as ElementalEffectView]) {
        rec.reset();
        expect(() => entry.invoke(rec.ctx, badEffect, NORMAL_OPTS), `${entry.name} badEffect`).not.toThrow();
        expect(rec.saveCount()).toBe(0);
        expect(rec.drawOps).toHaveLength(0);
      }

      // Revoked opts, Symbol opts, throwing opts getters
      const baseOpts = { reducedMotion: false, reducedStimulus: false };
      for (const badOpts of [
        revokedOpts,
        revokedFnOpts,
        Symbol('opts') as unknown as ElementalDrawOptions,
        makeThrowingGetterObject<ElementalDrawOptions>(baseOpts, 'reducedMotion'),
        makeThrowingGetterObject<ElementalDrawOptions>(baseOpts, 'reducedStimulus'),
      ]) {
        rec.reset();
        expect(() => entry.invoke(rec.ctx, makeEffect(entry.defaultElement), badOpts), `${entry.name} badOpts`).not.toThrow();
        expect(rec.saveCount()).toBe(0);
        expect(rec.drawOps).toHaveLength(0);
      }

      // Throwing getter on EVERY key of ElementalEffectView
      const baseEffect = makeEffect(entry.defaultElement) as unknown as Record<string, unknown>;
      for (const key of ALL_EFFECT_KEYS) {
        const hostileEffect = makeThrowingGetterObject<ElementalEffectView>(baseEffect, key);
        rec.reset();
        expect(
          () => entry.invoke(rec.ctx, hostileEffect, NORMAL_OPTS),
          `${entry.name} throwing effect.${key}`,
        ).not.toThrow();
        expect(rec.saveCount(), `${entry.name} throwing effect.${key} saveCount`).toBe(0);
        expect(rec.restoreCount(), `${entry.name} throwing effect.${key} restoreCount`).toBe(0);
        expect(rec.drawOps, `${entry.name} throwing effect.${key} drawOps`).toHaveLength(0);
      }
    }
  });

  it('guards targetRowScale, resolveIvoryAlpha, isResistedStrike, isAdvantageStrike, isBackRowX, isValidElementId & getElementalDrawOptions against revoked Proxy, throwing getters, null/undefined, NaN/Infinity & Symbol', () => {
    const revoked = makeRevokedProxy();
    const revokedFn = makeRevokedFunctionProxy();
    const sym = Symbol('hostile');

    // targetRowScale
    for (const badPos of [
      null,
      undefined,
      42,
      'pos',
      sym,
      revoked,
      revokedFn,
      makeThrowingGetterObject({ x: 200, y: 300 }, 'x'),
      { x: Number.NaN, y: 0 },
      { x: Number.POSITIVE_INFINITY, y: 0 },
      { x: Number.NEGATIVE_INFINITY, y: 0 },
      { x: sym, y: 0 },
    ]) {
      expect(() => targetRowScale(badPos as { x: number; y: number })).not.toThrow();
      expect(targetRowScale(badPos as { x: number; y: number })).toBe(1);
    }
    expect(targetRowScale({ x: 240, y: 300 })).toBe(0.74);
    expect(targetRowScale({ x: 960, y: 300 })).toBe(0.74);
    expect(targetRowScale({ x: 640, y: 300 })).toBe(1);

    // resolveIvoryAlpha
    for (const badOpts of [
      null,
      undefined,
      42,
      'opts',
      sym,
      revoked,
      revokedFn,
      makeThrowingGetterObject({ reducedMotion: false, reducedStimulus: false }, 'reducedMotion'),
      makeThrowingGetterObject({ reducedMotion: false, reducedStimulus: false }, 'reducedStimulus'),
    ]) {
      expect(() => resolveIvoryAlpha(0.8, badOpts as ElementalDrawOptions)).not.toThrow();
      expect(resolveIvoryAlpha(0.8, badOpts as ElementalDrawOptions)).toBe(0);
    }
    for (const badAlpha of [
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
      -0.5,
      0,
      sym,
      revoked,
    ]) {
      expect(() => resolveIvoryAlpha(badAlpha as number, NORMAL_OPTS)).not.toThrow();
      expect(resolveIvoryAlpha(badAlpha as number, NORMAL_OPTS)).toBe(0);
    }

    // isResistedStrike & isAdvantageStrike
    const resistedBase = makeEffect('fire', { isDisadvantage: true, isCrit: false }) as unknown as Record<string, unknown>;
    const advBase = makeEffect('fire', {
      isHeavy: true,
      isDisadvantage: false,
      isCrit: false,
      color: PALETTE.amberBright,
    }) as unknown as Record<string, unknown>;
    for (const badEffect of [
      null,
      undefined,
      sym,
      revoked,
      revokedFn,
      makeThrowingGetterObject(resistedBase, 'isDisadvantage'),
      makeThrowingGetterObject(resistedBase, 'isCrit'),
    ]) {
      expect(() => isResistedStrike(badEffect as ElementalEffectView)).not.toThrow();
      expect(isResistedStrike(badEffect as ElementalEffectView)).toBe(false);
    }
    for (const badEffect of [
      null,
      undefined,
      sym,
      revoked,
      revokedFn,
      makeThrowingGetterObject(advBase, 'isHeavy'),
      makeThrowingGetterObject(advBase, 'isDisadvantage'),
      makeThrowingGetterObject(advBase, 'isCrit'),
      makeThrowingGetterObject(advBase, 'color'),
    ]) {
      expect(() => isAdvantageStrike(badEffect as ElementalEffectView)).not.toThrow();
      expect(isAdvantageStrike(badEffect as ElementalEffectView)).toBe(false);
    }

    // isBackRowX, isValidElementId, getElementalDrawOptions
    for (const hostile of [null, undefined, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, sym, revoked, revokedFn]) {
      expect(() => isBackRowX(hostile as number)).not.toThrow();
      expect(isBackRowX(hostile as number)).toBe(false);
      expect(() => isValidElementId(hostile)).not.toThrow();
      expect(isValidElementId(hostile)).toBe(false);
      expect(() => getElementalDrawOptions(hostile as boolean, hostile as boolean)).not.toThrow();
    }
  });

  it('guards NaN, Infinity, -Infinity, Symbol, extreme float overflow & oversized strings with 0 throws and 0 non-finite Canvas2D args', () => {
    const rec = createRecordingCanvas();
    const sym = Symbol('sym');
    const badNumbers: readonly unknown[] = [
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
      sym,
      null,
      undefined,
      '123',
    ];

    // All 6 trace* helpers on Symbol / NaN / Infinity / extreme overflow (1e308)
    for (const bad of badNumbers) {
      const n = bad as number;
      expect(() => traceDiamond(rec.ctx, n, 0, 10, 10)).not.toThrow();
      expect(() => traceDiamond(rec.ctx, 0, n, 10, 10)).not.toThrow();
      expect(() => traceDiamond(rec.ctx, 0, 0, n, 10)).not.toThrow();
      expect(() => traceDiamond(rec.ctx, 0, 0, 10, n)).not.toThrow();
      expect(() => traceFourPointStar(rec.ctx, n, 0, 12, 4)).not.toThrow();
      expect(() => traceFourPointStar(rec.ctx, 0, 0, n, 4)).not.toThrow();
      expect(() => traceFourPointStar(rec.ctx, 0, 0, 12, n)).not.toThrow();
      expect(() => traceLeafShape(rec.ctx, n, 6, 4, true)).not.toThrow();
      expect(() => traceLeafShape(rec.ctx, 10, n, 4, true)).not.toThrow();
      expect(() => traceLeafShape(rec.ctx, 10, 6, n, false)).not.toThrow();
      expect(() => traceWoodRibbon(rec.ctx, n, 20, 0, -10, 10, 6, true)).not.toThrow();
      expect(() => traceWoodRibbon(rec.ctx, -20, 20, 0, -10, 10, n, false)).not.toThrow();
      expect(() => traceWoodVine(rec.ctx, n, 0, -10, -8, 0, 0, 10, 8, 20, 0, true)).not.toThrow();
      expect(() => traceWoodVine(rec.ctx, -20, 0, -10, -8, 0, 0, 10, 8, 20, n, false)).not.toThrow();
      expect(() => traceEllipseSafe(rec.ctx, n, 0, 10, 5)).not.toThrow();
      expect(() => traceEllipseSafe(rec.ctx, 0, 0, n, 5)).not.toThrow();
      expect(() => traceEllipseSafe(rec.ctx, 0, 0, 10, n)).not.toThrow();
    }
    // Extreme float overflow must emit 0 ops & 0 non-finite coordinates
    traceDiamond(rec.ctx, 1e308, 0, 1e308, 10);
    traceFourPointStar(rec.ctx, 1e308, 0, 1e308, 4);
    const noEllRec = createRecordingCanvas({ omitEllipse: true });
    traceEllipseSafe(noEllRec.ctx, 10, 20, 0.001, 1e308);
    expect(rec.ops).toHaveLength(0);
    expect(rec.nonFinite).toEqual([]);
    expect(noEllRec.ops).toHaveLength(0);
    expect(noEllRec.nonFinite).toEqual([]);

    // Extreme coordinate delta in drawAoeSweepEffect (sDist = Infinity) must never leak NaN
    expect(() =>
      drawAoeSweepEffect(
        rec.ctx,
        makeEffect('fire', { x: 1e308, y: 0, sourceX: -1e308, sourceY: 0, spanX: undefined, spanY: undefined }),
        NORMAL_OPTS,
      ),
    ).not.toThrow();
    expect(rec.nonFinite).toEqual([]);
    expect(rec.saveDepth()).toBe(0);

    // All 10 draw* functions on Symbol / NaN / Infinity strike params and effect fields
    for (const entry of ALL_DRAW_ENTRIES) {
      for (const bad of badNumbers) {
        rec.reset();
        expect(() =>
          entry.invoke(
            rec.ctx,
            makeEffect(entry.defaultElement),
            NORMAL_OPTS,
            bad as number,
            0.5,
            0.8,
          ),
        ).not.toThrow();
        expect(() =>
          entry.invoke(
            rec.ctx,
            makeEffect(entry.defaultElement),
            NORMAL_OPTS,
            0.3,
            bad as number,
            0.8,
          ),
        ).not.toThrow();
        expect(() =>
          entry.invoke(
            rec.ctx,
            makeEffect(entry.defaultElement),
            NORMAL_OPTS,
            0.3,
            0.5,
            bad as number,
          ),
        ).not.toThrow();
        expect(rec.nonFinite).toEqual([]);
        expect(rec.saveDepth()).toBe(0);
      }

      // Symbol or non-finite values on EVERY field of ElementalEffectView
      for (const field of ALL_EFFECT_KEYS) {
        for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, sym]) {
          rec.reset();
          const mutated = {
            ...makeEffect(entry.defaultElement),
            [field]: bad,
          } as unknown as ElementalEffectView;
          expect(
            () => entry.invoke(rec.ctx, mutated, NORMAL_OPTS),
            `${entry.name} field ${field}=${String(bad)}`,
          ).not.toThrow();
          expect(rec.nonFinite, `${entry.name} field ${field} nonFinite`).toEqual([]);
          expect(rec.saveDepth(), `${entry.name} field ${field} saveDepth`).toBe(0);
        }
      }
    }

    // Oversized unbounded string inputs (2MB padding) fail closed cleanly without unbounded trim/toUpperCase DoS
    const hugeColor = `${' '.repeat(2_000_000)}#fff6df`;
    const hugeEffect = makeEffect('fire', {
      color: hugeColor,
      secondaryColor: hugeColor,
      isDisadvantage: true,
    });
    rec.reset();
    const startMs = performance.now();
    expect(() => drawUltimateSealRing(rec.ctx, hugeEffect, 0.3, 0.55, 0.9, NORMAL_OPTS)).not.toThrow();
    expect(() => drawAoeSweepEffect(rec.ctx, { ...hugeEffect, element: null }, NORMAL_OPTS)).not.toThrow();
    expect(performance.now() - startMs).toBeLessThan(100);
    expect(rec.nonFinite).toEqual([]);
    expect(rec.saveDepth()).toBe(0);
  });

  it('enforces single-read anti-TOCTOU on effect, opts, pos, and trace* ctx methods, and survives late ctx revocation & mid-draw re-entrancy', () => {
    // 1. All 10 draw* functions read every property of effect & opts at most once (<= 1)
    for (const entry of ALL_DRAW_ENTRIES) {
      for (const optsSpec of [
        { reducedMotion: false, reducedStimulus: false },
        { reducedMotion: false, reducedStimulus: true },
        { reducedMotion: true, reducedStimulus: false },
      ]) {
        const rec = createRecordingCanvas();
        const trackedEffect = makeSingleReadTrackedObject<ElementalEffectView>(
          makeEffect(entry.defaultElement) as unknown as Record<string, unknown>,
        );
        const trackedOpts = makeSingleReadTrackedObject<ElementalDrawOptions>(optsSpec);
        expect(
          () => entry.invoke(rec.ctx, trackedEffect.obj, trackedOpts.obj),
          `${entry.name} single-read`,
        ).not.toThrow();
        expect(rec.drawOps.length, `${entry.name} must still draw normally`).toBeGreaterThan(0);
        expect(rec.saveDepth()).toBe(0);
        expect(rec.nonFinite).toEqual([]);
        for (const [k, count] of Object.entries(trackedEffect.counts)) {
          expect(count, `${entry.name} effect.${k} read count`).toBeLessThanOrEqual(1);
        }
        for (const [k, count] of Object.entries(trackedOpts.counts)) {
          expect(count, `${entry.name} opts.${k} read count`).toBeLessThanOrEqual(1);
        }
      }
    }

    // 2. Single-read on targetRowScale, resolveIvoryAlpha, isResistedStrike, isAdvantageStrike
    const trackedPos = makeSingleReadTrackedObject<{ readonly x: number; readonly y: number }>({
      x: 250,
      y: 340,
    });
    expect(targetRowScale(trackedPos.obj)).toBe(0.74);
    expect(trackedPos.counts['x']).toBe(1);

    const trackedIvoryOpts = makeSingleReadTrackedObject<ElementalDrawOptions>({
      reducedMotion: false,
      reducedStimulus: true,
    });
    expect(resolveIvoryAlpha(0.8, trackedIvoryOpts.obj)).toBeCloseTo(0.28, 6);
    expect(trackedIvoryOpts.counts['reducedMotion']).toBe(1);
    expect(trackedIvoryOpts.counts['reducedStimulus']).toBe(1);

    const trackedResisted = makeSingleReadTrackedObject<ElementalEffectView>(
      makeEffect('water', { isDisadvantage: true, isCrit: false }) as unknown as Record<string, unknown>,
    );
    expect(isResistedStrike(trackedResisted.obj)).toBe(true);
    expect(trackedResisted.counts['isDisadvantage']).toBe(1);
    expect(trackedResisted.counts['isCrit']).toBe(1);

    const trackedAdv = makeSingleReadTrackedObject<ElementalEffectView>(
      makeEffect('fire', { isHeavy: true, isDisadvantage: false, isCrit: false, color: PALETTE.amberBright }) as unknown as Record<string, unknown>,
    );
    expect(isAdvantageStrike(trackedAdv.obj)).toBe(true);
    expect(trackedAdv.counts['isHeavy']).toBe(1);
    expect(trackedAdv.counts['isDisadvantage']).toBe(1);
    expect(trackedAdv.counts['isCrit']).toBe(1);
    expect(trackedAdv.counts['color']).toBe(1);

    // 3. Single-read on all 6 trace* helpers' ctx method properties
    const makeTrackedTraceCtx = (omitEllipse = false) => {
      const rec = createRecordingCanvas({ omitEllipse });
      return {
        rec,
        tracked: makeSingleReadTrackedObject<CanvasRenderingContext2D>(rec.raw),
      };
    };

    const t1 = makeTrackedTraceCtx();
    traceDiamond(t1.tracked.obj, 10, 20, 8, 6);
    expect(t1.rec.ops.length).toBeGreaterThan(0);
    expect(t1.tracked.counts['moveTo']).toBe(1);
    expect(t1.tracked.counts['lineTo']).toBe(1);
    expect(t1.tracked.counts['closePath']).toBe(1);

    const t2 = makeTrackedTraceCtx();
    traceFourPointStar(t2.tracked.obj, 10, 20, 12, 4);
    expect(t2.rec.ops.length).toBeGreaterThan(0);
    expect(t2.tracked.counts['moveTo']).toBe(1);
    expect(t2.tracked.counts['lineTo']).toBe(1);
    expect(t2.tracked.counts['closePath']).toBe(1);

    const t3 = makeTrackedTraceCtx();
    traceLeafShape(t3.tracked.obj, 10, 6, 4, true);
    expect(t3.rec.ops.length).toBeGreaterThan(0);
    expect(t3.tracked.counts['moveTo']).toBe(1);
    expect(t3.tracked.counts['quadraticCurveTo']).toBe(1);
    expect(t3.tracked.counts['closePath']).toBe(1);

    const t4 = makeTrackedTraceCtx();
    traceWoodRibbon(t4.tracked.obj, -20, 20, 0, -10, 10, 6, true);
    expect(t4.rec.ops.length).toBeGreaterThan(0);
    expect(t4.tracked.counts['beginPath']).toBe(1);
    expect(t4.tracked.counts['moveTo']).toBe(1);
    expect(t4.tracked.counts['quadraticCurveTo']).toBe(1);

    const t5 = makeTrackedTraceCtx();
    traceWoodVine(t5.tracked.obj, -20, 0, -10, -8, 0, 0, 10, 8, 20, 0, true);
    expect(t5.rec.ops.length).toBeGreaterThan(0);
    expect(t5.tracked.counts['beginPath']).toBe(1);
    expect(t5.tracked.counts['moveTo']).toBe(1);
    expect(t5.tracked.counts['quadraticCurveTo']).toBe(1);

    const t6a = makeTrackedTraceCtx(false);
    traceEllipseSafe(t6a.tracked.obj, 10, 20, 18, 9);
    expect(t6a.rec.ops).toEqual(['ellipse']);
    expect(t6a.tracked.counts['ellipse']).toBe(1);

    const t6b = makeTrackedTraceCtx(true);
    traceEllipseSafe(t6b.tracked.obj, 10, 20, 18, 9);
    expect(t6b.rec.ops.length).toBeGreaterThan(0);
    expect(t6b.tracked.counts['save']).toBe(1);
    expect(t6b.tracked.counts['restore']).toBe(1);
    expect(t6b.tracked.counts['translate']).toBe(1);
    expect(t6b.tracked.counts['scale']).toBe(1);
    expect(t6b.tracked.counts['arc']).toBe(1);

    // 4. Late ctx revocation triggered inside an effect getter fails closed with 0 save() / 0 draw ops
    const innerRec = createRecordingCanvas();
    const revocableCtx = Proxy.revocable(innerRec.ctx, {});
    const revokingEffect = {
      ...makeEffect('fire'),
      get scale() {
        revocableCtx.revoke();
        return 1;
      },
    } as ElementalEffectView;
    expect(() => drawFireStrike(revocableCtx.proxy, revokingEffect, 0.3, 0.55, 0.9, NORMAL_OPTS)).not.toThrow();
    expect(innerRec.saveCount()).toBe(0);
    expect(innerRec.drawOps).toHaveLength(0);

    // 5. Re-entrant draw call triggered from inside ctx.stroke() stays isolated & balanced
    let nestedDone = false;
    const reentrantRec = createRecordingCanvas({
      onStroke() {
        if (!nestedDone) {
          nestedDone = true;
          drawMetalStrike(
            reentrantRec.ctx,
            makeEffect('metal', { color: ELEMENT_COLORS.metal }),
            0.25,
            0.5,
            0.85,
            NORMAL_OPTS,
          );
        }
      },
    });
    expect(() =>
      drawFireStrike(reentrantRec.ctx, makeEffect('fire'), 0.3, 0.55, 0.9, NORMAL_OPTS),
    ).not.toThrow();
    expect(nestedDone).toBe(true);
    expect(reentrantRec.saveDepth()).toBe(0);
    expect(reentrantRec.saveCount()).toBe(reentrantRec.restoreCount());
    expect(reentrantRec.nonFinite).toEqual([]);

    // 6. All 5 elements render deterministically across normal/reducedStimulus/reducedMotion
    for (const el of ALL_ELEMENTS) {
      const a = createRecordingCanvas();
      const b = createRecordingCanvas();
      const eff = makeEffect(el);
      drawCastSigil(a.ctx, eff, NORMAL_OPTS);
      drawCastSigil(b.ctx, eff, NORMAL_OPTS);
      drawElementProjectile(a.ctx, eff, NORMAL_OPTS);
      drawElementProjectile(b.ctx, eff, NORMAL_OPTS);
      drawElementResidue(a.ctx, eff, NORMAL_OPTS);
      drawElementResidue(b.ctx, eff, NORMAL_OPTS);
      drawAoeSweepEffect(a.ctx, eff, NORMAL_OPTS);
      drawAoeSweepEffect(b.ctx, eff, NORMAL_OPTS);
      expect(a.ops).toEqual(b.ops);
      expect(a.drawOps.length).toBeGreaterThan(0);
      expect(a.saveDepth()).toBe(0);
      expect(a.nonFinite).toEqual([]);
    }
  });

  it('[R2 P2] prevents midpoint overflow (tailX + headX > MAX_VALUE) in drawElementProjectile at 1.5e308 along X and Y with and without quadraticCurveTo', () => {
    const extremeAnchors: ReadonlyArray<{
      readonly label: string;
      readonly x: number;
      readonly y: number;
      readonly sourceX: number;
      readonly sourceY: number;
    }> = [
      { label: 'x=1.5e308', x: 1.5e308, y: 0, sourceX: 0, sourceY: 0 },
      { label: 'y=1.5e308', x: 0, y: 1.5e308, sourceX: 0, sourceY: 0 },
    ];

    for (const omitQuad of [false, true]) {
      const rec = createRecordingCanvas({ omitQuadraticCurveTo: omitQuad });
      for (const anchor of extremeAnchors) {
        for (const element of ['wood', 'water', 'fire', 'metal', 'earth'] as const) {
          for (const ageMs of [140, 260] as const) {
            for (const arcCurvature of [18, 0] as const) {
              rec.reset();
              const eff = makeEffect(element, {
                x: anchor.x,
                y: anchor.y,
                sourceX: anchor.sourceX,
                sourceY: anchor.sourceY,
                ageMs,
                durationMs: 420,
                arcCurvature,
              });
              expect(
                () => drawElementProjectile(rec.ctx, eff, NORMAL_OPTS),
                `drawElementProjectile(${element}, ${anchor.label}, age=${ageMs}, curv=${arcCurvature}, omitQuad=${String(omitQuad)})`,
              ).not.toThrow();
              expect(
                rec.drawOps.length,
                `drawElementProjectile(${element}, ${anchor.label}, age=${ageMs}, curv=${arcCurvature}, omitQuad=${String(omitQuad)}) must be non-vacuous`,
              ).toBeGreaterThan(0);
              expect(
                rec.nonFinite,
                `drawElementProjectile(${element}, ${anchor.label}, age=${ageMs}, curv=${arcCurvature}, omitQuad=${String(omitQuad)}) nonFinite`,
              ).toEqual([]);
              expect(rec.saveDepth()).toBe(0);
              expect(rec.saveCount()).toBe(rec.restoreCount());
            }
          }
        }
      }
    }
  });
});
