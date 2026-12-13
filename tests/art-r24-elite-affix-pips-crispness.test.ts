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

import { findForbiddenTerm } from '../src/data/index';
import { hashVisualSeed } from '../src/render/coords';
import {
  classifyAffixVisualRole,
  disposeCreatureCaches,
  drawCreature,
  type CreatureRenderSpec,
} from '../src/render/creatures';
import { PALETTE } from '../src/render/palette';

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
  readonly stops: Array<{ readonly offset: number; readonly color: string }>;
  addColorStop(offset: number, color: string): void;
}

type PaintStyle = string | MockGradient;

interface CapturedArc {
  readonly cx: number;
  readonly cy: number;
  readonly r: number;
}

interface CapturedPaintEvent {
  readonly kind: 'fill' | 'stroke';
  readonly style: PaintStyle;
  readonly lineWidth: number;
  readonly lineJoin: string;
  readonly points: ReadonlyArray<readonly [number, number]>;
  readonly arcs: readonly CapturedArc[];
  readonly minX: number;
  readonly maxX: number;
  readonly minY: number;
  readonly maxY: number;
  readonly strokeMinX: number;
  readonly strokeMaxX: number;
  readonly strokeMinY: number;
  readonly strokeMaxY: number;
}

interface PipDrawCapture {
  readonly events: readonly CapturedPaintEvent[];
  readonly nonFiniteCalls: readonly string[];
  readonly saveDepth: number;
  readonly minSaveDepth: number;
  readonly digest: string;
}

