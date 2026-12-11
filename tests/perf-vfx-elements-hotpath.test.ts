import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';

const withAlphaProbe = vi.hoisted(() => ({ calls: 0 }));

vi.mock('../src/render/palette', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/render/palette')>();
  return {
    ...actual,
    withAlpha: (hex: string, alpha: number): string => {
      withAlphaProbe.calls += 1;
      return actual.withAlpha(hex, alpha);
    },
  };
});

import { findForbiddenTerm } from '../src/data/index';
import { BATTLE_STAGE_SLOTS } from '../src/render/coords';
import type { SkillVisualTier } from '../src/render/fxSkillCatalog';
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
  type ElementalDrawOptions,
  type ElementalEffectView,
} from '../src/render/vfxElements';

const ALL_ELEMENTS: readonly ElementId[] = ['fire', 'water', 'wood', 'metal', 'earth'];
const PROGRESS_PHASES: readonly number[] = [0.05, 0.25, 0.5, 0.75, 0.95];
const SKILL_TIERS: readonly SkillVisualTier[] = ['light', 'heavy', 'ultimate'];

const STRIKE_DRAWERS: Readonly<
  Record<
    ElementId,
    (
      ctx: CanvasRenderingContext2D,
      effect: ElementalEffectView,
      t: number,
      e: number,
      alpha: number,
      opts: ElementalDrawOptions,
    ) => void
  >
> = {
  fire: drawFireStrike,
  water: drawWaterStrike,
  wood: drawWoodStrike,
  metal: drawMetalStrike,
  earth: drawEarthStrike,
};

interface Matrix2D {
  readonly a: number;
  readonly b: number;
  readonly c: number;
  readonly d: number;
  readonly e: number;
  readonly f: number;
}

interface SavedState {
  readonly m: Matrix2D;
  readonly fillStyle: string;
  readonly strokeStyle: string;
  readonly lineWidth: number;
  readonly lineCap: CanvasLineCap;
  readonly lineJoin: CanvasLineJoin;
  readonly miterLimit: number;
  readonly globalAlpha: number;
  readonly globalCompositeOperation: GlobalCompositeOperation;
  readonly lineDash: readonly number[];
}

interface RecorderOptions {
  readonly minimalCanvas?: boolean;
}

interface CommandStreamRecorder {
  readonly ctx: CanvasRenderingContext2D;
  readonly paintOps: string[];
  readonly nonFinite: string[];
  saveCount: number;
  restoreCount: number;
  getSaveDepth(): number;
  getMinSaveDepth(): number;
  getMatrix(): Matrix2D;
  getStateSnapshot(): SavedState;
  digest(): string;
}

function fmt(n: number, digits = 4): string {
  return Number.isFinite(n) ? (Math.abs(n) < 5e-8 ? 0 : n).toFixed(digits) : String(n);
}

function xformPt(m: Matrix2D, x: number, y: number): string {
  return `${fmt(m.a * x + m.c * y + m.e)},${fmt(m.b * x + m.d * y + m.f)}`;
}

