import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  disposeEmblemCaches,
  drawElementEmblem,
  getEmblemCacheStats,
  type EmblemOptions,
} from '../src/render/emblems';
import * as paletteModule from '../src/render/palette';
import { ELEMENT_COLORS, PALETTE, type ElementId } from '../src/render/palette';

interface Pt {
  readonly x: number;
  readonly y: number;
}

interface RecordedSubpath {
  readonly pts: Pt[];
  closed: boolean;
}

interface RecordedArc {
  readonly cx: number;
  readonly cy: number;
  readonly r: number;
  readonly startAngle: number;
  readonly endAngle: number;
  readonly ccw: boolean;
}

interface RecordedPaint {
  readonly kind: 'fill' | 'stroke';
  readonly fillRule: string | undefined;
  readonly style: string;
  readonly globalAlpha: number;
  readonly lineWidth: number;
  readonly lineCap: string;
  readonly lineJoin: string;
  readonly miterLimit: number;
  readonly subpaths: readonly RecordedSubpath[];
  readonly arcs: readonly RecordedArc[];
}

interface GeometricRecorder {
  readonly ctx: CanvasRenderingContext2D;
  readonly paints: RecordedPaint[];
  readonly ops: string[];
  readonly translates: Pt[];
  readonly drawImages: Array<{
    image: StubOffscreenCanvas;
    dx: number;
    dy: number;
    dw: number;
    dh: number;
  }>;
  readonly nonFiniteArgs: string[];
  readonly negativeArcRadii: number[];
  readonly getSaveDepth: () => number;
  readonly getMaxExtent: (cx: number, cy: number) => number;
  readonly reset: () => void;
}

