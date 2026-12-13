import { describe, expect, it, vi } from 'vitest';
import { BATTLE_STAGE_SLOTS, VIEWPORT, type Point2D } from '../src/render/coords';
import type { SkillVisualTier } from '../src/render/fxSkillCatalog';
import { ELEMENT_COLORS, PALETTE, hexToRgb } from '../src/render/palette';
import { BattleVfxDirector } from '../src/render/vfx';
import {
  WARM_IVORY_GLOW,
  drawElementProjectile,
  getElementalDrawOptions,
  type ElementalDrawOptions,
  type ElementalEffectView,
} from '../src/render/vfxElements';
import type { BattleEventView } from '../src/ui/viewModel';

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
  readonly pathId: number;
  readonly style: string;
  readonly globalAlpha: number;
  readonly effectiveAlpha: number;
  readonly lineWidth: number;
  readonly pts: readonly Point2D[];
  readonly segs: readonly PathSegment[];
  readonly closed: boolean;
  readonly samples: readonly SampledPoint[];
}

interface G45Recorder {
  readonly ctx: CanvasRenderingContext2D;
  readonly opNames: string[];
  readonly paints: RecordedPaint[];
  readonly fills: RecordedPaint[];
  readonly strokes: RecordedPaint[];
  readonly samples: SampledPoint[];
  readonly rotations: number[];
  readonly lineWidths: number[];
  readonly nonFinite: string[];
  readonly blurViolations: number[];
  readonly curves: () => number;
  readonly saveDepth: () => number;
  readonly minSaveDepth: () => number;
}

const DARK_FLOOR_HEX = '#101724';