function createCommandStreamRecorder(opts?: RecorderOptions): CommandStreamRecorder {
  const paintOps: string[] = [];
  const nonFinite: string[] = [];
  let m: Matrix2D = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };
  let fillStyle: string = PALETTE.inkDeep;
  let strokeStyle: string = PALETTE.inkDeep;
  let lineWidth = 1;
  let lineCap: CanvasLineCap = 'butt';
  let lineJoin: CanvasLineJoin = 'miter';
  let miterLimit = 10;
  let globalAlpha = 1;
  let globalCompositeOperation: GlobalCompositeOperation = 'source-over';
  let lineDash: number[] = [];
  let saveDepth = 0;
  let minSaveDepth = 0;
  const stack: SavedState[] = [];
  let pathSegs: string[] = [];

  const checkNums = (op: string, nums: readonly number[]): void => {
    for (let i = 0; i < nums.length; i += 1) {
      if (!Number.isFinite(nums[i])) {
        nonFinite.push(`${op}[${i}]=${String(nums[i])}`);
      }
    }
  };

  const snap = (): SavedState => ({
    m: { ...m },
    fillStyle,
    strokeStyle,
    lineWidth,
    lineCap,
    lineJoin,
    miterLimit,
    globalAlpha,
    globalCompositeOperation,
    lineDash: [...lineDash],
  });

  const rec: CommandStreamRecorder = {
    ctx: null as unknown as CanvasRenderingContext2D,
    paintOps,
    nonFinite,
    saveCount: 0,
    restoreCount: 0,
    getSaveDepth: () => saveDepth,
    getMinSaveDepth: () => minSaveDepth,
    getMatrix: () => ({ ...m }),
    getStateSnapshot: snap,
    digest: () => crypto.createHash('sha256').update(paintOps.join('\n')).digest('hex').slice(0, 24),
  };

  const ctxObj: Record<string, unknown> = {
    get fillStyle(): string {
      return fillStyle;
    },
    set fillStyle(v: string) {
      fillStyle = String(v);
    },
    get strokeStyle(): string {
      return strokeStyle;
    },
    set strokeStyle(v: string) {
      strokeStyle = String(v);
    },
    get lineWidth(): number {
      return lineWidth;
    },
    set lineWidth(v: number) {
      checkNums('lineWidth', [v]);
      lineWidth = v;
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
    get miterLimit(): number {
      return miterLimit;
    },
    set miterLimit(v: number) {
      checkNums('miterLimit', [v]);
      miterLimit = v;
    },
    get globalAlpha(): number {
      return globalAlpha;
    },
    set globalAlpha(v: number) {
      checkNums('globalAlpha', [v]);
      globalAlpha = v;
    },
    get globalCompositeOperation(): GlobalCompositeOperation {
      return globalCompositeOperation;
    },
    set globalCompositeOperation(v: GlobalCompositeOperation) {
      globalCompositeOperation = v;
    },
    save(): void {
      saveDepth += 1;
      rec.saveCount += 1;
      stack.push(snap());
    },
    restore(): void {
      saveDepth -= 1;
      rec.restoreCount += 1;
      if (saveDepth < minSaveDepth) {
        minSaveDepth = saveDepth;
      }
      const prev = stack.pop();
      if (prev !== undefined) {
        ({
          m,
          fillStyle,
          strokeStyle,
          lineWidth,
          lineCap,
          lineJoin,
          miterLimit,
          globalAlpha,
          globalCompositeOperation,
        } = prev);
        lineDash = [...prev.lineDash];
      }
    },
    translate(tx: number, ty: number): void {
      checkNums('translate', [tx, ty]);
      m = {
        a: m.a,
        b: m.b,
        c: m.c,
        d: m.d,
        e: m.a * tx + m.c * ty + m.e,
        f: m.b * tx + m.d * ty + m.f,
      };
    },
    scale(sx: number, sy: number): void {
      checkNums('scale', [sx, sy]);
      m = {
        a: m.a * sx,
        b: m.b * sx,
        c: m.c * sy,
        d: m.d * sy,
        e: m.e,
        f: m.f,
      };
    },
    rotate(rad: number): void {
      checkNums('rotate', [rad]);
      const c = Math.cos(rad);
      const s = Math.sin(rad);
      m = {
        a: m.a * c + m.c * s,
        b: m.b * c + m.d * s,
        c: m.c * c - m.a * s,
        d: m.d * c - m.b * s,
        e: m.e,
        f: m.f,
      };
    },
    setLineDash(segs: readonly number[]): void {
      checkNums('setLineDash', segs);
      lineDash = [...segs];
    },
    beginPath(): void {
      pathSegs = [];
    },
    closePath(): void {
      pathSegs.push('Z');
    },
    moveTo(x: number, y: number): void {
      checkNums('moveTo', [x, y]);
      pathSegs.push(`M${xformPt(m, x, y)}`);
    },
    lineTo(x: number, y: number): void {
      checkNums('lineTo', [x, y]);
      pathSegs.push(`L${xformPt(m, x, y)}`);
    },
    arc(x: number, y: number, r: number, sa: number, ea: number): void {
      checkNums('arc', [x, y, r, sa, ea]);
      pathSegs.push(
        `A${xformPt(m, x, y)}:${fmt(r * Math.hypot(m.a, m.b))}:${fmt(r * Math.hypot(m.c, m.d))}:${fmt(sa)}:${fmt(ea)}`,
      );
    },
    fill(): void {
      paintOps.push(
        `F|${fillStyle}|a=${fmt(globalAlpha)}|op=${globalCompositeOperation}|${pathSegs.join(';')}`,
      );
    },
    stroke(): void {
      paintOps.push(
        `S|${strokeStyle}|a=${fmt(globalAlpha)}|op=${globalCompositeOperation}|w=${fmt(lineWidth)}|c=${lineCap}|j=${lineJoin}|ml=${fmt(miterLimit, 2)}|d=${lineDash.join(',')}|${pathSegs.join(';')}`,
      );
    },
  };

  if (!opts?.minimalCanvas) {
    ctxObj.quadraticCurveTo = (cpx: number, cpy: number, x: number, y: number): void => {
      checkNums('quad', [cpx, cpy, x, y]);
      pathSegs.push(`Q${xformPt(m, cpx, cpy)}:${xformPt(m, x, y)}`);
    };
    ctxObj.bezierCurveTo = (
      x1: number,
      y1: number,
      x2: number,
      y2: number,
      x: number,
      y: number,
    ): void => {
      checkNums('bezier', [x1, y1, x2, y2, x, y]);
      pathSegs.push(`C${xformPt(m, x1, y1)}:${xformPt(m, x2, y2)}:${xformPt(m, x, y)}`);
    };
    ctxObj.ellipse = (
      x: number,
      y: number,
      rx: number,
      ry: number,
      rot: number,
      sa: number,
      ea: number,
    ): void => {
      checkNums('ellipse', [x, y, rx, ry, rot, sa, ea]);
      pathSegs.push(
        `E${xformPt(m, x, y)}:${fmt(rx * Math.hypot(m.a, m.b))}:${fmt(ry * Math.hypot(m.c, m.d))}:${fmt(rot)}:${fmt(sa)}:${fmt(ea)}`,
      );
    };
  }

  Object.defineProperty(rec, 'ctx', { value: ctxObj as unknown as CanvasRenderingContext2D });
  return rec;
}

