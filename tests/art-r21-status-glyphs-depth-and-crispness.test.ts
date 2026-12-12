import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  disposeEmblemCaches,
  drawElementEmblem,
  drawRoomMarker,
  drawStatusGlyph,
  getEmblemCacheStats,
  type EmblemOptions,
  type StatusGlyphKind,
} from '../src/render/emblems';
import * as paletteModule from '../src/render/palette';
import { PALETTE, hexToRgb } from '../src/render/palette';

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
  readonly drawImages: Array<{ image: StubOffscreenCanvas; dx: number; dy: number; dw: number; dh: number }>;
  readonly nonFiniteArgs: string[];
  readonly negativeArcRadii: number[];
  readonly getSaveDepth: () => number;
  readonly getFirstPaintAlpha: () => number | null;
  readonly getMaxExtent: (cx: number, cy: number) => number;
  readonly getMaxRawLocalAbsCoord: () => number;
  readonly reset: () => void;
}

function matchesRgb(style: string, hex: string): boolean {
  const s = style.trim().toLowerCase();
  if (s === hex.toLowerCase()) {
    return true;
  }
  const { r, g, b } = hexToRgb(hex);
  const m = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)(?:\s*,\s*[0-9.]+)?\s*\)$/i.exec(s);
  return m !== null && Number(m[1]) === r && Number(m[2]) === g && Number(m[3]) === b;
}

function createGeometricRecorder(): GeometricRecorder {
  let tx = 0;
  let ty = 0;
  let sx = 1;
  let sy = 1;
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
    tx: number;
    ty: number;
    sx: number;
    sy: number;
    globalAlpha: number;
    fillStyle: string;
    strokeStyle: string;
    lineWidth: number;
    lineCap: string;
    lineJoin: string;
    miterLimit: number;
  }> = [];

  let subpaths: RecordedSubpath[] = [];
  let active: RecordedSubpath | null = null;
  let arcs: RecordedArc[] = [];

  const paints: RecordedPaint[] = [];
  const ops: string[] = [];
  const drawImages: Array<{ image: StubOffscreenCanvas; dx: number; dy: number; dw: number; dh: number }> = [];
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
      stack.push({ tx, ty, sx, sy, globalAlpha, fillStyle, strokeStyle, lineWidth, lineCap, lineJoin, miterLimit });
      ops.push('save');
    },
    restore() {
      saveDepth -= 1;
      const top = stack.pop();
      if (top) {
        tx = top.tx;
        ty = top.ty;
        sx = top.sx;
        sy = top.sy;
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
      tx += x * sx;
      ty += y * sy;
      ops.push('translate');
    },
    scale(x: number, y: number) {
      checkFinite('scale', x, y);
      sx *= x;
      sy *= y;
      ops.push('scale');
    },
    setLineDash() {
      ops.push('setLineDash');
    },
    getTransform() {
      return { a: sx, b: 0, c: 0, d: sy, e: tx, f: ty };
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
      active = { pts: [{ x: tx + x * sx, y: ty + y * sy }], closed: false };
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
      active.pts.push({ x: tx + x * sx, y: ty + y * sy });
      ops.push('lineTo');
    },
    arc(x: number, y: number, r: number, sa: number, ea: number, ccw = false) {
      checkFinite('arc', x, y, r, sa, ea);
      if (r <= 0) negativeArcRadii.push(r);
      recordRawLocal(Math.abs(x) + r, Math.abs(y) + r);
      const wx = tx + x * sx;
      const wy = ty + y * sy;
      const wr = r * sx;
      arcs.push({ cx: wx, cy: wy, r: wr, startAngle: sa, endAngle: ea });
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
        active.pts.push({ x: wx + Math.cos(a) * wr, y: wy + Math.sin(a) * wr });
      }
      if (Math.abs(end - start) >= Math.PI * 2 - 1e-4) {
        active.closed = true;
      }
      ops.push('arc');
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
      expandStroke(subpaths, lineWidth * sx, lineCap, lineJoin, miterLimit);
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
      const x0 = tx + x * sx;
      const y0 = ty + y * sy;
      const x1 = x0 + w * sx;
      const y1 = y0 + h * sy;
      expand(x0, y0);
      expand(x1, y1);
      paints.push({
        kind: 'fill',
        style: fillStyle,
        globalAlpha,
        lineWidth,
        lineCap,
        lineJoin,
        miterLimit,
        subpaths: [{ pts: [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }], closed: true }],
        arcs: [],
      });
      ops.push('fillRect');
    },
    strokeRect(x: number, y: number, w: number, h: number) {
      checkFinite('strokeRect', x, y, w, h);
      recordRawLocal(x, y);
      recordRawLocal(x + w, y + h);
      if (firstPaintAlpha === null) firstPaintAlpha = globalAlpha;
      const x0 = tx + x * sx;
      const y0 = ty + y * sy;
      const x1 = x0 + w * sx;
      const y1 = y0 + h * sy;
      const sp: RecordedSubpath[] = [
        { pts: [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }], closed: true },
      ];
      expandStroke(sp, lineWidth * sx, lineCap, lineJoin, miterLimit);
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

function pointToSegmentDist(px: number, py: number, a: Pt, b: Pt): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lenSq = dx * dx + dy * dy;
  if (lenSq <= 1e-12) return Math.hypot(px - a.x, py - a.y);
  const t = Math.max(0, Math.min(1, ((px - a.x) * dx + (py - a.y) * dy) / lenSq));
  return Math.hypot(px - (a.x + t * dx), py - (a.y + t * dy));
}

function computeMiterExtension(prev: Pt, curr: Pt, next: Pt, halfLw: number, join: string, miterLimit: number): number {
  if (join !== 'miter') return halfLw;
  const v1x = curr.x - prev.x;
  const v1y = curr.y - prev.y;
  const v2x = next.x - curr.x;
  const v2y = next.y - curr.y;
  const l1 = Math.hypot(v1x, v1y);
  const l2 = Math.hypot(v2x, v2y);
  if (l1 <= 1e-6 || l2 <= 1e-6) return halfLw;
  const dot = Math.max(-1, Math.min(1, -(v1x / l1) * (v2x / l2) - (v1y / l1) * (v2y / l2)));
  const sinHalf = Math.sqrt(Math.max(0, (1 - dot) * 0.5));
  if (sinHalf > 1e-4 && 1 / sinHalf <= miterLimit) {
    return halfLw / sinHalf;
  }
  return halfLw;
}