function captureCreatureDraw(
  spec: CreatureRenderSpec,
  cx: number,
  cy: number,
  size: number,
  timeSec = 0,
): PipDrawCapture {
  const events: CapturedPaintEvent[] = [];
  const nonFiniteCalls: string[] = [];
  const streamOps: string[] = [];

  let m: Matrix2D = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };
  let fillStyle: PaintStyle = PALETTE.inkDeep;
  let strokeStyle: PaintStyle = PALETTE.inkDeep;
  let globalAlpha = 1;
  let lineWidth = 1;
  let lineCap = 'butt';
  let lineJoin = 'miter';
  let miterLimit = 10;
  let globalCompositeOperation = 'source-over';
  let saveDepth = 0;
  let minSaveDepth = 0;

  let curPoints: Array<readonly [number, number]> = [];
  let curArcs: CapturedArc[] = [];
  let curTokens: string[] = [];

  const stack: Array<{
    m: Matrix2D;
    fillStyle: PaintStyle;
    strokeStyle: PaintStyle;
    globalAlpha: number;
    lineWidth: number;
    lineCap: string;
    lineJoin: string;
    miterLimit: number;
    globalCompositeOperation: string;
  }> = [];

  const checkFinite = (label: string, vals: readonly number[]): void => {
    for (let i = 0; i < vals.length; i += 1) {
      const v = vals[i];
      if (v === undefined || !Number.isFinite(v)) {
        nonFiniteCalls.push(`${label}[${i}]=${String(v)}`);
      }
    }
  };

  const toWorld = (lx: number, ly: number): readonly [number, number] => [
    m.a * lx + m.c * ly + m.e,
    m.b * lx + m.d * ly + m.f,
  ];

  const fmt = (n: number): string => (Math.abs(n) < 1e-6 ? '0.000' : n.toFixed(3));

  const commit = (kind: 'fill' | 'stroke', style: PaintStyle): void => {
    let minX = Number.POSITIVE_INFINITY;
    let maxX = Number.NEGATIVE_INFINITY;
    let minY = Number.POSITIVE_INFINITY;
    let maxY = Number.NEGATIVE_INFINITY;

    const sx = Math.hypot(m.a, m.b);
    const sy = Math.hypot(m.c, m.d);
    const padX = kind === 'stroke' ? lineWidth * Math.max(0.001, sx) * 0.5 : 0;
    const padY = kind === 'stroke' ? lineWidth * Math.max(0.001, sy) * 0.5 : 0;

    for (const [wx, wy] of curPoints) {
      if (wx < minX) minX = wx;
      if (wx > maxX) maxX = wx;
      if (wy < minY) minY = wy;
      if (wy > maxY) maxY = wy;
    }

    for (const arc of curArcs) {
      if (arc.cx - arc.r < minX) minX = arc.cx - arc.r;
      if (arc.cx + arc.r > maxX) maxX = arc.cx + arc.r;
      if (arc.cy - arc.r < minY) minY = arc.cy - arc.r;
      if (arc.cy + arc.r > maxY) maxY = arc.cy + arc.r;
    }

    const styleSig =
      typeof style === 'string'
        ? style
        : `${style.kind}(${style.stops.map((s) => `${s.offset}:${s.color}`).join(',')})`;
    streamOps.push(
      `${kind}|${styleSig}|lw=${fmt(lineWidth)}|lj=${lineJoin}|a=${fmt(globalAlpha)}|${curTokens.join(';')}`,
    );

    events.push({
      kind,
      style,
      lineWidth,
      lineJoin,
      points: [...curPoints],
      arcs: [...curArcs],
      minX,
      maxX,
      minY,
      maxY,
      strokeMinX: minX - padX,
      strokeMaxX: maxX + padX,
      strokeMinY: minY - padY,
      strokeMaxY: maxY + padY,
    });
  };

  const makeGrad = (kind: 'linear' | 'radial', coords: readonly number[]): MockGradient => {
    checkFinite(`${kind}Gradient`, coords);
    const stops: Array<{ readonly offset: number; readonly color: string }> = [];
    return {
      kind,
      stops,
      addColorStop(offset: number, color: string): void {
        checkFinite('addColorStop', [offset]);
        stops.push({ offset, color });
      },
    };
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
    get globalAlpha(): number {
      return globalAlpha;
    },
    set globalAlpha(v: number) {
      checkFinite('globalAlpha', [v]);
      globalAlpha = v;
    },
    get lineWidth(): number {
      return lineWidth;
    },
    set lineWidth(v: number) {
      checkFinite('lineWidth', [v]);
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
      checkFinite('miterLimit', [v]);
      miterLimit = v;
    },
    get globalCompositeOperation(): string {
      return globalCompositeOperation;
    },
    set globalCompositeOperation(v: string) {
      globalCompositeOperation = v;
    },
    save(): void {
      saveDepth += 1;
      stack.push({
        m: { ...m },
        fillStyle,
        strokeStyle,
        globalAlpha,
        lineWidth,
        lineCap,
        lineJoin,
        miterLimit,
        globalCompositeOperation,
      });
    },
    restore(): void {
      saveDepth -= 1;
      if (saveDepth < minSaveDepth) minSaveDepth = saveDepth;
      const prev = stack.pop();
      if (prev !== undefined) {
        m = prev.m;
        fillStyle = prev.fillStyle;
        strokeStyle = prev.strokeStyle;
        globalAlpha = prev.globalAlpha;
        lineWidth = prev.lineWidth;
        lineCap = prev.lineCap;
        lineJoin = prev.lineJoin;
        miterLimit = prev.miterLimit;
        globalCompositeOperation = prev.globalCompositeOperation;
      }
    },
    translate(tx: number, ty: number): void {
      checkFinite('translate', [tx, ty]);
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
      checkFinite('scale', [sx, sy]);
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
      checkFinite('rotate', [rad]);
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
    getTransform: () => ({ ...m }),
    setLineDash(segs: readonly number[]): void {
      checkFinite('setLineDash', segs);
    },
    beginPath(): void {
      curPoints = [];
      curArcs = [];
      curTokens = [];
    },
    closePath(): void {
      curTokens.push('Z');
    },
    moveTo(x: number, y: number): void {
      checkFinite('moveTo', [x, y]);
      const pt = toWorld(x, y);
      curPoints.push(pt);
      curTokens.push(`M(${fmt(pt[0])},${fmt(pt[1])})`);
    },
    lineTo(x: number, y: number): void {
      checkFinite('lineTo', [x, y]);
      const pt = toWorld(x, y);
      curPoints.push(pt);
      curTokens.push(`L(${fmt(pt[0])},${fmt(pt[1])})`);
    },
    quadraticCurveTo(cpx: number, cpy: number, x: number, y: number): void {
      checkFinite('quadraticCurveTo', [cpx, cpy, x, y]);
      const p1 = toWorld(cpx, cpy);
      const p2 = toWorld(x, y);
      curPoints.push(p1, p2);
      curTokens.push(`Q(${fmt(p1[0])},${fmt(p1[1])};${fmt(p2[0])},${fmt(p2[1])})`);
    },
    bezierCurveTo(
      cp1x: number,
      cp1y: number,
      cp2x: number,
      cp2y: number,
      x: number,
      y: number,
    ): void {
      checkFinite('bezierCurveTo', [cp1x, cp1y, cp2x, cp2y, x, y]);
      const p1 = toWorld(cp1x, cp1y);
      const p2 = toWorld(cp2x, cp2y);
      const p3 = toWorld(x, y);
      curPoints.push(p1, p2, p3);
      curTokens.push(
        `C(${fmt(p1[0])},${fmt(p1[1])};${fmt(p2[0])},${fmt(p2[1])};${fmt(p3[0])},${fmt(p3[1])})`,
      );
    },
    arc(x: number, y: number, r: number, sa: number, ea: number): void {
      checkFinite('arc', [x, y, r, sa, ea]);
      const [wx, wy] = toWorld(x, y);
      const wr = Math.abs(r) * Math.max(Math.hypot(m.a, m.b), Math.hypot(m.c, m.d));
      curArcs.push({ cx: wx, cy: wy, r: wr });
      curPoints.push([wx - wr, wy], [wx + wr, wy], [wx, wy - wr], [wx, wy + wr]);
      curTokens.push(`A(${fmt(wx)},${fmt(wy)},${fmt(wr)})`);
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
      checkFinite('ellipse', [x, y, rx, ry, rot, sa, ea]);
      const [wx, wy] = toWorld(x, y);
      const wrx = Math.abs(rx) * Math.hypot(m.a, m.b);
      const wry = Math.abs(ry) * Math.hypot(m.c, m.d);
      curPoints.push([wx - wrx, wy], [wx + wrx, wy], [wx, wy - wry], [wx, wy + wry]);
      curTokens.push(`E(${fmt(wx)},${fmt(wy)},${fmt(wrx)},${fmt(wry)})`);
    },
    rect(x: number, y: number, w: number, h: number): void {
      checkFinite('rect', [x, y, w, h]);
      const p0 = toWorld(x, y);
      const p1 = toWorld(x + w, y + h);
      curPoints.push(p0, p1);
      curTokens.push(`R(${fmt(p0[0])},${fmt(p0[1])};${fmt(p1[0])},${fmt(p1[1])})`);
    },
    fill(): void {
      commit('fill', fillStyle);
    },
    stroke(): void {
      commit('stroke', strokeStyle);
    },
    createLinearGradient(x0: number, y0: number, x1: number, y1: number): MockGradient {
      return makeGrad('linear', [x0, y0, x1, y1]);
    },
    createRadialGradient(
      x0: number,
      y0: number,
      r0: number,
      x1: number,
      y1: number,
      r1: number,
    ): MockGradient {
      return makeGrad('radial', [x0, y0, r0, x1, y1, r1]);
    },
  } as unknown as CanvasRenderingContext2D;

  drawCreature(ctx, spec, cx, cy, size, timeSec);
  const digest = crypto.createHash('sha256').update(streamOps.join('\n')).digest('hex').slice(0, 24);
  return { events, nonFiniteCalls, saveDepth, minSaveDepth, digest };
}