function createGeometricRecorder(options?: { omitBezier?: boolean }): GeometricRecorder {
  let mA = 1;
  let mB = 0;
  let mC = 0;
  let mD = 1;
  let mE = 0;
  let mF = 0;
  let globalAlpha = 1;
  let fillStyle = '';
  let strokeStyle = '';
  let lineWidth = 1;
  let lineCap = 'butt';
  let lineJoin = 'miter';
  let miterLimit = 10;
  let saveDepth = 0;

  const stack: Array<{
    mA: number;
    mB: number;
    mC: number;
    mD: number;
    mE: number;
    mF: number;
    globalAlpha: number;
    fillStyle: string;
    strokeStyle: string;
    lineWidth: number;
    lineCap: string;
    lineJoin: string;
    miterLimit: number;
  }> = [];

  const toWorld = (x: number, y: number): Pt => ({
    x: mA * x + mC * y + mE,
    y: mB * x + mD * y + mF,
  });
  const scaleMag = (): number => Math.hypot(mA, mB);

  let subpaths: RecordedSubpath[] = [];
  let active: RecordedSubpath | null = null;
  let arcs: RecordedArc[] = [];

  const paints: RecordedPaint[] = [];
  const ops: string[] = [];
  const translates: Pt[] = [];
  const drawImages: Array<{
    image: StubOffscreenCanvas;
    dx: number;
    dy: number;
    dw: number;
    dh: number;
  }> = [];
  const nonFiniteArgs: string[] = [];
  const negativeArcRadii: number[] = [];

  let minX = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;

  const checkFinite = (op: string, ...vals: number[]): void => {
    for (const v of vals) {
      if (!Number.isFinite(v)) {
        nonFiniteArgs.push(`${op}:${String(v)}`);
      }
    }
  };

  const expand = (x: number, y: number): void => {
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  };

  const expandStroke = (
    sps: readonly RecordedSubpath[],
    lw: number,
    cap: string,
    join: string,
    ml: number,
  ): void => {
    const half = lw * 0.5;
    for (const sp of sps) {
      const pts = sp.pts.slice();
      if (sp.closed && pts.length > 1) {
        const first = pts[0]!;
        const last = pts[pts.length - 1]!;
        if (Math.hypot(first.x - last.x, first.y - last.y) < 1e-6) {
          pts.pop();
        }
      }
      const n = pts.length;
      for (let i = 0; i < n; i += 1) {
        const px = pts[i]!.x;
        const py = pts[i]!.y;
        if (!sp.closed && (i === 0 || i === n - 1) && n >= 2) {
          const nb = i === 0 ? pts[1]! : pts[n - 2]!;
          const dx = px - nb.x;
          const dy = py - nb.y;
          const len = Math.hypot(dx, dy) || 1;
          const ux = dx / len;
          const uy = dy / len;
          const nx = -uy;
          const ny = ux;
          if (cap === 'square') {
            expand(px + (ux + nx) * half, py + (uy + ny) * half);
            expand(px + (ux - nx) * half, py + (uy - ny) * half);
          } else if (cap === 'butt') {
            expand(px + nx * half, py + ny * half);
            expand(px - nx * half, py - ny * half);
          } else {
            expand(px - half, py - half);
            expand(px + half, py + half);
          }
        } else {
          const prev = pts[(i - 1 + n) % n];
          const next = pts[(i + 1) % n];
          if (prev && next && (sp.closed || (i > 0 && i < n - 1))) {
            const v1x = px - prev.x;
            const v1y = py - prev.y;
            const v2x = next.x - px;
            const v2y = next.y - py;
            const l1 = Math.hypot(v1x, v1y);
            const l2 = Math.hypot(v2x, v2y);
            if (l1 > 1e-6 && l2 > 1e-6) {
              const u1x = v1x / l1;
              const u1y = v1y / l1;
              const u2x = v2x / l2;
              const u2y = v2y / l2;
              const dot = Math.max(-1, Math.min(1, -u1x * u2x + -u1y * u2y));
              const sinHalf = Math.sqrt(Math.max(0, (1 - dot) * 0.5));
              if (join === 'miter' && sinHalf > 1e-4 && 1 / sinHalf <= ml) {
                const miterLen = half / sinHalf;
                const bx = u1x - u2x;
                const by = u1y - u2y;
                const bl = Math.hypot(bx, by);
                if (bl > 1e-6) {
                  expand(px + (bx / bl) * miterLen, py + (by / bl) * miterLen);
                }
              }
            }
          }
          expand(px - half, py - half);
          expand(px + half, py + half);
        }
      }
    }
  };

  const raw: Record<string, unknown> = {
    get globalAlpha() {
      return globalAlpha;
    },
    set globalAlpha(v: number) {
      globalAlpha = v;
    },
    get fillStyle() {
      return fillStyle;
    },
    set fillStyle(v: string) {
      fillStyle = String(v);
    },
    get strokeStyle() {
      return strokeStyle;
    },
    set strokeStyle(v: string) {
      strokeStyle = String(v);
    },
    get lineWidth() {
      return lineWidth;
    },
    set lineWidth(v: number) {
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
      miterLimit = v;
    },
    save() {
      saveDepth += 1;
      stack.push({
        mA,
        mB,
        mC,
        mD,
        mE,
        mF,
        globalAlpha,
        fillStyle,
        strokeStyle,
        lineWidth,
        lineCap,
        lineJoin,
        miterLimit,
      });
      ops.push('save');
    },
    restore() {
      saveDepth -= 1;
      const top = stack.pop();
      if (top) {
        mA = top.mA;
        mB = top.mB;
        mC = top.mC;
        mD = top.mD;
        mE = top.mE;
        mF = top.mF;
        globalAlpha = top.globalAlpha;
        fillStyle = top.fillStyle;
        strokeStyle = top.strokeStyle;
        lineWidth = top.lineWidth;
        lineCap = top.lineCap;
        lineJoin = top.lineJoin;
        miterLimit = top.miterLimit;
      }
      ops.push('restore');
    },
    translate(x: number, y: number) {
      checkFinite('translate', x, y);
      mE += mA * x + mC * y;
      mF += mB * x + mD * y;
      translates.push({ x, y });
      ops.push('translate');
    },
    scale(x: number, y: number) {
      checkFinite('scale', x, y);
      mA *= x;
      mB *= x;
      mC *= y;
      mD *= y;
      ops.push('scale');
    },
    setLineDash() {
      ops.push('setLineDash');
    },
    getTransform() {
      return { a: mA, b: mB, c: mC, d: mD, e: mE, f: mF };
    },
    beginPath() {
      subpaths = [];
      active = null;
      arcs = [];
      ops.push('beginPath');
    },
    closePath() {
      if (active) active.closed = true;
      ops.push('closePath');
    },
    moveTo(x: number, y: number) {
      checkFinite('moveTo', x, y);
      active = { pts: [toWorld(x, y)], closed: false };
      subpaths.push(active);
      ops.push('moveTo');
    },
    lineTo(x: number, y: number) {
      checkFinite('lineTo', x, y);
      if (!active) {
        active = { pts: [], closed: false };
        subpaths.push(active);
      }
      active.pts.push(toWorld(x, y));
      ops.push('lineTo');
    },
    arc(x: number, y: number, r: number, sa: number, ea: number, ccw = false) {
      checkFinite('arc', x, y, r, sa, ea);
      if (r <= 0) negativeArcRadii.push(r);
      const center = toWorld(x, y);
      const wr = r * scaleMag();
      arcs.push({ cx: center.x, cy: center.y, r: wr, startAngle: sa, endAngle: ea, ccw });
      let start = sa;
      let end = ea;
      if (!ccw) {
        while (end < start) end += Math.PI * 2;
      } else {
        while (end > start) end -= Math.PI * 2;
      }
      if (!active) {
        active = { pts: [], closed: false };
        subpaths.push(active);
      }
      for (let i = 0; i <= 48; i += 1) {
        const a = start + (end - start) * (i / 48);
        active.pts.push(toWorld(x + Math.cos(a) * r, y + Math.sin(a) * r));
      }
      if (Math.abs(end - start) >= Math.PI * 2 - 1e-4) {
        active.closed = true;
      }
      ops.push('arc');
    },
    quadraticCurveTo(cpx: number, cpy: number, x: number, y: number) {
      checkFinite('quadraticCurveTo', cpx, cpy, x, y);
      if (!active || active.pts.length === 0) return;
      const p0 = active.pts[active.pts.length - 1]!;
      const p1 = toWorld(cpx, cpy);
      const p2 = toWorld(x, y);
      for (let i = 1; i <= 24; i += 1) {
        const t = i / 24;
        const u = 1 - t;
        active.pts.push({
          x: u * u * p0.x + 2 * u * t * p1.x + t * t * p2.x,
          y: u * u * p0.y + 2 * u * t * p1.y + t * t * p2.y,
        });
      }
      ops.push('quadraticCurveTo');
    },
    fill(fillRule?: string) {
      for (const sp of subpaths) {
        for (const pt of sp.pts) expand(pt.x, pt.y);
      }
      paints.push({
        kind: 'fill',
        fillRule,
        style: fillStyle,
        globalAlpha,
        lineWidth,
        lineCap,
        lineJoin,
        miterLimit,
        subpaths: subpaths.map((s) => ({ pts: s.pts.slice(), closed: true })),
        arcs: arcs.slice(),
      });
      ops.push('fill');
    },
    stroke() {
      expandStroke(subpaths, lineWidth * scaleMag(), lineCap, lineJoin, miterLimit);
      paints.push({
        kind: 'stroke',
        fillRule: undefined,
        style: strokeStyle,
        globalAlpha,
        lineWidth,
        lineCap,
        lineJoin,
        miterLimit,
        subpaths: subpaths.map((s) => ({ pts: s.pts.slice(), closed: s.closed })),
        arcs: arcs.slice(),
      });
      ops.push('stroke');
    },
    fillRect(x: number, y: number, w: number, h: number) {
      checkFinite('fillRect', x, y, w, h);
      const p0 = toWorld(x, y);
      const p1 = toWorld(x + w, y);
      const p2 = toWorld(x + w, y + h);
      const p3 = toWorld(x, y + h);
      expand(p0.x, p0.y);
      expand(p1.x, p1.y);
      expand(p2.x, p2.y);
      expand(p3.x, p3.y);
      paints.push({
        kind: 'fill',
        fillRule: undefined,
        style: fillStyle,
        globalAlpha,
        lineWidth,
        lineCap,
        lineJoin,
        miterLimit,
        subpaths: [{ pts: [p0, p1, p2, p3], closed: true }],
        arcs: [],
      });
      ops.push('fillRect');
    },
    strokeRect(x: number, y: number, w: number, h: number) {
      checkFinite('strokeRect', x, y, w, h);
      const p0 = toWorld(x, y);
      const p1 = toWorld(x + w, y);
      const p2 = toWorld(x + w, y + h);
      const p3 = toWorld(x, y + h);
      const sp: RecordedSubpath[] = [{ pts: [p0, p1, p2, p3], closed: true }];
      expandStroke(sp, lineWidth * scaleMag(), lineCap, lineJoin, miterLimit);
      paints.push({
        kind: 'stroke',
        fillRule: undefined,
        style: strokeStyle,
        globalAlpha,
        lineWidth,
        lineCap,
        lineJoin,
        miterLimit,
        subpaths: sp,
        arcs: [],
      });
      ops.push('strokeRect');
    },
    drawImage(image: StubOffscreenCanvas, dx: number, dy: number, dw: number, dh: number) {
      drawImages.push({ image, dx, dy, dw, dh });
      ops.push('drawImage');
    },
  };

  if (!options?.omitBezier) {
    raw.bezierCurveTo = (
      cp1x: number,
      cp1y: number,
      cp2x: number,
      cp2y: number,
      x: number,
      y: number,
    ) => {
      checkFinite('bezierCurveTo', cp1x, cp1y, cp2x, cp2y, x, y);
      if (!active || active.pts.length === 0) return;
      const p0 = active.pts[active.pts.length - 1]!;
      const p1 = toWorld(cp1x, cp1y);
      const p2 = toWorld(cp2x, cp2y);
      const p3 = toWorld(x, y);
      for (let i = 1; i <= 24; i += 1) {
        const t = i / 24;
        const u = 1 - t;
        active.pts.push({
          x: u * u * u * p0.x + 3 * u * u * t * p1.x + 3 * u * t * t * p2.x + t * t * t * p3.x,
          y: u * u * u * p0.y + 3 * u * u * t * p1.y + 3 * u * t * t * p2.y + t * t * t * p3.y,
        });
      }
      ops.push('bezierCurveTo');
    };
  }

  return {
    ctx: raw as unknown as CanvasRenderingContext2D,
    paints,
    ops,
    translates,
    drawImages,
    nonFiniteArgs,
    negativeArcRadii,
    getSaveDepth: () => saveDepth,
    getMaxExtent: (cx: number, cy: number) =>
      Math.max(Math.abs(minX - cx), Math.abs(maxX - cx), Math.abs(minY - cy), Math.abs(maxY - cy)),
    reset: () => {
      paints.length = 0;
      ops.length = 0;
      translates.length = 0;
      drawImages.length = 0;
      nonFiniteArgs.length = 0;
      negativeArcRadii.length = 0;
      minX = Number.POSITIVE_INFINITY;
      maxX = Number.NEGATIVE_INFINITY;
      minY = Number.POSITIVE_INFINITY;
      maxY = Number.NEGATIVE_INFINITY;
    },
  };
}

