import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { BATTLE_STAGE_SLOTS, VIEWPORT, type Point2D } from '../src/render/coords';
import { PALETTE, hexToRgb } from '../src/render/palette';
import { BattleVfxDirector } from '../src/render/vfx';
import { WARM_IVORY_GLOW } from '../src/render/vfxElements';

interface RecordedEllipse {
  readonly worldX: number;
  readonly worldY: number;
  readonly worldRx: number;
  readonly worldRy: number;
}

interface RecordedPaint {
  readonly op: 'fill' | 'stroke';
  readonly style: string;
  readonly effectiveAlpha: number;
  readonly lineWidth: number;
  readonly pathVertices: readonly Point2D[];
  readonly hasEllipse: boolean;
}

interface LevelUpRecorder {
  readonly ctx: CanvasRenderingContext2D;
  readonly paints: RecordedPaint[];
  readonly fills: RecordedPaint[];
  readonly strokes: RecordedPaint[];
  readonly ellipses: RecordedEllipse[];
  readonly pathVertices: Point2D[];
  readonly nonFiniteCalls: string[];
  readonly saveDepth: () => number;
  readonly minSaveDepth: () => number;
  readonly currentLineDash: () => readonly number[];
}

interface RecorderOptions {
  readonly omitEllipse?: boolean;
  readonly omitSetLineDash?: boolean;
}

const LEVEL_UP_DURATION_MS = 1150;

function parseStyleAlpha(style: string): number {
  const match = /rgba\(\s*\d+\s*,\s*\d+\s*,\s*\d+\s*,\s*([0-9.]+)\s*\)/i.exec(style);
  if (match?.[1] !== undefined) {
    const parsed = Number.parseFloat(match[1]);
    return Number.isFinite(parsed) ? parsed : 1;
  }
  return 1;
}

function isWarmIvoryStyle(style: string): boolean {
  const norm = style.trim().toLowerCase().replace(/\s+/g, '');
  if (norm === WARM_IVORY_GLOW.toLowerCase()) {
    return true;
  }
  const { r, g, b } = hexToRgb(WARM_IVORY_GLOW);
  return norm.startsWith(`rgba(${r},${g},${b},`) || norm === `rgb(${r},${g},${b})`;
}

function isChevronPaint(paint: RecordedPaint): boolean {
  return paint.op === 'stroke' && !paint.hasEllipse && paint.pathVertices.length === 3;
}

