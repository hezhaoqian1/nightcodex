import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  disposeCreatureCaches,
  drawCreature,
  type CreatureRenderSpec,
} from '../src/render/creatures';

// =============================================================================
// Helpers: Full-Fidelity Canvas2D Recorder & Minimal Spy Context
// =============================================================================

interface SpyGradientCtx {
  readonly ctx: CanvasRenderingContext2D;
  readonly getLinearGradCalls: () => number;
  readonly getRadialGradCalls: () => number;
  readonly getTotalGradCalls: () => number;
  readonly getSaveDepth: () => number;
  readonly resetGradCalls: () => void;
}

function createSpyCanvas2D(): SpyGradientCtx {
  let linearGradCalls = 0;
  let radialGradCalls = 0;
  let saveDepth = 0;
  const noop = (): void => {};

  const ctx = {
    strokeStyle: '#000000',
    fillStyle: '#000000',
    lineWidth: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
    miterLimit: 10,
    globalAlpha: 1,
    globalCompositeOperation: 'source-over',
    save(): void {
      saveDepth += 1;
    },
    restore(): void {
      saveDepth -= 1;
    },
    setTransform: noop,
    resetTransform: noop,
    getTransform: () => ({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }),
    translate: noop,
    scale: noop,
    rotate: noop,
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
    setLineDash: noop,
    createLinearGradient(): CanvasGradient {
      linearGradCalls += 1;
      return { addColorStop: noop } as unknown as CanvasGradient;
    },
    createRadialGradient(): CanvasGradient {
      radialGradCalls += 1;
      return { addColorStop: noop } as unknown as CanvasGradient;
    },
  } as unknown as CanvasRenderingContext2D;

  return {
    ctx,
    getLinearGradCalls: () => linearGradCalls,
    getRadialGradCalls: () => radialGradCalls,
    getTotalGradCalls: () => linearGradCalls + radialGradCalls,
    getSaveDepth: () => saveDepth,
    resetGradCalls: () => {
      linearGradCalls = 0;
      radialGradCalls = 0;
    },
  };
}

interface RecordedStyleState {
  fillStyle: unknown;
  strokeStyle: unknown;
  lineWidth: number;
  lineCap: string;
  lineJoin: string;
  miterLimit: number;
  globalAlpha: number;
  globalCompositeOperation: string;
  lineDash: number[];
}

interface DetailedCanvasRecorder {
  readonly ctx: CanvasRenderingContext2D;
  readonly ops: string[];
  readonly nonFinite: string[];
  readonly shadowBlurWrites: number[];
  readonly getSaveDepth: () => number;
  readonly clearOps: () => void;
}

function fmtNum(n: number): string {
  return Number.isFinite(n) ? n.toFixed(4) : String(n);
}

