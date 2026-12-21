import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

const withAlphaProbe = vi.hoisted(() => ({
  calls: 0,
}));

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

import { CONTENT_PACK } from '../src/data/content-pack';
import { findForbiddenTerm } from '../src/data/index';
import {
  disposeCreatureCaches,
  drawCreature,
  prewarmCreatureRenderer,
  releaseCreatureContextCache,
  releaseCreatureTransientCaches,
  renderCreatureToCanvas,
  type CreatureRenderSpec,
} from '../src/render/creatures';
import {
  disposeEmblemCaches,
  getEmblemCacheStats,
} from '../src/render/emblems';
import { PALETTE } from '../src/render/palette';

// =============================================================================
// World-Space Visual Parity Canvas2D Recorder
// =============================================================================
// Records every pixel-affecting Canvas2D paint operation (fill, stroke,
// fillRect, strokeRect, drawImage) in WORLD coordinates with full effective
// paint state (style/gradient endpoints & stops, lineWidth, lineCap, lineJoin,
// miterLimit, lineDash, globalAlpha, globalCompositeOperation, clip depth).
// Completely invariant to redundant ctx.save()/restore() refactoring so any
// actual pixel drift (even >= 0.001px or a leaked lineCap/lineJoin/alpha)
// immediately breaks the SHA-256 golden digest.

interface Matrix2D {
  readonly a: number;
  readonly b: number;
  readonly c: number;
  readonly d: number;
  readonly e: number;
  readonly f: number;
}

interface MockGradient {
  readonly kind: 'linear' | 'radial';
  readonly coords: readonly number[];
  readonly stops: Array<{ readonly offset: number; readonly color: string }>;
  addColorStop(offset: number, color: string): void;
}

type PaintStyle = string | MockGradient;

interface SavedCanvasState {
  readonly m: Matrix2D;
  readonly fillStyle: PaintStyle;
  readonly strokeStyle: PaintStyle;
  readonly lineWidth: number;
  readonly lineCap: string;
  readonly lineJoin: string;
  readonly miterLimit: number;
  readonly globalAlpha: number;
  readonly globalCompositeOperation: string;
  readonly lineDash: readonly number[];
  readonly clipCount: number;
}

interface WorldParityRecorder {
  readonly ctx: CanvasRenderingContext2D;
  readonly paintOps: string[];
  readonly nonFinite: string[];
  saveCount: number;
  restoreCount: number;
  linearGradCalls: number;
  radialGradCalls: number;
  getSaveDepth(): number;
  getMinSaveDepth(): number;
  getStateSnapshot(): SavedCanvasState;
  resetCounts(): void;
  digest(): string;
}

function fmtCoord(n: number): string {
  if (!Number.isFinite(n)) return String(n);
  const v = Math.abs(n) < 5e-7 ? 0 : n;
  return v.toFixed(3);
}

function fmtStyleNum(n: number): string {
  if (!Number.isFinite(n)) return String(n);
  const v = Math.abs(n) < 5e-7 ? 0 : n;
  return v.toFixed(4);
}

function xformPt(m: Matrix2D, x: number, y: number): string {
  return `${fmtCoord(m.a * x + m.c * y + m.e)},${fmtCoord(m.b * x + m.d * y + m.f)}`;
}

function fmtMatrixLin(m: Matrix2D): string {
  return `${fmtStyleNum(m.a)},${fmtStyleNum(m.b)},${fmtStyleNum(m.c)},${fmtStyleNum(m.d)}`;
}

function formatPaintStyle(style: PaintStyle, m: Matrix2D): string {
  if (typeof style === 'string') {
    return style;
  }
  const stopsSig = style.stops.map((s) => `${fmtStyleNum(s.offset)}:${s.color}`).join(';');
  if (style.kind === 'linear') {
    const p0 = xformPt(m, style.coords[0]!, style.coords[1]!);
    const p1 = xformPt(m, style.coords[2]!, style.coords[3]!);
    return `lg(${p0}->${p1};${stopsSig})`;
  }
  const c0 = xformPt(m, style.coords[0]!, style.coords[1]!);
  const c1 = xformPt(m, style.coords[3]!, style.coords[4]!);
  return `rg(${c0},${fmtCoord(style.coords[2]!)}->${c1},${fmtCoord(style.coords[5]!)};lin=${fmtMatrixLin(m)};${stopsSig})`;
}

interface InitialCanvasStateOpts {
  readonly fillStyle?: string;
  readonly strokeStyle?: string;
  readonly lineWidth?: number;
  readonly lineCap?: string;
  readonly lineJoin?: string;
  readonly miterLimit?: number;
  readonly globalAlpha?: number;
  readonly globalCompositeOperation?: string;
  readonly lineDash?: readonly number[];
  readonly matrix?: Matrix2D;
}

function createWorldParityRecorder(init?: InitialCanvasStateOpts): WorldParityRecorder {
  const paintOps: string[] = [];
  const nonFinite: string[] = [];

  let m: Matrix2D = init?.matrix ?? { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };
  let fillStyle: PaintStyle = init?.fillStyle ?? PALETTE.inkDeep;
  let strokeStyle: PaintStyle = init?.strokeStyle ?? PALETTE.inkDeep;
  let lineWidth = init?.lineWidth ?? 1;
  let lineCap = init?.lineCap ?? 'butt';
  let lineJoin = init?.lineJoin ?? 'miter';
  let miterLimit = init?.miterLimit ?? 10;
  let globalAlpha = init?.globalAlpha ?? 1;
  let globalCompositeOperation = init?.globalCompositeOperation ?? 'source-over';
  let lineDash: number[] = init?.lineDash ? [...init.lineDash] : [];
  let clipCount = 0;

  let saveDepth = 0;
  let minSaveDepth = 0;
  const stack: SavedCanvasState[] = [];
  let pathSegments: string[] = [];

  const checkNums = (op: string, nums: readonly number[]): void => {
    for (let i = 0; i < nums.length; i += 1) {
      const n = nums[i];
      if (n === undefined || !Number.isFinite(n)) {
        nonFinite.push(`${op}[${i}]=${String(n)}`);
      }
    }
  };

  const recorder: WorldParityRecorder = {
    ctx: null as unknown as CanvasRenderingContext2D,
    paintOps,
    nonFinite,
    saveCount: 0,
    restoreCount: 0,
    linearGradCalls: 0,
    radialGradCalls: 0,
    getSaveDepth: () => saveDepth,
    getMinSaveDepth: () => minSaveDepth,
    getStateSnapshot: () => ({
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
      clipCount,
    }),
    resetCounts: () => {
      recorder.saveCount = 0;
      recorder.restoreCount = 0;
      recorder.linearGradCalls = 0;
      recorder.radialGradCalls = 0;
      paintOps.length = 0;
      nonFinite.length = 0;
    },
    digest: () => crypto.createHash('sha256').update(paintOps.join('\n')).digest('hex').slice(0, 24),
  };

  const ctx = {
    get fillStyle(): PaintStyle {
      return fillStyle;
    },
    set fillStyle(v: PaintStyle) {
      fillStyle = v;
    },
    get strokeStyle(): PaintStyle {
      return strokeStyle;
    },
    set strokeStyle(v: PaintStyle) {
      strokeStyle = v;
    },
    get lineWidth(): number {
      return lineWidth;
    },
    set lineWidth(v: number) {
      checkNums('lineWidth', [v]);
      lineWidth = v;
    },
    get lineCap(): string {
      return lineCap;
    },
    set lineCap(v: string) {
      lineCap = v;
    },
    get lineJoin(): string {
      return lineJoin;
    },
    set lineJoin(v: string) {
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
    get globalCompositeOperation(): string {
      return globalCompositeOperation;
    },
    set globalCompositeOperation(v: string) {
      globalCompositeOperation = v;
    },
    save(): void {
      saveDepth += 1;
      recorder.saveCount += 1;
      stack.push({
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
        clipCount,
      });
    },
    restore(): void {
      saveDepth -= 1;
      recorder.restoreCount += 1;
      if (saveDepth < minSaveDepth) {
        minSaveDepth = saveDepth;
      }
      const prev = stack.pop();
      if (prev !== undefined) {
        m = prev.m;
        fillStyle = prev.fillStyle;
        strokeStyle = prev.strokeStyle;
        lineWidth = prev.lineWidth;
        lineCap = prev.lineCap;
        lineJoin = prev.lineJoin;
        miterLimit = prev.miterLimit;
        globalAlpha = prev.globalAlpha;
        globalCompositeOperation = prev.globalCompositeOperation;
        lineDash = [...prev.lineDash];
        clipCount = prev.clipCount;
      }
    },
    setTransform(a: number, b: number, c: number, d: number, e: number, f: number): void {
      checkNums('setTransform', [a, b, c, d, e, f]);
      m = { a, b, c, d, e, f };
    },
    resetTransform(): void {
      m = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };
    },
    getTransform: () => ({ ...m }),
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
      const cos = Math.cos(rad);
      const sin = Math.sin(rad);
      m = {
        a: m.a * cos + m.c * sin,
        b: m.b * cos + m.d * sin,
        c: -m.a * sin + m.c * cos,
        d: -m.b * sin + m.d * cos,
        e: m.e,
        f: m.f,
      };
    },
    setLineDash(segs: readonly number[]): void {
      checkNums('setLineDash', segs);
      lineDash = [...segs];
    },
    beginPath(): void {
      pathSegments = [];
    },
    closePath(): void {
      pathSegments.push('Z');
    },
    moveTo(x: number, y: number): void {
      checkNums('moveTo', [x, y]);
      pathSegments.push(`M(${xformPt(m, x, y)})`);
    },
    lineTo(x: number, y: number): void {
      checkNums('lineTo', [x, y]);
      pathSegments.push(`L(${xformPt(m, x, y)})`);
    },
    quadraticCurveTo(cpx: number, cpy: number, x: number, y: number): void {
      checkNums('quadraticCurveTo', [cpx, cpy, x, y]);
      pathSegments.push(`Q(${xformPt(m, cpx, cpy)};${xformPt(m, x, y)})`);
    },
    bezierCurveTo(
      cp1x: number,
      cp1y: number,
      cp2x: number,
      cp2y: number,
      x: number,
      y: number,
    ): void {
      checkNums('bezierCurveTo', [cp1x, cp1y, cp2x, cp2y, x, y]);
      pathSegments.push(
        `C(${xformPt(m, cp1x, cp1y)};${xformPt(m, cp2x, cp2y)};${xformPt(m, x, y)})`,
      );
    },
    arc(x: number, y: number, r: number, sa: number, ea: number, ccw = false): void {
      checkNums('arc', [x, y, r, sa, ea]);
      pathSegments.push(
        `A(${xformPt(m, x, y)};lin=${fmtMatrixLin(m)};r=${fmtCoord(r)};${fmtStyleNum(sa)}..${fmtStyleNum(ea)};${ccw ? 1 : 0})`,
      );
    },
    ellipse(
      x: number,
      y: number,
      rx: number,
      ry: number,
      rot: number,
      sa: number,
      ea: number,
    ): void {
      checkNums('ellipse', [x, y, rx, ry, rot, sa, ea]);
      pathSegments.push(
        `E(${xformPt(m, x, y)};lin=${fmtMatrixLin(m)};rx=${fmtCoord(rx)};ry=${fmtCoord(ry)};rot=${fmtStyleNum(rot)};${fmtStyleNum(sa)}..${fmtStyleNum(ea)})`,
      );
    },
    rect(x: number, y: number, w: number, h: number): void {
      checkNums('rect', [x, y, w, h]);
      pathSegments.push(
        `R(${xformPt(m, x, y)};${xformPt(m, x + w, y + h)};lin=${fmtMatrixLin(m)})`,
      );
    },
    clip(): void {
      clipCount += 1;
      paintOps.push(`CLIP[${pathSegments.join('|')}]`);
    },
    fill(): void {
      paintOps.push(
        `FILL[fs=${formatPaintStyle(fillStyle, m)}|ga=${fmtStyleNum(globalAlpha)}|gco=${globalCompositeOperation}|cl=${clipCount}|path=${pathSegments.join('|')}]`,
      );
    },
    stroke(): void {
      paintOps.push(
        `STROKE[ss=${formatPaintStyle(strokeStyle, m)}|lw=${fmtStyleNum(lineWidth)}|lin=${fmtMatrixLin(m)}|lc=${lineCap}|lj=${lineJoin}|ml=${fmtStyleNum(miterLimit)}|ld=${lineDash.map(fmtStyleNum).join(',')}|ga=${fmtStyleNum(globalAlpha)}|gco=${globalCompositeOperation}|cl=${clipCount}|path=${pathSegments.join('|')}]`,
      );
    },
    fillRect(x: number, y: number, w: number, h: number): void {
      checkNums('fillRect', [x, y, w, h]);
      paintOps.push(
        `FILLRECT[${xformPt(m, x, y)}->${xformPt(m, x + w, y + h)}|fs=${formatPaintStyle(fillStyle, m)}|ga=${fmtStyleNum(globalAlpha)}|gco=${globalCompositeOperation}|cl=${clipCount}]`,
      );
    },
    strokeRect(x: number, y: number, w: number, h: number): void {
      checkNums('strokeRect', [x, y, w, h]);
      paintOps.push(
        `STROKERECT[${xformPt(m, x, y)}->${xformPt(m, x + w, y + h)}|ss=${formatPaintStyle(strokeStyle, m)}|lw=${fmtStyleNum(lineWidth)}|lc=${lineCap}|lj=${lineJoin}|ml=${fmtStyleNum(miterLimit)}|ld=${lineDash.map(fmtStyleNum).join(',')}|ga=${fmtStyleNum(globalAlpha)}|gco=${globalCompositeOperation}|cl=${clipCount}]`,
      );
    },
    clearRect(x: number, y: number, w: number, h: number): void {
      checkNums('clearRect', [x, y, w, h]);
      paintOps.push(`CLEARRECT[${xformPt(m, x, y)}->${xformPt(m, x + w, y + h)}]`);
    },
    drawImage(
      _img: unknown,
      sx: number,
      sy: number,
      sw: number,
      sh: number,
      dx: number,
      dy: number,
      dw: number,
      dh: number,
    ): void {
      checkNums('drawImage', [sx, sy, sw, sh, dx, dy, dw, dh]);
      paintOps.push(
        `DRAWIMAGE[src=${fmtCoord(sx)},${fmtCoord(sy)},${fmtCoord(sw)},${fmtCoord(sh)}|dst=${xformPt(m, dx, dy)}->${xformPt(m, dx + dw, dy + dh)}|ga=${fmtStyleNum(globalAlpha)}|gco=${globalCompositeOperation}]`,
      );
    },
    createLinearGradient(x0: number, y0: number, x1: number, y1: number): CanvasGradient {
      checkNums('createLinearGradient', [x0, y0, x1, y1]);
      recorder.linearGradCalls += 1;
      const stops: Array<{ readonly offset: number; readonly color: string }> = [];
      const grad: MockGradient = {
        kind: 'linear',
        coords: [x0, y0, x1, y1],
        stops,
        addColorStop(offset: number, color: string) {
          checkNums('addColorStop', [offset]);
          stops.push({ offset, color });
        },
      };
      return grad as unknown as CanvasGradient;
    },
    createRadialGradient(
      x0: number,
      y0: number,
      r0: number,
      x1: number,
      y1: number,
      r1: number,
    ): CanvasGradient {
      checkNums('createRadialGradient', [x0, y0, r0, x1, y1, r1]);
      recorder.radialGradCalls += 1;
      const stops: Array<{ readonly offset: number; readonly color: string }> = [];
      const grad: MockGradient = {
        kind: 'radial',
        coords: [x0, y0, r0, x1, y1, r1],
        stops,
        addColorStop(offset: number, color: string) {
          checkNums('addColorStop', [offset]);
          stops.push({ offset, color });
        },
      };
      return grad as unknown as CanvasGradient;
    },
  } as unknown as CanvasRenderingContext2D;

  (recorder as { ctx: CanvasRenderingContext2D }).ctx = ctx;
  return recorder;
}