function polygonArea(pts: ReadonlyArray<readonly [number, number]>): number {
  if (pts.length < 3) return 0;
  let sum = 0;
  for (let i = 0; i < pts.length; i += 1) {
    const [x1, y1] = pts[i]!;
    const [x2, y2] = pts[(i + 1) % pts.length]!;
    sum += x1 * y2 - x2 * y1;
  }
  return Math.abs(sum) * 0.5;
}

function pointInPolygon(x: number, y: number, pts: ReadonlyArray<readonly [number, number]>): boolean {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const [xi, yi] = pts[i]!;
    const [xj, yj] = pts[j]!;
    const intersect = yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

function pointToSegmentDistance(
  px: number,
  py: number,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
): number {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const lenSq = dx * dx + dy * dy;
  const t = lenSq === 0 ? 0 : Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / lenSq));
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
}

function segmentsProperlyIntersect(
  a: readonly [number, number],
  b: readonly [number, number],
  c: readonly [number, number],
  d: readonly [number, number],
): boolean {
  const ccw = (
    p: readonly [number, number],
    q: readonly [number, number],
    r: readonly [number, number],
  ): number => (r[1] - p[1]) * (q[0] - p[0]) - (q[1] - p[1]) * (r[0] - p[0]);
  const d1 = ccw(a, b, c);
  const d2 = ccw(a, b, d);
  const d3 = ccw(c, d, a);
  const d4 = ccw(c, d, b);
  return ((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0));
}

function bidirectionalPolygonClearance(
  innerPts: ReadonlyArray<readonly [number, number]>,
  outerPts: ReadonlyArray<readonly [number, number]>,
): {
  readonly minInnerVertToOuterEdge: number;
  readonly minOuterVertToInnerEdge: number;
  readonly edgeCrossings: number;
} {
  let minInnerVertToOuterEdge = Number.POSITIVE_INFINITY;
  for (let i = 0; i < innerPts.length; i += 1) {
    const [ix, iy] = innerPts[i]!;
    for (let j = 0; j < outerPts.length; j += 1) {
      const [x1, y1] = outerPts[j]!;
      const [x2, y2] = outerPts[(j + 1) % outerPts.length]!;
      const dist = pointToSegmentDistance(ix, iy, x1, y1, x2, y2);
      if (dist < minInnerVertToOuterEdge) minInnerVertToOuterEdge = dist;
    }
  }

  let minOuterVertToInnerEdge = Number.POSITIVE_INFINITY;
  for (let j = 0; j < outerPts.length; j += 1) {
    const [ox, oy] = outerPts[j]!;
    for (let i = 0; i < innerPts.length; i += 1) {
      const [x1, y1] = innerPts[i]!;
      const [x2, y2] = innerPts[(i + 1) % innerPts.length]!;
      const dist = pointToSegmentDistance(ox, oy, x1, y1, x2, y2);
      if (dist < minOuterVertToInnerEdge) minOuterVertToInnerEdge = dist;
    }
  }

  let edgeCrossings = 0;
  for (let i = 0; i < innerPts.length; i += 1) {
    const a = innerPts[i]!;
    const b = innerPts[(i + 1) % innerPts.length]!;
    for (let j = 0; j < outerPts.length; j += 1) {
      const c = outerPts[j]!;
      const d = outerPts[(j + 1) % outerPts.length]!;
      if (segmentsProperlyIntersect(a, b, c, d)) edgeCrossings += 1;
    }
  }

  return { minInnerVertToOuterEdge, minOuterVertToInnerEdge, edgeCrossings };
}

