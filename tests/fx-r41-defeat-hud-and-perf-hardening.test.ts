import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { BATTLE_STAGE_SLOTS, VIEWPORT, type Point2D } from '../src/render/coords';
import { ELEMENT_COLORS, PALETTE, type ElementId } from '../src/render/palette';
import { BattleVfxDirector, type MutableUnitVfxTransform } from '../src/render/vfx';

interface RecordedSubpath {
  readonly points: readonly Point2D[];
  readonly closed: boolean;
  readonly style: string;
  readonly effectiveAlpha: number;
  readonly lineWidth: number;
  readonly lineCap: string;
  readonly lineJoin: string;
  readonly miterLimit: number;
  readonly depth: number;
  readonly strokeIndex: number;
}

interface RecordedPaint {
  readonly op: 'fill' | 'stroke' | 'fillRect' | 'strokeRect';
  readonly style: string;
  readonly effectiveAlpha: number;
  readonly lineWidth: number;
  readonly depth: number;
}

interface HudAuditRecorder {
  readonly ctx: CanvasRenderingContext2D;
  readonly fills: string[];
  readonly strokes: number;
  readonly subpaths: RecordedSubpath[];
  readonly paints: RecordedPaint[];
  readonly nonFiniteCalls: string[];
  readonly saveDepth: () => number;
  readonly minSaveDepth: () => number;
}

interface InternalStageEffect {
  kind: string;
  x: number;
  y: number;
  ageMs: number;
  durationMs: number;
  scale: number;
  isBoss?: boolean;
  isBackRow?: boolean;
}

interface InternalParticle {
  active: boolean;
  kind: string;
  x: number;
  y: number;
  ageMs: number;
  durationMs: number;
}

interface DirectorInternals {
  stageEffects: InternalStageEffect[];
  particles: InternalParticle[];
  particleCapacity: number;
}

interface RectBox {
  readonly minX: number;
  readonly maxX: number;
  readonly minY: number;
  readonly maxY: number;
}

const ALL_ELEMENTS: readonly ElementId[] = ['fire', 'water', 'metal', 'wood', 'earth'];

// allyBack[0] (196, 222) sprite + [2] keycap protection rectangle & exact keycap footprint
const ALLY_BACK_0_GUARD_RECT: RectBox = { minX: 148, maxX: 244, minY: 174, maxY: 296 };
const ALLY_BACK_0_KEYCAP_RECT: RectBox = { minX: 160, maxX: 232, minY: 275, maxY: 293 };

// foeBack[0] (966, 334) `[J] 越排满伤` over-row pill forbidden band
const FOE_BACK_0_PILL_MIN_X = 892;
const FOE_BACK_0_PILL_MIN_Y = 256;
const FOE_BACK_0_PILL_MAX_Y = 288;

function getInternals(dir: BattleVfxDirector): DirectorInternals {
  return dir as unknown as DirectorInternals;
}

function parseColorAlpha(style: string): number {
  const rgba = /rgba\(\s*\d+\s*,\s*\d+\s*,\s*\d+\s*,\s*([0-9.]+)\s*\)/i.exec(style);
  if (rgba?.[1]) {
    return Number.parseFloat(rgba[1]);
  }
  return 1;
}

function isColorTokenMatch(style: string, hex: string): boolean {
  const clean = hex.startsWith('#') ? hex.slice(1) : hex;
  const num = Number.parseInt(clean, 16);
  const r = (num >> 16) & 0xff;
  const g = (num >> 8) & 0xff;
  const b = num & 0xff;
  const lower = style.toLowerCase().replace(/\s+/g, '');
  return lower === hex.toLowerCase() || lower.includes(`rgba(${r},${g},${b},`);
}