function makeEffect(
  element: ElementId | null,
  overrides: Partial<ElementalEffectView> = {},
): ElementalEffectView {
  const src = BATTLE_STAGE_SLOTS.allyFront;
  const dst = BATTLE_STAGE_SLOTS.foeFront;
  return {
    ageMs: 120,
    durationMs: 400,
    x: dst.x,
    y: dst.y,
    sourceX: src.x,
    sourceY: src.y,
    color: element !== null ? ELEMENT_COLORS[element] : PALETTE.amberPrimary,
    secondaryColor: PALETTE.amberBright,
    angle: 0.22,
    scale: 1.05,
    seedPhase: 0.73,
    isHeavy: false,
    element,
    skillTier: 'light',
    isDetonate: false,
    isBackRow: false,
    suppressCoreFlare: false,
    arcCurvature: 0,
    strikeTiltOffsetRad: 0,
    ...overrides,
  };
}

function easeOutCubic(t: number): number {
  const u = 1 - Math.max(0, Math.min(1, t));
  return 1 - u * u * u;
}

function runElementSweep(
  rec: CommandStreamRecorder,
  opts: ElementalDrawOptions,
  includeSuppressedAndCurved: boolean,
): void {
  const allyF = BATTLE_STAGE_SLOTS.allyFront;
  const foeF = BATTLE_STAGE_SLOTS.foeFront;
  const foeB0 = BATTLE_STAGE_SLOTS.foeBackSlots[0]!;
  const foeB1 = BATTLE_STAGE_SLOTS.foeBackSlots[1]!;

  for (let eIdx = 0; eIdx < ALL_ELEMENTS.length; eIdx += 1) {
    const element = ALL_ELEMENTS[eIdx]!;
    for (let tierIdx = 0; tierIdx < SKILL_TIERS.length; tierIdx += 1) {
      const skillTier = SKILL_TIERS[tierIdx]!;
      const isHeavy = skillTier !== 'light';
      const isUlt = skillTier === 'ultimate';
      const isBackRow = tierIdx === 1;
      const targetPos = isBackRow ? foeB0 : foeF;

      for (let pIdx = 0; pIdx < PROGRESS_PHASES.length; pIdx += 1) {
        const t = PROGRESS_PHASES[pIdx]!;
        const e = easeOutCubic(t);
        const alpha = Math.max(0.12, 1 - t * 0.72);
        const suppressCoreFlare = includeSuppressedAndCurved && pIdx % 2 === 1;
        const arcCurvature = includeSuppressedAndCurved && pIdx % 2 === 0 ? 28 : 0;
        const reverseDir = includeSuppressedAndCurved && pIdx === 3;
        const srcPos = reverseDir ? targetPos : allyF;
        const dstPos = reverseDir ? allyF : targetPos;

        const baseEffect = makeEffect(element, {
          ageMs: t * 400,
          durationMs: 400,
          x: dstPos.x,
          y: dstPos.y,
          sourceX: srcPos.x,
          sourceY: srcPos.y,
          scale: isBackRow ? 0.88 : 1.08,
          seedPhase: 0.4 + eIdx * 0.35 + tierIdx * 0.2,
          isHeavy,
          skillTier,
          isDetonate: isUlt && pIdx % 2 === 0,
          isBackRow,
          suppressCoreFlare,
          arcCurvature,
          strikeTiltOffsetRad: pIdx === 2 ? 0.24 : 0,
          spanX: foeB1.x,
          spanY: foeB1.y,
        });

        // Phase 1: Cast sigil
        const beforeSigil = rec.getStateSnapshot();
        drawCastSigil(rec.ctx, baseEffect, opts);
        expect(rec.getSaveDepth()).toBe(0);
        expect(rec.getStateSnapshot()).toEqual(beforeSigil);

        // Phase 2: Projectile
        const beforeProj = rec.getStateSnapshot();
        drawElementProjectile(rec.ctx, baseEffect, opts);
        expect(rec.getSaveDepth()).toBe(0);
        expect(rec.getStateSnapshot()).toEqual(beforeProj);

        // Phase 3: Elemental strike + ultimate seal ring (wrapped like vfx.ts stage effect)
        rec.ctx.save();
        rec.ctx.translate(dstPos.x, dstPos.y);
        const strikeMatBefore = rec.getMatrix();
        STRIKE_DRAWERS[element](rec.ctx, baseEffect, t, e, alpha, opts);
        expect(rec.getMatrix()).toEqual(strikeMatBefore);
        if (isUlt) {
          drawUltimateSealRing(rec.ctx, baseEffect, t, e, alpha, opts);
          expect(rec.getMatrix()).toEqual(strikeMatBefore);
        }
        rec.ctx.restore();
        expect(rec.getSaveDepth()).toBe(0);

        // Phase 4: Residue (ageMs >= 55ms onset delay)
        const residueEffect: ElementalEffectView = {
          ...baseEffect,
          ageMs: 55 + t * 400,
          durationMs: 455,
        };
        const beforeRes = rec.getStateSnapshot();
        drawElementResidue(rec.ctx, residueEffect, opts);
        expect(rec.getSaveDepth()).toBe(0);
        expect(rec.getStateSnapshot()).toEqual(beforeRes);

        // AoE Sweep (explicit span + fallback span on pIdx === 4)
        const aoeEffect: ElementalEffectView =
          pIdx === 4
            ? { ...baseEffect, spanX: undefined, spanY: undefined }
            : baseEffect;
        const beforeAoe = rec.getStateSnapshot();
        drawAoeSweepEffect(rec.ctx, aoeEffect, opts);
        expect(rec.getSaveDepth()).toBe(0);
        expect(rec.getStateSnapshot()).toEqual(beforeAoe);
      }
    }
  }

  // Neutral / untyped AoE sweep fallback
  const neutralAoe = makeEffect(null, {
    ageMs: 120,
    durationMs: 360,
    spanX: foeB1.x,
    spanY: foeB1.y,
  });
  const beforeNeutral = rec.getStateSnapshot();
  drawAoeSweepEffect(rec.ctx, neutralAoe, opts);
  expect(rec.getSaveDepth()).toBe(0);
  expect(rec.getStateSnapshot()).toEqual(beforeNeutral);
}