function createDetailedRecorder(): DetailedCanvasRecorder {
  const ops: string[] = [];
  const nonFinite: string[] = [];
  const shadowBlurWrites: number[] = [];
  let saveDepth = 0;

  let fillStyle: unknown = '#000000';
  let strokeStyle: unknown = '#000000';
  let lineWidth = 1;
  let lineCap = 'butt';
  let lineJoin = 'miter';
  let miterLimit = 10;
  let globalAlpha = 1;
  let globalCompositeOperation = 'source-over';
  let lineDash: number[] = [];
  let shadowBlur = 0;
  const stack: RecordedStyleState[] = [];

  const checkNums = (op: string, nums: readonly number[]): void => {
    for (const n of nums) {
      if (!Number.isFinite(n)) {
        nonFinite.push(`${op}:${String(n)}`);
      }
    }
  };

  const styleSig = (v: unknown): string => {
    if (typeof v === 'string') return v;
    const rec = v as { __sig?: string } | null;
    return rec?.__sig ?? '<obj>';
  };

  const snap = (): string =>
    `fs=${styleSig(fillStyle)}|ss=${styleSig(strokeStyle)}|lw=${fmtNum(lineWidth)}|lc=${lineCap}|lj=${lineJoin}|ml=${fmtNum(miterLimit)}|ga=${fmtNum(globalAlpha)}|gco=${globalCompositeOperation}|ld=${lineDash.map(fmtNum).join(',')}`;

  const ctx = {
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
    get lineWidth() {
      return lineWidth;
    },
    set lineWidth(v: number) {
      checkNums('lineWidth', [v]);
      lineWidth = v;
    },
    get lineCap() {
      return lineCap;
    },
    set lineCap(v: string) {
      lineCap = v;
    },
    get lineJoin() {
      return lineJoin;
    },
    set lineJoin(v: string) {
      lineJoin = v;
    },
    get miterLimit() {
      return miterLimit;
    },
    set miterLimit(v: number) {
      checkNums('miterLimit', [v]);
      miterLimit = v;
    },
    get globalAlpha() {
      return globalAlpha;
    },
    set globalAlpha(v: number) {
      checkNums('globalAlpha', [v]);
      globalAlpha = v;
    },
    get globalCompositeOperation() {
      return globalCompositeOperation;
    },
    set globalCompositeOperation(v: string) {
      globalCompositeOperation = v;
    },
    get shadowBlur() {
      return shadowBlur;
    },
    set shadowBlur(v: number) {
      shadowBlur = v;
      shadowBlurWrites.push(v);
    },
    save(): void {
      saveDepth += 1;
      stack.push({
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
      ops.push('save');
    },
    restore(): void {
      saveDepth -= 1;
      const prev = stack.pop();
      if (prev) {
        fillStyle = prev.fillStyle;
        strokeStyle = prev.strokeStyle;
        lineWidth = prev.lineWidth;
        lineCap = prev.lineCap;
        lineJoin = prev.lineJoin;
        miterLimit = prev.miterLimit;
        globalAlpha = prev.globalAlpha;
        globalCompositeOperation = prev.globalCompositeOperation;
        lineDash = prev.lineDash;
      }
      ops.push('restore');
    },
    setTransform(a: number, b: number, c: number, d: number, e: number, f: number): void {
      checkNums('setTransform', [a, b, c, d, e, f]);
      ops.push(`setTransform(${fmtNum(a)},${fmtNum(b)},${fmtNum(c)},${fmtNum(d)},${fmtNum(e)},${fmtNum(f)})`);
    },
    getTransform: () => ({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }),
    translate(x: number, y: number): void {
      checkNums('translate', [x, y]);
      ops.push(`translate(${fmtNum(x)},${fmtNum(y)})`);
    },
    scale(x: number, y: number): void {
      checkNums('scale', [x, y]);
      ops.push(`scale(${fmtNum(x)},${fmtNum(y)})`);
    },
    rotate(a: number): void {
      checkNums('rotate', [a]);
      ops.push(`rotate(${fmtNum(a)})`);
    },
    setLineDash(segs: readonly number[]): void {
      checkNums('setLineDash', segs);
      lineDash = [...segs];
      ops.push(`setLineDash(${segs.map(fmtNum).join(',')})`);
    },
    beginPath(): void {
      ops.push('beginPath');
    },
    closePath(): void {
      ops.push('closePath');
    },
    moveTo(x: number, y: number): void {
      checkNums('moveTo', [x, y]);
      ops.push(`moveTo(${fmtNum(x)},${fmtNum(y)})`);
    },
    lineTo(x: number, y: number): void {
      checkNums('lineTo', [x, y]);
      ops.push(`lineTo(${fmtNum(x)},${fmtNum(y)})`);
    },
    quadraticCurveTo(cpx: number, cpy: number, x: number, y: number): void {
      checkNums('quadraticCurveTo', [cpx, cpy, x, y]);
      ops.push(`quad(${fmtNum(cpx)},${fmtNum(cpy)},${fmtNum(x)},${fmtNum(y)})`);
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
      ops.push(
        `bezier(${fmtNum(cp1x)},${fmtNum(cp1y)},${fmtNum(cp2x)},${fmtNum(cp2y)},${fmtNum(x)},${fmtNum(y)})`,
      );
    },
    arc(x: number, y: number, r: number, sa: number, ea: number, ccw?: boolean): void {
      checkNums('arc', [x, y, r, sa, ea]);
      ops.push(`arc(${fmtNum(x)},${fmtNum(y)},${fmtNum(r)},${fmtNum(sa)},${fmtNum(ea)},${Boolean(ccw)})`);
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
      ops.push(
        `ellipse(${fmtNum(x)},${fmtNum(y)},${fmtNum(rx)},${fmtNum(ry)},${fmtNum(rot)},${fmtNum(sa)},${fmtNum(ea)})`,
      );
    },
    rect(x: number, y: number, w: number, h: number): void {
      checkNums('rect', [x, y, w, h]);
      ops.push(`rect(${fmtNum(x)},${fmtNum(y)},${fmtNum(w)},${fmtNum(h)})`);
    },
    clip(): void {
      ops.push('clip');
    },
    fill(): void {
      ops.push(`fill[${snap()}]`);
    },
    stroke(): void {
      ops.push(`stroke[${snap()}]`);
    },
    fillRect(x: number, y: number, w: number, h: number): void {
      checkNums('fillRect', [x, y, w, h]);
      ops.push(`fillRect(${fmtNum(x)},${fmtNum(y)},${fmtNum(w)},${fmtNum(h)})[${snap()}]`);
    },
    strokeRect(x: number, y: number, w: number, h: number): void {
      checkNums('strokeRect', [x, y, w, h]);
      ops.push(`strokeRect(${fmtNum(x)},${fmtNum(y)},${fmtNum(w)},${fmtNum(h)})[${snap()}]`);
    },
    clearRect(x: number, y: number, w: number, h: number): void {
      checkNums('clearRect', [x, y, w, h]);
      ops.push(`clearRect(${fmtNum(x)},${fmtNum(y)},${fmtNum(w)},${fmtNum(h)})`);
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
      ops.push(
        `drawImage(${fmtNum(sx)},${fmtNum(sy)},${fmtNum(sw)},${fmtNum(sh)},${fmtNum(dx)},${fmtNum(dy)},${fmtNum(dw)},${fmtNum(dh)})`,
      );
    },
    createLinearGradient(x0: number, y0: number, x1: number, y1: number): CanvasGradient {
      checkNums('createLinearGradient', [x0, y0, x1, y1]);
      const stops: string[] = [];
      const grad = {
        __sig: `lg(${fmtNum(x0)},${fmtNum(y0)},${fmtNum(x1)},${fmtNum(y1)})`,
        addColorStop(offset: number, color: string) {
          checkNums('addColorStop', [offset]);
          stops.push(`${fmtNum(offset)}:${color}`);
          grad.__sig = `lg(${fmtNum(x0)},${fmtNum(y0)},${fmtNum(x1)},${fmtNum(y1)};${stops.join(';')})`;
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
      const stops: string[] = [];
      const grad = {
        __sig: `rg(${fmtNum(x0)},${fmtNum(y0)},${fmtNum(r0)},${fmtNum(x1)},${fmtNum(y1)},${fmtNum(r1)})`,
        addColorStop(offset: number, color: string) {
          checkNums('addColorStop', [offset]);
          stops.push(`${fmtNum(offset)}:${color}`);
          grad.__sig = `rg(${fmtNum(x0)},${fmtNum(y0)},${fmtNum(r0)},${fmtNum(x1)},${fmtNum(y1)},${fmtNum(r1)};${stops.join(';')})`;
        },
      };
      return grad as unknown as CanvasGradient;
    },
  } as unknown as CanvasRenderingContext2D;

  return {
    ctx,
    ops,
    nonFinite,
    shadowBlurWrites,
    getSaveDepth: () => saveDepth,
    clearOps: () => {
      ops.length = 0;
    },
  };
}

function extractTopLevelFunctionBody(source: string, fnName: string): string {
  const sig = `function ${fnName}(`;
  const start = source.indexOf(sig);
  if (start < 0) {
    throw new Error(`Function ${fnName} not found in creatures.ts`);
  }
  const openBrace = source.indexOf('{', start);
  if (openBrace < 0) {
    throw new Error(`Opening brace for ${fnName} not found`);
  }
  let depth = 0;
  for (let i = openBrace; i < source.length; i += 1) {
    const ch = source[i];
    if (ch === '{') {
      depth += 1;
    } else if (ch === '}') {
      depth -= 1;
      if (depth === 0) {
        return source.slice(start, i + 1);
      }
    }
  }
  throw new Error(`Closing brace for ${fnName} not found`);
}

let restoreDocument: (() => void) | null = null;

afterEach(() => {
  disposeCreatureCaches();
  vi.restoreAllMocks();
  if (restoreDocument !== null) {
    restoreDocument();
    restoreDocument = null;
  }
});

// =============================================================================
// Representative 6 Species Across All 4 Clans + Boss
// =============================================================================

const REPRESENTATIVE_SPECS: readonly CreatureRenderSpec[] = [
  { speciesId: 'echo_eave', clan: 'echo', element: 'metal', facing: 'right' },
  { speciesId: 'corrode_moss', clan: 'corrode', element: 'wood', facing: 'right' },
  { speciesId: 'seal_stele', clan: 'seal', element: 'earth', facing: 'right' },
  { speciesId: 'ember_candle', clan: 'ember', element: 'fire', facing: 'left' },
  { speciesId: 'corrode_abyss', clan: 'corrode', element: 'water', facing: 'left', isBoss: true },
  { speciesId: 'ember_brazier', clan: 'ember', element: 'metal', facing: 'left', isBoss: true },
];

// =============================================================================
// 1. Gradient Cache LRU Threshold Guard (0 Map.delete under 384, evict at 512)
// =============================================================================

describe('R63-AUD-6 [1]: lookupCachedGradient LRU mutation threshold guard', () => {
  it('triggers 0 Map.prototype.delete and 0 Map.prototype.set calls across 20 repeated frames of 6 species when cache.size < 384', () => {
    disposeCreatureCaches();
    const spy = createSpyCanvas2D();

    // Warm pass (frame 0): populates species genomes & gradient cache (< 384 entries)
    for (const spec of REPRESENTATIVE_SPECS) {
      drawCreature(spy.ctx, spec, 128, 128, 128, 0);
    }
    const warmedGradCount = spy.getTotalGradCalls();
    expect(warmedGradCount).toBeGreaterThan(10);
    expect(warmedGradCount).toBeLessThan(384);

    // Steady-state combat loop: 20 repeated frames across all 6 representative species
    const mapDeleteSpy = vi.spyOn(Map.prototype, 'delete');
    const mapSetSpy = vi.spyOn(Map.prototype, 'set');
    let deleteCount = 0;
    let setCount = 0;
    try {
      for (let frame = 1; frame <= 20; frame += 1) {
        const timeSec = frame * 0.016;
        for (const spec of REPRESENTATIVE_SPECS) {
          drawCreature(spy.ctx, spec, 128, 128, 128, timeSec);
        }
      }
      deleteCount = mapDeleteSpy.mock.calls.length;
      setCount = mapSetSpy.mock.calls.length;
    } finally {
      mapDeleteSpy.mockRestore();
      mapSetSpy.mockRestore();
    }

    expect(deleteCount).toBe(0);
    expect(setCount).toBe(0);
    expect(spy.getTotalGradCalls()).toBe(warmedGradCount);
    expect(spy.getSaveDepth()).toBe(0);
  });

  it('activates LRU touch at >= 384 and enforces bounded single-entry eviction at >= 512 cleanly', () => {
    disposeCreatureCaches();
    const spy = createSpyCanvas2D();

    // Cold entry drawn first at a unique size so it sits at the very oldest slot
    const coldSpec: CreatureRenderSpec = {
      speciesId: 'r63_cold_eviction_target',
      clan: 'ember',
      element: 'fire',
    };
    drawCreature(spy.ctx, coldSpec, 128, 128, 139, 0);
    expect(spy.getTotalGradCalls()).toBeGreaterThan(0);

    // Hot battle squad drawn early at size 128
    for (const spec of REPRESENTATIVE_SPECS) {
      drawCreature(spy.ctx, spec, 128, 128, 128, 0);
    }

    // Flood well past 512 unique gradients while periodically redrawing the hot squad
    const mapDeleteSpy = vi.spyOn(Map.prototype, 'delete');
    const elements = ['metal', 'wood', 'water', 'fire', 'earth'] as const;
    let deleteCountDuringFlood = 0;
    let idx = 0;
    try {
      while (spy.getTotalGradCalls() < 640) {
        const size = 50 + (idx % 140) * 3;
        drawCreature(
          spy.ctx,
          {
            speciesId: `r63_flood_${idx}`,
            clan: idx % 2 === 0 ? 'ember' : 'seal',
            element: elements[idx % elements.length]!,
            isBoss: idx % 15 === 0,
          },
          128,
          128,
          size,
          0,
        );
        if (idx % 35 === 0) {
          for (const hot of REPRESENTATIVE_SPECS) {
            drawCreature(spy.ctx, hot, 128, 128, 128, idx * 0.05);
          }
        }
        idx += 1;
      }
      deleteCountDuringFlood = mapDeleteSpy.mock.calls.length;
    } finally {
      mapDeleteSpy.mockRestore();
    }

    // Once past threshold/cap, LRU refresh and oldest-entry eviction MUST fire
    expect(deleteCountDuringFlood).toBeGreaterThan(0);

    // Hot squad stayed pinned via LRU refresh once >= 384 -> 0 rebuilds
    const beforeHotCheck = spy.getTotalGradCalls();
    for (const hot of REPRESENTATIVE_SPECS) {
      drawCreature(spy.ctx, hot, 128, 128, 128, 2.0);
    }
    expect(spy.getTotalGradCalls()).toBe(beforeHotCheck);

    // Cold entry from >600 gradients ago WAS evicted -> rebuilds on redraw
    const beforeColdCheck = spy.getTotalGradCalls();
    drawCreature(spy.ctx, coldSpec, 128, 128, 139, 0);
    expect(spy.getTotalGradCalls()).toBeGreaterThan(beforeColdCheck);
    expect(spy.getSaveDepth()).toBe(0);
  });
});

// =============================================================================
// 2. Static Source Guards: Zero Inline Closures, Scratch Metrics & Hard Redlines
// =============================================================================

describe('R63-AUD-6 [2 & 3]: static hot-path closure hoisting, scratch metrics & redline guards', () => {
  const creaturesPath = path.resolve(__dirname, '../src/render/creatures.ts');
  const source = fs.readFileSync(creaturesPath, 'utf8');

  const HOT_RENDER_FUNCTIONS = [
    'drawFloatingRune',
    'drawCrownMod',
    'drawBossBackHalo',
    'drawBossCrownSeal',
    'drawCorrodeClan',
    'drawSealClan',
    'drawEchoClan',
    'drawEmberClan',
  ] as const;

  it('contains ZERO inline arrow-function closures inside all 8 per-draw renderers', () => {
    for (const fnName of HOT_RENDER_FUNCTIONS) {
      const body = extractTopLevelFunctionBody(source, fnName);
      expect(body, `${fnName} must not declare inline const arrow helpers`).not.toMatch(
        /const\s+\w+\s*=\s*\([^)]*\)\s*(?::[^=]+)?=>/,
      );
      expect(body, `${fnName} must not contain any inline => arrow closures`).not.toContain('=>');
    }
  });

  it('reuses a module-level SCRATCH_METRICS object populated in-place instead of per-draw metrics allocation', () => {
    expect(source).toContain('SCRATCH_METRICS');
    expect(source).toContain('function fillMetrics(');
    expect(source).not.toContain('function createMetrics(');
  });

  it('guards LRU recency touch in lookupCachedGradient behind the 0.75 capacity threshold', () => {
    const fnBody = extractTopLevelFunctionBody(source, 'lookupCachedGradient');
    expect(fnBody).toMatch(/cache\.size\s*>=/);
    expect(source).toMatch(/Math\.floor\s*\(\s*MAX_CACHED_GRADIENTS_PER_CTX\s*\*\s*0\.75\s*\)/);
  });

  it('contains zero Math.random() and zero shadowBlur usage', () => {
    expect(source).not.toContain('Math.random(');
    expect(source).not.toContain('shadowBlur');
  });
});

// =============================================================================
// 3. Zero Cross-Call Scratch-Metric Bleed Across Interleaved Draws
// =============================================================================

describe('R63-AUD-6 [2]: zero cross-call SCRATCH_METRICS bleed across alternating draws', () => {
  interface DrawCase {
    readonly label: string;
    readonly spec: CreatureRenderSpec;
    readonly cx: number;
    readonly cy: number;
    readonly size: number;
    readonly timeSec: number;
  }

  const INTERLEAVED_CASES: readonly DrawCase[] = [
    {
      label: 'large-boss-corrode-left-flash',
      spec: {
        speciesId: 'corrode_abyss',
        clan: 'corrode',
        element: 'water',
        affixes: ['affix_alpha', 'affix_beta'],
        isBoss: true,
        facing: 'left',
        hitFlash: 0.75,
      },
      cx: 180,
      cy: 140,
      size: 128,
      timeSec: 4.35,
    },
    {
      label: 'tiny-backrow-echo-right',
      spec: {
        speciesId: 'echo_eave',
        clan: 'echo',
        element: 'metal',
        facing: 'right',
      },
      cx: 44,
      cy: 52,
      size: 32,
      timeSec: 0.12,
    },
    {
      label: 'medium-undiscovered-seal',
      spec: {
        speciesId: 'seal_stele',
        clan: 'seal',
        element: 'earth',
        undiscovered: true,
        facing: 'right',
      },
      cx: 96,
      cy: 88,
      size: 64,
      timeSec: 1.75,
    },
    {
      label: 'large-boss-ember-brazier',
      spec: {
        speciesId: 'ember_brazier',
        clan: 'ember',
        element: 'metal',
        affixes: ['affix_gamma'],
        isBoss: true,
        facing: 'left',
      },
      cx: 210,
      cy: 165,
      size: 128,
      timeSec: 5.42,
    },
    {
      label: 'tiny-ember-candle-nan-flash',
      spec: {
        speciesId: 'ember_candle',
        clan: 'ember',
        element: 'fire',
        hitFlash: Number.NaN,
        facing: 'left',
      },
      cx: 36,
      cy: 40,
      size: 32,
      timeSec: 0.0,
    },
    {
      label: 'medium-corrode-moss',
      spec: {
        speciesId: 'corrode_moss',
        clan: 'corrode',
        element: 'wood',
        affixes: ['affix_delta'],
        facing: 'right',
      },
      cx: 112,
      cy: 104,
      size: 76,
      timeSec: 2.9,
    },
  ];

  it('produces bit-identical Canvas2D draw streams when alternating large bosses, tiny sprites, undiscovered hulls & hit-flashes', () => {
    // 1. Capture isolated canonical baseline for every case on a clean context
    const baselines = new Map<string, readonly string[]>();
    for (const c of INTERLEAVED_CASES) {
      disposeCreatureCaches();
      const rec = createDetailedRecorder();
      drawCreature(rec.ctx, c.spec, c.cx, c.cy, c.size, c.timeSec);
      expect(rec.getSaveDepth()).toBe(0);
      expect(rec.nonFinite).toEqual([]);
      expect(rec.shadowBlurWrites).toEqual([]);
      expect(rec.ops.length).toBeGreaterThan(15);
      baselines.set(c.label, [...rec.ops]);
    }

    // 2. Run 3 rounds of aggressively interleaved draws (forward & reverse) on a shared context
    disposeCreatureCaches();
    const shared = createDetailedRecorder();
    for (let round = 0; round < 3; round += 1) {
      const order = round % 2 === 0 ? INTERLEAVED_CASES : [...INTERLEAVED_CASES].reverse();
      for (const c of order) {
        shared.clearOps();
        drawCreature(shared.ctx, c.spec, c.cx, c.cy, c.size, c.timeSec);
        expect(shared.getSaveDepth(), `${c.label} save/restore balance`).toBe(0);
        expect(shared.nonFinite, `${c.label} finite geometry`).toEqual([]);
        expect(shared.shadowBlurWrites, `${c.label} zero shadowBlur`).toEqual([]);
        expect(shared.ops, `${c.label} round ${round} must match isolated baseline`).toEqual(
          baselines.get(c.label),
        );
      }
    }
  });

  it('leaves zero stale metric fields across source-atop offscreen hit-flash draws alternating with non-flashed tiny sprites', () => {
    const prevDoc = Object.getOwnPropertyDescriptor(globalThis, 'document');
    const scratchRec = createDetailedRecorder();
    const fakeDocument = {
      createElement(tag: string) {
        if (tag.toLowerCase() !== 'canvas') {
          throw new Error(`Unexpected tag: ${tag}`);
        }
        return {
          width: 0,
          height: 0,
          getContext(kind: string) {
            return kind === '2d' ? scratchRec.ctx : null;
          },
        };
      },
    };
    Object.defineProperty(globalThis, 'document', {
      value: fakeDocument,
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

    const bossFlashCase = INTERLEAVED_CASES[0]!;
    const tinyEchoCase = INTERLEAVED_CASES[1]!;

    // Isolated baseline for tiny echo sprite (no flash)
    disposeCreatureCaches();
    const tinyBaselineRec = createDetailedRecorder();
    drawCreature(
      tinyBaselineRec.ctx,
      tinyEchoCase.spec,
      tinyEchoCase.cx,
      tinyEchoCase.cy,
      tinyEchoCase.size,
      tinyEchoCase.timeSec,
    );
    const tinyBaseline = [...tinyBaselineRec.ops];

    // Alternate source-atop hit-flashed 128px boss with 32px non-flashed echo sprite
    disposeCreatureCaches();
    const stageRec = createDetailedRecorder();
    for (let i = 0; i < 4; i += 1) {
      stageRec.clearOps();
      drawCreature(
        stageRec.ctx,
        bossFlashCase.spec,
        bossFlashCase.cx,
        bossFlashCase.cy,
        bossFlashCase.size,
        bossFlashCase.timeSec,
      );
      expect(stageRec.ops.some((op) => op.startsWith('drawImage('))).toBe(true);
      expect(stageRec.getSaveDepth()).toBe(0);
      expect(scratchRec.getSaveDepth()).toBe(0);

      stageRec.clearOps();
      drawCreature(
        stageRec.ctx,
        tinyEchoCase.spec,
        tinyEchoCase.cx,
        tinyEchoCase.cy,
        tinyEchoCase.size,
        tinyEchoCase.timeSec,
      );
      expect(stageRec.getSaveDepth()).toBe(0);
      expect(stageRec.ops).toEqual(tinyBaseline);
    }
  });
});