function createHudAuditRecorder(): HudAuditRecorder {
  const fills: string[] = [];
  let strokes = 0;
  const subpaths: RecordedSubpath[] = [];
  const paints: RecordedPaint[] = [];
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
    lineCap: string;
    lineJoin: string;
    miterLimit: number;
  }

  let cur: Snap = {
    mat: { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 },
    fillStyle: PALETTE.inkDeep,
    strokeStyle: PALETTE.inkDeep,
    globalAlpha: 1,
    lineWidth: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
    miterLimit: 10,
  };
  const stack: Snap[] = [];
  let depth = 0;
  let minDepth = 0;
  let curSubpaths: Array<{ points: Point2D[]; closed: boolean }> = [];
  let activeSubpath: { points: Point2D[]; closed: boolean } | null = null;

  const toWorld = (x: number, y: number): Point2D => ({
    x: cur.mat.a * x + cur.mat.c * y + cur.mat.e,
    y: cur.mat.b * x + cur.mat.d * y + cur.mat.f,
  });

  const checkNums = (op: string, ...nums: number[]): void => {
    for (const n of nums) {
      if (!Number.isFinite(n)) {
        nonFiniteCalls.push(`${op}:${String(n)}`);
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
      checkNums('globalAlpha', v);
      cur.globalAlpha = v;
    },
    get lineWidth() {
      return cur.lineWidth;
    },
    set lineWidth(v: number) {
      checkNums('lineWidth', v);
      cur.lineWidth = v;
    },
    get lineCap() {
      return cur.lineCap;
    },
    set lineCap(v: string) {
      cur.lineCap = v;
    },
    get lineJoin() {
      return cur.lineJoin;
    },
    set lineJoin(v: string) {
      cur.lineJoin = v;
    },
    get miterLimit() {
      return cur.miterLimit;
    },
    set miterLimit(v: number) {
      checkNums('miterLimit', v);
      cur.miterLimit = v;
    },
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
        lineCap: cur.lineCap,
        lineJoin: cur.lineJoin,
        miterLimit: cur.miterLimit,
      });
    },
    restore() {
      depth -= 1;
      if (depth < minDepth) minDepth = depth;
      const prev = stack.pop();
      if (prev) cur = prev;
    },
    translate(x: number, y: number) {
      checkNums('translate', x, y);
      cur.mat = {
        ...cur.mat,
        e: cur.mat.a * x + cur.mat.c * y + cur.mat.e,
        f: cur.mat.b * x + cur.mat.d * y + cur.mat.f,
      };
    },
    scale(sx: number, sy: number) {
      checkNums('scale', sx, sy);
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
      checkNums('rotate', rad);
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
      curSubpaths = [];
      activeSubpath = null;
    },
    closePath() {
      if (activeSubpath) {
        activeSubpath.closed = true;
      }
    },
    moveTo(x: number, y: number) {
      checkNums('moveTo', x, y);
      const wp = toWorld(x, y);
      activeSubpath = { points: [wp], closed: false };
      curSubpaths.push(activeSubpath);
    },
    lineTo(x: number, y: number) {
      checkNums('lineTo', x, y);
      const wp = toWorld(x, y);
      if (!activeSubpath) {
        activeSubpath = { points: [wp], closed: false };
        curSubpaths.push(activeSubpath);
      } else {
        activeSubpath.points.push(wp);
      }
    },
    rect(x: number, y: number, w: number, h: number) {
      checkNums('rect', x, y, w, h);
    },
    clip() {},
    fill() {
      fills.push(cur.fillStyle);
      paints.push({
        op: 'fill',
        style: cur.fillStyle,
        effectiveAlpha: cur.globalAlpha * parseColorAlpha(cur.fillStyle),
        lineWidth: cur.lineWidth,
        depth,
      });
    },
    stroke() {
      const idx = strokes;
      strokes += 1;
      const effAlpha = cur.globalAlpha * parseColorAlpha(cur.strokeStyle);
      paints.push({
        op: 'stroke',
        style: cur.strokeStyle,
        effectiveAlpha: effAlpha,
        lineWidth: cur.lineWidth,
        depth,
      });
      for (const sp of curSubpaths) {
        if (sp.points.length >= 2) {
          subpaths.push({
            points: sp.points.slice(),
            closed: sp.closed,
            style: cur.strokeStyle,
            effectiveAlpha: effAlpha,
            lineWidth: cur.lineWidth,
            lineCap: cur.lineCap,
            lineJoin: cur.lineJoin,
            miterLimit: cur.miterLimit,
            depth,
            strokeIndex: idx,
          });
        }
      }
    },
    fillRect(x: number, y: number, w: number, h: number) {
      checkNums('fillRect', x, y, w, h);
      paints.push({
        op: 'fillRect',
        style: cur.fillStyle,
        effectiveAlpha: cur.globalAlpha * parseColorAlpha(cur.fillStyle),
        lineWidth: cur.lineWidth,
        depth,
      });
    },
    strokeRect(x: number, y: number, w: number, h: number) {
      checkNums('strokeRect', x, y, w, h);
      paints.push({
        op: 'strokeRect',
        style: cur.strokeStyle,
        effectiveAlpha: cur.globalAlpha * parseColorAlpha(cur.strokeStyle),
        lineWidth: cur.lineWidth,
        depth,
      });
    },
    arc(x: number, y: number, r: number, s: number, e: number) {
      checkNums('arc', x, y, r, s, e);
    },
    ellipse(x: number, y: number, rx: number, ry: number, rot: number, s: number, e: number) {
      checkNums('ellipse', x, y, rx, ry, rot, s, e);
    },
    setLineDash(segs: number[]) {
      checkNums('setLineDash', ...segs);
    },
    quadraticCurveTo(cx: number, cy: number, x: number, y: number) {
      checkNums('quadraticCurveTo', cx, cy, x, y);
      const wp = toWorld(x, y);
      if (activeSubpath) activeSubpath.points.push(wp);
    },
    bezierCurveTo(c1x: number, c1y: number, c2x: number, c2y: number, x: number, y: number) {
      checkNums('bezierCurveTo', c1x, c1y, c2x, c2y, x, y);
      const wp = toWorld(x, y);
      if (activeSubpath) activeSubpath.points.push(wp);
    },
    createRadialGradient(x0: number, y0: number, r0: number, x1: number, y1: number, r1: number) {
      checkNums('createRadialGradient', x0, y0, r0, x1, y1, r1);
      return { addColorStop() {} };
    },
    createLinearGradient(x0: number, y0: number, x1: number, y1: number) {
      checkNums('createLinearGradient', x0, y0, x1, y1);
      return { addColorStop() {} };
    },
    fillText() {},
    strokeText() {},
    measureText(text: string) {
      return { width: text.length * 10 };
    },
  };

  return {
    ctx: rawCtx as unknown as CanvasRenderingContext2D,
    fills,
    get strokes() {
      return strokes;
    },
    subpaths,
    paints,
    nonFiniteCalls,
    saveDepth: () => depth,
    minSaveDepth: () => minDepth,
  };
}