// Fast minimal bench context simulating Blink Canvas2D method bindings
interface FastBenchCtx {
  readonly ctx: CanvasRenderingContext2D;
  saveCalls: number;
  restoreCalls: number;
  saveDepth: number;
  gradCalls: number;
  reset(): void;
}

function createFastBenchCtx(): FastBenchCtx {
  const fakeGrad = { addColorStop() {} } as unknown as CanvasGradient;
  const noop = (): void => {};
  const bench: FastBenchCtx = {
    ctx: null as unknown as CanvasRenderingContext2D,
    saveCalls: 0,
    restoreCalls: 0,
    saveDepth: 0,
    gradCalls: 0,
    reset() {
      bench.saveCalls = 0;
      bench.restoreCalls = 0;
      bench.gradCalls = 0;
    },
  };
  const ctx = {
    fillStyle: PALETTE.inkDeep,
    strokeStyle: PALETTE.inkDeep,
    lineWidth: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
    miterLimit: 10,
    globalAlpha: 1,
    globalCompositeOperation: 'source-over',
    save(): void {
      bench.saveCalls += 1;
      bench.saveDepth += 1;
    },
    restore(): void {
      bench.restoreCalls += 1;
      bench.saveDepth -= 1;
    },
    setTransform: noop,
    resetTransform: noop,
    getTransform: () => ({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }),
    translate: noop,
    scale: noop,
    rotate: noop,
    setLineDash: noop,
    clearRect: noop,
    beginPath: noop,
    closePath: noop,
    moveTo: noop,
    lineTo: noop,
    quadraticCurveTo: noop,
    bezierCurveTo: noop,
    arc: noop,
    ellipse: noop,
    rect: noop,
    clip: noop,
    fill: noop,
    stroke: noop,
    fillRect: noop,
    strokeRect: noop,
    drawImage: noop,
    createLinearGradient(): CanvasGradient {
      bench.gradCalls += 1;
      return fakeGrad;
    },
    createRadialGradient(): CanvasGradient {
      bench.gradCalls += 1;
      return fakeGrad;
    },
  } as unknown as CanvasRenderingContext2D;
  (bench as { ctx: CanvasRenderingContext2D }).ctx = ctx;
  return bench;
}

// =============================================================================
// Representative Battle & Parity Matrix (All 4 Clans + Bosses + Affixes + States)
// =============================================================================

const BATTLE_SQUAD_SPECS: readonly CreatureRenderSpec[] = [
  { speciesId: 'corrode_moss', clan: 'corrode', element: 'wood', facing: 'right' },
  { speciesId: 'seal_stele', clan: 'seal', element: 'earth', facing: 'right', affixes: ['affix_stone_shell'] },
  { speciesId: 'echo_eave', clan: 'echo', element: 'metal', facing: 'right' },
  { speciesId: 'ember_candle', clan: 'ember', element: 'fire', facing: 'left' },
  {
    speciesId: 'corrode_abyss',
    clan: 'corrode',
    element: 'water',
    facing: 'left',
    isBoss: true,
    affixes: ['affix_night_stride', 'affix_abyss_mark'],
  },
  { speciesId: 'echo_knell', clan: 'echo', element: 'metal', facing: 'left' },
];

const PARITY_SIZES = [28, 48, 84, 128] as const;

let restoreDoc: (() => void) | null = null;

afterEach(() => {
  disposeCreatureCaches();
  vi.restoreAllMocks();
  if (restoreDoc !== null) {
    restoreDoc();
    restoreDoc = null;
  }
});

