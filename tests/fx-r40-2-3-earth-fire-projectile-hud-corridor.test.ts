import { describe, expect, it, vi } from 'vitest';
import { BATTLE_STAGE_SLOTS, VIEWPORT, type Point2D } from '../src/render/coords';
import type { SkillVisualTier } from '../src/render/fxSkillCatalog';
import { ELEMENT_COLORS, PALETTE, type ElementId } from '../src/render/palette';
import { BattleVfxDirector } from '../src/render/vfx';
import {
  WARM_IVORY_GLOW,
  drawElementProjectile,
  getElementalDrawOptions,
  type ElementalDrawOptions,
  type ElementalEffectView,
} from '../src/render/vfxElements';

interface AffineMatrix {
  readonly a: number;
  readonly b: number;
  readonly c: number;
  readonly d: number;
  readonly e: number;
  readonly f: number;
}

interface CanvasState {
  fillStyle: string;
  strokeStyle: string;
  globalAlpha: number;
  lineWidth: number;
  lineCap: string;
  lineJoin: string;
  miterLimit: number;
}

interface PathSegment {
  readonly p0: Point2D;
  readonly p1: Point2D;
  readonly startDir: Point2D;
  readonly endDir: Point2D;
}

interface SubpathTrack {
  readonly start: Point2D;
  readonly segs: PathSegment[];
  closed: boolean;
}

interface SampledPoint {
  readonly x: number;
  readonly y: number;
  readonly pad: number;
}

interface RecordedPaint {
  readonly op: 'fill' | 'stroke';
  readonly style: string;
  readonly lineWidth: number;
  readonly effectiveAlpha: number;
  readonly samples: readonly SampledPoint[];
}

interface CorridorRecorder {
  readonly ctx: CanvasRenderingContext2D;
  readonly opNames: string[];
  readonly paints: RecordedPaint[];
  readonly fills: RecordedPaint[];
  readonly strokes: RecordedPaint[];
  readonly samples: SampledPoint[];
  readonly rotations: number[];
  readonly lineWidths: number[];
  readonly nonFinite: string[];
  readonly curves: () => number;
  readonly saveDepth: () => number;
  readonly minSaveDepth: () => number;
}