class StubOffscreenCanvas {
  public width: number;
  public height: number;
  public readonly rec: GeometricRecorder;

  constructor(w: number, h: number) {
    this.width = w;
    this.height = h;
    this.rec = createGeometricRecorder();
  }

  getContext(type: string): CanvasRenderingContext2D | null {
    return type === '2d' ? this.rec.ctx : null;
  }
}

function installOffscreenStub(): { restore: () => void } {
  const prevDesc = Object.getOwnPropertyDescriptor(globalThis, 'OffscreenCanvas');
  Object.defineProperty(globalThis, 'OffscreenCanvas', {
    configurable: true,
    writable: true,
    value: StubOffscreenCanvas,
  });
  return {
    restore() {
      if (prevDesc === undefined) {
        delete (globalThis as { OffscreenCanvas?: unknown }).OffscreenCanvas;
      } else {
        Object.defineProperty(globalThis, 'OffscreenCanvas', prevDesc);
      }
    },
  };
}

function pointToSegmentDist(px: number, py: number, a: Pt, b: Pt): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lenSq = dx * dx + dy * dy;
  if (lenSq <= 1e-12) return Math.hypot(px - a.x, py - a.y);
  const t = Math.max(0, Math.min(1, ((px - a.x) * dx + (py - a.y) * dy) / lenSq));
  return Math.hypot(px - (a.x + t * dx), py - (a.y + t * dy));
}

function pointInPoly(px: number, py: number, pts: readonly Pt[]): boolean {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const xi = pts[i]!.x;
    const yi = pts[i]!.y;
    const xj = pts[j]!.x;
    const yj = pts[j]!.y;
    if (yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) {
      inside = !inside;
    }
  }
  return inside;
}

function polygonArea(pts: readonly Pt[]): number {
  let sum = 0;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    sum += pts[j]!.x * pts[i]!.y - pts[i]!.x * pts[j]!.y;
  }
  return Math.abs(sum) * 0.5;
}

function minPointToPolyEdgeDist(px: number, py: number, pts: readonly Pt[]): number {
  let best = Number.POSITIVE_INFINITY;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const d = pointToSegmentDist(px, py, pts[j]!, pts[i]!);
    if (d < best) best = d;
  }
  return best;
}

/**
 * Horizontal clear distance between vertical spine at x = cx (half-width spineLw/2)
 * and a right-hand chevron arm segment from apex (cx, apexY) to tip (tipX, tipY)
 * (stroke width chevLw), evaluated at sample y = sampleY (between tipY and apexY).
 */
function woodPocketHorizontalClearance(
  cx: number,
  spineLw: number,
  apex: Pt,
  tip: Pt,
  chevLw: number,
  sampleY: number,
): number {
  const dx = tip.x - apex.x;
  const dy = apex.y - tip.y; // positive because tipY < apexY
  const len = Math.hypot(dx, dy);
  const t = (apex.y - sampleY) / dy;
  const armCenterX = apex.x + t * dx;
  // Horizontal half-width projection of slanted stroke of width chevLw
  const armHalfProjX = (chevLw * 0.5) / (dy / len);
  const armInnerX = armCenterX - armHalfProjX;
  const spineRightX = cx + spineLw * 0.5;
  return armInnerX - spineRightX;
}

const ALL_ELEMENTS: readonly ElementId[] = ['metal', 'wood', 'water', 'fire', 'earth'];
const MICRO_HUD_SIZES = [12, 13, 14, 16] as const;
const TINY_CONTAINMENT_SIZES = [0.5, 1, 2, 4, 6, 6.9, 7, 7.5, 12, 13, 14, 16] as const;

let activeStub: { restore: () => void } | null = null;

afterEach(() => {
  vi.restoreAllMocks();
  disposeEmblemCaches();
  if (activeStub !== null) {
    activeStub.restore();
    activeStub = null;
  }
});