function findVerticalColumns(rec: HudAuditRecorder): RecordedSubpath[] {
  const firstMoteIdx = rec.strokes - 16;
  return rec.subpaths.filter((sp) => {
    if (sp.depth !== 2 || sp.closed || sp.points.length !== 2 || sp.strokeIndex >= firstMoteIdx) {
      return false;
    }
    const p0 = sp.points[0]!;
    const p1 = sp.points[1]!;
    return Math.abs(p0.x - p1.x) < 1e-4 && Math.abs(p1.y - p0.y) > 0.1;
  });
}

/**
 * Extracts Section 5d subpaths strictly between the last Section 6 vertical light-column
 * and the final 16 Section 6 rising motes (exact Z-order slot of 5d).
 */
function findSection5dSubpaths(rec: HudAuditRecorder): RecordedSubpath[] {
  const verticalCols = findVerticalColumns(rec);
  if (verticalCols.length === 0) return [];
  const lastColIdx = Math.max(...verticalCols.map((c) => c.strokeIndex));
  const firstMoteIdx = rec.strokes - 16;
  return rec.subpaths.filter(
    (sp) => sp.depth === 2 && sp.strokeIndex > lastColIdx && sp.strokeIndex < firstMoteIdx,
  );
}

function findSection5dBlades(
  rec: HudAuditRecorder,
  anchor: Point2D,
  backRow: boolean,
): RecordedSubpath[] {
  const centerY = anchor.y + (backRow ? -6 : -10);
  return findSection5dSubpaths(rec).filter((sp) => {
    if (sp.closed || sp.points.length !== 2 || sp.lineCap !== 'butt') return false;
    const p0 = sp.points[0]!;
    const p1 = sp.points[1]!;
    const dx = Math.abs(p1.x - p0.x);
    const dy = Math.abs(p1.y - p0.y);
    if (dx <= 1e-4) return false;
    const slope = dy / dx;
    const midX = (p0.x + p1.x) * 0.5;
    const midY = (p0.y + p1.y) * 0.5;
    return (
      slope >= 0.31 &&
      slope <= 0.42 &&
      Math.abs(midX - anchor.x) < 1.5 &&
      Math.abs(midY - centerY) <= 16
    );
  });
}

function findSection5dDiamonds(rec: HudAuditRecorder): RecordedSubpath[] {
  return findSection5dSubpaths(rec).filter(
    (sp) => sp.closed && sp.points.length === 4 && sp.lineCap === 'butt' && sp.lineJoin === 'miter',
  );
}

/**
 * Computes exact rendered ink bounding box of a stroked subpath, including:
 * - True perpendicular half-width (lineWidth / 2) along butt-capped straight blades
 * - True Canvas2D miter tip extensions (lineWidth / (2 * sin(theta/2))) at polygon joins
 */