function parseRgb(style: string): readonly [number, number, number] | null {
  const s = style.trim().toLowerCase();
  if (s.startsWith('#') && s.length === 7) {
    return [
      Number.parseInt(s.slice(1, 3), 16),
      Number.parseInt(s.slice(3, 5), 16),
      Number.parseInt(s.slice(5, 7), 16),
    ];
  }
  const m = /^rgba?\(\s*([0-9.]+)\s*,\s*([0-9.]+)\s*,\s*([0-9.]+)/.exec(s);
  if (m) {
    return [Number(m[1]), Number(m[2]), Number(m[3])];
  }
  return null;
}

function parseAlpha(style: string): number {
  const m = /^rgba\(\s*[0-9.]+\s*,\s*[0-9.]+\s*,\s*[0-9.]+\s*,\s*([0-9.]+)\s*\)$/.exec(
    style.trim().toLowerCase(),
  );
  return m ? Number(m[1]) : 1;
}

function isHexStyle(style: string, hex: string): boolean {
  const a = parseRgb(style);
  const b = parseRgb(hex);
  if (!a || !b) return false;
  return a[0] === b[0] && a[1] === b[1] && a[2] === b[2];
}

function createCorridorRecorder(minimal = false): CorridorRecorder {
  const opNames: string[] = [];
  const paints: RecordedPaint[] = [];
  const fills: RecordedPaint[] = [];
  const strokes: RecordedPaint[] = [];
  const samples: SampledPoint[] = [];
  const rotations: number[] = [];
  const lineWidths: number[] = [];
  const nonFinite: string[] = [];

  let depth = 0;
  let minDepth = 0;
  let curveCount = 0;
  let curLocal: Point2D | null = null;
  let subpathStartLocal: Point2D | null = null;
  let curPathPts: Point2D[] = [];
  let curSubpaths: SubpathTrack[] = [];
  let activeSubpath: SubpathTrack | null = null;

  let m: AffineMatrix = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };
  let state: CanvasState = {
    fillStyle: PALETTE.inkDeep,
    strokeStyle: PALETTE.inkDeep,
    globalAlpha: 1,
    lineWidth: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
    miterLimit: 10,
  };
  const stack: Array<{ state: CanvasState; mat: AffineMatrix }> = [];

  const toWorld = (x: number, y: number): Point2D => ({
    x: m.a * x + m.c * y + m.e,
    y: m.b * x + m.d * y + m.f,
  });

  const unitDir = (a: Point2D, b: Point2D): Point2D | null => {
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len = Math.hypot(dx, dy);
    if (len <= 1e-6) return null;
    return { x: dx / len, y: dy / len };
  };

  const pushSegment = (p0: Point2D, p1: Point2D, startDir?: Point2D | null, endDir?: Point2D | null): void => {
    if (!activeSubpath) {
      activeSubpath = { start: p0, segs: [], closed: false };
      curSubpaths.push(activeSubpath);
    }
    const fallback = unitDir(p0, p1);
    const sDir = startDir ?? fallback;
    const eDir = endDir ?? fallback;
    if (!sDir || !eDir) return;
    activeSubpath.segs.push({ p0, p1, startDir: sDir, endDir: eDir });
  };

  const checkFinite = (label: string, vals: readonly number[]): void => {
    for (let i = 0; i < vals.length; i += 1) {
      if (!Number.isFinite(vals[i])) {
        nonFinite.push(`${label}[${i}]=${String(vals[i])}`);
      }
    }
  };

  const computeMiterTip = (prev: PathSegment, next: PathSegment, pad: number): SampledPoint | null => {
    if (Math.hypot(prev.p1.x - next.p0.x, prev.p1.y - next.p0.y) > 1e-4) {
      return null;
    }
    const v1x = -prev.endDir.x;
    const v1y = -prev.endDir.y;
    const v2x = next.startDir.x;
    const v2y = next.startDir.y;
    const sinHalf = Math.hypot(v1x - v2x, v1y - v2y) * 0.5;
    const cosHalf = Math.hypot(v1x + v2x, v1y + v2y) * 0.5;
    if (sinHalf <= 1e-6 || cosHalf <= 1e-6) {
      return null;
    }
    const miterRatio = 1 / sinHalf;
    if (miterRatio > state.miterLimit) {
      return null;
    }
    const outX = -(v1x + v2x) / (2 * cosHalf);
    const outY = -(v1y + v2y) / (2 * cosHalf);
    const miterLen = pad * miterRatio;
    return {
      x: prev.p1.x + outX * miterLen,
      y: prev.p1.y + outY * miterLen,
      pad: 0,
    };
  };

  const commitPaint = (op: 'fill' | 'stroke', style: string): void => {
    const pad = op === 'stroke' ? state.lineWidth * 0.5 : 0;
    const paintSamples: SampledPoint[] = curPathPts.map((p) => ({ x: p.x, y: p.y, pad }));
    if (op === 'stroke' && state.lineJoin === 'miter' && pad > 0) {
      for (const sp of curSubpaths) {
        const segs = sp.segs;
        for (let i = 0; i + 1 < segs.length; i += 1) {
          const tip = computeMiterTip(segs[i]!, segs[i + 1]!, pad);
          if (tip) paintSamples.push(tip);
        }
        if (sp.closed && segs.length >= 2) {
          const tip = computeMiterTip(segs[segs.length - 1]!, segs[0]!, pad);
          if (tip) paintSamples.push(tip);
        }
      }
    }
    for (const sp of paintSamples) samples.push(sp);
    const rec: RecordedPaint = {
      op,
      style,
      lineWidth: state.lineWidth,
      effectiveAlpha: state.globalAlpha * parseAlpha(style),
      samples: paintSamples,
    };
    paints.push(rec);
    if (op === 'fill') fills.push(rec);
    else strokes.push(rec);
  };

  const ctxObj: Record<string, unknown> = {
    get fillStyle(): string {
      return state.fillStyle;
    },
    set fillStyle(v: unknown) {
      state.fillStyle = typeof v === 'string' ? v : '[gradient]';
    },
    get strokeStyle(): string {
      return state.strokeStyle;
    },
    set strokeStyle(v: unknown) {
      state.strokeStyle = typeof v === 'string' ? v : '[gradient]';
    },
    get globalAlpha(): number {
      return state.globalAlpha;
    },
    set globalAlpha(v: number) {
      checkFinite('globalAlpha', [v]);
      state.globalAlpha = v;
    },
    get lineWidth(): number {
      return state.lineWidth;
    },
    set lineWidth(v: number) {
      checkFinite('lineWidth', [v]);
      state.lineWidth = v;
    },
    get lineCap(): string {
      return state.lineCap;
    },
    set lineCap(v: string) {
      state.lineCap = v;
    },
    get lineJoin(): string {
      return state.lineJoin;
    },
    set lineJoin(v: string) {
      state.lineJoin = v;
    },
    get miterLimit(): number {
      return state.miterLimit;
    },
    set miterLimit(v: number) {
      checkFinite('miterLimit', [v]);
      state.miterLimit = v;
    },
    font: '12px sans-serif',
    textAlign: 'center',
    textBaseline: 'middle',
    globalCompositeOperation: 'source-over',
    save() {
      depth += 1;
      stack.push({ state: { ...state }, mat: { ...m } });
      opNames.push('save');
    },
    restore() {
      depth -= 1;
      if (depth < minDepth) minDepth = depth;
      const prev = stack.pop();
      if (prev) {
        state = prev.state;
        m = prev.mat;
      }
      opNames.push('restore');
    },
    translate(tx: number, ty: number) {
      checkFinite('translate', [tx, ty]);
      m = { ...m, e: m.a * tx + m.c * ty + m.e, f: m.b * tx + m.d * ty + m.f };
      opNames.push('translate');
    },
    scale(sx: number, sy: number) {
      checkFinite('scale', [sx, sy]);
      m = { ...m, a: m.a * sx, b: m.b * sx, c: m.c * sy, d: m.d * sy };
      opNames.push('scale');
    },
    rotate(ang: number) {
      checkFinite('rotate', [ang]);
      rotations.push(ang);
      const cos = Math.cos(ang);
      const sin = Math.sin(ang);
      m = {
        a: m.a * cos + m.c * sin,
        b: m.b * cos + m.d * sin,
        c: m.c * cos - m.a * sin,
        d: m.d * cos - m.b * sin,
        e: m.e,
        f: m.f,
      };
      opNames.push('rotate');
    },
    beginPath() {
      curLocal = null;
      subpathStartLocal = null;
      curPathPts = [];
      curSubpaths = [];
      activeSubpath = null;
      opNames.push('beginPath');
    },
    closePath() {
      if (curLocal && subpathStartLocal) {
        const w0 = toWorld(curLocal.x, curLocal.y);
        const w1 = toWorld(subpathStartLocal.x, subpathStartLocal.y);
        if (Math.hypot(w1.x - w0.x, w1.y - w0.y) > 1e-6) {
          const steps = 10;
          for (let i = 1; i <= steps; i += 1) {
            const u = i / steps;
            curPathPts.push(
              toWorld(
                curLocal.x + (subpathStartLocal.x - curLocal.x) * u,
                curLocal.y + (subpathStartLocal.y - curLocal.y) * u,
              ),
            );
          }
          pushSegment(w0, w1);
        }
        curLocal = { x: subpathStartLocal.x, y: subpathStartLocal.y };
      }
      if (activeSubpath) {
        activeSubpath.closed = true;
      }
      opNames.push('closePath');
    },
    moveTo(x: number, y: number) {
      checkFinite('moveTo', [x, y]);
      curLocal = { x, y };
      subpathStartLocal = { x, y };
      const w = toWorld(x, y);
      curPathPts.push(w);
      activeSubpath = { start: w, segs: [], closed: false };
      curSubpaths.push(activeSubpath);
      opNames.push('moveTo');
    },
    lineTo(x: number, y: number) {
      checkFinite('lineTo', [x, y]);
      const wEnd = toWorld(x, y);
      if (curLocal) {
        const wStart = toWorld(curLocal.x, curLocal.y);
        const steps = 10;
        for (let i = 1; i <= steps; i += 1) {
          const u = i / steps;
          curPathPts.push(
            toWorld(curLocal.x + (x - curLocal.x) * u, curLocal.y + (y - curLocal.y) * u),
          );
        }
        pushSegment(wStart, wEnd);
      } else {
        subpathStartLocal = { x, y };
        curPathPts.push(wEnd);
        activeSubpath = { start: wEnd, segs: [], closed: false };
        curSubpaths.push(activeSubpath);
      }
      curLocal = { x, y };
      opNames.push('lineTo');
    },
    arc(x: number, y: number, r: number, sa: number, ea: number) {
      checkFinite('arc', [x, y, r, sa, ea]);
      curveCount += 1;
      const steps = 32;
      for (let i = 0; i <= steps; i += 1) {
        const ang = sa + (ea - sa) * (i / steps);
        curPathPts.push(toWorld(x + Math.cos(ang) * r, y + Math.sin(ang) * r));
      }
      curLocal = { x: x + Math.cos(ea) * r, y: y + Math.sin(ea) * r };
      opNames.push('arc');
    },
    stroke() {
      lineWidths.push(state.lineWidth);
      commitPaint('stroke', state.strokeStyle);
      opNames.push('stroke');
    },
    fill() {
      commitPaint('fill', state.fillStyle);
      opNames.push('fill');
    },
    rect() {},
    clip() {},
    fillRect() {},
    strokeRect() {},
    clearRect() {},
    fillText() {},
    strokeText() {},
    createLinearGradient: () => ({ addColorStop() {} }),
    createRadialGradient: () => ({ addColorStop() {} }),
  };

  if (!minimal) {
    ctxObj.ellipse = (
      x: number,
      y: number,
      rx: number,
      ry: number,
      rot: number,
      sa: number,
      ea: number,
    ) => {
      checkFinite('ellipse', [x, y, rx, ry, rot, sa, ea]);
      curveCount += 1;
      const cosR = Math.cos(rot);
      const sinR = Math.sin(rot);
      const steps = 24;
      for (let i = 0; i <= steps; i += 1) {
        const ang = sa + (ea - sa) * (i / steps);
        const ex = Math.cos(ang) * rx;
        const ey = Math.sin(ang) * ry;
        curPathPts.push(toWorld(x + ex * cosR - ey * sinR, y + ex * sinR + ey * cosR));
      }
      opNames.push('ellipse');
    };
    ctxObj.quadraticCurveTo = (cpx: number, cpy: number, x: number, y: number) => {
      checkFinite('quadraticCurveTo', [cpx, cpy, x, y]);
      curveCount += 1;
      const wEnd = toWorld(x, y);
      if (curLocal) {
        const wStart = toWorld(curLocal.x, curLocal.y);
        const wCp = toWorld(cpx, cpy);
        const steps = 24;
        for (let i = 1; i <= steps; i += 1) {
          const u = i / steps;
          const inv = 1 - u;
          const qx = inv * inv * curLocal.x + 2 * inv * u * cpx + u * u * x;
          const qy = inv * inv * curLocal.y + 2 * inv * u * cpy + u * u * y;
          curPathPts.push(toWorld(qx, qy));
        }
        pushSegment(wStart, wEnd, unitDir(wStart, wCp), unitDir(wCp, wEnd));
      } else {
        curPathPts.push(wEnd);
      }
      curLocal = { x, y };
      opNames.push('quadraticCurveTo');
    };
    ctxObj.bezierCurveTo = (
      c1x: number,
      c1y: number,
      c2x: number,
      c2y: number,
      x: number,
      y: number,
    ) => {
      checkFinite('bezierCurveTo', [c1x, c1y, c2x, c2y, x, y]);
      curveCount += 1;
      const wEnd = toWorld(x, y);
      if (curLocal) {
        const wStart = toWorld(curLocal.x, curLocal.y);
        const wC1 = toWorld(c1x, c1y);
        const wC2 = toWorld(c2x, c2y);
        const steps = 28;
        for (let i = 1; i <= steps; i += 1) {
          const u = i / steps;
          const inv = 1 - u;
          const bx =
            inv * inv * inv * curLocal.x +
            3 * inv * inv * u * c1x +
            3 * inv * u * u * c2x +
            u * u * u * x;
          const by =
            inv * inv * inv * curLocal.y +
            3 * inv * inv * u * c1y +
            3 * inv * u * u * c2y +
            u * u * u * y;
          curPathPts.push(toWorld(bx, by));
        }
        pushSegment(wStart, wEnd, unitDir(wStart, wC1), unitDir(wC2, wEnd));
      } else {
        curPathPts.push(wEnd);
      }
      curLocal = { x, y };
      opNames.push('bezierCurveTo');
    };
    ctxObj.setLineDash = () => {};
    ctxObj.measureText = (t: string) => ({ width: t.length * 10 });
  }

  return {
    ctx: ctxObj as unknown as CanvasRenderingContext2D,
    opNames,
    paints,
    fills,
    strokes,
    samples,
    rotations,
    lineWidths,
    nonFinite,
    curves: () => curveCount,
    saveDepth: () => depth,
    minSaveDepth: () => minDepth,
  };
}

function assertClean(rec: CorridorRecorder, label: string): void {
  expect(rec.saveDepth(), `${label}: balanced save/restore`).toBe(0);
  expect(rec.minSaveDepth(), `${label}: no save underflow`).toBe(0);
  expect(rec.nonFinite, `${label}: zero non-finite coords`).toEqual([]);
  for (const p of rec.paints) {
    expect(isHexStyle(p.style, '#FFFFFF'), `${label}: zero #FFFFFF`).toBe(false);
    expect(isHexStyle(p.style, '#000000'), `${label}: zero #000000`).toBe(false);
  }
}

function paintedBounds(
  rec: CorridorRecorder,
  filter?: (sp: SampledPoint) => boolean,
): { readonly minX: number; readonly maxX: number; readonly minY: number; readonly maxY: number } {
  let minX = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  for (const sp of rec.samples) {
    if (filter && !filter(sp)) continue;
    if (sp.x - sp.pad < minX) minX = sp.x - sp.pad;
    if (sp.x + sp.pad > maxX) maxX = sp.x + sp.pad;
    if (sp.y - sp.pad < minY) minY = sp.y - sp.pad;
    if (sp.y + sp.pad > maxY) maxY = sp.y + sp.pad;
  }
  return { minX, maxX, minY, maxY };
}