describe('VFX Elements Hotpath Parity, Budget & Redlines', () => {
  it('1. preserves 100% exact Canvas2D command-stream parity across all 5 elements, all renderers, 5 progress phases, motion modes, and minimal canvas fallback', () => {
    const scenarios: ReadonlyArray<{
      readonly name: string;
      readonly opts: ElementalDrawOptions;
      readonly minimalCanvas?: boolean;
    }> = [
      { name: 'normal_full', opts: getElementalDrawOptions(false, false) },
      { name: 'reduced_motion', opts: getElementalDrawOptions(true, false) },
      { name: 'reduced_stimulus', opts: getElementalDrawOptions(false, true) },
      { name: 'reduced_both', opts: getElementalDrawOptions(true, true) },
      { name: 'normal_minimal_canvas', opts: getElementalDrawOptions(false, false), minimalCanvas: true },
    ];

    const digests: Record<string, string> = {};
    for (const sc of scenarios) {
      const rec = createCommandStreamRecorder({ minimalCanvas: sc.minimalCanvas });
      runElementSweep(rec, sc.opts, true);
      expect(rec.getSaveDepth(), `${sc.name}: saveDepth === 0`).toBe(0);
      expect(rec.getMinSaveDepth(), `${sc.name}: minSaveDepth === 0`).toBe(0);
      expect(rec.saveCount, `${sc.name}: balanced save/restore`).toBe(rec.restoreCount);
      expect(rec.nonFinite, `${sc.name}: zero non-finite geometry`).toEqual([]);
      expect(rec.paintOps.length, `${sc.name}: emitted paint ops`).toBeGreaterThan(200);
      digests[sc.name] = rec.digest();
    }

    // Golden SHA-256 parity digests locked on unmodified HEAD=49256634
    expect(digests).toEqual({
      normal_full: '5195fc364a7a8263cc9d56f7',
      reduced_motion: '670587975a5efeaa41d39fb9',
      reduced_stimulus: '4a0e6fd0c5cd2247c5c2fdbe',
      reduced_both: '670587975a5efeaa41d39fb9',
      normal_minimal_canvas: '30ec52edcda13897fdcbd723',
    });
  });

  it('2. achieves >= 45% reduction in withAlpha() calls across representative multi-element combat frame sweep and removes redundant water cast sigil save/restore', () => {
    const opts = getElementalDrawOptions(false, false);
    const rec = createCommandStreamRecorder();
    withAlphaProbe.calls = 0;

    runElementSweep(rec, opts, false);

    expect(rec.getSaveDepth()).toBe(0);
    expect(rec.saveCount).toBe(rec.restoreCount);
    expect(rec.nonFinite).toEqual([]);
    expect(rec.paintOps.length).toBeGreaterThan(3000);

    // Baseline (unmodified HEAD=49256634): withAlpha=3509 save=602 restore=602 paintOps=3525
    // Budget requires >= 45% reduction in withAlpha() calls (<= 1929) and removal of redundant water cast sigil save/restore (602 -> 590)
    const baselineWithAlpha = 3509;
    const maxAllowedWithAlpha = Math.floor(baselineWithAlpha * 0.55);
    const reductionPct = ((1 - withAlphaProbe.calls / baselineWithAlpha) * 100).toFixed(1);
    const summary = `withAlpha=${withAlphaProbe.calls} (-${reductionPct}% vs ${baselineWithAlpha}) save=${rec.saveCount} restore=${rec.restoreCount} paintOps=${rec.paintOps.length}`;
    expect(withAlphaProbe.calls, summary).toBeLessThanOrEqual(maxAllowedWithAlpha);
    expect(rec.saveCount, summary).toBeLessThanOrEqual(590);

    // Explicit water cast sigil save/restore regression guard (only outer save/restore, no redundant inner wrapper)
    const waterSigilRec = createCommandStreamRecorder();
    drawCastSigil(waterSigilRec.ctx, makeEffect('water', { ageMs: 100, durationMs: 400 }), opts);
    expect(waterSigilRec.saveCount).toBe(1);
    expect(waterSigilRec.restoreCount).toBe(1);
    expect(waterSigilRec.getSaveDepth()).toBe(0);
  });

  it('3. handles NaN, zero, negative alpha/scale, invalid elements, and degenerate distances without throwing or corrupting saveDepth', () => {
    const optsList = [
      getElementalDrawOptions(false, false),
      getElementalDrawOptions(true, false),
      getElementalDrawOptions(false, true),
    ];

    const degenerateEffects: readonly ElementalEffectView[] = [
      makeEffect('fire', { x: Number.NaN, y: Number.NaN }),
      makeEffect('water', { ageMs: Number.NaN, durationMs: 300 }),
      makeEffect('wood', { durationMs: 0 }),
      makeEffect('metal', { durationMs: -120 }),
      makeEffect('earth', { scale: 0 }),
      makeEffect('fire', { scale: -1.5 }),
      makeEffect('water', { scale: Number.NaN }),
      makeEffect('wood', { sourceX: Number.NaN, sourceY: Number.NaN }),
      makeEffect('metal', { x: 400, y: 300, sourceX: 401, sourceY: 301 }),
      makeEffect('earth', {
        angle: Number.NaN,
        seedPhase: Number.NaN,
        arcCurvature: Number.NaN,
        strikeTiltOffsetRad: Number.NaN,
      }),
      makeEffect('fire', { ageMs: -50, durationMs: 400 }),
      makeEffect('__proto__' as unknown as ElementId),
      makeEffect('constructor' as unknown as ElementId),
    ];

    for (const opts of optsList) {
      const rec = createCommandStreamRecorder();
      const initialSnap = rec.getStateSnapshot();
      for (const eff of degenerateEffects) {
        drawCastSigil(rec.ctx, eff, opts);
        expect(rec.getSaveDepth()).toBe(0);
        drawElementProjectile(rec.ctx, eff, opts);
        expect(rec.getSaveDepth()).toBe(0);
        drawElementResidue(rec.ctx, eff, opts);
        expect(rec.getSaveDepth()).toBe(0);
        drawAoeSweepEffect(rec.ctx, eff, opts);
        expect(rec.getSaveDepth()).toBe(0);

        for (const el of ALL_ELEMENTS) {
          for (const [t, e, a] of [
            [Number.NaN, 0.5, 0.8],
            [0.5, Number.NaN, 0.8],
            [0.5, 0.5, Number.NaN],
            [0.5, 0.5, 0],
            [0.5, 0.5, -0.5],
          ] as const) {
            STRIKE_DRAWERS[el](rec.ctx, eff, t, e, a, opts);
            drawUltimateSealRing(rec.ctx, eff, t, e, a, opts);
            expect(rec.getSaveDepth()).toBe(0);
          }
        }
      }
      expect(rec.getMinSaveDepth()).toBe(0);
      expect(rec.nonFinite).toEqual([]);
      expect(rec.getStateSnapshot().m).toEqual(initialSnap.m);
    }
  });

  it('4. enforces static hygiene redlines across src/render/vfxElements.ts and tests/perf-vfx-elements-hotpath.test.ts', () => {
    const ownedFiles = [
      'src/render/vfxElements.ts',
      'tests/perf-vfx-elements-hotpath.test.ts',
    ] as const;
    const explicitAnyRegex = new RegExp([':\\s*an', 'y\\b|\\bas\\s+an', 'y\\b|<an', 'y>'].join(''));
    const suppressionsRegex = new RegExp(
      [
        ['@ts', '-ignore'].join(''),
        ['@ts', '-expect-error'].join(''),
        ['eslint', '-disable'].join(''),
      ].join('|'),
    );
    const blurToken = ['shadow', 'Blur'].join('');
    const pureHexRegex = new RegExp(['#(?:f', 'ff(?:f', 'ff)?|0', '00(?:0', '00)?)\\b'].join(''), 'i');
    const mathRandomToken = ['Math', '.random'].join('');

    for (const relPath of ownedFiles) {
      const src = fs.readFileSync(path.resolve(process.cwd(), relPath), 'utf8');
      const codeOnly = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
      expect(src, `${relPath}: zero explicit any`).not.toMatch(explicitAnyRegex);
      expect(src, `${relPath}: zero lint/ts suppression`).not.toMatch(suppressionsRegex);
      expect(src, `${relPath}: zero shadow blur`).not.toContain(blurToken);
      expect(codeOnly, `${relPath}: zero pure white/black hex`).not.toMatch(pureHexRegex);
      expect(src, `${relPath}: zero non-deterministic rng`).not.toContain(mathRandomToken);
      expect(findForbiddenTerm(src), `${relPath}: zero forbidden term`).toBeNull();
    }
  });
});