function createLevelUpRecorder(opts: RecorderOptions = {}): LevelUpRecorder {
  const paints: RecordedPaint[] = [];
  const fills: RecordedPaint[] = [];
  const strokes: RecordedPaint[] = [];
  const ellipses: RecordedEllipse[] = [];
  const pathVertices: Point2D[] = [];
  const nonFiniteCalls: string[] = [];

  interface Mat {
    a: number;
    b: number;
    c: number;
    d: number;
    e: number;
    f: number;
  }

  interface Snap {
    mat: Mat;
    fillStyle: string;
    strokeStyle: string;
    globalAlpha: number;
    lineWidth: number;
    lineDash: number[];
  }

  let cur: Snap = {
    mat: { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 },
    fillStyle: PALETTE.inkDeep,
    strokeStyle: PALETTE.inkDeep,
    globalAlpha: 1,
    lineWidth: 1,
    lineDash: [],
  };
  const stack: Snap[] = [];
  let depth = 0;
  let minDepth = 0;
  let curPathPts: Point2D[] = [];
  let curPathHasEllipse = false;

  const toWorld = (x: number, y: number): Point2D => ({
    x: cur.mat.a * x + cur.mat.c * y + cur.mat.e,
    y: cur.mat.b * x + cur.mat.d * y + cur.mat.f,
  });

  const checkFinite = (op: string, ...vals: number[]): void => {
    for (const v of vals) {
      if (!Number.isFinite(v)) {
        nonFiniteCalls.push(`${op}:${String(v)}`);
      }
    }
  };

  const rawCtx: Record<string, unknown> = {
    get fillStyle() {
      return cur.fillStyle;
    },
    set fillStyle(v: unknown) {
      cur.fillStyle = typeof v === 'string' ? v : 'gradient';
    },
    get strokeStyle() {
      return cur.strokeStyle;
    },
    set strokeStyle(v: unknown) {
      cur.strokeStyle = typeof v === 'string' ? v : 'gradient';
    },
    get globalAlpha() {
      return cur.globalAlpha;
    },
    set globalAlpha(v: number) {
      checkFinite('globalAlpha', v);
      cur.globalAlpha = v;
    },
    get lineWidth() {
      return cur.lineWidth;
    },
    set lineWidth(v: number) {
      checkFinite('lineWidth', v);
      cur.lineWidth = v;
    },
    lineCap: 'butt',
    lineJoin: 'miter',
    miterLimit: 10,
    font: '700 14px sans-serif',
    textAlign: 'center',
    textBaseline: 'middle',
    save() {
      depth += 1;
      stack.push({
        mat: { ...cur.mat },
        fillStyle: cur.fillStyle,
        strokeStyle: cur.strokeStyle,
        globalAlpha: cur.globalAlpha,
        lineWidth: cur.lineWidth,
        lineDash: [...cur.lineDash],
      });
    },
    restore() {
      depth -= 1;
      if (depth < minDepth) {
        minDepth = depth;
      }
      const prev = stack.pop();
      if (prev) {
        cur = prev;
      }
    },
    translate(x: number, y: number) {
      checkFinite('translate', x, y);
      cur.mat = {
        ...cur.mat,
        e: cur.mat.a * x + cur.mat.c * y + cur.mat.e,
        f: cur.mat.b * x + cur.mat.d * y + cur.mat.f,
      };
    },
    scale(sx: number, sy: number) {
      checkFinite('scale', sx, sy);
      cur.mat = {
        a: cur.mat.a * sx,
        b: cur.mat.b * sx,
        c: cur.mat.c * sy,
        d: cur.mat.d * sy,
        e: cur.mat.e,
        f: cur.mat.f,
      };
    },
    rotate(rad: number) {
      checkFinite('rotate', rad);
      const cos = Math.cos(rad);
      const sin = Math.sin(rad);
      const { a, b, c, d, e, f } = cur.mat;
      cur.mat = {
        a: a * cos + c * sin,
        b: b * cos + d * sin,
        c: -a * sin + c * cos,
        d: -b * sin + d * cos,
        e,
        f,
      };
    },
    beginPath() {
      curPathPts = [];
      curPathHasEllipse = false;
    },
    closePath() {},
    moveTo(x: number, y: number) {
      checkFinite('moveTo', x, y);
      const wp = toWorld(x, y);
      curPathPts.push(wp);
      pathVertices.push(wp);
    },
    lineTo(x: number, y: number) {
      checkFinite('lineTo', x, y);
      const wp = toWorld(x, y);
      curPathPts.push(wp);
      pathVertices.push(wp);
    },
    arc(x: number, y: number, r: number, s: number, e: number) {
      checkFinite('arc', x, y, r, s, e);
      curPathHasEllipse = true;
    },
    fill() {
      const rec: RecordedPaint = {
        op: 'fill',
        style: cur.fillStyle,
        effectiveAlpha: cur.globalAlpha * parseStyleAlpha(cur.fillStyle),
        lineWidth: cur.lineWidth,
        pathVertices: [...curPathPts],
        hasEllipse: curPathHasEllipse,
      };
      paints.push(rec);
      fills.push(rec);
    },
    stroke() {
      const rec: RecordedPaint = {
        op: 'stroke',
        style: cur.strokeStyle,
        effectiveAlpha: cur.globalAlpha * parseStyleAlpha(cur.strokeStyle),
        lineWidth: cur.lineWidth,
        pathVertices: [...curPathPts],
        hasEllipse: curPathHasEllipse,
      };
      paints.push(rec);
      strokes.push(rec);
    },
    fillText() {},
    strokeText() {},
    measureText(text: string) {
      return { width: text.length * 10 };
    },
  };

  if (!opts.omitEllipse) {
    rawCtx['ellipse'] = (
      x: number,
      y: number,
      rx: number,
      ry: number,
      rot: number,
      s: number,
      e: number,
    ) => {
      checkFinite('ellipse', x, y, rx, ry, rot, s, e);
      const wp = toWorld(x, y);
      const sx = Math.hypot(cur.mat.a, cur.mat.b);
      const sy = Math.hypot(cur.mat.c, cur.mat.d);
      ellipses.push({
        worldX: wp.x,
        worldY: wp.y,
        worldRx: rx * sx,
        worldRy: ry * sy,
      });
      curPathHasEllipse = true;
    };
  }

  if (!opts.omitSetLineDash) {
    rawCtx['setLineDash'] = (segments: number[]) => {
      for (const seg of segments) {
        checkFinite('setLineDash', seg);
      }
      cur.lineDash = [...segments];
    };
  }

  return {
    ctx: rawCtx as unknown as CanvasRenderingContext2D,
    paints,
    fills,
    strokes,
    ellipses,
    pathVertices,
    nonFiniteCalls,
    saveDepth: () => depth,
    minSaveDepth: () => minDepth,
    currentLineDash: () => cur.lineDash,
  };
}