function geometrySignature(rec: CorridorRecorder, includeLineWidth = false): string {
  const fmt = (n: number): string => (Object.is(n, -0) ? '0.000' : n.toFixed(3));
  return JSON.stringify({
    ops: rec.opNames,
    pts: rec.samples.map((p) =>
      includeLineWidth ? `${fmt(p.x)},${fmt(p.y)},${fmt(p.pad)}` : `${fmt(p.x)},${fmt(p.y)}`,
    ),
    rot: rec.rotations.map((r) => fmt(r)),
    ...(includeLineWidth ? { lw: rec.lineWidths.map((w) => fmt(w)) } : {}),
  });
}

function makeProjectileEffect(
  element: 'earth' | 'fire',
  overrides: Partial<ElementalEffectView> = {},
): ElementalEffectView {
  const durationMs = overrides.durationMs ?? 185;
  return {
    ageMs: durationMs * 0.25,
    durationMs,
    x: BATTLE_STAGE_SLOTS.foeBackSlots[1].x,
    y: BATTLE_STAGE_SLOTS.foeBackSlots[1].y,
    sourceX: BATTLE_STAGE_SLOTS.allyBackSlots[0].x,
    sourceY: BATTLE_STAGE_SLOTS.allyBackSlots[0].y,
    color: ELEMENT_COLORS[element],
    secondaryColor: PALETTE.amberBright,
    angle: 0,
    scale: 1.28,
    seedPhase: 0.4,
    isHeavy: true,
    element,
    skillTier: 'ultimate',
    isDetonate: true,
    isBackRow: true,
    suppressCoreFlare: false,
    arcCurvature: 0,
    ...overrides,
  };
}