function minPointToPolygonBoundaryDistance(
  cx: number,
  cy: number,
  polyPts: ReadonlyArray<readonly [number, number]>,
): number {
  let minDist = Number.POSITIVE_INFINITY;
  for (let i = 0; i < polyPts.length; i += 1) {
    const [x1, y1] = polyPts[i]!;
    const [x2, y2] = polyPts[(i + 1) % polyPts.length]!;
    const dist = pointToSegmentDistance(cx, cy, x1, y1, x2, y2);
    if (dist < minDist) minDist = dist;
  }
  return minDist;
}

function peakBobTimeSec(affixId: string, slotIndex: 0 | 1, sign: 1 | -1): number {
  const hashMod = hashVisualSeed(affixId) % 17;
  const targetPhase = sign === 1 ? Math.PI * 0.5 : -Math.PI * 0.5;
  const basePhase = slotIndex * 2.1 + hashMod;
  const k = Math.ceil((basePhase - targetPhase) / (Math.PI * 2));
  return (targetPhase + k * Math.PI * 2 - basePhase) / 2.3;
}

const BASE_ELITE_SPEC: CreatureRenderSpec = {
  speciesId: 'seal_stele',
  clan: 'seal',
  element: 'earth',
  facing: 'left',
};

const ROLE_CASES = [
  {
    name: 'guard',
    affixId: 'affix_stone_shell',
    role: 0 as const,
    coreColor: PALETTE.allyTeal,
    outerHeightToR: 2.26, // 1.12 + 1.14
  },
  {
    name: 'strike',
    affixId: 'affix_ember_fang',
    role: 1 as const,
    coreColor: PALETTE.dangerCoral,
    outerHeightToR: 2.32, // 1.24 + 1.08
  },
  {
    name: 'swift',
    affixId: 'affix_night_stride',
    role: 2 as const,
    coreColor: PALETTE.jadeBright,
    outerHeightToR: 2.1, // 1.18 + 0.92
  },
  {
    name: 'control',
    affixId: 'affix_mute_seal',
    role: 3 as const,
    coreColor: PALETTE.weaknessViolet,
    outerHeightToR: 1.88, // 0.94 + 0.94
  },
] as const;

afterEach(() => {
  disposeCreatureCaches();
  vi.restoreAllMocks();
});