describe('Stage 7 R24C — WuXing Element (wood, earth, fire) Micro-HUD (<=16px) Crispness', () => {
  it('1. wood @ 12/13/14/16px opens >=1.4px spine-to-chevron pockets, >=2.0px inter-chevron clearance, sleek non-bleeding micro strokes, and strict [-size/2, +size/2] containment across 0.5..16px', () => {
    const cx = 64;
    const cy = 64;

    for (const size of MICRO_HUD_SIZES) {
      const rec = createGeometricRecorder();
      drawElementEmblem(rec.ctx, 'wood', cx, cy, size, { bypassCache: true });
      expect(rec.getSaveDepth(), `wood@${size} saveDepth`).toBe(0);
      expect(rec.nonFiniteArgs, `wood@${size} finite`).toEqual([]);
      expect(rec.getMaxExtent(cx, cy), `wood@${size} bounds`).toBeLessThanOrEqual(size * 0.5 + 1e-4);

      const strokes = rec.paints.filter((p) => p.kind === 'stroke');
      expect(strokes.length, `wood@${size} 3 strokes (spine + 2 chevrons)`).toBe(3);

      const spine = strokes[0]!;
      const upper = strokes[1]!;
      const lower = strokes[2]!;

      // Micro strokes must be sleeker than 1.5px so 13x13@(6.5,6.5) spine AA never bridges into chevrons
      expect(spine.lineWidth, `wood@${size} sleek micro spine lw`).toBeLessThanOrEqual(1.22);
      expect(upper.lineWidth, `wood@${size} sleek micro upper chevron lw`).toBeLessThanOrEqual(1.2);
      expect(lower.lineWidth, `wood@${size} sleek micro lower chevron lw`).toBeLessThanOrEqual(1.2);

      const upperPts = upper.subpaths[0]!.pts;
      const lowerPts = lower.subpaths[0]!.pts;
      expect(upperPts.length).toBe(3);
      expect(lowerPts.length).toBe(3);
      const upperApex = upperPts[1]!;
      const upperRightTip = upperPts[2]!;
      const lowerApex = lowerPts[1]!;
      const lowerRightTip = lowerPts[2]!;

      // Evaluate open negative-space pocket between spine and each right arm at 75% up from apex toward tip
      // (corresponds to row 2 for upper chevron & row 6-7 for lower chevron at 12x12)
      const upperSampleY = upperApex.y + (upperRightTip.y - upperApex.y) * 0.75;
      const lowerSampleY = lowerApex.y + (lowerRightTip.y - lowerApex.y) * 0.75;
      const upperPocketGap = woodPocketHorizontalClearance(
        cx,
        spine.lineWidth,
        upperApex,
        upperRightTip,
        upper.lineWidth,
        upperSampleY,
      );
      const lowerPocketGap = woodPocketHorizontalClearance(
        cx,
        spine.lineWidth,
        lowerApex,
        lowerRightTip,
        lower.lineWidth,
        lowerSampleY,
      );

      expect(
        upperPocketGap,
        `wood@${size} upper spine-to-chevron pocket clearance (${upperPocketGap.toFixed(2)}px)`,
      ).toBeGreaterThanOrEqual(1.65);
      expect(
        lowerPocketGap,
        `wood@${size} lower spine-to-chevron pocket clearance (${lowerPocketGap.toFixed(2)}px)`,
      ).toBeGreaterThanOrEqual(2.0);

      // Even at 55% up from lower apex (row 7 on 12x12, which previously fused solid a=213..245), pocket is wide open!
      const lowerMidY = lowerApex.y + (lowerRightTip.y - lowerApex.y) * 0.55;
      const lowerMidPocketGap = woodPocketHorizontalClearance(
        cx,
        spine.lineWidth,
        lowerApex,
        lowerRightTip,
        lower.lineWidth,
        lowerMidY,
      );
      expect(
        lowerMidPocketGap,
        `wood@${size} lower mid-arm pocket clearance (${lowerMidPocketGap.toFixed(2)}px)`,
      ).toBeGreaterThanOrEqual(1.25);

      // Perpendicular edge-to-edge clearance between upper and lower chevron arms along mid-arm
      const upperMid: Pt = {
        x: (upperApex.x + upperRightTip.x) * 0.5,
        y: (upperApex.y + upperRightTip.y) * 0.5,
      };
      const interArmCenterDist = pointToSegmentDist(upperMid.x, upperMid.y, lowerApex, lowerRightTip);
      const interArmClear = interArmCenterDist - (upper.lineWidth + lower.lineWidth) * 0.5;
      expect(
        interArmClear,
        `wood@${size} upper-to-lower chevron clear gap (${interArmClear.toFixed(2)}px)`,
      ).toBeGreaterThanOrEqual(2.0);

      // Tapered bamboo/sprout identity preserved: upper arm span < lower arm span
      expect(upperRightTip.x - cx, `wood@${size} tapered upper < lower span`).toBeLessThan(
        lowerRightTip.x - cx,
      );
    }

    // Strict containment across 0.5..16px in both default & monochrome modes
    for (const size of TINY_CONTAINMENT_SIZES) {
      const half = size * 0.5;
      for (const monochrome of [false, true]) {
        const rec = createGeometricRecorder();
        drawElementEmblem(rec.ctx, 'wood', cx, cy, size, { monochrome, bypassCache: true });
        expect(rec.getSaveDepth(), `wood@${size} mono=${monochrome} saveDepth`).toBe(0);
        expect(rec.nonFiniteArgs, `wood@${size} mono=${monochrome} finite`).toEqual([]);
        expect(rec.getMaxExtent(cx, cy), `wood@${size} mono=${monochrome} bounds`).toBeLessThanOrEqual(
          half + 1e-4,
        );
      }
    }
  });

  it('2. earth @ 12/13/14/16px opens equal, generous (>=1.9px) upper & lower gaps that BOTH enclose a full clean a=0 pixel row at 12x12@(6,6), 13x13@(6.5,6.5), 14x14@(7,7), and 16x16@(8,8), with strict 0.5..16px containment', () => {
    for (const size of MICRO_HUD_SIZES) {
      const c = size * 0.5;
      const rec = createGeometricRecorder();
      drawElementEmblem(rec.ctx, 'earth', c, c, size, { bypassCache: true });
      expect(rec.getSaveDepth(), `earth@${size} saveDepth`).toBe(0);
      expect(rec.nonFiniteArgs, `earth@${size} finite`).toEqual([]);
      expect(rec.getMaxExtent(c, c), `earth@${size} bounds`).toBeLessThanOrEqual(c + 1e-4);
      expect(rec.paints.length, `earth@${size} 3 terrace slabs`).toBe(3);

      const t1Pts = rec.paints[0]!.subpaths[0]!.pts;
      const t2Pts = rec.paints[1]!.subpaths[0]!.pts;
      const t3Pts = rec.paints[2]!.subpaths[0]!.pts;

      const t1Top = Math.min(...t1Pts.map((p) => p.y));
      const t1Bot = Math.max(...t1Pts.map((p) => p.y));
      const t2Top = Math.min(...t2Pts.map((p) => p.y));
      const t2Bot = Math.max(...t2Pts.map((p) => p.y));
      const t3Top = Math.min(...t3Pts.map((p) => p.y));
      const t3Bot = Math.max(...t3Pts.map((p) => p.y));

      const upperGap = t2Top - t3Bot;
      const lowerGap = t1Top - t2Bot;

      // Both gaps generous (>= 1.9px at 12px) and strictly symmetric
      expect(upperGap, `earth@${size} upper gap (${upperGap.toFixed(3)}px)`).toBeGreaterThanOrEqual(1.9);
      expect(lowerGap, `earth@${size} lower gap (${lowerGap.toFixed(3)}px)`).toBeGreaterThanOrEqual(1.9);
      expect(
        Math.abs(upperGap - lowerGap),
        `earth@${size} symmetric upper (${upperGap.toFixed(3)}) vs lower (${lowerGap.toFixed(3)}) gap`,
      ).toBeLessThan(1e-4);

      // Every tier slab retains substantial vertical body (>= 1.8px at 12px)
      expect(t1Bot - t1Top, `earth@${size} Tier 1 height`).toBeGreaterThanOrEqual(1.8);
      expect(t2Bot - t2Top, `earth@${size} Tier 2 height`).toBeGreaterThanOrEqual(1.8);
      expect(t3Bot - t3Top, `earth@${size} Tier 3 height`).toBeGreaterThanOrEqual(1.8);

      // Crucial pixel-row proof: BOTH [t3Bot, t2Top] and [t2Bot, t1Top] strictly enclose >= 1 full integer row [k, k+1]
      // so 1x Skia rasterization produces 0% alpha (zero bridging row like row 7 a=64 at 12x12)!
      const upperFullEmptyRows = Math.floor(t2Top) - Math.ceil(t3Bot);
      const lowerFullEmptyRows = Math.floor(t1Top) - Math.ceil(t2Bot);
      expect(
        upperFullEmptyRows,
        `earth@${size}@(${c},${c}) upper gap [${t3Bot.toFixed(3)}, ${t2Top.toFixed(3)}] full a=0 rows`,
      ).toBeGreaterThanOrEqual(1);
      expect(
        lowerFullEmptyRows,
        `earth@${size}@(${c},${c}) lower gap [${t2Bot.toFixed(3)}, ${t1Top.toFixed(3)}] full a=0 rows`,
      ).toBeGreaterThanOrEqual(1);
    }

    // Strict containment across 0.5..16px
    const cx = 64;
    const cy = 64;
    for (const size of TINY_CONTAINMENT_SIZES) {
      const half = size * 0.5;
      for (const monochrome of [false, true]) {
        const rec = createGeometricRecorder();
        drawElementEmblem(rec.ctx, 'earth', cx, cy, size, { monochrome, bypassCache: true });
        expect(rec.getSaveDepth(), `earth@${size} mono=${monochrome} saveDepth`).toBe(0);
        expect(rec.nonFiniteArgs, `earth@${size} mono=${monochrome} finite`).toEqual([]);
        expect(rec.getMaxExtent(cx, cy), `earth@${size} mono=${monochrome} bounds`).toBeLessThanOrEqual(
          half + 1e-4,
        );
      }
    }
  });

  it('3. fire @ 12/13/14/16px deepens the upper-left flame cleft and widens the inner evenodd cutout on BOTH Bezier and polygonal fallback paths with solid shell walls and strict 0.5..16px containment', () => {
    const cx = 64;
    const cy = 64;

    for (const omitBezier of [false, true]) {
      const mode = omitBezier ? 'fallback' : 'bezier';
      for (const size of MICRO_HUD_SIZES) {
        const r = size * 0.42;
        const rec = createGeometricRecorder({ omitBezier });
        drawElementEmblem(rec.ctx, 'fire', cx, cy, size, { bypassCache: true });
        expect(rec.getSaveDepth(), `fire:${mode}@${size} saveDepth`).toBe(0);
        expect(rec.nonFiniteArgs, `fire:${mode}@${size} finite`).toEqual([]);
        expect(rec.getMaxExtent(cx, cy), `fire:${mode}@${size} bounds`).toBeLessThanOrEqual(
          size * 0.5 + 1e-4,
        );

        expect(rec.paints.length, `fire:${mode}@${size} 1 evenodd fill`).toBe(1);
        const paint = rec.paints[0]!;
        expect(paint.kind).toBe('fill');
        expect(paint.fillRule).toBe('evenodd');
        expect(paint.subpaths.length, `fire:${mode}@${size} outer + inner subpaths`).toBe(2);

        const outerPts = paint.subpaths[0]!.pts;
        const innerPts = paint.subpaths[1]!.pts;

        // 3a. Measure open upper-left cleft between secondary left flame lick and central tongue
        // Find left secondary tip (minimum y in left half x < cx - 0.35*r)
        const leftUpperPts = outerPts.filter((p) => p.x < cx - 0.35 * r);
        const leftTip = leftUpperPts.reduce((best, p) => (p.y < best.y ? p : best), leftUpperPts[0]!);
        // Find cleft trough (deepest y along upper-left contour between leftTip and main tip)
        const cleftCandidates = outerPts.filter(
          (p) => p.x > leftTip.x + 0.08 * r && p.x < cx - 0.10 * r && p.y < cy + 0.20 * r,
        );
        const cleftBottom = cleftCandidates.reduce(
          (best, p) => (p.y > best.y ? p : best),
          cleftCandidates[0]!,
        );
        const cleftDepth = cleftBottom.y - leftTip.y;
        expect(
          cleftDepth / r,
          `fire:${mode}@${size} cleft depth (${(cleftDepth / r).toFixed(3)}r, ${cleftDepth.toFixed(2)}px)`,
        ).toBeGreaterThanOrEqual(0.50);

        // Measure open horizontal cleft width at y = cy - 0.32 * r (midpoint of cleft opening)
        const scanY = cy - 0.32 * r;
        const step = 0.02;
        let openStart = Number.NaN;
        let openEnd = Number.NaN;
        let seenLeftSolid = false;
        for (let x = cx - r; x <= cx + 0.3 * r; x += step) {
          const inside = pointInPoly(x, scanY, outerPts);
          if (inside && !seenLeftSolid) {
            seenLeftSolid = true;
          } else if (!inside && seenLeftSolid && Number.isNaN(openStart)) {
            openStart = x;
          } else if (inside && !Number.isNaN(openStart) && Number.isNaN(openEnd)) {
            openEnd = x;
            break;
          }
        }
        expect(Number.isFinite(openStart) && Number.isFinite(openEnd), `fire:${mode}@${size} cleft open channel`).toBe(
          true,
        );
        const cleftOpenWidth = openEnd - openStart;
        expect(
          cleftOpenWidth,
          `fire:${mode}@${size} horizontal cleft width at y=-0.32r (${cleftOpenWidth.toFixed(2)}px)`,
        ).toBeGreaterThanOrEqual(1.65);

        // 3b. Wider & taller hollow evenodd inner cutout (normalized area >= 0.43 * r^2 vs old ~0.31 * r^2)
        const innerArea = polygonArea(innerPts);
        const outerArea = polygonArea(outerPts);
        expect(
          innerArea / (r * r),
          `fire:${mode}@${size} hollow cutout normalized area (${(innerArea / (r * r)).toFixed(3)}r^2)`,
        ).toBeGreaterThanOrEqual(0.43);
        expect(
          innerArea / outerArea,
          `fire:${mode}@${size} hollow-to-outer area ratio`,
        ).toBeGreaterThanOrEqual(0.18);

        const innerMinY = Math.min(...innerPts.map((p) => p.y));
        const innerMaxY = Math.max(...innerPts.map((p) => p.y));
        expect(
          (innerMaxY - innerMinY) / r,
          `fire:${mode}@${size} hollow cutout height`,
        ).toBeGreaterThanOrEqual(0.90);

        // 3c. Every vertex of inner cutout stays strictly inside outer contour with a solid wall (>= 0.18 * r)
        let minWall = Number.POSITIVE_INFINITY;
        for (const pt of innerPts) {
          expect(pointInPoly(pt.x, pt.y, outerPts), `fire:${mode}@${size} inner vertex inside outer`).toBe(true);
          const d = minPointToPolyEdgeDist(pt.x, pt.y, outerPts);
          if (d < minWall) minWall = d;
        }
        expect(
          minWall / r,
          `fire:${mode}@${size} minimum flame shell wall thickness (${(minWall / r).toFixed(3)}r)`,
        ).toBeGreaterThanOrEqual(0.18);
      }
    }

    // Strict containment across 0.5..16px
    for (const size of TINY_CONTAINMENT_SIZES) {
      const half = size * 0.5;
      for (const monochrome of [false, true]) {
        for (const omitBezier of [false, true]) {
          const rec = createGeometricRecorder({ omitBezier });
          drawElementEmblem(rec.ctx, 'fire', cx, cy, size, { monochrome, bypassCache: true });
          expect(rec.getSaveDepth(), `fire@${size} mono=${monochrome} omitB=${omitBezier} saveDepth`).toBe(0);
          expect(rec.nonFiniteArgs, `fire@${size} mono=${monochrome} omitB=${omitBezier} finite`).toEqual([]);
          expect(
            rec.getMaxExtent(cx, cy),
            `fire@${size} mono=${monochrome} omitB=${omitBezier} bounds`,
          ).toBeLessThanOrEqual(half + 1e-4);
        }
      }
    }
  });

  it('4. isolates 16.0 vs 16.25 LOD cache & scale-normalized geometry, isolates wood 6.9 vs 7.0 custom lineWidth cache keys, and preserves >16px (16.25/18/24/32) 100% bit-identical', () => {
    const cx = 64;
    const cy = 64;

    // 4a. 16.0 vs 16.25 OffscreenCanvas cache isolation AND distinct scale-normalized micro vs standard geometry
    activeStub = installOffscreenStub();
    for (const el of ['wood', 'earth', 'fire'] as const) {
      disposeEmblemCaches();
      const dest = createGeometricRecorder();
      drawElementEmblem(dest.ctx, el, 32, 32, 16.0);
      drawElementEmblem(dest.ctx, el, 32, 32, 16.25);

      expect(dest.drawImages.length, `${el} 16.0 vs 16.25 drawImages`).toBe(2);
      expect(
        dest.drawImages[0]!.image,
        `${el} 16.0 vs 16.25 must NOT share cache entry`,
      ).not.toBe(dest.drawImages[1]!.image);
      expect(getEmblemCacheStats().misses, `${el} 16.0 vs 16.25 misses`).toBe(2);
      expect(getEmblemCacheStats().hits, `${el} 16.0 vs 16.25 hits`).toBe(0);
    }

    // Verify scale-normalized geometric difference between 16.0 (micro) and 16.25 (>16 legacy)
    const wood16 = createGeometricRecorder();
    const wood1625 = createGeometricRecorder();
    drawElementEmblem(wood16.ctx, 'wood', cx, cy, 16.0, { bypassCache: true });
    drawElementEmblem(wood1625.ctx, 'wood', cx, cy, 16.25, { bypassCache: true });
    const w16UpperXNorm = (wood16.paints[1]!.subpaths[0]!.pts[2]!.x - cx) / (16.0 * 0.42);
    const w1625UpperXNorm = (wood1625.paints[1]!.subpaths[0]!.pts[2]!.x - cx) / (16.25 * 0.42);
    expect(w16UpperXNorm, 'wood@16.0 wider micro upper arm').toBeGreaterThan(0.8);
    expect(w1625UpperXNorm, 'wood@16.25 preserves legacy 0.60r upper arm').toBeCloseTo(0.60, 5);

    const earth16 = createGeometricRecorder();
    const earth1625 = createGeometricRecorder();
    drawElementEmblem(earth16.ctx, 'earth', cx, cy, 16.0, { bypassCache: true });
    drawElementEmblem(earth1625.ctx, 'earth', cx, cy, 16.25, { bypassCache: true });
    const e16T1TopNorm = (earth16.paints[0]!.subpaths[0]!.pts[0]!.y - cy) / (16.0 * 0.42);
    const e1625T1TopNorm = (earth1625.paints[0]!.subpaths[0]!.pts[0]!.y - cy) / (16.25 * 0.42);
    expect(e16T1TopNorm, 'earth@16.0 micro tier 1 top').toBeCloseTo(0.59, 5);
    expect(e1625T1TopNorm, 'earth@16.25 preserves legacy 0.44r tier 1 top').toBeCloseTo(0.44, 5);

    const fire16 = createGeometricRecorder();
    const fire1625 = createGeometricRecorder();
    drawElementEmblem(fire16.ctx, 'fire', cx, cy, 16.0, { bypassCache: true });
    drawElementEmblem(fire1625.ctx, 'fire', cx, cy, 16.25, { bypassCache: true });
    const f16TipXNorm = (fire16.paints[0]!.subpaths[0]!.pts[0]!.x - cx) / (16.0 * 0.42);
    const f1625TipXNorm = (fire1625.paints[0]!.subpaths[0]!.pts[0]!.x - cx) / (16.25 * 0.42);
    expect(f16TipXNorm, 'fire@16.0 micro main tip').toBeGreaterThan(0.10);
    expect(f1625TipXNorm, 'fire@16.25 preserves legacy 0.06r main tip').toBeCloseTo(0.06, 5);

    // 4b. wood 6.9 vs 7.0 custom lineWidth=0.6 cache & branch isolation ([A6-4-R2] contract)
    disposeEmblemCaches();
    const boundaryDest = createGeometricRecorder();
    drawElementEmblem(boundaryDest.ctx, 'wood', 32, 32, 6.9, { lineWidth: 0.6 });
    drawElementEmblem(boundaryDest.ctx, 'wood', 32, 32, 7.0, { lineWidth: 0.6 });
    expect(boundaryDest.drawImages[0]!.image, 'wood 6.9 vs 7.0 must not share cache entry').not.toBe(
      boundaryDest.drawImages[1]!.image,
    );
    const lw69 = boundaryDest.drawImages[0]!.image.rec.paints.filter((p) => p.kind === 'stroke')[0]!.lineWidth;
    const lw70 = boundaryDest.drawImages[1]!.image.rec.paints.filter((p) => p.kind === 'stroke')[0]!.lineWidth;
    expect(lw69, 'wood@6.9 lw=0.6 proportional branch').toBeCloseTo(0.6 * 0.85, 5);
    expect(lw70, 'wood@7.0 lw=0.6 floor branch').toBeCloseTo(0.85, 5);

    // 4c. >16px (16.25, 18, 24, 32) exact legacy coordinates 100% preserved
    for (const size of [16.25, 18, 24, 32] as const) {
      const r = size * 0.42;

      // wood >16: round cap, spine ±0.92r, upper (±0.60r,-0.56r)->(0,-0.08r), lower (±0.82r,0.04r)->(0,0.56r)
      const wr = createGeometricRecorder();
      drawElementEmblem(wr.ctx, 'wood', cx, cy, size, { bypassCache: true });
      const wStrokes = wr.paints.filter((p) => p.kind === 'stroke');
      expect(wStrokes.length, `wood@${size} >16 strokes`).toBe(3);
      expect(wStrokes[0]!.lineCap, `wood@${size} >16 round cap`).toBe('round');
      expect(wStrokes[0]!.subpaths[0]!.pts[0]!.y - cy, `wood@${size} >16 spine top`).toBeCloseTo(-0.92 * r, 5);
      expect(wStrokes[1]!.subpaths[0]!.pts[0]!.x - cx, `wood@${size} >16 upper arm x`).toBeCloseTo(-0.60 * r, 5);
      expect(wStrokes[1]!.subpaths[0]!.pts[1]!.y - cy, `wood@${size} >16 upper apex y`).toBeCloseTo(-0.08 * r, 5);
      expect(wStrokes[2]!.subpaths[0]!.pts[0]!.x - cx, `wood@${size} >16 lower arm x`).toBeCloseTo(-0.82 * r, 5);
      expect(wStrokes[2]!.subpaths[0]!.pts[1]!.y - cy, `wood@${size} >16 lower apex y`).toBeCloseTo(0.56 * r, 5);

      // earth >16: t1 [0.44r,0.86r], t2 [-0.20r,0.22r], capBot -0.42r
      const er = createGeometricRecorder();
      drawElementEmblem(er.ctx, 'earth', cx, cy, size, { bypassCache: true });
      const ePrimaryFills = er.paints.filter((p) => p.kind === 'fill' && p.style === ELEMENT_COLORS.earth);
      expect(ePrimaryFills.length, `earth@${size} >16 3 primary slabs`).toBe(3);
      expect(ePrimaryFills[0]!.subpaths[0]!.pts[0]!.y - cy, `earth@${size} >16 t1TopY`).toBeCloseTo(0.44 * r, 5);
      expect(ePrimaryFills[0]!.subpaths[0]!.pts[2]!.y - cy, `earth@${size} >16 t1BotY`).toBeCloseTo(0.86 * r, 5);
      expect(ePrimaryFills[1]!.subpaths[0]!.pts[0]!.y - cy, `earth@${size} >16 t2TopY`).toBeCloseTo(-0.20 * r, 5);
      expect(ePrimaryFills[1]!.subpaths[0]!.pts[2]!.y - cy, `earth@${size} >16 t2BotY`).toBeCloseTo(0.22 * r, 5);
      expect(ePrimaryFills[2]!.subpaths[0]!.pts[2]!.y - cy, `earth@${size} >16 capBottomY`).toBeCloseTo(-0.42 * r, 5);

      // fire >16: outer start (0.06r,-0.96r), inner start (0.04r,-0.14r) for both Bezier & fallback
      for (const omitBezier of [false, true]) {
        const fr = createGeometricRecorder({ omitBezier });
        drawElementEmblem(fr.ctx, 'fire', cx, cy, size, { bypassCache: true });
        const fPrimary = fr.paints.find((p) => p.kind === 'fill' && p.fillRule === 'evenodd')!;
        expect(fPrimary.subpaths[0]!.pts[0]!.x - cx, `fire@${size} >16 outer start x`).toBeCloseTo(0.06 * r, 5);
        expect(fPrimary.subpaths[0]!.pts[0]!.y - cy, `fire@${size} >16 outer start y`).toBeCloseTo(-0.96 * r, 5);
        expect(fPrimary.subpaths[1]!.pts[0]!.x - cx, `fire@${size} >16 inner start x`).toBeCloseTo(0.04 * r, 5);
        expect(fPrimary.subpaths[1]!.pts[0]!.y - cy, `fire@${size} >16 inner start y`).toBeCloseTo(-0.14 * r, 5);
      }
    }
  });

  it('5. preserves 13x13@(6.5,6.5) half-pixel blit parity, 1-color monochrome & custom-color purity, zero steady-state Map.set/withAlpha churn, hostile ctx saveDepth===0, and static redlines', () => {
    const cx = 64;
    const cy = 64;
    const customHex = '#C89E64';

    // 5a. Monochrome & custom-color 1-color purity across all 5 elements at 12/13/14/16px
    for (const size of MICRO_HUD_SIZES) {
      const half = size * 0.5;
      for (const el of ALL_ELEMENTS) {
        for (const [opts, expected] of [
          [{ monochrome: true, bypassCache: true }, PALETTE.textPrimary],
          [{ color: customHex, bypassCache: true }, customHex],
          [{ color: ELEMENT_COLORS[el], bypassCache: true }, ELEMENT_COLORS[el]],
        ] as const) {
          const rec = createGeometricRecorder();
          drawElementEmblem(rec.ctx, el, cx, cy, size, opts);
          const unique = new Set(rec.paints.map((p) => p.style));
          expect(unique.size, `elem:${el}@${size} 1 color`).toBe(1);
          expect(unique.has(expected), `elem:${el}@${size} exact color`).toBe(true);
          expect(rec.getSaveDepth()).toBe(0);
          expect(rec.getMaxExtent(cx, cy)).toBeLessThanOrEqual(half + 1e-4);
        }
      }
    }

    // 5b. 13x13 @ (6.5, 6.5) half-pixel integer blit parity for all 5 elements
    activeStub = installOffscreenStub();
    for (const el of ALL_ELEMENTS) {
      const dest = createGeometricRecorder();
      drawElementEmblem(dest.ctx, el, 6.5, 6.5, 13);
      expect(dest.drawImages.length, `elem:${el}@13 1 drawImage`).toBe(1);
      const blit = dest.drawImages[0]!;
      const img = blit.image;
      expect(Number.isInteger(blit.dx), `elem:${el}@13 integer dx`).toBe(true);
      expect(Number.isInteger(blit.dy), `elem:${el}@13 integer dy`).toBe(true);
      expect(img.width % 2, `elem:${el}@13 odd offscreen width`).toBe(1);
      expect(img.height % 2, `elem:${el}@13 odd offscreen height`).toBe(1);
      const offCenter = img.rec.translates[0]!;
      expect(blit.dx + offCenter.x, `elem:${el}@13 exact cx`).toBe(6.5);
      expect(blit.dy + offCenter.y, `elem:${el}@13 exact cy`).toBe(6.5);
      expect(img.rec.getMaxExtent(offCenter.x, offCenter.y), `elem:${el}@13 zero clip`).toBeLessThanOrEqual(
        6.5 + 1e-4,
      );
    }

    // 5c. Zero runtime withAlpha() and zero steady-state Map.prototype.set churn
    const withAlphaSpy = vi.spyOn(paletteModule, 'withAlpha');
    const mapSetSpy = vi.spyOn(Map.prototype, 'set');
    const steadyDest = createGeometricRecorder();
    const sweep = (bypassCache: boolean): void => {
      const opts: EmblemOptions | undefined = bypassCache ? { bypassCache: true } : undefined;
      for (const size of MICRO_HUD_SIZES) {
        for (const el of ALL_ELEMENTS) {
          drawElementEmblem(steadyDest.ctx, el, 6.5, 6.5, size, opts);
        }
      }
    };
    sweep(false);
    expect(getEmblemCacheStats().size).toBeGreaterThan(0);
    withAlphaSpy.mockClear();
    mapSetSpy.mockClear();
    sweep(false);
    sweep(false);
    sweep(true);
    expect(withAlphaSpy, 'zero runtime withAlpha').toHaveBeenCalledTimes(0);
    expect(mapSetSpy, 'zero steady-state Map.prototype.set').toHaveBeenCalledTimes(0);

    // 5d. Hostile throwing ctx getters/setters & bezierCurveTo throwing fallback
    const hostileProps = ['globalAlpha', 'lineCap', 'lineJoin', 'miterLimit', 'bezierCurveTo'] as const;
    for (const prop of hostileProps) {
      const rec = createGeometricRecorder();
      Object.defineProperty(rec.ctx as unknown as object, prop, {
        configurable: true,
        enumerable: true,
        get() {
          throw new Error(`hostile ${prop} getter`);
        },
        set() {
          throw new Error(`hostile ${prop} setter`);
        },
      });
      for (const size of [6, 12, 13, 16] as const) {
        rec.reset();
        expect(() => {
          for (const el of ALL_ELEMENTS) {
            drawElementEmblem(rec.ctx, el, 32, 32, size, { bypassCache: true });
          }
        }, `hostile ${prop}@${size}px`).not.toThrow();
        expect(rec.getSaveDepth(), `hostile ${prop}@${size}px saveDepth`).toBe(0);
        expect(rec.paints.length, `hostile ${prop}@${size}px still painted`).toBeGreaterThan(0);
      }
    }

    // 5e. Static redlines on src/render/emblems.ts (zero shadowBlur/filter/document.createElement/Math.random)
    const src = readFileSync(resolve(__dirname, '../src/render/emblems.ts'), 'utf8');
    expect(src).not.toMatch(/\bshadowBlur\b/);
    expect(src).not.toMatch(/\bctx\.filter\b/);
    expect(src).not.toMatch(/document\.createElement/);
    expect(src).not.toMatch(/Math\.random\s*\(/);
  });

  it('6. [W24 P1-2] bypasses OffscreenCanvas cache for sub-1px element emblems (0.5, 0.74, 0.75) at fractional (6.25, 6.25) with 1:1 bypassCache parity, zero renderLw floor inflation on lw=0.004, while preserving caching at size >= 1.0', () => {
    activeStub = installOffscreenStub();
    const cx = 6.25;
    const cy = 6.25;

    for (const size of [0.5, 0.74, 0.75] as const) {
      const half = size * 0.5;
      for (const el of ALL_ELEMENTS) {
        // Default lineWidth at fractional (6.25, 6.25): must bypass OffscreenCanvas cache completely
        const cachedRec = createGeometricRecorder();
        const directRec = createGeometricRecorder();
        drawElementEmblem(cachedRec.ctx, el, cx, cy, size);
        drawElementEmblem(directRec.ctx, el, cx, cy, size, { bypassCache: true });

        expect(cachedRec.drawImages.length, `elem:${el}@${size}@(6.25,6.25) bypasses cache`).toBe(0);
        expect(cachedRec.getSaveDepth(), `elem:${el}@${size} saveDepth`).toBe(0);
        expect(cachedRec.nonFiniteArgs, `elem:${el}@${size} finite`).toEqual([]);
        expect(cachedRec.ops, `elem:${el}@${size} exact op parity`).toEqual(directRec.ops);
        expect(cachedRec.paints, `elem:${el}@${size} exact 1:1 paint parity`).toEqual(directRec.paints);
        expect(
          cachedRec.getMaxExtent(cx, cy),
          `elem:${el}@${size}@(6.25,6.25) stays inside [-size/2, +size/2]`,
        ).toBeLessThanOrEqual(half + 1e-4);

        // Ultra-thin lw=0.004: must NOT inflate 12.5x to renderLw floor 0.05
        const thinCached = createGeometricRecorder();
        const thinDirect = createGeometricRecorder();
        drawElementEmblem(thinCached.ctx, el, cx, cy, size, { lineWidth: 0.004 });
        drawElementEmblem(thinDirect.ctx, el, cx, cy, size, { lineWidth: 0.004, bypassCache: true });

        expect(thinCached.drawImages.length, `elem:${el}@${size} lw=0.004 bypasses cache`).toBe(0);
        expect(thinCached.paints, `elem:${el}@${size} lw=0.004 exact 1:1 paint parity`).toEqual(thinDirect.paints);
        for (const stroke of thinCached.paints.filter((p) => p.kind === 'stroke')) {
          expect(
            stroke.lineWidth,
            `elem:${el}@${size} lw=0.004 must not inflate to 0.05 floor`,
          ).toBeLessThan(0.01);
        }
      }
    }

    const subPxStats = getEmblemCacheStats();
    expect(subPxStats.misses, 'sub-1px element draws record 0 cache misses').toBe(0);
    expect(subPxStats.hits, 'sub-1px element draws record 0 cache hits').toBe(0);
    expect(subPxStats.size, 'sub-1px element draws populate 0 cache entries').toBe(0);

    // Boundary lock: size === 1.0 continues to enter OffscreenCanvas cache cleanly (1 miss -> 1 hit)
    for (const el of ALL_ELEMENTS) {
      disposeEmblemCaches();
      const dest = createGeometricRecorder();
      drawElementEmblem(dest.ctx, el, 32, 32, 1.0);
      drawElementEmblem(dest.ctx, el, 32, 32, 1.0);
      const stats = getEmblemCacheStats();
      expect(dest.drawImages.length, `elem:${el}@1.0 cached drawImages`).toBe(2);
      expect(dest.drawImages[0]!.image, `elem:${el}@1.0 shared OffscreenCanvas`).toBe(dest.drawImages[1]!.image);
      expect(stats.misses, `elem:${el}@1.0 misses`).toBe(1);
      expect(stats.hits, `elem:${el}@1.0 hits`).toBe(1);
    }
  });
});