function assertCleanRecorder(rec: LevelUpRecorder, label: string): void {
  expect(rec.nonFiniteCalls, `${label}: zero non-finite Canvas2D args`).toEqual([]);
  expect(rec.saveDepth(), `${label}: balanced ctx.save/restore`).toBe(0);
  expect(rec.minSaveDepth(), `${label}: never underflows ctx.restore`).toBeGreaterThanOrEqual(0);
  expect(rec.currentLineDash(), `${label}: lineDash reset to []`).toEqual([]);
}

function maxAlphaOf(paints: readonly RecordedPaint[]): number {
  let max = 0;
  for (const p of paints) {
    if (p.effectiveAlpha > max) {
      max = p.effectiveAlpha;
    }
  }
  return max;
}

function sumAlphaOf(paints: readonly RecordedPaint[]): number {
  let sum = 0;
  for (const p of paints) {
    sum += p.effectiveAlpha;
  }
  return sum;
}

function sampleLevelUpAt(
  t: number,
  mode: 'full' | 'rsSteady' | 'rsLive' | 'rm',
  maxParticles: number,
  recorderOpts: RecorderOptions = {},
): LevelUpRecorder {
  const dir = new BattleVfxDirector({
    reducedMotion: mode === 'rm',
    reducedStimulus: mode === 'rsSteady',
    maxParticles,
  });
  dir.triggerLevelUp(4, BATTLE_STAGE_SLOTS.allyFront, '气血+3 · 攻+1 · 防+1', 0);
  if (mode === 'rsLive') {
    dir.setReducedStimulus(true);
  }
  const dtSeconds = (t * LEVEL_UP_DURATION_MS) / 1000;
  if (dtSeconds > 0) {
    dir.update(dtSeconds);
  }
  const rec = createLevelUpRecorder(recorderOpts);
  dir.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
  return rec;
}

function extractBalancedMethodBody(source: string, signature: string): string | null {
  const startIdx = source.indexOf(signature);
  if (startIdx < 0) return null;
  const openBrace = source.indexOf('{', startIdx);
  if (openBrace < 0) return null;
  let depth = 0;
  for (let i = openBrace; i < source.length; i += 1) {
    const ch = source[i];
    if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) {
        return source.slice(startIdx, i + 1);
      }
    }
  }
  return null;
}

