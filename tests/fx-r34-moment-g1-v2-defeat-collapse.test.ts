import { describe, expect, it } from 'vitest';
import { BATTLE_STAGE_SLOTS, VIEWPORT, type Point2D } from '../src/render/coords';
import { ELEMENT_COLORS, PALETTE, type ElementId } from '../src/render/palette';
import { BattleVfxDirector } from '../src/render/vfx';

interface RecordedEllipse {
  readonly worldX: number;
  readonly worldY: number;
  readonly worldRx: number;
  readonly worldRy: number;
}

interface RecordedSubpath {
  readonly points: readonly Point2D[];
  readonly closed: boolean;
  readonly style: string;
  readonly effectiveAlpha: number;
  readonly lineWidth: number;
  readonly lineCap: string;
  readonly lineJoin: string;
  readonly depth: number;
  readonly strokeIndex: number;
}

interface RecordedStrokeSegment {
  readonly x0: number;
  readonly y0: number;
  readonly x1: number;
  readonly y1: number;
  readonly style: string;
  readonly effectiveAlpha: number;
  readonly lineWidth: number;
  readonly depth: number;
}

interface RecordedPaint {
  readonly op: 'fill' | 'stroke' | 'fillRect' | 'strokeRect';
  readonly style: string;
  readonly effectiveAlpha: number;
  readonly lineWidth: number;
  readonly depth: number;
}

interface CollapseRecorder {
  readonly ctx: CanvasRenderingContext2D;
  readonly fills: string[];
  readonly strokes: number;
  readonly ellipses: RecordedEllipse[];
  readonly arcCalls: number;
  readonly curveCalls: number;
  readonly strokeSegments: RecordedStrokeSegment[];
  readonly subpaths: RecordedSubpath[];
  readonly pathVertices: Point2D[];
  readonly paints: RecordedPaint[];
  readonly nonFiniteCalls: string[];
  readonly saveDepth: () => number;
  readonly minSaveDepth: () => number;
}

interface DefeatEffectInternal {
  kind: string;
  x: number;
  y: number;
  ageMs: number;
  durationMs: number;
  scale: number;
  isBoss?: boolean;
  isBackRow?: boolean;
}

interface DirectorInternals {
  stageEffects: DefeatEffectInternal[];
}

const ALL_ELEMENTS: readonly ElementId[] = ['fire', 'water', 'metal', 'wood', 'earth'];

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

function isForbiddenWhiteOrIvory(style: string): boolean {
  const lower = style.toLowerCase().replace(/\s+/g, '');
  return (
    lower.includes('#fff6df') ||
    lower.includes('255,246,223') ||
    lower.includes('#ffffff') ||
    lower === '#fff' ||
    lower.includes('255,255,255')
  );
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

function createCollapseRecorder(options?: { readonly minimal?: boolean }): CollapseRecorder {
  const minimal = options?.minimal === true;
  const fills: string[] = [];
  let strokes = 0;
  let arcCalls = 0;
  let curveCalls = 0;
  const ellipses: RecordedEllipse[] = [];
  const strokeSegments: RecordedStrokeSegment[] = [];
  const subpaths: RecordedSubpath[] = [];
  const pathVertices: Point2D[] = [];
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
  }

  let cur: Snap = {
    mat: { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 },
    fillStyle: PALETTE.inkDeep,
    strokeStyle: PALETTE.inkDeep,
    globalAlpha: 1,
    lineWidth: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
  };
  const stack: Snap[] = [];
  let depth = 0;
  let minDepth = 0;
  let curPathPts: Point2D[] = [];
  let curSubpaths: Array<{ points: Point2D[]; closed: boolean }> = [];
  let activeSubpath: { points: Point2D[]; closed: boolean } | null = null;

  const toWorld = (x: number, y: number): Point2D => ({
    x: cur.mat.a * x + cur.mat.c * y + cur.mat.e,
    y: cur.mat.b * x + cur.mat.d * y + cur.mat.f,
  });

  const scaleMag = (): number => Math.hypot(cur.mat.a, cur.mat.b);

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
    font: '700 14px sans-serif',
    miterLimit: 10,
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
      curPathPts = [];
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
      curPathPts.push(wp);
      pathVertices.push(wp);
      activeSubpath = { points: [wp], closed: false };
      curSubpaths.push(activeSubpath);
    },
    lineTo(x: number, y: number) {
      checkNums('lineTo', x, y);
      const wp = toWorld(x, y);
      curPathPts.push(wp);
      pathVertices.push(wp);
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
      if (curPathPts.length === 2) {
        strokeSegments.push({
          x0: curPathPts[0]!.x,
          y0: curPathPts[0]!.y,
          x1: curPathPts[1]!.x,
          y1: curPathPts[1]!.y,
          style: cur.strokeStyle,
          effectiveAlpha: effAlpha,
          lineWidth: cur.lineWidth,
          depth,
        });
      }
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
      arcCalls += 1;
    },
    fillText() {},
    strokeText() {},
    measureText(text: string) {
      return { width: text.length * 10 };
    },
  };

  if (!minimal) {
    rawCtx.ellipse = (
      x: number,
      y: number,
      rx: number,
      ry: number,
      rot: number,
      s: number,
      e: number,
    ) => {
      checkNums('ellipse', x, y, rx, ry, rot, s, e);
      const wp = toWorld(x, y);
      const sm = scaleMag();
      ellipses.push({
        worldX: wp.x,
        worldY: wp.y,
        worldRx: Math.abs(rx) * sm,
        worldRy: Math.abs(ry) * sm,
      });
    };
    rawCtx.setLineDash = (segs: number[]) => {
      checkNums('setLineDash', ...segs);
    };
    rawCtx.quadraticCurveTo = (cx: number, cy: number, x: number, y: number) => {
      checkNums('quadraticCurveTo', cx, cy, x, y);
      curveCalls += 1;
      const wp = toWorld(x, y);
      curPathPts.push(wp);
      pathVertices.push(wp);
      if (activeSubpath) activeSubpath.points.push(wp);
    };
    rawCtx.bezierCurveTo = (
      c1x: number,
      c1y: number,
      c2x: number,
      c2y: number,
      x: number,
      y: number,
    ) => {
      checkNums('bezierCurveTo', c1x, c1y, c2x, c2y, x, y);
      curveCalls += 1;
      const wp = toWorld(x, y);
      curPathPts.push(wp);
      pathVertices.push(wp);
      if (activeSubpath) activeSubpath.points.push(wp);
    };
    rawCtx.createRadialGradient = (
      x0: number,
      y0: number,
      r0: number,
      x1: number,
      y1: number,
      r1: number,
    ) => {
      checkNums('createRadialGradient', x0, y0, r0, x1, y1, r1);
      return { addColorStop() {} };
    };
    rawCtx.createLinearGradient = (x0: number, y0: number, x1: number, y1: number) => {
      checkNums('createLinearGradient', x0, y0, x1, y1);
      return { addColorStop() {} };
    };
  }

  return {
    ctx: rawCtx as unknown as CanvasRenderingContext2D,
    fills,
    get strokes() {
      return strokes;
    },
    ellipses,
    get arcCalls() {
      return arcCalls;
    },
    get curveCalls() {
      return curveCalls;
    },
    strokeSegments,
    subpaths,
    pathVertices,
    paints,
    nonFiniteCalls,
    saveDepth: () => depth,
    minSaveDepth: () => minDepth,
  };
}