describe('Creatures hot-path visual parity & contract suite', () => {
  it('prints and validates golden world-space paint digests across all 4 clans, all 84 species, bosses, affixes, undiscovered, flash, facing & sizes (28/48/84/128)', () => {
    disposeCreatureCaches();

    // 1. Matrix across representative species from all 4 clans x 4 sizes x state variants
    const matrixRec = createWorldParityRecorder();
    for (const size of PARITY_SIZES) {
      for (let i = 0; i < BATTLE_SQUAD_SPECS.length; i += 1) {
        const base = BATTLE_SQUAD_SPECS[i]!;
        drawCreature(matrixRec.ctx, base, size * 0.5, size * 0.5, size, 1.35 + i * 0.25);
        expect(matrixRec.getSaveDepth()).toBe(0);
        expect(matrixRec.getMinSaveDepth()).toBe(0);
        expect(matrixRec.nonFinite).toEqual([]);

        drawCreature(
          matrixRec.ctx,
          { ...base, undiscovered: true },
          size * 0.5,
          size * 0.5,
          size,
          0.75,
        );
        expect(matrixRec.getSaveDepth()).toBe(0);

        drawCreature(
          matrixRec.ctx,
          { ...base, hitFlash: 0.72, facing: base.facing === 'left' ? 'right' : 'left' },
          size * 0.5,
          size * 0.5,
          size,
          2.1,
        );
        expect(matrixRec.getSaveDepth()).toBe(0);
      }
    }
    const matrixDigest = matrixRec.digest();

    // 2. Full 84-species sweep across all bodyForm/coreStyle/crownStyle/flankVariant permutations
    disposeCreatureCaches();
    const allSpeciesRec = createWorldParityRecorder();
    for (let i = 0; i < CONTENT_PACK.species.length; i += 1) {
      const sp = CONTENT_PACK.species[i]!;
      const spec: CreatureRenderSpec = {
        speciesId: sp.id,
        clan: sp.clan,
        element: sp.element,
        isBoss: sp.rarity === 'boss' || i % 17 === 0,
        undiscovered: i % 11 === 0,
        facing: i % 2 === 0 ? 'right' : 'left',
        hitFlash: i % 13 === 0 ? 0.65 : 0,
        affixes: i % 5 === 0 ? ['affix_a', 'affix_b'] : undefined,
      };
      drawCreature(allSpeciesRec.ctx, spec, 64, 64, 128, 0.9 + (i % 7) * 0.15);
      expect(allSpeciesRec.getSaveDepth()).toBe(0);
      expect(allSpeciesRec.getMinSaveDepth()).toBe(0);
      expect(allSpeciesRec.nonFinite).toEqual([]);
    }
    const allSpeciesDigest = allSpeciesRec.digest();

    // 3. Source-atop offscreen hit-flash parity
    const prevDoc = Object.getOwnPropertyDescriptor(globalThis, 'document');
    const scratchRec = createWorldParityRecorder();
    Object.defineProperty(globalThis, 'document', {
      configurable: true,
      writable: true,
      value: {
        createElement(tag: string) {
          if (tag.toLowerCase() !== 'canvas') {
            throw new Error(`Unexpected tag ${tag}`);
          }
          return {
            width: 0,
            height: 0,
            getContext: (kind: string) => (kind === '2d' ? scratchRec.ctx : null),
          };
        },
      },
    });
    restoreDoc = () => {
      if (prevDoc === undefined) Reflect.deleteProperty(globalThis, 'document');
      else Object.defineProperty(globalThis, 'document', prevDoc);
    };

    disposeCreatureCaches();
    const atopStageRec = createWorldParityRecorder();
    for (const spec of BATTLE_SQUAD_SPECS) {
      drawCreature(atopStageRec.ctx, { ...spec, hitFlash: 0.8 }, 80, 80, 128, 1.1);
      expect(atopStageRec.getSaveDepth()).toBe(0);
      expect(scratchRec.getSaveDepth()).toBe(0);
    }
    const atopDigest = `${atopStageRec.digest()}:${scratchRec.digest()}`;

    // 4. Dirty caller Canvas2D state preservation (lineCap/lineJoin/miterLimit/globalAlpha/lineDash/transform)
    disposeCreatureCaches();
    const dirtyInit: InitialCanvasStateOpts = {
      fillStyle: PALETTE.amberPrimary,
      strokeStyle: PALETTE.jadeBright,
      lineWidth: 3.5,
      lineCap: 'round',
      lineJoin: 'bevel',
      miterLimit: 2.5,
      globalAlpha: 0.73,
      globalCompositeOperation: 'lighter',
      lineDash: [7, 3],
      matrix: { a: 1.25, b: 0, c: 0, d: 1.25, e: 13, f: 29 },
    };
    const dirtyRec = createWorldParityRecorder(dirtyInit);
    const beforeDirty = dirtyRec.getStateSnapshot();
    for (const spec of BATTLE_SQUAD_SPECS) {
      drawCreature(dirtyRec.ctx, spec, 64, 64, 96, 1.5);
      expect(dirtyRec.getSaveDepth()).toBe(0);
      expect(dirtyRec.getStateSnapshot()).toEqual(beforeDirty);
    }
    const dirtyDigest = dirtyRec.digest();

    // R69-B9O ([R169-2]): Undiscovered structural strokes raised to opaque PALETTE.borderStrong / 0.85 (>= 3.0:1 across 13 models);
    // paintOps counts (2465/3153) & discovered-only GOLDEN_ATOP_DIGEST / GOLDEN_DIRTY_STATE_DIGEST are bit-identical.
    const GOLDEN_MATRIX_DIGEST = 'e0574c9afbc86b47e0837e0c';
    const GOLDEN_ALL_SPECIES_DIGEST = 'b7845578205a6fcd77b61956';
    const GOLDEN_ATOP_DIGEST = '3980f2e0dedc2f35311b3555:00a8776e36a651526764c8aa';
    const GOLDEN_DIRTY_STATE_DIGEST = 'fb919ae8b8dde5b8d9e2c2bf';

    expect(matrixRec.paintOps.length).toBe(2465);
    expect(allSpeciesRec.paintOps.length).toBe(3153);
    expect(matrixDigest).toBe(GOLDEN_MATRIX_DIGEST);
    expect(allSpeciesDigest).toBe(GOLDEN_ALL_SPECIES_DIGEST);
    expect(atopDigest).toBe(GOLDEN_ATOP_DIGEST);
    expect(dirtyDigest).toBe(GOLDEN_DIRTY_STATE_DIGEST);
  });

  it('enforces bounded gradient caching, zero string-key gradient lookups, and context release semantics', () => {
    disposeCreatureCaches();
    const ctxA = createFastBenchCtx();
    const ctxB = createFastBenchCtx();

    // Warm both contexts
    for (const spec of BATTLE_SQUAD_SPECS) {
      drawCreature(ctxA.ctx, spec, 64, 64, 128, 0);
      drawCreature(ctxB.ctx, spec, 64, 64, 128, 0);
    }
    expect(ctxA.gradCalls).toBeGreaterThan(0);
    expect(ctxB.gradCalls).toBeGreaterThan(0);

    // Steady-state frames hit cache (0 new gradients)
    ctxA.reset();
    ctxB.reset();
    for (const spec of BATTLE_SQUAD_SPECS) {
      drawCreature(ctxA.ctx, spec, 64, 64, 128, 0.4);
      drawCreature(ctxB.ctx, spec, 64, 64, 128, 0.4);
    }
    expect(ctxA.gradCalls).toBe(0);
    expect(ctxB.gradCalls).toBe(0);

    // Releasing ctxA evicts ONLY ctxA while ctxB stays hot
    releaseCreatureContextCache(ctxA.ctx);
    drawCreature(ctxA.ctx, BATTLE_SQUAD_SPECS[0]!, 64, 64, 128, 0.6);
    drawCreature(ctxB.ctx, BATTLE_SQUAD_SPECS[0]!, 64, 64, 128, 0.6);
    expect(ctxA.gradCalls).toBeGreaterThan(0);
    expect(ctxB.gradCalls).toBe(0);

    // Extreme oversized coordinates (>2400px) remain collision-free & cache cleanly
    ctxA.reset();
    drawCreature(ctxA.ctx, BATTLE_SQUAD_SPECS[3]!, 1500, 1500, 3000, 0);
    const largeFirstGrads = ctxA.gradCalls;
    expect(largeFirstGrads).toBeGreaterThan(0);
    ctxA.reset();
    drawCreature(ctxA.ctx, BATTLE_SQUAD_SPECS[3]!, 1500, 1500, 3000, 0.25);
    expect(ctxA.gradCalls).toBe(0);
    expect(ctxA.saveDepth).toBe(0);

    // releaseCreatureTransientCaches preserves live ctxB cache
    releaseCreatureTransientCaches();
    ctxB.reset();
    drawCreature(ctxB.ctx, BATTLE_SQUAD_SPECS[3]!, 64, 64, 128, 0.8);
    expect(ctxB.gradCalls).toBe(0);

    // prewarmCreatureRenderer works directly onto targetCtx with 0x0 clip
    disposeCreatureCaches();
    const prewarmCtx = createWorldParityRecorder();
    const warmed = prewarmCreatureRenderer(BATTLE_SQUAD_SPECS, [84, 128], prewarmCtx.ctx);
    expect(warmed).toBe(BATTLE_SQUAD_SPECS.length * 2);
    expect(prewarmCtx.getSaveDepth()).toBe(0);

    // renderCreatureToCanvas returns sized canvas and drops transient context cache
    const prevDoc = Object.getOwnPropertyDescriptor(globalThis, 'document');
    const canvasSpy = createFastBenchCtx();
    Object.defineProperty(globalThis, 'document', {
      configurable: true,
      writable: true,
      value: {
        createElement: () => ({
          width: 0,
          height: 0,
          getContext: (k: string) => (k === '2d' ? canvasSpy.ctx : null),
        }),
      },
    });
    restoreDoc = () => {
      if (prevDoc === undefined) Reflect.deleteProperty(globalThis, 'document');
      else Object.defineProperty(globalThis, 'document', prevDoc);
    };
    const canvas = renderCreatureToCanvas(BATTLE_SQUAD_SPECS[0]!, 96, 0);
    expect(canvas.width).toBe(96);
    expect(canvas.height).toBe(96);
    expect(canvasSpy.gradCalls).toBeGreaterThan(0);
    canvasSpy.reset();
    drawCreature(canvasSpy.ctx, BATTLE_SQUAD_SPECS[0]!, 48, 48, 96, 0);
    expect(canvasSpy.gradCalls).toBeGreaterThan(0);
  });

  it('meets strict hot-path budgets across 2,000 battle-unit renders (save/restore, withAlpha, WeakMap.get, zero gradient string keys)', () => {
    disposeCreatureCaches();
    const bench = createFastBenchCtx();

    // Warm pass (populate species genomes + gradient cache)
    for (const spec of BATTLE_SQUAD_SPECS) {
      drawCreature(bench.ctx, spec, 128, 128, 128, 0);
      drawCreature(bench.ctx, spec, 128, 128, 84, 0);
    }

    const totalRenders = 2000;
    bench.reset();
    withAlphaProbe.calls = 0;

    let stringMapGets = 0;
    let gradStringMapGets = 0;
    let numberMapGets = 0;
    let weakMapGets = 0;

    const origMapGet = Map.prototype.get;
    const origWeakMapGet = WeakMap.prototype.get;
    const mapGetSpy = vi.spyOn(Map.prototype, 'get').mockImplementation(function (
      this: Map<unknown, unknown>,
      key: unknown,
    ) {
      if (typeof key === 'string') {
        stringMapGets += 1;
        if (/^(?:ink|jade|flash|rune|boss|erim):/.test(key)) {
          gradStringMapGets += 1;
        }
      } else if (typeof key === 'number') {
        numberMapGets += 1;
      }
      return origMapGet.call(this, key);
    });
    const weakMapGetSpy = vi.spyOn(WeakMap.prototype, 'get').mockImplementation(function (
      this: WeakMap<object, unknown>,
      key: object,
    ) {
      weakMapGets += 1;
      return origWeakMapGet.call(this, key);
    });

    try {
      for (let i = 0; i < totalRenders; i += 1) {
        const spec = BATTLE_SQUAD_SPECS[i % BATTLE_SQUAD_SPECS.length]!;
        const size = i % 2 === 0 ? 128 : 84;
        drawCreature(bench.ctx, spec, 128, 128, size, i * 0.016);
      }
    } finally {
      mapGetSpy.mockRestore();
      weakMapGetSpy.mockRestore();
    }

    const saveCalls = bench.saveCalls;
    const restoreCalls = bench.restoreCalls;
    const withAlphaCalls = withAlphaProbe.calls;
    const gradCacheMisses = bench.gradCalls;

    // Separate unspied wall-time timing pass across 2,000 draws
    const timingBench = createFastBenchCtx();
    for (const spec of BATTLE_SQUAD_SPECS) {
      drawCreature(timingBench.ctx, spec, 128, 128, 128, 0);
      drawCreature(timingBench.ctx, spec, 128, 128, 84, 0);
    }
    const t0 = performance.now();
    for (let i = 0; i < totalRenders; i += 1) {
      const spec = BATTLE_SQUAD_SPECS[i % BATTLE_SQUAD_SPECS.length]!;
      const size = i % 2 === 0 ? 128 : 84;
      drawCreature(timingBench.ctx, spec, 128, 128, size, i * 0.016);
    }
    const elapsedMs = performance.now() - t0;

    expect(bench.saveDepth).toBe(0);
    expect(timingBench.saveDepth).toBe(0);
    expect(saveCalls).toBe(restoreCalls);
    expect(gradCacheMisses).toBe(0);
    expect(elapsedMs).toBeGreaterThanOrEqual(0);

    // Strict hot-path ceilings (RED-BEFORE baseline -> GREEN-AFTER):
    // Baseline: saveCalls=20,330, withAlphaCalls=16,001, weakMapGets=8,001, stringMapGets=26,002, numberMapGets=0
    expect(saveCalls).toBeLessThanOrEqual(4500);
    expect(withAlphaCalls).toBe(0);
    expect(weakMapGets).toBeLessThanOrEqual(totalRenders);
    expect(gradStringMapGets).toBe(0);
    expect(numberMapGets).toBeGreaterThanOrEqual(8000);
    expect(stringMapGets).toBeLessThanOrEqual(3500);
  });

  it('enforces static hot-path hygiene and guarded boss/affix layer dispatch in src/render/creatures.ts', () => {
    const src = fs.readFileSync(path.resolve(__dirname, '../src/render/creatures.ts'), 'utf8');
    expect(findForbiddenTerm(src)).toBeNull();
    expect(src).not.toContain('@ts-ignore');
    expect(src).not.toContain('@ts-expect-error');
    expect(src).not.toContain('eslint-disable');
    expect(src).not.toContain('Math.random(');
    expect(src).not.toContain('shadowBlur');
    expect(src).not.toMatch(/:\s*any\b|\bas\s+any\b|<any>/);
    expect(src).not.toMatch(/['"`]#(?:FFF(?:FFF)?|000(?:000)?)['"`]/i);
    // Zero template-string keys for cached gradients
    expect(src).not.toMatch(/`(ink|jade|flash|rune|boss|erim):/);

    // Verify renderCreatureLayers guards boss & affix sub-renderers before calling them
    const fnStart = src.indexOf('function renderCreatureLayers(');
    expect(fnStart).toBeGreaterThan(-1);
    const fnEnd = src.indexOf('\nfunction ', fnStart + 1);
    const layersFn = src.slice(fnStart, fnEnd > fnStart ? fnEnd : fnStart + 1500);
    expect(layersFn).toMatch(/if\s*\(\s*m\.isBoss\s*\)\s*\{[\s\S]*?drawBossBackHalo\(/);
    expect(layersFn).toMatch(/if\s*\(\s*m\.isBoss\s*\)\s*\{[\s\S]*?drawBossCrownSeal\(/);
    expect(layersFn).toMatch(/spec\.affixes\.length\s*>\s*0\s*\)\s*\{[\s\S]*?drawAffixPips\(/);
  });

  it('guards null/invalid ctx without throwing or poisoning activeGradCacheDepth', () => {
    disposeCreatureCaches();
    const spec = BATTLE_SQUAD_SPECS[0]!;

    expect(() =>
      drawCreature(null as unknown as CanvasRenderingContext2D, spec, 64, 64, 128, 0),
    ).not.toThrow();
    expect(() =>
      drawCreature(undefined as unknown as CanvasRenderingContext2D, spec, 64, 64, 128, 0),
    ).not.toThrow();
    expect(() =>
      drawCreature({} as unknown as CanvasRenderingContext2D, spec, 64, 64, 128, 0),
    ).not.toThrow();
  });

  it('prevents throwing ctx.save() from poisoning activeGradCacheDepth, leaking context refs, or breaking cache eviction', () => {
    disposeCreatureCaches();
    const spec = BATTLE_SQUAD_SPECS[0]!;
    const throwingSaveCtx = {
      ...createFastBenchCtx().ctx,
      save(): void {
        throw new Error('ctx-save-failed');
      },
      restore(): void {},
    } as unknown as CanvasRenderingContext2D;
    expect(() => drawCreature(throwingSaveCtx, spec, 64, 64, 128, 0)).toThrow('ctx-save-failed');

    // Warm a valid context; when drawCreature exits, activeGradCacheCtx must be cleared to null
    // (proving activeGradCacheDepth === 0 and no strong module-level reference leaks).
    const valid = createFastBenchCtx();
    drawCreature(valid.ctx, spec, 64, 64, 128, 0);
    expect(valid.saveDepth).toBe(0);
    expect(valid.gradCalls).toBeGreaterThan(0);

    // On a subsequent draw, WeakMap.prototype.get must be called once for valid.ctx because
    // activeGradCacheCtx was released when the prior drawCreature returned.
    valid.reset();
    let weakMapGetsForValid = 0;
    const origWeakMapGet = WeakMap.prototype.get;
    const wmSpy = vi.spyOn(WeakMap.prototype, 'get').mockImplementation(function (
      this: WeakMap<object, unknown>,
      key: object,
    ) {
      if (key === valid.ctx) {
        weakMapGetsForValid += 1;
      }
      return origWeakMapGet.call(this, key);
    });
    try {
      drawCreature(valid.ctx, spec, 64, 64, 128, 0.25);
    } finally {
      wmSpy.mockRestore();
    }
    expect(valid.gradCalls).toBe(0);
    expect(weakMapGetsForValid).toBe(1);

    // releaseCreatureContextCache(valid.ctx) must cleanly evict gradients and force rebuild
    releaseCreatureContextCache(valid.ctx);
    valid.reset();
    drawCreature(valid.ctx, spec, 64, 64, 128, 0.5);
    expect(valid.gradCalls).toBeGreaterThan(0);

    // disposeCreatureCaches() must also reset depth cleanly even after throwing save()
    expect(() => drawCreature(throwingSaveCtx, spec, 64, 64, 128, 0)).toThrow('ctx-save-failed');
    disposeCreatureCaches();
    drawCreature(valid.ctx, spec, 64, 64, 128, 0);
    valid.reset();
    let weakMapGetsAfterDispose = 0;
    const wmSpy2 = vi.spyOn(WeakMap.prototype, 'get').mockImplementation(function (
      this: WeakMap<object, unknown>,
      key: object,
    ) {
      if (key === valid.ctx) {
        weakMapGetsAfterDispose += 1;
      }
      return origWeakMapGet.call(this, key);
    });
    try {
      drawCreature(valid.ctx, spec, 64, 64, 128, 0.2);
    } finally {
      wmSpy2.mockRestore();
    }
    expect(valid.gradCalls).toBe(0);
    expect(weakMapGetsAfterDispose).toBe(1);
  });

  it('unwinds activeGradCacheDepth and saveDepth cleanly to 0 on mid-draw throw (standard and boss specs)', () => {
    disposeCreatureCaches();
    const cases = [
      { spec: BATTLE_SQUAD_SPECS[0]!, throwOnFill: 2 },
      { spec: BATTLE_SQUAD_SPECS[4]!, throwOnFill: 6 },
    ] as const;
    const origWeakMapGet = WeakMap.prototype.get;

    for (const { spec, throwOnFill } of cases) {
      const bench = createFastBenchCtx();
      // Warm cache first so mid-draw throw hits activeGradCache and tests unwinding of an already-cached ctx
      drawCreature(bench.ctx, spec, 64, 64, 128, 0.2);
      expect(bench.saveDepth).toBe(0);

      let fillCalls = 0;
      const origFill = bench.ctx.fill;
      bench.ctx.fill = () => {
        fillCalls += 1;
        if (fillCalls === throwOnFill) {
          throw new Error('mid-draw-fill-boom');
        }
        Reflect.apply(origFill, bench.ctx, []);
      };

      expect(() => drawCreature(bench.ctx, spec, 64, 64, 128, 0.4)).toThrow('mid-draw-fill-boom');
      expect(bench.saveDepth).toBe(0);

      // Restore normal fill and verify module-level activeGradCacheCtx was unwound to null
      bench.ctx.fill = origFill;
      let weakMapGets = 0;
      const wmSpy = vi.spyOn(WeakMap.prototype, 'get').mockImplementation(function (
        this: WeakMap<object, unknown>,
        key: object,
      ) {
        if (key === bench.ctx) {
          weakMapGets += 1;
        }
        return origWeakMapGet.call(this, key);
      });
      try {
        drawCreature(bench.ctx, spec, 64, 64, 128, 0.6);
      } finally {
        wmSpy.mockRestore();
      }
      expect(bench.saveDepth).toBe(0);
      expect(weakMapGets).toBe(1);

      // Verify releaseCreatureContextCache works cleanly after mid-draw throw recovery
      releaseCreatureContextCache(bench.ctx);
      bench.reset();
      drawCreature(bench.ctx, spec, 64, 64, 128, 0.8);
      expect(bench.gradCalls).toBeGreaterThan(0);
    }
  });

  it('invalidates activeGradCache safely on re-entrant releaseCreatureContextCache and nested renderCreatureToCanvas', () => {
    disposeCreatureCaches();

    // 1. Re-entrant releaseCreatureContextCache(outerCtx) mid-draw right after a cached gradient fill
    const emberSpec = BATTLE_SQUAD_SPECS[3]!;
    const outer = createFastBenchCtx();
    drawCreature(outer.ctx, emberSpec, 64, 64, 128, 0);
    outer.reset();
    drawCreature(outer.ctx, emberSpec, 64, 64, 128, 0.2);
    expect(outer.gradCalls).toBe(0);

    let releasedMidDraw = false;
    const origOuterFill = outer.ctx.fill;
    outer.ctx.fill = () => {
      Reflect.apply(origOuterFill, outer.ctx, []);
      if (!releasedMidDraw && typeof outer.ctx.fillStyle === 'object') {
        releasedMidDraw = true;
        releaseCreatureContextCache(outer.ctx);
      }
    };
    outer.reset();
    drawCreature(outer.ctx, emberSpec, 64, 64, 128, 0.4);
    outer.ctx.fill = origOuterFill;
    expect(releasedMidDraw).toBe(true);
    expect(outer.saveDepth).toBe(0);
    // Remaining gradients after the mid-draw release must have been rebuilt
    expect(outer.gradCalls).toBeGreaterThan(0);

    // First gradient drawn before mid-draw release was evicted too, so next draw rebuilds it
    outer.reset();
    drawCreature(outer.ctx, emberSpec, 64, 64, 128, 0.6);
    expect(outer.gradCalls).toBeGreaterThan(0);

    // 2. Nested renderCreatureToCanvas called while an outer drawCreature is active (depth > 0)
    const prevDoc = Object.getOwnPropertyDescriptor(globalThis, 'document');
    const inner = createFastBenchCtx();
    Object.defineProperty(globalThis, 'document', {
      configurable: true,
      writable: true,
      value: {
        createElement: () => ({
          width: 0,
          height: 0,
          getContext: (k: string) => (k === '2d' ? inner.ctx : null),
        }),
      },
    });
    restoreDoc = () => {
      if (prevDoc === undefined) Reflect.deleteProperty(globalThis, 'document');
      else Object.defineProperty(globalThis, 'document', prevDoc);
    };

    const nestedSpec = BATTLE_SQUAD_SPECS[0]!;
    const host = createFastBenchCtx();
    let innerCallsAfterNestedRender = -1;
    let nestedTriggered = false;
    const origTranslate = host.ctx.translate;
    host.ctx.translate = (tx: number, ty: number) => {
      origTranslate.call(host.ctx, tx, ty);
      if (!nestedTriggered) {
        nestedTriggered = true;
        // Executes while host's drawCreature holds activeGradCacheDepth === 1
        renderCreatureToCanvas(nestedSpec, 96, 0);
        expect(inner.gradCalls).toBeGreaterThan(0);
        // Immediately redraw on inner.ctx while depth is STILL >= 1:
        // renderCreatureToCanvas MUST have cleared activeGradCacheCtx via releaseCreatureContextCache(ctx)
        inner.reset();
        drawCreature(inner.ctx, nestedSpec, 48, 48, 96, 0);
        innerCallsAfterNestedRender = inner.gradCalls;
      }
    };

    drawCreature(host.ctx, nestedSpec, 48, 48, 96, 0);
    host.ctx.translate = origTranslate;
    expect(nestedTriggered).toBe(true);
    expect(host.saveDepth).toBe(0);
    expect(inner.saveDepth).toBe(0);
    expect(innerCallsAfterNestedRender).toBeGreaterThan(0);
  });

  it('prevents 32-bit ToInt32 wraparound & overflow gradient key collisions and bypasses cache at extreme sizes without cache pollution', () => {
    disposeCreatureCaches();

    // 1. 32-bit ToInt32 wraparound collision guard:
    // makeFlashGradient uses q1 = Math.round(size * 0.44 * 2) = Math.round(size * 0.88).
    // At sizeA = 100 -> q1 = 88 -> u1 = 2136 (radial radius = 44 * 1.08 = 47.520).
    // At sizeB = (2^32 + 88) / 0.88 -> q1 = 2^32 + 88 -> u1 = 2^32 + 2136,
    // whose low 32 bits match 2136 under JS bitwise ToInt32!
    const flashSpec: CreatureRenderSpec = { ...BATTLE_SQUAD_SPECS[0]!, hitFlash: 0.75 };
    const rec = createWorldParityRecorder();
    drawCreature(rec.ctx, flashSpec, 0, 0, 100, 0);
    expect(rec.radialGradCalls).toBeGreaterThan(0);
    expect(rec.nonFinite).toEqual([]);
    const baseFlashOps = rec.paintOps.filter(
      (op) => op.includes('rg(') && op.includes('255, 246, 223'),
    );
    expect(baseFlashOps.length).toBeGreaterThan(0);
    expect(baseFlashOps[0]).toContain(',47.520;');

    const wrappedSize = (2 ** 32 + 88) / 0.88;
    rec.resetCounts();
    drawCreature(rec.ctx, flashSpec, 0, 0, wrappedSize, 0);
    expect(rec.radialGradCalls).toBeGreaterThan(0);
    expect(rec.getSaveDepth()).toBe(0);
    expect(rec.nonFinite).toEqual([]);
    // Must NOT falsely reuse size=100's 47.520px radial flash gradient via ToInt32 wraparound
    const wrappedFlashOps = rec.paintOps.filter(
      (op) => op.includes('rg(') && op.includes('255, 246, 223'),
    );
    expect(wrappedFlashOps.length).toBeGreaterThan(0);
    for (const op of wrappedFlashOps) {
      expect(op).not.toContain(',47.520;');
    }

    // 2. Extreme sizes (size = 200_000 and size = 2^32) exceed overflow coordinate bounds [-65536, 65535],
    // so out-of-range gradients return NaN keys and bypass the cache cleanly (always freshly created, zero collisions).
    const hugeBench = createFastBenchCtx();
    drawCreature(hugeBench.ctx, flashSpec, 0, 0, 200_000, 0);
    expect(hugeBench.gradCalls).toBeGreaterThan(0);
    hugeBench.reset();
    drawCreature(hugeBench.ctx, flashSpec, 0, 0, 200_000, 0.25);
    expect(hugeBench.gradCalls).toBeGreaterThan(0);
    expect(hugeBench.saveDepth).toBe(0);

    // 3. Extreme sizes (size >= 2_000_000 & size = 2^32) must NOT pollute or evict the 512-entry gradient cache
    disposeCreatureCaches();
    const pollBench = createFastBenchCtx();
    for (const spec of BATTLE_SQUAD_SPECS) {
      drawCreature(pollBench.ctx, spec, 64, 64, 128, 0);
    }
    pollBench.reset();
    for (const spec of BATTLE_SQUAD_SPECS) {
      drawCreature(pollBench.ctx, spec, 64, 64, 128, 0.2);
    }
    expect(pollBench.gradCalls).toBe(0);

    let mapSetsDuringExtreme = 0;
    const origMapSet = Map.prototype.set;
    const mapSetSpy = vi.spyOn(Map.prototype, 'set').mockImplementation(function (
      this: Map<unknown, unknown>,
      k: unknown,
      v: unknown,
    ) {
      mapSetsDuringExtreme += 1;
      return origMapSet.call(this, k, v);
    });
    try {
      for (let i = 0; i < 600; i += 1) {
        const spec = BATTLE_SQUAD_SPECS[i % BATTLE_SQUAD_SPECS.length]!;
        const extremeSize = i % 2 === 0 ? 2_000_000 + i * 100 : 2 ** 32 + i * 100;
        drawCreature(pollBench.ctx, spec, 0, 0, extremeSize, 0);
      }
    } finally {
      mapSetSpy.mockRestore();
    }
    expect(mapSetsDuringExtreme).toBe(0);
    expect(pollBench.saveDepth).toBe(0);

    // All normal size=128 entries must remain 100% hot in the 512-entry cache after 600 extreme-size renders
    pollBench.reset();
    for (const spec of BATTLE_SQUAD_SPECS) {
      drawCreature(pollBench.ctx, spec, 64, 64, 128, 0.4);
    }
    expect(pollBench.gradCalls).toBe(0);
  });

  it('[P1-1] isolates re-entrant drawCreatureDirect metrics so nested renderCreatureToCanvas never corrupts outer SCRATCH_METRICS', () => {
    disposeCreatureCaches();

    const outerSpec: CreatureRenderSpec = {
      speciesId: 'ember_candle',
      clan: 'ember',
      element: 'fire',
      isBoss: true,
      facing: 'right',
    };
    const innerSpec: CreatureRenderSpec = {
      speciesId: 'corrode_moss',
      clan: 'corrode',
      element: 'wood',
      isBoss: false,
      facing: 'left',
    };

    // Baseline outer recording without re-entry
    const baselineRec = createWorldParityRecorder();
    drawCreature(baselineRec.ctx, outerSpec, 64, 64, 128, 0.75);
    expect(baselineRec.getSaveDepth()).toBe(0);
    expect(baselineRec.getMinSaveDepth()).toBe(0);
    expect(baselineRec.nonFinite).toEqual([]);
    const baselineDigest = baselineRec.digest();

    // Stub document for nested renderCreatureToCanvas inside outerCtx.translate
    const prevDoc = Object.getOwnPropertyDescriptor(globalThis, 'document');
    const innerRec = createWorldParityRecorder();
    Object.defineProperty(globalThis, 'document', {
      configurable: true,
      writable: true,
      value: {
        createElement(tag: string) {
          if (tag.toLowerCase() !== 'canvas') {
            throw new Error(`Unexpected tag ${tag}`);
          }
          return {
            width: 0,
            height: 0,
            getContext: (kind: string) => (kind === '2d' ? innerRec.ctx : null),
          };
        },
      },
    });
    restoreDoc = () => {
      if (prevDoc === undefined) Reflect.deleteProperty(globalThis, 'document');
      else Object.defineProperty(globalThis, 'document', prevDoc);
    };

    disposeCreatureCaches();
    const outerRec = createWorldParityRecorder();
    let reentered = false;
    const origTranslate = outerRec.ctx.translate;
    outerRec.ctx.translate = (tx: number, ty: number) => {
      origTranslate.call(outerRec.ctx, tx, ty);
      if (!reentered) {
        reentered = true;
        renderCreatureToCanvas(innerSpec, 28, 0.25);
      }
    };

    drawCreature(outerRec.ctx, outerSpec, 64, 64, 128, 0.75);
    outerRec.ctx.translate = origTranslate;

    expect(reentered).toBe(true);
    expect(innerRec.paintOps.length).toBeGreaterThan(0);
    expect(innerRec.getSaveDepth()).toBe(0);
    expect(outerRec.getSaveDepth()).toBe(0);
    expect(outerRec.getMinSaveDepth()).toBe(0);
    expect(outerRec.nonFinite).toEqual([]);
    expect(outerRec.digest()).toBe(baselineDigest);
    expect(outerRec.paintOps).toEqual(baselineRec.paintOps);

    // 2. Re-entry inside outerCtx.translate AFTER calling disposeCreatureCaches() first
    //    (must NOT allow disposeCreatureCaches() to reset scratch-metrics ownership lock)
    disposeCreatureCaches();
    innerRec.resetCounts();
    const disposeThenReenterRec = createWorldParityRecorder();
    let disposedAndReentered = false;
    const origTranslate2 = disposeThenReenterRec.ctx.translate;
    disposeThenReenterRec.ctx.translate = (tx: number, ty: number) => {
      origTranslate2.call(disposeThenReenterRec.ctx, tx, ty);
      if (!disposedAndReentered) {
        disposedAndReentered = true;
        disposeCreatureCaches();
        renderCreatureToCanvas(innerSpec, 28, 0.25);
      }
    };
    drawCreature(disposeThenReenterRec.ctx, outerSpec, 64, 64, 128, 0.75);
    disposeThenReenterRec.ctx.translate = origTranslate2;

    expect(disposedAndReentered).toBe(true);
    expect(innerRec.paintOps.length).toBeGreaterThan(0);
    expect(innerRec.getSaveDepth()).toBe(0);
    expect(disposeThenReenterRec.getSaveDepth()).toBe(0);
    expect(disposeThenReenterRec.getMinSaveDepth()).toBe(0);
    expect(disposeThenReenterRec.nonFinite).toEqual([]);
    expect(disposeThenReenterRec.digest()).toBe(baselineDigest);
    expect(disposeThenReenterRec.paintOps).toEqual(baselineRec.paintOps);

    // 3. Re-entry inside outerCtx.save() (fires BEFORE activeGradCacheDepth += 1)
    disposeCreatureCaches();
    innerRec.resetCounts();
    const saveReenterRec = createWorldParityRecorder();
    let reenteredInSave = false;
    const origSave = saveReenterRec.ctx.save;
    saveReenterRec.ctx.save = () => {
      origSave.call(saveReenterRec.ctx);
      if (!reenteredInSave) {
        reenteredInSave = true;
        renderCreatureToCanvas(innerSpec, 28, 0.25);
      }
    };
    drawCreature(saveReenterRec.ctx, outerSpec, 64, 64, 128, 0.75);
    saveReenterRec.ctx.save = origSave;

    expect(reenteredInSave).toBe(true);
    expect(innerRec.paintOps.length).toBeGreaterThan(0);
    expect(innerRec.getSaveDepth()).toBe(0);
    expect(saveReenterRec.getSaveDepth()).toBe(0);
    expect(saveReenterRec.getMinSaveDepth()).toBe(0);
    expect(saveReenterRec.nonFinite).toEqual([]);
    expect(saveReenterRec.digest()).toBe(baselineDigest);
    expect(saveReenterRec.paintOps).toEqual(baselineRec.paintOps);

    // 4. Throwing outerCtx.save() releases scratchMetricsInUse cleanly in outer finally
    //    (subsequent normal draw matches baseline with saveDepth === 0 and zero lock leak)
    disposeCreatureCaches();
    const throwingSaveRec = createWorldParityRecorder();
    throwingSaveRec.ctx.save = () => {
      throw new Error('outer-save-boom');
    };
    expect(() => drawCreature(throwingSaveRec.ctx, outerSpec, 64, 64, 128, 0.75)).toThrow(
      'outer-save-boom',
    );
    expect(throwingSaveRec.getSaveDepth()).toBe(0);

    const postThrowRec = createWorldParityRecorder();
    drawCreature(postThrowRec.ctx, outerSpec, 64, 64, 128, 0.75);
    expect(postThrowRec.getSaveDepth()).toBe(0);
    expect(postThrowRec.getMinSaveDepth()).toBe(0);
    expect(postThrowRec.nonFinite).toEqual([]);
    expect(postThrowRec.digest()).toBe(baselineDigest);
    expect(postThrowRec.paintOps).toEqual(baselineRec.paintOps);

    // Confirm static structure: independent scratchMetricsInUse lock released in finally and never reset in disposeCreatureCaches
    const src = fs.readFileSync(path.resolve(__dirname, '../src/render/creatures.ts'), 'utf8');
    expect(src).toContain('let scratchMetricsInUse = false;');
    const disposeStart = src.indexOf('export function disposeCreatureCaches(');
    const disposeEnd = src.indexOf('\nfunction ', disposeStart + 1);
    const disposeBody = src.slice(disposeStart, disposeEnd > disposeStart ? disposeEnd : disposeStart + 1200);
    expect(disposeBody).not.toContain('scratchMetricsInUse');
    expect(disposeBody).not.toContain('activeGradCacheDepth = 0');
  });

  it('[P1-4] sanitizes huge finite timeSec (Number.MAX_VALUE / -Number.MAX_VALUE / 1e308) to 0 without NaN/Infinity emission', () => {
    disposeCreatureCaches();
    const hugeTimes = [Number.MAX_VALUE, -Number.MAX_VALUE, 1e308, -1e308] as const;

    for (const spec of BATTLE_SQUAD_SPECS) {
      const refRec = createWorldParityRecorder();
      drawCreature(refRec.ctx, spec, 64, 64, 128, 0);
      expect(refRec.getSaveDepth()).toBe(0);
      expect(refRec.nonFinite).toEqual([]);
      const refDigest = refRec.digest();

      for (const hugeTime of hugeTimes) {
        const rec = createWorldParityRecorder();
        expect(() => drawCreature(rec.ctx, spec, 64, 64, 128, hugeTime)).not.toThrow();
        expect(rec.nonFinite, `${spec.speciesId} timeSec=${hugeTime}`).toEqual([]);
        expect(rec.getSaveDepth(), `${spec.speciesId} timeSec=${hugeTime} saveDepth`).toBe(0);
        expect(rec.getMinSaveDepth(), `${spec.speciesId} timeSec=${hugeTime} minSaveDepth`).toBe(0);
        expect(rec.digest(), `${spec.speciesId} timeSec=${hugeTime} parity with t=0`).toBe(refDigest);
        expect(rec.paintOps).toEqual(refRec.paintOps);
      }
    }
  });

  it('[P2-2 / 83ed20fe P1-3 / R2 P2-1 & P2-2] aborts source-atop hitFlash safely without drawImage(0x0), isolates cross-epoch breaker with stable createElement, and guards re-entrant hitFlash via flashScratchInUse', () => {
    disposeCreatureCaches();
    const prevDoc = Object.getOwnPropertyDescriptor(globalThis, 'document');
    let scratchBench = createFastBenchCtx();
    let scratchClearRectCalls = 0;
    const createdCanvases: Array<{ width: number; height: number }> = [];

    type CreateElementMode =
      | 'normal'
      | 'fail_null_ctx'
      | 'dispose_then_throw'
      | 'missing_getContext_dispose_on_zero_width'
      | 'missing_getContext_dispose_in_getter'
      | 'sCtx_fill_dispose_then_throw';
    let createElementMode: CreateElementMode = 'normal';

    // Single stable document.createElement function reference so flashScratchInitFailures WeakMap key never changes!
    const stableCreateElement = function createElement(tag: string) {
      if (tag.toLowerCase() !== 'canvas') {
        throw new Error(`Unexpected tag ${tag}`);
      }
      if (createElementMode === 'fail_null_ctx') {
        const nullCtxCanvas = {
          width: 0,
          height: 0,
          getContext: () => null,
        };
        createdCanvases.push(nullCtxCanvas);
        return nullCtxCanvas;
      }
      if (createElementMode === 'dispose_then_throw') {
        disposeCreatureCaches();
        throw new Error('createElement boom after dispose');
      }
      if (createElementMode === 'missing_getContext_dispose_on_zero_width') {
        let w = 64;
        let h = 64;
        let disposedOnZero = false;
        const brokenCanvas = {
          get width() {
            return w;
          },
          set width(v: number) {
            w = v;
            if (v === 0 && !disposedOnZero) {
              disposedOnZero = true;
              disposeCreatureCaches();
            }
          },
          get height() {
            return h;
          },
          set height(v: number) {
            h = v;
          },
          // getContext intentionally absent -> hits releaseOffscreenCanvas(created) -> width=0 triggers disposeCreatureCaches()
        };
        createdCanvases.push(brokenCanvas);
        return brokenCanvas;
      }
      if (createElementMode === 'missing_getContext_dispose_in_getter') {
        let disposedInGetter = false;
        const getterCanvas = {
          width: 64,
          height: 64,
          get getContext() {
            if (!disposedInGetter) {
              disposedInGetter = true;
              disposeCreatureCaches();
            }
            return undefined;
          },
        };
        createdCanvases.push(getterCanvas);
        return getterCanvas;
      }

      const localBench = createFastBenchCtx();
      const origClearRect = localBench.ctx.clearRect;
      localBench.ctx.clearRect = (x: number, y: number, w: number, h: number) => {
        scratchClearRectCalls += 1;
        origClearRect.call(localBench.ctx, x, y, w, h);
      };
      if (createElementMode === 'sCtx_fill_dispose_then_throw') {
        let boomed = false;
        const origFill = localBench.ctx.fill;
        localBench.ctx.fill = () => {
          Reflect.apply(origFill, localBench.ctx, []);
          if (!boomed) {
            boomed = true;
            disposeCreatureCaches();
            throw new Error('sCtx fill boom after dispose');
          }
        };
      }
      scratchBench = localBench;
      const canvas = {
        width: 0,
        height: 0,
        getContext: (kind: string) => (kind === '2d' ? localBench.ctx : null),
      };
      createdCanvases.push(canvas);
      return canvas;
    };

    Object.defineProperty(globalThis, 'document', {
      configurable: true,
      writable: true,
      value: { createElement: stableCreateElement },
    });
    restoreDoc = () => {
      if (prevDoc === undefined) Reflect.deleteProperty(globalThis, 'document');
      else Object.defineProperty(globalThis, 'document', prevDoc);
    };

    const flashSpec: CreatureRenderSpec = {
      speciesId: 'ember_candle',
      clan: 'ember',
      element: 'fire',
      hitFlash: 0.8,
    };
    const otherFlashSpec: CreatureRenderSpec = {
      speciesId: 'seal_stele',
      clan: 'seal',
      element: 'earth',
      hitFlash: 0.75,
    };

    const makeGuardedStage = () => {
      const stage = createWorldParityRecorder();
      let zeroDimDrawImageCalls = 0;
      let validDrawImageCalls = 0;
      let disposeAndThrowOnDrawImage = false;
      const origStageDrawImage = stage.ctx.drawImage;
      (stage.ctx as unknown as Record<string, unknown>).drawImage = function (
        img: { width?: number; height?: number } | null | undefined,
        ...rest: unknown[]
      ) {
        if (!img || img.width === 0 || img.height === 0) {
          zeroDimDrawImageCalls += 1;
          throw new Error('InvalidStateError: drawImage called with 0x0 canvas');
        }
        if (disposeAndThrowOnDrawImage) {
          disposeAndThrowOnDrawImage = false;
          disposeCreatureCaches();
          throw new Error('drawImage boom after dispose');
        }
        validDrawImageCalls += 1;
        Reflect.apply(origStageDrawImage, stage.ctx, [img, ...rest]);
      };
      return {
        stage,
        getZeroDimCalls: () => zeroDimDrawImageCalls,
        getValidCalls: () => validDrawImageCalls,
        setDisposeAndThrowOnDrawImage: (v: boolean) => {
          disposeAndThrowOnDrawImage = v;
        },
        resetDrawCounters: () => {
          zeroDimDrawImageCalls = 0;
          validDrawImageCalls = 0;
        },
      };
    };

    const primary = makeGuardedStage();

    // 1. Warm sharedFlashScratchCtx gradient cache so all ember_candle + flash gradients exist in Map
    drawCreature(primary.stage.ctx, flashSpec, 64, 64, 128, 0);
    expect(primary.stage.getSaveDepth()).toBe(0);
    expect(scratchBench.saveDepth).toBe(0);
    expect(scratchBench.gradCalls).toBeGreaterThan(0);
    expect(primary.getValidCalls()).toBe(1);
    expect(primary.getZeroDimCalls()).toBe(0);

    // Confirm steady-state hitFlash hits warm cache (0 new gradients)
    scratchBench.reset();
    drawCreature(primary.stage.ctx, flashSpec, 64, 64, 128, 0.2);
    expect(scratchBench.gradCalls).toBe(0);
    expect(primary.getValidCalls()).toBe(2);

    // 2. Re-enter releaseCreatureTransientCaches() right after the first gradient-filled op on sharedFlashScratchCtx:
    //    MUST NOT call drawImage(0x0), MUST paint real vector flash fallback onto stage, and MUST invalidate activeGradCache.
    let releasedMidFlash = false;
    const origScratchFill = scratchBench.ctx.fill;
    scratchBench.ctx.fill = () => {
      Reflect.apply(origScratchFill, scratchBench.ctx, []);
      if (!releasedMidFlash && typeof scratchBench.ctx.fillStyle === 'object') {
        releasedMidFlash = true;
        releaseCreatureTransientCaches();
      }
    };

    scratchBench.reset();
    primary.stage.resetCounts();
    primary.resetDrawCounters();
    expect(() => drawCreature(primary.stage.ctx, flashSpec, 64, 64, 128, 0.4)).not.toThrow();
    scratchBench.ctx.fill = origScratchFill;

    expect(releasedMidFlash).toBe(true);
    expect(primary.stage.getSaveDepth()).toBe(0);
    expect(scratchBench.saveDepth).toBe(0);
    expect(primary.getZeroDimCalls(), 'must never pass 0x0 scratch canvas to stage.ctx.drawImage').toBe(0);
    expect(primary.getValidCalls(), 'aborted source-atop flash must not blit partial scratch').toBe(0);
    expect(primary.stage.paintOps.length).toBeGreaterThan(5);
    expect(primary.stage.paintOps.some((op) => op.includes('255, 246, 223'))).toBe(true);
    expect(scratchBench.gradCalls).toBeGreaterThan(0);

    // 3. [R2 P2-1] Genuine cross-epoch flashScratchInitFailures isolation using the SINGLE stable createElement key:
    //    First sanity-check that 5 real same-epoch failures DO trip the breaker (proving threshold === 5).
    disposeCreatureCaches();
    createElementMode = 'fail_null_ctx';
    for (let i = 0; i < 5; i += 1) {
      drawCreature(primary.stage.ctx, flashSpec, 64, 64, 128, 0.1 * i);
    }
    createElementMode = 'normal';
    primary.resetDrawCounters();
    drawCreature(primary.stage.ctx, flashSpec, 64, 64, 128, 0.6);
    expect(primary.getValidCalls(), '5 same-epoch failures must latch breaker').toBe(0);

    //    Now test ALL 4 cross-epoch "disposeCreatureCaches() then fail" sites:
    //    If ANY site leaks a failure count into the new epoch, adding 4 real failures (1 + 4 = 5)
    //    will immediately trip the breaker and fail the 5th healthy draw (validDrawImageCalls === 0)!
    const crossEpochScenarios: readonly {
      readonly label: string;
      readonly mode: CreateElementMode;
      readonly drawImageBoom?: boolean;
    }[] = [
      { label: 'createElement dispose+throw', mode: 'dispose_then_throw' },
      {
        label: 'missing getContext -> releaseOffscreenCanvas width=0 dispose',
        mode: 'missing_getContext_dispose_on_zero_width',
      },
      {
        label: 'missing getContext -> getContext getter dispose',
        mode: 'missing_getContext_dispose_in_getter',
      },
      { label: 'sCtx.fill dispose+throw', mode: 'sCtx_fill_dispose_then_throw' },
      { label: 'stage.ctx.drawImage dispose+throw', mode: 'normal', drawImageBoom: true },
    ];

    for (const scenario of crossEpochScenarios) {
      disposeCreatureCaches();
      primary.stage.resetCounts();
      primary.resetDrawCounters();
      createElementMode = scenario.mode;
      if (scenario.drawImageBoom) {
        primary.setDisposeAndThrowOnDrawImage(true);
      }

      // Cross-epoch failure (calls disposeCreatureCaches() before failing)
      expect(
        () => drawCreature(primary.stage.ctx, flashSpec, 64, 64, 128, 0.7),
        scenario.label,
      ).not.toThrow();
      expect(primary.getZeroDimCalls(), `${scenario.label}: zero-dim drawImage`).toBe(0);
      expect(primary.getValidCalls(), `${scenario.label}: no valid blit on failed draw`).toBe(0);
      expect(primary.stage.paintOps.length, `${scenario.label}: vector fallback ops`).toBeGreaterThan(5);
      expect(primary.stage.getSaveDepth(), `${scenario.label}: saveDepth`).toBe(0);

      // Same new epoch (NO disposeCreatureCaches!): 4 real init failures -> count must be 4 (< 5), NOT 5!
      createElementMode = 'fail_null_ctx';
      for (let k = 0; k < 4; k += 1) {
        drawCreature(primary.stage.ctx, flashSpec, 64, 64, 128, 0.8 + k * 0.05);
      }

      // 5th draw in the same new epoch with healthy createElement MUST still succeed via source-atop!
      createElementMode = 'normal';
      primary.stage.resetCounts();
      primary.resetDrawCounters();
      drawCreature(primary.stage.ctx, flashSpec, 64, 64, 128, 1.1);
      expect(primary.getZeroDimCalls(), `${scenario.label}: healthy 5th zero-dim`).toBe(0);
      expect(
        primary.getValidCalls(),
        `${scenario.label}: cross-epoch failure must NOT leak into new epoch breaker (4 real failures must stay below threshold 5)`,
      ).toBe(1);
      expect(primary.stage.getSaveDepth()).toBe(0);
    }
    void scratchClearRectCalls;
    void otherFlashSpec;
  });

  it('[83ed20fe R2 P2-2] guards same-epoch re-entrant hitFlash via flashScratchInUse (createElement & renderCreatureLayers) without leaking or clobbering sharedFlashScratch', () => {
    disposeCreatureCaches();
    const prevDoc = Object.getOwnPropertyDescriptor(globalThis, 'document');
    let scratchBench = createFastBenchCtx();
    let scratchClearRectCalls = 0;
    const createdCanvases: Array<{ width: number; height: number }> = [];
    let onCreateElementReenter: (() => void) | null = null;
    let reenterInCreateTriggered = false;

    const stableCreateElement = function createElement(tag: string) {
      if (tag.toLowerCase() !== 'canvas') {
        throw new Error(`Unexpected tag ${tag}`);
      }
      if (onCreateElementReenter !== null && !reenterInCreateTriggered) {
        reenterInCreateTriggered = true;
        onCreateElementReenter();
      }
      const localBench = createFastBenchCtx();
      const origClearRect = localBench.ctx.clearRect;
      localBench.ctx.clearRect = (x: number, y: number, w: number, h: number) => {
        scratchClearRectCalls += 1;
        origClearRect.call(localBench.ctx, x, y, w, h);
      };
      scratchBench = localBench;
      const canvas = {
        width: 0,
        height: 0,
        getContext: (kind: string) => (kind === '2d' ? localBench.ctx : null),
      };
      createdCanvases.push(canvas);
      return canvas;
    };

    Object.defineProperty(globalThis, 'document', {
      configurable: true,
      writable: true,
      value: { createElement: stableCreateElement },
    });
    restoreDoc = () => {
      if (prevDoc === undefined) Reflect.deleteProperty(globalThis, 'document');
      else Object.defineProperty(globalThis, 'document', prevDoc);
    };

    const flashSpec: CreatureRenderSpec = {
      speciesId: 'ember_candle',
      clan: 'ember',
      element: 'fire',
      hitFlash: 0.8,
    };
    const otherFlashSpec: CreatureRenderSpec = {
      speciesId: 'seal_stele',
      clan: 'seal',
      element: 'earth',
      hitFlash: 0.75,
    };

    const makeGuardedStage = () => {
      const stage = createWorldParityRecorder();
      let zeroDimDrawImageCalls = 0;
      let validDrawImageCalls = 0;
      const origStageDrawImage = stage.ctx.drawImage;
      (stage.ctx as unknown as Record<string, unknown>).drawImage = function (
        img: { width?: number; height?: number } | null | undefined,
        ...rest: unknown[]
      ) {
        if (!img || img.width === 0 || img.height === 0) {
          zeroDimDrawImageCalls += 1;
          throw new Error('InvalidStateError: drawImage called with 0x0 canvas');
        }
        validDrawImageCalls += 1;
        Reflect.apply(origStageDrawImage, stage.ctx, [img, ...rest]);
      };
      return {
        stage,
        getZeroDimCalls: () => zeroDimDrawImageCalls,
        getValidCalls: () => validDrawImageCalls,
        resetDrawCounters: () => {
          zeroDimDrawImageCalls = 0;
          validDrawImageCalls = 0;
        },
      };
    };

    // Path 2a: sharedFlashScratch === null -> createElement callback re-enters same-epoch hitFlash draw.
    // Inner draw must degrade cleanly to vector flash without allocating/leaking an innerCanvas or clobbering outer.
    const primary = makeGuardedStage();
    const inner2a = makeGuardedStage();
    onCreateElementReenter = () => {
      drawCreature(inner2a.stage.ctx, otherFlashSpec, 64, 64, 128, 0.25);
    };
    expect(() => drawCreature(primary.stage.ctx, flashSpec, 64, 64, 128, 0.35)).not.toThrow();
    onCreateElementReenter = null;

    expect(reenterInCreateTriggered).toBe(true);
    expect(createdCanvases.length, 'Path 2a: must allocate only 1 scratch canvas (no leaked innerCanvas)').toBe(1);
    expect(inner2a.getValidCalls(), 'Path 2a: inner reentrant hitFlash must degrade to vector flash').toBe(0);
    expect(inner2a.getZeroDimCalls()).toBe(0);
    expect(inner2a.stage.paintOps.length, 'Path 2a: inner vector flash painted').toBeGreaterThan(5);
    expect(inner2a.stage.getSaveDepth()).toBe(0);
    expect(primary.getValidCalls(), 'Path 2a: outer hitFlash must still succeed via source-atop').toBe(1);
    expect(primary.getZeroDimCalls()).toBe(0);
    expect(primary.stage.getSaveDepth()).toBe(0);
    disposeCreatureCaches();
    for (const c of createdCanvases) {
      expect(c.width).toBe(0);
      expect(c.height).toBe(0);
    }

    // Path 2b: same-epoch hitFlash re-entry inside outer renderCreatureLayers:
    // Inner draw must degrade to vector flash and NEVER call clearRect on outer's active sharedFlashScratch!
    primary.stage.resetCounts();
    primary.resetDrawCounters();
    scratchClearRectCalls = 0;
    drawCreature(primary.stage.ctx, flashSpec, 64, 64, 128, 0);
    expect(primary.getValidCalls()).toBe(1);

    const inner2b = makeGuardedStage();
    let reenteredInRender = false;
    const origFill2b = scratchBench.ctx.fill;
    scratchBench.ctx.fill = () => {
      Reflect.apply(origFill2b, scratchBench.ctx, []);
      if (!reenteredInRender) {
        reenteredInRender = true;
        drawCreature(inner2b.stage.ctx, otherFlashSpec, 64, 64, 128, 0.45);
      }
    };

    primary.stage.resetCounts();
    primary.resetDrawCounters();
    scratchClearRectCalls = 0;
    expect(() => drawCreature(primary.stage.ctx, flashSpec, 64, 64, 128, 0.55)).not.toThrow();
    scratchBench.ctx.fill = origFill2b;

    expect(reenteredInRender).toBe(true);
    expect(scratchClearRectCalls, 'Path 2b: outer scratch must be cleared exactly once (inner must NOT wipe it)').toBe(1);
    expect(inner2b.getValidCalls(), 'Path 2b: inner reentrant hitFlash must degrade to vector flash').toBe(0);
    expect(inner2b.getZeroDimCalls()).toBe(0);
    expect(inner2b.stage.paintOps.length, 'Path 2b: inner vector flash painted').toBeGreaterThan(5);
    expect(inner2b.stage.getSaveDepth()).toBe(0);
    expect(primary.getValidCalls(), 'Path 2b: outer hitFlash must complete via source-atop').toBe(1);
    expect(primary.getZeroDimCalls()).toBe(0);
    expect(primary.stage.getSaveDepth()).toBe(0);
    expect(scratchBench.saveDepth).toBe(0);

    // Static contract: flashScratchInUse is declared and NEVER reset in disposeCreatureCaches or releaseSharedFlashScratch
    const src = fs.readFileSync(path.resolve(__dirname, '../src/render/creatures.ts'), 'utf8');
    expect(src).toContain('let flashScratchInUse = false;');
    const disposeStart = src.indexOf('export function disposeCreatureCaches(');
    const disposeEnd = src.indexOf('\nfunction ', disposeStart + 1);
    const disposeBody = src.slice(disposeStart, disposeEnd > disposeStart ? disposeEnd : disposeStart + 1200);
    expect(disposeBody).not.toContain('flashScratchInUse');
    const releaseStart = src.indexOf('function releaseSharedFlashScratch(');
    const releaseEnd = src.indexOf('\nexport function ', releaseStart + 1);
    const releaseBody = src.slice(releaseStart, releaseEnd > releaseStart ? releaseEnd : releaseStart + 800);
    expect(releaseBody).not.toContain('flashScratchInUse');
  });

  it('[83ed20fe P1-4] guards drawCreature and prewarmCreatureRenderer against huge finite sizes/coords overflowing to Infinity', () => {
    disposeCreatureCaches();
    const bossSpec: CreatureRenderSpec = {
      speciesId: 'corrode_abyss',
      clan: 'corrode',
      element: 'water',
      isBoss: true,
      affixes: ['affix_night_stride', 'affix_abyss_mark'],
    };

    const drawCases: readonly [number, number, number][] = [
      [1.5e308, 1.5e308, 1e308],
      [64, 64, Number.MAX_VALUE],
      [1.5e308, 0, 5e307],
      [-1.5e308, -1.5e308, 5e307],
    ];
    for (const [cx, cy, size] of drawCases) {
      const rec = createWorldParityRecorder();
      expect(() => drawCreature(rec.ctx, bossSpec, cx, cy, size, 0)).not.toThrow();
      expect(rec.nonFinite, `drawCreature(${cx}, ${cy}, ${size}) nonFinite`).toEqual([]);
      expect(
        rec.paintOps.some((op) => op.includes('Infinity') || op.includes('NaN')),
        `drawCreature(${cx}, ${cy}, ${size}) emitted non-finite world coord`,
      ).toBe(false);
      expect(rec.getSaveDepth(), `drawCreature(${cx}, ${cy}, ${size}) saveDepth`).toBe(0);
      expect(rec.paintOps.length, `drawCreature(${cx}, ${cy}, ${size}) skipped overflow draw`).toBe(0);
    }

    // prewarmCreatureRenderer with clip-capable targetCtx
    const prewarmRec = createWorldParityRecorder();
    let warmedTarget = -1;
    expect(() => {
      warmedTarget = prewarmCreatureRenderer([bossSpec], [Number.MAX_VALUE, 1e308], prewarmRec.ctx);
    }).not.toThrow();
    expect(warmedTarget).toBe(0);
    expect(prewarmRec.nonFinite).toEqual([]);
    expect(prewarmRec.getSaveDepth()).toBe(0);
    expect(prewarmRec.paintOps.length).toBe(0);

    // prewarmCreatureRenderer fallback without targetCtx
    const prevDoc = Object.getOwnPropertyDescriptor(globalThis, 'document');
    let fallbackCanvasCreates = 0;
    const fallbackRec = createWorldParityRecorder();
    Object.defineProperty(globalThis, 'document', {
      configurable: true,
      writable: true,
      value: {
        createElement: () => {
          fallbackCanvasCreates += 1;
          return {
            width: 0,
            height: 0,
            getContext: (k: string) => (k === '2d' ? fallbackRec.ctx : null),
          };
        },
      },
    });
    restoreDoc = () => {
      if (prevDoc === undefined) Reflect.deleteProperty(globalThis, 'document');
      else Object.defineProperty(globalThis, 'document', prevDoc);
    };
    let warmedFallback = -1;
    expect(() => {
      warmedFallback = prewarmCreatureRenderer([bossSpec], [Number.MAX_VALUE]);
    }).not.toThrow();
    expect(warmedFallback).toBe(0);
    expect(fallbackCanvasCreates).toBe(0);
    expect(fallbackRec.nonFinite).toEqual([]);
    expect(fallbackRec.getSaveDepth()).toBe(0);
  });

  it('[24fdde54 A-1] prevents warm sharedFlashScratch re-entrant disposeCreatureCaches from resurrecting zeroed canvas or leaking sharedFlashScratchCtx', () => {
    disposeCreatureCaches();
    const prevDoc = Object.getOwnPropertyDescriptor(globalThis, 'document');

    interface TrackedScratchCanvas {
      width: number;
      height: number;
      getContext: (kind: string) => CanvasRenderingContext2D | null;
      readonly bench: ReturnType<typeof createFastBenchCtx>;
    }

    const createdCanvases: TrackedScratchCanvas[] = [];
    const stableCreateElement = function createElement(tag: string) {
      if (tag.toLowerCase() !== 'canvas') {
        throw new Error(`Unexpected tag ${tag}`);
      }
      const bench = createFastBenchCtx();
      const canvas: TrackedScratchCanvas = {
        width: 0,
        height: 0,
        bench,
        getContext: (kind: string) => (kind === '2d' ? bench.ctx : null),
      };
      createdCanvases.push(canvas);
      return canvas;
    };

    Object.defineProperty(globalThis, 'document', {
      configurable: true,
      writable: true,
      value: { createElement: stableCreateElement },
    });
    restoreDoc = () => {
      if (prevDoc === undefined) Reflect.deleteProperty(globalThis, 'document');
      else Object.defineProperty(globalThis, 'document', prevDoc);
    };

    const flashSpec: CreatureRenderSpec = {
      speciesId: 'ember_candle',
      clan: 'ember',
      element: 'fire',
      hitFlash: 0.8,
    };

    const makeGuardedStage = () => {
      const stage = createWorldParityRecorder();
      let zeroDimCalls = 0;
      let validCalls = 0;
      const origDrawImage = stage.ctx.drawImage;
      (stage.ctx as unknown as Record<string, unknown>).drawImage = function (
        img: { width?: number; height?: number } | null | undefined,
        ...rest: unknown[]
      ) {
        if (!img || img.width === 0 || img.height === 0) {
          zeroDimCalls += 1;
          throw new Error('InvalidStateError: drawImage called with 0x0 canvas');
        }
        validCalls += 1;
        Reflect.apply(origDrawImage, stage.ctx, [img, ...rest]);
      };
      return {
        stage,
        getZeroDimCalls: () => zeroDimCalls,
        getValidCalls: () => validCalls,
        resetDrawCounters: () => {
          zeroDimCalls = 0;
          validCalls = 0;
        },
      };
    };

    const assertNoResidualCtxRelease = (label: string, disposedCtx: CanvasRenderingContext2D): void => {
      const deleteSpy = vi.spyOn(WeakMap.prototype, 'delete');
      try {
        releaseCreatureTransientCaches();
        const staleDeletes = deleteSpy.mock.calls.filter((args) => args[0] === disposedCtx);
        expect(
          staleDeletes.length,
          `${label}: releaseCreatureTransientCaches must NOT release stale sharedFlashScratchCtx`,
        ).toBe(0);
      } finally {
        deleteSpy.mockRestore();
      }
    };

    // Sub-case 1: warm scratch.getContext getter triggers disposeCreatureCaches() while still returning valid fn
    {
      disposeCreatureCaches();
      createdCanvases.length = 0;
      const stage = makeGuardedStage();
      drawCreature(stage.stage.ctx, flashSpec, 32, 32, 64, 0);
      expect(stage.getValidCalls()).toBe(1);
      expect(createdCanvases.length).toBe(1);
      const scratch = createdCanvases[0]!;
      expect(scratch.width).toBeGreaterThan(0);
      expect(scratch.height).toBeGreaterThan(0);

      const origGetContext = scratch.getContext;
      let triggered = false;
      Object.defineProperty(scratch, 'getContext', {
        configurable: true,
        enumerable: true,
        get() {
          if (!triggered) {
            triggered = true;
            disposeCreatureCaches();
          }
          return origGetContext;
        },
      });

      stage.stage.resetCounts();
      stage.resetDrawCounters();
      expect(() => drawCreature(stage.stage.ctx, flashSpec, 64, 64, 128, 0.25)).not.toThrow();

      expect(triggered).toBe(true);
      expect(scratch.width, 'Sub-case 1: disposed scratch.width must stay 0 (not resurrected)').toBe(0);
      expect(scratch.height, 'Sub-case 1: disposed scratch.height must stay 0 (not resurrected)').toBe(0);
      expect(stage.getZeroDimCalls()).toBe(0);
      expect(stage.getValidCalls(), 'Sub-case 1: must abort source-atop and fall back to vector flash').toBe(0);
      expect(stage.stage.paintOps.length, 'Sub-case 1: vector flash fallback painted').toBeGreaterThan(5);
      expect(stage.stage.getSaveDepth()).toBe(0);
      expect(stage.stage.getMinSaveDepth()).toBe(0);
      assertNoResidualCtxRelease('Sub-case 1', scratch.bench.ctx);
    }

    // Sub-case 2a: warm scratch.width setter triggers disposeCreatureCaches() during resize (non-throwing)
    // Sub-case 2b: warm scratch.width setter triggers disposeCreatureCaches() AND throws (resize catch branch)
    for (const throwAfterDispose of [false, true] as const) {
      disposeCreatureCaches();
      createdCanvases.length = 0;
      const stage = makeGuardedStage();
      drawCreature(stage.stage.ctx, flashSpec, 32, 32, 64, 0);
      expect(stage.getValidCalls()).toBe(1);
      expect(createdCanvases.length).toBe(1);
      const scratch = createdCanvases[0]!;

      let wBacking = scratch.width;
      let triggered = false;
      Object.defineProperty(scratch, 'width', {
        configurable: true,
        enumerable: true,
        get() {
          return wBacking;
        },
        set(v: number) {
          wBacking = v;
          if (v > 0 && !triggered) {
            triggered = true;
            disposeCreatureCaches();
            if (throwAfterDispose) {
              wBacking = v; // leave non-zero before throwing so catch else branch must releaseOffscreenCanvas
              throw new Error('hostile width setter after dispose');
            }
          }
        },
      });

      const label = throwAfterDispose ? 'Sub-case 2b (width setter dispose+throw)' : 'Sub-case 2a (width setter dispose)';
      stage.stage.resetCounts();
      stage.resetDrawCounters();
      expect(() => drawCreature(stage.stage.ctx, flashSpec, 64, 64, 128, 0.4)).not.toThrow();

      expect(triggered, `${label}: hook must fire`).toBe(true);
      expect(scratch.width, `${label}: disposed scratch.width must be 0`).toBe(0);
      expect(scratch.height, `${label}: disposed scratch.height must be 0`).toBe(0);
      expect(stage.getZeroDimCalls()).toBe(0);
      expect(stage.getValidCalls(), `${label}: must fall back to vector flash`).toBe(0);
      expect(stage.stage.paintOps.length, `${label}: vector flash fallback painted`).toBeGreaterThan(5);
      expect(stage.stage.getSaveDepth()).toBe(0);
      expect(stage.stage.getMinSaveDepth()).toBe(0);
      assertNoResidualCtxRelease(label, scratch.bench.ctx);
    }

    // Sub-case 3: valid sCtx.save getter triggers disposeCreatureCaches() while still returning valid save fn
    {
      disposeCreatureCaches();
      createdCanvases.length = 0;
      const stage = makeGuardedStage();
      drawCreature(stage.stage.ctx, flashSpec, 64, 64, 128, 0);
      expect(stage.getValidCalls()).toBe(1);
      expect(createdCanvases.length).toBe(1);
      const scratch = createdCanvases[0]!;
      const oldSCtx = scratch.bench.ctx;
      const origSave = oldSCtx.save;
      let triggered = false;

      Object.defineProperty(oldSCtx, 'save', {
        configurable: true,
        enumerable: true,
        get() {
          if (!triggered) {
            triggered = true;
            disposeCreatureCaches();
          }
          return origSave;
        },
      });

      stage.stage.resetCounts();
      stage.resetDrawCounters();
      expect(() => drawCreature(stage.stage.ctx, flashSpec, 64, 64, 128, 0.55)).not.toThrow();

      expect(triggered).toBe(true);
      expect(scratch.width, 'Sub-case 3: disposed scratch.width must stay 0').toBe(0);
      expect(scratch.height, 'Sub-case 3: disposed scratch.height must stay 0').toBe(0);
      expect(stage.getZeroDimCalls()).toBe(0);
      expect(stage.getValidCalls(), 'Sub-case 3: must abort source-atop and fall back to vector flash').toBe(0);
      expect(stage.stage.paintOps.length, 'Sub-case 3: vector flash fallback painted').toBeGreaterThan(5);
      expect(stage.stage.getSaveDepth()).toBe(0);
      expect(stage.stage.getMinSaveDepth()).toBe(0);
      expect(scratch.bench.saveDepth).toBe(0);
      assertNoResidualCtxRelease('Sub-case 3', oldSCtx);
    }
  });

  it('[ce2d837b C-1] falls back cleanly to arc/lineTo when ctx.ellipse() and ctx.quadraticCurveTo() throw synchronously across all 4 Boss clans @ 28px and 96px', () => {
    disposeCreatureCaches();
    const rec = createWorldParityRecorder();
    const origArc = rec.ctx.arc.bind(rec.ctx);
    const origLineTo = rec.ctx.lineTo.bind(rec.ctx);

    let ellipseThrowCalls = 0;
    let quadThrowCalls = 0;
    let arcCalls = 0;
    let lineToCalls = 0;

    const hostileCtx = Object.create(rec.ctx) as CanvasRenderingContext2D;
    Object.defineProperties(hostileCtx, {
      ellipse: {
        configurable: true,
        enumerable: true,
        value: () => {
          ellipseThrowCalls += 1;
          throw new Error('hostile ellipse() throws synchronously');
        },
      },
      quadraticCurveTo: {
        configurable: true,
        enumerable: true,
        value: () => {
          quadThrowCalls += 1;
          throw new Error('hostile quadraticCurveTo() throws synchronously');
        },
      },
      arc: {
        configurable: true,
        enumerable: true,
        value: (
          x: number,
          y: number,
          radius: number,
          startAngle: number,
          endAngle: number,
          counterclockwise?: boolean,
        ) => {
          arcCalls += 1;
          return origArc(x, y, radius, startAngle, endAngle, counterclockwise);
        },
      },
      lineTo: {
        configurable: true,
        enumerable: true,
        value: (x: number, y: number) => {
          lineToCalls += 1;
          return origLineTo(x, y);
        },
      },
    });

    const bossSpecs: readonly CreatureRenderSpec[] = [
      { speciesId: 'corrode_abyss', clan: 'corrode', element: 'water', isBoss: true },
      { speciesId: 'seal_stele', clan: 'seal', element: 'earth', isBoss: true },
      { speciesId: 'echo_knell', clan: 'echo', element: 'metal', isBoss: true },
      { speciesId: 'ember_kiln', clan: 'ember', element: 'fire', isBoss: true },
    ];

    for (const size of [28, 96] as const) {
      for (const spec of bossSpecs) {
        const opsBefore = rec.paintOps.length;
        const arcBefore = arcCalls;
        const lineToBefore = lineToCalls;
        expect(
          () => drawCreature(hostileCtx, spec, size * 0.5, size * 0.5, size, 1.25),
          `${spec.clan}@${size}px must not throw when ellipse/quadraticCurveTo throw`,
        ).not.toThrow();
        expect(rec.getSaveDepth(), `${spec.clan}@${size}px saveDepth`).toBe(0);
        expect(rec.getMinSaveDepth(), `${spec.clan}@${size}px minSaveDepth`).toBe(0);
        expect(rec.nonFinite, `${spec.clan}@${size}px nonFinite`).toEqual([]);
        expect(rec.paintOps.length, `${spec.clan}@${size}px emitted paint ops`).toBeGreaterThan(
          opsBefore,
        );
        if (size === 96) {
          expect(arcCalls, `${spec.clan}@96px fallback arc calls`).toBeGreaterThan(arcBefore);
        }
        expect(lineToCalls, `${spec.clan}@${size}px fallback lineTo calls`).toBeGreaterThan(
          lineToBefore,
        );
      }
    }

    expect(ellipseThrowCalls, '96px ground shadows must invoke hostile ellipse()').toBeGreaterThanOrEqual(8);
    expect(quadThrowCalls, 'Boss geometry must invoke hostile quadraticCurveTo()').toBeGreaterThan(0);
    expect(arcCalls).toBeGreaterThan(0);
    expect(lineToCalls).toBeGreaterThan(0);
  });

  it('[ce2d837b C-3] guards prewarmCreatureRenderer offscreen fallback against throwing/missing getContext, throwing dimensions, and throwing clearRect without leaking canvas or bypassCache', () => {
    disposeCreatureCaches();
    disposeEmblemCaches();
    const prevDoc = Object.getOwnPropertyDescriptor(globalThis, 'document');
    const prevOffscreen = Object.getOwnPropertyDescriptor(globalThis, 'OffscreenCanvas');
    const restoreGlobals = (): void => {
      if (prevDoc === undefined) {
        Reflect.deleteProperty(globalThis, 'document');
      } else {
        Object.defineProperty(globalThis, 'document', prevDoc);
      }
      if (prevOffscreen === undefined) {
        Reflect.deleteProperty(globalThis, 'OffscreenCanvas');
      } else {
        Object.defineProperty(globalThis, 'OffscreenCanvas', prevOffscreen);
      }
    };

    const specs: readonly CreatureRenderSpec[] = [
      { speciesId: 'seal_stele', clan: 'seal', element: 'earth', isBoss: true },
      { speciesId: 'ember_kiln', clan: 'ember', element: 'fire', isBoss: true },
    ];

    try {
      // Sub-case 1: throwing getContext getter -> 0 throws, returns 0, releases scratch canvas
      {
        const scratch = { width: 300, height: 150 };
        Object.defineProperty(scratch, 'getContext', {
          configurable: true,
          get() {
            throw new Error('hostile getContext getter');
          },
        });
        Object.defineProperty(globalThis, 'document', {
          configurable: true,
          writable: true,
          value: { createElement: () => scratch },
        });
        let warmed = -1;
        expect(() => {
          warmed = prewarmCreatureRenderer(specs, [96]);
        }).not.toThrow();
        expect(warmed).toBe(0);
        expect(scratch.width).toBe(0);
        expect(scratch.height).toBe(0);
      }

      // Sub-case 2: missing getContext -> 0 throws, returns 0, releases scratch canvas (no leak)
      {
        const scratch = { width: 300, height: 150 };
        Object.defineProperty(globalThis, 'document', {
          configurable: true,
          writable: true,
          value: { createElement: () => scratch },
        });
        let warmed = -1;
        expect(() => {
          warmed = prewarmCreatureRenderer(specs, [96]);
        }).not.toThrow();
        expect(warmed).toBe(0);
        expect(scratch.width).toBe(0);
        expect(scratch.height).toBe(0);
      }

      // Sub-case 3: throwing width setter -> 0 throws, returns 0, cleans up scratch
      {
        let w = 300;
        const scratch = {
          height: 150,
          getContext: () => createFastBenchCtx().ctx,
        } as Record<string, unknown>;
        Object.defineProperty(scratch, 'width', {
          configurable: true,
          get: () => w,
          set: (v: number) => {
            if (v > 0) {
              throw new Error('hostile width setter');
            }
            w = v;
          },
        });
        Object.defineProperty(globalThis, 'document', {
          configurable: true,
          writable: true,
          value: { createElement: () => scratch },
        });
        let warmed = -1;
        expect(() => {
          warmed = prewarmCreatureRenderer(specs, [96]);
        }).not.toThrow();
        expect(warmed).toBe(0);
        expect(scratch.width).toBe(0);
        expect(scratch.height).toBe(0);
      }

      // Sub-case 4: throwing getContext('2d') call -> 0 throws, returns 0, releases scratch
      {
        const scratch = {
          width: 300,
          height: 150,
          getContext: () => {
            throw new Error('hostile getContext("2d")');
          },
        };
        Object.defineProperty(globalThis, 'document', {
          configurable: true,
          writable: true,
          value: { createElement: () => scratch },
        });
        let warmed = -1;
        expect(() => {
          warmed = prewarmCreatureRenderer(specs, [96]);
        }).not.toThrow();
        expect(warmed).toBe(0);
        expect(scratch.width).toBe(0);
        expect(scratch.height).toBe(0);
      }

      // Sub-case 5: throwing clearRect on 2nd spec -> 0 throws, returns 1 (partial warmed), releases scratch
      {
        const bench = createFastBenchCtx();
        let clearCalls = 0;
        const hostileClearCtx = Object.create(bench.ctx) as CanvasRenderingContext2D;
        Object.defineProperty(hostileClearCtx, 'clearRect', {
          configurable: true,
          value: () => {
            clearCalls += 1;
            if (clearCalls >= 2) {
              throw new Error('hostile clearRect on 2nd spec');
            }
          },
        });
        const scratch = {
          width: 300,
          height: 150,
          getContext: (kind: string) => (kind === '2d' ? hostileClearCtx : null),
        };
        Object.defineProperty(globalThis, 'document', {
          configurable: true,
          writable: true,
          value: { createElement: () => scratch },
        });
        let warmed = -1;
        expect(() => {
          warmed = prewarmCreatureRenderer(specs, [96]);
        }).not.toThrow();
        expect(warmed).toBe(1);
        expect(scratch.width).toBe(0);
        expect(scratch.height).toBe(0);
      }

      // Verify SCRATCH_ELEMENT_EMBLEM_OPTS.bypassCache was unconditionally restored to false:
      // a normal large drawCreature with OffscreenCanvas available must populate the emblem cache.
      class MinimalOffscreenCanvas {
        width: number;
        height: number;
        private readonly rec = createFastBenchCtx();
        constructor(w: number, h: number) {
          this.width = w;
          this.height = h;
        }
        getContext(kind: string): CanvasRenderingContext2D | null {
          return kind === '2d' ? this.rec.ctx : null;
        }
      }
      Object.defineProperty(globalThis, 'OffscreenCanvas', {
        configurable: true,
        writable: true,
        value: MinimalOffscreenCanvas,
      });
      disposeEmblemCaches();
      const stageRec = createFastBenchCtx();
      drawCreature(stageRec.ctx, specs[0]!, 64, 64, 128, 0);
      expect(
        getEmblemCacheStats().size,
        'SCRATCH_ELEMENT_EMBLEM_OPTS.bypassCache must be restored to false after fallback errors',
      ).toBeGreaterThan(0);
    } finally {
      disposeEmblemCaches();
      disposeCreatureCaches();
      restoreGlobals();
    }
  });
});