describe('[R38-2][P1] drawLevelUp reducedStimulus calm parity across full 1150ms lifetime', () => {
  const DENSE_TIMESTAMPS: readonly number[] = [
    0,
    0.005,
    0.0072,
    0.01,
    0.05,
    0.1,
    0.14,
    0.15,
    0.25,
    0.28,
    0.29,
    0.5,
    0.55,
    0.713,
    0.72,
    0.85,
    0.9,
    0.96,
    0.985,
    0.995,
  ];

  it('never exceeds full-mode fills, strokes, chevron count, or opacity (<= 0.65x) at any t in [0, 1], with 1:1 steady === live parity', () => {
    for (const t of DENSE_TIMESTAMPS) {
      const full = sampleLevelUpAt(t, 'full', 0);
      const rsSteady = sampleLevelUpAt(t, 'rsSteady', 0);
      const rsLive = sampleLevelUpAt(t, 'rsLive', 0);
      const rm = sampleLevelUpAt(t, 'rm', 0);

      assertCleanRecorder(full, `full t=${t}`);
      assertCleanRecorder(rsSteady, `rsSteady t=${t}`);
      assertCleanRecorder(rsLive, `rsLive t=${t}`);
      assertCleanRecorder(rm, `rm t=${t}`);

      const fullChevrons = full.paints.filter(isChevronPaint);
      const rsChevrons = rsSteady.paints.filter(isChevronPaint);

      // 1. Strict fills & strokes bounds (comfort <= full at every t, including t=0.005 & t=0.05)
      expect(
        rsSteady.fills.length,
        `t=${t}: reducedStimulus drawLevelUp fills (${rsSteady.fills.length}) must stay <= full (${full.fills.length})`,
      ).toBeLessThanOrEqual(full.fills.length);
      expect(
        rsSteady.fills.length,
        `t=${t}: reducedStimulus drawLevelUp emits 0 diamond fills`,
      ).toBe(0);
      expect(
        rsSteady.strokes.length,
        `t=${t}: reducedStimulus drawLevelUp strokes (${rsSteady.strokes.length}) must stay <= full (${full.strokes.length})`,
      ).toBeLessThanOrEqual(full.strokes.length);
      expect(
        rsChevrons.length,
        `t=${t}: reducedStimulus chevron strokes (${rsChevrons.length}) must stay <= full (${fullChevrons.length})`,
      ).toBeLessThanOrEqual(fullChevrons.length);

      // 2. Strict opacity bounds (overall & chevron layer <= 0.65x of full)
      const fullMaxAlpha = maxAlphaOf(full.paints);
      const rsMaxAlpha = maxAlphaOf(rsSteady.paints);
      const rmMaxAlpha = maxAlphaOf(rm.paints);

      if (full.paints.length === 0) {
        expect(rsSteady.paints.length, `t=${t}: expired frame emits 0 rs paints`).toBe(0);
        expect(rm.paints.length, `t=${t}: expired frame emits 0 rm paints`).toBe(0);
      } else {
        expect(
          rsMaxAlpha,
          `t=${t}: reducedStimulus maxAlpha (${rsMaxAlpha.toFixed(4)}) must stay <= 0.65 * full (${(fullMaxAlpha * 0.65).toFixed(4)})`,
        ).toBeLessThanOrEqual(fullMaxAlpha * 0.65 + 1e-6);
        expect(
          sumAlphaOf(rsSteady.paints),
          `t=${t}: reducedStimulus total alpha budget must stay <= 0.65 * full`,
        ).toBeLessThanOrEqual(sumAlphaOf(full.paints) * 0.65 + 1e-6);
        expect(
          rmMaxAlpha,
          `t=${t}: reducedMotion maxAlpha must stay <= 0.55 * full`,
        ).toBeLessThanOrEqual(fullMaxAlpha * 0.55 + 1e-6);
      }

      if (fullChevrons.length === 0) {
        expect(
          rsChevrons.length,
          `t=${t}: when full mode emits 0 chevrons, reducedStimulus must also emit 0 chevrons`,
        ).toBe(0);
      } else {
        const fullChevronMaxAlpha = maxAlphaOf(fullChevrons);
        const rsChevronMaxAlpha = maxAlphaOf(rsChevrons);
        expect(rsChevrons.length, `t=${t}: reducedStimulus emits 1 calm crown chevron while active`).toBe(1);
        expect(
          rsChevronMaxAlpha,
          `t=${t}: reducedStimulus chevron alpha (${rsChevronMaxAlpha.toFixed(4)}) must stay <= 0.65 * full (${(fullChevronMaxAlpha * 0.65).toFixed(4)})`,
        ).toBeLessThanOrEqual(fullChevronMaxAlpha * 0.65 + 1e-6);
        expect(
          rsChevronMaxAlpha,
          `t=${t}: reducedStimulus chevron alpha stays within calm <= 0.45 ceiling`,
        ).toBeLessThanOrEqual(0.451);
        const fullMinChevronLw = Math.min(...fullChevrons.map((c) => c.lineWidth));
        expect(
          rsChevrons[0]!.lineWidth,
          `t=${t}: reducedStimulus chevron lineWidth must not exceed full mode`,
        ).toBeLessThanOrEqual(fullMinChevronLw + 1e-6);
      }

      // 3. reducedMotion stays strictly calmer too
      expect(rm.fills.length, `t=${t}: rm emits 0 fills`).toBe(0);
      expect(rm.strokes.length, `t=${t}: rm strokes <= full`).toBeLessThanOrEqual(full.strokes.length);

      // 4. Zero #FFF6DF in rsSteady, rsLive, and rm
      expect(rsSteady.paints.filter((p) => isWarmIvoryStyle(p.style)), `t=${t}: rsSteady 0 ivory`).toHaveLength(0);
      expect(rsLive.paints.filter((p) => isWarmIvoryStyle(p.style)), `t=${t}: rsLive 0 ivory`).toHaveLength(0);
      expect(rm.paints.filter((p) => isWarmIvoryStyle(p.style)), `t=${t}: rm 0 ivory`).toHaveLength(0);

      // 5. 1:1 steady === live setReducedStimulus(true) bit-for-bit parity
      expect(rsLive.paints, `t=${t}: live setReducedStimulus(true) matches steady-state paints 1:1`).toStrictEqual(
        rsSteady.paints,
      );
      expect(rsLive.ellipses, `t=${t}: live setReducedStimulus(true) matches steady-state ellipses 1:1`).toStrictEqual(
        rsSteady.ellipses,
      );
      expect(
        rsLive.pathVertices,
        `t=${t}: live setReducedStimulus(true) matches steady-state pathVertices 1:1`,
      ).toStrictEqual(rsSteady.pathVertices);
    }

    // 6. Full 101-step sweep (t = 0.00..1.00, step 0.01): zero lifetime window exceeds full fills, strokes, chevrons, or 0.65x alpha
    for (let step = 0; step <= 100; step += 1) {
      const t = step / 100;
      const full = sampleLevelUpAt(t, 'full', 0);
      const rs = sampleLevelUpAt(t, 'rsSteady', 0);
      const fullChevrons = full.paints.filter(isChevronPaint);
      const rsChevrons = rs.paints.filter(isChevronPaint);

      expect(rs.fills.length, `sweep t=${t}: rs fills <= full`).toBeLessThanOrEqual(full.fills.length);
      expect(rs.strokes.length, `sweep t=${t}: rs strokes <= full`).toBeLessThanOrEqual(full.strokes.length);
      expect(rsChevrons.length, `sweep t=${t}: rs chevrons <= full`).toBeLessThanOrEqual(fullChevrons.length);
      if (full.paints.length > 0) {
        expect(maxAlphaOf(rs.paints), `sweep t=${t}: rs maxAlpha <= 0.65 * full`).toBeLessThanOrEqual(
          maxAlphaOf(full.paints) * 0.65 + 1e-6,
        );
      }
      if (fullChevrons.length > 0) {
        expect(maxAlphaOf(rsChevrons), `sweep t=${t}: rs chevron alpha <= 0.65 * full`).toBeLessThanOrEqual(
          maxAlphaOf(fullChevrons) * 0.65 + 1e-6,
        );
      }
    }
  });

  it('maintains parity with default 14 pooled ascension particles across key defect timestamps (0.005..0.96)', () => {
    for (const t of [0.005, 0.05, 0.15, 0.5, 0.85, 0.96] as const) {
      const full = sampleLevelUpAt(t, 'full', 80);
      const rsSteady = sampleLevelUpAt(t, 'rsSteady', 80);
      const rsLive = sampleLevelUpAt(t, 'rsLive', 80);

      assertCleanRecorder(full, `particles full t=${t}`);
      assertCleanRecorder(rsSteady, `particles rsSteady t=${t}`);
      assertCleanRecorder(rsLive, `particles rsLive t=${t}`);

      expect(
        rsSteady.fills.length,
        `t=${t} with particles: rs fills <= full fills`,
      ).toBeLessThanOrEqual(full.fills.length);
      expect(
        rsSteady.strokes.length,
        `t=${t} with particles: rs strokes <= full strokes`,
      ).toBeLessThanOrEqual(full.strokes.length);
      expect(
        maxAlphaOf(rsSteady.paints),
        `t=${t} with particles: rs maxAlpha <= 0.65 * full maxAlpha`,
      ).toBeLessThanOrEqual(maxAlphaOf(full.paints) * 0.65 + 1e-6);

      expect(rsSteady.paints.filter((p) => isWarmIvoryStyle(p.style))).toHaveLength(0);
      expect(rsLive.paints.filter((p) => isWarmIvoryStyle(p.style))).toHaveLength(0);

      expect(rsLive.paints.length, `t=${t}: live vs steady total paint count parity`).toBe(rsSteady.paints.length);
      for (let i = 0; i < rsSteady.paints.length; i += 1) {
        const lp = rsLive.paints[i]!;
        const sp = rsSteady.paints[i]!;
        expect(lp.op).toBe(sp.op);
        expect(lp.style).toBe(sp.style);
        expect(lp.effectiveAlpha).toBeCloseTo(sp.effectiveAlpha, 6);
        expect(lp.lineWidth).toBeCloseTo(sp.lineWidth, 6);
      }
    }
  });

  it('keeps reducedStimulus plinth, columns, and calm crown chevron geometry static across the entire active window and avoids ivory pop-back on true -> false toggle', () => {
    const activeSamples = [0.05, 0.15, 0.5, 0.55, 0.85, 0.96] as const;
    const baseline = sampleLevelUpAt(activeSamples[0], 'rsSteady', 0);
    const baselineEllipses = baseline.ellipses.map((el) => ({
      rx: Number(el.worldRx.toFixed(2)),
      ry: Number(el.worldRy.toFixed(2)),
    }));
    const baselineVerts = baseline.pathVertices.map((pt) => ({
      x: Number(pt.x.toFixed(2)),
      y: Number(pt.y.toFixed(2)),
    }));
    expect(baselineEllipses.length).toBe(3);
    expect(baselineVerts.length).toBe(13); // 2 center wash + 8 flanking columns + 3 single crown chevron

    for (const t of activeSamples.slice(1)) {
      const sample = sampleLevelUpAt(t, 'rsSteady', 0);
      expect(
        sample.ellipses.map((el) => ({
          rx: Number(el.worldRx.toFixed(2)),
          ry: Number(el.worldRy.toFixed(2)),
        })),
        `t=${t}: reducedStimulus plinth ellipses must stay static`,
      ).toEqual(baselineEllipses);
      expect(
        sample.pathVertices.map((pt) => ({
          x: Number(pt.x.toFixed(2)),
          y: Number(pt.y.toFixed(2)),
        })),
        `t=${t}: reducedStimulus columns & crown chevron vertices must stay static`,
      ).toEqual(baselineVerts);
    }

    // Live toggle false -> true -> false restores multi-chevron full geometry with 0 #FFF6DF pop-back
    const toggleDir = new BattleVfxDirector({ reducedMotion: false, reducedStimulus: false, maxParticles: 0 });
    toggleDir.triggerLevelUp(5, BATTLE_STAGE_SLOTS.allyFront, '气血+4', 0);
    toggleDir.setReducedStimulus(true);
    toggleDir.update(0.5 * LEVEL_UP_DURATION_MS / 1000);
    const calmRec = createLevelUpRecorder();
    toggleDir.draw(calmRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    assertCleanRecorder(calmRec, 'toggle calm');
    expect(calmRec.fills.length).toBe(0);
    expect(calmRec.paints.filter(isChevronPaint).length).toBe(1);

    toggleDir.setReducedStimulus(false);
    const restoredRec = createLevelUpRecorder();
    toggleDir.draw(restoredRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    assertCleanRecorder(restoredRec, 'toggle restored');
    expect(restoredRec.paints.filter(isChevronPaint).length).toBe(3);
    expect(restoredRec.fills.length).toBe(6);
    expect(
      restoredRec.paints.filter((p) => isWarmIvoryStyle(p.style)),
      'toggling reducedStimulus true -> false must NOT pop drawLevelUp back to #FFF6DF',
    ).toHaveLength(0);
  });

  it('renders cleanly on minimal Canvas2D mocks lacking ellipse and setLineDash and keeps drawLevelUp statically hygienic', () => {
    for (const mode of ['full', 'rsSteady', 'rsLive', 'rm'] as const) {
      for (const t of [0.005, 0.05, 0.5] as const) {
        const rec = sampleLevelUpAt(t, mode, 0, { omitEllipse: true, omitSetLineDash: true });
        assertCleanRecorder(rec, `minimal ${mode} t=${t}`);
        expect(rec.strokes.length).toBeGreaterThan(0);
      }
    }

    const vfxSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/render/vfx.ts'), 'utf8');
    const body = extractBalancedMethodBody(vfxSrc, 'private drawLevelUp(');
    expect(body).not.toBeNull();
    const forbiddenBlurProp = `${'shadow'}${'Blur'}`;
    expect(body!).not.toContain(forbiddenBlurProp);
    expect(body!).not.toMatch(/:\s*any\b|\bas\s+any\b/);
    expect(body!).not.toContain(`${'@'}ts-ignore`);
    expect(body!).not.toContain(`${'@'}ts-expect-error`);
    expect(body!).not.toContain(`${'eslint'}-disable`);
    expect(body!).not.toContain('Math.random');
    expect(body!).not.toMatch(/#ffffff/i);
  });
});