function assertCleanRecorder(rec: CollapseRecorder, label: string): void {
  expect(rec.nonFiniteCalls, `${label}: zero non-finite canvas calls`).toEqual([]);
  expect(rec.saveDepth(), `${label}: balanced save/restore`).toBe(0);
  expect(rec.minSaveDepth(), `${label}: no restore underflow`).toBeGreaterThanOrEqual(0);
  expect(
    rec.paints.filter((p) => isForbiddenWhiteOrIvory(p.style)).length,
    `${label}: zero #FFF6DF or #FFFFFF paints`,
  ).toBe(0);
}

/**
 * Finds section 5d tilted soul-cleave X-slash segments:
 * depth === 2, 2-point straight blades with butt cap, tilted ~±20 deg (slope in [0.31, 0.42]),
 * centered horizontally around anchor.x and vertically around torso centerY.
 */
function findLateCleaveBlades(rec: CollapseRecorder, anchor: Point2D, backRow: boolean): RecordedSubpath[] {
  const centerY = anchor.y + (backRow ? -6 : -10);
  return rec.subpaths.filter((sp) => {
    if (sp.depth !== 2 || sp.closed || sp.points.length !== 2 || sp.lineCap !== 'butt') {
      return false;
    }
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

/**
 * Finds section 5d closed 4-vertex faceted diamond-snap shatter chevrons:
 * depth === 2, closed === true, exact 4 genuine vertices (no duplicated 5th vertex), butt/miter.
 */
function findLateDiamondChevrons(rec: CollapseRecorder): RecordedSubpath[] {
  return rec.subpaths.filter(
    (sp) =>
      sp.depth === 2 &&
      sp.closed &&
      sp.points.length === 4 &&
      sp.lineCap === 'butt' &&
      sp.lineJoin === 'miter',
  );
}

/**
 * Same filter as fx-r26 to confirm 5c fissures stay cleanly dissolved past t > 0.78.
 */
function findSection5cFissures(rec: CollapseRecorder, anchor: Point2D): RecordedSubpath[] {
  return rec.subpaths.filter((sp) => {
    if (sp.depth !== 2 || sp.points.length !== 4) return false;
    const ys = sp.points.map((p) => p.y);
    const xs = sp.points.map((p) => p.x);
    const spanX = Math.max(...xs) - Math.min(...xs);
    return spanX >= 20 && Math.min(...ys) <= anchor.y + 15 && Math.max(...ys) >= anchor.y - 35;
  });
}

function findSection5cBrackets(rec: CollapseRecorder, anchor: Point2D): RecordedSubpath[] {
  return rec.subpaths.filter((sp) => {
    if (sp.depth !== 2 || sp.points.length !== 3) return false;
    const ys = sp.points.map((p) => p.y);
    return Math.min(...ys) >= anchor.y - 70 && Math.max(...ys) <= anchor.y + 55;
  });
}

/**
 * Finds Section 6 vertical ascending spirit light-columns (both batched ink backing & bright columns):
 * depth === 2, 2-point strictly vertical segments with height > 15px.
 */
function findVerticalColumns(rec: CollapseRecorder): RecordedSubpath[] {
  return rec.subpaths.filter((sp) => {
    if (sp.depth !== 2 || sp.closed || sp.points.length !== 2) return false;
    const p0 = sp.points[0]!;
    const p1 = sp.points[1]!;
    return Math.abs(p0.x - p1.x) < 0.01 && Math.abs(p1.y - p0.y) > 15;
  });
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

describe('Moment G Part 1 v5 — Silhouette-Breaking Foreground Soul-Snap Collapse Cleave (drawDefeatRing 5d)', () => {
  it('emits foreground ±20° soul-cleave X-slash and 4 closed 4-vertex outward-peeling diamond-snap chevrons strictly AFTER vertical columns & BEFORE rising motes at early dt=0.09s (t=0.205) AND late dt=0.36s/0.40s across normal, elemental, back-row, and boss KOs', () => {
    const scenarios: ReadonlyArray<{
      readonly name: string;
      readonly pos: Point2D;
      readonly element?: ElementId;
      readonly isBoss?: boolean;
      readonly backRow: boolean;
    }> = [
      { name: 'front untyped', pos: BATTLE_STAGE_SLOTS.foeFront, backRow: false },
      ...ALL_ELEMENTS.map((element) => ({
        name: `front ${element}`,
        pos: BATTLE_STAGE_SLOTS.foeFront,
        element,
        backRow: false,
      })),
      { name: 'foeBack[1] fire', pos: BATTLE_STAGE_SLOTS.foeBackSlots[1], element: 'fire', backRow: true },
      { name: 'allyBack[0] untyped', pos: BATTLE_STAGE_SLOTS.allyBackSlots[0], backRow: true },
      { name: 'front boss fire', pos: BATTLE_STAGE_SLOTS.foeFront, element: 'fire', isBoss: true, backRow: false },
      { name: 'foeBack[1] boss water', pos: BATTLE_STAGE_SLOTS.foeBackSlots[1], element: 'water', isBoss: true, backRow: true },
    ];

    for (const sc of scenarios) {
      const expectedPrimary = sc.element ? ELEMENT_COLORS[sc.element] : PALETTE.jadeBright;

      for (const dtSec of [0.09, 0.36, 0.4] as const) {
        const dir = new BattleVfxDirector({ maxParticles: 0 });
        dir.triggerUnitDefeat('ko_late', sc.pos, 0, {
          ...(sc.element ? { element: sc.element } : {}),
          ...(sc.isBoss ? { isBoss: true } : {}),
        });
        dir.update(dtSec);

        const rec = createCollapseRecorder();
        dir.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
        assertCleanRecorder(rec, `${sc.name} dt=${dtSec}`);

        // Pure stroke-only, zero fills, exact ring ellipses only
        expect(rec.fills.length, `${sc.name} dt=${dtSec}: 0 ctx.fill()`).toBe(0);
        expect(rec.ellipses.length, `${sc.name} dt=${dtSec}: exact ring ellipses only`).toBe(
          sc.isBoss ? 4 : 2,
        );

        // Late-window checks past t > 0.65 / t > 0.78: 0 curves, 0 arcs, 5c cleanly dissolved
        if (dtSec >= 0.36) {
          expect(rec.curveCalls, `${sc.name} dt=${dtSec}: 0 curve calls past t > 0.65`).toBe(0);
          expect(rec.arcCalls, `${sc.name} dt=${dtSec}: 0 arc calls past t > 0.65`).toBe(0);
          expect(findSection5cFissures(rec, sc.pos).length, `${sc.name} dt=${dtSec}: 0 5c fissures`).toBe(0);
          expect(findSection5cBrackets(rec, sc.pos).length, `${sc.name} dt=${dtSec}: 0 5c brackets`).toBe(0);
        }

        // A. Bold ±20° 4-layer foreground soul-cleave X-slash
        const blades = findLateCleaveBlades(rec, sc.pos, sc.backRow);
        const inkBlades = blades.filter((sp) => isColorTokenMatch(sp.style, PALETTE.inkDeep));
        const primaryBlades = blades.filter((sp) => isColorTokenMatch(sp.style, expectedPrimary));
        const amberBlades = blades.filter((sp) => isColorTokenMatch(sp.style, PALETTE.amberBright));
        const razorBlades = blades.filter((sp) => isColorTokenMatch(sp.style, PALETTE.textPrimary));
        const coralBlades = blades.filter((sp) => isColorTokenMatch(sp.style, PALETTE.dangerCoral));

        expect(inkBlades.length, `${sc.name} dt=${dtSec}: ink-backed X-slash blades`).toBe(
          sc.isBoss ? 4 : 2,
        );
        expect(primaryBlades.length, `${sc.name} dt=${dtSec}: 2 primary-colored X-slash blades`).toBe(2);
        expect(amberBlades.length, `${sc.name} dt=${dtSec}: 2 amberBright inner edge blades`).toBe(2);
        expect(razorBlades.length, `${sc.name} dt=${dtSec}: 2 textPrimary specular razor core blades`).toBe(2);
        expect(
          coralBlades.length,
          `${sc.name} dt=${dtSec}: boss-only parallel dangerCoral cleave echoes`,
        ).toBe(sc.isBoss ? 2 : 0);

        // Foreground visibility strength at early dt=0.09s and late dt=0.36s
        if (dtSec === 0.09) {
          expect(
            Math.max(...primaryBlades.map((b) => b.effectiveAlpha)),
            `${sc.name} dt=0.09s: foreground cleave crisp in early live KO frame`,
          ).toBeGreaterThan(0.85);
        } else if (dtSec === 0.36) {
          expect(
            Math.max(...primaryBlades.map((b) => b.effectiveAlpha)),
            `${sc.name} dt=0.36s: foreground cleave crisp in late KO frame`,
          ).toBeGreaterThan(0.18);
        }

        // Verify both positive and negative ~20° tilts are present and strictly non-vertical
        let hasPosTilt = false;
        let hasNegTilt = false;
        for (const b of primaryBlades) {
          const p0 = b.points[0]!;
          const p1 = b.points[1]!;
          const dx = p1.x - p0.x;
          const dy = p1.y - p0.y;
          expect(Math.abs(dx), `${sc.name} blade strictly non-vertical`).toBeGreaterThan(10);
          const deg = (Math.atan2(Math.abs(dy), Math.abs(dx)) * 180) / Math.PI;
          expect(Math.abs(deg - 20), `${sc.name} blade angle ~20°`).toBeLessThan(0.5);
          if (dx * dy > 0) hasPosTilt = true;
          else hasNegTilt = true;
        }
        expect(hasPosTilt && hasNegTilt, `${sc.name} dt=${dtSec}: both +20° and -20° slash arms`).toBe(
          true,
        );

        // B. 4 outward-peeling 2-layer faceted closed 4-vertex diamond-snap shatter chevrons
        const diamonds = findLateDiamondChevrons(rec);
        const inkDiamonds = diamonds.filter((sp) => isColorTokenMatch(sp.style, PALETTE.inkDeep));
        const primaryDiamonds = diamonds.filter((sp) => isColorTokenMatch(sp.style, expectedPrimary));
        expect(diamonds.length, `${sc.name} dt=${dtSec}: exact 8 closed diamond subpaths (2 layers)`).toBe(8);
        expect(inkDiamonds.length, `${sc.name} dt=${dtSec}: 4 ink-backed closed diamonds`).toBe(4);
        expect(primaryDiamonds.length, `${sc.name} dt=${dtSec}: 4 primary-colored closed diamonds`).toBe(4);

        // Batched into 1 ink stroke + 1 color stroke across all 4 diamonds
        expect(new Set(inkDiamonds.map((d) => d.strokeIndex)).size).toBe(1);
        expect(new Set(primaryDiamonds.map((d) => d.strokeIndex)).size).toBe(1);

        // Every diamond has 4 genuine vertices (no duplicate 5th), positive convex area, non-vertical edges
        for (const d of primaryDiamonds) {
          expect(d.points.length).toBe(4);
          expect(d.closed).toBe(true);
          expect(polygonSignedArea(d.points), `${sc.name} diamond strictly convex`).toBeGreaterThan(1);
          for (let i = 0; i < 4; i++) {
            const a = d.points[i]!;
            const b = d.points[(i + 1) % 4]!;
            expect(Math.abs(a.x - b.x), `${sc.name} diamond edge non-vertical`).toBeGreaterThan(0.01);
          }
        }

        // Exact 5d stroke batch count: 6 normal (2 X-slash + 1 amber + 1 razor + 2 diamonds), 8 boss (+2 coral echoes)
        const section5dStrokeIndices = new Set([...blades, ...diamonds].map((sp) => sp.strokeIndex));
        expect(section5dStrokeIndices.size, `${sc.name} dt=${dtSec}: tight 5d stroke batch`).toBe(
          sc.isBoss ? 8 : 6,
        );

        // Z-order foreground lock: 5d paints strictly AFTER Section 6 vertical light-columns and BEFORE rising motes
        const verticalCols = findVerticalColumns(rec);
        expect(
          verticalCols.length,
          `${sc.name} dt=${dtSec}: exact ${sc.isBoss ? 14 : 10} vertical column subpaths (ink + bright)`,
        ).toBe(sc.isBoss ? 14 : 10);
        const lastVerticalColStrokeIndex = Math.max(...verticalCols.map((c) => c.strokeIndex));
        const firstMoteStrokeIndex = rec.strokes - 16;
        const min5dStrokeIndex = Math.min(...section5dStrokeIndices);
        const max5dStrokeIndex = Math.max(...section5dStrokeIndices);

        expect(
          min5dStrokeIndex,
          `${sc.name} dt=${dtSec}: 5d cleave/diamonds must paint strictly AFTER Section 6 vertical columns`,
        ).toBeGreaterThan(lastVerticalColStrokeIndex);
        expect(
          max5dStrokeIndex,
          `${sc.name} dt=${dtSec}: 5d cleave/diamonds must paint strictly BEFORE Section 6 rising motes`,
        ).toBeLessThan(firstMoteStrokeIndex);

        const moteSubpaths = rec.subpaths.filter((sp) => sp.strokeIndex >= firstMoteStrokeIndex);
        expect(moteSubpaths.length, `${sc.name} dt=${dtSec}: final 16 strokes are rising motes (32 subpaths)`).toBe(32);
        for (const ms of moteSubpaths) {
          expect(ms.lineCap, `${sc.name} dt=${dtSec}: rising motes keep round lineCap after 5d`).toBe('round');
        }
      }

      // Outward peeling progression: diamond centroid radial distance strictly grows across dt=0.09s -> dt=0.19s -> dt=0.36s
      const peelDir = new BattleVfxDirector({ maxParticles: 0 });
      peelDir.triggerUnitDefeat('ko_peel', sc.pos, 0, {
        ...(sc.element ? { element: sc.element } : {}),
        ...(sc.isBoss ? { isBoss: true } : {}),
      });
      peelDir.update(0.09);
      const early09PeelRec = createCollapseRecorder();
      peelDir.draw(early09PeelRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');

      peelDir.update(0.1); // 0.19s total
      const earlyPeelRec = createCollapseRecorder();
      peelDir.draw(earlyPeelRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');

      peelDir.update(0.17); // 0.36s total
      const latePeelRec = createCollapseRecorder();
      peelDir.draw(latePeelRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');

      const centerY = sc.pos.y + (sc.backRow ? -6 : -10);
      const meanDiamondRadius = (r: CollapseRecorder): number => {
        const ds = findLateDiamondChevrons(r).filter((sp) =>
          isColorTokenMatch(sp.style, expectedPrimary),
        );
        expect(ds.length).toBe(4);
        const total = ds.reduce((acc, d) => {
          const cx = d.points.reduce((s, p) => s + p.x, 0) / 4;
          const cy = d.points.reduce((s, p) => s + p.y, 0) / 4;
          return acc + Math.hypot(cx - sc.pos.x, cy - centerY);
        }, 0);
        return total / ds.length;
      };
      expect(
        meanDiamondRadius(earlyPeelRec),
        `${sc.name}: 4 diamond-snap chevrons peel outward from dt=0.09s -> dt=0.19s`,
      ).toBeGreaterThan(meanDiamondRadius(early09PeelRec) + 2);
      expect(
        meanDiamondRadius(latePeelRec),
        `${sc.name}: 4 diamond-snap chevrons must peel outward over time`,
      ).toBeGreaterThan(meanDiamondRadius(earlyPeelRec) + 4);
    }
  });

  it('maintains 16ms timeline continuity across t=0..0.96 (ms=0..428) with immediate hitstop-frame onset (>= 0.62 at t=0), tight onset continuity (maxFrameDelta < 0.20, maxPostOnsetDelta < 0.12), and zero tail step cliff around t=0.945..0.95', () => {
    const pos = BATTLE_STAGE_SLOTS.foeFront;

    const sample5dAlpha = (ageMs: number): number => {
      const dir = new BattleVfxDirector({ maxParticles: 0 });
      dir.triggerUnitDefeat('ko_cont', pos, 0, { element: 'fire', isBoss: true });
      const fx = getInternals(dir).stageEffects.find((e) => e.kind === 'defeat_ring')!;
      fx.ageMs = ageMs;
      const rec = createCollapseRecorder();
      dir.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      assertCleanRecorder(rec, `ageMs=${ageMs.toFixed(1)}`);
      const blades = findLateCleaveBlades(rec, pos, false).filter((sp) =>
        isColorTokenMatch(sp.style, ELEMENT_COLORS.fire),
      );
      if (blades.length === 0) return 0;
      return Math.max(...blades.map((b) => b.effectiveAlpha));
    };

    // 16ms-step sweep from t=0 (0ms) through t=0.97 (428ms)
    const samples: Array<{ t: number; alpha: number }> = [];
    for (let ms = 0; ms <= 428; ms += 16) {
      samples.push({ t: ms / 440, alpha: sample5dAlpha(ms) });
    }

    // Immediate bold onset at t=0 with smooth monotonic ramp, strictly inactive at/past t=0.945
    const a0 = sample5dAlpha(0);
    const a01 = sample5dAlpha(0.01 * 440);
    const a02 = sample5dAlpha(0.02 * 440);
    expect(a0, 't=0 hitstop freeze frame must immediately render >= 0.62').toBeGreaterThanOrEqual(0.62);
    expect(a01, 't=0.01 ramps smoothly upward from t=0').toBeGreaterThan(a0);
    expect(a02, 't=0.02 ramps smoothly upward from t=0.01').toBeGreaterThan(a01);
    expect(sample5dAlpha(0.945 * 440)).toBe(0);
    expect(sample5dAlpha(0.955 * 440)).toBe(0);

    // Crisp early onset by t=0.07 & t=0.10, strong peak, and active at 360ms & 400ms
    const peakAlpha = Math.max(...samples.map((s) => s.alpha));
    expect(peakAlpha).toBeGreaterThan(0.85);
    expect(sample5dAlpha(0.07 * 440)).toBeGreaterThan(0.78);
    expect(sample5dAlpha(0.1 * 440)).toBeGreaterThan(0.85);
    expect(sample5dAlpha(90)).toBeGreaterThan(0.85);
    expect(sample5dAlpha(360)).toBeGreaterThan(0.18);
    expect(sample5dAlpha(400)).toBeGreaterThan(0.02);

    // Tightly bounded frame-to-frame deltas (zero 0 -> 0.85 onset jump; smooth easeOutCubic ramp & decay)
    let maxFrameDelta = 0;
    let maxPostOnsetDelta = 0;
    let maxTailDelta = 0;
    for (let i = 1; i < samples.length; i++) {
      const prev = samples[i - 1]!;
      const cur = samples[i]!;
      const delta = Math.abs(cur.alpha - prev.alpha);
      if (delta > maxFrameDelta) maxFrameDelta = delta;
      if (cur.t >= 0.1 && delta > maxPostOnsetDelta) maxPostOnsetDelta = delta;
      if (cur.t >= 0.72 && delta > maxTailDelta) maxTailDelta = delta;
    }
    expect(maxFrameDelta, '16ms onset delta stays tightly bounded (< 0.20, zero dead-frame jump)').toBeLessThan(0.2);
    expect(maxPostOnsetDelta, '16ms post-onset alpha delta stays smooth (< 0.12)').toBeLessThan(0.12);
    expect(maxTailDelta, '16ms tail alpha delta must stay smooth').toBeLessThan(0.12);

    // Fine 2ms sweep across t=0.90..0.96 confirming zero tail step cliff around t=0.945..0.94626
    let prevFine = sample5dAlpha(396);
    let maxFineTailStep = 0;
    for (let ms = 398; ms <= 424; ms += 2) {
      const curFine = sample5dAlpha(ms);
      const step = Math.abs(curFine - prevFine);
      if (step > maxFineTailStep) maxFineTailStep = step;
      prevFine = curFine;
    }
    expect(maxFineTailStep, '2ms tail step across t=0.90..0.96 must have zero step cliff').toBeLessThan(
      0.02,
    );
  });

  it('respects mid-window anti-clutter stroke budget at t=0.58 with tightly batched 5d strokes', () => {
    const pos = BATTLE_STAGE_SLOTS.foeFront;

    const normDir = new BattleVfxDirector({ maxParticles: 0 });
    normDir.triggerUnitDefeat('ko_norm_mid', pos, 0, { element: 'fire' });
    normDir.update(0.58 * 0.44);
    const normRec = createCollapseRecorder();
    normDir.draw(normRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    assertCleanRecorder(normRec, 'normal t=0.58');

    const bossDir = new BattleVfxDirector({ maxParticles: 0 });
    bossDir.triggerUnitDefeat('ko_boss_mid', pos, 0, { element: 'fire', isBoss: true });
    bossDir.update(0.58 * 0.44);
    const bossRec = createCollapseRecorder();
    bossDir.draw(bossRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    assertCleanRecorder(bossRec, 'boss t=0.58');

    const norm5dIdx = [
      ...findLateCleaveBlades(normRec, pos, false),
      ...findLateDiamondChevrons(normRec),
    ].map((sp) => sp.strokeIndex);
    const boss5dIdx = [
      ...findLateCleaveBlades(bossRec, pos, false),
      ...findLateDiamondChevrons(bossRec),
    ].map((sp) => sp.strokeIndex);
    const norm5dStrokes = new Set(norm5dIdx).size;
    const boss5dStrokes = new Set(boss5dIdx).size;

    expect(norm5dStrokes, 'normal 5d tightly batched to 6 strokes').toBe(6);
    expect(boss5dStrokes, 'boss 5d tightly batched to 8 strokes').toBe(8);

    // Foreground Z-order lock at t=0.58: 5d paints strictly AFTER vertical columns and BEFORE rising motes
    const normLastCol = Math.max(...findVerticalColumns(normRec).map((c) => c.strokeIndex));
    const bossLastCol = Math.max(...findVerticalColumns(bossRec).map((c) => c.strokeIndex));
    expect(Math.min(...norm5dIdx), 'normal t=0.58: 5d paints after vertical columns').toBeGreaterThan(normLastCol);
    expect(Math.max(...norm5dIdx), 'normal t=0.58: 5d paints before rising motes').toBeLessThan(normRec.strokes - 16);
    expect(Math.min(...boss5dIdx), 'boss t=0.58: 5d paints after vertical columns').toBeGreaterThan(bossLastCol);
    expect(Math.max(...boss5dIdx), 'boss t=0.58: 5d paints before rising motes').toBeLessThan(bossRec.strokes - 16);

    // Excluding the 16 individually stroked rising motes (locked by fx-r26/fx-moments), boss strokes <= 52
    // and total boss strokes including all 16 rising motes + 16 cleave streaks + 7 cols <= 68
    expect(bossRec.strokes - 16, 'boss non-mote strokes at t=0.58 stay <= 52').toBeLessThanOrEqual(52);
    expect(bossRec.strokes, 'boss total strokes at t=0.58 stay <= 68').toBeLessThanOrEqual(68);
  });

  it('enforces scale safety (0.01, 0.1, 1.0, 2.0), HUD/viewport bounds, exact 7 front-boss columns, degenerate input guards, and minimal Canvas2D mock safety', () => {
    // 1. Scale sweep including tiny scale=0.01 (no hard pixel floor exceeding outerRx or inverting diamonds)
    const scaleCases = [
      { pos: BATTLE_STAGE_SLOTS.foeFront, backRow: false, isBoss: false, minY: 230, maxY: 382 },
      { pos: BATTLE_STAGE_SLOTS.foeFront, backRow: false, isBoss: true, minY: 230, maxY: 382 },
      { pos: BATTLE_STAGE_SLOTS.foeBackSlots[1], backRow: true, isBoss: true, minY: 288, maxY: 384 },
      { pos: BATTLE_STAGE_SLOTS.allyBackSlots[0], backRow: true, isBoss: false, minY: 60, maxY: 384 },
    ] as const;

    for (const sc of scaleCases) {
      for (const testScale of [0.01, 0.1, 1.0, 2.0] as const) {
        const dir = new BattleVfxDirector({ maxParticles: 0 });
        dir.triggerUnitDefeat('ko_scale', sc.pos, 0, { element: 'metal', isBoss: sc.isBoss });
        const fx = getInternals(dir).stageEffects.find((e) => e.kind === 'defeat_ring')!;
        fx.scale = testScale;
        fx.ageMs = 360; // t = 0.818

        const rec = createCollapseRecorder();
        dir.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
        assertCleanRecorder(rec, `scale=${testScale} backRow=${String(sc.backRow)}`);
        expect(rec.fills.length).toBe(0);

        const outerRx = rec.ellipses[0]!.worldRx;
        const staticReachX = sc.backRow ? (sc.isBoss ? 78 : 72) : sc.isBoss ? 116 : 104;
        const maxReachX = testScale < 0.5 ? Math.min(outerRx, staticReachX) : staticReachX;

        const blades = findLateCleaveBlades(rec, sc.pos, sc.backRow);
        const diamonds = findLateDiamondChevrons(rec);
        expect(blades.length, `scale=${testScale}: blades rendered`).toBeGreaterThanOrEqual(8);
        expect(diamonds.length, `scale=${testScale}: 4*2 diamonds rendered`).toBe(8);

        for (const sp of [...blades, ...diamonds]) {
          for (const pt of sp.points) {
            expect(
              Math.abs(pt.x - sc.pos.x),
              `scale=${testScale}: 5d X strictly <= maxReachX (${maxReachX.toFixed(3)})`,
            ).toBeLessThanOrEqual(maxReachX + 0.001);
            expect(pt.x).toBeGreaterThanOrEqual(VIEWPORT.safePadding);
            expect(pt.x).toBeLessThanOrEqual(VIEWPORT.width - VIEWPORT.safePadding);
            expect(pt.y, `scale=${testScale}: Y > ${sc.minY}`).toBeGreaterThanOrEqual(sc.minY);
            expect(pt.y, `scale=${testScale}: Y < ${sc.maxY}`).toBeLessThanOrEqual(sc.maxY);
          }
        }

        // Even at tiny scale=0.01, diamonds stay strictly convex (non-inverted)
        for (const d of diamonds) {
          expect(polygonSignedArea(d.points), `scale=${testScale}: non-inverted diamond`).toBeGreaterThan(0);
        }
      }
    }

    // 2. Exact 7 vertical ascension columns on front boss at dt=0.40s (no vertical segments leaked by 5d)
    const bossColDir = new BattleVfxDirector({ maxParticles: 0 });
    bossColDir.triggerUnitDefeat('foe_boss_cols', BATTLE_STAGE_SLOTS.foeFront, 0, {
      element: 'fire',
      isBoss: true,
    });
    bossColDir.update(0.4);
    const bossColRec = createCollapseRecorder();
    bossColDir.draw(bossColRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    assertCleanRecorder(bossColRec, 'front boss dt=0.40s cols');
    const verticalCols = bossColRec.strokeSegments.filter(
      (seg) => Math.abs(seg.x0 - seg.x1) < 0.01 && Math.abs(seg.y1 - seg.y0) > 15,
    );
    expect(verticalCols.length, 'front boss vertical column count stays strictly 7').toBe(7);

    // 3. Degenerate effect fields (NaN / Infinity / <= 0) safely no-op without throwing
    const badMutations: ReadonlyArray<(fx: DefeatEffectInternal) => void> = [
      (fx) => {
        fx.scale = 0;
      },
      (fx) => {
        fx.scale = -1;
      },
      (fx) => {
        fx.scale = Number.NaN;
      },
      (fx) => {
        fx.x = Number.NaN;
      },
      (fx) => {
        fx.y = Number.POSITIVE_INFINITY;
      },
      (fx) => {
        fx.durationMs = 0;
      },
      (fx) => {
        fx.ageMs = Number.NaN;
      },
    ];
    for (const mutate of badMutations) {
      const dir = new BattleVfxDirector({ maxParticles: 0 });
      dir.triggerUnitDefeat('ko_bad', BATTLE_STAGE_SLOTS.foeFront, 0, { isBoss: true });
      const fx = getInternals(dir).stageEffects.find((e) => e.kind === 'defeat_ring')!;
      fx.ageMs = 360;
      mutate(fx);
      const rec = createCollapseRecorder();
      expect(() => {
        dir.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      }).not.toThrow();
      assertCleanRecorder(rec, 'degenerate input');
      expect(rec.paints.length).toBe(0);
    }

    // 4. Minimal Canvas2D mock safety (arc available, ellipse/setLineDash/curves/gradients absent) at dt=0.09s, 0.36s, 0.40s
    for (const dtSec of [0.09, 0.36, 0.4] as const) {
      const minDir = new BattleVfxDirector({ maxParticles: 0 });
      minDir.triggerUnitDefeat('ko_min', BATTLE_STAGE_SLOTS.foeFront, 0, {
        element: 'fire',
        isBoss: true,
      });
      minDir.update(dtSec);
      const minRec = createCollapseRecorder({ minimal: true });
      expect(() => {
        minDir.draw(minRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      }).not.toThrow();
      assertCleanRecorder(minRec, `minimal dt=${dtSec}`);
      expect(minRec.fills.length).toBe(0);
      expect(minRec.arcCalls, `minimal dt=${dtSec}: traceEllipseSafe exercises arc fallback for 4 boss rings`).toBe(4);

      const minBlades = findLateCleaveBlades(minRec, BATTLE_STAGE_SLOTS.foeFront, false);
      const minDiamonds = findLateDiamondChevrons(minRec);
      expect(minBlades.length, `minimal dt=${dtSec}: exact 12 boss cleave blade subpaths`).toBe(12);
      expect(minDiamonds.length, `minimal dt=${dtSec}: exact 8 closed diamond subpaths`).toBe(8);
      expect(
        new Set([...minBlades, ...minDiamonds].map((sp) => sp.strokeIndex)).size,
        `minimal dt=${dtSec}: exact 8 boss 5d stroke batches`,
      ).toBe(8);
    }
  });

  it('preserves 100% bit-identical reducedMotion and reducedStimulus zero-leak parity plus clean full expiry', () => {
    const pos = BATTLE_STAGE_SLOTS.foeFront;

    // 1. reducedMotion: zero 5d blades/diamonds, static pathVertices across early & late windows, alpha <= 0.55
    const rmDir = new BattleVfxDirector({ reducedMotion: true });
    rmDir.triggerUnitDefeat('ko_rm', pos, 0, { element: 'fire', isBoss: true });
    expect(rmDir.getActiveParticleCount()).toBe(0);

    rmDir.update(0.1);
    const rmEarly = createCollapseRecorder();
    rmDir.draw(rmEarly.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    assertCleanRecorder(rmEarly, 'rm t=100ms');
    expect(findLateCleaveBlades(rmEarly, pos, false).length).toBe(0);
    expect(findLateDiamondChevrons(rmEarly).length).toBe(0);

    rmDir.update(0.26); // 360ms (t = 0.818)
    const rmLate = createCollapseRecorder();
    rmDir.draw(rmLate.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    assertCleanRecorder(rmLate, 'rm t=360ms');

    expect(findLateCleaveBlades(rmLate, pos, false).length).toBe(0);
    expect(findLateDiamondChevrons(rmLate).length).toBe(0);
    expect(rmLate.fills.length).toBe(0);
    expect(rmLate.pathVertices).toEqual(rmEarly.pathVertices);
    for (const p of rmLate.paints) {
      expect(p.effectiveAlpha).toBeLessThanOrEqual(0.551);
    }

    // 2. reducedStimulus: zero 5d blades/diamonds across early, mid & late windows, 0 fills, 0 sway on final 16 motes
    const rsDir = new BattleVfxDirector({
      reducedMotion: false,
      reducedStimulus: true,
      maxParticles: 0,
    });
    rsDir.triggerUnitDefeat('ko_rs', pos, 0, { element: 'fire', isBoss: true });

    rsDir.update(0.09); // t = 0.205
    const rsEarly = createCollapseRecorder();
    rsDir.draw(rsEarly.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    assertCleanRecorder(rsEarly, 'rs t=90ms');
    expect(findLateCleaveBlades(rsEarly, pos, false).length).toBe(0);
    expect(findLateDiamondChevrons(rsEarly).length).toBe(0);
    expect(rsEarly.fills.length).toBe(0);

    rsDir.update(0.13); // 220ms (t = 0.50)
    const rsMid = createCollapseRecorder();
    rsDir.draw(rsMid.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    assertCleanRecorder(rsMid, 'rs t=220ms');
    expect(findLateCleaveBlades(rsMid, pos, false).length).toBe(0);
    expect(findLateDiamondChevrons(rsMid).length).toBe(0);
    expect(rsMid.fills.length).toBe(0);

    rsDir.update(0.14); // 360ms (t = 0.818)
    const rsLate = createCollapseRecorder();
    rsDir.draw(rsLate.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    assertCleanRecorder(rsLate, 'rs t=360ms');
    expect(findLateCleaveBlades(rsLate, pos, false).length).toBe(0);
    expect(findLateDiamondChevrons(rsLate).length).toBe(0);
    expect(rsLate.fills.length).toBe(0);

    const moteVertsMid = rsMid.pathVertices.slice(-16 * 4);
    const moteVertsLate = rsLate.pathVertices.slice(-16 * 4);
    const xsMid = Array.from({ length: 16 }, (_, idx) => Number(moteVertsMid[idx * 4]!.x.toFixed(3)));
    const xsLate = Array.from({ length: 16 }, (_, idx) => Number(moteVertsLate[idx * 4]!.x.toFixed(3)));
    expect(xsLate, 'reducedStimulus final 16 motes retain 0 horizontal sway').toEqual(xsMid);

    // 3. Full expiry to 0 active effects & 0 active particles
    const expDir = new BattleVfxDirector();
    expDir.triggerUnitDefeat('ko_exp', pos, 0, { element: 'fire', isBoss: true });
    expect(expDir.getActiveParticleCount()).toBe(10);
    expDir.update(0.95);
    expect(expDir.getActiveEffectCount()).toBe(0);
    expect(expDir.getActiveParticleCount()).toBe(0);
  });
});