function parseRgb(style: string): readonly [number, number, number] | null {
  const s = style.trim().toLowerCase();
  if (s.startsWith('#') && s.length === 7) {
    const rgb = hexToRgb(s);
    return [rgb.r, rgb.g, rgb.b];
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

function srgbToLinear(channel255: number): number {
  const c = Math.max(0, Math.min(255, channel255)) / 255;
  return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

function relativeLuminance(r: number, g: number, b: number): number {
  return 0.2126 * srgbToLinear(r) + 0.7152 * srgbToLinear(g) + 0.0722 * srgbToLinear(b);
}

function compositeContrastVsFloor(style: string, effectiveAlpha: number): number {
  const fg = parseRgb(style);
  const bg = parseRgb(DARK_FLOOR_HEX);
  if (!fg || !bg) return 0;
  const a = Math.max(0, Math.min(1, effectiveAlpha));
  const cr = fg[0] * a + bg[0] * (1 - a);
  const cg = fg[1] * a + bg[1] * (1 - a);
  const cb = fg[2] * a + bg[2] * (1 - a);
  const lFg = relativeLuminance(cr, cg, cb);
  const lBg = relativeLuminance(bg[0], bg[1], bg[2]);
  return (Math.max(lFg, lBg) + 0.05) / (Math.min(lFg, lBg) + 0.05);
}

function isConvexNonSelfIntersectingPolygon(pts: readonly Point2D[]): boolean {
  if (pts.length < 3) return false;
  let sign = 0;
  for (let i = 0; i < pts.length; i += 1) {
    const a = pts[i]!;
    const b = pts[(i + 1) % pts.length]!;
    const c = pts[(i + 2) % pts.length]!;
    const cross = (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x);
    if (Math.abs(cross) > 1e-4) {
      const curSign = cross > 0 ? 1 : -1;
      if (sign === 0) sign = curSign;
      else if (curSign !== sign) return false;
    }
  }
  return sign !== 0;
}

function createG45Recorder(minimal = false): G45Recorder {
  const opNames: string[] = [];
  const paints: RecordedPaint[] = [];
  const fills: RecordedPaint[] = [];
  const strokes: RecordedPaint[] = [];
  const samples: SampledPoint[] = [];
  const rotations: number[] = [];
  const lineWidths: number[] = [];
  const nonFinite: string[] = [];
  const blurViolations: number[] = [];

  let depth = 0;
  let minDepth = 0;
  let curveCount = 0;
  let pathId = 0;
  let curLocal: Point2D | null = null;
  let subpathStartLocal: Point2D | null = null;
  let curPts: Point2D[] = [];
  let curSamplePts: Point2D[] = [];
  let curSubpaths: SubpathTrack[] = [];
  let activeSubpath: SubpathTrack | null = null;
  let curSegs: PathSegment[] = [];
  let curClosed = false;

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

  const scaleMag = (): number => Math.max(Math.hypot(m.a, m.b), Math.hypot(m.c, m.d));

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
    const seg: PathSegment = { p0, p1, startDir: sDir, endDir: eDir };
    activeSubpath.segs.push(seg);
    curSegs.push(seg);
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

  const checkFinite = (label: string, vals: readonly number[]): void => {
    for (let i = 0; i < vals.length; i += 1) {
      if (!Number.isFinite(vals[i])) {
        nonFinite.push(`${label}[${i}]=${String(vals[i])}`);
      }
    }
  };

  const commitPaint = (op: 'fill' | 'stroke', style: string): void => {
    const pad = op === 'stroke' ? state.lineWidth * scaleMag() * 0.5 : 0;
    const paintSamples: SampledPoint[] = curSamplePts.map((p) => ({ x: p.x, y: p.y, pad }));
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
    for (const sp of paintSamples) {
      samples.push(sp);
    }
    const rec: RecordedPaint = {
      op,
      pathId,
      style,
      globalAlpha: state.globalAlpha,
      effectiveAlpha: state.globalAlpha * parseAlpha(style),
      lineWidth: state.lineWidth,
      pts: curPts.slice(),
      segs: curSegs.slice(),
      closed: curClosed,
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
    get shadowBlur(): number {
      return 0;
    },
    set shadowBlur(v: number) {
      checkFinite('shadowBlur', [v]);
      if (v > 0) blurViolations.push(v);
    },
    font: '12px sans-serif',
    textAlign: 'center',
    textBaseline: 'middle',
    globalCompositeOperation: 'source-over',
    save(): void {
      depth += 1;
      stack.push({ state: { ...state }, mat: { ...m } });
      opNames.push('save');
    },
    restore(): void {
      depth -= 1;
      if (depth < minDepth) minDepth = depth;
      const prev = stack.pop();
      if (prev) {
        state = prev.state;
        m = prev.mat;
      }
      opNames.push('restore');
    },
    translate(tx: number, ty: number): void {
      checkFinite('translate', [tx, ty]);
      m = { ...m, e: m.a * tx + m.c * ty + m.e, f: m.b * tx + m.d * ty + m.f };
      opNames.push('translate');
    },
    scale(sx: number, sy: number): void {
      checkFinite('scale', [sx, sy]);
      m = { ...m, a: m.a * sx, b: m.b * sx, c: m.c * sy, d: m.d * sy };
      opNames.push('scale');
    },
    rotate(ang: number): void {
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
    beginPath(): void {
      pathId += 1;
      curLocal = null;
      subpathStartLocal = null;
      curPts = [];
      curSamplePts = [];
      curSubpaths = [];
      activeSubpath = null;
      curSegs = [];
      curClosed = false;
      opNames.push('beginPath');
    },
    closePath(): void {
      curClosed = true;
      if (curLocal && subpathStartLocal) {
        const w0 = toWorld(curLocal.x, curLocal.y);
        const w1 = toWorld(subpathStartLocal.x, subpathStartLocal.y);
        if (Math.hypot(w1.x - w0.x, w1.y - w0.y) > 1e-6) {
          for (let i = 1; i <= 10; i += 1) {
            const u = i / 10;
            curSamplePts.push(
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
    moveTo(x: number, y: number): void {
      checkFinite('moveTo', [x, y]);
      curLocal = { x, y };
      subpathStartLocal = { x, y };
      const w = toWorld(x, y);
      curPts.push(w);
      curSamplePts.push(w);
      activeSubpath = { start: w, segs: [], closed: false };
      curSubpaths.push(activeSubpath);
      opNames.push('moveTo');
    },
    lineTo(x: number, y: number): void {
      checkFinite('lineTo', [x, y]);
      const wEnd = toWorld(x, y);
      if (curLocal) {
        const wStart = toWorld(curLocal.x, curLocal.y);
        for (let i = 1; i <= 10; i += 1) {
          const u = i / 10;
          curSamplePts.push(
            toWorld(curLocal.x + (x - curLocal.x) * u, curLocal.y + (y - curLocal.y) * u),
          );
        }
        pushSegment(wStart, wEnd);
      } else {
        subpathStartLocal = { x, y };
        curSamplePts.push(wEnd);
        activeSubpath = { start: wEnd, segs: [], closed: false };
        curSubpaths.push(activeSubpath);
      }
      curPts.push(wEnd);
      curLocal = { x, y };
      opNames.push('lineTo');
    },
    arc(x: number, y: number, r: number, sa: number, ea: number): void {
      checkFinite('arc', [x, y, r, sa, ea]);
      curveCount += 1;
      for (let i = 0; i <= 24; i += 1) {
        const ang = sa + (ea - sa) * (i / 24);
        curSamplePts.push(toWorld(x + Math.cos(ang) * r, y + Math.sin(ang) * r));
      }
      curLocal = { x: x + Math.cos(ea) * r, y: y + Math.sin(ea) * r };
      opNames.push('arc');
    },
    stroke(): void {
      lineWidths.push(state.lineWidth);
      commitPaint('stroke', state.strokeStyle);
      opNames.push('stroke');
    },
    fill(): void {
      commitPaint('fill', state.fillStyle);
      opNames.push('fill');
    },
    rect(): void {},
    clip(): void {},
    fillRect(): void {},
    strokeRect(): void {},
    clearRect(): void {},
    fillText(): void {},
    strokeText(): void {},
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
      for (let i = 0; i <= 20; i += 1) {
        const ang = sa + (ea - sa) * (i / 20);
        const ex = Math.cos(ang) * rx;
        const ey = Math.sin(ang) * ry;
        curSamplePts.push(toWorld(x + ex * cosR - ey * sinR, y + ex * sinR + ey * cosR));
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
        for (let i = 1; i <= 24; i += 1) {
          const u = i / 24;
          const inv = 1 - u;
          const qx = inv * inv * curLocal.x + 2 * inv * u * cpx + u * u * x;
          const qy = inv * inv * curLocal.y + 2 * inv * u * cpy + u * u * y;
          curSamplePts.push(toWorld(qx, qy));
        }
        pushSegment(wStart, wEnd, unitDir(wStart, wCp), unitDir(wCp, wEnd));
      } else {
        curSamplePts.push(wEnd);
      }
      curPts.push(wEnd);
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
        for (let i = 1; i <= 24; i += 1) {
          const u = i / 24;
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
          curSamplePts.push(toWorld(bx, by));
        }
        pushSegment(wStart, wEnd, unitDir(wStart, wC1), unitDir(wC2, wEnd));
      } else {
        curSamplePts.push(wEnd);
      }
      curPts.push(wEnd);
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
    blurViolations,
    curves: () => curveCount,
    saveDepth: () => depth,
    minSaveDepth: () => minDepth,
  };
}

function assertClean(rec: G45Recorder, label: string): void {
  expect(rec.saveDepth(), `${label}: balanced save/restore`).toBe(0);
  expect(rec.minSaveDepth(), `${label}: no save underflow`).toBe(0);
  expect(rec.nonFinite, `${label}: zero non-finite coords`).toEqual([]);
  expect(rec.blurViolations, `${label}: zero blur glow`).toEqual([]);
  for (const p of rec.paints) {
    expect(isHexStyle(p.style, '#FFFFFF'), `${label}: zero #FFFFFF`).toBe(false);
    expect(isHexStyle(p.style, '#000000'), `${label}: zero #000000`).toBe(false);
    expect(isHexStyle(p.style, WARM_IVORY_GLOW), `${label}: zero #FFF6DF`).toBe(false);
  }
}

function paintedBounds(
  rec: G45Recorder,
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

function geometrySignature(rec: G45Recorder, includeLineWidth = true): string {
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

function makeEarthEffect(overrides: Partial<ElementalEffectView> = {}): ElementalEffectView {
  const durationMs = overrides.durationMs ?? 145;
  return {
    ageMs: durationMs * 0.04,
    durationMs,
    x: BATTLE_STAGE_SLOTS.foeFront.x,
    y: BATTLE_STAGE_SLOTS.foeFront.y,
    sourceX: BATTLE_STAGE_SLOTS.allyFront.x,
    sourceY: BATTLE_STAGE_SLOTS.allyFront.y,
    color: ELEMENT_COLORS.earth,
    secondaryColor: PALETTE.amberBright,
    angle: 0,
    scale: 0.7225,
    seedPhase: 0.4,
    isHeavy: false,
    element: 'earth',
    skillTier: 'light',
    isDetonate: false,
    isBackRow: false,
    isCrit: false,
    isDisadvantage: true,
    suppressCoreFlare: true,
    arcCurvature: 0,
    ...overrides,
  };
}

function extractFaultStrokes(rec: G45Recorder): {
  readonly ink: RecordedPaint;
  readonly earth: RecordedPaint;
  readonly amber: RecordedPaint;
} {
  const amber = rec.strokes.find(
    (s, i) =>
      i >= 2 &&
      s.pathId === rec.strokes[i - 1]!.pathId &&
      s.pathId === rec.strokes[i - 2]!.pathId &&
      isHexStyle(rec.strokes[i - 2]!.style, PALETTE.inkDeep) &&
      isHexStyle(rec.strokes[i - 1]!.style, PALETTE.elEarth) &&
      isHexStyle(s.style, PALETTE.amberBright) &&
      s.pts.length >= 6,
  );
  expect(amber, 'must emit inkDeep -> elEarth -> amberBright tectonic fault stack').toBeDefined();
  const ink = rec.strokes.find((s) => s.pathId === amber!.pathId && isHexStyle(s.style, PALETTE.inkDeep))!;
  const earth = rec.strokes.find((s) => s.pathId === amber!.pathId && isHexStyle(s.style, PALETTE.elEarth))!;
  return { ink, earth, amber: amber! };
}

interface PillarMetrics {
  readonly centerX: number;
  readonly minX: number;
  readonly maxX: number;
  readonly baseHalfW: number;
  readonly height: number;
}

function measurePillars(rec: G45Recorder, groundY: number): PillarMetrics[] {
  const outerBodies = rec.fills.filter((f) => f.pts.length === 6);
  return outerBodies.map((body) => {
    const basePts = body.pts.filter((p) => Math.abs(p.y - groundY) < 0.05);
    const minX = Math.min(...basePts.map((p) => p.x));
    const maxX = Math.max(...basePts.map((p) => p.x));
    const topY = Math.min(...body.pts.map((p) => p.y));
    return {
      centerX: (minX + maxX) * 0.5,
      minX,
      maxX,
      baseHalfW: (maxX - minX) * 0.5,
      height: groundY - topY,
    };
  });
}

describe('[R44][Moment G4.5] Earth Projectile 720p Seismic Fault Weight & Chunky Sunlit Monolith Clustering', () => {
  const optsFull: ElementalDrawOptions = getElementalDrawOptions(false, false);
  const optsStim: ElementalDrawOptions = getElementalDrawOptions(false, true);
  const optsRm: ElementalDrawOptions = getElementalDrawOptions(true, false);
  const optsBoth: ElementalDrawOptions = getElementalDrawOptions(true, true);

  const BACK_CORRIDOR_TRAJECTORIES = [
    { label: 'allyBack0->foeBack1', src: BATTLE_STAGE_SLOTS.allyBackSlots[0], dst: BATTLE_STAGE_SLOTS.foeBackSlots[1], isBackRow: true },
    { label: 'allyBack0->foeBack0', src: BATTLE_STAGE_SLOTS.allyBackSlots[0], dst: BATTLE_STAGE_SLOTS.foeBackSlots[0], isBackRow: true },
    { label: 'allyBack1->foeBack1', src: BATTLE_STAGE_SLOTS.allyBackSlots[1], dst: BATTLE_STAGE_SLOTS.foeBackSlots[1], isBackRow: true },
    { label: 'allyBack1->foeBack0', src: BATTLE_STAGE_SLOTS.allyBackSlots[1], dst: BATTLE_STAGE_SLOTS.foeBackSlots[0], isBackRow: true },
    { label: 'allyFront->foeBack1', src: BATTLE_STAGE_SLOTS.allyFront, dst: BATTLE_STAGE_SLOTS.foeBackSlots[1], isBackRow: true },
    { label: 'allyFront->foeBack0', src: BATTLE_STAGE_SLOTS.allyFront, dst: BATTLE_STAGE_SLOTS.foeBackSlots[0], isBackRow: true },
    { label: 'foeBack1->allyFront', src: BATTLE_STAGE_SLOTS.foeBackSlots[1], dst: BATTLE_STAGE_SLOTS.allyFront, isBackRow: false },
    { label: 'foeBack0->allyFront', src: BATTLE_STAGE_SLOTS.foeBackSlots[0], dst: BATTLE_STAGE_SLOTS.allyFront, isBackRow: false },
    { label: 'foeBack1_y336->allyFront', src: { x: 1156, y: 336 }, dst: BATTLE_STAGE_SLOTS.allyFront, isBackRow: false },
    { label: 'foeBack1->allyBack0', src: BATTLE_STAGE_SLOTS.foeBackSlots[1], dst: BATTLE_STAGE_SLOTS.allyBackSlots[0], isBackRow: true },
    { label: 'foeBack1->allyBack1', src: BATTLE_STAGE_SLOTS.foeBackSlots[1], dst: BATTLE_STAGE_SLOTS.allyBackSlots[1], isBackRow: true },
    { label: 'foeBack0->allyBack0', src: BATTLE_STAGE_SLOTS.foeBackSlots[0], dst: BATTLE_STAGE_SLOTS.allyBackSlots[0], isBackRow: true },
    { label: 'foeBack0->allyBack1', src: BATTLE_STAGE_SLOTS.foeBackSlots[0], dst: BATTLE_STAGE_SLOTS.allyBackSlots[1], isBackRow: true },
  ] as const;

  it('thickens full-mode light disadvantage t=0.04 tectonic fault (>=7.5px inkDeep trench, >=2.6px amberBright core), ground spurs, and 3 chunky sunlit monoliths (>=32/40/30px tall, >=11/14/10px base half-width) clustered toward impact zone', () => {
    const eff = makeEarthEffect({ ageMs: 145 * 0.04, durationMs: 145, scale: 0.7225, isDisadvantage: true });
    const fullRec = createG45Recorder(false);
    const calmRec = createG45Recorder(false);
    drawElementProjectile(fullRec.ctx, eff, optsFull);
    drawElementProjectile(calmRec.ctx, eff, optsStim);

    assertClean(fullRec, 'g45 earth full light dis t=0.04');
    assertClean(calmRec, 'g45 earth calm light dis t=0.04');
    expect(fullRec.curves(), 'straight earth emits strictly 0 curves').toBe(0);
    expect(Math.max(0, ...fullRec.paints.map((p) => p.effectiveAlpha)), 'subordinate projectile alpha <= 0.82').toBeLessThanOrEqual(0.82);

    // 1. Thickened main tectonic chasm (exact 3-stroke inkDeep -> elEarth -> amberBright stack preserved)
    const fault = extractFaultStrokes(fullRec);
    expect(fault.ink.lineWidth, 'main fault inkDeep trench >= 7.5px').toBeGreaterThanOrEqual(7.5 - 1e-4);
    expect(fault.earth.lineWidth, 'main fault elEarth body >= 3.8px').toBeGreaterThanOrEqual(3.8 - 1e-4);
    expect(fault.amber.lineWidth, 'main fault amberBright core >= 2.6px').toBeGreaterThanOrEqual(2.6 - 1e-4);
    expect(fault.amber.lineWidth, 'amberBright core cleanly nested inside elEarth slope').toBeLessThan(fault.earth.lineWidth);
    expect(fault.ink.lineWidth - fault.earth.lineWidth, 'inkDeep wrap >= 3.8px on front row').toBeGreaterThanOrEqual(3.8 - 1e-4);
    expect(
      compositeContrastVsFloor(fault.amber.style, fault.amber.effectiveAlpha),
      'molten amberBright fault core contrast vs #101724 >= 5.5:1',
    ).toBeGreaterThanOrEqual(5.5);

    // 2. Thickened ground fracture spurs
    const spurAmbers = fullRec.strokes.filter(
      (s, i) =>
        i >= 2 &&
        s.pathId === fullRec.strokes[i - 1]!.pathId &&
        s.pathId === fullRec.strokes[i - 2]!.pathId &&
        isHexStyle(fullRec.strokes[i - 2]!.style, PALETTE.inkDeep) &&
        isHexStyle(fullRec.strokes[i - 1]!.style, PALETTE.elEarth) &&
        (isHexStyle(s.style, PALETTE.amberBright) || isHexStyle(s.style, PALETTE.amberPrimary)) &&
        s.pts.length === 3,
    );
    expect(spurAmbers.length, 'light earth emits 2 thickened ground spurs').toBe(2);
    for (const sp of spurAmbers) {
      const spInk = fullRec.strokes.find((s) => s.pathId === sp.pathId && isHexStyle(s.style, PALETTE.inkDeep))!;
      const spEarth = fullRec.strokes.find((s) => s.pathId === sp.pathId && isHexStyle(s.style, PALETTE.elEarth))!;
      expect(spInk.lineWidth, 'spur inkDeep >= 4.8px').toBeGreaterThanOrEqual(4.8 - 1e-4);
      expect(spEarth.lineWidth, 'spur elEarth >= 2.1px').toBeGreaterThanOrEqual(2.1 - 1e-4);
      expect(sp.lineWidth, 'spur warm core >= 1.6px').toBeGreaterThanOrEqual(1.6 - 1e-4);
    }

    // 3. Exact 2 fills per monolith (3 * 2 = 6 fills): 6-pt convex body + 5-pt convex sunlit facet
    expect(fullRec.fills.length, 'exact 3 * 2 = 6 fills on light earth').toBe(6);
    const outerBodies = fullRec.fills.filter((f) => f.pts.length === 6 && isHexStyle(f.style, PALETTE.elEarth));
    const litFacets = fullRec.fills.filter((f) => f.pts.length === 5 && isHexStyle(f.style, PALETTE.amberPrimary));
    expect(outerBodies.length).toBe(3);
    expect(litFacets.length).toBe(3);
    for (const poly of [...outerBodies, ...litFacets]) {
      expect(isConvexNonSelfIntersectingPolygon(poly.pts), 'monolith body & lit facet must be strictly convex with 0 self-intersections').toBe(true);
    }

    // 4. Chunky 720p monolith dimensions at scale=0.7225, t=0.04
    const groundY = BATTLE_STAGE_SLOTS.allyFront.y + 28; // 340
    const fullPillars = measurePillars(fullRec, groundY);
    const calmPillars = measurePillars(calmRec, groundY);
    expect(fullPillars.length).toBe(3);
    expect(calmPillars.length).toBe(3);

    expect(fullPillars[0]!.height, '1st monolith height >= 32px at t=0.04 dis').toBeGreaterThanOrEqual(32);
    expect(fullPillars[1]!.height, '2nd monolith height >= 40px at t=0.04 dis').toBeGreaterThanOrEqual(40);
    expect(fullPillars[2]!.height, '3rd monolith height >= 30px at t=0.04 dis').toBeGreaterThanOrEqual(30);
    for (const p of fullPillars) {
      expect(p.height, 'front monolith height respects maxPillarH=68').toBeLessThanOrEqual(68 + 1e-4);
      expect(p.baseHalfW, 'front monolith baseW respects maxBaseW=20').toBeLessThanOrEqual(20 + 1e-4);
    }

    expect(fullPillars[0]!.baseHalfW, '1st monolith baseW >= 11px at t=0.04 dis').toBeGreaterThanOrEqual(11);
    expect(fullPillars[1]!.baseHalfW, '2nd monolith baseW >= 14px at t=0.04 dis').toBeGreaterThanOrEqual(14);
    expect(fullPillars[2]!.baseHalfW, '3rd monolith baseW >= 10px at t=0.04 dis').toBeGreaterThanOrEqual(10);

    // Tighter impact-zone clustering vs calm (earlier monoliths shifted forward toward foeFront, zero base overlap)
    expect(fullPillars[0]!.centerX, '1st full monolith pulled forward toward mid-impact zone vs calm').toBeGreaterThan(
      calmPillars[0]!.centerX + 50,
    );
    expect(fullPillars[1]!.centerX, '2nd full monolith pulled forward toward impact zone vs calm').toBeGreaterThan(
      calmPillars[1]!.centerX + 20,
    );
    expect(Math.abs(fullPillars[2]!.centerX - calmPillars[2]!.centerX), '3rd monolith anchored at shield-front').toBeLessThan(2);
    expect(fullPillars[1]!.minX, '1st and 2nd monolith bases cleanly separated').toBeGreaterThan(fullPillars[0]!.maxX + 16);
    expect(fullPillars[2]!.minX, '2nd and 3rd monolith bases cleanly separated').toBeGreaterThan(fullPillars[1]!.maxX + 16);

    // 5. Monolith stroke hierarchy strictly pillarInkLw > crownRimLw > counterShoulderLw
    const pillarInks = fullRec.strokes.filter(
      (s) => isHexStyle(s.style, PALETTE.inkDeep) && s.pts.length === 6 && s.closed,
    );
    const counterShoulders = fullRec.strokes.filter(
      (s) =>
        isHexStyle(s.style, PALETTE.amberPrimary) &&
        s.pts.length === 3 &&
        s.segs.length === 2 &&
        !s.closed &&
        !fullRec.strokes.some((o) => o.pathId === s.pathId && isHexStyle(o.style, PALETTE.elEarth)),
    );
    const crownRims = fullRec.strokes.filter(
      (s) =>
        isHexStyle(s.style, PALETTE.amberBright) &&
        s.segs.length === 4 &&
        !s.closed &&
        !fullRec.strokes.some((o) => o.pathId === s.pathId && isHexStyle(o.style, PALETTE.elEarth)),
    );
    expect(pillarInks.length).toBe(3);
    expect(counterShoulders.length).toBe(3);
    expect(crownRims.length).toBe(3);
    for (let i = 0; i < 3; i += 1) {
      expect(pillarInks[i]!.lineWidth, 'pillarInkLw > crownRimLw').toBeGreaterThan(crownRims[i]!.lineWidth);
      expect(crownRims[i]!.lineWidth, 'crownRimLw > counterShoulderLw').toBeGreaterThan(counterShoulders[i]!.lineWidth);
      expect(crownRims[i]!.lineWidth, 'upgraded crownRimLw >= 2.3px on front light').toBeGreaterThanOrEqual(2.3 - 1e-4);
      expect(counterShoulders[i]!.lineWidth, 'upgraded counterShoulderLw >= 1.85px on front light').toBeGreaterThanOrEqual(1.85 - 1e-4);
      expect(
        fullRec.strokes.indexOf(counterShoulders[i]!),
        'amberPrimary counter-shoulder strokes strictly before amberBright crown rim',
      ).toBeLessThan(fullRec.strokes.indexOf(crownRims[i]!));
    }

    // 6. Monotonic emergence from t=0 -> t=0.04 -> t=0.12
    const recT0 = createG45Recorder(false);
    const recT12 = createG45Recorder(false);
    drawElementProjectile(recT0.ctx, makeEarthEffect({ ageMs: 0, durationMs: 145 }), optsFull);
    drawElementProjectile(recT12.ctx, makeEarthEffect({ ageMs: 145 * 0.12, durationMs: 145 }), optsFull);
    assertClean(recT0, 'earth t=0');
    assertClean(recT12, 'earth t=0.12');
    expect(recT0.fills.length, 't=0 light emits 2 pillars (4 fills) preserving comfort-full=2').toBe(4);
    expect(recT12.fills.length, 't=0.12 light emits 3 pillars (6 fills)').toBe(6);
    const p12 = measurePillars(recT12, groundY);
    expect(p12[2]!.height, '3rd monolith grows monotonically from t=0.04 to t=0.12').toBeGreaterThan(
      fullPillars[2]!.height + 5,
    );
  });

  it('preserves strict light < heavy < ultimate escalation and strict disadvantage < neutral < advantage luminance & monolith volume monotonicity', () => {
    const groundY = BATTLE_STAGE_SLOTS.allyFront.y + 28;
    const tiers: readonly SkillVisualTier[] = ['light', 'heavy', 'ultimate'];

    // 1. Strict tier progression at t=0 (faultLw thresholds) and t=0.25 (all pillars erupted)
    const faultLwAt0: number[] = [];
    const faultCoreAt25: number[] = [];
    const crownLwAt25: number[] = [];
    const peakHeightAt25: number[] = [];
    const meanBaseWAt25: number[] = [];

    for (const tier of tiers) {
      const rec0 = createG45Recorder(false);
      drawElementProjectile(
        rec0.ctx,
        makeEarthEffect({
          ageMs: 0,
          durationMs: 200,
          skillTier: tier,
          isHeavy: tier !== 'light',
          isDetonate: tier === 'ultimate',
          isDisadvantage: false,
          scale: 1.0,
        }),
        optsFull,
      );
      assertClean(rec0, `tier t=0 ${tier}`);
      faultLwAt0.push(extractFaultStrokes(rec0).earth.lineWidth);

      const rec25 = createG45Recorder(false);
      drawElementProjectile(
        rec25.ctx,
        makeEarthEffect({
          ageMs: 70,
          durationMs: 200,
          skillTier: tier,
          isHeavy: tier !== 'light',
          isDetonate: tier === 'ultimate',
          isDisadvantage: false,
          scale: 1.0,
        }),
        optsFull,
      );
      assertClean(rec25, `tier t=0.35 ${tier}`);
      faultCoreAt25.push(extractFaultStrokes(rec25).amber.lineWidth);
      const crown = rec25.strokes.find(
        (s) =>
          isHexStyle(s.style, PALETTE.amberBright) &&
          s.segs.length === 4 &&
          !s.closed &&
          !rec25.strokes.some((o) => o.pathId === s.pathId && isHexStyle(o.style, PALETTE.elEarth)),
      )!;
      crownLwAt25.push(crown.lineWidth);
      const pillars = measurePillars(rec25, groundY);
      expect(pillars.length).toBe(tier === 'ultimate' ? 5 : tier === 'heavy' ? 4 : 3);
      peakHeightAt25.push(Math.max(...pillars.map((p) => p.height)));
      meanBaseWAt25.push(pillars.reduce((acc, p) => acc + p.baseHalfW, 0) / pillars.length);
    }

    expect(faultLwAt0[0]!, 'front light faultLw >= 5.2 at scale=1, t=0').toBeGreaterThanOrEqual(5.2);
    expect(faultLwAt0[1]!, 'front heavy faultLw >= 6.4 at scale=1, t=0').toBeGreaterThanOrEqual(6.4);
    expect(faultLwAt0[2]!, 'front ult faultLw >= 7.6 at scale=1, t=0').toBeGreaterThanOrEqual(7.6);
    expect(faultLwAt0[0]!).toBeLessThan(faultLwAt0[1]!);
    expect(faultLwAt0[1]!).toBeLessThan(faultLwAt0[2]!);
    expect(faultCoreAt25[0]!).toBeLessThan(faultCoreAt25[1]!);
    expect(faultCoreAt25[1]!).toBeLessThan(faultCoreAt25[2]!);
    expect(crownLwAt25[0]!).toBeLessThan(crownLwAt25[1]!);
    expect(crownLwAt25[1]!).toBeLessThan(crownLwAt25[2]!);
    expect(peakHeightAt25[0]!).toBeLessThan(peakHeightAt25[1]!);
    expect(peakHeightAt25[1]!).toBeLessThan(peakHeightAt25[2]!);
    expect(meanBaseWAt25[0]!).toBeLessThan(meanBaseWAt25[1]!);
    expect(meanBaseWAt25[1]!).toBeLessThan(meanBaseWAt25[2]!);

    // 2. Strict effectiveness hierarchy: disadvantage < neutral < advantage (BOTH identical scale & realistic scales)
    for (const scales of [
      { label: 'same_scale', dis: 0.85, neu: 0.85, adv: 0.85 },
      { label: 'real_scale', dis: 0.7225, neu: 0.85, adv: 1.0 },
    ] as const) {
      const disRec = createG45Recorder(false);
      const neuRec = createG45Recorder(false);
      const advRec = createG45Recorder(false);
      drawElementProjectile(
        disRec.ctx,
        makeEarthEffect({ isDisadvantage: true, scale: scales.dis }),
        optsFull,
      );
      drawElementProjectile(
        neuRec.ctx,
        makeEarthEffect({ isDisadvantage: false, scale: scales.neu }),
        optsFull,
      );
      drawElementProjectile(
        advRec.ctx,
        makeEarthEffect({ isDisadvantage: false, color: PALETTE.amberBright, scale: scales.adv }),
        optsFull,
      );

      const peakAmberStroke = (r: G45Recorder): number =>
        Math.max(0, ...r.strokes.filter((s) => isHexStyle(s.style, PALETTE.amberBright)).map((s) => s.effectiveAlpha));
      const peakOchreStroke = (r: G45Recorder): number =>
        Math.max(0, ...r.strokes.filter((s) => isHexStyle(s.style, PALETTE.amberPrimary)).map((s) => s.effectiveAlpha));
      const peakFacetFill = (r: G45Recorder): number =>
        Math.max(0, ...r.fills.filter((f) => isHexStyle(f.style, PALETTE.amberPrimary)).map((f) => f.effectiveAlpha));

      expect(peakAmberStroke(disRec), `${scales.label}: dis < neu amberBright`).toBeLessThan(peakAmberStroke(neuRec));
      expect(peakAmberStroke(neuRec), `${scales.label}: neu < adv amberBright`).toBeLessThan(peakAmberStroke(advRec));
      expect(peakOchreStroke(disRec), `${scales.label}: dis < neu amberPrimary stroke`).toBeLessThan(peakOchreStroke(neuRec));
      expect(peakOchreStroke(neuRec), `${scales.label}: neu < adv amberPrimary stroke`).toBeLessThan(peakOchreStroke(advRec));
      expect(peakFacetFill(disRec), `${scales.label}: dis < neu lit facet fill`).toBeLessThan(peakFacetFill(neuRec));
      expect(peakFacetFill(neuRec), `${scales.label}: neu < adv lit facet fill`).toBeLessThan(peakFacetFill(advRec));

      const disP = measurePillars(disRec, groundY);
      const neuP = measurePillars(neuRec, groundY);
      const advP = measurePillars(advRec, groundY);
      for (let i = 0; i < 3; i += 1) {
        expect(disP[i]!.height, `${scales.label} pillar[${i}] height dis < neu`).toBeLessThan(neuP[i]!.height);
        expect(neuP[i]!.height, `${scales.label} pillar[${i}] height neu < adv`).toBeLessThan(advP[i]!.height);
        expect(disP[i]!.baseHalfW, `${scales.label} pillar[${i}] baseW dis < neu`).toBeLessThan(neuP[i]!.baseHalfW);
        expect(neuP[i]!.baseHalfW, `${scales.label} pillar[${i}] baseW neu < adv`).toBeLessThan(advP[i]!.baseHalfW);
      }
    }
  });

  it('strictly clears y in (288, 384) over x >= 890 (including lineWidth/2 and miterLimit=2 miter tips) across all 13 canonical back-row corridors, lifts back-row fault weight +25%+, and keeps off-corridor & cross-boundary shots unclamped', () => {
    const tiers: readonly SkillVisualTier[] = ['light', 'heavy', 'ultimate'];
    let checked = 0;

    for (const tr of BACK_CORRIDOR_TRAJECTORIES) {
      for (const tier of tiers) {
        for (const arcCurvature of [0, -46, 46] as const) {
          for (const t of [0, 0.04, 0.25, 0.65] as const) {
            for (const minimal of [false, true] as const) {
              const eff = makeEarthEffect({
                ageMs: 200 * t,
                durationMs: 200,
                sourceX: tr.src.x,
                sourceY: tr.src.y,
                x: tr.dst.x,
                y: tr.dst.y,
                isBackRow: tr.isBackRow,
                scale: 3.0,
                skillTier: tier,
                isHeavy: tier !== 'light',
                isDetonate: tier === 'ultimate',
                isDisadvantage: false,
                arcCurvature,
              });
              const rec = createG45Recorder(minimal);
              drawElementProjectile(rec.ctx, eff, optsFull);
              const tag = `${tr.label} ${tier} curv=${arcCurvature} t=${t} min=${minimal}`;
              assertClean(rec, tag);
              if (arcCurvature === 0) {
                expect(rec.curves(), `${tag}: 0 curves`).toBe(0);
              }
              const band = rec.samples.filter((sp) => sp.x + sp.pad >= 890 && sp.x - sp.pad <= 1280);
              if (band.length > 0) {
                checked += 1;
                const b = paintedBounds(rec, (sp) => sp.x + sp.pad >= 890 && sp.x - sp.pad <= 1280);
                expect(b.minY, `${tag}: minY=${b.minY.toFixed(2)} clears [J]/[K] y=288`).toBeGreaterThan(288);
                expect(b.maxY, `${tag}: maxY=${b.maxY.toFixed(2)} clears back HUD y=384`).toBeLessThan(384);
              }
            }
          }
        }
      }
    }
    expect(checked).toBeGreaterThan(500);

    // Back-row full fault is thickened >= +25% vs calm while staying safely inside corridor
    const backFull = createG45Recorder(false);
    const backCalm = createG45Recorder(false);
    const backEff = makeEarthEffect({
      ageMs: 50,
      durationMs: 200,
      sourceX: BATTLE_STAGE_SLOTS.allyFront.x,
      sourceY: BATTLE_STAGE_SLOTS.allyFront.y,
      x: BATTLE_STAGE_SLOTS.foeBackSlots[0].x,
      y: BATTLE_STAGE_SLOTS.foeBackSlots[0].y,
      isBackRow: true,
      scale: 0.96,
      skillTier: 'heavy',
      isHeavy: true,
      isDisadvantage: false,
    });
    drawElementProjectile(backFull.ctx, backEff, optsFull);
    drawElementProjectile(backCalm.ctx, backEff, optsStim);
    const bf = extractFaultStrokes(backFull);
    const bc = extractFaultStrokes(backCalm);
    expect(bf.earth.lineWidth, 'back-row full faultLw thickened >= 1.25x calm').toBeGreaterThanOrEqual(
      bc.earth.lineWidth * 1.25,
    );

    // Off-corridor (900,180) & (900,440) and cross-boundary (430,222)->(1156,222) remain unclamped
    for (const offY of [180, 440] as const) {
      const rec = createG45Recorder(false);
      drawElementProjectile(
        rec.ctx,
        makeEarthEffect({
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
          isDisadvantage: false,
        }),
        optsFull,
      );
      assertClean(rec, `off-corridor y=${offY}`);
      const b = paintedBounds(rec);
      if (offY === 180) {
        expect(b.maxY).toBeLessThan(245);
        expect(b.minY).toBeLessThan(180);
      } else {
        expect(b.minY).toBeGreaterThan(400);
        expect(b.maxY).toBeGreaterThan(455);
      }
    }

    for (const crossAgeMs of [30, 110] as const) {
      const crossRec = createG45Recorder(false);
      drawElementProjectile(
        crossRec.ctx,
        makeEarthEffect({
          ageMs: crossAgeMs,
          durationMs: 200,
          sourceX: 430,
          sourceY: 222,
          x: 1156,
          y: 222,
          isBackRow: true,
          scale: 1.28,
          skillTier: 'ultimate',
          isHeavy: true,
          isDetonate: true,
          isDisadvantage: false,
        }),
        optsFull,
      );
      assertClean(crossRec, `cross-boundary (430,222)->(1156,222) age=${crossAgeMs}`);
      const cb = paintedBounds(crossRec, (sp) => sp.x + sp.pad >= 886);
      expect(
        cb.maxY,
        `cross-boundary age=${crossAgeMs} clears [J] pill top y<256 (<=255.8)`,
      ).toBeLessThanOrEqual(255.8);
    }
  });

  it('keeps calm (reducedStimulus / reducedMotion) 100% bit-identical to locked baseline, preserves t=0 comfort-vs-full fill deltas (2/2/0), incurs 0 Map.set churn, and delivers upgraded weight end-to-end in BattleVfxDirector', () => {
    const groundY = BATTLE_STAGE_SLOTS.allyFront.y + 28;
    const base = makeEarthEffect({ ageMs: 145 * 0.04, durationMs: 145, scale: 0.7225, isDisadvantage: true });

    // 1. Exact locked calm baseline geometry & lineWidths (100% unchanged)
    const calmSteady = createG45Recorder(false);
    const calmLive = createG45Recorder(false);
    const calmLate = createG45Recorder(false);
    const rmRec = createG45Recorder(false);
    const bothRec = createG45Recorder(false);

    drawElementProjectile(calmSteady.ctx, { ...base, suppressCoreFlare: false }, optsStim);
    drawElementProjectile(calmLive.ctx, { ...base, suppressCoreFlare: true }, optsStim);
    drawElementProjectile(calmLate.ctx, { ...base, ageMs: 115, suppressCoreFlare: false }, optsStim);
    drawElementProjectile(rmRec.ctx, { ...base, suppressCoreFlare: false }, optsRm);
    drawElementProjectile(bothRec.ctx, { ...base, suppressCoreFlare: true }, optsBoth);

    assertClean(calmSteady, 'calm steady');
    assertClean(calmLive, 'calm live');
    assertClean(rmRec, 'rm');
    assertClean(bothRec, 'both');
    expect(geometrySignature(calmLive, true)).toBe(geometrySignature(calmSteady, true));
    expect(geometrySignature(calmLate, false)).toBe(geometrySignature(calmSteady, false));
    expect(geometrySignature(bothRec, true)).toBe(geometrySignature(rmRec, true));

    // Locked calm lineWidths on light dis (scale=0.7225, geomT=0.45)
    const cf = extractFaultStrokes(calmSteady);
    expect(cf.earth.lineWidth).toBeCloseTo(1.8, 4);
    expect(cf.ink.lineWidth).toBeCloseTo(4.6, 4);
    expect(cf.amber.lineWidth).toBeCloseTo(1.2, 4);

    // Locked calm monolith positions (rawFrac = (i+0.8)/3.3) and sandstone/inkMid fills (0 amberPrimary fills)
    expect(calmSteady.fills.filter((f) => isHexStyle(f.style, PALETTE.amberPrimary))).toHaveLength(0);
    const cp = measurePillars(calmSteady, groundY);
    expect(cp.length).toBe(3);
    expect(cp[0]!.centerX).toBeCloseTo(430 + 350 * (0.8 / 3.3), 2);
    expect(cp[1]!.centerX).toBeCloseTo(430 + 350 * (1.8 / 3.3), 2);
    expect(cp[2]!.centerX).toBeCloseTo(430 + 350 * (2.8 / 3.3), 2);

    // Locked calm fill counts (light=6, heavy=8, ult=8) AND exact t=0 comfortFills - fullFills (2, 2, 0)
    for (const [tier, expectedCalmFills, expectedDelta] of [
      ['light', 6, 2],
      ['heavy', 8, 2],
      ['ultimate', 8, 0],
    ] as const) {
      const effT0 = makeEarthEffect({
        ageMs: 0,
        durationMs: 185,
        skillTier: tier,
        isHeavy: tier !== 'light',
        isDetonate: tier === 'ultimate',
        scale: 1.0,
        isDisadvantage: false,
      });
      const c0 = createG45Recorder(false);
      const f0 = createG45Recorder(false);
      drawElementProjectile(c0.ctx, effT0, optsStim);
      drawElementProjectile(f0.ctx, effT0, optsFull);
      expect(c0.fills.length, `calm ${tier} exact fills`).toBe(expectedCalmFills);
      expect(c0.fills.length - f0.fills.length, `t=0 ${tier} comfortFills - fullFills`).toBe(expectedDelta);
    }

    // 2. Zero Map.set Tier-2 alpha churn after warm-up
    const warm = createG45Recorder(false);
    for (const opts of [optsFull, optsStim, optsRm, optsBoth] as readonly ElementalDrawOptions[]) {
      for (const tier of ['light', 'heavy', 'ultimate'] as const) {
        drawElementProjectile(
          warm.ctx,
          makeEarthEffect({
            skillTier: tier,
            isHeavy: tier !== 'light',
            isDetonate: tier === 'ultimate',
            isDisadvantage: tier === 'light',
            color: tier === 'ultimate' ? PALETTE.amberBright : ELEMENT_COLORS.earth,
          }),
          opts,
        );
      }
    }
    const mapSetSpy = vi.spyOn(Map.prototype, 'set');
    try {
      const hot = createG45Recorder(false);
      for (const opts of [optsFull, optsStim, optsRm, optsBoth] as readonly ElementalDrawOptions[]) {
        for (const tier of ['light', 'heavy', 'ultimate'] as const) {
          drawElementProjectile(
            hot.ctx,
            makeEarthEffect({
              skillTier: tier,
              isHeavy: tier !== 'light',
              isDetonate: tier === 'ultimate',
              isDisadvantage: tier === 'light',
              color: tier === 'ultimate' ? PALETTE.amberBright : ELEMENT_COLORS.earth,
            }),
            opts,
          );
        }
      }
      expect(mapSetSpy, 'Moment G4.5 must incur 0 Map.set churn').not.toHaveBeenCalled();
    } finally {
      mapSetSpy.mockRestore();
    }

    // 3. End-to-end BattleVfxDirector at captureDelayMs=50ms (45ms hitstop + 5ms flight)
    const dir = new BattleVfxDirector({ reducedMotion: false, reducedStimulus: false, maxParticles: 0 });
    const ev: BattleEventView = {
      id: 'g45_e2e_dis',
      kind: 'hit',
      sourceId: 'ally_1',
      targetId: 'foe_1',
      value: 0,
      effectiveness: 'disadvantage',
      label: '盾 -16',
    };
    dir.trigger(ev, {
      sourcePos: BATTLE_STAGE_SLOTS.allyFront,
      targetPos: BATTLE_STAGE_SLOTS.foeFront,
      element: 'earth',
      skillTier: 'light',
      shieldAbsorbed: 18,
    });
    dir.update(0.05);
    const internals = dir as unknown as { stageEffects: Array<{ kind: string }> };
    internals.stageEffects = internals.stageEffects.filter((fx) => fx.kind === 'element_projectile');
    const e2eRec = createG45Recorder(false);
    dir.draw(e2eRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    assertClean(e2eRec, 'e2e earth light dis 50ms');
    const e2eFault = extractFaultStrokes(e2eRec);
    expect(e2eFault.ink.lineWidth, 'e2e fault ink >= 7.5px').toBeGreaterThanOrEqual(7.5 - 1e-4);
    expect(e2eFault.amber.lineWidth, 'e2e fault core >= 2.6px').toBeGreaterThanOrEqual(2.6 - 1e-4);
    const e2ePillars = measurePillars(e2eRec, groundY);
    expect(e2ePillars.length).toBe(3);
    expect(e2ePillars[0]!.height).toBeGreaterThanOrEqual(32);
    expect(e2ePillars[1]!.height).toBeGreaterThanOrEqual(40);
    expect(e2ePillars[2]!.height).toBeGreaterThanOrEqual(30);
    expect(e2ePillars[0]!.baseHalfW).toBeGreaterThanOrEqual(11);
    expect(e2ePillars[1]!.baseHalfW).toBeGreaterThanOrEqual(14);
    expect(e2ePillars[2]!.baseHalfW).toBeGreaterThanOrEqual(10);
  });
});
