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
import { VIEWPORT } from '../src/render/coords';
import { PALETTE } from '../src/render/palette';
import { BattleVfxDirector, type VfxDirectorOptions } from '../src/render/vfx';
import { WARM_IVORY_GLOW } from '../src/render/vfxElements';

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
  readonly globalAlpha: number;
}

interface RecorderOptions {
  readonly matrix?: Matrix2D;
  readonly omitGetTransform?: boolean;
  readonly omitSetTransform?: boolean;
  readonly throwOnGetTransform?: boolean;
  readonly nonFiniteGetTransform?: boolean;
  readonly throwOnLineCap?: boolean;
  readonly undefinedInitialLineCap?: boolean;
  readonly throwOnFillAt?: number;
  readonly initialLineCap?: CanvasLineCap;
  readonly initialAlpha?: number;
}

interface ParticleParityRecorder {
  readonly ctx: CanvasRenderingContext2D;
  readonly paintOps: string[];
  readonly nonFinite: string[];
  saveCount: number;
  restoreCount: number;
  translateCount: number;
  rotateCount: number;
  setTransformCount: number;
  fillStyleSetCount: number;
  strokeStyleSetCount: number;
  lineWidthSetCount: number;
  getSaveDepth(): number;
  getMinSaveDepth(): number;
  getStateSnapshot(): SavedState;
  digest(): string;
}

interface RawParticleSlot {
  active: boolean;
  kind:
    | 'diamond'
    | 'ink_drop'
    | 'shard'
    | 'hex_shard'
    | 'converge_spark'
    | 'codex_shard'
    | 'ember_spark'
    | 'water_drop'
    | 'leaf_blade'
    | 'metal_gleam'
    | 'rock_chunk';
  ageMs: number;
  durationMs: number;
  x: number;
  y: number;
  vx: number;
  vy: number;
  ay: number;
  drag: number;
  size: number;
  angle: number;
  spin: number;
  color: string;
  accentColor: string;
  alpha: number;
  startX: number;
  startY: number;
  ctrlX: number;
  ctrlY: number;
  endX: number;
  endY: number;
  freezeDuringHitstop: boolean;
  suppressCoreFlare: boolean;
}

interface VfxInternals {
  readonly particles: RawParticleSlot[];
  readonly particleCapacity: number;
  activeParticleCount: number;
  readonly stageEffects: unknown[];
  drawParticles(ctx: CanvasRenderingContext2D): void;
}

function fmt(n: number, digits = 3): string {
  return Number.isFinite(n) ? (Math.abs(n) < 5e-7 ? 0 : n).toFixed(digits) : String(n);
}

function xformPt(m: Matrix2D, x: number, y: number): string {
  return `${fmt(m.a * x + m.c * y + m.e)},${fmt(m.b * x + m.d * y + m.f)}`;
}