const ALL_STATUSES: readonly StatusGlyphKind[] = [
  'shield',
  'weakness',
  'hostility',
  'charge',
  'ally',
  'foe',
];

const STATUS_DEFAULT_COLORS: Readonly<Record<StatusGlyphKind, string>> = {
  shield: PALETTE.allyTeal,
  weakness: PALETTE.weaknessViolet,
  hostility: PALETTE.foeOchre,
  charge: PALETTE.amberBright,
  ally: PALETTE.allyTeal,
  foe: PALETTE.foeOchre,
};

const EXPECTED_STROKE_COUNTS: Readonly<Record<StatusGlyphKind, number>> = {
  shield: 2,
  weakness: 3,
  hostility: 0,
  charge: 0,
  ally: 1,
  foe: 1,
};

const EXPECTED_SPECULAR_HEX: Readonly<Record<StatusGlyphKind, string>> = {
  shield: PALETTE.jadeBright,
  weakness: PALETTE.textPrimary,
  hostility: PALETTE.amberBright,
  charge: PALETTE.textPrimary,
  ally: PALETTE.jadeBright,
  foe: PALETTE.amberBright,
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

describe('Stage 7 R21B — Status Glyph (>= 24px) Layered Ink-and-Jade Depth & Complete Micro-HUD (12-16px) Crispness', () => {
  it('1. renders layered ink-and-jade carved seal depth (dark-ink backing before primary + specular highlight after primary) for ALL 6 status glyphs at 24/32/64px with strict bounds, exact stroke contracts, and 23.8 vs 24.0 LOD isolation', () => {
    const isDarkBacking = (style: string): boolean => matchesRgb(style, PALETTE.inkDeep);
    const isInnerWash = (style: string): boolean => matchesRgb(style, PALETTE.inkWash);
    const isSpecularAccent = (style: string): boolean =>
      matchesRgb(style, PALETTE.jadeBright) ||
      matchesRgb(style, PALETTE.textPrimary) ||
      matchesRgb(style, PALETTE.amberBright);

    for (const size of [24, 32, 64] as const) {
      const half = size * 0.5;
      for (const kind of ALL_STATUSES) {
        const rec = createGeometricRecorder();
        drawStatusGlyph(rec.ctx, kind, 64, 64, size, { bypassCache: true });

        expect(rec.getSaveDepth(), `${kind}@${size} saveDepth`).toBe(0);
        expect(rec.getFirstPaintAlpha(), `${kind}@${size} firstPaintAlpha`).toBe(1);
        expect(rec.nonFiniteArgs, `${kind}@${size} finite args`).toEqual([]);
        expect(rec.negativeArcRadii, `${kind}@${size} positive arc radii`).toEqual([]);
        expect(rec.getMaxExtent(64, 64), `${kind}@${size} full geometric extent`).toBeLessThanOrEqual(half + 1e-4);
        expect(rec.getMaxRawLocalAbsCoord(), `${kind}@${size} raw local abs coord`).toBeLessThanOrEqual(half + 0.01);

        // Exact stroke contract preserved (all backing & specular layers are fill-only)
        const strokeCount = rec.paints.filter((p) => p.kind === 'stroke').length;
        expect(strokeCount, `${kind}@${size} exact stroke count`).toBe(EXPECTED_STROKE_COUNTS[kind]);

        const primary = STATUS_DEFAULT_COLORS[kind];
        const styles = rec.paints.map((p) => p.style);

        // First paint MUST be dark-ink backing (INK_BACKING_FILL), fill-only, before primary
        expect(isDarkBacking(rec.paints[0]!.style), `${kind}@${size} paints[0] must be INK_BACKING_FILL`).toBe(true);
        expect(rec.paints[0]!.kind, `${kind}@${size} backing must be fill-only`).toBe('fill');

        const firstPrimaryIdx = rec.paints.findIndex((p) => p.style === primary);
        const lastPrimaryIdx = rec.paints.reduce((acc, p, i) => (p.style === primary ? i : acc), -1);
        expect(firstPrimaryIdx, `${kind}@${size} must paint primary after backing`).toBeGreaterThan(0);

        // Weakness specifically requires muted recessed core wash before primary
        if (kind === 'weakness') {
          const washIdx = rec.paints.findIndex((p) => isInnerWash(p.style) && p.kind === 'fill');
          expect(washIdx, `weakness@${size} recessed core wash before primary`).toBeGreaterThan(0);
          expect(washIdx, `weakness@${size} recessed core wash before primary`).toBeLessThan(firstPrimaryIdx);
        }

        // Specular highlight painted AFTER primary, fill-only, matching expected specular palette
        const afterPrimaryPaints = rec.paints.slice(lastPrimaryIdx + 1);
        expect(afterPrimaryPaints.length, `${kind}@${size} must emit specular highlight after primary`).toBeGreaterThan(0);
        for (const sp of afterPrimaryPaints) {
          expect(sp.kind, `${kind}@${size} specular highlight must be fill-only`).toBe('fill');
          expect(isSpecularAccent(sp.style), `${kind}@${size} specular style must be precomputed glint token`).toBe(true);
        }
        expect(
          afterPrimaryPaints.some((p) => matchesRgb(p.style, EXPECTED_SPECULAR_HEX[kind])),
          `${kind}@${size} specular palette match`,
        ).toBe(true);
        expect(
          afterPrimaryPaints.every((p) => !matchesRgb(p.style, primary)),
          `${kind}@${size} every specular highlight must be RGB-distinct from primary (no redundant same-RGB overdraw)`,
        ).toBe(true);

        // Multi-layer depth (>= 3 unique paint styles)
        expect(new Set(styles).size, `${kind}@${size} distinct styles >= 3`).toBeGreaterThanOrEqual(3);
      }
    }

    // Cache bucket boundary isolation around 24px (23.8 vs 24.0) for ALL 6 status glyphs
    activeStub = installOffscreenStub();
    for (const kind of ALL_STATUSES) {
      const dest = createGeometricRecorder();
      drawStatusGlyph(dest.ctx, kind, 32, 32, 23.8);
      drawStatusGlyph(dest.ctx, kind, 32, 32, 24.0);
      expect(dest.drawImages.length, `${kind} 23.8 vs 24.0 drew twice`).toBe(2);
      expect(dest.drawImages[0]!.image, `${kind} 23.8 vs 24.0 isolated cache canvases`).not.toBe(
        dest.drawImages[1]!.image,
      );
      expect(
        dest.drawImages[0]!.image.rec.paints.some((p) => isDarkBacking(p.style)),
        `${kind}@23.8 must NOT emit dark-ink backing`,
      ).toBe(false);
      expect(
        dest.drawImages[1]!.image.rec.paints.some((p) => isDarkBacking(p.style)),
        `${kind}@24.0 MUST emit dark-ink backing`,
      ).toBe(true);
      expect(
        dest.drawImages[1]!.image.rec.paints.some((p) => isSpecularAccent(p.style) && p.style.startsWith('rgba(')),
        `${kind}@24.0 MUST emit specular highlight`,
      ).toBe(true);
    }
  });

  it('2. enforces strict 1-color purity for monochrome: true and hasCustomColor: true (including cache key isolation when { color } equals the exact default status hex)', () => {
    const customHex = '#C89E64';

    // Direct vector purity across all sizes [12, 16, 24, 32, 64]
    for (const size of [12, 16, 24, 32, 64] as const) {
      const half = size * 0.5;
      for (const kind of ALL_STATUSES) {
        // Monochrome purity
        const mono = createGeometricRecorder();
        drawStatusGlyph(mono.ctx, kind, 64, 64, size, { monochrome: true, bypassCache: true });
        expect(mono.getSaveDepth(), `mono ${kind}@${size} saveDepth`).toBe(0);
        expect(mono.paints.length, `mono ${kind}@${size} painted`).toBeGreaterThan(0);
        const monoUnique = new Set(mono.paints.map((p) => p.style));
        expect(monoUnique.size, `mono ${kind}@${size} strictly 1 color`).toBe(1);
        expect(monoUnique.has(PALETTE.textPrimary), `mono ${kind}@${size} textPrimary`).toBe(true);
        for (const p of mono.paints) {
          expect(p.style.startsWith('rgba('), `mono ${kind}@${size} zero rgba`).toBe(false);
        }
        expect(mono.getMaxExtent(64, 64), `mono ${kind}@${size} bounds`).toBeLessThanOrEqual(half + 1e-4);

        // Custom color purity (both arbitrary hex AND exact default status hex)
        for (const color of [customHex, STATUS_DEFAULT_COLORS[kind]]) {
          const custom = createGeometricRecorder();
          drawStatusGlyph(custom.ctx, kind, 64, 64, size, { color, bypassCache: true });
          expect(custom.getSaveDepth(), `custom ${kind}@${size} (${color}) saveDepth`).toBe(0);
          expect(custom.paints.length, `custom ${kind}@${size} (${color}) painted`).toBeGreaterThan(0);
          const customUnique = new Set(custom.paints.map((p) => p.style));
          expect(customUnique.size, `custom ${kind}@${size} (${color}) strictly 1 color`).toBe(1);
          expect(customUnique.has(color), `custom ${kind}@${size} (${color}) exact custom color`).toBe(true);
          expect(custom.getMaxExtent(64, 64), `custom ${kind}@${size} (${color}) bounds`).toBeLessThanOrEqual(
            half + 1e-4,
          );
        }
      }
    }

    // Cached OffscreenCanvas isolation across ALL 6 status glyphs when { color } === default hex
    activeStub = installOffscreenStub();
    for (const size of [24, 32] as const) {
      for (const kind of ALL_STATUSES) {
        const dest = createGeometricRecorder();
        const defaultHex = STATUS_DEFAULT_COLORS[kind];
        drawStatusGlyph(dest.ctx, kind, 32, 32, size);
        drawStatusGlyph(dest.ctx, kind, 32, 32, size, { color: defaultHex });

        expect(dest.drawImages.length).toBe(2);
        const defaultImg = dest.drawImages[0]!.image;
        const customImg = dest.drawImages[1]!.image;
        expect(defaultImg, `${kind}@${size} default vs {color: defaultHex} must NOT share cache entry`).not.toBe(
          customImg,
        );

        const defaultStyles = new Set(defaultImg.rec.paints.map((p) => p.style));
        const customStyles = new Set(customImg.rec.paints.map((p) => p.style));
        expect(defaultStyles.size, `${kind}@${size} cached default has layered depth`).toBeGreaterThanOrEqual(3);
        expect(customStyles.size, `${kind}@${size} cached custom has strictly 1 color`).toBe(1);
        expect(customStyles.has(defaultHex), `${kind}@${size} cached custom exact hex`).toBe(true);
      }
    }
  });

  it('3. enforces micro-HUD (12/13/14/16px) crispness & negative-space clearances for shield, ally, foe (plus hostility/weakness/charge zero-regression, 16.0 vs 16.2 LOD isolation, and 6..11px safety)', () => {
    const cx = 64;
    const cy = 64;

    // 3a. Shield @ 12/13/14/16px: central ward ridge clears outer hexagonal buckler stroke >= 1.1px vertically AND horizontally/perpendicularly
    for (const size of [12, 13, 14, 16] as const) {
      const rec = createGeometricRecorder();
      drawStatusGlyph(rec.ctx, 'shield', cx, cy, size, { bypassCache: true });
      expect(rec.getSaveDepth(), `shield@${size} saveDepth`).toBe(0);
      expect(rec.getMaxExtent(cx, cy), `shield@${size} bounds`).toBeLessThanOrEqual(size * 0.5 + 1e-4);

      const strokes = rec.paints.filter((p) => p.kind === 'stroke');
      expect(strokes.length, `shield@${size} 2 strokes`).toBe(2);
      const hexPaint = strokes[0]!;
      const ridgePaint = strokes[1]!;
      const hexPts = hexPaint.subpaths[0]!.pts;
      const ridgePts = ridgePaint.subpaths[0]!.pts;
      expect(hexPts.length).toBe(6);
      expect(ridgePts.length).toBe(2);

      const hexHalfLw = hexPaint.lineWidth * 0.5;
      const ridgeHalfLw = ridgePaint.lineWidth * 0.5;
      const capOverhang = ridgePaint.lineCap === 'butt' ? 0 : ridgeHalfLw;

      // Inner vertical bounds of hex top (index 0) and bottom (index 3) corners accounting for miter
      const topMiter = computeMiterExtension(
        hexPts[5]!,
        hexPts[0]!,
        hexPts[1]!,
        hexHalfLw,
        hexPaint.lineJoin,
        hexPaint.miterLimit,
      );
      const botMiter = computeMiterExtension(
        hexPts[2]!,
        hexPts[3]!,
        hexPts[4]!,
        hexHalfLw,
        hexPaint.lineJoin,
        hexPaint.miterLimit,
      );
      const hexInnerTopY = hexPts[0]!.y + topMiter;
      const hexInnerBotY = hexPts[3]!.y - botMiter;

      const ridgeTopY = Math.min(ridgePts[0]!.y, ridgePts[1]!.y) - capOverhang;
      const ridgeBotY = Math.max(ridgePts[0]!.y, ridgePts[1]!.y) + capOverhang;

      const topVertClearance = ridgeTopY - hexInnerTopY;
      const botVertClearance = hexInnerBotY - ridgeBotY;
      expect(
        topVertClearance,
        `shield@${size}px ridge top vertical clearance (${topVertClearance.toFixed(2)}px) >= 1.1px`,
      ).toBeGreaterThanOrEqual(1.1);
      expect(
        botVertClearance,
        `shield@${size}px ridge bottom vertical clearance (${botVertClearance.toFixed(2)}px) >= 1.1px`,
      ).toBeGreaterThanOrEqual(1.1);

      // Horizontal & Euclidean clearance from ridge side corners to all 6 outer hex edges
      const sampleCorners: Pt[] = [
        { x: cx + ridgeHalfLw, y: ridgeTopY },
        { x: cx - ridgeHalfLw, y: ridgeTopY },
        { x: cx + ridgeHalfLw, y: cy },
        { x: cx - ridgeHalfLw, y: cy },
        { x: cx + ridgeHalfLw, y: ridgeBotY },
        { x: cx - ridgeHalfLw, y: ridgeBotY },
      ];
      let minPerpClearance = Number.POSITIVE_INFINITY;
      for (const corner of sampleCorners) {
        for (let i = 0; i < hexPts.length; i += 1) {
          const a = hexPts[i]!;
          const b = hexPts[(i + 1) % hexPts.length]!;
          const d = pointToSegmentDist(corner.x, corner.y, a, b) - hexHalfLw;
          if (d < minPerpClearance) minPerpClearance = d;
        }
      }
      expect(
        minPerpClearance,
        `shield@${size}px ridge-to-buckler perpendicular clearance (${minPerpClearance.toFixed(2)}px) >= 1.1px`,
      ).toBeGreaterThanOrEqual(1.1);

      // Horizontal clearance along ridge top, mid, and bottom scanlines to right inner hex stroke edge
      for (const scanY of [ridgeTopY, cy, ridgeBotY]) {
        let minRightInnerX = Number.POSITIVE_INFINITY;
        for (let i = 0; i < hexPts.length; i += 1) {
          const a = hexPts[i]!;
          const b = hexPts[(i + 1) % hexPts.length]!;
          if ((a.y <= scanY && b.y >= scanY) || (b.y <= scanY && a.y >= scanY)) {
            if (Math.abs(b.y - a.y) < 1e-6) continue;
            const t = (scanY - a.y) / (b.y - a.y);
            const xCross = a.x + t * (b.x - a.x);
            if (xCross > cx) {
              const ex = b.x - a.x;
              const ey = b.y - a.y;
              const elen = Math.hypot(ex, ey);
              const sinTheta = Math.abs(ey) / elen;
              const horizInset = hexHalfLw / Math.max(0.25, sinTheta);
              minRightInnerX = Math.min(minRightInnerX, xCross - horizInset);
            }
          }
        }
        const horizClearance = minRightInnerX - (cx + ridgeHalfLw);
        expect(
          horizClearance,
          `shield@${size}px horizontal clearance at dy=${(scanY - cy).toFixed(2)}px (${horizClearance.toFixed(2)}px) >= 1.1px`,
        ).toBeGreaterThanOrEqual(1.1);
      }
    }

    // 3b. Ally @ 12/13/14/16px: upward solid chevron radial clearance from outer ring inner edge >= 1.0px
    for (const size of [12, 13, 14, 16] as const) {
      const rec = createGeometricRecorder();
      drawStatusGlyph(rec.ctx, 'ally', cx, cy, size, { bypassCache: true });
      expect(rec.getSaveDepth(), `ally@${size} saveDepth`).toBe(0);
      expect(rec.getMaxExtent(cx, cy), `ally@${size} bounds`).toBeLessThanOrEqual(size * 0.5 + 1e-4);

      const ringStroke = rec.paints.find((p) => p.kind === 'stroke')!;
      const chevFill = rec.paints.find((p) => p.kind === 'fill')!;
      expect(ringStroke.arcs.length).toBe(1);
      const ringInnerR = ringStroke.arcs[0]!.r - ringStroke.lineWidth * 0.5;

      let maxChevR = 0;
      for (const pt of chevFill.subpaths[0]!.pts) {
        const dist = Math.hypot(pt.x - cx, pt.y - cy);
        if (dist > maxChevR) maxChevR = dist;
      }
      const radialClearance = ringInnerR - maxChevR;
      expect(
        radialClearance,
        `ally@${size}px chevron-to-ring radial clearance (${radialClearance.toFixed(2)}px) >= 1.0px`,
      ).toBeGreaterThanOrEqual(1.0);
    }

    // 3c. Foe @ 12/13/14/16px: top V-notch stays open (>= 1.5px mouth width) AND clears lower apex & side strokes cleanly
    for (const size of [12, 13, 14, 16] as const) {
      const rec = createGeometricRecorder();
      drawStatusGlyph(rec.ctx, 'foe', cx, cy, size, { bypassCache: true });
      expect(rec.getSaveDepth(), `foe@${size} saveDepth`).toBe(0);
      expect(rec.getMaxExtent(cx, cy), `foe@${size} bounds`).toBeLessThanOrEqual(size * 0.5 + 1e-4);

      const strokes = rec.paints.filter((p) => p.kind === 'stroke');
      expect(strokes.length, `foe@${size} single stroke`).toBe(1);
      const tri = strokes[0]!;
      const pts = tri.subpaths[0]!.pts;
      // 6 vertices: leftOuter(0), leftNotch(1), notchApex(2), rightNotch(3), rightOuter(4), bottomApex(5)
      expect(pts.length).toBe(6);

      const halfLw = tri.lineWidth * 0.5;
      const leftNotch = pts[1]!;
      const notchApex = pts[2]!;
      const rightNotch = pts[3]!;
      const rightOuter = pts[4]!;
      const botApex = pts[5]!;

      // Top V-notch open mouth width at shoulder y (between inner stroke walls of the V-notch legs)
      const legDx = notchApex.x - leftNotch.x;
      const legDy = notchApex.y - leftNotch.y;
      const legLen = Math.hypot(legDx, legDy);
      const cosFromVert = Math.abs(legDy) / legLen;
      const notchHorizInset = halfLw / Math.max(0.25, cosFromVert);
      const openMouthWidth = rightNotch.x - leftNotch.x - 2 * notchHorizInset;
      expect(
        openMouthWidth,
        `foe@${size}px top V-notch open mouth width (${openMouthWidth.toFixed(2)}px) >= 1.5px`,
      ).toBeGreaterThanOrEqual(1.5);

      // Vertical clearance between V-notch lowest stroke edge and lower apex inner stroke intersection
      const notchMiterDown = computeMiterExtension(
        leftNotch,
        notchApex,
        rightNotch,
        halfLw,
        tri.lineJoin,
        tri.miterLimit,
      );
      const notchBottomEdgeY = notchApex.y + notchMiterDown;

      const sideDx = rightOuter.x - botApex.x;
      const sideDy = botApex.y - rightOuter.y;
      const sideSinHalf = Math.abs(sideDx) / Math.hypot(sideDx, sideDy);
      const botInnerApexY = botApex.y - halfLw / sideSinHalf;

      const vertNotchToApexClearance = botInnerApexY - notchBottomEdgeY;
      expect(
        vertNotchToApexClearance,
        `foe@${size}px V-notch to lower apex clearance (${vertNotchToApexClearance.toFixed(2)}px) >= 3.0px`,
      ).toBeGreaterThanOrEqual(3.0);

      // Perpendicular clearance from V-notch apex stroke to diagonal outer side wall stroke
      const distToRightSide = pointToSegmentDist(notchApex.x, notchApex.y, rightOuter, botApex) - 2 * halfLw;
      expect(
        distToRightSide,
        `foe@${size}px V-notch to diagonal side clearance (${distToRightSide.toFixed(2)}px) >= 1.4px`,
      ).toBeGreaterThanOrEqual(1.4);
    }

    // 3d. Zero-regression for hostility, weakness, charge @ 12/13/14/16px
    for (const size of [12, 13, 14, 16] as const) {
      const r = size * 0.42;

      // Hostility cleft >= 1.5px
      const hRec = createGeometricRecorder();
      drawStatusGlyph(hRec.ctx, 'hostility', cx, cy, size, { bypassCache: true });
      const hPoly = hRec.paints[0]!.subpaths[0]!.pts;
      expect(pointInPoly(cx, cy - 0.24 * r, hPoly), `hostility@${size} center open`).toBe(false);
      let leftEdge = cx;
      while (leftEdge > cx - size && !pointInPoly(leftEdge, cy + 0.05 * r, hPoly)) leftEdge -= 0.02;
      let rightEdge = cx;
      while (rightEdge < cx + size && !pointInPoly(rightEdge, cy + 0.05 * r, hPoly)) rightEdge += 0.02;
      expect(rightEdge - leftEdge, `hostility@${size} cleft >= 1.5px`).toBeGreaterThanOrEqual(1.5);

      // Weakness chevron-to-arc clearance >= 1.2px at 12px, >= 1.4px at 13+
      const wRec = createGeometricRecorder();
      drawStatusGlyph(wRec.ctx, 'weakness', cx, cy, size, { bypassCache: true });
      const wStrokes = wRec.paints.filter((p) => p.kind === 'stroke');
      const wRingInner = wStrokes[0]!.arcs[0]!.r - wStrokes[0]!.lineWidth * 0.5;
      const wChev = wStrokes[2]!;
      let wMaxR = 0;
      for (const pt of wChev.subpaths[0]!.pts) {
        wMaxR = Math.max(wMaxR, Math.hypot(pt.x - cx, pt.y - cy) + wChev.lineWidth * 0.5);
      }
      expect(wRingInner - wMaxR, `weakness@${size} clearance`).toBeGreaterThanOrEqual(size === 12 ? 1.2 : 1.4);

      // Charge diamond waist gap >= 1.5px
      const cRec = createGeometricRecorder();
      drawStatusGlyph(cRec.ctx, 'charge', cx, cy, size, { bypassCache: true });
      const sps = cRec.paints[0]!.subpaths;
      const topMaxY = Math.max(...sps[0]!.pts.map((p) => p.y));
      const botMinY = Math.min(...sps[1]!.pts.map((p) => p.y));
      expect(botMinY - topMaxY, `charge@${size} waist gap >= 1.5px`).toBeGreaterThanOrEqual(1.5);
    }

    // 3e. Cache bucket boundary isolation around 16px (16.0 vs 16.2) for shield, ally, foe
    activeStub = installOffscreenStub();
    for (const kind of ['shield', 'ally', 'foe'] as const) {
      const dest = createGeometricRecorder();
      drawStatusGlyph(dest.ctx, kind, 32, 32, 16.0);
      drawStatusGlyph(dest.ctx, kind, 32, 32, 16.2);
      expect(dest.drawImages[0]!.image, `${kind} 16.0 vs 16.2 isolated cache canvases`).not.toBe(
        dest.drawImages[1]!.image,
      );
    }

    // 3f. Tiny 6..11px bounds & non-degeneracy safety across all 6 status glyphs
    for (const size of [6, 7, 8, 9, 10, 11] as const) {
      const half = size * 0.5;
      for (const kind of ALL_STATUSES) {
        for (const monochrome of [false, true]) {
          const rec = createGeometricRecorder();
          drawStatusGlyph(rec.ctx, kind, cx, cy, size, { monochrome, bypassCache: true });
          expect(rec.getSaveDepth(), `${kind}@${size} mono=${monochrome} saveDepth`).toBe(0);
          expect(rec.nonFiniteArgs, `${kind}@${size} mono=${monochrome} finite args`).toEqual([]);
          expect(rec.negativeArcRadii, `${kind}@${size} mono=${monochrome} positive arc radii`).toEqual([]);
          expect(rec.getMaxExtent(cx, cy), `${kind}@${size} mono=${monochrome} bounds`).toBeLessThanOrEqual(
            half + 1e-4,
          );
          expect(rec.paints.length, `${kind}@${size} mono=${monochrome} painted`).toBeGreaterThan(0);
        }
      }
    }
  });

  it('4. emits ZERO Map.prototype.set and ZERO runtime withAlpha() churn across direct and steady-state cached status glyph draws (6..64px)', () => {
    const withAlphaSpy = vi.spyOn(paletteModule, 'withAlpha');
    const mapSetSpy = vi.spyOn(Map.prototype, 'set');
    const rec = createGeometricRecorder();

    const sweepDirect = (): void => {
      for (const size of [6, 11, 12, 13, 14, 16, 24, 32, 64] as const) {
        for (const kind of ALL_STATUSES) {
          drawStatusGlyph(rec.ctx, kind, 64, 64, size, { bypassCache: true });
          drawStatusGlyph(rec.ctx, kind, 64, 64, size, { monochrome: true, bypassCache: true });
          drawStatusGlyph(rec.ctx, kind, 64, 64, size, { color: '#C89E64', bypassCache: true });
        }
      }
    };

    sweepDirect();
    sweepDirect();
    expect(withAlphaSpy).toHaveBeenCalledTimes(0);
    expect(mapSetSpy).toHaveBeenCalledTimes(0);

    activeStub = installOffscreenStub();
    const cachedDest = createGeometricRecorder();
    const sweepCached = (): void => {
      for (const size of [12, 13, 16, 24, 32] as const) {
        for (const kind of ALL_STATUSES) {
          drawStatusGlyph(cachedDest.ctx, kind, 64, 64, size);
          drawStatusGlyph(cachedDest.ctx, kind, 64, 64, size, { monochrome: true });
        }
      }
    };

    sweepCached();
    expect(getEmblemCacheStats().size).toBe(60);

    withAlphaSpy.mockClear();
    mapSetSpy.mockClear();
    sweepCached();
    sweepCached();
    expect(withAlphaSpy).toHaveBeenCalledTimes(0);
    expect(mapSetSpy).toHaveBeenCalledTimes(0);
  });

  it('5. guards hostile throwing ctx and offCtx getters & setters (globalAlpha, lineCap, lineJoin, miterLimit) with zero throws, saveDepth === 0, and non-vacuous trap hits across all 6 status glyphs', () => {
    const guardedProps = ['globalAlpha', 'lineCap', 'lineJoin', 'miterLimit'] as const;

    const drawAllStatuses = (ctx: CanvasRenderingContext2D, size: number, bypassCache: boolean): void => {
      const opts: EmblemOptions = { bypassCache };
      for (const kind of ALL_STATUSES) {
        drawStatusGlyph(ctx, kind, 32, 32, size, opts);
      }
    };

    // Direct ctx hostile getter/setter traps for lineCap, lineJoin, miterLimit, globalAlpha
    for (const prop of guardedProps) {
      for (const mode of ['throwGet', 'throwSet', 'throwBoth'] as const) {
        const rec = createGeometricRecorder();
        let backing: unknown = prop === 'globalAlpha' ? 1 : prop === 'miterLimit' ? 10 : 'butt';
        let setHits = 0;
        Object.defineProperty(rec.ctx as unknown as object, prop, {
          configurable: true,
          enumerable: true,
          get() {
            if (mode === 'throwGet' || mode === 'throwBoth') {
              throw new Error(`hostile ctx.${prop} getter`);
            }
            return backing;
          },
          set(v: unknown) {
            setHits += 1;
            if (mode === 'throwSet' || mode === 'throwBoth') {
              throw new Error(`hostile ctx.${prop} setter`);
            }
            backing = v;
          },
        });

        for (const size of [13, 32] as const) {
          rec.reset();
          setHits = 0;
          expect(() => drawAllStatuses(rec.ctx, size, true), `${prop} (${mode}) @${size}px`).not.toThrow();
          expect(rec.getSaveDepth(), `${prop} (${mode}) @${size}px saveDepth`).toBe(0);
          expect(rec.paints.length, `${prop} (${mode}) @${size}px painted`).toBeGreaterThan(0);
          if (prop !== 'globalAlpha' && (mode === 'throwSet' || mode === 'throwBoth')) {
            expect(setHits, `${prop} (${mode}) @${size}px setter trap hit`).toBeGreaterThan(0);
          }
        }
      }
    }

    // Cached offCtx hostile getter/setter traps (hits writeGlobalAlphaSafe, writeLineCapSafe, writeLineJoinSafe, writeMiterLimitSafe)
    const prevOffDesc = Object.getOwnPropertyDescriptor(globalThis, 'OffscreenCanvas');
    const offSetHits: Record<(typeof guardedProps)[number], number> = {
      globalAlpha: 0,
      lineCap: 0,
      lineJoin: 0,
      miterLimit: 0,
    };

    class HostileOffscreenCanvas {
      public width: number;
      public height: number;
      public readonly rec: GeometricRecorder;

      constructor(w: number, h: number) {
        this.width = w;
        this.height = h;
        this.rec = createGeometricRecorder();
        for (const prop of guardedProps) {
          Object.defineProperty(this.rec.ctx as unknown as object, prop, {
            configurable: true,
            enumerable: true,
            get() {
              throw new Error(`hostile offCtx.${prop} getter`);
            },
            set() {
              offSetHits[prop] += 1;
              throw new Error(`hostile offCtx.${prop} setter`);
            },
          });
        }
      }

      getContext(type: string): CanvasRenderingContext2D | null {
        return type === '2d' ? this.rec.ctx : null;
      }
    }

    Object.defineProperty(globalThis, 'OffscreenCanvas', {
      configurable: true,
      writable: true,
      value: HostileOffscreenCanvas,
    });
    try {
      const dest = createGeometricRecorder();
      expect(() => drawAllStatuses(dest.ctx, 13, false)).not.toThrow();
      expect(() => drawAllStatuses(dest.ctx, 32, false)).not.toThrow();
      expect(dest.getSaveDepth()).toBe(0);
      expect(dest.drawImages.length).toBe(ALL_STATUSES.length * 2);
      expect(getEmblemCacheStats().size).toBe(ALL_STATUSES.length * 2);
      for (const prop of guardedProps) {
        expect(offSetHits[prop], `cached offCtx.${prop} setter trap hit`).toBeGreaterThan(0);
      }
    } finally {
      if (prevOffDesc === undefined) {
        delete (globalThis as { OffscreenCanvas?: unknown }).OffscreenCanvas;
      } else {
        Object.defineProperty(globalThis, 'OffscreenCanvas', prevOffDesc);
      }
    }
  });

  it('6. [M3-1] keys OffscreenCanvas cache by post-clamp renderSize and renderLw so clamped calls across different raw buckets share one OffscreenCanvas (misses===1, hits===1)', () => {
    activeStub = installOffscreenStub();

    const extractShieldRenderSize = (img: StubOffscreenCanvas): number => {
      const hexStroke = img.rec.paints.find((p) => p.kind === 'stroke');
      expect(hexStroke, 'shield must emit outer hex stroke').toBeDefined();
      const pts = hexStroke!.subpaths[0]!.pts;
      expect(pts.length).toBe(6);
      // Outer hex spans [-0.94 * r, +0.94 * r] where r = renderSize * 0.42
      return (pts[3]!.y - pts[0]!.y) / (2 * 0.94 * 0.42);
    };

    // 6a. Cross-raw-bucket clamped cache deduplication (must share the exact same OffscreenCanvas: misses===1, hits===1)
    const crossBucketCases: ReadonlyArray<{
      readonly label: string;
      readonly s1: number;
      readonly s2: number;
      readonly o1?: EmblemOptions;
      readonly o2?: EmblemOptions;
      readonly expectedRenderSize: number;
    }> = [
      { label: 'size 0.1 vs 0.4 (clamped to 0.5)', s1: 0.1, s2: 0.4, expectedRenderSize: 0.5 },
      {
        label: 'lineWidth 0.01 vs 0.1 at 24px (clamped to 0.1)',
        s1: 24,
        s2: 24,
        o1: { lineWidth: 0.01 },
        o2: { lineWidth: 0.1 },
        expectedRenderSize: 24,
      },
      {
        label: 'lineWidth 0.04 vs 0.14 at 16px (clamped to 0.1)',
        s1: 16,
        s2: 16,
        o1: { lineWidth: 0.04 },
        o2: { lineWidth: 0.14 },
        expectedRenderSize: 16,
      },
    ];

    for (const tc of crossBucketCases) {
      disposeEmblemCaches();
      const dest = createGeometricRecorder();
      drawStatusGlyph(dest.ctx, 'shield', 32, 32, tc.s1, tc.o1);
      drawStatusGlyph(dest.ctx, 'shield', 32, 32, tc.s2, tc.o2);
      const stats = getEmblemCacheStats();
      expect(stats.misses, `${tc.label}: misses`).toBe(1);
      expect(stats.hits, `${tc.label}: hits`).toBe(1);
      expect(dest.drawImages.length, `${tc.label}: drawImages`).toBe(2);
      expect(dest.drawImages[0]!.image, `${tc.label}: shared OffscreenCanvas`).toBe(dest.drawImages[1]!.image);
      expect(extractShieldRenderSize(dest.drawImages[0]!.image), `${tc.label}: renderSize`).toBeCloseTo(
        tc.expectedRenderSize,
        6,
      );
    }
  });

  it('7. [M3-1] enforces <= 0.25px quarter-pixel LOD boundary clamping (7.75/11.75/16.25/18.75/23.75) across 1..32px (step 0.05) with intra-bucket hits, exact half/integer preservation, and 100% LOD branch consistency', () => {
    activeStub = installOffscreenStub();

    const extractShieldRenderSize = (img: StubOffscreenCanvas): number => {
      const hexStroke = img.rec.paints.find((p) => p.kind === 'stroke');
      expect(hexStroke, 'shield must emit outer hex stroke').toBeDefined();
      const pts = hexStroke!.subpaths[0]!.pts;
      expect(pts.length).toBe(6);
      return (pts[3]!.y - pts[0]!.y) / (2 * 0.94 * 0.42);
    };

    const extractEntranceTopRatio = (img: StubOffscreenCanvas): number => {
      const stroke = img.rec.paints.find((p) => p.kind === 'stroke');
      expect(stroke, 'entrance must emit stroke').toBeDefined();
      const cy = img.height * 0.5;
      const topY = stroke!.subpaths[0]!.pts[0]!.y - cy;
      const baseY = stroke!.subpaths[2]!.pts[1]!.y - cy;
      return topY / baseY;
    };

    // 7a. All 5 quarter-pixel LOD boundary clamp buckets share cache within bucket and hit exact clamped renderSize
    const boundaryBucketCases: ReadonlyArray<{
      readonly label: string;
      readonly s1: number;
      readonly s2: number;
      readonly opts?: EmblemOptions;
      readonly expectedRenderSize: number;
    }> = [
      { label: 'lodTier=0 upper clamp (7.8 vs 7.95 -> 7.75)', s1: 7.8, s2: 7.95, expectedRenderSize: 7.75 },
      { label: 'lodTier=1 upper clamp (11.8 vs 11.95 -> 11.75)', s1: 11.8, s2: 11.95, expectedRenderSize: 11.75 },
      { label: 'lodTier=3 lower clamp (16.05 vs 16.2 -> 16.25)', s1: 16.05, s2: 16.2, expectedRenderSize: 16.25 },
      { label: 'lodTier=4 lower clamp (18.58 vs 18.7 -> 18.75)', s1: 18.58, s2: 18.7, expectedRenderSize: 18.75 },
      {
        label: 'lodTier=4 upper clamp default lw (23.8 vs 23.95 -> 23.75)',
        s1: 23.8,
        s2: 23.95,
        expectedRenderSize: 23.75,
      },
      {
        label: 'lodTier=4 upper clamp fixed lw=2 (23.8 vs 23.95 -> 23.75)',
        s1: 23.8,
        s2: 23.95,
        opts: { lineWidth: 2 },
        expectedRenderSize: 23.75,
      },
    ];

    for (const tc of boundaryBucketCases) {
      disposeEmblemCaches();
      const dest = createGeometricRecorder();
      drawStatusGlyph(dest.ctx, 'shield', 32, 32, tc.s1, tc.opts);
      drawStatusGlyph(dest.ctx, 'shield', 32, 32, tc.s2, tc.opts);
      const stats = getEmblemCacheStats();
      expect(stats.misses, `${tc.label}: misses`).toBe(1);
      expect(stats.hits, `${tc.label}: hits`).toBe(1);
      expect(dest.drawImages[0]!.image, `${tc.label}: shared OffscreenCanvas`).toBe(dest.drawImages[1]!.image);
      const actualRenderSize = extractShieldRenderSize(dest.drawImages[0]!.image);
      expect(actualRenderSize, `${tc.label}: exact clamped renderSize`).toBeCloseTo(tc.expectedRenderSize, 6);
      expect(Math.abs(actualRenderSize - tc.s1), `${tc.label}: s1 offset <= 0.25px`).toBeLessThanOrEqual(0.25 + 1e-9);
      expect(Math.abs(actualRenderSize - tc.s2), `${tc.label}: s2 offset <= 0.25px`).toBeLessThanOrEqual(0.25 + 1e-9);
    }

    // 6c. Strict LOD boundary isolation across all 5 thresholds
    const thresholdIsolationPairs: ReadonlyArray<readonly [number, number]> = [
      [7.95, 8.0],
      [11.95, 12.0],
      [16.0, 16.05],
      [18.55, 18.58],
      [23.95, 24.0],
    ];
    for (const [below, above] of thresholdIsolationPairs) {
      disposeEmblemCaches();
      const dest = createGeometricRecorder();
      drawStatusGlyph(dest.ctx, 'shield', 32, 32, below);
      drawStatusGlyph(dest.ctx, 'shield', 32, 32, above);
      expect(dest.drawImages[0]!.image, `isolation ${below} vs ${above}`).not.toBe(dest.drawImages[1]!.image);
    }

    // 6d. Full sweep 1..32 step 0.05 + critical edge sizes:
    //     |renderSize - size| <= 0.25px, exact preservation of integer/half-integer sizes, and 100% LOD visual branch consistency
    const sweepSizes: number[] = [0.25, 0.5, 7.99, 11.99, 16.01, 16.05, 18.57, 18.58, 23.99];
    for (let i = 20; i <= 640; i += 1) {
      sweepSizes.push(i / 20); // 1.00, 1.05, ..., 32.00
    }

    const isDarkBacking = (style: string): boolean => matchesRgb(style, PALETTE.inkDeep);

    for (const size of sweepSizes) {
      const expectedLodTier =
        size < 8 ? 0 : size < 12 ? 1 : size <= 16 ? 2 : size * 0.42 < 7.8 ? 3 : size < 24 ? 4 : 5;

      const shieldDest = createGeometricRecorder();
      drawStatusGlyph(shieldDest.ctx, 'shield', 32, 32, size);
      const shieldImg = shieldDest.drawImages[0]!.image;
      const measuredRenderSize = extractShieldRenderSize(shieldImg);
      const snappedQuarterPx = Math.round(measuredRenderSize * 4) / 4;
      expect(
        Math.abs(measuredRenderSize - snappedQuarterPx),
        `size=${size}: renderSize(${measuredRenderSize}) must be an exact quarter-pixel value`,
      ).toBeLessThan(1e-12);
      const renderSize = snappedQuarterPx;

      expect(
        Math.abs(measuredRenderSize - size),
        `size=${size}: |renderSize(${measuredRenderSize}) - size| <= 0.25px`,
      ).toBeLessThanOrEqual(0.25 + 1e-9);

      // Every integer and half-integer size >= 0.5 MUST stay bit-exact
      if (Math.abs(size * 2 - Math.round(size * 2)) < 1e-9) {
        expect(renderSize, `half/integer size=${size} unchanged`).toBeCloseTo(size, 6);
      }

      // renderSize must strictly belong to the exact same lodTier interval
      const renderLodTier =
        renderSize < 8
          ? 0
          : renderSize < 12
            ? 1
            : renderSize <= 16
              ? 2
              : renderSize * 0.42 < 7.8
                ? 3
                : renderSize < 24
                  ? 4
                  : 5;
      expect(renderLodTier, `size=${size} -> renderSize=${renderSize} lodTier match`).toBe(expectedLodTier);

      // Verify actual visual branch rendered onto OffscreenCanvas for shield (isMicro <=16 & useLayeredDepth >=24)
      const shieldStrokes = shieldImg.rec.paints.filter((p) => p.kind === 'stroke');
      expect(shieldStrokes[1]!.lineCap, `shield@${size} isMicro ridge lineCap`).toBe(
        size <= 16 ? 'butt' : 'square',
      );
      expect(
        shieldImg.rec.paints.some((p) => isDarkBacking(p.style)),
        `shield@${size} layered depth backing`,
      ).toBe(size >= 24);
    }

    // Verify visual branch consistency for room marker (<8 / 8..12 / >=12) & water element (r < 7.8 vs >= 7.8) at all critical points
    const criticalLodSizes = [
      { size: 7.75, entranceRatio: -0.90 / 0.82, waterStrokes: 1 },
      { size: 7.99, entranceRatio: -0.90 / 0.82, waterStrokes: 1 },
      { size: 8.0, entranceRatio: -0.78 / 0.82, waterStrokes: 1 },
      { size: 11.99, entranceRatio: -0.78 / 0.82, waterStrokes: 1 },
      { size: 12.0, entranceRatio: -0.66 / 0.82, waterStrokes: 1 },
      { size: 16.0, entranceRatio: -0.66 / 0.82, waterStrokes: 1 },
      { size: 16.05, entranceRatio: -0.66 / 0.82, waterStrokes: 1 },
      { size: 18.55, entranceRatio: -0.66 / 0.82, waterStrokes: 1 },
      { size: 18.58, entranceRatio: -0.66 / 0.82, waterStrokes: 2 },
      { size: 23.99, entranceRatio: -0.66 / 0.82, waterStrokes: 2 },
      { size: 24.0, entranceRatio: -0.66 / 0.82, waterStrokes: 2 },
    ] as const;

    disposeEmblemCaches();
    for (const c of criticalLodSizes) {
      const roomDest = createGeometricRecorder();
      drawRoomMarker(roomDest.ctx, 'entrance', 32, 32, c.size);
      expect(
        extractEntranceTopRatio(roomDest.drawImages[0]!.image),
        `entrance@${c.size} topY/baseY branch`,
      ).toBeCloseTo(c.entranceRatio, 4);

      const waterDest = createGeometricRecorder();
      drawElementEmblem(waterDest.ctx, 'water', 32, 32, c.size);
      const waterStrokes = waterDest.drawImages[0]!.image.rec.paints.filter((p) => p.kind === 'stroke').length;
      expect(waterStrokes, `water@${c.size} r<7.8 stroke branch`).toBe(c.waterStrokes);
    }
  });
});