function computeStrokedInkBounds(sp: RecordedSubpath): RectBox {
  const halfW = sp.lineWidth * 0.5;
  let minX = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;

  const includePt = (x: number, y: number): void => {
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  };

  const pts = sp.points;
  const segCount = sp.closed ? pts.length : pts.length - 1;
  for (let i = 0; i < segCount; i++) {
    const a = pts[i]!;
    const b = pts[(i + 1) % pts.length]!;
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len = Math.hypot(dx, dy);
    if (len <= 1e-9) {
      includePt(a.x - halfW, a.y - halfW);
      includePt(a.x + halfW, a.y + halfW);
      continue;
    }
    const nx = (-dy / len) * halfW;
    const ny = (dx / len) * halfW;
    includePt(a.x + nx, a.y + ny);
    includePt(a.x - nx, a.y - ny);
    includePt(b.x + nx, b.y + ny);
    includePt(b.x - nx, b.y - ny);
  }

  // Exact Canvas2D miter join tip projection at every closed-polygon corner
  if (sp.closed && pts.length >= 3 && sp.lineJoin === 'miter') {
    for (let i = 0; i < pts.length; i++) {
      const prev = pts[(i + pts.length - 1) % pts.length]!;
      const curr = pts[i]!;
      const next = pts[(i + 1) % pts.length]!;
      const d1x = prev.x - curr.x;
      const d1y = prev.y - curr.y;
      const d2x = next.x - curr.x;
      const d2y = next.y - curr.y;
      const l1 = Math.hypot(d1x, d1y);
      const l2 = Math.hypot(d2x, d2y);
      if (l1 <= 1e-9 || l2 <= 1e-9) continue;
      const u1x = d1x / l1;
      const u1y = d1y / l1;
      const u2x = d2x / l2;
      const u2y = d2y / l2;
      // Outer bisector points opposite to (u1 + u2)
      const bx = -(u1x + u2x);
      const by = -(u1y + u2y);
      const bLen = Math.hypot(bx, by);
      if (bLen <= 1e-9) continue;
      const cosTheta = Math.max(-1, Math.min(1, u1x * u2x + u1y * u2y));
      const sinHalf = Math.sqrt(Math.max(0, (1 - cosTheta) * 0.5));
      if (sinHalf <= 1e-6) continue;
      const miterRatio = 1 / sinHalf;
      if (miterRatio <= sp.miterLimit) {
        const miterDist = halfW * miterRatio;
        includePt(curr.x + (bx / bLen) * miterDist, curr.y + (by / bLen) * miterDist);
      }
    }
  }

  return { minX, maxX, minY, maxY };
}

function rectsOverlap(a: RectBox, b: RectBox): boolean {
  return a.maxX > b.minX && a.minX < b.maxX && a.maxY > b.minY && a.minY < b.maxY;
}

function polygonSignedArea(pts: readonly Point2D[]): number {
  let sum = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i]!;
    const b = pts[(i + 1) % pts.length]!;
    sum += a.x * b.y - b.x * a.y;
  }
  return sum * 0.5;
}