describe('[R40-2][P1] & [R40-3][P2] Earth & Fire drawElementProjectile back-row [J]/[K] HUD corridor clamp', () => {
  const optsNorm = getElementalDrawOptions(false, false);
  const optsStim = getElementalDrawOptions(false, true);
  const optsRm = getElementalDrawOptions(true, false);
  const optsBoth = getElementalDrawOptions(true, true);

  const BACK_CORRIDOR_TRAJECTORIES = [
    {
      label: 'allyBack0->foeBack1',
      src: BATTLE_STAGE_SLOTS.allyBackSlots[0],
      dst: BATTLE_STAGE_SLOTS.foeBackSlots[1],
      isBackRow: true,
    },
    {
      label: 'allyBack0->foeBack0',
      src: BATTLE_STAGE_SLOTS.allyBackSlots[0],
      dst: BATTLE_STAGE_SLOTS.foeBackSlots[0],
      isBackRow: true,
    },
    {
      label: 'allyBack1->foeBack1',
      src: BATTLE_STAGE_SLOTS.allyBackSlots[1],
      dst: BATTLE_STAGE_SLOTS.foeBackSlots[1],
      isBackRow: true,
    },
    {
      label: 'allyBack1->foeBack0',
      src: BATTLE_STAGE_SLOTS.allyBackSlots[1],
      dst: BATTLE_STAGE_SLOTS.foeBackSlots[0],
      isBackRow: true,
    },
    {
      label: 'allyFront->foeBack1',
      src: BATTLE_STAGE_SLOTS.allyFront,
      dst: BATTLE_STAGE_SLOTS.foeBackSlots[1],
      isBackRow: true,
    },
    {
      label: 'allyFront->foeBack0',
      src: BATTLE_STAGE_SLOTS.allyFront,
      dst: BATTLE_STAGE_SLOTS.foeBackSlots[0],
      isBackRow: true,
    },
    {
      label: 'foeBack1->allyFront',
      src: BATTLE_STAGE_SLOTS.foeBackSlots[1],
      dst: BATTLE_STAGE_SLOTS.allyFront,
      isBackRow: false,
    },
    {
      label: 'foeBack0->allyFront',
      src: BATTLE_STAGE_SLOTS.foeBackSlots[0],
      dst: BATTLE_STAGE_SLOTS.allyFront,
      isBackRow: false,
    },
    {
      label: 'foeBack1_y336->allyFront',
      src: { x: 1156, y: 336 },
      dst: BATTLE_STAGE_SLOTS.allyFront,
      isBackRow: false,
    },
    {
      label: 'foeBack1->allyBack0',
      src: BATTLE_STAGE_SLOTS.foeBackSlots[1],
      dst: BATTLE_STAGE_SLOTS.allyBackSlots[0],
      isBackRow: true,
    },
    {
      label: 'foeBack1->allyBack1',
      src: BATTLE_STAGE_SLOTS.foeBackSlots[1],
      dst: BATTLE_STAGE_SLOTS.allyBackSlots[1],
      isBackRow: true,
    },
    {
      label: 'foeBack0->allyBack0',
      src: BATTLE_STAGE_SLOTS.foeBackSlots[0],
      dst: BATTLE_STAGE_SLOTS.allyBackSlots[0],
      isBackRow: true,
    },
    {
      label: 'foeBack0->allyBack1',
      src: BATTLE_STAGE_SLOTS.foeBackSlots[0],
      dst: BATTLE_STAGE_SLOTS.allyBackSlots[1],
      isBackRow: true,
    },
  ] as const;

  const TIERS: readonly SkillVisualTier[] = ['light', 'heavy', 'ultimate'];
  const T_SAMPLES = [0, 0.05, 0.15, 0.35, 0.55, 0.75, 0.78, 0.95] as const;
  const CURVATURES = [0, -46, 46, -34, 34] as const;

  it.each([
    {
      label: 'earth_allyBack0->foeBack1_straight',
      overrides: {
        ageMs: 60,
        durationMs: 200,
        sourceX: BATTLE_STAGE_SLOTS.allyBackSlots[0].x,
        sourceY: BATTLE_STAGE_SLOTS.allyBackSlots[0].y,
        x: BATTLE_STAGE_SLOTS.foeBackSlots[1].x,
        y: BATTLE_STAGE_SLOTS.foeBackSlots[1].y,
        isBackRow: true,
        scale: 1.28,
        skillTier: 'ultimate' as const,
        isHeavy: true,
        isDetonate: true,
        arcCurvature: 0,
      },
    },
    {
      label: 'earth_allyBack0->foeBack1_curvNeg46',
      overrides: {
        ageMs: 60,
        durationMs: 200,
        sourceX: BATTLE_STAGE_SLOTS.allyBackSlots[0].x,
        sourceY: BATTLE_STAGE_SLOTS.allyBackSlots[0].y,
        x: BATTLE_STAGE_SLOTS.foeBackSlots[1].x,
        y: BATTLE_STAGE_SLOTS.foeBackSlots[1].y,
        isBackRow: true,
        scale: 1.28,
        skillTier: 'ultimate' as const,
        isHeavy: true,
        isDetonate: true,
        arcCurvature: -46,
      },
    },
    {
      label: 'earth_foeBack1->allyFront_curvPos46_nonBackRowFlag',
      overrides: {
        ageMs: 60,
        durationMs: 200,
        sourceX: BATTLE_STAGE_SLOTS.foeBackSlots[1].x,
        sourceY: BATTLE_STAGE_SLOTS.foeBackSlots[1].y,
        x: BATTLE_STAGE_SLOTS.allyFront.x,
        y: BATTLE_STAGE_SLOTS.allyFront.y,
        isBackRow: false,
        scale: 1.28,
        skillTier: 'ultimate' as const,
        isHeavy: true,
        isDetonate: true,
        arcCurvature: 46,
      },
    },
  ] as const)(
    '[R40-2] fixes audited Earth monolith [J]/[K] breach: $label',
    (reg) => {
      const rec = createCorridorRecorder(false);
      drawElementProjectile(rec.ctx, makeProjectileEffect('earth', reg.overrides), optsNorm);
      assertClean(rec, reg.label);
      if (reg.overrides.arcCurvature === 0) {
        expect(rec.curves(), `${reg.label}: 0 curves on straight Earth`).toBe(0);
      }
      expect(rec.paints.filter((p) => isHexStyle(p.style, WARM_IVORY_GLOW))).toHaveLength(0);
      expect(rec.fills.length, `${reg.label}: exact 2 fills per monolith (5*2=10)`).toBe(10);

      // Check full corridor footprint (x >= 886) AND HUD pill zone (x >= 890)
      for (const xGate of [886, 890] as const) {
        const band = rec.samples.filter((sp) => sp.x + sp.pad >= xGate && sp.x - sp.pad <= 1280);
        expect(band.length, `${reg.label}: samples enter x>=${xGate}`).toBeGreaterThan(0);
        const b = paintedBounds(rec, (sp) => sp.x + sp.pad >= xGate && sp.x - sp.pad <= 1280);
        expect(
          b.minY,
          `${reg.label} (x>=${xGate}): minY=${b.minY.toFixed(2)} must clear [J]/[K] pill (y>288)`,
        ).toBeGreaterThan(288);
        expect(
          b.maxY,
          `${reg.label} (x>=${xGate}): maxY=${b.maxY.toFixed(2)} must clear bottom back-row HUD (y<384)`,
        ).toBeLessThan(384);
      }
    },
  );

  it('[R40-3] fixes the Fire minHeadroom=3 cliff breach at (892, 293) -> (1020, 334) across both isBackRow flags, straight & curved, and full/minimal mocks', () => {
    for (const isBackRow of [false, true] as const) {
      for (const arcCurvature of [0, -46, 46] as const) {
        for (const minimal of [false, true] as const) {
          const eff = makeProjectileEffect('fire', {
            ageMs: 30,
            durationMs: 200,
            sourceX: 892,
            sourceY: 293,
            x: 1020,
            y: 334,
            isBackRow,
            scale: 1.28,
            skillTier: 'ultimate',
            isHeavy: true,
            isDetonate: true,
            arcCurvature,
          });
          const rec = createCorridorRecorder(minimal);
          drawElementProjectile(rec.ctx, eff, optsNorm);
          const label = `fire cliff_892_293->1020_334 back=${String(isBackRow)} curv=${arcCurvature} min=${minimal}`;
          assertClean(rec, label);
          const corridorSamples = rec.samples.filter((sp) => sp.x + sp.pad >= 890);
          expect(corridorSamples.length, `${label}: must sample x>=890`).toBeGreaterThan(0);
          const b = paintedBounds(rec, (sp) => sp.x + sp.pad >= 890);
          expect(
            b.minY,
            `${label}: minY=${b.minY.toFixed(2)} must clear [J]/[K] pill (y>288)`,
          ).toBeGreaterThan(288);
          expect(
            b.maxY,
            `${label}: maxY=${b.maxY.toFixed(2)} must clear bottom back-row HUD (y<384)`,
          ).toBeLessThan(384);
        }
      }
    }
  });

  it.each(['earth', 'fire'] as const)(
    'keeps EVERY %s projectile vertex (including lineWidth/2, pillars, spurs, and flame licks) strictly inside y in (288, 384) over x in [890, 1280] across all 13 canonical back-row pairs, tiers, t, curvatures, and full/minimal mocks',
    (element) => {
      const durationMs = 200;
      let checkedCorridorCases = 0;

      for (const tr of BACK_CORRIDOR_TRAJECTORIES) {
        for (const skillTier of TIERS) {
          for (const t of T_SAMPLES) {
            for (const arcCurvature of CURVATURES) {
              for (const minimal of [false, true] as const) {
                const eff = makeProjectileEffect(element, {
                  ageMs: durationMs * t,
                  durationMs,
                  sourceX: tr.src.x,
                  sourceY: tr.src.y,
                  x: tr.dst.x,
                  y: tr.dst.y,
                  isBackRow: tr.isBackRow,
                  scale: 1.28,
                  skillTier,
                  isHeavy: skillTier !== 'light',
                  isDetonate: skillTier === 'ultimate',
                  arcCurvature,
                });

                const rec = createCorridorRecorder(minimal);
                drawElementProjectile(rec.ctx, eff, optsNorm);
                const label = `${element} ${tr.label} tier=${skillTier} t=${t} curv=${arcCurvature} min=${minimal}`;
                assertClean(rec, label);
                if (t <= 0.78) {
                  expect(rec.paints.length, `${label}: must draw while alpha > 0.01`).toBeGreaterThan(0);
                }
                if (element === 'earth' && arcCurvature === 0) {
                  expect(rec.curves(), `${label}: 0 curves on straight Earth`).toBe(0);
                }

                const corridorSamples = rec.samples.filter(
                  (sp) => sp.x + sp.pad >= 890 && sp.x - sp.pad <= 1280,
                );
                if (corridorSamples.length > 0) {
                  checkedCorridorCases += 1;
                  const b = paintedBounds(
                    rec,
                    (sp) => sp.x + sp.pad >= 890 && sp.x - sp.pad <= 1280,
                  );
                  expect(
                    b.minY,
                    `${label}: minY=${b.minY.toFixed(2)} over x in [890,1280] clips [J]/[K] pill (y<=288)`,
                  ).toBeGreaterThan(288);
                  expect(
                    b.maxY,
                    `${label}: maxY=${b.maxY.toFixed(2)} over x in [890,1280] clips bottom back-row HUD (y>=384)`,
                  ).toBeLessThan(384);
                }
              }
            }
          }
        }
      }

      expect(checkedCorridorCases, `${element}: must exercise back-row corridor cases`).toBeGreaterThanOrEqual(1700);
    },
  );

  it('clears ally back-row [3] badge (y in (270, 370) over x <= 320), tight-boundary cliffs, vertical dx===0, and extreme scale=3.0 for both Earth & Fire while leaving front-to-front & off-corridor Fire untouched', () => {
    const durationMs = 200;

    for (const element of ['earth', 'fire'] as const) {
      // 1. Ally back[1] <-> foeFront: clear y in (270, 370) over x <= 320
      const allyPairs = [
        {
          label: 'allyBack1->foeFront',
          src: BATTLE_STAGE_SLOTS.allyBackSlots[1],
          dst: BATTLE_STAGE_SLOTS.foeFront,
          isBackRow: false,
          tSamples: [0.05, 0.15] as const,
        },
        {
          label: 'foeFront->allyBack1',
          src: BATTLE_STAGE_SLOTS.foeFront,
          dst: BATTLE_STAGE_SLOTS.allyBackSlots[1],
          isBackRow: true,
          tSamples: [0.35, 0.65, 0.75] as const,
        },
      ] as const;

      for (const pair of allyPairs) {
        for (const arcCurvature of [0, -46, 46] as const) {
          for (const t of pair.tSamples) {
            const eff = makeProjectileEffect(element, {
              ageMs: durationMs * t,
              durationMs,
              sourceX: pair.src.x,
              sourceY: pair.src.y,
              x: pair.dst.x,
              y: pair.dst.y,
              isBackRow: pair.isBackRow,
              scale: 1.28,
              skillTier: 'ultimate',
              isHeavy: true,
              isDetonate: true,
              arcCurvature,
            });
            const rec = createCorridorRecorder(false);
            drawElementProjectile(rec.ctx, eff, optsNorm);
            const label = `${element} ${pair.label} t=${t} curv=${arcCurvature}`;
            assertClean(rec, label);
            const allySamples = rec.samples.filter((sp) => sp.x - sp.pad <= 320);
            expect(allySamples.length, `${label}: must sample ally back-row x<=320`).toBeGreaterThan(0);
            const b = paintedBounds(rec, (sp) => sp.x - sp.pad <= 320);
            expect(b.minY, `${label}: clears y=270`).toBeGreaterThan(270);
            expect(b.maxY, `${label}: clears [3] badge y=370`).toBeLessThan(370);
          }
        }
      }

      // 2. Tight-boundary, [886, 900) non-backRow flag, and cliff stress cases
      const tightCases = [
        {
          label: 'cliff_886_291.5->1156_334',
          src: { x: 886, y: 291.5 },
          dst: { x: 1156, y: 334 },
          isBackRow: false,
          tSamples: [0.15, 0.35, 0.55] as const,
        },
        {
          label: 'cliff_196_180->1156_334',
          src: { x: 196, y: 180 },
          dst: { x: 1156, y: 334 },
          isBackRow: true,
          tSamples: [0.15, 0.35, 0.55] as const,
        },
        {
          label: 'cliff_966_334->1156_381',
          src: { x: 966, y: 334 },
          dst: { x: 1156, y: 381 },
          isBackRow: true,
          tSamples: [0.15, 0.35, 0.55] as const,
        },
        {
          label: 'tight_top_0.5_886_290.5->1156_334',
          src: { x: 886, y: 290.5 },
          dst: { x: 1156, y: 334 },
          isBackRow: false,
          tSamples: [0.15, 0.35, 0.55] as const,
        },
        {
          label: 'tight_bottom_0.5_966_334->1156_381.5',
          src: { x: 966, y: 334 },
          dst: { x: 1156, y: 381.5 },
          isBackRow: true,
          tSamples: [0.15, 0.35, 0.55] as const,
        },
        {
          label: 'band_898_291.5->430_312_nonBackRowFlag',
          src: { x: 898, y: 291.5 },
          dst: BATTLE_STAGE_SLOTS.allyFront,
          isBackRow: false,
          tSamples: [0.05] as const,
        },
        {
          label: 'band_892_291.5->1020_334_nonBackRowFlag',
          src: { x: 892, y: 291.5 },
          dst: { x: 1020, y: 334 },
          isBackRow: false,
          tSamples: [0.15, 0.35] as const,
        },
        {
          label: 'band_430_312->898_291.5_nonBackRowFlag',
          src: BATTLE_STAGE_SLOTS.allyFront,
          dst: { x: 898, y: 291.5 },
          isBackRow: false,
          tSamples: [0.75] as const,
        },
      ] as const;

      for (const tc of tightCases) {
        for (const arcCurvature of [0, -46, 46] as const) {
          for (const t of tc.tSamples) {
            for (const minimal of [false, true] as const) {
              const eff = makeProjectileEffect(element, {
                ageMs: durationMs * t,
                durationMs,
                sourceX: tc.src.x,
                sourceY: tc.src.y,
                x: tc.dst.x,
                y: tc.dst.y,
                isBackRow: tc.isBackRow,
                scale: 3.0,
                skillTier: 'ultimate',
                isHeavy: true,
                isDetonate: true,
                arcCurvature,
              });
              const rec = createCorridorRecorder(minimal);
              drawElementProjectile(rec.ctx, eff, optsNorm);
              const label = `${element} ${tc.label} t=${t} curv=${arcCurvature} min=${minimal}`;
              assertClean(rec, label);
              const corridorSamples = rec.samples.filter(
                (sp) => sp.x + sp.pad >= 890 && sp.x - sp.pad <= 1280,
              );
              expect(corridorSamples.length, `${label}: must sample corridor`).toBeGreaterThan(0);
              const b = paintedBounds(
                rec,
                (sp) => sp.x + sp.pad >= 890 && sp.x - sp.pad <= 1280,
              );
              expect(b.minY, `${label}: minY=${b.minY.toFixed(2)} clears y=288`).toBeGreaterThan(288);
              expect(b.maxY, `${label}: maxY=${b.maxY.toFixed(2)} clears y=384`).toBeLessThan(384);
            }
          }
        }
      }

      // 3. Horizontal tight-boundary sweep across minHeadroom in [0.5, 10] (both directions, scale=3.0)
      for (const yLine of [290.5, 291.5, 293.0, 295.0, 300.0, 381.0, 381.5] as const) {
        for (const reverse of [false, true] as const) {
          for (const arcCurvature of [0, -46, 46] as const) {
            for (const minimal of [false, true] as const) {
              const eff = makeProjectileEffect(element, {
                ageMs: 45,
                durationMs: 200,
                sourceX: reverse ? 1156 : 886,
                sourceY: yLine,
                x: reverse ? 886 : 1156,
                y: yLine,
                isBackRow: false,
                scale: 3.0,
                skillTier: 'ultimate',
                isHeavy: true,
                isDetonate: true,
                arcCurvature,
              });
              const rec = createCorridorRecorder(minimal);
              drawElementProjectile(rec.ctx, eff, optsNorm);
              const label = `${element} horiz y=${yLine} rev=${reverse} curv=${arcCurvature} min=${minimal}`;
              assertClean(rec, label);
              const corridorSamples = rec.samples.filter(
                (sp) => sp.x + sp.pad >= 890 && sp.x - sp.pad <= 1280,
              );
              expect(corridorSamples.length, `${label}: must sample corridor`).toBeGreaterThan(0);
              const b = paintedBounds(
                rec,
                (sp) => sp.x + sp.pad >= 890 && sp.x - sp.pad <= 1280,
              );
              expect(b.minY, `${label}: clears y=288`).toBeGreaterThan(288);
              expect(b.maxY, `${label}: clears y=384`).toBeLessThan(384);
            }
          }
        }
      }

      // 4. Vertical dx === 0 (sourceX === x === 966 >= 886) both downward & upward
      for (const dir of [
        { label: 'down', sy: 291.5, ey: 334 },
        { label: 'up', sy: 334, ey: 291.5 },
      ] as const) {
        const vertEff = makeProjectileEffect(element, {
          ageMs: 45,
          durationMs: 200,
          sourceX: 966,
          sourceY: dir.sy,
          x: 966,
          y: dir.ey,
          isBackRow: false,
          scale: 3.0,
          skillTier: 'ultimate',
          isHeavy: true,
          isDetonate: true,
          arcCurvature: 0,
        });
        const vertRec = createCorridorRecorder(false);
        expect(() => drawElementProjectile(vertRec.ctx, vertEff, optsNorm)).not.toThrow();
        assertClean(vertRec, `${element} vertical_${dir.label}`);
        expect(vertRec.samples.length).toBeGreaterThan(0);
        const vb = paintedBounds(vertRec);
        expect(vb.minY, `${element} vertical_${dir.label} clears y=288`).toBeGreaterThan(288);
        expect(vb.maxY, `${element} vertical_${dir.label} clears y=384`).toBeLessThan(384);
      }

      // 5. Front-to-front (allyFront <-> foeFront) retains full dramatic amplitude while clearing front HUD (219, 382)
      for (const pair of [
        { label: 'allyFront->foeFront', src: BATTLE_STAGE_SLOTS.allyFront, dst: BATTLE_STAGE_SLOTS.foeFront },
        { label: 'foeFront->allyFront', src: BATTLE_STAGE_SLOTS.foeFront, dst: BATTLE_STAGE_SLOTS.allyFront },
      ] as const) {
        const frontEff = makeProjectileEffect(element, {
          ageMs: 30,
          durationMs: 185,
          sourceX: pair.src.x,
          sourceY: pair.src.y,
          x: pair.dst.x,
          y: pair.dst.y,
          isBackRow: false,
          scale: 1.28,
          skillTier: 'ultimate',
          isHeavy: true,
          isDetonate: true,
          arcCurvature: 0,
        });
        const frontRec = createCorridorRecorder(false);
        drawElementProjectile(frontRec.ctx, frontEff, optsNorm);
        assertClean(frontRec, `${element} ${pair.label}`);
        const fb = paintedBounds(frontRec);
        expect(fb.minY, `${element} ${pair.label} clears front plate y=219`).toBeGreaterThan(219);
        expect(fb.maxY, `${element} ${pair.label} clears front lock y=382`).toBeLessThan(382);
        if (element === 'earth') {
          // Front-row Earth keeps full maxPillarH=68 reach above ground y=340 (peak < 280, i.e. > 60px monolith rise)
          expect(340 - fb.minY, `earth ${pair.label} preserves full 68px front monolith height`).toBeGreaterThan(56);
        } else {
          // Front-row Fire keeps full >42px plume lick span from centerline y=312
          expect(Math.max(312 - fb.minY, fb.maxY - 312), `fire ${pair.label} preserves full front plume`).toBeGreaterThan(42);
        }
      }
    }

    // 6. Off-corridor Fire & Earth trajectories strictly above y=288 or below y=384 remain unclamped
    for (const offY of [180, 440] as const) {
      const offFire = makeProjectileEffect('fire', {
        ageMs: 30,
        durationMs: 185,
        sourceX: 900,
        sourceY: offY,
        x: 1156,
        y: offY,
        isBackRow: true,
        scale: 1.28,
        skillTier: 'ultimate',
        isHeavy: true,
        isDetonate: true,
        arcCurvature: 0,
      });
      const offFireRec = createCorridorRecorder(false);
      drawElementProjectile(offFireRec.ctx, offFire, optsNorm);
      assertClean(offFireRec, `fire off-corridor y=${offY}`);
      const ob = paintedBounds(offFireRec);
      expect(
        Math.max(offY - ob.minY, ob.maxY - offY),
        `fire off-corridor y=${offY} preserves full back-row plume (>24px)`,
      ).toBeGreaterThan(24);

      // [P1-2] Earth off-corridor horizontal trajectories must stay anchored at ground (offY + 22) with zero teleport
      for (const arcCurvature of [0, -46, 46] as const) {
        const offEarth = makeProjectileEffect('earth', {
          ageMs: 45,
          durationMs: 200,
          sourceX: 900,
          sourceY: offY,
          x: 1156,
          y: offY,
          isBackRow: true,
          scale: 1.28,
          skillTier: 'ultimate',
          isHeavy: true,
          isDetonate: true,
          arcCurvature,
        });
        const offEarthRec = createCorridorRecorder(false);
        drawElementProjectile(offEarthRec.ctx, offEarth, optsNorm);
        assertClean(offEarthRec, `earth off-corridor y=${offY} curv=${arcCurvature}`);
        const eb = paintedBounds(offEarthRec);
        if (offY === 180) {
          // Ground is y = 202; must NOT be dragged downward into [295, 379.6]
          expect(eb.maxY, `earth off-corridor y=180 curv=${arcCurvature}: no +93px teleport into corridor`).toBeLessThan(245);
          expect(eb.minY, `earth off-corridor y=180 curv=${arcCurvature}: pillars rise above ground y=202`).toBeLessThan(180);
        } else {
          // Ground is y = 462; must NOT be dragged upward into [295, 379.6]
          expect(eb.minY, `earth off-corridor y=440 curv=${arcCurvature}: no -82px teleport into corridor`).toBeGreaterThan(400);
          expect(eb.maxY, `earth off-corridor y=440 curv=${arcCurvature}: grounded around y=462`).toBeGreaterThan(455);
        }
      }
    }
  });

  it('[R40-2 v2][P1-1] prevents curved Earth P1/midpoint corridor overshoots (downward +46 & symmetric upward -46) across full & minimal mocks', () => {
    const durationMs = 200;
    const p1Cases = [
      {
        label: 'allyFront->(966,381)_curvPos46',
        src: BATTLE_STAGE_SLOTS.allyFront,
        dst: { x: 966, y: 381 },
        arcCurvature: 46,
        tSamples: [0, 0.15, 0.35, 0.55, 0.75] as const,
      },
      {
        label: 'allyFront->(966,381)_straight',
        src: BATTLE_STAGE_SLOTS.allyFront,
        dst: { x: 966, y: 381 },
        arcCurvature: 0,
        tSamples: [0, 0.15, 0.35, 0.55, 0.75] as const,
      },
      {
        label: '(966,381)->allyFront_curvNeg46_reverse',
        src: { x: 966, y: 381 },
        dst: BATTLE_STAGE_SLOTS.allyFront,
        arcCurvature: -46,
        tSamples: [0, 0.15, 0.35, 0.55, 0.75] as const,
      },
      {
        label: 'allyFront->(966,278)_curvNeg46_upwardSym',
        src: BATTLE_STAGE_SLOTS.allyFront,
        dst: { x: 966, y: 278 },
        arcCurvature: -46,
        tSamples: [0, 0.15, 0.35, 0.55, 0.75] as const,
      },
      {
        label: '(430,278)->(966,278)_curvNeg46_upwardBand',
        src: { x: 430, y: 278 },
        dst: { x: 966, y: 278 },
        arcCurvature: -46,
        tSamples: [0, 0.15, 0.35, 0.55, 0.75] as const,
      },
      {
        label: '(430,375)->(966,375)_curvPos46_lowerBand',
        src: { x: 430, y: 375 },
        dst: { x: 966, y: 375 },
        arcCurvature: 46,
        tSamples: [0, 0.15, 0.35, 0.55, 0.75] as const,
      },
      {
        label: '(870,200)->(886,320)_curvNeg46_steepBoundary',
        src: { x: 870, y: 200 },
        dst: { x: 886, y: 320 },
        arcCurvature: -46,
        tSamples: [0, 0.15, 0.35, 0.55, 0.75] as const,
      },
    ] as const;

    for (const c of p1Cases) {
      for (const t of c.tSamples) {
        for (const minimal of [false, true] as const) {
          const eff = makeProjectileEffect('earth', {
            ageMs: durationMs * t,
            durationMs,
            sourceX: c.src.x,
            sourceY: c.src.y,
            x: c.dst.x,
            y: c.dst.y,
            isBackRow: true,
            scale: 1.28,
            skillTier: 'ultimate',
            isHeavy: true,
            isDetonate: true,
            arcCurvature: c.arcCurvature,
          });
          const rec = createCorridorRecorder(minimal);
          drawElementProjectile(rec.ctx, eff, optsNorm);
          const label = `earth P1-1 ${c.label} t=${t} min=${minimal}`;
          assertClean(rec, label);
          const band = rec.samples.filter((sp) => sp.x + sp.pad >= 886 && sp.x - sp.pad <= 1280);
          if (band.length > 0) {
            const b = paintedBounds(rec, (sp) => sp.x + sp.pad >= 886 && sp.x - sp.pad <= 1280);
            expect(
              b.minY,
              `${label}: minY=${b.minY.toFixed(2)} over x>=886 must clear y=288`,
            ).toBeGreaterThan(288);
            expect(
              b.maxY,
              `${label}: maxY=${b.maxY.toFixed(2)} over x>=886 must clear y=384`,
            ).toBeLessThan(384);
          }
        }
      }
    }
  });

  it('[R40-2 v2][P1-2] prevents cross-boundary off-corridor Earth (430,222)->(1156,222) from slicing diagonally through [J] pill y in [256, 288]', () => {
    const durationMs = 200;
    for (const t of [0.15, 0.35, 0.55, 0.75] as const) {
      for (const minimal of [false, true] as const) {
        const eff = makeProjectileEffect('earth', {
          ageMs: durationMs * t,
          durationMs,
          sourceX: 430,
          sourceY: 222,
          x: 1156,
          y: 222,
          isBackRow: true,
          scale: 1.28,
          skillTier: 'ultimate',
          isHeavy: true,
          isDetonate: true,
          arcCurvature: 0,
        });
        const rec = createCorridorRecorder(minimal);
        drawElementProjectile(rec.ctx, eff, optsNorm);
        const label = `earth P1-2 (430,222)->(1156,222) t=${t} min=${minimal}`;
        assertClean(rec, label);
        const rightZone = rec.samples.filter((sp) => sp.x + sp.pad >= 886);
        expect(rightZone.length, `${label}: must enter x>=886`).toBeGreaterThan(0);
        const b = paintedBounds(rec, (sp) => sp.x + sp.pad >= 886);
        expect(
          b.maxY,
          `${label}: maxY=${b.maxY.toFixed(2)} over x>=886 must remain above [J] pill (y<256)`,
        ).toBeLessThan(256);
      }
    }
  });

  it('[R40-2 v2][P1-3] prevents straight Earth zigzag miter spikes from breaching (288, 384) on short segments (dx=40/80) at lower & upper corridor edges', () => {
    const durationMs = 200;
    const miterCases = [
      { label: 'lower_dx40_(966,358)->(1006,358)', src: { x: 966, y: 358 }, dst: { x: 1006, y: 358 } },
      { label: 'lower_dx80_(966,358)->(1046,358)', src: { x: 966, y: 358 }, dst: { x: 1046, y: 358 } },
      { label: 'upper_dx40_(966,275)->(1006,275)', src: { x: 966, y: 275 }, dst: { x: 1006, y: 275 } },
      { label: 'upper_dx80_(966,275)->(1046,275)', src: { x: 966, y: 275 }, dst: { x: 1046, y: 275 } },
    ] as const;

    for (const c of miterCases) {
      for (const t of [0, 0.25, 0.55] as const) {
        const eff = makeProjectileEffect('earth', {
          ageMs: durationMs * t,
          durationMs,
          sourceX: c.src.x,
          sourceY: c.src.y,
          x: c.dst.x,
          y: c.dst.y,
          isBackRow: true,
          scale: 1.28,
          skillTier: 'ultimate',
          isHeavy: true,
          isDetonate: true,
          arcCurvature: 0,
        });
        const rec = createCorridorRecorder(false);
        drawElementProjectile(rec.ctx, eff, optsNorm);
        const label = `earth P1-3 ${c.label} t=${t}`;
        assertClean(rec, label);
        const band = rec.samples.filter((sp) => sp.x + sp.pad >= 886);
        expect(band.length, `${label}: must sample corridor`).toBeGreaterThan(0);
        const b = paintedBounds(rec, (sp) => sp.x + sp.pad >= 886);
        expect(
          b.minY,
          `${label}: minY=${b.minY.toFixed(2)} including miter joins must clear y=288`,
        ).toBeGreaterThan(288);
        expect(
          b.maxY,
          `${label}: maxY=${b.maxY.toFixed(2)} including miter joins must clear y=384`,
        ).toBeLessThan(384);
      }
    }
  });

  it('[R40-3 v2][P2-1] guards Fire |dx|<=1 grazing shot (886.2,334)->(885.5,260) across t, curvature, and full/minimal mocks', () => {
    const durationMs = 200;
    for (const t of [0, 0.15, 0.35, 0.55, 0.75] as const) {
      for (const arcCurvature of [0, -46, 46] as const) {
        for (const minimal of [false, true] as const) {
          const eff = makeProjectileEffect('fire', {
            ageMs: durationMs * t,
            durationMs,
            sourceX: 886.2,
            sourceY: 334,
            x: 885.5,
            y: 260,
            isBackRow: false,
            scale: 1.28,
            skillTier: 'ultimate',
            isHeavy: true,
            isDetonate: true,
            arcCurvature,
          });
          const rec = createCorridorRecorder(minimal);
          drawElementProjectile(rec.ctx, eff, optsNorm);
          const label = `fire P2-1 graze t=${t} curv=${arcCurvature} min=${minimal}`;
          assertClean(rec, label);
          const pillSamples = rec.samples.filter((sp) => sp.x + sp.pad >= 890);
          if (pillSamples.length > 0) {
            const b = paintedBounds(rec, (sp) => sp.x + sp.pad >= 890);
            expect(b.minY, `${label}: clears y=288 over x>=890`).toBeGreaterThan(288);
            expect(b.maxY, `${label}: clears y=384 over x>=890`).toBeLessThan(384);
          }
        }
      }
    }
  });

  it('[R40-3 v2][P2-2] guards steep diagonal Fire boundary entry (800,203.14)->(900,346), reverse, and lower mirror over x>=892', () => {
    const durationMs = 200;
    const steepCases = [
      { label: 'steep_down_(800,203.14)->(900,346)', src: { x: 800, y: 203.14 }, dst: { x: 900, y: 346 } },
      { label: 'steep_rev_(900,346)->(800,203.14)', src: { x: 900, y: 346 }, dst: { x: 800, y: 203.14 } },
      { label: 'steep_up_(800,468.86)->(900,326)', src: { x: 800, y: 468.86 }, dst: { x: 900, y: 326 } },
      { label: 'steep_extreme_(850,147)->(900,346)', src: { x: 850, y: 147 }, dst: { x: 900, y: 346 } },
    ] as const;

    for (const sc of steepCases) {
      for (const t of [0, 0.15, 0.35, 0.55, 0.75] as const) {
        for (const arcCurvature of [0, -46, 46] as const) {
          for (const seedPhase of [0.4, Math.PI * 0.5, -Math.PI * 0.5] as const) {
            for (const minimal of [false, true] as const) {
              const eff = makeProjectileEffect('fire', {
                ageMs: durationMs * t,
                durationMs,
                sourceX: sc.src.x,
                sourceY: sc.src.y,
                x: sc.dst.x,
                y: sc.dst.y,
                isBackRow: true,
                scale: 1.28,
                seedPhase,
                skillTier: 'ultimate',
                isHeavy: true,
                isDetonate: true,
                arcCurvature,
              });
              const rec = createCorridorRecorder(minimal);
              drawElementProjectile(rec.ctx, eff, optsNorm);
              const label = `fire P2-2 ${sc.label} t=${t} curv=${arcCurvature} phase=${seedPhase.toFixed(2)} min=${minimal}`;
              assertClean(rec, label);
              for (const xGate of [890, 892] as const) {
                const band = rec.samples.filter((sp) => sp.x + sp.pad >= xGate);
                if (band.length > 0) {
                  const b = paintedBounds(rec, (sp) => sp.x + sp.pad >= xGate);
                  expect(
                    b.minY,
                    `${label} (x>=${xGate}): minY=${b.minY.toFixed(2)} must clear y=288`,
                  ).toBeGreaterThan(288);
                  expect(
                    b.maxY,
                    `${label} (x>=${xGate}): maxY=${b.maxY.toFixed(2)} must clear y=384`,
                  ).toBeLessThan(384);
                }
              }
            }
          }
        }
      }
    }
  });

  it('[R40-3 v2][P2-3] verifies explicit C^0 continuity, monotonicity over minHeadroom in {3.9..36}, and worst-case seedPhase extrema', () => {
    const durationMs = 200;
    const headrooms = [3.9, 4.0, 4.1, 8, 16, 24, 35, 36] as const;
    const halfSpans: number[] = [];
    for (const h of headrooms) {
      const yLine = 290 + h;
      const eff = makeProjectileEffect('fire', {
        ageMs: 0,
        durationMs,
        sourceX: 900,
        sourceY: yLine,
        x: 1156,
        y: yLine,
        isBackRow: true,
        scale: 1.28,
        seedPhase: Math.PI * 0.5,
        skillTier: 'ultimate',
        isHeavy: true,
        isDetonate: true,
        arcCurvature: 0,
      });
      const rec = createCorridorRecorder(false);
      drawElementProjectile(rec.ctx, eff, optsNorm);
      assertClean(rec, `fire P2-3 headroom=${h}`);
      const b = paintedBounds(rec);
      expect(b.minY, `fire P2-3 headroom=${h}: clears y=288`).toBeGreaterThan(288);
      expect(b.maxY, `fire P2-3 headroom=${h}: clears y=384`).toBeLessThan(384);
      halfSpans.push(Math.max(yLine - b.minY, b.maxY - yLine));
    }
    for (let i = 1; i < halfSpans.length; i += 1) {
      expect(
        halfSpans[i]!,
        `fire P2-3 monotonic span at headroom ${headrooms[i - 1]} -> ${headrooms[i]}`,
      ).toBeGreaterThanOrEqual(halfSpans[i - 1]! - 1e-4);
    }
    // No cliff discontinuity across 3.9 -> 4.0 -> 4.1 or 35 -> 36
    expect(Math.abs(halfSpans[1]! - halfSpans[0]!), 'C^0 across 3.9 -> 4.0').toBeLessThan(0.25);
    expect(Math.abs(halfSpans[2]! - halfSpans[1]!), 'C^0 across 4.0 -> 4.1').toBeLessThan(0.25);
    expect(Math.abs(halfSpans[7]! - halfSpans[6]!), 'C^0 across 35 -> 36').toBeLessThan(1.2);

    // [P2-3b] Worst-case seedPhase extrema forcing sin(...) = +/-1 for sway & every lick k=0..3
    for (const h of [0.5, 3.9, 4.0, 8, 24, 35, 36] as const) {
      for (const edge of ['top', 'bottom'] as const) {
        const yLine = edge === 'top' ? 290 + h : 382 - h;
        for (const t of [0, 0.25] as const) {
          const extremalPhases = [
            Math.PI * 0.5 - t * 8,
            -Math.PI * 0.5 - t * 8,
            Math.PI * 0.5 - t * 6,
            -Math.PI * 0.5 - t * 6,
            Math.PI * 0.5 - 2.1 - t * 6,
            -Math.PI * 0.5 - 2.1 - t * 6,
            Math.PI * 0.5 - 4.2 - t * 6,
            -Math.PI * 0.5 - 4.2 - t * 6,
            Math.PI * 0.5 - 6.3 - t * 6,
            -Math.PI * 0.5 - 6.3 - t * 6,
          ] as const;
          for (const seedPhase of extremalPhases) {
            const eff = makeProjectileEffect('fire', {
              ageMs: durationMs * t,
              durationMs,
              sourceX: 900,
              sourceY: yLine,
              x: 1156,
              y: yLine,
              isBackRow: true,
              scale: 3.0,
              seedPhase,
              skillTier: 'ultimate',
              isHeavy: true,
              isDetonate: true,
              arcCurvature: 0,
            });
            const rec = createCorridorRecorder(false);
            drawElementProjectile(rec.ctx, eff, optsNorm);
            const label = `fire P2-3b ${edge} h=${h} t=${t} phase=${seedPhase.toFixed(2)}`;
            assertClean(rec, label);
            const b = paintedBounds(rec);
            expect(b.minY, `${label}: clears y=288`).toBeGreaterThan(288);
            expect(b.maxY, `${label}: clears y=384`).toBeLessThan(384);
          }
        }
      }
    }
  });

  it('preserves Earth effectiveness/tier hierarchy, locked calm/accessibility parity, zero Map.set churn, non-finite guards, and BattleVfxDirector end-to-end clearance for Earth & Fire', () => {
    // 1. Earth strict effectiveness hierarchy: disadvantage < neutral < advantage on back-row corridor shot
    {
      const disRec = createCorridorRecorder(false);
      const neuRec = createCorridorRecorder(false);
      const advRec = createCorridorRecorder(false);
      const baseBackEarth = {
        ageMs: 45,
        durationMs: 185,
        sourceX: BATTLE_STAGE_SLOTS.allyBackSlots[0].x,
        sourceY: BATTLE_STAGE_SLOTS.allyBackSlots[0].y,
        x: BATTLE_STAGE_SLOTS.foeBackSlots[1].x,
        y: BATTLE_STAGE_SLOTS.foeBackSlots[1].y,
        isBackRow: true,
        skillTier: 'heavy' as const,
        isHeavy: true,
        isDetonate: false,
      };
      drawElementProjectile(
        disRec.ctx,
        makeProjectileEffect('earth', { ...baseBackEarth, isDisadvantage: true, scale: 0.9 }),
        optsNorm,
      );
      drawElementProjectile(
        neuRec.ctx,
        makeProjectileEffect('earth', { ...baseBackEarth, isDisadvantage: false, scale: 1.1 }),
        optsNorm,
      );
      drawElementProjectile(
        advRec.ctx,
        makeProjectileEffect('earth', {
          ...baseBackEarth,
          isDisadvantage: false,
          color: PALETTE.amberBright,
          scale: 1.1,
        }),
        optsNorm,
      );
      const peakAmber = (r: CorridorRecorder): number =>
        Math.max(0, ...r.strokes.filter((s) => isHexStyle(s.style, PALETTE.amberBright)).map((s) => s.effectiveAlpha));
      expect(peakAmber(disRec)).toBeLessThan(peakAmber(neuRec));
      expect(peakAmber(neuRec)).toBeLessThan(peakAmber(advRec));
    }

    // 2. Earth strict tier hierarchy: light < heavy < ultimate on back-row corridor shot
    {
      const drawCounts: number[] = [];
      const fillCounts: number[] = [];
      for (const skillTier of TIERS) {
        const rec = createCorridorRecorder(false);
        drawElementProjectile(
          rec.ctx,
          makeProjectileEffect('earth', {
            ageMs: 65,
            durationMs: 185,
            sourceX: BATTLE_STAGE_SLOTS.allyBackSlots[0].x,
            sourceY: BATTLE_STAGE_SLOTS.allyBackSlots[0].y,
            x: BATTLE_STAGE_SLOTS.foeBackSlots[1].x,
            y: BATTLE_STAGE_SLOTS.foeBackSlots[1].y,
            isBackRow: true,
            skillTier,
            isHeavy: skillTier !== 'light',
            isDetonate: skillTier === 'ultimate',
            scale: 1.0,
            arcCurvature: 0,
          }),
          optsNorm,
        );
        assertClean(rec, `earth back tier=${skillTier}`);
        expect(rec.curves()).toBe(0);
        drawCounts.push(rec.paints.length);
        fillCounts.push(rec.fills.length);
      }
      expect(drawCounts[0]!).toBeLessThan(drawCounts[1]!);
      expect(drawCounts[1]!).toBeLessThan(drawCounts[2]!);
      expect(fillCounts).toEqual([6, 8, 10]);
    }

    // 3. Locked calm & accessibility parity across Earth & Fire corridor trajectories
    const parityCases = [
      {
        label: 'earth_allyBack0_to_foeBack1_straight',
        eff: makeProjectileEffect('earth', {
          sourceX: BATTLE_STAGE_SLOTS.allyBackSlots[0].x,
          sourceY: BATTLE_STAGE_SLOTS.allyBackSlots[0].y,
          x: BATTLE_STAGE_SLOTS.foeBackSlots[1].x,
          y: BATTLE_STAGE_SLOTS.foeBackSlots[1].y,
          isBackRow: true,
          arcCurvature: 0,
        }),
      },
      {
        label: 'earth_foeBack1_to_allyFront_curved',
        eff: makeProjectileEffect('earth', {
          sourceX: BATTLE_STAGE_SLOTS.foeBackSlots[1].x,
          sourceY: BATTLE_STAGE_SLOTS.foeBackSlots[1].y,
          x: BATTLE_STAGE_SLOTS.allyFront.x,
          y: BATTLE_STAGE_SLOTS.allyFront.y,
          isBackRow: false,
          arcCurvature: 46,
        }),
      },
      {
        label: 'fire_cliff_892_293_to_1020_334_straight',
        eff: makeProjectileEffect('fire', {
          sourceX: 892,
          sourceY: 293,
          x: 1020,
          y: 334,
          isBackRow: false,
          arcCurvature: 0,
        }),
      },
      {
        label: 'fire_foeBack1_to_allyFront_curved',
        eff: makeProjectileEffect('fire', {
          sourceX: BATTLE_STAGE_SLOTS.foeBackSlots[1].x,
          sourceY: BATTLE_STAGE_SLOTS.foeBackSlots[1].y,
          x: BATTLE_STAGE_SLOTS.allyFront.x,
          y: BATTLE_STAGE_SLOTS.allyFront.y,
          isBackRow: false,
          arcCurvature: -46,
        }),
      },
    ] as const;

    for (const c of parityCases) {
      const fullRec = createCorridorRecorder(false);
      const steadyRec = createCorridorRecorder(false);
      const liveRec = createCorridorRecorder(false);
      const lateStimRec = createCorridorRecorder(false);
      const govRec = createCorridorRecorder(false);
      const rmRec = createCorridorRecorder(false);
      const bothRec = createCorridorRecorder(false);

      drawElementProjectile(fullRec.ctx, { ...c.eff, ageMs: c.eff.durationMs * 0.25, suppressCoreFlare: false }, optsNorm);
      drawElementProjectile(steadyRec.ctx, { ...c.eff, ageMs: c.eff.durationMs * 0.25, suppressCoreFlare: false }, optsStim);
      drawElementProjectile(liveRec.ctx, { ...c.eff, ageMs: c.eff.durationMs * 0.25, suppressCoreFlare: true }, optsStim);
      drawElementProjectile(lateStimRec.ctx, { ...c.eff, ageMs: c.eff.durationMs * 0.7, suppressCoreFlare: false }, optsStim);
      drawElementProjectile(govRec.ctx, { ...c.eff, ageMs: c.eff.durationMs * 0.25, suppressCoreFlare: true }, optsNorm);
      drawElementProjectile(rmRec.ctx, { ...c.eff, ageMs: c.eff.durationMs * 0.25, suppressCoreFlare: false }, optsRm);
      drawElementProjectile(bothRec.ctx, { ...c.eff, ageMs: c.eff.durationMs * 0.25, suppressCoreFlare: true }, optsBoth);

      for (const [tag, rec] of [
        ['full', fullRec],
        ['steady', steadyRec],
        ['live', liveRec],
        ['gov', govRec],
        ['rm', rmRec],
        ['both', bothRec],
      ] as const) {
        assertClean(rec, `${c.label}/${tag}`);
        const backSamples = rec.samples.filter((sp) => sp.x + sp.pad >= 890);
        expect(backSamples.length, `${c.label}/${tag}: samples back corridor`).toBeGreaterThan(0);
        const b = paintedBounds(rec, (sp) => sp.x + sp.pad >= 890);
        expect(b.minY, `${c.label}/${tag}: clears y=288`).toBeGreaterThan(288);
        expect(b.maxY, `${c.label}/${tag}: clears y=384`).toBeLessThan(384);
      }

      // 0 #FFF6DF in calm & governor-suppressed modes
      expect(steadyRec.paints.filter((p) => isHexStyle(p.style, WARM_IVORY_GLOW))).toHaveLength(0);
      expect(liveRec.paints.filter((p) => isHexStyle(p.style, WARM_IVORY_GLOW))).toHaveLength(0);
      expect(govRec.paints.filter((p) => isHexStyle(p.style, WARM_IVORY_GLOW))).toHaveLength(0);
      expect(rmRec.paints.filter((p) => isHexStyle(p.style, WARM_IVORY_GLOW))).toHaveLength(0);
      expect(bothRec.paints.filter((p) => isHexStyle(p.style, WARM_IVORY_GLOW))).toHaveLength(0);

      // comfortFills <= fullFills
      expect(steadyRec.fills.length, `${c.label}: comfortFills <= fullFills`).toBeLessThanOrEqual(fullRec.fills.length);

      // 1:1 steady === live & optsBoth === optsRm
      expect(geometrySignature(liveRec, true), `${c.label}: 1:1 steady === live geom`).toBe(
        geometrySignature(steadyRec, true),
      );
      expect(
        liveRec.paints.map((p) => `${p.op}:${p.style}:${p.effectiveAlpha.toFixed(4)}`),
        `${c.label}: 1:1 steady === live paints`,
      ).toEqual(steadyRec.paints.map((p) => `${p.op}:${p.style}:${p.effectiveAlpha.toFixed(4)}`));
      expect(geometrySignature(bothRec, true), `${c.label}: optsBoth === optsRm`).toBe(
        geometrySignature(rmRec, true),
      );

      // Frozen reducedStimulus geometry across t=0.25..0.7
      expect(geometrySignature(lateStimRec, false), `${c.label}: frozen reducedStimulus geom`).toBe(
        geometrySignature(steadyRec, false),
      );
    }

    // 4. Safe 0-paint guards for degenerate/non-finite inputs
    for (const element of ['earth', 'fire'] as const) {
      for (const overrides of [
        { sourceX: 966, sourceY: 334, x: 966, y: 334 },
        { sourceX: Number.NaN, sourceY: 334, x: 1156, y: 334 },
        { sourceX: 966, sourceY: 334, x: Number.POSITIVE_INFINITY, y: 334 },
        { sourceX: 966, sourceY: 334, x: 1156, y: 334, scale: 0 },
        { sourceX: 966, sourceY: 334, x: 1156, y: 334, scale: -1 },
      ] as ReadonlyArray<Partial<ElementalEffectView>>) {
        const rec = createCorridorRecorder(false);
        expect(() => drawElementProjectile(rec.ctx, makeProjectileEffect(element, overrides), optsNorm)).not.toThrow();
        assertClean(rec, `${element} guard`);
        expect(rec.paints).toHaveLength(0);
      }
    }

    // 5. End-to-end BattleVfxDirector multi-hit curved allyBack[0] -> foeBack[1] for earth & fire
    for (const element of ['earth', 'fire'] as readonly ElementId[]) {
      const dir = new BattleVfxDirector({ maxParticles: 0 });
      for (let i = 0; i < 3; i += 1) {
        dir.trigger(
          {
            id: `r40_${element}_${i}`,
            kind: 'hit',
            sourceId: 'ally_b0',
            targetId: 'foe_b1',
            value: 34,
            effectiveness: 'advantage',
            label: '34 克▲',
          },
          {
            sourcePos: BATTLE_STAGE_SLOTS.allyBackSlots[0],
            targetPos: BATTLE_STAGE_SLOTS.foeBackSlots[1],
            element,
            skillTier: 'ultimate',
            isDetonate: true,
            delayMs: i * 45,
            multiHitIndex: i,
            multiHitTotal: 3,
          },
        );
      }
      dir.update(0.11);
      const dirRec = createCorridorRecorder(false);
      dir.draw(dirRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      assertClean(dirRec, `director ${element} allyBack0->foeBack1`);
      const pillZone = dirRec.samples.filter((sp) => sp.x + sp.pad >= 892 && sp.x - sp.pad <= 1040);
      expect(pillZone.length, `director ${element} must enter [J] pill corridor`).toBeGreaterThan(0);
      const pb = paintedBounds(dirRec, (sp) => sp.x + sp.pad >= 892 && sp.x - sp.pad <= 1040);
      expect(pb.minY, `director ${element} clears y=288`).toBeGreaterThan(288);
      expect(pb.maxY, `director ${element} clears y=384`).toBeLessThan(384);
    }

    // 6. Zero Map.prototype.set Tier-2 cache churn after warm-up
    const mapSetSpy = vi.spyOn(Map.prototype, 'set');
    try {
      const hotRec = createCorridorRecorder(false);
      for (const c of parityCases) {
        for (const opts of [optsNorm, optsStim, optsRm, optsBoth] as readonly ElementalDrawOptions[]) {
          drawElementProjectile(hotRec.ctx, c.eff, opts);
        }
      }
      expect(
        mapSetSpy,
        'R40-2/R40-3 earth/fire corridor paths must hit Tier-1 alpha cache with 0 Map.set churn',
      ).not.toHaveBeenCalled();
    } finally {
      mapSetSpy.mockRestore();
    }
  });
});