function createParticleParityRecorder(opts?: RecorderOptions): ParticleParityRecorder {
  const paintOps: string[] = [];
  const nonFinite: string[] = [];
  let m: Matrix2D = opts?.matrix ?? { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };
  let fillStyle: string = PALETTE.inkDeep;
  let strokeStyle: string = PALETTE.inkDeep;
  let lineWidth = 1;
  let lineCap: CanvasLineCap = opts?.initialLineCap ?? 'butt';
  let rawLineCap: CanvasLineCap | undefined = opts?.undefinedInitialLineCap ? undefined : lineCap;
  let globalAlpha = opts?.initialAlpha ?? 1;
  let saveDepth = 0;
  let minSaveDepth = 0;
  let fillCalls = 0;
  const stack: SavedState[] = [];
  let pathSegs: string[] = [];

  const checkNums = (op: string, nums: readonly number[]): void => {
    for (let i = 0; i < nums.length; i += 1) {
      if (!Number.isFinite(nums[i])) nonFinite.push(`${op}[${i}]=${String(nums[i])}`);
    }
  };

  const snap = (): SavedState => ({
    m: { ...m },
    fillStyle,
    strokeStyle,
    lineWidth,
    lineCap,
    globalAlpha,
  });

  const rec: ParticleParityRecorder = {
    ctx: null as unknown as CanvasRenderingContext2D,
    paintOps,
    nonFinite,
    saveCount: 0,
    restoreCount: 0,
    translateCount: 0,
    rotateCount: 0,
    setTransformCount: 0,
    fillStyleSetCount: 0,
    strokeStyleSetCount: 0,
    lineWidthSetCount: 0,
    getSaveDepth: () => saveDepth,
    getMinSaveDepth: () => minSaveDepth,
    getStateSnapshot: snap,
    digest: () => crypto.createHash('sha256').update(paintOps.join('\n')).digest('hex').slice(0, 24),
  };

  const ctxObj: Record<string, unknown> = {
    get fillStyle(): string {
      return fillStyle;
    },
    set fillStyle(v: string) {
      rec.fillStyleSetCount += 1;
      fillStyle = String(v);
    },
    get strokeStyle(): string {
      return strokeStyle;
    },
    set strokeStyle(v: string) {
      rec.strokeStyleSetCount += 1;
      strokeStyle = String(v);
    },
    get lineWidth(): number {
      return lineWidth;
    },
    set lineWidth(v: number) {
      rec.lineWidthSetCount += 1;
      checkNums('lineWidth', [v]);
      lineWidth = v;
    },
    get lineCap(): CanvasLineCap {
      if (opts?.throwOnLineCap) {
        throw new Error('simulated lineCap getter failure');
      }
      return rawLineCap as CanvasLineCap;
    },
    set lineCap(v: CanvasLineCap) {
      if (v === 'butt' || v === 'round' || v === 'square') {
        lineCap = v;
        rawLineCap = v;
      }
    },
    get globalAlpha(): number {
      return globalAlpha;
    },
    set globalAlpha(v: number) {
      checkNums('globalAlpha', [v]);
      globalAlpha = v;
    },
    save(): void {
      rec.saveCount += 1;
      saveDepth += 1;
      stack.push(snap());
    },
    restore(): void {
      rec.restoreCount += 1;
      saveDepth -= 1;
      if (saveDepth < minSaveDepth) minSaveDepth = saveDepth;
      const prev = stack.pop();
      if (prev) {
        m = { ...prev.m };
        fillStyle = prev.fillStyle;
        strokeStyle = prev.strokeStyle;
        lineWidth = prev.lineWidth;
        lineCap = prev.lineCap;
        globalAlpha = prev.globalAlpha;
      }
    },
    translate(tx: number, ty: number): void {
      rec.translateCount += 1;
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
    rotate(rad: number): void {
      rec.rotateCount += 1;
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
    quadraticCurveTo(cx: number, cy: number, x: number, y: number): void {
      checkNums('quadraticCurveTo', [cx, cy, x, y]);
      pathSegs.push(`Q${xformPt(m, cx, cy)}:${xformPt(m, x, y)}`);
    },
    fill(): void {
      fillCalls += 1;
      if (opts?.throwOnFillAt !== undefined && fillCalls === opts.throwOnFillAt) {
        throw new Error(`simulated fill failure #${fillCalls}`);
      }
      paintOps.push(`F|${fillStyle}|a=${fmt(globalAlpha, 4)}|p=${pathSegs.join(';')}`);
    },
    stroke(): void {
      paintOps.push(
        `S|${strokeStyle}|lw=${fmt(lineWidth, 3)}|lc=${lineCap}|a=${fmt(globalAlpha, 4)}|p=${pathSegs.join(';')}`,
      );
    },
  };

  if (!opts?.omitGetTransform) {
    ctxObj.getTransform = (): Matrix2D => {
      if (opts?.throwOnGetTransform) {
        throw new Error('simulated getTransform failure');
      }
      if (opts?.nonFiniteGetTransform) {
        return { a: Number.NaN, b: 0, c: 0, d: 1, e: 0, f: 0 };
      }
      return { ...m };
    };
  }
  if (!opts?.omitSetTransform) {
    ctxObj.setTransform = (a: number, b: number, c: number, d: number, e: number, f: number): void => {
      rec.setTransformCount += 1;
      checkNums('setTransform', [a, b, c, d, e, f]);
      m = { a, b, c, d, e, f };
    };
  }

  (rec as { ctx: CanvasRenderingContext2D }).ctx = ctxObj as unknown as CanvasRenderingContext2D;
  return rec;
}

const ALL_KINDS: readonly RawParticleSlot['kind'][] = [
  'diamond',
  'converge_spark',
  'ink_drop',
  'shard',
  'hex_shard',
  'codex_shard',
  'ember_spark',
  'water_drop',
  'leaf_blade',
  'metal_gleam',
  'rock_chunk',
];

function seedAllParticleKinds(director: BattleVfxDirector, repeatPerKind: number): void {
  const internals = director as unknown as VfxInternals;
  for (let i = 0; i < internals.particleCapacity; i += 1) {
    const slot = internals.particles[i];
    if (slot) slot.active = false;
  }
  internals.activeParticleCount = 0;
  internals.stageEffects.length = 0;

  const colors = [
    PALETTE.elFire,
    PALETTE.elWater,
    PALETTE.elWood,
    PALETTE.elMetal,
    PALETTE.elEarth,
    WARM_IVORY_GLOW,
  ] as const;
  const accents = [
    PALETTE.amberBright,
    PALETTE.jadeBright,
    PALETTE.inkDeep,
    PALETTE.borderStrong,
  ] as const;

  let idx = 0;
  // Insert 2 delayed (ageMs < 0) active particles at the front to verify early-break accounting
  for (let d = 0; d < 2 && idx < internals.particleCapacity; d += 1) {
    const slot = internals.particles[idx++]!;
    slot.active = true;
    slot.kind = 'diamond';
    slot.ageMs = -45 - d * 10;
    slot.durationMs = 400;
    slot.x = 200;
    slot.y = 200;
    slot.vx = 0;
    slot.vy = 0;
    slot.size = 6;
    slot.angle = 0.2;
    slot.color = PALETTE.elFire;
    slot.accentColor = PALETTE.amberBright;
    slot.alpha = 0.9;
    slot.suppressCoreFlare = false;
    internals.activeParticleCount += 1;
  }

  for (let r = 0; r < repeatPerKind; r += 1) {
    for (let k = 0; k < ALL_KINDS.length && idx < internals.particleCapacity; k += 1) {
      const kind = ALL_KINDS[k]!;
      const slot = internals.particles[idx++]!;
      slot.active = true;
      slot.kind = kind;
      // Cover fadeIn, mid-life, and fadeOut phases deterministically
      slot.ageMs = ((r * 13 + k * 7) % 10) * 35 + 15;
      slot.durationMs = 420;
      slot.x = 180 + ((idx * 37) % 920);
      slot.y = 140 + ((idx * 29) % 440);
      // Exercise both speed > 5 (velocity-aligned) and speed <= 5 (angle fallback)
      const fast = (r + k) % 2 === 0;
      slot.vx = fast ? ((idx % 2 === 0 ? 1 : -1) * (40 + idx * 3)) : 2.5;
      slot.vy = fast ? ((idx % 3 === 0 ? -1 : 1) * (30 + idx * 2)) : -1.5;
      slot.ay = 0;
      slot.drag = 0;
      slot.size = 4.5 + (k % 5) * 1.4;
      slot.angle = (k * 0.61 + r * 0.43) % (Math.PI * 2);
      slot.spin = 0;
      slot.color = colors[(idx + k) % colors.length]!;
      slot.accentColor = accents[(idx + r) % accents.length]!;
      slot.alpha = 0.72 + ((idx % 3) * 0.1);
      slot.suppressCoreFlare = (r % 3) === 2;
      internals.activeParticleCount += 1;
    }
  }
}

describe('VFX drawParticles() hot-path optimization: world-space parity, save/restore/transform elimination & safety', () => {
  it('maintains 100% world-space command parity across all 11 particle kinds, non-identity CTM, and reducedStimulus while cutting save/restore/translate/rotate & metal_gleam withAlpha', () => {
    const configs: readonly { readonly label: string; readonly opts: VfxDirectorOptions; readonly matrix: Matrix2D; readonly lineCap: CanvasLineCap }[] = [
      {
        label: 'normal-identity',
        opts: { reducedMotion: false, reducedStimulus: false },
        matrix: { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 },
        lineCap: 'butt',
      },
      {
        label: 'normal-camera-ctm',
        opts: { reducedMotion: false, reducedStimulus: false },
        matrix: { a: 1.15, b: 0.08, c: -0.08, d: 1.15, e: 42.5, f: -18.25 },
        lineCap: 'square',
      },
      {
        label: 'reducedStimulus-camera-ctm',
        opts: { reducedMotion: false, reducedStimulus: true },
        matrix: { a: 0.92, b: -0.05, c: 0.05, d: 0.92, e: 12, f: 9 },
        lineCap: 'butt',
      },
    ];

    for (const cfg of configs) {
      const director = new BattleVfxDirector(cfg.opts);
      seedAllParticleKinds(director, 7); // 77 visible + 2 delayed = 79 <= 80 capacity

      // Reference path: fallback without getTransform (exact per-particle save/translate/rotate/restore)
      const refRec = createParticleParityRecorder({
        matrix: cfg.matrix,
        omitGetTransform: true,
        initialLineCap: cfg.lineCap,
        initialAlpha: 0.85,
      });
      const refBefore = refRec.getStateSnapshot();
      director.draw(refRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');

      // Optimized path: full Canvas2D with getTransform/setTransform
      const optRec = createParticleParityRecorder({
        matrix: cfg.matrix,
        initialLineCap: cfg.lineCap,
        initialAlpha: 0.85,
      });
      const optBefore = optRec.getStateSnapshot();
      withAlphaProbe.calls = 0;
      director.draw(optRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      const metalAndCodexWithAlphaCalls = withAlphaProbe.calls;

      expect(optRec.nonFinite, `${cfg.label}: zero non-finite args`).toEqual([]);
      expect(optRec.getSaveDepth(), `${cfg.label}: balanced saveDepth`).toBe(0);
      expect(optRec.getMinSaveDepth(), `${cfg.label}: no save underflow`).toBe(0);
      expect(optRec.getStateSnapshot(), `${cfg.label}: caller state untouched`).toEqual(optBefore);
      expect(refRec.getStateSnapshot()).toEqual(refBefore);

      // 100% world-space geometry, color, lineCap, lineWidth, and alpha parity across all 11 particle kinds!
      expect(optRec.paintOps.length).toBeGreaterThan(150);
      expect(optRec.paintOps, `${cfg.label}: world-space paint ops parity`).toEqual(refRec.paintOps);
      expect(optRec.digest(), `${cfg.label}: SHA-256 digest match`).toBe(refRec.digest());

      // RED-BEFORE -> GREEN-AFTER hot-path budgets:
      // Baseline: 77 save + 77 restore + 77 translate + 77 rotate + metal_gleam withAlpha calls
      expect(optRec.saveCount, `${cfg.label}: <= 2 saves`).toBeLessThanOrEqual(2);
      expect(optRec.restoreCount, `${cfg.label}: <= 2 restores`).toBeLessThanOrEqual(2);
      expect(optRec.translateCount, `${cfg.label}: 0 translate calls`).toBe(0);
      expect(optRec.rotateCount, `${cfg.label}: 0 rotate calls`).toBe(0);

      // Only codex_shard (7 particles, dynamic accentColor) should call withAlpha; metal_gleam constant hoisted -> 0!
      expect(metalAndCodexWithAlphaCalls).toBeLessThanOrEqual(7);
    }

    // Pure metal_gleam burst must incur 0 withAlpha calls
    const metalDir = new BattleVfxDirector({ reducedMotion: false, reducedStimulus: false });
    const internals = metalDir as unknown as VfxInternals;
    internals.activeParticleCount = 0;
    internals.stageEffects.length = 0;
    for (let i = 0; i < 24; i += 1) {
      const slot = internals.particles[i]!;
      slot.active = true;
      slot.kind = 'metal_gleam';
      slot.ageMs = 50;
      slot.durationMs = 300;
      slot.x = 300 + i * 12;
      slot.y = 320;
      slot.vx = 180;
      slot.vy = -40;
      slot.size = 6;
      slot.angle = 0.3;
      slot.color = PALETTE.elMetal;
      slot.accentColor = PALETTE.amberBright;
      slot.alpha = 0.9;
      slot.suppressCoreFlare = false;
      internals.activeParticleCount += 1;
    }
    const metalRec = createParticleParityRecorder();
    withAlphaProbe.calls = 0;
    metalDir.draw(metalRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    expect(withAlphaProbe.calls, 'metal_gleam burst must invoke 0 withAlpha calls').toBe(0);
    expect(metalRec.saveCount).toBeLessThanOrEqual(2);
    expect(metalRec.translateCount).toBe(0);
    expect(metalRec.rotateCount).toBe(0);
  });

  it('degrades cleanly on missing/throwing/non-finite getTransform & setTransform and restores caller state on mid-loop fill() throws', () => {
    const director = new BattleVfxDirector({ reducedMotion: false, reducedStimulus: false });
    seedAllParticleKinds(director, 2);

    const refRec = createParticleParityRecorder({ omitGetTransform: true, initialLineCap: 'square', initialAlpha: 0.75 });
    director.draw(refRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');

    for (const opts of [
      { omitSetTransform: true },
      { throwOnGetTransform: true },
      { nonFiniteGetTransform: true },
      { throwOnLineCap: true },
    ] as const) {
      const rec = createParticleParityRecorder({ ...opts, initialLineCap: 'square', initialAlpha: 0.75 });
      const before = rec.getStateSnapshot();
      expect(() => director.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height, 'world')).not.toThrow();
      expect(rec.paintOps).toEqual(refRec.paintOps);
      expect(rec.getSaveDepth()).toBe(0);
      expect(rec.getStateSnapshot()).toEqual(before);
    }

    // Spec-compliant setter with initial undefined lineCap: after codex_shard sets 'round',
    // next particle MUST reset lineCap to validated 'butt' instead of staying stuck on 'round'
    const undefCapRec = createParticleParityRecorder({ undefinedInitialLineCap: true, initialAlpha: 0.75 });
    expect(() => director.draw(undefCapRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world')).not.toThrow();
    expect(undefCapRec.getSaveDepth()).toBe(0);
    const diamondStrokesAfterCodex = undefCapRec.paintOps.filter((op) => op.includes('|lw=0.900|lc='));
    expect(diamondStrokesAfterCodex.length).toBeGreaterThan(0);
    for (const s of diamondStrokesAfterCodex) {
      expect(s, 'particles after codex_shard must not remain stuck on lc=round').toContain('|lc=butt|');
    }

    // Mid-loop fill() throw on BOTH fast-path and fallback-path must restore saveDepth=0 and caller state
    for (const omitGetTransform of [false, true] as const) {
      const throwRec = createParticleParityRecorder({
        omitGetTransform,
        throwOnFillAt: 6,
        initialLineCap: 'square',
        initialAlpha: 0.62,
        matrix: { a: 1.2, b: 0, c: 0, d: 1.2, e: 15, f: 25 },
      });
      const before = throwRec.getStateSnapshot();
      expect(() => director.draw(throwRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world')).toThrow(
        'simulated fill failure #6',
      );
      expect(throwRec.getSaveDepth()).toBe(0);
      expect(throwRec.getMinSaveDepth()).toBe(0);
      expect(throwRec.getStateSnapshot()).toEqual(before);
    }
  });

  it('enforces static redlines across src/render/vfx.ts and tests/perf-vfx-particles-hotpath.test.ts', () => {
    const anyRe = new RegExp(':\\s*an' + 'y\\b|\\bas\\s+an' + 'y\\b|<an' + 'y>');
    const files = [
      path.resolve(__dirname, '../src/render/vfx.ts'),
      path.resolve(__dirname, './perf-vfx-particles-hotpath.test.ts'),
    ];
    for (const fp of files) {
      const src = fs.readFileSync(fp, 'utf8');
      expect(src).not.toContain('Math.' + 'random');
      expect(src).not.toMatch(/shadowBlur\s*=/);
      expect(src).not.toMatch(/['"]#(?:fff|ffffff|000|000000)['"]/i);
      expect(src).not.toContain('@ts-' + 'ignore');
      expect(src).not.toContain('@ts-' + 'expect-error');
      expect(src).not.toContain('eslint-' + 'disable');
      expect(src).not.toMatch(anyRe);
      expect(findForbiddenTerm(src)).toBeNull();
    }
  });
});