describe('R41-2 / R41-4 / R41-5a — Defeat 5d HUD Corridor Guards, Monomorphic Transform Scratch & Reduced-Stimulus Particle Sync', () => {
  it('[R41-2a][P1] keeps allyBack[1] (256, 318) defeat 5d blades & mitered diamonds completely clear of allyBack[0] [2] keycap protection zone across t in [0, 0.945] while preserving silhouette-breaking cleave and bit-identical foeBack[0]/[1]', () => {
    const pos = BATTLE_STAGE_SLOTS.allyBackSlots[1];
    const sampleTs = [0, 0.04, 0.09, 0.19, 0.36, 0.5, 0.65, 0.72, 0.82, 0.88, 0.93, 0.94] as const;
    const elements: ReadonlyArray<ElementId | undefined> = [undefined, ...ALL_ELEMENTS];

    for (const element of elements) {
      for (const sampleT of sampleTs) {
        const dir = new BattleVfxDirector({ maxParticles: 0 });
        dir.triggerUnitDefeat('ally_back_1', pos, 0, {
          ...(element ? { element } : {}),
        });
        const fx = getInternals(dir).stageEffects.find((e) => e.kind === 'defeat_ring')!;
        expect(fx.scale).toBeCloseTo(0.74, 4);
        fx.ageMs = sampleT * fx.durationMs;

        const rec = createHudAuditRecorder();
        dir.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');

        expect(rec.nonFiniteCalls).toEqual([]);
        expect(rec.saveDepth()).toBe(0);
        expect(rec.minSaveDepth()).toBeGreaterThanOrEqual(0);
        expect(rec.fills.length).toBe(0);

        const section5d = findSection5dSubpaths(rec);
        const blades = findSection5dBlades(rec, pos, true);
        const diamonds = findSection5dDiamonds(rec);

        if (sampleT <= 0.93) {
          expect(blades.length, `allyBack[1] ${element ?? 'untyped'} t=${sampleT}: 8 5d blades`).toBe(8);
          expect(diamonds.length, `allyBack[1] ${element ?? 'untyped'} t=${sampleT}: 8 5d diamond subpaths`).toBe(8);
          expect(section5d.length, `allyBack[1] ${element ?? 'untyped'} t=${sampleT}: exact 16 5d subpaths`).toBe(16);
        } else {
          // Past t=0.935 snapAlpha drops cleanly below 0.01 threshold
          expect(section5d.length, `allyBack[1] ${element ?? 'untyped'} t=${sampleT}: faded cleanly to 0`).toBe(0);
        }

        // Zero intrusion into allyBack[0] [2] keycap protection rect (148..244, 174..296)
        // or exact [2] keycap rect (160..232, 275..293), including true stroke lineWidth/2 & miter tips
        for (const sp of section5d) {
          const inkBox = computeStrokedInkBounds(sp);
          expect(
            rectsOverlap(inkBox, ALLY_BACK_0_GUARD_RECT),
            `allyBack[1] ${element ?? 'untyped'} t=${sampleT}: 5d ink box [${inkBox.minX.toFixed(2)}, ${inkBox.maxX.toFixed(2)}] x [${inkBox.minY.toFixed(2)}, ${inkBox.maxY.toFixed(2)}] must never enter allyBack[0] [2] guard rect [148..244] x [174..296]`,
          ).toBe(false);
          expect(
            rectsOverlap(inkBox, ALLY_BACK_0_KEYCAP_RECT),
            `allyBack[1] ${element ?? 'untyped'} t=${sampleT}: 5d ink box must never overlap [2] keycap [160..232] x [275..293]`,
          ).toBe(false);
          // Conservative lineWidth/2 upper-edge check
          const minVertexY = Math.min(...sp.points.map((p) => p.y));
          expect(
            minVertexY - sp.lineWidth * 0.5,
            `allyBack[1] ${element ?? 'untyped'} t=${sampleT}: conservative ink top clears y=296`,
          ).toBeGreaterThan(ALLY_BACK_0_GUARD_RECT.maxY);
        }

        // Still breaks cleanly past the ±43px back-row sprite on both left & right sides while active
        if (sampleT <= 0.93) {
          const expectedPrimary = element ? ELEMENT_COLORS[element] : PALETTE.jadeBright;
          const primaryBlades = blades.filter((b) => isColorTokenMatch(b.style, expectedPrimary));
          const cleaveHalfX = Math.max(
            ...primaryBlades.map((b) => Math.abs(b.points[1]!.x - b.points[0]!.x) * 0.5),
          );
          expect(
            cleaveHalfX,
            `allyBack[1] ${element ?? 'untyped'} t=${sampleT}: retains silhouette-breaking cleaveHalfX >= 58px (> ±43px sprite)`,
          ).toBeGreaterThanOrEqual(58);

          for (const d of diamonds) {
            expect(polygonSignedArea(d.points)).toBeGreaterThan(1);
          }
        }
      }
    }

    // Back-row foes foeBackSlots[0] / foeBackSlots[1] (y = 334) stay 100% bit-identical (cleaveHalfX = 63.168px at t = 0)
    for (const foeSlot of BATTLE_STAGE_SLOTS.foeBackSlots) {
      const fDir = new BattleVfxDirector({ maxParticles: 0 });
      fDir.triggerUnitDefeat('foe_back_ref', foeSlot, 0, { element: 'fire' });
      const fRec = createHudAuditRecorder();
      fDir.draw(fRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');

      const primary = findSection5dBlades(fRec, foeSlot, true).filter((b) =>
        isColorTokenMatch(b.style, ELEMENT_COLORS.fire),
      );
      expect(primary.length).toBe(2);
      const cleaveHalfX = Math.max(
        ...primary.map((b) => Math.abs(b.points[1]!.x - b.points[0]!.x) * 0.5),
      );
      expect(cleaveHalfX, `foeBack (${foeSlot.x}, ${foeSlot.y}) t=0 cleaveHalfX unchanged`).toBeCloseTo(
        70 * 0.94 * 0.96,
        4,
      );
      const midY = (primary[0]!.points[0]!.y + primary[0]!.points[1]!.y) * 0.5;
      expect(midY, `foeBack (${foeSlot.x}, ${foeSlot.y}) centerY unchanged at y-6`).toBeCloseTo(
        foeSlot.y - 6,
        4,
      );
    }
  });

  it('[R41-2b][P1] keeps front Boss (foeFront 780, 312, isBoss=true, scale=1.24) defeat 5d blades, coral echoes & mitered diamonds strictly < x=892 across full lifecycle including late tail [0.72, 0.80, 0.88, 0.93, 0.94] while preserving peel monotonicity, [94, 108] peelX & <=52/68 stroke budget', () => {
    const pos = BATTLE_STAGE_SLOTS.foeFront;
    const sampleTs = [0, 0.09, 0.19, 0.36, 0.58, 0.72, 0.8, 0.88, 0.93, 0.94] as const;
    const elements: ReadonlyArray<ElementId | undefined> = [undefined, ...ALL_ELEMENTS];

    for (const element of elements) {
      for (const sampleT of sampleTs) {
        const dir = new BattleVfxDirector({ maxParticles: 0 });
        dir.triggerUnitDefeat('foe_boss_front', pos, 0, {
          ...(element ? { element } : {}),
          isBoss: true,
        });
        const fx = getInternals(dir).stageEffects.find((e) => e.kind === 'defeat_ring')!;
        expect(fx.scale).toBeCloseTo(1.24, 4);
        fx.ageMs = sampleT * fx.durationMs;

        const rec = createHudAuditRecorder();
        dir.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');

        expect(rec.nonFiniteCalls).toEqual([]);
        expect(rec.saveDepth()).toBe(0);
        expect(rec.minSaveDepth()).toBeGreaterThanOrEqual(0);
        expect(rec.fills.length).toBe(0);

        // Stroke budget preserved across all 5 elements + untyped
        expect(rec.strokes - 16, `boss ${element ?? 'untyped'} t=${sampleT}: non-mote strokes <= 52`).toBeLessThanOrEqual(52);
        expect(rec.strokes, `boss ${element ?? 'untyped'} t=${sampleT}: total strokes <= 68`).toBeLessThanOrEqual(68);

        const section5d = findSection5dSubpaths(rec);
        const blades = findSection5dBlades(rec, pos, false);
        const diamonds = findSection5dDiamonds(rec);
        if (sampleT <= 0.93) {
          expect(blades.length, `boss ${element ?? 'untyped'} t=${sampleT}: 12 boss blades`).toBe(12);
          expect(diamonds.length, `boss ${element ?? 'untyped'} t=${sampleT}: 8 diamond subpaths`).toBe(8);
          expect(section5d.length, `boss ${element ?? 'untyped'} t=${sampleT}: exact 20 boss 5d subpaths`).toBe(20);
        } else {
          expect(section5d.length, `boss ${element ?? 'untyped'} t=${sampleT}: faded cleanly to 0`).toBe(0);
        }

        for (const sp of section5d) {
          const inkBox = computeStrokedInkBounds(sp);
          // Strict < 892 check specifically inside foeBack[0] `[J]` pill Y-band [256, 288] AND globally across all Y
          if (inkBox.maxY >= FOE_BACK_0_PILL_MIN_Y && inkBox.minY <= FOE_BACK_0_PILL_MAX_Y) {
            expect(
              inkBox.maxX,
              `boss ${element ?? 'untyped'} t=${sampleT}: ink edge inside [J] pill band y=[256..288] must stay strictly < 892 (got ${inkBox.maxX.toFixed(3)})`,
            ).toBeLessThan(FOE_BACK_0_PILL_MIN_X);
          }
          expect(
            inkBox.maxX,
            `boss ${element ?? 'untyped'} t=${sampleT}: full 5d ink maxX (${inkBox.maxX.toFixed(3)}) stays strictly < 892`,
          ).toBeLessThan(FOE_BACK_0_PILL_MIN_X);
        }
      }
    }

    // Verify front Boss diamond peel progression remains strictly monotonic and lands inside [94, 108] at dt = 0.36s
    const measureBossPeel = (dtSec: number): { meanR: number; maxCentroidX: number } => {
      const dir = new BattleVfxDirector({ maxParticles: 0 });
      dir.triggerUnitDefeat('foe_boss_peel', pos, 0, { element: 'metal', isBoss: true });
      dir.update(dtSec);
      const rec = createHudAuditRecorder();
      dir.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      const priD = findSection5dDiamonds(rec).filter((d) =>
        isColorTokenMatch(d.style, ELEMENT_COLORS.metal),
      );
      expect(priD.length).toBe(4);
      const centerY = pos.y - 10;
      let sumR = 0;
      let maxCentroidX = 0;
      for (const d of priD) {
        const cx = d.points.reduce((a, p) => a + p.x, 0) / 4;
        const cy = d.points.reduce((a, p) => a + p.y, 0) / 4;
        sumR += Math.hypot(cx - pos.x, cy - centerY);
        maxCentroidX = Math.max(maxCentroidX, Math.abs(cx - pos.x));
      }
      return { meanR: sumR / 4, maxCentroidX };
    };

    const m00 = measureBossPeel(0);
    const m09 = measureBossPeel(0.09);
    const m19 = measureBossPeel(0.19);
    const m36 = measureBossPeel(0.36);

    expect(m00.maxCentroidX).toBeGreaterThanOrEqual(72);
    expect(m09.meanR).toBeGreaterThan(m00.meanR + 2);
    expect(m19.meanR).toBeGreaterThan(m09.meanR + 2);
    expect(m36.meanR).toBeGreaterThan(m19.meanR + 4);
    expect(m36.maxCentroidX).toBeGreaterThanOrEqual(94);
    expect(m36.maxCentroidX).toBeLessThanOrEqual(108);
  });

  it('[R41-4][P2] keeps MutableUnitVfxTransform monomorphic with fixed isFainting boolean property (zero delete out.isFainting) while preserving external getUnitTransform snapshot contract', () => {
    const dir = new BattleVfxDirector({ maxParticles: 0 });
    const out: MutableUnitVfxTransform = {
      offsetX: 0,
      offsetY: 0,
      scaleX: 1,
      scaleY: 1,
      hitFlash: 0,
      alpha: 1,
      isFainting: false,
    };

    // 1. Idle state: out keeps own key `isFainting: false`, snapshot omits `isFainting`
    dir.getUnitTransformInto('foe_1', out);
    expect(Object.prototype.hasOwnProperty.call(out, 'isFainting')).toBe(true);
    expect(out.isFainting).toBe(false);
    const idleSnap = dir.getUnitTransform('foe_1');
    expect(Object.prototype.hasOwnProperty.call(idleSnap, 'isFainting')).toBe(false);

    // 2. Active non-defeat motion: out keeps own key `isFainting: false`, snapshot omits `isFainting`
    dir.trigger(
      {
        id: 'r41_4_hit',
        kind: 'hit',
        sourceId: 'ally_1',
        targetId: 'foe_1',
        value: 20,
        effectiveness: 'neutral',
        label: '-20',
      },
      { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: BATTLE_STAGE_SLOTS.foeFront },
    );
    dir.update(0.05);
    dir.getUnitTransformInto('foe_1', out);
    expect(Object.prototype.hasOwnProperty.call(out, 'isFainting')).toBe(true);
    expect(out.isFainting).toBe(false);
    const hitSnap = dir.getUnitTransform('foe_1');
    expect(Object.prototype.hasOwnProperty.call(hitSnap, 'isFainting')).toBe(false);

    // 3. Defeat fainting: both out and snapshot report `isFainting === true`
    dir.triggerUnitDefeat('foe_1', BATTLE_STAGE_SLOTS.foeFront, 0);
    dir.update(0.12);
    dir.getUnitTransformInto('foe_1', out);
    expect(Object.prototype.hasOwnProperty.call(out, 'isFainting')).toBe(true);
    expect(out.isFainting).toBe(true);
    const faintSnap = dir.getUnitTransform('foe_1');
    expect(Object.prototype.hasOwnProperty.call(faintSnap, 'isFainting')).toBe(true);
    expect(faintSnap.isFainting).toBe(true);

    // 4. Empty unitId immediately after fainting: resets to false without deleting key
    dir.getUnitTransformInto('', out);
    expect(Object.prototype.hasOwnProperty.call(out, 'isFainting')).toBe(true);
    expect(out.isFainting).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(dir.getUnitTransform(''), 'isFainting')).toBe(false);

    // 5. Return to fainting then expire defeat completely: key remains own `false` (never deleted!)
    dir.getUnitTransformInto('foe_1', out);
    expect(out.isFainting).toBe(true);
    dir.update(1.2);
    dir.getUnitTransformInto('foe_1', out);
    expect(Object.prototype.hasOwnProperty.call(out, 'isFainting')).toBe(true);
    expect(out.isFainting).toBe(false);
    const postSnap = dir.getUnitTransform('foe_1');
    expect(Object.prototype.hasOwnProperty.call(postSnap, 'isFainting')).toBe(false);

    // 6. Static guard: zero `delete out.isFainting` in src/render/vfx.ts
    const vfxSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/render/vfx.ts'), 'utf8');
    expect(vfxSrc).not.toMatch(/\bdelete\s+out\.isFainting\b/);
  });

  it('[R41-5a][P2] clamps delayed defeat_ring particles synchronously under setReducedStimulus(true) within TIME_EPSILON_MS float drift without clamping unrelated beats', () => {
    const dir = new BattleVfxDirector({ reducedMotion: false, reducedStimulus: false });
    const pos = BATTLE_STAGE_SLOTS.foeFront;
    dir.triggerUnitDefeat('foe_delayed', pos, 520, { element: 'fire' });

    const internals = getInternals(dir);
    const fx = internals.stageEffects.find((e) => e.kind === 'defeat_ring')!;
    expect(fx).toBeDefined();
    expect(fx.ageMs).toBe(-520);

    const activeParticles: InternalParticle[] = [];
    for (let i = 0; i < internals.particleCapacity; i++) {
      const p = internals.particles[i];
      if (p !== undefined && p.active) {
        activeParticles.push(p);
      }
    }
    expect(activeParticles.length).toBe(10);

    // Inject tiny floating-point accumulation drift (<= TIME_EPSILON_MS = 1e-4ms) into 9 paired particles,
    // and shift 1 control particle by -20ms (different beat, >> TIME_EPSILON_MS)
    activeParticles[0]!.ageMs = fx.ageMs - 1e-12;
    activeParticles[1]!.ageMs = fx.ageMs + 1e-12;
    activeParticles[2]!.ageMs = fx.ageMs - 5e-5;
    activeParticles[3]!.ageMs = fx.ageMs + 5e-5;
    activeParticles[4]!.ageMs = fx.ageMs - 1e-12;
    activeParticles[5]!.ageMs = fx.ageMs + 1e-12;
    activeParticles[6]!.ageMs = fx.ageMs - 1e-9;
    activeParticles[7]!.ageMs = fx.ageMs + 1e-9;
    activeParticles[8]!.ageMs = fx.ageMs;
    const unrelatedBeatParticle = activeParticles[9]!;
    unrelatedBeatParticle.ageMs = fx.ageMs - 20;

    dir.setReducedStimulus(true);

    // Ring and all 9 epsilon-matched particles are synchronously clamped to -280ms
    expect(fx.ageMs).toBe(-280);
    for (let i = 0; i < 9; i++) {
      expect(
        activeParticles[i]!.ageMs,
        `paired defeat particle[${i}] with <= TIME_EPSILON_MS float drift must clamp to -280ms`,
      ).toBe(-280);
    }
    // Control particle from a different beat (-20ms drift) stays untouched
    expect(unrelatedBeatParticle.ageMs).toBe(-540);
  });

  it('[R41-2] enforces scale safety (0.01..2.0) and calm-mode zero-leak parity on allyBack[1] & foeFront Boss HUD corridors', () => {
    // 1. Scale sweep on allyBack[1] (including boss edge flag) & foeFront Boss
    const scaleCases = [
      { name: 'allyBack[1] normal', pos: BATTLE_STAGE_SLOTS.allyBackSlots[1], isBoss: false },
      { name: 'allyBack[1] boss-flag', pos: BATTLE_STAGE_SLOTS.allyBackSlots[1], isBoss: true },
      { name: 'foeFront boss', pos: BATTLE_STAGE_SLOTS.foeFront, isBoss: true },
    ] as const;

    for (const sc of scaleCases) {
      for (const testScale of [0.01, 0.1, 0.72, 0.74, 1.0, 1.24, 2.0] as const) {
        const dir = new BattleVfxDirector({ maxParticles: 0 });
        dir.triggerUnitDefeat('r41_scale', sc.pos, 0, { element: 'fire', isBoss: sc.isBoss });
        const fx = getInternals(dir).stageEffects.find((e) => e.kind === 'defeat_ring')!;
        fx.scale = testScale;
        fx.ageMs = 0.8 * fx.durationMs;

        const rec = createHudAuditRecorder();
        dir.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
        expect(rec.nonFiniteCalls).toEqual([]);
        expect(rec.saveDepth()).toBe(0);
        expect(rec.fills.length).toBe(0);

        const section5d = findSection5dSubpaths(rec);
        const diamonds = findSection5dDiamonds(rec);
        expect(diamonds.length).toBe(8);
        for (const d of diamonds) {
          expect(polygonSignedArea(d.points), `${sc.name} scale=${testScale}: convex diamond`).toBeGreaterThan(0);
        }

        for (const sp of section5d) {
          const inkBox = computeStrokedInkBounds(sp);
          if (sc.pos === BATTLE_STAGE_SLOTS.allyBackSlots[1]) {
            expect(
              rectsOverlap(inkBox, ALLY_BACK_0_GUARD_RECT),
              `${sc.name} scale=${testScale}: never enters allyBack[0] [2] guard rect`,
            ).toBe(false);
          } else {
            expect(
              inkBox.maxX,
              `${sc.name} scale=${testScale}: never enters foeBack[0] [J] pill x >= 892`,
            ).toBeLessThan(FOE_BACK_0_PILL_MIN_X);
          }
        }
      }
    }

    // 2. Calm-mode zero-leak parity (reducedMotion & reducedStimulus emit 0 5d subpaths)
    for (const mode of [
      { label: 'reducedMotion', opts: { reducedMotion: true, maxParticles: 0 } },
      { label: 'reducedStimulus', opts: { reducedMotion: false, reducedStimulus: true, maxParticles: 0 } },
    ] as const) {
      for (const pos of [BATTLE_STAGE_SLOTS.allyBackSlots[1], BATTLE_STAGE_SLOTS.foeFront] as const) {
        const calmDir = new BattleVfxDirector(mode.opts);
        calmDir.triggerUnitDefeat('r41_calm', pos, 0, { element: 'fire', isBoss: true });
        calmDir.update(0.16);
        const calmRec = createHudAuditRecorder();
        calmDir.draw(calmRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
        expect(calmRec.nonFiniteCalls).toEqual([]);
        expect(calmRec.saveDepth()).toBe(0);
        expect(calmRec.fills.length).toBe(0);
        expect(findSection5dSubpaths(calmRec).length, `${mode.label}: 0 5d subpaths`).toBe(0);
      }
    }
  });
});
