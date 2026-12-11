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
import {
  CLAN_COLORS,
  ELEMENT_COLORS,
  PALETTE,
  hexToRgb,
  type ClanId,
  type ElementId,
} from '../src/render/palette';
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
  readonly rawLineToCount: number;
}

interface GeometricRecorder {
  readonly ctx: CanvasRenderingContext2D;
  readonly paints: RecordedPaint[];
  readonly ops: string[];
  readonly drawImages: Array<{ image: StubOffscreenCanvas; dx: number; dy: number; dw: number; dh: number }>;
  readonly getSaveDepth: () => number;
  readonly getFirstPaintAlpha: () => number | null;
  readonly getMaxExtent: (cx: number, cy: number) => number;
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
  let rawLineToCount = 0;

  const paints: RecordedPaint[] = [];
  const ops: string[] = [];
  const drawImages: Array<{ image: StubOffscreenCanvas; dx: number; dy: number; dw: number; dh: number }> = [];

  let minX = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;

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
      tx += x * sx;
      ty += y * sy;
      ops.push('translate');
    },
    scale(x: number, y: number) {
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
      rawLineToCount = 0;
      ops.push('beginPath');
    },
    closePath() {
      if (active) active.closed = true;
      ops.push('closePath');
    },
    moveTo(x: number, y: number) {
      active = { pts: [{ x: tx + x * sx, y: ty + y * sy }], closed: false };
      subpaths.push(active);
      ops.push('moveTo');
    },
    lineTo(x: number, y: number) {
      if (!active) {
        active = { pts: [], closed: false };
        subpaths.push(active);
      }
      active.pts.push({ x: tx + x * sx, y: ty + y * sy });
      rawLineToCount += 1;
      ops.push('lineTo');
    },
    arc(x: number, y: number, r: number, sa: number, ea: number, ccw = false) {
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
    quadraticCurveTo(cpx: number, cpy: number, x: number, y: number) {
      if (!active || active.pts.length === 0) return;
      const p0 = active.pts[active.pts.length - 1]!;
      const p1 = { x: tx + cpx * sx, y: ty + cpy * sy };
      const p2 = { x: tx + x * sx, y: ty + y * sy };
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
      if (!active || active.pts.length === 0) return;
      const p0 = active.pts[active.pts.length - 1]!;
      const p1 = { x: tx + cp1x * sx, y: ty + cp1y * sy };
      const p2 = { x: tx + cp2x * sx, y: ty + cp2y * sy };
      const p3 = { x: tx + x * sx, y: ty + y * sy };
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
        rawLineToCount,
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
        rawLineToCount,
      });
      ops.push('stroke');
    },
    fillRect(x: number, y: number, w: number, h: number) {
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
        rawLineToCount: 0,
      });
      ops.push('fillRect');
    },
    strokeRect(x: number, y: number, w: number, h: number) {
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
        rawLineToCount: 0,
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
    getSaveDepth: () => saveDepth,
    getFirstPaintAlpha: () => firstPaintAlpha,
    getMaxExtent: (cx: number, cy: number) =>
      Math.max(Math.abs(minX - cx), Math.abs(maxX - cx), Math.abs(minY - cy), Math.abs(maxY - cy)),
    reset: () => {
      paints.length = 0;
      ops.length = 0;
      drawImages.length = 0;
      firstPaintAlpha = null;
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

const ALL_CLANS: readonly ClanId[] = ['corrode', 'seal', 'echo', 'ember'];
const ALL_ELEMENTS: readonly ElementId[] = ['metal', 'wood', 'water', 'fire', 'earth'];
const ALL_STATUSES: readonly StatusGlyphKind[] = ['shield', 'weakness', 'hostility', 'charge', 'ally', 'foe'];
const ALL_RELIC_CATS: readonly RelicCategory[] = ['combat', 'dungeon', 'pact'];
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

describe('Stage 7 R19 — Layered Ink-and-Jade Emblem Depth (>= 24px) & Micro-HUD (12-16px) Crispness', () => {
  it('1. isolates hasCustomColor cache keys from default multi-tone emblems and enforces pure 1-color custom rendering across clans, elements, status glyphs, and relic categories', () => {
    activeStub = installOffscreenStub();
    const dest = createGeometricRecorder();

    // Even when custom color equals the EXACT default hex, cache entries MUST NOT collide
    drawClanEmblem(dest.ctx, 'corrode', 32, 32, 32);
    drawClanEmblem(dest.ctx, 'corrode', 32, 32, 32, { color: CLAN_COLORS.corrode });
    expect(dest.drawImages[0]!.image).not.toBe(dest.drawImages[1]!.image);

    drawElementEmblem(dest.ctx, 'fire', 32, 32, 32);
    drawElementEmblem(dest.ctx, 'fire', 32, 32, 32, { color: ELEMENT_COLORS.fire });
    expect(dest.drawImages[2]!.image).not.toBe(dest.drawImages[3]!.image);

    drawStatusGlyph(dest.ctx, 'shield', 32, 32, 32);
    drawStatusGlyph(dest.ctx, 'shield', 32, 32, 32, { color: PALETTE.allyTeal });
    expect(dest.drawImages[4]!.image).not.toBe(dest.drawImages[5]!.image);

    drawRelicCategoryEmblem(dest.ctx, 'combat', 32, 32, 32);
    drawRelicCategoryEmblem(dest.ctx, 'combat', 32, 32, 32, { color: RELIC_DEFAULT_COLORS.combat });
    expect(dest.drawImages[6]!.image).not.toBe(dest.drawImages[7]!.image);

    // Custom-colored cached emblems emit STRICTLY 1 color (zero dark-ink backing, zero specular glint)
    for (const idx of [1, 3, 5, 7]) {
      const offRec = dest.drawImages[idx]!.image.rec;
      const uniqueStyles = new Set(offRec.paints.map((p) => p.style));
      expect(uniqueStyles.size, `custom cached emblem #${idx} must emit strictly 1 color`).toBe(1);
    }

    // Direct vector mode purity across all clans, elements, statuses, and relic categories at 24/32/64px
    const customHex = '#C89E64';
    for (const size of [24, 32, 64] as const) {
      for (const clan of ALL_CLANS) {
        for (const color of [customHex, CLAN_COLORS[clan]]) {
          const rec = createGeometricRecorder();
          drawClanEmblem(rec.ctx, clan, 64, 64, size, { color, bypassCache: true });
          const unique = new Set(rec.paints.map((p) => p.style));
          expect(unique.size, `clan:${clan}@${size} custom=${color}`).toBe(1);
          expect(unique.has(color)).toBe(true);
          expect(rec.getSaveDepth()).toBe(0);
          expect(rec.getMaxExtent(64, 64)).toBeLessThanOrEqual(size * 0.5 + 1e-4);
        }
      }
      for (const el of ALL_ELEMENTS) {
        for (const color of [customHex, ELEMENT_COLORS[el]]) {
          const rec = createGeometricRecorder();
          drawElementEmblem(rec.ctx, el, 64, 64, size, { color, bypassCache: true });
          const unique = new Set(rec.paints.map((p) => p.style));
          expect(unique.size, `elem:${el}@${size} custom=${color}`).toBe(1);
          expect(unique.has(color)).toBe(true);
          expect(rec.getSaveDepth()).toBe(0);
          expect(rec.getMaxExtent(64, 64)).toBeLessThanOrEqual(size * 0.5 + 1e-4);
        }
      }
      for (const cat of ALL_RELIC_CATS) {
        for (const color of [customHex, RELIC_DEFAULT_COLORS[cat]]) {
          const rec = createGeometricRecorder();
          drawRelicCategoryEmblem(rec.ctx, cat, 64, 64, size, { color, bypassCache: true });
          const unique = new Set(rec.paints.map((p) => p.style));
          expect(unique.size, `relic:${cat}@${size} custom=${color}`).toBe(1);
          expect(unique.has(color)).toBe(true);
          expect(rec.getSaveDepth()).toBe(0);
          expect(rec.getMaxExtent(64, 64)).toBeLessThanOrEqual(size * 0.5 + 1e-4);
        }
      }
    }
  });

  it('2. renders layered ink-and-jade carved seal depth (dark-ink backing + primary + specular highlight) at 24/32/64px for every clan, element, and relic category while keeping strict bounds and exact water/rect contracts', () => {
    const isDarkInk = (style: string): boolean =>
      matchesRgb(style, PALETTE.inkDeep) || matchesRgb(style, PALETTE.inkWash);
    const isSpecularAccent = (style: string): boolean =>
      matchesRgb(style, PALETTE.jadeBright) ||
      matchesRgb(style, PALETTE.textPrimary) ||
      matchesRgb(style, PALETTE.amberBright);

    for (const size of [24, 32, 64] as const) {
      const half = size * 0.5;

      for (const clan of ALL_CLANS) {
        const rec = createGeometricRecorder();
        drawClanEmblem(rec.ctx, clan, 64, 64, size, { bypassCache: true });
        expect(rec.getSaveDepth(), `clan:${clan}@${size} saveDepth`).toBe(0);
        expect(rec.getFirstPaintAlpha(), `clan:${clan}@${size} firstPaintAlpha`).toBe(1);
        expect(rec.getMaxExtent(64, 64), `clan:${clan}@${size} bounds`).toBeLessThanOrEqual(half + 1e-4);

        const styles = rec.paints.map((p) => p.style);
        expect(styles.some(isDarkInk), `clan:${clan}@${size} must include dark-ink backing`).toBe(true);
        expect(styles.includes(CLAN_COLORS[clan]), `clan:${clan}@${size} must include primary color`).toBe(true);
        expect(styles.some(isSpecularAccent), `clan:${clan}@${size} must include specular highlight`).toBe(true);
        expect(new Set(styles).size, `clan:${clan}@${size} multi-layer depth`).toBeGreaterThanOrEqual(3);
        // Dark-ink backing is painted BEFORE primary glyph
        expect(isDarkInk(rec.paints[0]!.style), `clan:${clan}@${size} backing painted first`).toBe(true);
        expect(rec.paints[0]!.kind, `clan:${clan}@${size} backing is fill-only`).toBe('fill');
      }

      for (const el of ALL_ELEMENTS) {
        const rec = createGeometricRecorder();
        drawElementEmblem(rec.ctx, el, 64, 64, size, { bypassCache: true });
        expect(rec.getSaveDepth(), `elem:${el}@${size} saveDepth`).toBe(0);
        expect(rec.getFirstPaintAlpha(), `elem:${el}@${size} firstPaintAlpha`).toBe(1);
        expect(rec.getMaxExtent(64, 64), `elem:${el}@${size} bounds`).toBeLessThanOrEqual(half + 1e-4);

        const styles = rec.paints.map((p) => p.style);
        expect(styles.some(isDarkInk), `elem:${el}@${size} must include dark-ink backing`).toBe(true);
        expect(styles.includes(ELEMENT_COLORS[el]), `elem:${el}@${size} must include primary color`).toBe(true);
        expect(styles.some(isSpecularAccent), `elem:${el}@${size} must include specular highlight`).toBe(true);
        expect(new Set(styles).size, `elem:${el}@${size} multi-layer depth`).toBeGreaterThanOrEqual(3);
        expect(isDarkInk(rec.paints[0]!.style), `elem:${el}@${size} backing painted first`).toBe(true);
        expect(rec.paints[0]!.kind, `elem:${el}@${size} backing is fill-only`).toBe('fill');

        if (el === 'water') {
          expect(rec.ops.filter((op) => op === 'stroke').length, `water@${size} exact 2 strokes`).toBe(2);
        }
      }

      for (const cat of ALL_RELIC_CATS) {
        const rec = createGeometricRecorder();
        drawRelicCategoryEmblem(rec.ctx, cat, 64, 64, size, { bypassCache: true });
        expect(rec.getSaveDepth(), `relic:${cat}@${size} saveDepth`).toBe(0);
        expect(rec.getFirstPaintAlpha(), `relic:${cat}@${size} firstPaintAlpha`).toBe(1);
        expect(rec.getMaxExtent(64, 64), `relic:${cat}@${size} bounds`).toBeLessThanOrEqual(half + 1e-4);

        const styles = rec.paints.map((p) => p.style);
        expect(styles.some(isDarkInk), `relic:${cat}@${size} must include dark-ink backing`).toBe(true);
        expect(styles.includes(RELIC_DEFAULT_COLORS[cat]), `relic:${cat}@${size} must include primary color`).toBe(true);
        expect(styles.some(isSpecularAccent), `relic:${cat}@${size} must include specular highlight`).toBe(true);
        expect(new Set(styles).size, `relic:${cat}@${size} multi-layer depth`).toBeGreaterThanOrEqual(3);
        expect(isDarkInk(rec.paints[0]!.style), `relic:${cat}@${size} backing painted first`).toBe(true);
        expect(rec.paints[0]!.kind, `relic:${cat}@${size} backing is fill-only`).toBe('fill');
      }
    }

    // Cache bucket boundary isolation around 24px (23.8 vs 24.0 must NOT share a cached bitmap!)
    activeStub = installOffscreenStub();
    const boundaryDest = createGeometricRecorder();
    drawClanEmblem(boundaryDest.ctx, 'seal', 32, 32, 23.8);
    drawClanEmblem(boundaryDest.ctx, 'seal', 32, 32, 24.0);
    expect(boundaryDest.drawImages[0]!.image).not.toBe(boundaryDest.drawImages[1]!.image);
    expect(boundaryDest.drawImages[0]!.image.rec.paints.some((p) => isDarkInk(p.style))).toBe(false);
    expect(boundaryDest.drawImages[1]!.image.rec.paints.some((p) => isDarkInk(p.style))).toBe(true);
  });

  it('3. preserves strict 1-bit monochrome purity (exactly 1 unique non-rgba color = textPrimary) at 12/16/24/32/64px', () => {
    for (const size of [12, 16, 24, 32, 64] as const) {
      const half = size * 0.5;
      const assertMono = (rec: GeometricRecorder, label: string): void => {
        expect(rec.getSaveDepth(), `${label}: saveDepth`).toBe(0);
        expect(rec.paints.length, `${label}: non-empty`).toBeGreaterThan(0);
        const unique = new Set(rec.paints.map((p) => p.style));
        expect(unique.size, `${label}: strictly 1 color`).toBe(1);
        expect(unique.has(PALETTE.textPrimary), `${label}: PALETTE.textPrimary`).toBe(true);
        for (const p of rec.paints) {
          expect(p.style.startsWith('rgba('), `${label}: no rgba`).toBe(false);
        }
        expect(rec.getMaxExtent(64, 64), `${label}: bounds`).toBeLessThanOrEqual(half + 1e-4);
      };

      for (const clan of ALL_CLANS) {
        const rec = createGeometricRecorder();
        drawClanEmblem(rec.ctx, clan, 64, 64, size, { monochrome: true, bypassCache: true });
        assertMono(rec, `mono clan:${clan}@${size}`);
      }
      for (const el of ALL_ELEMENTS) {
        const rec = createGeometricRecorder();
        drawElementEmblem(rec.ctx, el, 64, 64, size, { monochrome: true, bypassCache: true });
        assertMono(rec, `mono elem:${el}@${size}`);
      }
      for (const st of ALL_STATUSES) {
        const rec = createGeometricRecorder();
        drawStatusGlyph(rec.ctx, st, 64, 64, size, { monochrome: true, bypassCache: true });
        assertMono(rec, `mono status:${st}@${size}`);
      }
      for (const cat of ALL_RELIC_CATS) {
        const rec = createGeometricRecorder();
        drawRelicCategoryEmblem(rec.ctx, cat, 64, 64, size, { monochrome: true, bypassCache: true });
        assertMono(rec, `mono relic:${cat}@${size}`);
      }
    }
  });

  it('4. enforces micro-HUD (12/13/14/16px) crispness: hostility twin-fang cleft >= 1.5px, weakness chevron-to-arc clearance > 1.2px, charge diamond waist >= 1.5px, earth tier gap >= 1.25px, and strict element/status containment', () => {
    const cx = 64;
    const cy = 64;

    // 4a. Hostility @ 12/13/14/16px: open twin-fang V-notch cleft width >= 1.5px (no choking center barb at y = -0.24*r)
    for (const size of [12, 13, 14, 16] as const) {
      const r = size * 0.42;
      const rec = createGeometricRecorder();
      drawStatusGlyph(rec.ctx, 'hostility', cx, cy, size, { bypassCache: true });
      expect(rec.getSaveDepth()).toBe(0);
      expect(rec.getMaxExtent(cx, cy)).toBeLessThanOrEqual(size * 0.5 + 1e-4);

      const poly = rec.paints[0]!.subpaths[0]!.pts;
      // Scan horizontal open cleft at y = cy + 0.05 * r (near cleft base) and y = cy - 0.24 * r (upper fang gap)
      for (const sampleY of [cy + 0.05 * r, cy - 0.24 * r]) {
        // Center x = cx MUST be open air (not occluded by a central barb)
        expect(pointInPoly(cx, sampleY, poly), `hostility@${size}px center must be open at dy=${(sampleY - cy).toFixed(2)}`).toBe(false);

        // Measure contiguous open horizontal channel around x = cx between left & right fangs
        const step = 0.02;
        let leftEdge = cx;
        while (leftEdge > cx - size && !pointInPoly(leftEdge, sampleY, poly)) {
          leftEdge -= step;
        }
        let rightEdge = cx;
        while (rightEdge < cx + size && !pointInPoly(rightEdge, sampleY, poly)) {
          rightEdge += step;
        }
        const cleftWidth = rightEdge - leftEdge;
        expect(
          cleftWidth,
          `hostility@${size}px twin-fang cleft width at dy=${(sampleY - cy).toFixed(2)}px must be >= 1.5px`,
        ).toBeGreaterThanOrEqual(1.5);
      }
    }

    // 4b. Weakness @ 12/13/14/16px: inner crack chevron has crisp positive clearance (>= 1.2px at 12px, >= 1.4px at 13px+) from fractured outer arcs
    for (const size of [12, 13, 14, 16] as const) {
      const rec = createGeometricRecorder();
      drawStatusGlyph(rec.ctx, 'weakness', cx, cy, size, { bypassCache: true });
      expect(rec.getSaveDepth()).toBe(0);
      expect(rec.getMaxExtent(cx, cy)).toBeLessThanOrEqual(size * 0.5 + 1e-4);

      const strokes = rec.paints.filter((p) => p.kind === 'stroke');
      expect(strokes.length).toBe(3);
      const outerArcPaint = strokes[0]!;
      const chevronPaint = strokes[2]!;
      expect(outerArcPaint.arcs.length).toBe(1);
      const ringInnerR = outerArcPaint.arcs[0]!.r - outerArcPaint.lineWidth * 0.5;

      // Measure max radial extent of the inner chevron including stroke half-width & miter if miter-joined
      const chevPts = chevronPaint.subpaths[0]!.pts;
      let maxChevOuterR = 0;
      const chevHalfLw = chevronPaint.lineWidth * 0.5;
      for (let i = 0; i < chevPts.length; i += 1) {
        const pt = chevPts[i]!;
        let radialPad = chevHalfLw;
        if (i === 1 && chevronPaint.lineJoin === 'miter' && chevPts.length === 3) {
          const prev = chevPts[0]!;
          const next = chevPts[2]!;
          const v1x = pt.x - prev.x;
          const v1y = pt.y - prev.y;
          const v2x = next.x - pt.x;
          const v2y = next.y - pt.y;
          const l1 = Math.hypot(v1x, v1y);
          const l2 = Math.hypot(v2x, v2y);
          const dot = Math.max(-1, Math.min(1, -(v1x / l1) * (v2x / l2) - (v1y / l1) * (v2y / l2)));
          const sinHalf = Math.sqrt(Math.max(0, (1 - dot) * 0.5));
          if (sinHalf > 1e-4 && 1 / sinHalf <= chevronPaint.miterLimit) {
            radialPad = chevHalfLw / sinHalf;
          }
        }
        const reach = Math.hypot(pt.x - cx, pt.y - cy) + radialPad;
        if (reach > maxChevOuterR) maxChevOuterR = reach;
      }
      const clearance = ringInnerR - maxChevOuterR;
      const minClearance = size === 12 ? 1.2 : 1.4;
      expect(
        clearance,
        `weakness@${size}px inner chevron vs outer arc clearance (${clearance.toFixed(2)}px)`,
      ).toBeGreaterThanOrEqual(minClearance);
    }

    // 4c. Charge @ 12/13/14/16px: twin diamonds have crisp >= 1.5px horizontal waist separation
    for (const size of [12, 13, 14, 16] as const) {
      const rec = createGeometricRecorder();
      drawStatusGlyph(rec.ctx, 'charge', cx, cy, size, { bypassCache: true });
      expect(rec.getSaveDepth()).toBe(0);
      expect(rec.getMaxExtent(cx, cy)).toBeLessThanOrEqual(size * 0.5 + 1e-4);
      const sps = rec.paints[0]!.subpaths;
      expect(sps.length).toBe(2);
      const topMaxY = Math.max(...sps[0]!.pts.map((p) => p.y));
      const botMinY = Math.min(...sps[1]!.pts.map((p) => p.y));
      expect(botMinY - topMaxY, `charge@${size}px diamond waist gap`).toBeGreaterThanOrEqual(1.5);
    }

    // 4d. Elements @ 12/13/14/16px: strictly bounded, earth tier gaps >= 1.25px, metal miter margin >= 0.15px, water/seal LOD contracts preserved
    for (const size of [12, 13, 14, 16] as const) {
      for (const el of ALL_ELEMENTS) {
        const rec = createGeometricRecorder();
        drawElementEmblem(rec.ctx, el, cx, cy, size, { bypassCache: true });
        expect(rec.getSaveDepth(), `${el}@${size} saveDepth`).toBe(0);
        const maxExt = rec.getMaxExtent(cx, cy);
        expect(maxExt, `${el}@${size} strictly bounded`).toBeLessThanOrEqual(size * 0.5 + 1e-4);

        if (el === 'metal') {
          expect(size * 0.5 - maxExt, `metal@${size} comfortable miter margin`).toBeGreaterThanOrEqual(0.15);
        }
        if (el === 'earth') {
          expect(rec.paints.length).toBe(3);
          const tier1Top = Math.min(...rec.paints[0]!.subpaths[0]!.pts.map((p) => p.y));
          const tier2Bot = Math.max(...rec.paints[1]!.subpaths[0]!.pts.map((p) => p.y));
          const tier2Top = Math.min(...rec.paints[1]!.subpaths[0]!.pts.map((p) => p.y));
          const tier3Bot = Math.max(...rec.paints[2]!.subpaths[0]!.pts.map((p) => p.y));
          expect(tier1Top - tier2Bot, `earth@${size} lower tier gap`).toBeGreaterThanOrEqual(1.25);
          expect(tier2Top - tier3Bot, `earth@${size} upper tier gap`).toBeGreaterThanOrEqual(1.25);
        }
      }
    }

    // Preserve seal16 < seal24 lineTo & water16===1 / water24===2 strokes
    const seal16 = createGeometricRecorder();
    const seal24 = createGeometricRecorder();
    drawClanEmblem(seal16.ctx, 'seal', cx, cy, 16, { bypassCache: true });
    drawClanEmblem(seal24.ctx, 'seal', cx, cy, 24, { bypassCache: true });
    expect(seal16.ops.filter((o) => o === 'lineTo').length).toBeLessThan(
      seal24.ops.filter((o) => o === 'lineTo').length,
    );

    const water16 = createGeometricRecorder();
    const water24 = createGeometricRecorder();
    drawElementEmblem(water16.ctx, 'water', cx, cy, 16, { bypassCache: true });
    drawElementEmblem(water24.ctx, 'water', cx, cy, 24, { bypassCache: true });
    expect(water16.ops.filter((o) => o === 'stroke').length).toBe(1);
    expect(water24.ops.filter((o) => o === 'stroke').length).toBe(2);

    // Cache bucket boundary isolation around 16px (16.0 vs 16.2 on hostility)
    activeStub = installOffscreenStub();
    const microBoundaryDest = createGeometricRecorder();
    drawStatusGlyph(microBoundaryDest.ctx, 'hostility', 32, 32, 16.0);
    drawStatusGlyph(microBoundaryDest.ctx, 'hostility', 32, 32, 16.2);
    expect(microBoundaryDest.drawImages[0]!.image).not.toBe(microBoundaryDest.drawImages[1]!.image);
  });

  it('5. emits ZERO Map.prototype.set and ZERO runtime withAlpha() churn across repeated renders at 12..64px in both direct and steady-state cached modes', () => {
    const withAlphaSpy = vi.spyOn(paletteModule, 'withAlpha');
    const mapSetSpy = vi.spyOn(Map.prototype, 'set');
    const rec = createGeometricRecorder();

    const sweep = (bypassCache: boolean): void => {
      for (const size of [12, 13, 14, 16, 24, 32, 64] as const) {
        const opts: EmblemOptions = { bypassCache };
        for (const clan of ALL_CLANS) drawClanEmblem(rec.ctx, clan, 64, 64, size, opts);
        for (const el of ALL_ELEMENTS) drawElementEmblem(rec.ctx, el, 64, 64, size, opts);
        for (const st of ALL_STATUSES) drawStatusGlyph(rec.ctx, st, 64, 64, size, opts);
        for (const cat of ALL_RELIC_CATS) drawRelicCategoryEmblem(rec.ctx, cat, 64, 64, size, opts);
      }
    };

    // Direct vector sweep (2 full passes): 0 withAlpha, 0 Map.prototype.set
    sweep(true);
    sweep(true);
    expect(withAlphaSpy).toHaveBeenCalledTimes(0);
    expect(mapSetSpy).toHaveBeenCalledTimes(0);

    // Steady-state cached sweep after warmup: 0 withAlpha, 0 Map.prototype.set
    activeStub = installOffscreenStub();
    const cachedDest = createGeometricRecorder();
    const warmCached = (): void => {
      for (const size of [13, 16, 24, 32] as const) {
        for (const clan of ALL_CLANS) drawClanEmblem(cachedDest.ctx, clan, 64, 64, size);
        for (const el of ALL_ELEMENTS) drawElementEmblem(cachedDest.ctx, el, 64, 64, size);
        for (const st of ALL_STATUSES) drawStatusGlyph(cachedDest.ctx, st, 64, 64, size);
        for (const cat of ALL_RELIC_CATS) drawRelicCategoryEmblem(cachedDest.ctx, cat, 64, 64, size);
      }
    };
    warmCached();
    expect(getEmblemCacheStats().size).toBeGreaterThan(0);

    withAlphaSpy.mockClear();
    mapSetSpy.mockClear();
    warmCached();
    warmCached();
    expect(withAlphaSpy).toHaveBeenCalledTimes(0);
    expect(mapSetSpy).toHaveBeenCalledTimes(0);
  });

  it('6. guards hostile throwing ctx getters and setters for globalAlpha, lineCap, lineJoin, and miterLimit with zero throws and saveDepth === 0 across all 5 entry points', () => {
    const guardedProps = ['globalAlpha', 'lineCap', 'lineJoin', 'miterLimit'] as const;

    const callAll = (ctx: CanvasRenderingContext2D, size: number, bypassCache: boolean): void => {
      const opts: EmblemOptions = { bypassCache };
      for (const clan of ALL_CLANS) drawClanEmblem(ctx, clan, 32, 32, size, opts);
      for (const el of ALL_ELEMENTS) drawElementEmblem(ctx, el, 32, 32, size, opts);
      for (const marker of ALL_ROOM_MARKERS) drawRoomMarker(ctx, marker, 32, 32, size, opts);
      // Exercise non-PALETTE relic fallback branch (readGlobalAlphaSafe + writeGlobalAlphaSafe)
      drawRoomMarker(ctx, 'relic', 32, 32, size, { bypassCache, color: '#C89E64' });
      for (const st of ALL_STATUSES) drawStatusGlyph(ctx, st, 32, 32, size, opts);
      for (const cat of ALL_RELIC_CATS) drawRelicCategoryEmblem(ctx, cat, 32, 32, size, opts);
    };

    for (const prop of guardedProps) {
      for (const mode of ['throwGet', 'throwSet', 'throwBoth'] as const) {
        const rec = createGeometricRecorder();
        let backing: unknown = prop === 'globalAlpha' ? 1 : prop === 'miterLimit' ? 10 : 'butt';
        let getHits = 0;
        let setHits = 0;
        Object.defineProperty(rec.ctx as unknown as object, prop, {
          configurable: true,
          enumerable: true,
          get() {
            getHits += 1;
            if (mode === 'throwGet' || mode === 'throwBoth') {
              throw new Error(`hostile ${prop} getter`);
            }
            return backing;
          },
          set(v: unknown) {
            setHits += 1;
            if (mode === 'throwSet' || mode === 'throwBoth') {
              throw new Error(`hostile ${prop} setter`);
            }
            backing = v;
          },
        });

        for (const size of [13, 32] as const) {
          rec.reset();
          getHits = 0;
          setHits = 0;
          expect(() => callAll(rec.ctx, size, true), `${prop} (${mode}) @${size}px`).not.toThrow();
          expect(rec.getSaveDepth(), `${prop} (${mode}) @${size}px saveDepth`).toBe(0);
          expect(rec.paints.length, `${prop} (${mode}) @${size}px painted`).toBeGreaterThan(0);
          if (prop === 'globalAlpha' && (mode === 'throwGet' || mode === 'throwBoth')) {
            expect(getHits, `${prop} (${mode}) @${size}px getter trap hit`).toBeGreaterThan(0);
          }
          if (mode === 'throwSet' || mode === 'throwBoth') {
            expect(setHits, `${prop} (${mode}) @${size}px setter trap hit`).toBeGreaterThan(0);
          }
        }
      }
    }

    // Also verify cached OffscreenCanvas mode when offCtx throws on globalAlpha/lineCap/lineJoin/miterLimit
    const prevOffDesc = Object.getOwnPropertyDescriptor(globalThis, 'OffscreenCanvas');
    const offGetHits: Record<(typeof guardedProps)[number], number> = {
      globalAlpha: 0,
      lineCap: 0,
      lineJoin: 0,
      miterLimit: 0,
    };
    const offSetHits: Record<(typeof guardedProps)[number], number> = {
      globalAlpha: 0,
      lineCap: 0,
      lineJoin: 0,
      miterLimit: 0,
    };
    class HostileStyleOffscreenCanvas {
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
              offGetHits[prop] += 1;
              throw new Error(`hostile offCtx ${prop} getter`);
            },
            set() {
              offSetHits[prop] += 1;
              throw new Error(`hostile offCtx ${prop} setter`);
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
      value: HostileStyleOffscreenCanvas,
    });
    try {
      const dest = createGeometricRecorder();
      expect(() => callAll(dest.ctx, 32, false)).not.toThrow();
      expect(dest.getSaveDepth()).toBe(0);
      expect(dest.drawImages.length).toBe(
        ALL_CLANS.length +
          ALL_ELEMENTS.length +
          ALL_ROOM_MARKERS.length +
          1 +
          ALL_STATUSES.length +
          ALL_RELIC_CATS.length,
      );
      expect(getEmblemCacheStats().size).toBe(dest.drawImages.length);
      expect(offGetHits.globalAlpha, 'cached offCtx globalAlpha getter trap hit').toBeGreaterThan(0);
      for (const prop of guardedProps) {
        expect(offSetHits[prop], `cached offCtx ${prop} setter trap hit`).toBeGreaterThan(0);
      }
    } finally {
      if (prevOffDesc === undefined) {
        delete (globalThis as { OffscreenCanvas?: unknown }).OffscreenCanvas;
      } else {
        Object.defineProperty(globalThis, 'OffscreenCanvas', prevOffDesc);
      }
    }
  });
});
