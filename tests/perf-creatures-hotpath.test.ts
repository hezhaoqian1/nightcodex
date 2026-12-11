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

    const GOLDEN_MATRIX_DIGEST = '83f50796c85c2cc52e42ad03';
    const GOLDEN_ALL_SPECIES_DIGEST = '78d899650514cb66f99f8bfb';
    const GOLDEN_ATOP_DIGEST = 'a37a837076896eb9454a3273:3dbee37f53d3489e862a6bcf';
    const GOLDEN_DIRTY_STATE_DIGEST = '48666316f55a8f96fb4c8196';

    expect(matrixRec.paintOps.length).toBe(2289);
    expect(allSpeciesRec.paintOps.length).toBe(3155);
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
    expect(withAlphaCalls).toBeLessThanOrEqual(500);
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

  it('[Audit-D1] guards document===null, throwing getTransform/getContext in hit-flash scratch, prewarmCreatureRenderer, and throwing width=0 on disposeCreatureCaches', () => {
    disposeCreatureCaches();
    const prevDocDesc = Object.getOwnPropertyDescriptor(globalThis, 'document');
    const flashSpec: CreatureRenderSpec = {
      speciesId: 'echo_eave',
      clan: 'echo',
      element: 'water',
      hitFlash: 0.8,
    };

    try {
      // 1. document === null must fall back cleanly in drawCreature(hitFlash) and prewarmCreatureRenderer
      Object.defineProperty(globalThis, 'document', {
        value: null,
        configurable: true,
        writable: true,
      });
      const nullDocCtx = createWorldParityRecorder();
      expect(() => drawCreature(nullDocCtx.ctx, flashSpec, 64, 64, 84, 0)).not.toThrow();
      expect(nullDocCtx.paintOps.length).toBeGreaterThan(0);
      expect(nullDocCtx.getSaveDepth()).toBe(0);
      expect(() => prewarmCreatureRenderer([flashSpec])).not.toThrow();
      expect(prewarmCreatureRenderer([flashSpec])).toBe(0);
      // renderCreatureToCanvas must throw normalized Error (not raw TypeError) under document === null
      expect(() => renderCreatureToCanvas(flashSpec, 64, 0)).toThrow(
        'Failed to acquire 2D rendering context for creature canvas.',
      );

      // 2. Throwing getTransform() and throwing getContext('2d') on flash scratch canvas must fall back & zero canvas
      const createdScratch: Array<{ width: number; height: number; getContext: (k: string) => unknown }> = [];
      let throwOnGetContext = true;
      const scratchInner = createFastBenchCtx();
      Object.defineProperty(globalThis, 'document', {
        value: {
          createElement: () => {
            const c = {
              width: 0,
              height: 0,
              getContext: (k: string) => {
                if (throwOnGetContext) {
                  throw new Error('simulated flash scratch getContext failure');
                }
                return k === '2d' ? scratchInner.ctx : null;
              },
            };
            createdScratch.push(c);
            return c;
          },
        },
        configurable: true,
        writable: true,
      });

      // renderCreatureToCanvas with throwing getContext must zero canvas via safeZeroCanvas & throw normalized error
      const countBeforeRenderThrow = createdScratch.length;
      expect(() => renderCreatureToCanvas(flashSpec, 64, 0)).toThrow(
        'Failed to acquire 2D rendering context for creature canvas.',
      );
      expect(createdScratch[countBeforeRenderThrow]!.width).toBe(0);
      expect(createdScratch[countBeforeRenderThrow]!.height).toBe(0);

      const countBeforeFlashThrow = createdScratch.length;
      const badTransformCtx = createWorldParityRecorder();
      (badTransformCtx.ctx as unknown as { getTransform: () => unknown }).getTransform = () => {
        throw new Error('simulated getTransform throw');
      };
      expect(() => drawCreature(badTransformCtx.ctx, flashSpec, 64, 64, 84, 0)).not.toThrow();
      expect(badTransformCtx.getSaveDepth()).toBe(0);
      expect(createdScratch.length).toBeGreaterThan(countBeforeFlashThrow);
      expect(createdScratch[countBeforeFlashThrow]!.width).toBe(0);
      expect(createdScratch[countBeforeFlashThrow]!.height).toBe(0);

      // 3. Throwing width=0 setter on sharedFlashScratch during disposeCreatureCaches must still zero height & release
      throwOnGetContext = false;
      const okCtx = createWorldParityRecorder();
      drawCreature(okCtx.ctx, flashSpec, 64, 64, 84, 0);
      const liveScratch = createdScratch[createdScratch.length - 1]!;
      expect(liveScratch.width).toBeGreaterThan(0);
      let recordedHeight = liveScratch.height;
      Object.defineProperty(liveScratch, 'width', {
        configurable: true,
        get: () => 128,
        set: (v: number) => {
          if (v === 0) throw new Error('simulated flash scratch width=0 throw');
        },
      });
      Object.defineProperty(liveScratch, 'height', {
        configurable: true,
        get: () => recordedHeight,
        set: (v: number) => {
          recordedHeight = v;
        },
      });
      expect(() => disposeCreatureCaches()).not.toThrow();
      expect(recordedHeight).toBe(0);
    } finally {
      if (prevDocDesc === undefined) Reflect.deleteProperty(globalThis, 'document');
      else Object.defineProperty(globalThis, 'document', prevDocDesc);
      disposeCreatureCaches();
    }
  });

  it('[Audit-D4] preserves outer drawCreature SCRATCH_METRICS when a nested renderCreatureToCanvas draws a different species, clan, size, and boss flag', () => {
    disposeCreatureCaches();
    const outerBossSpec: CreatureRenderSpec = {
      speciesId: 'ember_candle',
      clan: 'ember',
      element: 'fire',
      isBoss: true,
    };
    const innerSmallSpec: CreatureRenderSpec = {
      speciesId: 'echo_eave',
      clan: 'echo',
      element: 'water',
      isBoss: false,
    };

    const baseline = createWorldParityRecorder();
    drawCreature(baseline.ctx, outerBossSpec, 64, 64, 128, 0.35);

    const prevDocDesc = Object.getOwnPropertyDescriptor(globalThis, 'document');
    const innerCtx = createFastBenchCtx();
    Object.defineProperty(globalThis, 'document', {
      configurable: true,
      writable: true,
      value: {
        createElement: () => ({
          width: 0,
          height: 0,
          getContext: (k: string) => (k === '2d' ? innerCtx.ctx : null),
        }),
      },
    });
    try {
      const nestedHost = createWorldParityRecorder();
      const origTranslate = nestedHost.ctx.translate;
      let triggered = false;
      nestedHost.ctx.translate = (tx: number, ty: number) => {
        origTranslate.call(nestedHost.ctx, tx, ty);
        if (!triggered) {
          triggered = true;
          renderCreatureToCanvas(innerSmallSpec, 40, 0);
        }
      };
      drawCreature(nestedHost.ctx, outerBossSpec, 64, 64, 128, 0.35);
      nestedHost.ctx.translate = origTranslate;
      expect(triggered).toBe(true);
      expect(nestedHost.getSaveDepth()).toBe(0);
      expect(nestedHost.paintOps).toEqual(baseline.paintOps);

      // Also verify re-entrancy triggered directly inside ctx.save() (before activeGradCacheDepth increments!)
      const saveHost = createWorldParityRecorder();
      const origSave = saveHost.ctx.save;
      let saveTriggered = false;
      saveHost.ctx.save = () => {
        if (!saveTriggered) {
          saveTriggered = true;
          renderCreatureToCanvas(innerSmallSpec, 40, 0);
        }
        origSave.call(saveHost.ctx);
      };
      drawCreature(saveHost.ctx, outerBossSpec, 64, 64, 128, 0.35);
      saveHost.ctx.save = origSave;
      expect(saveTriggered).toBe(true);
      expect(saveHost.getSaveDepth()).toBe(0);
      expect(saveHost.paintOps).toEqual(baseline.paintOps);
    } finally {
      if (prevDocDesc === undefined) Reflect.deleteProperty(globalThis, 'document');
      else Object.defineProperty(globalThis, 'document', prevDocDesc);
      disposeCreatureCaches();
    }
  });

  it('[Audit-D5] renders undiscovered and boss creatures cleanly on minimal Canvas2D contexts omitting setLineDash', () => {
    disposeCreatureCaches();
    const makeNoDashCtx = () => {
      const rec = createWorldParityRecorder();
      (rec.ctx as unknown as { setLineDash?: unknown }).setLineDash = undefined;
      return rec;
    };

    const undiscoveredRec = makeNoDashCtx();
    expect(() =>
      drawCreature(
        undiscoveredRec.ctx,
        { speciesId: 'echo_eave', clan: 'echo', element: 'water', undiscovered: true },
        64,
        64,
        84,
        0,
      ),
    ).not.toThrow();
    expect(undiscoveredRec.getSaveDepth()).toBe(0);
    expect(undiscoveredRec.paintOps.length).toBeGreaterThan(0);

    const bossRec = makeNoDashCtx();
    expect(() =>
      drawCreature(
        bossRec.ctx,
        { speciesId: 'ember_candle', clan: 'ember', element: 'fire', isBoss: true },
        64,
        64,
        128,
        0,
      ),
    ).not.toThrow();
    expect(bossRec.getSaveDepth()).toBe(0);
    expect(bossRec.paintOps.length).toBeGreaterThan(0);
  });

  it('[Audit-F2] guards sharedFlashScratch against re-entrant hit-flash drawCreature calls (no mid-render clearRect or zeroing)', () => {
    disposeCreatureCaches();
    const prevDocDesc = Object.getOwnPropertyDescriptor(globalThis, 'document');
    let scratchClearRectCalls = 0;
    let forceNullInnerCtx = false;
    let createdScratch: {
      width: number;
      height: number;
      getContext: (kind: string) => CanvasRenderingContext2D | null;
    } | null = null;

    const scratchRec = createWorldParityRecorder();
    const origClearRect = scratchRec.ctx.clearRect.bind(scratchRec.ctx);
    scratchRec.ctx.clearRect = (x: number, y: number, w: number, h: number) => {
      scratchClearRectCalls += 1;
      origClearRect(x, y, w, h);
    };

    Object.defineProperty(globalThis, 'document', {
      configurable: true,
      writable: true,
      value: {
        createElement(tag: string) {
          if (tag !== 'canvas') return {};
          const c = {
            width: 0,
            height: 0,
            getContext(kind: string) {
              if (kind !== '2d' || forceNullInnerCtx) return null;
              return scratchRec.ctx;
            },
          };
          createdScratch = c;
          return c;
        },
      },
    });

    try {
      const innerSpec: CreatureRenderSpec = {
        speciesId: 'echo_eave',
        clan: 'echo',
        element: 'water',
        hitFlash: 1,
      };

      // Variant 1: Re-entrant hit-flash drawCreature triggered from spec.affixes getter while outer is mid-render on sharedFlashScratch
      let reentered1 = false;
      let innerClearRectsDuringOuter = -1;
      const innerHost1 = createWorldParityRecorder();
      const outerHost1 = createWorldParityRecorder();
      let outerBlitDims1: readonly [number, number] = [0, 0];
      const origDrawImg1 = outerHost1.ctx.drawImage.bind(outerHost1.ctx);
      outerHost1.ctx.drawImage = ((...args: unknown[]) => {
        const src = args[0] as { width?: number; height?: number } | null;
        outerBlitDims1 = [src?.width ?? 0, src?.height ?? 0];
        return (origDrawImg1 as (...a: unknown[]) => void)(...args);
      }) as CanvasRenderingContext2D['drawImage'];

      const outerSpec1: CreatureRenderSpec = {
        speciesId: 'ember_candle',
        clan: 'ember',
        element: 'fire',
        hitFlash: 1,
        get affixes() {
          if (!reentered1) {
            reentered1 = true;
            const beforeInner = scratchClearRectCalls;
            drawCreature(innerHost1.ctx, innerSpec, 64, 64, 84, 0);
            innerClearRectsDuringOuter = scratchClearRectCalls - beforeInner;
          }
          return [];
        },
      };

      drawCreature(outerHost1.ctx, outerSpec1, 64, 64, 128, 0);
      expect(reentered1).toBe(true);
      expect(innerClearRectsDuringOuter, 're-entrant inner hit-flash must not clearRect outer sharedFlashScratch').toBe(0);
      expect(outerBlitDims1[0]).toBeGreaterThan(0);
      expect(outerBlitDims1[1]).toBeGreaterThan(0);
      expect(innerHost1.paintOps.length).toBeGreaterThan(0);
      expect(outerHost1.getSaveDepth()).toBe(0);
      expect(innerHost1.getSaveDepth()).toBe(0);

      // Variant 2: Re-entrant inner hit-flash sees null getContext('2d') -> MUST NOT release/zero outer sharedFlashScratch!
      let reentered2 = false;
      const innerHost2 = createWorldParityRecorder();
      const outerHost2 = createWorldParityRecorder();
      let outerBlitDims2: readonly [number, number] = [0, 0];
      const origDrawImg2 = outerHost2.ctx.drawImage.bind(outerHost2.ctx);
      outerHost2.ctx.drawImage = ((...args: unknown[]) => {
        const src = args[0] as { width?: number; height?: number } | null;
        outerBlitDims2 = [src?.width ?? 0, src?.height ?? 0];
        return (origDrawImg2 as (...a: unknown[]) => void)(...args);
      }) as CanvasRenderingContext2D['drawImage'];

      const outerSpec2: CreatureRenderSpec = {
        speciesId: 'ember_candle',
        clan: 'ember',
        element: 'fire',
        hitFlash: 1,
        get affixes() {
          if (!reentered2) {
            reentered2 = true;
            forceNullInnerCtx = true;
            try {
              drawCreature(innerHost2.ctx, innerSpec, 64, 64, 84, 0);
            } finally {
              forceNullInnerCtx = false;
            }
          }
          return [];
        },
      };

      drawCreature(outerHost2.ctx, outerSpec2, 64, 64, 128, 0);
      expect(reentered2).toBe(true);
      expect(createdScratch).not.toBeNull();
      expect(outerBlitDims2[0], 'outer sharedFlashScratch width must stay non-zero').toBeGreaterThan(0);
      expect(outerBlitDims2[1], 'outer sharedFlashScratch height must stay non-zero').toBeGreaterThan(0);
      expect(innerHost2.paintOps.length).toBeGreaterThan(0);
    } finally {
      if (prevDocDesc === undefined) Reflect.deleteProperty(globalThis, 'document');
      else Object.defineProperty(globalThis, 'document', prevDocDesc);
      disposeCreatureCaches();
    }
  });
});
