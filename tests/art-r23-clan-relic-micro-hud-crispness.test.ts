import { afterEach, describe, expect, it, vi } from 'vitest';

import type { RoomMarker } from '../src/render/coords';
import {
  disposeEmblemCaches,
  drawClanEmblem,
  drawElementEmblem,
  drawRelicCategoryEmblem,
  drawRoomMarker,
  drawStatusGlyph,
  getEmblemCacheStats,
  type EmblemOptions,
  type StatusGlyphKind,
} from '../src/render/emblems';
import * as paletteModule from '../src/render/palette';
import { CLAN_COLORS, PALETTE, type ClanId, type ElementId } from '../src/render/palette';
import type { RelicCategory } from '../src/sim/index';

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
  readonly getFirstPaintAlpha: () => number | null;
  readonly getMaxExtent: (cx: number, cy: number) => number;
  readonly getMaxRawLocalAbsCoord: () => number;
  readonly reset: () => void;
}

function createGeometricRecorder(): GeometricRecorder {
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
  let firstPaintAlpha: number | null = null;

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
  let maxRawLocalAbs = 0;

  const checkFinite = (op: string, ...vals: number[]): void => {
    for (const v of vals) {
      if (!Number.isFinite(v)) {
        nonFiniteArgs.push(`${op}:${String(v)}`);
      }
    }
  };

  const recordRawLocal = (x: number, y: number): void => {
    const m = Math.max(Math.abs(x), Math.abs(y));
    if (m > maxRawLocalAbs) maxRawLocalAbs = m;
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
      recordRawLocal(x, y);
      active = { pts: [toWorld(x, y)], closed: false };
      subpaths.push(active);
      ops.push('moveTo');
    },
    lineTo(x: number, y: number) {
      checkFinite('lineTo', x, y);
      recordRawLocal(x, y);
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
      recordRawLocal(Math.abs(x) + r, Math.abs(y) + r);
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
      recordRawLocal(cpx, cpy);
      recordRawLocal(x, y);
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
    bezierCurveTo(cp1x: number, cp1y: number, cp2x: number, cp2y: number, x: number, y: number) {
      checkFinite('bezierCurveTo', cp1x, cp1y, cp2x, cp2y, x, y);
      recordRawLocal(cp1x, cp1y);
      recordRawLocal(cp2x, cp2y);
      recordRawLocal(x, y);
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
    },
    fill() {
      if (firstPaintAlpha === null) firstPaintAlpha = globalAlpha;
      for (const sp of subpaths) {
        for (const pt of sp.pts) expand(pt.x, pt.y);
      }
      paints.push({
        kind: 'fill',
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
      if (firstPaintAlpha === null) firstPaintAlpha = globalAlpha;
      expandStroke(subpaths, lineWidth * scaleMag(), lineCap, lineJoin, miterLimit);
      paints.push({
        kind: 'stroke',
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
      recordRawLocal(x, y);
      recordRawLocal(x + w, y + h);
      if (firstPaintAlpha === null) firstPaintAlpha = globalAlpha;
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
      recordRawLocal(x, y);
      recordRawLocal(x + w, y + h);
      if (firstPaintAlpha === null) firstPaintAlpha = globalAlpha;
      const p0 = toWorld(x, y);
      const p1 = toWorld(x + w, y);
      const p2 = toWorld(x + w, y + h);
      const p3 = toWorld(x, y + h);
      const sp: RecordedSubpath[] = [{ pts: [p0, p1, p2, p3], closed: true }];
      expandStroke(sp, lineWidth * scaleMag(), lineCap, lineJoin, miterLimit);
      paints.push({
        kind: 'stroke',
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

  return {
    ctx: raw as unknown as CanvasRenderingContext2D,
    paints,
    ops,
    translates,
    drawImages,
    nonFiniteArgs,
    negativeArcRadii,
    getSaveDepth: () => saveDepth,
    getFirstPaintAlpha: () => firstPaintAlpha,
    getMaxExtent: (cx: number, cy: number) =>
      Math.max(Math.abs(minX - cx), Math.abs(maxX - cx), Math.abs(minY - cy), Math.abs(maxY - cy)),
    getMaxRawLocalAbsCoord: () => maxRawLocalAbs,
    reset: () => {
      paints.length = 0;
      ops.length = 0;
      translates.length = 0;
      drawImages.length = 0;
      nonFiniteArgs.length = 0;
      negativeArcRadii.length = 0;
      firstPaintAlpha = null;
      minX = Number.POSITIVE_INFINITY;
      maxX = Number.NEGATIVE_INFINITY;
      minY = Number.POSITIVE_INFINITY;
      maxY = Number.NEGATIVE_INFINITY;
      maxRawLocalAbs = 0;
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

/**
 * Exact shortest distance from a point (px, py) to a butt-capped circular arc stroke
 * centered at (arc.cx, arc.cy) with radius arc.r, stroke width lw, spanning [startAngle, endAngle].
 */
function distPointToButtArcStroke(px: number, py: number, arc: RecordedArc, lw: number): number {
  const half = lw * 0.5;
  const rIn = Math.max(0, arc.r - half);
  const rOut = arc.r + half;

  let start = arc.startAngle;
  let end = arc.endAngle;
  if (!arc.ccw) {
    while (end < start) end += Math.PI * 2;
  } else {
    while (end > start) end -= Math.PI * 2;
  }
  const lo = Math.min(start, end);
  const hi = Math.max(start, end);

  const dx = px - arc.cx;
  const dy = py - arc.cy;
  const dist = Math.hypot(dx, dy);
  let theta = Math.atan2(dy, dx);
  while (theta < lo) theta += Math.PI * 2;
  while (theta > lo + Math.PI * 2) theta -= Math.PI * 2;

  if (theta >= lo && theta <= hi) {
    if (dist < rIn) return rIn - dist;
    if (dist > rOut) return dist - rOut;
    return 0;
  }

  // Closest point must lie on one of the two radial butt-cap end segments
  const capDist = (angle: number): number => {
    const c = Math.cos(angle);
    const s = Math.sin(angle);
    return pointToSegmentDist(
      px,
      py,
      { x: arc.cx + c * rIn, y: arc.cy + s * rIn },
      { x: arc.cx + c * rOut, y: arc.cy + s * rOut },
    );
  };
  return Math.min(capDist(start), capDist(end));
}

const ALL_CLANS: readonly ClanId[] = ['corrode', 'seal', 'echo', 'ember'];
const ALL_ELEMENTS: readonly ElementId[] = ['metal', 'wood', 'water', 'fire', 'earth'];
const ALL_ROOM_MARKERS: readonly Exclude<RoomMarker, 'none'>[] = [
  'entrance',
  'encounter',
  'relic',
  'sanctuary',
  'exit',
  'boss',
  'vault',
  'trap',
  'altar',
  'elite',
  'secret',
];
const ALL_STATUS_GLYPHS: readonly StatusGlyphKind[] = [
  'shield',
  'weakness',
  'hostility',
  'charge',
  'ally',
  'foe',
];
const ALL_RELIC_CATS: readonly RelicCategory[] = ['combat', 'dungeon', 'pact'];
const RELIC_DEFAULT_COLORS: Readonly<Record<RelicCategory, string>> = {
  combat: PALETTE.amberPrimary,
  dungeon: PALETTE.elWater,
  pact: PALETTE.weaknessViolet,
};

let activeStub: { restore: () => void } | null = null;

afterEach(() => {
  vi.restoreAllMocks();
  disposeEmblemCaches();
  if (activeStub !== null) {
    activeStub.restore();
    activeStub = null;
  }
});

describe('Stage 7 R23C — Clan (4) & Relic Category (3) Micro-HUD (12-16px) Crispness & Negative-Space Refinement', () => {
  it('1a. clan corrode @ 12/13/14/16px keeps wide right cleft & left split and separates both erosion beads >= 1.2px from arcs and each other within [-size/2, +size/2]', () => {
    const cx = 64;
    const cy = 64;

    for (const size of [12, 13, 14, 16] as const) {
      const half = size * 0.5;
      const rec = createGeometricRecorder();
      drawClanEmblem(rec.ctx, 'corrode', cx, cy, size, { bypassCache: true });
      expect(rec.getSaveDepth(), `corrode@${size} saveDepth`).toBe(0);
      expect(rec.nonFiniteArgs, `corrode@${size} finite args`).toEqual([]);
      expect(rec.negativeArcRadii, `corrode@${size} positive radii`).toEqual([]);
      expect(rec.getMaxExtent(cx, cy), `corrode@${size} bounds`).toBeLessThanOrEqual(half + 1e-4);

      const strokes = rec.paints.filter((p) => p.kind === 'stroke');
      const fills = rec.paints.filter((p) => p.kind === 'fill');
      expect(strokes.length, `corrode@${size} 2 crescent arc strokes`).toBe(2);
      expect(fills.length, `corrode@${size} 2 erosion bead fills`).toBe(2);

      const upperArc = strokes[0]!.arcs[0]!;
      const lowerArc = strokes[1]!.arcs[0]!;
      const arcLw = strokes[0]!.lineWidth;
      const bead1 = fills[0]!.arcs[0]!;
      const bead2 = fills[1]!.arcs[0]!;

      // Right cleft open vertical mouth between upper & lower arc inner corners >= 4.0px
      const innerR = upperArc.r - arcLw * 0.5;
      const rightMouth = 2 * innerR * Math.sin(Math.abs(upperArc.endAngle));
      expect(
        rightMouth,
        `corrode@${size}px right cleft mouth (${rightMouth.toFixed(2)}px) >= 4.0px`,
      ).toBeGreaterThanOrEqual(4.0);

      // Left split open vertical gap >= 1.8px
      const leftMouth = 2 * innerR * Math.sin(Math.PI - lowerArc.endAngle);
      expect(
        leftMouth,
        `corrode@${size}px left split gap (${leftMouth.toFixed(2)}px) >= 1.8px`,
      ).toBeGreaterThanOrEqual(1.8);

      // Surface clearance from each bead to both crescent arcs >= 1.2px
      for (const [bIdx, bead] of [bead1, bead2].entries()) {
        for (const [aIdx, arc] of [upperArc, lowerArc].entries()) {
          const clearance = distPointToButtArcStroke(bead.cx, bead.cy, arc, arcLw) - bead.r;
          expect(
            clearance,
            `corrode@${size}px bead#${bIdx}-to-arc#${aIdx} clearance (${clearance.toFixed(2)}px) >= 1.2px`,
          ).toBeGreaterThanOrEqual(1.2);
        }
      }

      // Bead-to-bead surface clearance >= 1.2px
      const beadGap = Math.hypot(bead1.cx - bead2.cx, bead1.cy - bead2.cy) - bead1.r - bead2.r;
      expect(
        beadGap,
        `corrode@${size}px bead-to-bead clearance (${beadGap.toFixed(2)}px) >= 1.2px`,
      ).toBeGreaterThanOrEqual(1.2);
    }
  });

  it('1b. clan seal @ 12/13/14/16px opens "回" inner square moat >= 1.2px and frame-to-tablet gap >= 1.0px within [-size/2, +size/2]', () => {
    const cx = 64;
    const cy = 64;

    for (const size of [12, 13, 14, 16] as const) {
      const half = size * 0.5;
      const rec = createGeometricRecorder();
      drawClanEmblem(rec.ctx, 'seal', cx, cy, size, { bypassCache: true });
      expect(rec.getSaveDepth(), `seal@${size} saveDepth`).toBe(0);
      expect(rec.nonFiniteArgs, `seal@${size} finite args`).toEqual([]);
      expect(rec.getMaxExtent(cx, cy), `seal@${size} bounds`).toBeLessThanOrEqual(half + 1e-4);

      const strokes = rec.paints.filter((p) => p.kind === 'stroke');
      const fills = rec.paints.filter((p) => p.kind === 'fill');
      expect(strokes.length, `seal@${size} outer rect + 2 tablet strokes`).toBe(3);
      expect(fills.length, `seal@${size} 1 inner stamp fill`).toBe(1);

      const outerRect = strokes[0]!;
      const innerStamp = fills[0]!;
      const leftTab = strokes[1]!;
      const rightTab = strokes[2]!;

      const outerMaxX = Math.max(...outerRect.subpaths[0]!.pts.map((p) => p.x));
      const outerHalf = outerMaxX - cx;
      const outerHalfLw = outerRect.lineWidth * 0.5;
      const innerMaxX = Math.max(...innerStamp.subpaths[0]!.pts.map((p) => p.x));
      const innerHalf = innerMaxX - cx;

      // "回" character inner moat >= 1.2px
      const innerMoat = outerHalf - outerHalfLw - innerHalf;
      expect(
        innerMoat,
        `seal@${size}px "回" inner moat (${innerMoat.toFixed(2)}px) >= 1.2px`,
      ).toBeGreaterThanOrEqual(1.2);

      // Outer frame to flanking tablet bars gap >= 1.0px
      const tabAbsX = Math.max(
        Math.abs(leftTab.subpaths[0]!.pts[0]!.x - cx),
        Math.abs(rightTab.subpaths[0]!.pts[0]!.x - cx),
      );
      const tabHalfLw = rightTab.lineWidth * 0.5;
      const tabGap = tabAbsX - tabHalfLw - (outerHalf + outerHalfLw);
      expect(
        tabGap,
        `seal@${size}px outer-frame-to-tablet gap (${tabGap.toFixed(2)}px) >= 1.0px`,
      ).toBeGreaterThanOrEqual(1.0);
    }
  });

  it('1c. clan echo @ 12/13/14/16px separates twin resonance arcs from chime ticks >= 1.1px and from central diamond >= 2.0px within [-size/2, +size/2]', () => {
    const cx = 64;
    const cy = 64;

    for (const size of [12, 13, 14, 16] as const) {
      const half = size * 0.5;
      const rec = createGeometricRecorder();
      drawClanEmblem(rec.ctx, 'echo', cx, cy, size, { bypassCache: true });
      expect(rec.getSaveDepth(), `echo@${size} saveDepth`).toBe(0);
      expect(rec.nonFiniteArgs, `echo@${size} finite args`).toEqual([]);
      expect(rec.negativeArcRadii, `echo@${size} positive radii`).toEqual([]);
      expect(rec.getMaxExtent(cx, cy), `echo@${size} bounds`).toBeLessThanOrEqual(half + 1e-4);

      const strokes = rec.paints.filter((p) => p.kind === 'stroke');
      const fills = rec.paints.filter((p) => p.kind === 'fill');
      expect(strokes.length, `echo@${size} 2 arcs + 1 chime ticks stroke`).toBe(3);
      expect(fills.length, `echo@${size} 1 diamond fill`).toBe(1);

      const rightArcPaint = strokes[1]!;
      const rightArc = rightArcPaint.arcs[0]!;
      const tickPaint = strokes[2]!;
      const diamondPts = fills[0]!.subpaths[0]!.pts;

      const arcHalfLw = rightArcPaint.lineWidth * 0.5;
      const tickHalfLw = tickPaint.lineWidth * 0.5;

      // Arc upper tip vs top chime tick right tip clearance (round cap to round cap) >= 1.1px
      const arcUpperTip: Pt = {
        x: rightArc.cx + Math.cos(rightArc.startAngle) * rightArc.r,
        y: rightArc.cy + Math.sin(rightArc.startAngle) * rightArc.r,
      };
      const topTickRightTip = tickPaint.subpaths[0]!.pts[1]!;
      const arcToTickGap =
        Math.hypot(arcUpperTip.x - topTickRightTip.x, arcUpperTip.y - topTickRightTip.y) -
        arcHalfLw -
        tickHalfLw;
      expect(
        arcToTickGap,
        `echo@${size}px resonance-arc-to-chime-tick clearance (${arcToTickGap.toFixed(2)}px) >= 1.1px`,
      ).toBeGreaterThanOrEqual(1.1);

      // Horizontal clearance between right crescent inner wall and diamond right tip >= 2.0px
      const arcInnerMidX = rightArc.cx + rightArc.r - arcHalfLw;
      const diamondMaxX = Math.max(...diamondPts.map((p) => p.x));
      const diamondToArcGap = arcInnerMidX - diamondMaxX;
      expect(
        diamondToArcGap,
        `echo@${size}px diamond-to-arc clearance (${diamondToArcGap.toFixed(2)}px) >= 2.0px`,
      ).toBeGreaterThanOrEqual(2.0);

      // Vertical clearance between top chime tick bottom wall and diamond top tip >= 1.8px
      const topTickY = tickPaint.subpaths[0]!.pts[0]!.y;
      const diamondMinY = Math.min(...diamondPts.map((p) => p.y));
      const diamondToTickGap = diamondMinY - (topTickY + tickHalfLw);
      expect(
        diamondToTickGap,
        `echo@${size}px diamond-to-tick vertical clearance (${diamondToTickGap.toFixed(2)}px) >= 1.8px`,
      ).toBeGreaterThanOrEqual(1.8);
    }
  });

  it('1d. clan ember @ 12/13/14/16px separates spark >= 1.2px above crown, crown >= 1.4px above base bar, and widens 3-prong valleys within [-size/2, +size/2]', () => {
    const cx = 64;
    const cy = 64;

    for (const size of [12, 13, 14, 16] as const) {
      const half = size * 0.5;
      const r = size * 0.42;
      const rec = createGeometricRecorder();
      drawClanEmblem(rec.ctx, 'ember', cx, cy, size, { bypassCache: true });
      expect(rec.getSaveDepth(), `ember@${size} saveDepth`).toBe(0);
      expect(rec.nonFiniteArgs, `ember@${size} finite args`).toEqual([]);
      expect(rec.getMaxExtent(cx, cy), `ember@${size} bounds`).toBeLessThanOrEqual(half + 1e-4);

      const fills = rec.paints.filter((p) => p.kind === 'fill');
      const strokes = rec.paints.filter((p) => p.kind === 'stroke');
      expect(fills.length, `ember@${size} spark + crown fills`).toBe(2);
      expect(strokes.length, `ember@${size} base bar stroke`).toBe(1);

      const sparkPts = fills[0]!.subpaths[0]!.pts;
      const crownPts = fills[1]!.subpaths[0]!.pts;
      const barPaint = strokes[0]!;

      const sparkBotY = Math.max(...sparkPts.map((p) => p.y));
      const crownTopY = Math.min(...crownPts.map((p) => p.y));
      const crownBotY = Math.max(...crownPts.map((p) => p.y));
      const barTopY = barPaint.subpaths[0]!.pts[0]!.y - barPaint.lineWidth * 0.5;

      const sparkGap = crownTopY - sparkBotY;
      expect(
        sparkGap,
        `ember@${size}px spark-to-crown-peak gap (${sparkGap.toFixed(2)}px) >= 1.2px`,
      ).toBeGreaterThanOrEqual(1.2);

      const barGap = barTopY - crownBotY;
      expect(
        barGap,
        `ember@${size}px crown-to-base-bar gap (${barGap.toFixed(2)}px) >= 1.4px`,
      ).toBeGreaterThanOrEqual(1.4);

      // Scan horizontal open valley channel between center peak and right side peak at y = cy and y = cy - 0.10*r
      for (const [label, scanY, minW] of [
        ['mid-valley (y=cy)', cy, 1.5],
        ['upper-valley (y=cy-0.10r)', cy - 0.10 * r, 2.1],
      ] as const) {
        const probeX = cx + 0.42 * r;
        expect(
          pointInPoly(probeX, scanY, crownPts),
          `ember@${size}px ${label} probe must be open air`,
        ).toBe(false);
        let leftWall = probeX;
        while (leftWall > cx && !pointInPoly(leftWall, scanY, crownPts)) leftWall -= 0.02;
        let rightWall = probeX;
        while (rightWall < cx + size && !pointInPoly(rightWall, scanY, crownPts)) rightWall += 0.02;
        const valleyWidth = rightWall - leftWall;
        expect(
          valleyWidth,
          `ember@${size}px ${label} open width (${valleyWidth.toFixed(2)}px) >= ${minW}px`,
        ).toBeGreaterThanOrEqual(minW);
      }
    }
  });

  it('2a. relic combat @ 12/13/14/16px separates faceted blade >= 1.1px from butt-capped wide crossguard within [-size/2, +size/2]', () => {
    const cx = 64;
    const cy = 64;

    for (const size of [12, 13, 14, 16] as const) {
      const half = size * 0.5;
      const rec = createGeometricRecorder();
      drawRelicCategoryEmblem(rec.ctx, 'combat', cx, cy, size, { bypassCache: true });
      expect(rec.getSaveDepth(), `combat@${size} saveDepth`).toBe(0);
      expect(rec.nonFiniteArgs, `combat@${size} finite args`).toEqual([]);
      expect(rec.getMaxExtent(cx, cy), `combat@${size} bounds`).toBeLessThanOrEqual(half + 1e-4);

      const fills = rec.paints.filter((p) => p.kind === 'fill');
      const strokes = rec.paints.filter((p) => p.kind === 'stroke');
      expect(fills.length, `combat@${size} 1 blade fill`).toBe(1);
      expect(strokes.length, `combat@${size} 1 crossguard+hilt stroke`).toBe(1);

      const bladePts = fills[0]!.subpaths[0]!.pts;
      const guardPaint = strokes[0]!;
      expect(guardPaint.lineCap, `combat@${size} crisp butt cap prevents overflow`).toBe('butt');

      const bladeBotY = Math.max(...bladePts.map((p) => p.y));
      const bladeMaxX = Math.max(...bladePts.map((p) => p.x)) - cx;
      const guardTopY = guardPaint.subpaths[0]!.pts[0]!.y - guardPaint.lineWidth * 0.5;
      const guardHalfW = Math.max(...guardPaint.subpaths[0]!.pts.map((p) => Math.abs(p.x - cx)));

      const bladeToGuardGap = guardTopY - bladeBotY;
      expect(
        bladeToGuardGap,
        `combat@${size}px blade-to-crossguard negative-space gap (${bladeToGuardGap.toFixed(2)}px) >= 1.1px`,
      ).toBeGreaterThanOrEqual(1.1);
      expect(
        guardHalfW / bladeMaxX,
        `combat@${size}px crossguard clearly wider than blade shoulders`,
      ).toBeGreaterThanOrEqual(1.8);
    }
  });

  it('2b. relic dungeon (explore lantern) @ 12/13/14/16px clears inner flame >= 1.0px vertically & >= 1.6px horizontally and plinth >= 1.1px within [-size/2, +size/2]', () => {
    const cx = 64;
    const cy = 64;

    for (const size of [12, 13, 14, 16] as const) {
      const half = size * 0.5;
      const rec = createGeometricRecorder();
      drawRelicCategoryEmblem(rec.ctx, 'dungeon', cx, cy, size, { bypassCache: true });
      expect(rec.getSaveDepth(), `dungeon@${size} saveDepth`).toBe(0);
      expect(rec.nonFiniteArgs, `dungeon@${size} finite args`).toEqual([]);
      expect(rec.getMaxExtent(cx, cy), `dungeon@${size} bounds`).toBeLessThanOrEqual(half + 1e-4);

      const strokes = rec.paints.filter((p) => p.kind === 'stroke');
      const fills = rec.paints.filter((p) => p.kind === 'fill');
      expect(strokes.length, `dungeon@${size} 3 strokes (eaves, body, plinth)`).toBe(3);
      expect(fills.length, `dungeon@${size} 1 flame diamond fill`).toBe(1);

      const eavesPaint = strokes[0]!;
      const bodyPaint = strokes[1]!;
      const plinthPaint = strokes[2]!;
      const flamePts = fills[0]!.subpaths[0]!.pts;

      const bodyPts = bodyPaint.subpaths[0]!.pts;
      const bodyMinX = Math.min(...bodyPts.map((p) => p.x));
      const bodyMaxX = Math.max(...bodyPts.map((p) => p.x));
      const bodyMinY = Math.min(...bodyPts.map((p) => p.y));
      const bodyMaxY = Math.max(...bodyPts.map((p) => p.y));
      const bodyHalfLw = bodyPaint.lineWidth * 0.5;

      const flameMinX = Math.min(...flamePts.map((p) => p.x));
      const flameMaxX = Math.max(...flamePts.map((p) => p.x));
      const flameMinY = Math.min(...flamePts.map((p) => p.y));
      const flameMaxY = Math.max(...flamePts.map((p) => p.y));

      const topClear = flameMinY - (bodyMinY + bodyHalfLw);
      const botClear = bodyMaxY - bodyHalfLw - flameMaxY;
      const leftClear = flameMinX - (bodyMinX + bodyHalfLw);
      const rightClear = bodyMaxX - bodyHalfLw - flameMaxX;

      expect(
        Math.min(topClear, botClear),
        `dungeon@${size}px inner flame vertical clearance (${Math.min(topClear, botClear).toFixed(2)}px) >= 1.0px`,
      ).toBeGreaterThanOrEqual(1.0);
      expect(
        Math.min(leftClear, rightClear),
        `dungeon@${size}px inner flame horizontal clearance (${Math.min(leftClear, rightClear).toFixed(2)}px) >= 1.6px`,
      ).toBeGreaterThanOrEqual(1.6);

      // Lantern body bottom outer edge to base plinth top edge >= 1.1px
      const plinthTopY = plinthPaint.subpaths[0]!.pts[0]!.y - plinthPaint.lineWidth * 0.5;
      const plinthGap = plinthTopY - (bodyMaxY + bodyHalfLw);
      expect(
        plinthGap,
        `dungeon@${size}px lantern-body-to-plinth gap (${plinthGap.toFixed(2)}px) >= 1.1px`,
      ).toBeGreaterThanOrEqual(1.1);

      // Eaves overhang wider than lantern body outer walls
      const eavesMaxX = Math.max(...eavesPaint.subpaths[0]!.pts.map((p) => p.x));
      expect(
        eavesMaxX - (bodyMaxX + bodyHalfLw),
        `dungeon@${size}px pitched eaves overhang body`,
      ).toBeGreaterThanOrEqual(0.75);
    }
  });

  it('2c. relic pact (bond concentric seal) @ 12/13/14/16px keeps outer-to-inner ring gap >= 1.2px and inner-arc-to-core gap >= 1.0px within [-size/2, +size/2]', () => {
    const cx = 64;
    const cy = 64;

    for (const size of [12, 13, 14, 16] as const) {
      const half = size * 0.5;
      const rec = createGeometricRecorder();
      drawRelicCategoryEmblem(rec.ctx, 'pact', cx, cy, size, { bypassCache: true });
      expect(rec.getSaveDepth(), `pact@${size} saveDepth`).toBe(0);
      expect(rec.nonFiniteArgs, `pact@${size} finite args`).toEqual([]);
      expect(rec.negativeArcRadii, `pact@${size} positive radii`).toEqual([]);
      expect(rec.getMaxExtent(cx, cy), `pact@${size} bounds`).toBeLessThanOrEqual(half + 1e-4);

      const strokes = rec.paints.filter((p) => p.kind === 'stroke');
      const fills = rec.paints.filter((p) => p.kind === 'fill');
      expect(strokes.length, `pact@${size} 2 concentric arc strokes`).toBe(2);
      expect(fills.length, `pact@${size} 1 core diamond fill`).toBe(1);

      const outerRingPaint = strokes[0]!;
      const innerArcPaint = strokes[1]!;
      const outerArc = outerRingPaint.arcs[0]!;
      const innerArc = innerArcPaint.arcs[0]!;
      const corePts = fills[0]!.subpaths[0]!.pts;

      const outerInnerEdge = outerArc.r - outerRingPaint.lineWidth * 0.5;
      const innerOuterEdge = innerArc.r + innerArcPaint.lineWidth * 0.5;
      const innerInnerEdge = innerArc.r - innerArcPaint.lineWidth * 0.5;
      const coreMaxR = Math.max(...corePts.map((pt) => Math.hypot(pt.x - cx, pt.y - cy)));

      const ringGap = outerInnerEdge - innerOuterEdge;
      expect(
        ringGap,
        `pact@${size}px outer-to-inner ring radial gap (${ringGap.toFixed(2)}px) >= 1.2px`,
      ).toBeGreaterThanOrEqual(1.2);

      const coreGap = innerInnerEdge - coreMaxR;
      expect(
        coreGap,
        `pact@${size}px inner-arc-to-core radial gap (${coreGap.toFixed(2)}px) >= 1.0px`,
      ).toBeGreaterThanOrEqual(1.0);
    }
  });

  it('3. enforces strict 16.0 vs 16.25 LOD cache & scale-normalized branch isolation while preserving 100% bit-identical >16px paths and 6..11px non-degeneracy safety', () => {
    const cx = 64;
    const cy = 64;

    // 3a. 16.0 vs 16.25 cache isolation + exact direct-vector scale-normalized branch separation for all 7 emblems
    activeStub = installOffscreenStub();
    const r16 = 16.0 * 0.42;
    const r1625 = 16.25 * 0.42;

    for (const clan of ALL_CLANS) {
      const dest = createGeometricRecorder();
      drawClanEmblem(dest.ctx, clan, 32, 32, 16.0);
      drawClanEmblem(dest.ctx, clan, 32, 32, 16.25);
      expect(dest.drawImages.length, `clan:${clan} 16.0 vs 16.25`).toBe(2);
      expect(dest.drawImages[0]!.image, `clan:${clan} isolated cache canvas`).not.toBe(
        dest.drawImages[1]!.image,
      );

      // Direct vector calls at exact 16.0 vs 16.25 prove isMicro branch flips precisely at 16
      const v16 = createGeometricRecorder();
      const v1625 = createGeometricRecorder();
      drawClanEmblem(v16.ctx, clan, cx, cy, 16.0, { bypassCache: true });
      drawClanEmblem(v1625.ctx, clan, cx, cy, 16.25, { bypassCache: true });

      if (clan === 'corrode') {
        const arc16 = v16.paints.find((p) => p.kind === 'stroke')!.arcs[0]!;
        const arc1625 = v1625.paints.find((p) => p.kind === 'stroke')!.arcs[0]!;
        expect(arc16.r / r16, 'corrode@16.0 micro arcR/r === 0.74').toBeCloseTo(0.74, 5);
        expect(arc1625.r / r1625, 'corrode@16.25 standard arcR/r === 0.78').toBeCloseTo(0.78, 5);
      } else if (clan === 'seal') {
        const rect16 = v16.paints.find((p) => p.kind === 'stroke')!;
        const rect1625 = v1625.paints.find((p) => p.kind === 'stroke')!;
        const oh16 = (Math.max(...rect16.subpaths[0]!.pts.map((p) => p.x)) - cx) / r16;
        const oh1625 = (Math.max(...rect1625.subpaths[0]!.pts.map((p) => p.x)) - cx) / r1625;
        expect(oh16, 'seal@16.0 micro outerHalf/r === 0.55').toBeCloseTo(0.55, 5);
        expect(oh1625, 'seal@16.25 standard outerHalf/r === 0.48').toBeCloseTo(0.48, 5);
      } else if (clan === 'echo') {
        const arc16 = v16.paints.find((p) => p.kind === 'stroke')!.arcs[0]!;
        const arc1625 = v1625.paints.find((p) => p.kind === 'stroke')!.arcs[0]!;
        expect(arc16.r / r16, 'echo@16.0 micro ringR/r === 0.96').toBeCloseTo(0.96, 5);
        expect(arc1625.r / r1625, 'echo@16.25 standard ringR/r === 0.86').toBeCloseTo(0.86, 5);
      } else if (clan === 'ember') {
        const bar16 = v16.paints.find((p) => p.kind === 'stroke')!;
        const bar1625 = v1625.paints.find((p) => p.kind === 'stroke')!;
        expect((bar16.subpaths[0]!.pts[0]!.y - cy) / r16, 'ember@16.0 micro barY/r === 0.94').toBeCloseTo(
          0.94,
          5,
        );
        expect(
          (bar1625.subpaths[0]!.pts[0]!.y - cy) / r1625,
          'ember@16.25 standard barY/r === 0.82',
        ).toBeCloseTo(0.82, 5);
      }
    }

    for (const cat of ALL_RELIC_CATS) {
      const dest = createGeometricRecorder();
      drawRelicCategoryEmblem(dest.ctx, cat, 32, 32, 16.0);
      drawRelicCategoryEmblem(dest.ctx, cat, 32, 32, 16.25);
      expect(dest.drawImages.length, `relic:${cat} 16.0 vs 16.25`).toBe(2);
      expect(dest.drawImages[0]!.image, `relic:${cat} isolated cache canvas`).not.toBe(
        dest.drawImages[1]!.image,
      );

      const v16 = createGeometricRecorder();
      const v1625 = createGeometricRecorder();
      drawRelicCategoryEmblem(v16.ctx, cat, cx, cy, 16.0, { bypassCache: true });
      drawRelicCategoryEmblem(v1625.ctx, cat, cx, cy, 16.25, { bypassCache: true });

      if (cat === 'combat') {
        const s16 = v16.paints.find((p) => p.kind === 'stroke')!;
        const s1625 = v1625.paints.find((p) => p.kind === 'stroke')!;
        expect(s16.lineCap, 'combat@16.0 micro butt cap').toBe('butt');
        expect(s1625.lineCap, 'combat@16.25 standard square cap').toBe('square');
      } else if (cat === 'dungeon') {
        const s16 = v16.paints.find((p) => p.kind === 'stroke')!;
        const s1625 = v1625.paints.find((p) => p.kind === 'stroke')!;
        expect(s16.subpaths[0]!.closed, 'dungeon@16.0 micro open eaves').toBe(false);
        expect(s1625.subpaths[0]!.closed, 'dungeon@16.25 standard closed triangle').toBe(true);
      } else if (cat === 'pact') {
        const a16 = v16.paints.find((p) => p.kind === 'stroke')!.arcs[0]!;
        const a1625 = v1625.paints.find((p) => p.kind === 'stroke')!.arcs[0]!;
        expect(a16.r / r16, 'pact@16.0 micro outerR/r === 1.02').toBeCloseTo(1.02, 5);
        expect(a1625.r / r1625, 'pact@16.25 standard outerR/r === 0.86').toBeCloseTo(0.86, 5);
      }
    }

    // 3b. Exact >16px geometry invariance checks (16.25, 24, 32, 64) for all 7 emblems
    for (const size of [16.25, 24, 32, 64] as const) {
      const r = size * 0.42;
      const half = size * 0.5;

      // corrode >16: arcR === 0.78*r, ox === -0.16*r
      const cor = createGeometricRecorder();
      drawClanEmblem(cor.ctx, 'corrode', cx, cy, size, { bypassCache: true });
      const corArc = cor.paints.find((p) => p.kind === 'stroke')!.arcs[0]!;
      expect(corArc.cx - cx, `corrode@${size} >16 ox preserved`).toBeCloseTo(-0.16 * r, 5);
      expect(corArc.r, `corrode@${size} >16 arcR preserved`).toBeCloseTo(0.78 * r, 5);
      expect(cor.getMaxExtent(cx, cy), `corrode@${size} bounds`).toBeLessThanOrEqual(half + 1e-4);

      // seal >16: outerHalf === (r < 7.8 ? 0.48 : 0.56) * r
      const sl = createGeometricRecorder();
      drawClanEmblem(sl.ctx, 'seal', cx, cy, size, { bypassCache: true });
      const slRect = sl.paints.find((p) => p.kind === 'stroke')!;
      const slOuterHalf = Math.max(...slRect.subpaths[0]!.pts.map((p) => p.x)) - cx;
      expect(slOuterHalf, `seal@${size} >16 outerHalf preserved`).toBeCloseTo(
        (r < 7.8 ? 0.48 : 0.56) * r,
        5,
      );

      // echo >16: ringR === 0.86*r, offsetX === 0.14*r
      const ec = createGeometricRecorder();
      drawClanEmblem(ec.ctx, 'echo', cx, cy, size, { bypassCache: true });
      const ecArc = ec.paints.find((p) => p.kind === 'stroke')!.arcs[0]!;
      expect(ecArc.cx - cx, `echo@${size} >16 offsetX preserved`).toBeCloseTo(0.14 * r, 5);
      expect(ecArc.r, `echo@${size} >16 ringR preserved`).toBeCloseTo(0.86 * r, 5);

      // ember >16: barY === 0.82*r
      const em = createGeometricRecorder();
      drawClanEmblem(em.ctx, 'ember', cx, cy, size, { bypassCache: true });
      const emBar = em.paints.find((p) => p.kind === 'stroke')!;
      expect(emBar.subpaths[0]!.pts[0]!.y - cy, `ember@${size} >16 barY preserved`).toBeCloseTo(
        0.82 * r,
        5,
      );

      // combat >16: lineCap === 'square', guardY === 0.38*r
      const cb = createGeometricRecorder();
      drawRelicCategoryEmblem(cb.ctx, 'combat', cx, cy, size, { bypassCache: true });
      const cbStroke = cb.paints.find((p) => p.kind === 'stroke')!;
      expect(cbStroke.lineCap, `combat@${size} >16 square cap preserved`).toBe('square');
      expect(cbStroke.subpaths[0]!.pts[0]!.y - cy, `combat@${size} >16 guardY preserved`).toBeCloseTo(
        0.38 * r,
        5,
      );

      // dungeon >16: closed triangle eaves, plinthY === 0.80*r
      const dg = createGeometricRecorder();
      drawRelicCategoryEmblem(dg.ctx, 'dungeon', cx, cy, size, { bypassCache: true });
      const dgStrokes = dg.paints.filter((p) => p.kind === 'stroke');
      expect(dgStrokes[0]!.subpaths[0]!.closed, `dungeon@${size} >16 closed eaves preserved`).toBe(true);
      expect(dgStrokes[2]!.subpaths[0]!.pts[0]!.y - cy, `dungeon@${size} >16 plinthY preserved`).toBeCloseTo(
        0.80 * r,
        5,
      );

      // pact >16: outerR === 0.86*r, innerR === 0.44*r
      const pt = createGeometricRecorder();
      drawRelicCategoryEmblem(pt.ctx, 'pact', cx, cy, size, { bypassCache: true });
      const ptStrokes = pt.paints.filter((p) => p.kind === 'stroke');
      expect(ptStrokes[0]!.arcs[0]!.r, `pact@${size} >16 outerR preserved`).toBeCloseTo(0.86 * r, 5);
      expect(ptStrokes[1]!.arcs[0]!.r, `pact@${size} >16 innerR preserved`).toBeCloseTo(0.44 * r, 5);
    }

    // 3c. Tiny 6..11px safety: positive radii, finite args, balanced saveDepth, strict [-size/2, +size/2] containment
    for (const size of [6, 7, 8, 9, 10, 11] as const) {
      const half = size * 0.5;
      for (const monochrome of [false, true]) {
        for (const clan of ALL_CLANS) {
          const rec = createGeometricRecorder();
          drawClanEmblem(rec.ctx, clan, cx, cy, size, { monochrome, bypassCache: true });
          expect(rec.getSaveDepth(), `clan:${clan}@${size} mono=${monochrome} saveDepth`).toBe(0);
          expect(rec.nonFiniteArgs, `clan:${clan}@${size} mono=${monochrome} finite`).toEqual([]);
          expect(rec.negativeArcRadii, `clan:${clan}@${size} mono=${monochrome} positive radii`).toEqual([]);
          expect(rec.getMaxExtent(cx, cy), `clan:${clan}@${size} mono=${monochrome} bounds`).toBeLessThanOrEqual(
            half + 1e-4,
          );
          expect(rec.paints.length, `clan:${clan}@${size} mono=${monochrome} painted`).toBeGreaterThan(0);
        }
        for (const cat of ALL_RELIC_CATS) {
          const rec = createGeometricRecorder();
          drawRelicCategoryEmblem(rec.ctx, cat, cx, cy, size, { monochrome, bypassCache: true });
          expect(rec.getSaveDepth(), `relic:${cat}@${size} mono=${monochrome} saveDepth`).toBe(0);
          expect(rec.nonFiniteArgs, `relic:${cat}@${size} mono=${monochrome} finite`).toEqual([]);
          expect(rec.negativeArcRadii, `relic:${cat}@${size} mono=${monochrome} positive radii`).toEqual([]);
          expect(rec.getMaxExtent(cx, cy), `relic:${cat}@${size} mono=${monochrome} bounds`).toBeLessThanOrEqual(
            half + 1e-4,
          );
          expect(rec.paints.length, `relic:${cat}@${size} mono=${monochrome} painted`).toBeGreaterThan(0);
        }
      }
    }
  });

  it('4. preserves strict 1-color monochrome & custom-color purity, 13x13 @ (6.5,6.5) half-pixel alignment, zero steady-state Map.set/withAlpha churn, and hostile throwing ctx guards', () => {
    const cx = 64;
    const cy = 64;
    const customHex = '#C89E64';

    // 4a. Monochrome & custom-color purity at micro sizes [12, 13, 14, 16]
    for (const size of [12, 13, 14, 16] as const) {
      const half = size * 0.5;
      for (const clan of ALL_CLANS) {
        for (const [opts, expectedColor] of [
          [{ monochrome: true, bypassCache: true }, PALETTE.textPrimary],
          [{ color: customHex, bypassCache: true }, customHex],
          [{ color: CLAN_COLORS[clan], bypassCache: true }, CLAN_COLORS[clan]],
        ] as const) {
          const rec = createGeometricRecorder();
          drawClanEmblem(rec.ctx, clan, cx, cy, size, opts);
          const unique = new Set(rec.paints.map((p) => p.style));
          expect(unique.size, `clan:${clan}@${size} strictly 1 color`).toBe(1);
          expect(unique.has(expectedColor), `clan:${clan}@${size} color match`).toBe(true);
          expect(rec.getSaveDepth()).toBe(0);
          expect(rec.getMaxExtent(cx, cy)).toBeLessThanOrEqual(half + 1e-4);
        }
      }
      for (const cat of ALL_RELIC_CATS) {
        for (const [opts, expectedColor] of [
          [{ monochrome: true, bypassCache: true }, PALETTE.textPrimary],
          [{ color: customHex, bypassCache: true }, customHex],
          [{ color: RELIC_DEFAULT_COLORS[cat], bypassCache: true }, RELIC_DEFAULT_COLORS[cat]],
        ] as const) {
          const rec = createGeometricRecorder();
          drawRelicCategoryEmblem(rec.ctx, cat, cx, cy, size, opts);
          const unique = new Set(rec.paints.map((p) => p.style));
          expect(unique.size, `relic:${cat}@${size} strictly 1 color`).toBe(1);
          expect(unique.has(expectedColor), `relic:${cat}@${size} color match`).toBe(true);
          expect(rec.getSaveDepth()).toBe(0);
          expect(rec.getMaxExtent(cx, cy)).toBeLessThanOrEqual(half + 1e-4);
        }
      }
    }

    // 4b. 13x13 @ (6.5, 6.5) half-pixel integer blit alignment for all 4 clans + 3 relic categories
    activeStub = installOffscreenStub();
    const assertHalfPixelBlit = (
      label: string,
      drawFn: (ctx: CanvasRenderingContext2D) => void,
    ): void => {
      const dest = createGeometricRecorder();
      drawFn(dest.ctx);
      expect(dest.drawImages.length, `${label}: 1 drawImage`).toBe(1);
      const blit = dest.drawImages[0]!;
      const img = blit.image;
      expect(Number.isInteger(blit.dx), `${label}: integer dx`).toBe(true);
      expect(Number.isInteger(blit.dy), `${label}: integer dy`).toBe(true);
      expect(img.width % 2, `${label}: odd offscreen width`).toBe(1);
      expect(img.height % 2, `${label}: odd offscreen height`).toBe(1);
      const offCenter = img.rec.translates[0]!;
      expect(blit.dx + offCenter.x, `${label}: exact cx`).toBe(6.5);
      expect(blit.dy + offCenter.y, `${label}: exact cy`).toBe(6.5);
      expect(img.rec.getMaxExtent(offCenter.x, offCenter.y), `${label}: zero offscreen clip`).toBeLessThanOrEqual(
        6.5 + 1e-4,
      );
    };

    for (const clan of ALL_CLANS) {
      assertHalfPixelBlit(`clan:${clan}@13@(6.5,6.5)`, (ctx) => drawClanEmblem(ctx, clan, 6.5, 6.5, 13));
    }
    for (const cat of ALL_RELIC_CATS) {
      assertHalfPixelBlit(`relic:${cat}@13@(6.5,6.5)`, (ctx) =>
        drawRelicCategoryEmblem(ctx, cat, 6.5, 6.5, 13),
      );
    }

    // 4c. Zero Map.prototype.set and zero runtime withAlpha() churn in steady-state cached & direct modes
    const withAlphaSpy = vi.spyOn(paletteModule, 'withAlpha');
    const mapSetSpy = vi.spyOn(Map.prototype, 'set');
    const steadyDest = createGeometricRecorder();
    const sweepMicro = (bypassCache: boolean): void => {
      const opts: EmblemOptions | undefined = bypassCache ? { bypassCache: true } : undefined;
      for (const size of [12, 13, 14, 16] as const) {
        for (const clan of ALL_CLANS) drawClanEmblem(steadyDest.ctx, clan, 6.5, 6.5, size, opts);
        for (const cat of ALL_RELIC_CATS) drawRelicCategoryEmblem(steadyDest.ctx, cat, 6.5, 6.5, size, opts);
      }
    };
    sweepMicro(false); // warmup cache
    expect(getEmblemCacheStats().size).toBeGreaterThan(0);

    withAlphaSpy.mockClear();
    mapSetSpy.mockClear();
    sweepMicro(false);
    sweepMicro(false);
    sweepMicro(true);
    expect(withAlphaSpy, 'zero runtime withAlpha').toHaveBeenCalledTimes(0);
    expect(mapSetSpy, 'zero steady-state Map.prototype.set').toHaveBeenCalledTimes(0);

    // 4d. Hostile throwing ctx getters/setters (globalAlpha, lineCap, lineJoin, miterLimit, strokeRect, fillRect)
    const hostileProps = ['globalAlpha', 'lineCap', 'lineJoin', 'miterLimit', 'strokeRect', 'fillRect'] as const;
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
          for (const clan of ALL_CLANS) drawClanEmblem(rec.ctx, clan, 32, 32, size, { bypassCache: true });
          for (const cat of ALL_RELIC_CATS)
            drawRelicCategoryEmblem(rec.ctx, cat, 32, 32, size, { bypassCache: true });
        }, `hostile ${prop}@${size}px`).not.toThrow();
        expect(rec.getSaveDepth(), `hostile ${prop}@${size}px saveDepth`).toBe(0);
        expect(rec.paints.length, `hostile ${prop}@${size}px still painted`).toBeGreaterThan(0);
      }
    }

    // Sanity no-regression smoke touch on untouched sibling entry points
    const smokeRec = createGeometricRecorder();
    drawElementEmblem(smokeRec.ctx, 'metal', 32, 32, 13, { bypassCache: true });
    drawRoomMarker(smokeRec.ctx, 'boss', 32, 32, 13, { bypassCache: true });
    drawStatusGlyph(smokeRec.ctx, 'shield', 32, 32, 13, { bypassCache: true });
    expect(smokeRec.getSaveDepth()).toBe(0);
  });

  it('5a. [A6-4] keeps all 29 emblems (4 clans, 5 elements, 11 room markers, 6 status glyphs, 3 relic categories) strictly inside [-size/2, +size/2] with miter-aware stroke bounds at tiny sizes < 8px', () => {
    const cx = 64;
    const cy = 64;
    const tinySizes = [0.5, 1, 2, 3, 4, 5, 6, 7, 7.5] as const;

    const allEmblems: ReadonlyArray<{
      readonly label: string;
      readonly draw: (ctx: CanvasRenderingContext2D, size: number, opts?: EmblemOptions) => void;
    }> = [
      ...ALL_CLANS.map((id) => ({
        label: `clan:${id}`,
        draw: (ctx: CanvasRenderingContext2D, size: number, opts?: EmblemOptions) =>
          drawClanEmblem(ctx, id, cx, cy, size, opts),
      })),
      ...ALL_ELEMENTS.map((id) => ({
        label: `elem:${id}`,
        draw: (ctx: CanvasRenderingContext2D, size: number, opts?: EmblemOptions) =>
          drawElementEmblem(ctx, id, cx, cy, size, opts),
      })),
      ...ALL_ROOM_MARKERS.map((id) => ({
        label: `room:${id}`,
        draw: (ctx: CanvasRenderingContext2D, size: number, opts?: EmblemOptions) =>
          drawRoomMarker(ctx, id, cx, cy, size, opts),
      })),
      ...ALL_STATUS_GLYPHS.map((id) => ({
        label: `status:${id}`,
        draw: (ctx: CanvasRenderingContext2D, size: number, opts?: EmblemOptions) =>
          drawStatusGlyph(ctx, id, cx, cy, size, opts),
      })),
      ...ALL_RELIC_CATS.map((id) => ({
        label: `relic:${id}`,
        draw: (ctx: CanvasRenderingContext2D, size: number, opts?: EmblemOptions) =>
          drawRelicCategoryEmblem(ctx, id, cx, cy, size, opts),
      })),
    ];

    expect(allEmblems.length).toBe(29);

    const directOverflows: string[] = [];
    for (const size of tinySizes) {
      const half = size * 0.5;
      for (const monochrome of [false, true]) {
        for (const emblem of allEmblems) {
          const rec = createGeometricRecorder();
          emblem.draw(rec.ctx, size, { monochrome, bypassCache: true });
          expect(rec.getSaveDepth(), `${emblem.label}@${size} mono=${monochrome} saveDepth`).toBe(0);
          expect(rec.nonFiniteArgs, `${emblem.label}@${size} mono=${monochrome} finite`).toEqual([]);
          expect(rec.negativeArcRadii, `${emblem.label}@${size} mono=${monochrome} positive radii`).toEqual([]);
          expect(rec.paints.length, `${emblem.label}@${size} mono=${monochrome} painted`).toBeGreaterThan(0);
          const extent = rec.getMaxExtent(cx, cy);
          if (extent > half + 1e-4) {
            directOverflows.push(
              `${emblem.label}@${size} mono=${monochrome}: ${extent.toFixed(3)} > ${half.toFixed(3)}`,
            );
          }
        }
      }
    }
    expect(directOverflows, 'All 29 emblems must stay inside [-size/2, +size/2] for direct size < 8').toEqual([]);

    // Also verify cached offscreen rasterizations for half-integer/integer tiny sizes >= 1 stay within [-size/2, +size/2]
    activeStub = installOffscreenStub();
    const cachedOverflows: string[] = [];
    for (const size of [1, 1.5, 2, 4, 5, 6, 7, 7.5] as const) {
      const half = size * 0.5;
      disposeEmblemCaches();
      for (const emblem of allEmblems) {
        const dest = createGeometricRecorder();
        emblem.draw(dest.ctx, size);
        expect(dest.drawImages.length, `cached ${emblem.label}@${size} drawImage`).toBe(1);
        const img = dest.drawImages[0]!.image;
        const offCenter = img.rec.translates[0]!;
        const extent = img.rec.getMaxExtent(offCenter.x, offCenter.y);
        if (extent > half + 1e-4) {
          cachedOverflows.push(
            `cached ${emblem.label}@${size}: ${extent.toFixed(3)} > ${half.toFixed(3)}`,
          );
        }
      }
    }
    expect(cachedOverflows, 'All 29 cached emblems must stay inside [-size/2, +size/2] for size in [1, 7.5]').toEqual([]);
  });

  it('5b. [A6-4 / W24 P1-2] falls back directly to renderVector for sub-1px sizes (0.1, 0.2, 0.5, 0.74, 0.75) including fractional (6.25, 6.25) and tiny lw=0.004 so cached vs bypassCache geometry matches 1:1 with zero cache bleed or renderLw floor inflation', () => {
    activeStub = installOffscreenStub();

    const makeSamples = (
      cx: number,
      cy: number,
    ): ReadonlyArray<{
      readonly label: string;
      readonly draw: (ctx: CanvasRenderingContext2D, size: number, opts?: EmblemOptions) => void;
    }> => [
      ...ALL_CLANS.map((id) => ({
        label: `clan:${id}`,
        draw: (ctx: CanvasRenderingContext2D, size: number, opts?: EmblemOptions) =>
          drawClanEmblem(ctx, id, cx, cy, size, opts),
      })),
      ...ALL_ELEMENTS.map((id) => ({
        label: `elem:${id}`,
        draw: (ctx: CanvasRenderingContext2D, size: number, opts?: EmblemOptions) =>
          drawElementEmblem(ctx, id, cx, cy, size, opts),
      })),
      ...ALL_ROOM_MARKERS.map((id) => ({
        label: `room:${id}`,
        draw: (ctx: CanvasRenderingContext2D, size: number, opts?: EmblemOptions) =>
          drawRoomMarker(ctx, id, cx, cy, size, opts),
      })),
      ...ALL_STATUS_GLYPHS.map((id) => ({
        label: `status:${id}`,
        draw: (ctx: CanvasRenderingContext2D, size: number, opts?: EmblemOptions) =>
          drawStatusGlyph(ctx, id, cx, cy, size, opts),
      })),
      ...ALL_RELIC_CATS.map((id) => ({
        label: `relic:${id}`,
        draw: (ctx: CanvasRenderingContext2D, size: number, opts?: EmblemOptions) =>
          drawRelicCategoryEmblem(ctx, id, cx, cy, size, opts),
      })),
    ];

    for (const [cx, cy] of [
      [64, 64],
      [6.25, 6.25],
    ] as const) {
      const samples = makeSamples(cx, cy);
      for (const size of [0.1, 0.2, 0.5, 0.74, 0.75] as const) {
        const half = size * 0.5;
        for (const sample of samples) {
          const cachedRec = createGeometricRecorder();
          const directRec = createGeometricRecorder();

          sample.draw(cachedRec.ctx, size);
          sample.draw(directRec.ctx, size, { bypassCache: true });

          expect(
            cachedRec.drawImages.length,
            `${sample.label}@${size}@(${cx},${cy}) must skip OffscreenCanvas cache and render directly`,
          ).toBe(0);
          expect(cachedRec.getSaveDepth(), `${sample.label}@${size}@(${cx},${cy}) saveDepth`).toBe(0);
          expect(cachedRec.nonFiniteArgs, `${sample.label}@${size}@(${cx},${cy}) finite`).toEqual([]);
          expect(cachedRec.negativeArcRadii, `${sample.label}@${size}@(${cx},${cy}) positive radii`).toEqual([]);
          expect(cachedRec.ops, `${sample.label}@${size}@(${cx},${cy}) exact op stream parity`).toEqual(directRec.ops);
          expect(cachedRec.paints, `${sample.label}@${size}@(${cx},${cy}) exact paint geometry parity`).toEqual(
            directRec.paints,
          );
          expect(
            cachedRec.getMaxExtent(cx, cy),
            `${sample.label}@${size}@(${cx},${cy}) extent must stay inside [-size/2, +size/2]`,
          ).toBeLessThanOrEqual(half + 1e-4);
        }
      }
    }

    // Zero renderLw floor inflation (e.g. lw=0.004 must NOT inflate 12.5x to 0.05) at size=0.5 & 0.75 on fractional (6.25, 6.25)
    const fracSamples = makeSamples(6.25, 6.25);
    for (const size of [0.5, 0.75] as const) {
      for (const sample of fracSamples) {
        const cachedRec = createGeometricRecorder();
        const directRec = createGeometricRecorder();
        sample.draw(cachedRec.ctx, size, { lineWidth: 0.004 });
        sample.draw(directRec.ctx, size, { lineWidth: 0.004, bypassCache: true });

        expect(
          cachedRec.drawImages.length,
          `${sample.label}@${size} lw=0.004@(6.25,6.25) bypasses cache`,
        ).toBe(0);
        expect(
          cachedRec.paints,
          `${sample.label}@${size} lw=0.004@(6.25,6.25) exact 1:1 paint parity`,
        ).toEqual(directRec.paints);
        for (const stroke of cachedRec.paints.filter((p) => p.kind === 'stroke')) {
          expect(
            stroke.lineWidth,
            `${sample.label}@${size} lw=0.004 must not inflate to 0.05 floor`,
          ).toBeLessThan(0.01);
        }
      }
    }

    const stats = getEmblemCacheStats();
    expect(stats.misses, 'sub-1px (< 1) draws must record 0 cache misses').toBe(0);
    expect(stats.hits, 'sub-1px (< 1) draws must record 0 cache hits').toBe(0);
    expect(stats.size, 'sub-1px (< 1) draws must populate 0 cache entries').toBe(0);
  });

  it('5c. [A6-4-R2] isolates size < 7 (e.g. 6.9 -> 6.75) from size >= 7 (7.0) across default and custom lineWidth=0.6 without branch crossover or cache-key collision', () => {
    activeStub = installOffscreenStub();
    const cx = 32;
    const cy = 32;

    const boundaryEmblems: ReadonlyArray<{
      readonly label: string;
      readonly draw: (ctx: CanvasRenderingContext2D, size: number, opts?: EmblemOptions) => void;
      readonly getTargetStrokeLw: (rec: GeometricRecorder) => number;
      readonly expectedFactorBelow7: number;
      readonly expectedFloorAt7: number;
    }> = [
      {
        label: 'clan:ember',
        draw: (ctx, size, opts) => drawClanEmblem(ctx, 'ember', cx, cy, size, opts),
        getTargetStrokeLw: (rec) => rec.paints.filter((p) => p.kind === 'stroke')[0]!.lineWidth,
        expectedFactorBelow7: 1.1,
        expectedFloorAt7: 1.1,
      },
      {
        label: 'clan:seal',
        draw: (ctx, size, opts) => drawClanEmblem(ctx, 'seal', cx, cy, size, opts),
        getTargetStrokeLw: (rec) => rec.paints.filter((p) => p.kind === 'stroke')[1]!.lineWidth,
        expectedFactorBelow7: 0.85,
        expectedFloorAt7: 0.85,
      },
      {
        label: 'relic:dungeon',
        draw: (ctx, size, opts) => drawRelicCategoryEmblem(ctx, 'dungeon', cx, cy, size, opts),
        getTargetStrokeLw: (rec) => rec.paints.filter((p) => p.kind === 'stroke')[2]!.lineWidth,
        expectedFactorBelow7: 1.0,
        expectedFloorAt7: 1.0,
      },
    ];

    for (const item of boundaryEmblems) {
      // 1) Default lineWidth: cached @ 6.9 stays in size < 7 branch (no +81% jump to >=7 floor) and stays close to direct @ 6.9
      disposeEmblemCaches();
      const cachedDest = createGeometricRecorder();
      const directRec = createGeometricRecorder();
      item.draw(cachedDest.ctx, 6.9);
      item.draw(directRec.ctx, 6.9, { bypassCache: true });

      expect(cachedDest.drawImages.length, `${item.label}@6.9 cached drawImage`).toBe(1);
      const cachedLw69 = item.getTargetStrokeLw(cachedDest.drawImages[0]!.image.rec);
      const directLw69 = item.getTargetStrokeLw(directRec);
      expect(
        Math.abs(cachedLw69 - directLw69),
        `${item.label}@6.9 cached (${cachedLw69.toFixed(4)}) vs direct (${directLw69.toFixed(4)}) must not jump to >=7 floor`,
      ).toBeLessThan(0.08);
      expect(
        cachedLw69,
        `${item.label}@6.9 cached lw stays strictly below >=7 floor (${item.expectedFloorAt7})`,
      ).toBeLessThan(item.expectedFloorAt7 - 0.15);

      // 2) Custom lineWidth=0.6: 6.9 vs 7.0 MUST NOT collide on the same OffscreenCanvas cache key
      disposeEmblemCaches();
      const collisionDest = createGeometricRecorder();
      item.draw(collisionDest.ctx, 6.9, { lineWidth: 0.6 });
      item.draw(collisionDest.ctx, 7.0, { lineWidth: 0.6 });

      expect(collisionDest.drawImages.length, `${item.label} 6.9 vs 7.0 drawImages`).toBe(2);
      expect(
        collisionDest.drawImages[0]!.image,
        `${item.label} 6.9 vs 7.0 with { lineWidth: 0.6 } must NOT share cache entry`,
      ).not.toBe(collisionDest.drawImages[1]!.image);
      expect(getEmblemCacheStats().misses, `${item.label} 6.9 vs 7.0 misses`).toBe(2);
      expect(getEmblemCacheStats().hits, `${item.label} 6.9 vs 7.0 hits`).toBe(0);

      const lw69Custom = item.getTargetStrokeLw(collisionDest.drawImages[0]!.image.rec);
      const lw70Custom = item.getTargetStrokeLw(collisionDest.drawImages[1]!.image.rec);
      expect(lw69Custom, `${item.label}@6.9 lw=0.6 proportional branch`).toBeCloseTo(
        0.6 * item.expectedFactorBelow7,
        5,
      );
      expect(lw70Custom, `${item.label}@7.0 lw=0.6 >=7 floor branch`).toBeCloseTo(
        item.expectedFloorAt7,
        5,
      );
    }
  });
});