describe('Stage 7 R24B: Elite Affix Pips 1x Crispness & Safe Geometry Contract', () => {
  for (const tc of ROLE_CASES) {
    it(`enforces pipRadius >= 3.2 and multi-pixel inner semantic core geometry for ${tc.name} (${tc.affixId}) at 64px and 84px`, () => {
      expect(classifyAffixVisualRole(tc.affixId)).toBe(tc.role);

      for (const size of [64, 84] as const) {
        const cx = size * 0.5;
        const cy = size * 0.5;
        const base = captureCreatureDraw(BASE_ELITE_SPEC, cx, cy, size, 0);
        const elite = captureCreatureDraw(
          { ...BASE_ELITE_SPEC, affixes: [tc.affixId] },
          cx,
          cy,
          size,
          0,
        );
        expect(elite.saveDepth).toBe(0);
        expect(elite.minSaveDepth).toBe(0);
        expect(elite.nonFiniteCalls).toEqual([]);

        const pipEvents = elite.events.slice(base.events.length);
        expect(pipEvents.length, `${tc.name}@${size}px pip event count`).toBe(
          tc.role === 3 ? 4 : 3,
        );

        const outerFill = pipEvents[0]!;
        const outerStroke = pipEvents[1]!;
        expect(outerFill.kind).toBe('fill');
        expect(outerFill.style).toBe(PALETTE.inkDeep);
        expect(outerStroke.kind).toBe('stroke');

        const outerHeight = outerFill.maxY - outerFill.minY;
        const inferredPipRadius = outerHeight / tc.outerHeightToR;
        expect(
          inferredPipRadius,
          `${tc.name}@${size}px inferred pipRadius must be >= 3.2px`,
        ).toBeGreaterThanOrEqual(3.2);

        if (tc.role === 0) {
          // Guard inner hexagon: width >= 3.4px & area >= 7.0px^2
          const core = pipEvents[2]!;
          expect(core.kind).toBe('fill');
          expect(core.style).toBe(PALETTE.allyTeal);
          const width = core.maxX - core.minX;
          const area = polygonArea(core.points);
          expect(width, `guard@${size}px inner hex width >= 3.4px`).toBeGreaterThanOrEqual(3.4);
          expect(area, `guard@${size}px inner hex area >= 7.0px^2`).toBeGreaterThanOrEqual(7.0);
          for (const [x, y] of core.points) {
            expect(pointInPolygon(x, y, outerFill.points)).toBe(true);
          }
        } else if (tc.role === 1) {
          // Strike inner spear-diamond: width >= 2.9px & height >= 4.7px
          const core = pipEvents[2]!;
          expect(core.kind).toBe('fill');
          expect(core.style).toBe(PALETTE.dangerCoral);
          const width = core.maxX - core.minX;
          const height = core.maxY - core.minY;
          expect(width, `strike@${size}px inner diamond width >= 2.9px`).toBeGreaterThanOrEqual(2.9);
          expect(height, `strike@${size}px inner diamond height >= 4.7px`).toBeGreaterThanOrEqual(4.7);
          for (const [x, y] of core.points) {
            expect(pointInPolygon(x, y, outerFill.points)).toBe(true);
          }
        } else if (tc.role === 2) {
          // Swift inner wing chevron: centerline vertical thickness >= 2.0px & area >= 6.2px^2
          const core = pipEvents[2]!;
          expect(core.kind).toBe('fill');
          expect(core.style).toBe(PALETTE.jadeBright);
          expect(core.points.length).toBeGreaterThanOrEqual(4);
          const apexY = core.points[0]![1];
          const centerNotchIndex = Math.floor(core.points.length / 2);
          const notchY = core.points[centerNotchIndex]![1];
          const centerThickness = notchY - apexY;
          const area = polygonArea(core.points);
          expect(
            centerThickness,
            `swift@${size}px chevron vertical thickness >= 2.0px`,
          ).toBeGreaterThanOrEqual(2.0);
          expect(area, `swift@${size}px chevron area >= 6.2px^2`).toBeGreaterThanOrEqual(6.2);
          for (const [x, y] of core.points) {
            expect(pointInPolygon(x, y, outerFill.points)).toBe(true);
          }
        } else {
          // Control inner ring radius >= 1.4px & center dot radius >= 0.9px
          const ring = pipEvents[2]!;
          const dot = pipEvents[3]!;
          expect(ring.kind).toBe('stroke');
          expect(ring.style).toBe(PALETTE.weaknessViolet);
          expect(dot.kind).toBe('fill');
          expect(dot.style).toBe(PALETTE.weaknessViolet);
          expect(ring.arcs.length).toBe(1);
          expect(dot.arcs.length).toBe(1);
          const ringR = ring.arcs[0]!.r;
          const dotR = dot.arcs[0]!.r;
          expect(ringR, `control@${size}px ring radius >= 1.4px`).toBeGreaterThanOrEqual(1.4);
          expect(dotR, `control@${size}px dot radius >= 0.9px`).toBeGreaterThanOrEqual(0.9);
          expect(ring.strokeMinX).toBeGreaterThan(outerFill.minX);
          expect(ring.strokeMaxX).toBeLessThan(outerFill.maxX);
          expect(ring.strokeMinY).toBeGreaterThan(outerFill.minY);
          expect(ring.strokeMaxY).toBeLessThan(outerFill.maxY);
        }
      }
    });
  }

  for (const tc of ROLE_CASES) {
    it(`enforces exact bidirectional inner-core to outer-border stroke clearance (>= borderHalf + 0.05px) for ${tc.name} across 64/84/96/128px`, () => {
      const sizes = [64, 84, 96, 128] as const;

      for (const size of sizes) {
        const cx = size * 0.5;
        const cy = size * 0.5;
        const base = captureCreatureDraw(BASE_ELITE_SPEC, cx, cy, size, 0);
        const elite = captureCreatureDraw(
          { ...BASE_ELITE_SPEC, affixes: [tc.affixId] },
          cx,
          cy,
          size,
          0,
        );
        const pipEvents = elite.events.slice(base.events.length);
        const outerFill = pipEvents[0]!;
        const outerStroke = pipEvents[1]!;
        const borderHalf = outerStroke.lineWidth * 0.5;
        expect(borderHalf, `${tc.name}@${size}px borderHalf must be positive`).toBeGreaterThan(0);

        if (tc.role === 3) {
          // Control: outer edge of stroked inner ring must clear inner edge of chamfered outer border
          const ring = pipEvents[2]!;
          const dot = pipEvents[3]!;
          const ringArc = ring.arcs[0]!;
          const dotArc = dot.arcs[0]!;
          const ringHalf = ring.lineWidth * 0.5;
          const centerToOuterEdge = minPointToPolygonBoundaryDistance(
            ringArc.cx,
            ringArc.cy,
            outerFill.points,
          );
          const ringOuterEdgeToOuterBorderCenterline = centerToOuterEdge - (ringArc.r + ringHalf);
          expect(
            ringOuterEdgeToOuterBorderCenterline,
            `control@${size}px stroked ring-to-outer-border clearance (dist=${ringOuterEdgeToOuterBorderCenterline.toFixed(4)}px vs borderHalf=${borderHalf.toFixed(4)}px)`,
          ).toBeGreaterThanOrEqual(borderHalf + 0.05);

          const ringInnerGapToDot = ringArc.r - ringHalf - dotArc.r;
          expect(
            ringInnerGapToDot,
            `control@${size}px inner ring-to-dot gap must remain cleanly positive`,
          ).toBeGreaterThanOrEqual(0.2);
        } else {
          const core = pipEvents[2]!;
          for (const [x, y] of core.points) {
            expect(pointInPolygon(x, y, outerFill.points)).toBe(true);
          }
          const clearance = bidirectionalPolygonClearance(core.points, outerFill.points);
          expect(
            clearance.edgeCrossings,
            `${tc.name}@${size}px inner core and outer border must not intersect`,
          ).toBe(0);
          expect(
            clearance.minInnerVertToOuterEdge,
            `${tc.name}@${size}px dist(innerVert, outerEdge)=${clearance.minInnerVertToOuterEdge.toFixed(4)}px must be >= borderHalf(${borderHalf.toFixed(4)}px) + 0.05px`,
          ).toBeGreaterThanOrEqual(borderHalf + 0.05);
          expect(
            clearance.minOuterVertToInnerEdge,
            `${tc.name}@${size}px dist(outerVert, innerEdge)=${clearance.minOuterVertToInnerEdge.toFixed(4)}px must be >= borderHalf(${borderHalf.toFixed(4)}px) + 0.05px`,
          ).toBeGreaterThanOrEqual(borderHalf + 0.05);
        }
      }
    });
  }

  it('keeps all 4 roles in slots 0 and 1 strictly inside [-size/2 + 1.5, +size/2 - 1.5] across 64/84/96/128px at peak bob (sin = +/-1) and both facings with zero slot overlap', () => {
    const sizes = [64, 84, 96, 128] as const;

    for (const facing of ['right', 'left'] as const) {
      const baseSpec: CreatureRenderSpec = { ...BASE_ELITE_SPEC, facing };
      for (const size of sizes) {
        const cx = size * 0.5;
        const cy = size * 0.5;
        const minSafe = 1.5;
        const maxSafe = size - 1.5;

        for (let i = 0; i < ROLE_CASES.length; i += 1) {
          const slot0 = ROLE_CASES[i]!;
          const slot1 = ROLE_CASES[(i + 1) % ROLE_CASES.length]!;
          const sampleTimes = [
            peakBobTimeSec(slot0.affixId, 0, 1),
            peakBobTimeSec(slot0.affixId, 0, -1),
            peakBobTimeSec(slot1.affixId, 1, 1),
            peakBobTimeSec(slot1.affixId, 1, -1),
          ];

          for (const t of sampleTimes) {
            const base = captureCreatureDraw(baseSpec, cx, cy, size, t);
            const dual = captureCreatureDraw(
              { ...baseSpec, affixes: [slot0.affixId, slot1.affixId] },
              cx,
              cy,
              size,
              t,
            );
            expect(dual.saveDepth).toBe(0);
            expect(dual.nonFiniteCalls).toEqual([]);

            const pipEvents = dual.events.slice(base.events.length);
            const slot0Count = slot0.role === 3 ? 4 : 3;
            const slot1Count = slot1.role === 3 ? 4 : 3;
            expect(pipEvents.length).toBe(slot0Count + slot1Count);

            const slot0Events = pipEvents.slice(0, slot0Count);
            const slot1Events = pipEvents.slice(slot0Count);

            let slot0MinX = Number.POSITIVE_INFINITY;
            let slot0MaxX = Number.NEGATIVE_INFINITY;
            let slot1MinX = Number.POSITIVE_INFINITY;
            let slot1MaxX = Number.NEGATIVE_INFINITY;

            for (const ev of slot0Events) {
              expect(ev.strokeMinX, `${slot0.name}@${size}px(${facing}) slot0 strokeMinX`).toBeGreaterThanOrEqual(minSafe);
              expect(ev.strokeMaxX, `${slot0.name}@${size}px(${facing}) slot0 strokeMaxX`).toBeLessThanOrEqual(maxSafe);
              expect(ev.strokeMinY, `${slot0.name}@${size}px(${facing}) slot0 strokeMinY`).toBeGreaterThanOrEqual(minSafe);
              expect(ev.strokeMaxY, `${slot0.name}@${size}px(${facing}) slot0 strokeMaxY`).toBeLessThanOrEqual(maxSafe);
              if (ev.strokeMinX < slot0MinX) slot0MinX = ev.strokeMinX;
              if (ev.strokeMaxX > slot0MaxX) slot0MaxX = ev.strokeMaxX;
            }

            for (const ev of slot1Events) {
              expect(ev.strokeMinX, `${slot1.name}@${size}px(${facing}) slot1 strokeMinX`).toBeGreaterThanOrEqual(minSafe);
              expect(ev.strokeMaxX, `${slot1.name}@${size}px(${facing}) slot1 strokeMaxX`).toBeLessThanOrEqual(maxSafe);
              expect(ev.strokeMinY, `${slot1.name}@${size}px(${facing}) slot1 strokeMinY`).toBeGreaterThanOrEqual(minSafe);
              expect(ev.strokeMaxY, `${slot1.name}@${size}px(${facing}) slot1 strokeMaxY`).toBeLessThanOrEqual(maxSafe);
              if (ev.strokeMinX < slot1MinX) slot1MinX = ev.strokeMinX;
              if (ev.strokeMaxX > slot1MaxX) slot1MaxX = ev.strokeMaxX;
            }

            const horizSeparation = Math.max(slot1MinX - slot0MaxX, slot0MinX - slot1MaxX);
            expect(
              horizSeparation,
              `${slot0.name}+${slot1.name}@${size}px(${facing}) slot separation must remain positive (zero overlap)`,
            ).toBeGreaterThan(size * 0.4);
          }
        }
      }
    }
  });

  it('maintains 6/6 pairwise monochrome silhouette distinctness for both outer badges and inner cores across all 4 roles', () => {
    const size = 84;
    const cx = size * 0.5;
    const cy = size * 0.5;
    const base = captureCreatureDraw(BASE_ELITE_SPEC, cx, cy, size, 0);

    const normalizeMonochromeEvent = (ev: CapturedPaintEvent, centerX: number, centerY: number): string => {
      if (ev.arcs.length > 0) {
        const arcSig = ev.arcs
          .map(
            (a) =>
              `A(${Math.round((a.cx - centerX) * 4)},${Math.round((a.cy - centerY) * 4)},${Math.round(a.r * 4)})`,
          )
          .join(';');
        return `${ev.kind}:${arcSig}`;
      }
      const ptSig = ev.points
        .map(([wx, wy]) => `${Math.round((wx - centerX) * 4)},${Math.round((wy - centerY) * 4)}`)
        .join(';');
      return `${ev.kind}:P${ev.points.length}:${ptSig}`;
    };

    const signatures: Array<{
      readonly name: string;
      readonly outerSig: string;
      readonly innerSig: string;
      readonly combinedSig: string;
    }> = [];

    for (const tc of ROLE_CASES) {
      const cap = captureCreatureDraw({ ...BASE_ELITE_SPEC, affixes: [tc.affixId] }, cx, cy, size, 0);
      const pipEvents = cap.events.slice(base.events.length);
      const outer = pipEvents[0]!;
      const pipCx = (outer.minX + outer.maxX) * 0.5;
      const pipCy = (outer.minY + outer.maxY) * 0.5;

      const outerSig = normalizeMonochromeEvent(outer, pipCx, pipCy);
      const innerSig = pipEvents
        .slice(2)
        .map((ev) => normalizeMonochromeEvent(ev, pipCx, pipCy))
        .join('+');
      signatures.push({
        name: tc.name,
        outerSig,
        innerSig,
        combinedSig: `${outerSig}||${innerSig}`,
      });
    }

    let outerDistinctPairs = 0;
    let innerDistinctPairs = 0;
    let combinedDistinctPairs = 0;
    for (let i = 0; i < signatures.length; i += 1) {
      for (let j = i + 1; j < signatures.length; j += 1) {
        const a = signatures[i]!;
        const b = signatures[j]!;
        if (a.outerSig !== b.outerSig) outerDistinctPairs += 1;
        if (a.innerSig !== b.innerSig) innerDistinctPairs += 1;
        if (a.combinedSig !== b.combinedSig) combinedDistinctPairs += 1;
      }
    }

    expect(outerDistinctPairs).toBe(6);
    expect(innerDistinctPairs).toBe(6);
    expect(combinedDistinctPairs).toBe(6);
  });

  it('preserves bit-identical draw streams for non-affix, <64px, and undiscovered creatures, zero steady-state Map.set/withAlpha churn, hostile ctx safety, and source redlines', () => {
    // 1) Non-affix, empty-affix, <64px, and undiscovered draw streams must be bit-identical
    const noAffix84 = captureCreatureDraw(BASE_ELITE_SPEC, 42, 42, 84, 1.25);
    const emptyAffix84 = captureCreatureDraw({ ...BASE_ELITE_SPEC, affixes: [] }, 42, 42, 84, 1.25);
    expect(emptyAffix84.digest).toBe(noAffix84.digest);

    for (const sub64Size of [28, 48, 63] as const) {
      const baseSmall = captureCreatureDraw(BASE_ELITE_SPEC, sub64Size * 0.5, sub64Size * 0.5, sub64Size, 0.9);
      const affixSmall = captureCreatureDraw(
        { ...BASE_ELITE_SPEC, affixes: ['affix_stone_shell', 'affix_ember_fang'] },
        sub64Size * 0.5,
        sub64Size * 0.5,
        sub64Size,
        0.9,
      );
      expect(affixSmall.digest, `size=${sub64Size} must suppress affix pips identically`).toBe(baseSmall.digest);
    }

    const undiscBase = captureCreatureDraw({ ...BASE_ELITE_SPEC, undiscovered: true }, 42, 42, 84, 0.9);
    const undiscAffix = captureCreatureDraw(
      { ...BASE_ELITE_SPEC, undiscovered: true, affixes: ['affix_night_stride', 'affix_mute_seal'] },
      42,
      42,
      84,
      0.9,
    );
    expect(undiscAffix.digest).toBe(undiscBase.digest);

    // 2) Zero steady-state withAlpha / Map.set churn across all 4 affix roles at 64px and 84px
    const noop = (): void => {};
    const fastCtx = {
      fillStyle: '',
      strokeStyle: '',
      lineWidth: 1,
      lineCap: 'butt',
      lineJoin: 'miter',
      miterLimit: 10,
      globalAlpha: 1,
      globalCompositeOperation: 'source-over',
      save: noop,
      restore: noop,
      translate: noop,
      scale: noop,
      rotate: noop,
      setLineDash: noop,
      beginPath: noop,
      closePath: noop,
      moveTo: noop,
      lineTo: noop,
      quadraticCurveTo: noop,
      bezierCurveTo: noop,
      arc: noop,
      ellipse: noop,
      rect: noop,
      fill: noop,
      stroke: noop,
      createLinearGradient: () => ({ addColorStop: noop }),
      createRadialGradient: () => ({ addColorStop: noop }),
      getTransform: () => ({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }),
    } as unknown as CanvasRenderingContext2D;

    const specs: readonly CreatureRenderSpec[] = [
      { ...BASE_ELITE_SPEC, affixes: ['affix_stone_shell', 'affix_ember_fang'] },
      { ...BASE_ELITE_SPEC, clan: 'corrode', element: 'water', affixes: ['affix_night_stride', 'affix_mute_seal'] },
    ];

    for (const s of specs) {
      drawCreature(fastCtx, s, 32, 32, 64, 0);
      drawCreature(fastCtx, s, 42, 42, 84, 0);
    }

    withAlphaProbe.calls = 0;
    const mapSetSpy = vi.spyOn(Map.prototype, 'set');
    for (let f = 1; f <= 20; f += 1) {
      for (const s of specs) {
        drawCreature(fastCtx, s, 32, 32, 64, f * 0.05);
        drawCreature(fastCtx, s, 42, 42, 84, f * 0.05);
      }
    }
    expect(withAlphaProbe.calls).toBe(0);
    expect(mapSetSpy).toHaveBeenCalledTimes(0);

    // 3) Hostile ctx resilience (throwing lineJoin getter/setter) keeps saveDepth === 0 and non-finite = 0
    let hostileSaveDepth = 0;
    let hostileMinSaveDepth = 0;
    const hostileRaw: Record<string, unknown> = {
      fillStyle: PALETTE.inkDeep,
      strokeStyle: PALETTE.inkDeep,
      lineWidth: 1,
      lineCap: 'butt',
      miterLimit: 10,
      globalAlpha: 1,
      globalCompositeOperation: 'source-over',
      save(): void {
        hostileSaveDepth += 1;
      },
      restore(): void {
        hostileSaveDepth -= 1;
        if (hostileSaveDepth < hostileMinSaveDepth) hostileMinSaveDepth = hostileSaveDepth;
      },
      translate: noop,
      scale: noop,
      rotate: noop,
      setLineDash: noop,
      beginPath: noop,
      closePath: noop,
      moveTo: noop,
      lineTo: noop,
      quadraticCurveTo: noop,
      bezierCurveTo: noop,
      arc: noop,
      ellipse: noop,
      rect: noop,
      fill: noop,
      stroke: noop,
      createLinearGradient: () => ({ addColorStop: noop }),
      createRadialGradient: () => ({ addColorStop: noop }),
      getTransform: () => ({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }),
    };
    Object.defineProperty(hostileRaw, 'lineJoin', {
      configurable: true,
      enumerable: true,
      get(): never {
        throw new Error('hostile lineJoin getter');
      },
      set(): never {
        throw new Error('hostile lineJoin setter');
      },
    });
    for (const s of specs) {
      expect(() =>
        drawCreature(hostileRaw as unknown as CanvasRenderingContext2D, s, 42, 42, 84, 0.5),
      ).not.toThrow();
      expect(hostileSaveDepth).toBe(0);
      expect(hostileMinSaveDepth).toBe(0);
    }

    // 4) Static redline checks on src/render/creatures.ts
    const creaturesSrc = fs.readFileSync(
      path.resolve(__dirname, '../src/render/creatures.ts'),
      'utf8',
    );
    expect(findForbiddenTerm(creaturesSrc)).toBeNull();
    expect(creaturesSrc).not.toContain('=>');
    expect(creaturesSrc).not.toContain('shadowBlur');
    expect(creaturesSrc).not.toContain('Math.random(');
    expect(creaturesSrc).not.toMatch(/['"`]#(?:FFF(?:FFF)?|000(?:000)?)['"`]/i);
  });
});
