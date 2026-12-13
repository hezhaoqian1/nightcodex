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

interface G46Recorder {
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

function createG46Recorder(minimal = false): G46Recorder {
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

  const pushSegment = (
    p0: Point2D,
    p1: Point2D,
    startDir?: Point2D | null,
    endDir?: Point2D | null,
  ): void => {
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

  const computeMiterTip = (
    prev: PathSegment,
    next: PathSegment,
    pad: number,
  ): SampledPoint | null => {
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

function assertClean(rec: G46Recorder, label: string): void {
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
  rec: G46Recorder,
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

function geometrySignature(rec: G46Recorder, includeLineWidth = true): string {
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

function makeBackRowEarthEffect(
  overrides: Partial<ElementalEffectView> = {},
): ElementalEffectView {
  const durationMs = overrides.durationMs ?? 145;
  return {
    ageMs: durationMs * 0.04,
    durationMs,
    x: BATTLE_STAGE_SLOTS.foeBackSlots[0].x,
    y: BATTLE_STAGE_SLOTS.foeBackSlots[0].y,
    sourceX: BATTLE_STAGE_SLOTS.allyFront.x,
    sourceY: BATTLE_STAGE_SLOTS.allyFront.y,
    color: ELEMENT_COLORS.earth,
    secondaryColor: PALETTE.amberBright,
    angle: 0,
    scale: 0.697,
    seedPhase: 0.4,
    isHeavy: false,
    element: 'earth',
    skillTier: 'light',
    isDetonate: false,
    isBackRow: true,
    isCrit: false,
    isDisadvantage: true,
    suppressCoreFlare: true,
    arcCurvature: 0,
    ...overrides,
  };
}

interface FaultStack {
  readonly ink: RecordedPaint;
  readonly earth: RecordedPaint;
  readonly lavaWall?: RecordedPaint;
  readonly topAmber: RecordedPaint;
  readonly pathStrokes: readonly RecordedPaint[];
}

function extractFaultStack(rec: G46Recorder): FaultStack {
  const anchor = rec.strokes.find(
    (s, i) =>
      i >= 2 &&
      s.pathId === rec.strokes[i - 1]!.pathId &&
      s.pathId === rec.strokes[i - 2]!.pathId &&
      isHexStyle(rec.strokes[i - 2]!.style, PALETTE.inkDeep) &&
      isHexStyle(rec.strokes[i - 1]!.style, PALETTE.elEarth) &&
      isHexStyle(s.style, PALETTE.amberBright) &&
      s.pts.length >= 6,
  );
  expect(anchor, 'must emit inkDeep -> elEarth -> amberBright tectonic fault stack').toBeDefined();
  const pathStrokes = rec.strokes.filter((s) => s.pathId === anchor!.pathId);
  const ink = pathStrokes.find((s) => isHexStyle(s.style, PALETTE.inkDeep))!;
  const earth = pathStrokes.find((s) => isHexStyle(s.style, PALETTE.elEarth))!;
  const lavaWall = pathStrokes.find((s) => isHexStyle(s.style, PALETTE.amberPrimary));
  const amberStrokes = pathStrokes.filter((s) => isHexStyle(s.style, PALETTE.amberBright));
  const topAmber = amberStrokes[amberStrokes.length - 1]!;
  return { ink, earth, lavaWall, topAmber, pathStrokes };
}

interface PillarMetrics {
  readonly centerX: number;
  readonly baseY: number;
  readonly minX: number;
  readonly maxX: number;
  readonly baseHalfW: number;
  readonly height: number;
}

function measureSlopedPillars(rec: G46Recorder): PillarMetrics[] {
  const outerBodies = rec.fills.filter((f) => f.pts.length === 6);
  return outerBodies.map((body) => {
    const baseY = Math.max(...body.pts.map((p) => p.y));
    const basePts = body.pts.filter((p) => Math.abs(p.y - baseY) < 0.05);
    const minX = Math.min(...basePts.map((p) => p.x));
    const maxX = Math.max(...basePts.map((p) => p.x));
    const topY = Math.min(...body.pts.map((p) => p.y));
    return {
      centerX: (minX + maxX) * 0.5,
      baseY,
      minX,
      maxX,
      baseHalfW: (maxX - minX) * 0.5,
      height: baseY - topY,
    };
  });
}

interface BaseCrackPair {
  readonly ink: RecordedPaint;
  readonly amber: RecordedPaint;
}

function extractBaseCracks(rec: G46Recorder): BaseCrackPair[] {
  const pairs: BaseCrackPair[] = [];
  for (let i = 1; i < rec.strokes.length; i += 1) {
    const prev = rec.strokes[i - 1]!;
    const cur = rec.strokes[i]!;
    if (
      prev.pathId === cur.pathId &&
      isHexStyle(prev.style, PALETTE.inkDeep) &&
      isHexStyle(cur.style, PALETTE.amberPrimary) &&
      cur.pts.length === 2 &&
      cur.segs.length === 1 &&
      !cur.closed &&
      !rec.strokes.some((o) => o.pathId === cur.pathId && isHexStyle(o.style, PALETTE.elEarth))
    ) {
      pairs.push({ ink: prev, amber: cur });
    }
  }
  return pairs;
}

describe('[R45][Moment G4.6a] Earth Back-Row 720p Molten Tectonic Fault, Massive Monolith Presence & Ground-Break Base Cracks', () => {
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

  it('real screenshot shot allyFront(430,312)->foeBack0(966,334) light disadvantage scale=0.697 t=0.04: emits bold molten fault (inkDeep>=8.6px, amberPrimary wall>=4.0px, amberBright core>=3.0px), 3 chunky monoliths (>=38/48/36px tall, >=13.5/16/14px half-base) with 2 stroke-only base cracks each, and target-side clustering', () => {
    const eff = makeBackRowEarthEffect({
      ageMs: 145 * 0.04,
      durationMs: 145,
      scale: 0.697,
      skillTier: 'light',
      isDisadvantage: true,
    });
    const fullRec = createG46Recorder(false);
    const calmRec = createG46Recorder(false);
    drawElementProjectile(fullRec.ctx, eff, optsFull);
    drawElementProjectile(calmRec.ctx, eff, optsStim);

    assertClean(fullRec, 'g46a back-row light dis scale=0.697 t=0.04 full');
    assertClean(calmRec, 'g46a back-row light dis scale=0.697 t=0.04 calm');
    expect(fullRec.curves(), 'straight back-row earth emits strictly 0 curves').toBe(0);
    expect(
      Math.max(0, ...fullRec.paints.map((p) => p.effectiveAlpha)),
      'subordinate projectile peak alpha <= 0.82',
    ).toBeLessThanOrEqual(0.82);

    // 1. Thickened molten tectonic fault chasm: inkDeep >= 8.6, elEarth >= 4.6, amberPrimary lava wall >= 4.0, amberBright core >= 3.0
    const fault = extractFaultStack(fullRec);
    expect(fault.ink.lineWidth, 'back-row fault inkDeep trench >= 8.6px').toBeGreaterThanOrEqual(8.6 - 1e-4);
    expect(fault.earth.lineWidth, 'back-row fault elEarth crust >= 4.6px').toBeGreaterThanOrEqual(4.6 - 1e-4);
    expect(fault.lavaWall, 'full mode layers PALETTE.amberPrimary molten lava slope wall on main fault').toBeDefined();
    expect(fault.lavaWall!.lineWidth, 'amberPrimary lava slope wall >= 4.0px').toBeGreaterThanOrEqual(4.0 - 1e-4);
    expect(fault.lavaWall!.lineWidth, 'amberPrimary lava wall stays strictly inside elEarth so faultPad never grows').toBeLessThan(
      fault.earth.lineWidth,
    );
    expect(fault.topAmber.lineWidth, 'amberBright molten core >= 3.0px').toBeGreaterThanOrEqual(3.0 - 1e-4);
    expect(fault.topAmber.lineWidth, 'amberBright core cleanly nested inside amberPrimary lava wall').toBeLessThan(
      fault.lavaWall!.lineWidth,
    );
    expect(
      fault.pathStrokes.indexOf(fault.lavaWall!),
      'amberPrimary lava wall sits strictly before topmost amberBright core',
    ).toBeLessThan(fault.pathStrokes.indexOf(fault.topAmber));
    expect(
      compositeContrastVsFloor(fault.topAmber.style, fault.topAmber.effectiveAlpha),
      'molten amberBright core contrast vs #101724 >= 5.5:1',
    ).toBeGreaterThanOrEqual(5.5);

    // 2. Exact 3 * 2 = 6 convex fills (0 new fills!)
    expect(fullRec.fills.length, 'exact 3 * 2 = 6 fills on back-row light earth').toBe(6);
    const outerBodies = fullRec.fills.filter((f) => f.pts.length === 6 && isHexStyle(f.style, PALETTE.elEarth));
    const litFacets = fullRec.fills.filter((f) => f.pts.length === 5 && isHexStyle(f.style, PALETTE.amberPrimary));
    expect(outerBodies.length).toBe(3);
    expect(litFacets.length).toBe(3);
    for (const poly of [...outerBodies, ...litFacets]) {
      expect(isConvexNonSelfIntersectingPolygon(poly.pts), 'monolith body & lit facet strictly convex').toBe(true);
    }

    // 3. All 3 chunky monoliths erupted at t=0.04 with massive 720p presence (>= 38 / 48 / 36px tall, >= 13.5 / 16 / 14px half-base)
    const fullPillars = measureSlopedPillars(fullRec);
    const calmPillars = measureSlopedPillars(calmRec);
    expect(fullPillars.length, 'all 3 monoliths erupted on dist=536.5px at t=0.04').toBe(3);
    expect(calmPillars.length).toBe(3);

    expect(fullPillars[0]!.height, '1st back-row monolith height >= 38px').toBeGreaterThanOrEqual(38);
    expect(fullPillars[1]!.height, '2nd back-row monolith height >= 48px').toBeGreaterThanOrEqual(48);
    expect(fullPillars[2]!.height, '3rd back-row monolith height >= 36px').toBeGreaterThanOrEqual(36);
    expect(fullPillars[0]!.baseHalfW, '1st back-row monolith half-base >= 13.5px').toBeGreaterThanOrEqual(13.5);
    expect(fullPillars[1]!.baseHalfW, '2nd back-row monolith half-base >= 16px').toBeGreaterThanOrEqual(16);
    expect(fullPillars[2]!.baseHalfW, '3rd back-row monolith half-base >= 14px').toBeGreaterThanOrEqual(14);
    for (const p of fullPillars) {
      expect(p.height, 'back-row monolith height respects maxPillarH=56').toBeLessThanOrEqual(56 + 1e-4);
      expect(p.baseHalfW, 'back-row monolith half-base respects maxBaseW=18').toBeLessThanOrEqual(18 + 1e-4);
    }

    // Long-span (dist > 450) target-zone clustering pulls early pillars toward enemy zone with clean non-overlapping bases
    expect(
      fullPillars[0]!.centerX,
      '1st monolith pulled significantly toward enemy zone on long-span back-row shot vs calm',
    ).toBeGreaterThan(calmPillars[0]!.centerX + 140);
    expect(
      fullPillars[1]!.centerX,
      '2nd monolith pulled toward enemy zone on long-span back-row shot vs calm',
    ).toBeGreaterThan(calmPillars[1]!.centerX + 65);
    expect(fullPillars[1]!.minX, '1st & 2nd monolith bases cleanly separated').toBeGreaterThan(
      fullPillars[0]!.maxX + 20,
    );
    expect(fullPillars[2]!.minX, '2nd & 3rd monolith bases cleanly separated').toBeGreaterThan(
      fullPillars[1]!.maxX + 20,
    );

    // 4. Exactly 2 stroke-only ground-break base cracks (inkDeep + amberPrimary) per monolith, bounded in [sy - 4, sy + 5] & y < 383
    const baseCracks = extractBaseCracks(fullRec);
    expect(baseCracks.length, 'exact 2 ground-break base cracks per monolith (3 * 2 = 6)').toBe(6);
    for (let idx = 0; idx < baseCracks.length; idx += 1) {
      const pair = baseCracks[idx]!;
      const pillar = fullPillars[Math.floor(idx / 2)]!;
      expect(pair.ink.lineWidth, 'base crack inkDeep strictly wider than amberPrimary seam').toBeGreaterThan(
        pair.amber.lineWidth + 1.5,
      );
      expect(pair.amber.lineWidth, 'base crack amberPrimary seam >= 1.5px').toBeGreaterThanOrEqual(1.5 - 1e-4);
      for (const pt of pair.amber.pts) {
        expect(pt.y, `base crack #${idx} stays >= sy - 4`).toBeGreaterThanOrEqual(pillar.baseY - 4 - 1e-4);
        expect(pt.y, `base crack #${idx} stays <= sy + 5`).toBeLessThanOrEqual(pillar.baseY + 5 + 1e-4);
      }
      for (const sp of pair.ink.samples) {
        if (sp.x + sp.pad >= 886) {
          expect(sp.y + sp.pad, `corridor base crack #${idx} stays < 383`).toBeLessThan(383);
          expect(sp.y - sp.pad, `corridor base crack #${idx} clears y=288`).toBeGreaterThan(288);
        }
      }
    }

    // 5. Monotonic emergence from t = 0 -> t = 0.04 -> t = 0.12 on back-row shot
    const recT0 = createG46Recorder(false);
    const recT12 = createG46Recorder(false);
    drawElementProjectile(recT0.ctx, makeBackRowEarthEffect({ ageMs: 0, durationMs: 145 }), optsFull);
    drawElementProjectile(recT12.ctx, makeBackRowEarthEffect({ ageMs: 145 * 0.12, durationMs: 145 }), optsFull);
    assertClean(recT0, 'back-row t=0');
    assertClean(recT12, 'back-row t=0.12');
    expect(recT0.fills.length, 't=0 back-row light starts with 2 pillars (4 fills)').toBe(4);
    expect(recT12.fills.length, 't=0.12 back-row light has all 3 pillars (6 fills)').toBe(6);
    const p12 = measureSlopedPillars(recT12);
    expect(p12[2]!.height, '3rd back-row monolith grows monotonically from t=0.04 to t=0.12').toBeGreaterThan(
      fullPillars[2]!.height + 8,
    );

    // 6. Real BattleVfxDirector end-to-end capture window (50ms = 45ms hitstop + 5ms flight) on allyFront -> foeBack0 light disadvantage
    const dir = new BattleVfxDirector({ reducedMotion: false, reducedStimulus: false, maxParticles: 0 });
    const ev: BattleEventView = {
      id: 'g46a_e2e_backrow_dis',
      kind: 'hit',
      sourceId: 'ally_1',
      targetId: 'foe_2',
      value: 0,
      effectiveness: 'disadvantage',
      label: '盾 -16',
    };
    dir.trigger(ev, {
      sourcePos: BATTLE_STAGE_SLOTS.allyFront,
      targetPos: BATTLE_STAGE_SLOTS.foeBackSlots[0],
      element: 'earth',
      skillTier: 'light',
      shieldAbsorbed: 18,
    });
    dir.update(0.05);
    const internals = dir as unknown as { stageEffects: Array<{ kind: string }> };
    internals.stageEffects = internals.stageEffects.filter((fx) => fx.kind === 'element_projectile');
    const e2eRec = createG46Recorder(false);
    dir.draw(e2eRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    assertClean(e2eRec, 'e2e back-row light dis 50ms');
    const e2eFault = extractFaultStack(e2eRec);
    expect(e2eFault.ink.lineWidth, 'e2e back-row inkDeep >= 8.6px').toBeGreaterThanOrEqual(8.6 - 1e-4);
    expect(e2eFault.lavaWall, 'e2e back-row emits amberPrimary molten lava wall').toBeDefined();
    expect(e2eFault.lavaWall!.lineWidth, 'e2e back-row amberPrimary lava wall >= 4.0px').toBeGreaterThanOrEqual(
      4.0 - 1e-4,
    );
    expect(e2eFault.topAmber.lineWidth, 'e2e back-row amberBright core >= 3.0px').toBeGreaterThanOrEqual(3.0 - 1e-4);
    const e2ePillars = measureSlopedPillars(e2eRec);
    expect(e2ePillars.length, 'e2e back-row erupts all 3 monoliths at 50ms capture').toBe(3);
    expect(e2ePillars[0]!.height, 'e2e 1st monolith >= 38px').toBeGreaterThanOrEqual(38);
    expect(e2ePillars[1]!.height, 'e2e 2nd monolith >= 44px').toBeGreaterThanOrEqual(44);
    expect(e2ePillars[2]!.height, 'e2e 3rd monolith >= 34px').toBeGreaterThanOrEqual(34);
    expect(extractBaseCracks(e2eRec).length, 'e2e back-row emits 6 base cracks').toBe(6);
  });

  it('enforces strict light < heavy < ultimate and strict disadvantage < neutral < advantage monotonicity across all back-row fault, lava-wall, crack, and monolith layers', () => {
    const tiers: readonly SkillVisualTier[] = ['light', 'heavy', 'ultimate'];
    const faultInkW: number[] = [];
    const faultEarthW: number[] = [];
    const faultLavaW: number[] = [];
    const faultCoreW: number[] = [];
    const peakHeightW: number[] = [];
    const meanBaseW: number[] = [];
    const crackCounts: number[] = [];
    const crackWidths: number[] = [];

    for (const tier of tiers) {
      const rec = createG46Recorder(false);
      drawElementProjectile(
        rec.ctx,
        makeBackRowEarthEffect({
          ageMs: 70,
          durationMs: 200,
          skillTier: tier,
          isHeavy: tier !== 'light',
          isDetonate: tier === 'ultimate',
          isDisadvantage: false,
          scale: 0.96,
        }),
        optsFull,
      );
      assertClean(rec, `back-row tier ${tier}`);
      const f = extractFaultStack(rec);
      expect(f.lavaWall).toBeDefined();
      faultInkW.push(f.ink.lineWidth);
      faultEarthW.push(f.earth.lineWidth);
      faultLavaW.push(f.lavaWall!.lineWidth);
      faultCoreW.push(f.topAmber.lineWidth);
      const pillars = measureSlopedPillars(rec);
      expect(pillars.length).toBe(tier === 'ultimate' ? 5 : tier === 'heavy' ? 4 : 3);
      peakHeightW.push(Math.max(...pillars.map((p) => p.height)));
      meanBaseW.push(pillars.reduce((acc, p) => acc + p.baseHalfW, 0) / pillars.length);
      const cracks = extractBaseCracks(rec);
      crackCounts.push(cracks.length);
      crackWidths.push(cracks[0]!.amber.lineWidth);
    }

    for (const series of [
      faultInkW,
      faultEarthW,
      faultLavaW,
      faultCoreW,
      peakHeightW,
      meanBaseW,
      crackCounts,
      crackWidths,
    ]) {
      expect(series[0]!).toBeLessThan(series[1]!);
      expect(series[1]!).toBeLessThan(series[2]!);
    }

    // Strict disadvantage < neutral < advantage at BOTH identical scale (0.85) & realistic back-row scales (0.697 / 0.85 / 0.96)
    for (const scales of [
      { label: 'same_scale_0.85', dis: 0.85, neu: 0.85, adv: 0.85 },
      { label: 'real_back_scales', dis: 0.697, neu: 0.85, adv: 0.96 },
    ] as const) {
      const disRec = createG46Recorder(false);
      const neuRec = createG46Recorder(false);
      const advRec = createG46Recorder(false);
      drawElementProjectile(
        disRec.ctx,
        makeBackRowEarthEffect({ isDisadvantage: true, scale: scales.dis }),
        optsFull,
      );
      drawElementProjectile(
        neuRec.ctx,
        makeBackRowEarthEffect({ isDisadvantage: false, scale: scales.neu }),
        optsFull,
      );
      drawElementProjectile(
        advRec.ctx,
        makeBackRowEarthEffect({
          isDisadvantage: false,
          color: PALETTE.amberBright,
          scale: scales.adv,
        }),
        optsFull,
      );

      const disF = extractFaultStack(disRec);
      const neuF = extractFaultStack(neuRec);
      const advF = extractFaultStack(advRec);
      expect(disF.lavaWall!.effectiveAlpha, `${scales.label}: lava wall dis < neu`).toBeLessThan(
        neuF.lavaWall!.effectiveAlpha,
      );
      expect(neuF.lavaWall!.effectiveAlpha, `${scales.label}: lava wall neu < adv`).toBeLessThan(
        advF.lavaWall!.effectiveAlpha,
      );
      expect(disF.topAmber.effectiveAlpha, `${scales.label}: molten core dis < neu`).toBeLessThan(
        neuF.topAmber.effectiveAlpha,
      );
      expect(neuF.topAmber.effectiveAlpha, `${scales.label}: molten core neu < adv`).toBeLessThan(
        advF.topAmber.effectiveAlpha,
      );

      const disCracks = extractBaseCracks(disRec);
      const neuCracks = extractBaseCracks(neuRec);
      const advCracks = extractBaseCracks(advRec);
      expect(disCracks[0]!.amber.effectiveAlpha, `${scales.label}: base crack dis < neu`).toBeLessThan(
        neuCracks[0]!.amber.effectiveAlpha,
      );
      expect(neuCracks[0]!.amber.effectiveAlpha, `${scales.label}: base crack neu < adv`).toBeLessThan(
        advCracks[0]!.amber.effectiveAlpha,
      );

      const disP = measureSlopedPillars(disRec);
      const neuP = measureSlopedPillars(neuRec);
      const advP = measureSlopedPillars(advRec);
      for (let i = 0; i < 3; i += 1) {
        expect(disP[i]!.height, `${scales.label} pillar[${i}] height dis < neu`).toBeLessThan(neuP[i]!.height);
        expect(neuP[i]!.height, `${scales.label} pillar[${i}] height neu < adv`).toBeLessThan(advP[i]!.height);
        expect(disP[i]!.baseHalfW, `${scales.label} pillar[${i}] baseW dis < neu`).toBeLessThan(neuP[i]!.baseHalfW);
        expect(neuP[i]!.baseHalfW, `${scales.label} pillar[${i}] baseW neu < adv`).toBeLessThan(advP[i]!.baseHalfW);
      }
    }
  });

  it('strictly guards all 13 enemy back-row corridors (288, 384) including miter tips, ally back-row (270, 370), [R40-2 v2][P1-2] (430,222)->(1156,222) maxY < 255.8, off-corridor y=180/440, and P1-3 short edge zigzags', () => {
    const tiers: readonly SkillVisualTier[] = ['light', 'heavy', 'ultimate'];
    let corridorChecked = 0;

    // 1. All 13 enemy back-row corridors at extreme scale=3.0 (straight & ±46 curved, full & minimal mocks)
    for (const tr of BACK_CORRIDOR_TRAJECTORIES) {
      for (const tier of tiers) {
        for (const arcCurvature of [0, -46, 46] as const) {
          for (const t of [0, 0.04, 0.25, 0.65] as const) {
            for (const minimal of [false, true] as const) {
              const eff = makeBackRowEarthEffect({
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
              const rec = createG46Recorder(minimal);
              drawElementProjectile(rec.ctx, eff, optsFull);
              const tag = `${tr.label} ${tier} curv=${arcCurvature} t=${t} min=${minimal}`;
              assertClean(rec, tag);
              if (arcCurvature === 0) {
                expect(rec.curves(), `${tag}: 0 curves`).toBe(0);
              }
              for (const xGate of [886, 890] as const) {
                const band = rec.samples.filter((sp) => sp.x + sp.pad >= xGate && sp.x - sp.pad <= 1280);
                if (band.length > 0) {
                  corridorChecked += 1;
                  const b = paintedBounds(rec, (sp) => sp.x + sp.pad >= xGate && sp.x - sp.pad <= 1280);
                  expect(b.minY, `${tag} x>=${xGate}: minY=${b.minY.toFixed(2)} clears y=288`).toBeGreaterThan(288);
                  expect(b.maxY, `${tag} x>=${xGate}: maxY=${b.maxY.toFixed(2)} clears y=384`).toBeLessThan(384);
                }
              }
            }
          }
        }
      }
    }
    expect(corridorChecked).toBeGreaterThan(1000);

    // 2. Ally back-row [3] badge corridor (270, 370) over x <= 320
    const allyPairs = [
      { label: 'allyBack1->foeFront', src: BATTLE_STAGE_SLOTS.allyBackSlots[1], dst: BATTLE_STAGE_SLOTS.foeFront, isBackRow: false, ts: [0.05, 0.15] as const },
      { label: 'foeFront->allyBack1', src: BATTLE_STAGE_SLOTS.foeFront, dst: BATTLE_STAGE_SLOTS.allyBackSlots[1], isBackRow: true, ts: [0.35, 0.65, 0.75] as const },
    ] as const;
    for (const pair of allyPairs) {
      for (const arcCurvature of [0, -46, 46] as const) {
        for (const t of pair.ts) {
          const rec = createG46Recorder(false);
          drawElementProjectile(
            rec.ctx,
            makeBackRowEarthEffect({
              ageMs: 200 * t,
              durationMs: 200,
              sourceX: pair.src.x,
              sourceY: pair.src.y,
              x: pair.dst.x,
              y: pair.dst.y,
              isBackRow: pair.isBackRow,
              scale: 1.28,
              skillTier: 'ultimate',
              isHeavy: true,
              isDetonate: true,
              isDisadvantage: false,
              arcCurvature,
            }),
            optsFull,
          );
          const tag = `${pair.label} curv=${arcCurvature} t=${t}`;
          assertClean(rec, tag);
          const b = paintedBounds(rec, (sp) => sp.x - sp.pad <= 320);
          expect(b.minY, `${tag}: clears y=270`).toBeGreaterThan(270);
          expect(b.maxY, `${tag}: clears [3] badge y=370`).toBeLessThan(370);
        }
      }
    }

    // 3. [R40-2 v2][P1-2] cross-boundary off-corridor (430,222)->(1156,222) across entire timeline: maxY < 255.8
    for (const t of [0, 0.04, 0.15, 0.35, 0.55, 0.75] as const) {
      for (const minimal of [false, true] as const) {
        const rec = createG46Recorder(minimal);
        drawElementProjectile(
          rec.ctx,
          makeBackRowEarthEffect({
            ageMs: 200 * t,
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
            arcCurvature: 0,
          }),
          optsFull,
        );
        const tag = `P1-2 (430,222)->(1156,222) t=${t} min=${minimal}`;
        assertClean(rec, tag);
        const right = rec.samples.filter((sp) => sp.x + sp.pad >= 886);
        if (right.length > 0) {
          const b = paintedBounds(rec, (sp) => sp.x + sp.pad >= 886);
          expect(b.maxY, `${tag}: maxY=${b.maxY.toFixed(2)} strictly clears [J] top y<255.8`).toBeLessThan(255.8);
        }
      }
    }

    // 4. Off-corridor (900, 180) & (900, 440) remain unclamped (no teleport)
    for (const offY of [180, 440] as const) {
      for (const arcCurvature of [0, -46, 46] as const) {
        const rec = createG46Recorder(false);
        drawElementProjectile(
          rec.ctx,
          makeBackRowEarthEffect({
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
            arcCurvature,
          }),
          optsFull,
        );
        assertClean(rec, `off-corridor y=${offY} curv=${arcCurvature}`);
        const b = paintedBounds(rec);
        if (offY === 180) {
          expect(b.maxY).toBeLessThan(245);
          expect(b.minY).toBeLessThan(180);
        } else {
          expect(b.minY).toBeGreaterThan(400);
          expect(b.maxY).toBeGreaterThan(455);
        }
      }
    }

    // 5. [R40-2 v2][P1-3] short corridor-edge zigzags strictly inside (288, 384)
    for (const c of [
      { label: 'lower_dx40', src: { x: 966, y: 358 }, dst: { x: 1006, y: 358 } },
      { label: 'upper_dx40', src: { x: 966, y: 275 }, dst: { x: 1006, y: 275 } },
    ] as const) {
      const rec = createG46Recorder(false);
      drawElementProjectile(
        rec.ctx,
        makeBackRowEarthEffect({
          ageMs: 50,
          durationMs: 200,
          sourceX: c.src.x,
          sourceY: c.src.y,
          x: c.dst.x,
          y: c.dst.y,
          isBackRow: true,
          scale: 1.28,
          skillTier: 'ultimate',
          isHeavy: true,
          isDetonate: true,
          isDisadvantage: false,
          arcCurvature: 0,
        }),
        optsFull,
      );
      assertClean(rec, `P1-3 ${c.label}`);
      const b = paintedBounds(rec, (sp) => sp.x + sp.pad >= 886);
      expect(b.minY, `P1-3 ${c.label}: clears y=288`).toBeGreaterThan(288);
      expect(b.maxY, `P1-3 ${c.label}: clears y=384`).toBeLessThan(384);
    }
  });

  it('keeps calm (reducedStimulus / reducedMotion) 100% bit-identical to locked baseline, preserves fx-r30 t=0 2/2/0 fill deltas, and incurs 0 Map.set churn', () => {
    const backEff = makeBackRowEarthEffect({
      ageMs: 145 * 0.04,
      durationMs: 145,
      scale: 0.697,
      skillTier: 'light',
      isDisadvantage: true,
    });

    const calmSteady = createG46Recorder(false);
    const calmLive = createG46Recorder(false);
    const calmLate = createG46Recorder(false);
    const rmRec = createG46Recorder(false);
    const bothRec = createG46Recorder(false);

    drawElementProjectile(calmSteady.ctx, { ...backEff, suppressCoreFlare: false }, optsStim);
    drawElementProjectile(calmLive.ctx, { ...backEff, suppressCoreFlare: true }, optsStim);
    drawElementProjectile(calmLate.ctx, { ...backEff, ageMs: 115, suppressCoreFlare: false }, optsStim);
    drawElementProjectile(rmRec.ctx, { ...backEff, suppressCoreFlare: false }, optsRm);
    drawElementProjectile(bothRec.ctx, { ...backEff, suppressCoreFlare: true }, optsBoth);

    assertClean(calmSteady, 'calm steady back-row');
    assertClean(calmLive, 'calm live back-row');
    assertClean(rmRec, 'rm back-row');
    assertClean(bothRec, 'both back-row');
    expect(geometrySignature(calmLive, true)).toBe(geometrySignature(calmSteady, true));
    expect(geometrySignature(calmLate, false)).toBe(geometrySignature(calmSteady, false));
    expect(geometrySignature(bothRec, true)).toBe(geometrySignature(rmRec, true));

    // Locked calm baseline: exact 3-stroke fault (no amberPrimary lava wall), 0 base cracks, 0 amberPrimary monolith fills
    const cf = extractFaultStack(calmSteady);
    expect(cf.lavaWall, 'calm emits NO amberPrimary fault lava wall').toBeUndefined();
    expect(cf.earth.lineWidth).toBeCloseTo(1.8, 4);
    expect(cf.ink.lineWidth).toBeCloseTo(4.6, 4);
    expect(cf.topAmber.lineWidth).toBeCloseTo(1.2, 4);
    expect(extractBaseCracks(calmSteady), 'calm emits 0 ground-break base cracks').toHaveLength(0);
    expect(calmSteady.fills.filter((f) => isHexStyle(f.style, PALETTE.amberPrimary))).toHaveLength(0);

    // Locked calm back-row pillar positions (rawFrac = (i+0.8)/3.3)
    const cp = measureSlopedPillars(calmSteady);
    expect(cp.length).toBe(3);
    expect(cp[0]!.centerX).toBeCloseTo(430 + 536 * (0.8 / 3.3), 2);
    expect(cp[1]!.centerX).toBeCloseTo(430 + 536 * (1.8 / 3.3), 2);
    expect(cp[2]!.centerX).toBeCloseTo(430 + 536 * (2.8 / 3.3), 2);

    // fx-r30 locked front-row dist=350 t=0 comfortFills - fullFills === [2, 2, 0]
    for (const [tier, expectedCalmFills, expectedDelta] of [
      ['light', 6, 2],
      ['heavy', 8, 2],
      ['ultimate', 8, 0],
    ] as const) {
      const frontT0 = makeBackRowEarthEffect({
        ageMs: 0,
        durationMs: 185,
        sourceX: BATTLE_STAGE_SLOTS.allyFront.x,
        sourceY: BATTLE_STAGE_SLOTS.allyFront.y,
        x: BATTLE_STAGE_SLOTS.foeFront.x,
        y: BATTLE_STAGE_SLOTS.foeFront.y,
        isBackRow: false,
        skillTier: tier,
        isHeavy: tier !== 'light',
        isDetonate: tier === 'ultimate',
        scale: 1.0,
        isDisadvantage: false,
      });
      const c0 = createG46Recorder(false);
      const f0 = createG46Recorder(false);
      drawElementProjectile(c0.ctx, frontT0, optsStim);
      drawElementProjectile(f0.ctx, frontT0, optsFull);
      expect(c0.fills.length, `front calm ${tier} exact fills`).toBe(expectedCalmFills);
      expect(c0.fills.length - f0.fills.length, `front t=0 ${tier} comfortFills - fullFills`).toBe(expectedDelta);
    }

    // Zero Tier-2 Map.set churn after warm-up across all modes, tiers, front & back rows
    const warm = createG46Recorder(false);
    const runSweep = (rec: G46Recorder): void => {
      for (const opts of [optsFull, optsStim, optsRm, optsBoth] as readonly ElementalDrawOptions[]) {
        for (const isBackRow of [false, true] as const) {
          for (const tier of ['light', 'heavy', 'ultimate'] as const) {
            drawElementProjectile(
              rec.ctx,
              makeBackRowEarthEffect({
                x: isBackRow ? BATTLE_STAGE_SLOTS.foeBackSlots[0].x : BATTLE_STAGE_SLOTS.foeFront.x,
                y: isBackRow ? BATTLE_STAGE_SLOTS.foeBackSlots[0].y : BATTLE_STAGE_SLOTS.foeFront.y,
                isBackRow,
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
      }
    };
    runSweep(warm);
    const mapSetSpy = vi.spyOn(Map.prototype, 'set');
    try {
      const hot = createG46Recorder(false);
      runSweep(hot);
      expect(mapSetSpy, 'Moment G4.6a must incur 0 Map.set churn').not.toHaveBeenCalled();
    } finally {
      mapSetSpy.mockRestore();
    }
  });
});
