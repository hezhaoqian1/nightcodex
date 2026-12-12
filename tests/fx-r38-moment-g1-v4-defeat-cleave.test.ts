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

interface RecordedPaint {
  readonly op: 'fill' | 'stroke' | 'fillRect' | 'strokeRect';
  readonly style: string;
  readonly effectiveAlpha: number;
  readonly lineWidth: number;
  readonly depth: number;
}

interface CleaveRecorder {
  readonly ctx: CanvasRenderingContext2D;
  readonly fills: string[];
  readonly strokes: number;
  readonly ellipses: RecordedEllipse[];
  readonly arcCalls: number;
  readonly curveCalls: number;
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

function createCleaveRecorder(options?: { readonly minimal?: boolean }): CleaveRecorder {
  const minimal = options?.minimal === true;
  const fills: string[] = [];
  let strokes = 0;
  let arcCalls = 0;
  let curveCalls = 0;
  const ellipses: RecordedEllipse[] = [];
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
      pathVertices.push(wp);
      activeSubpath = { points: [wp], closed: false };
      curSubpaths.push(activeSubpath);
    },
    lineTo(x: number, y: number) {
      checkNums('lineTo', x, y);
      const wp = toWorld(x, y);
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
    subpaths,
    pathVertices,
    paints,
    nonFiniteCalls,
    saveDepth: () => depth,
    minSaveDepth: () => minDepth,
  };
}

function assertCleanRecorder(rec: CleaveRecorder, label: string): void {
  expect(rec.nonFiniteCalls, `${label}: zero non-finite canvas calls`).toEqual([]);
  expect(rec.saveDepth(), `${label}: balanced save/restore`).toBe(0);
  expect(rec.minSaveDepth(), `${label}: no restore underflow`).toBeGreaterThanOrEqual(0);
  expect(
    rec.paints.filter((p) => isForbiddenWhiteOrIvory(p.style)).length,
    `${label}: zero #FFF6DF or #FFFFFF paints`,
  ).toBe(0);
}

/**
 * Finds Moment G1 v5 section 5d ±20° foreground X-cleave blades:
 * depth === 2, 2-point straight blades with butt cap, slope ~ tan(20°) = 0.3640 in [0.31, 0.42],
 * centered horizontally around anchor.x and vertically around torso centerY.
 */
function findV4CleaveBlades(rec: CleaveRecorder, anchor: Point2D, backRow: boolean): RecordedSubpath[] {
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

function findV4DiamondChevrons(rec: CleaveRecorder): RecordedSubpath[] {
  return rec.subpaths.filter(
    (sp) =>
      sp.depth === 2 &&
      sp.closed &&
      sp.points.length === 4 &&
      sp.lineCap === 'butt' &&
      sp.lineJoin === 'miter',
  );
}

function findVerticalColumns(rec: CleaveRecorder): RecordedSubpath[] {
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

describe('Moment G1 v5 — Silhouette-Breaking ±20° Foreground Soul-Snap X-Cleave & Negative-Space Chevrons (drawDefeatRing 5d)', () => {
  it('reproduces live killing-blow hitstop freeze frame (t=0, ageMs=0) and renders immediate silhouette-breaking ±20° X-cleave (>= 0.75 alpha, cleaveHalfX >= 60px > ±43px back-row sprite, inkDeep >= 8px) + negative-space diamond chevrons (peelX >= 45px at t=0) with 0 fills, 0 calm leaks, and <= 52/68 Boss KO stroke budget across all 5 elements', () => {
    const pos = BATTLE_STAGE_SLOTS.foeBackSlots[1];

    // 1. Live gameplay hitstop freeze-frame reproduction:
    //    killing advantage hit (75ms hitstopCrit at delayMs=35ms) + triggerUnitDefeat(delayMs=35ms, freezeDuringHitstop=true)
    //    captured at dt=0.095s (inside hitstop => defeat_ring.ageMs === 0, t === 0.000).
    const liveDir = new BattleVfxDirector({ maxParticles: 0 });
    liveDir.trigger(
      {
        id: 'ko_live_hitstop_blow',
        kind: 'hit',
        sourceId: 'ally_front',
        targetId: 'foe_back_1',
        value: 99,
        effectiveness: 'advantage',
        label: '克制 -99',
      },
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: pos,
        element: 'fire',
        delayMs: 35,
      },
    );
    liveDir.triggerUnitDefeat('foe_back_1', pos, 35, { element: 'fire' });
    liveDir.update(0.095);

    const liveDefeatFx = getInternals(liveDir).stageEffects.find((e) => e.kind === 'defeat_ring')!;
    expect(liveDefeatFx, 'defeat_ring active on live hitstop freeze frame').toBeDefined();
    expect(liveDefeatFx.ageMs, 'hitstop holds defeat_ring frozen at exact ageMs=0 (t=0)').toBe(0);
    expect(liveDir.getHitstopRemainingMs(), 'hitstop still active at 95ms').toBeGreaterThan(0);

    const liveRec = createCleaveRecorder();
    liveDir.draw(liveRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    expect(liveRec.nonFiniteCalls, 'live hitstop freeze frame: zero non-finite canvas calls').toEqual([]);
    expect(liveRec.saveDepth(), 'live hitstop freeze frame: balanced save/restore').toBe(0);
    expect(liveRec.minSaveDepth(), 'live hitstop freeze frame: no restore underflow').toBeGreaterThanOrEqual(0);

    const livePrimaryBlades = findV4CleaveBlades(liveRec, pos, true).filter((sp) =>
      isColorTokenMatch(sp.style, ELEMENT_COLORS.fire),
    );
    const liveDiamonds = findV4DiamondChevrons(liveRec);
    expect(livePrimaryBlades.length, 'live hitstop frame must draw 2 primary ±20° X-cleave blades').toBe(2);
    expect(
      Math.max(...livePrimaryBlades.map((b) => b.effectiveAlpha)),
      'live hitstop frame X-cleave alpha >= 0.75',
    ).toBeGreaterThanOrEqual(0.75);
    expect(liveDiamonds.length, 'live hitstop frame must draw 4 two-layer diamond chevrons (8 subpaths)').toBe(8);

    // 2. Also verify ExploreScene immediate-hit formula (hit delayMs=0 => 75ms hitstop [0..75ms], defeat delayMs=35ms, dt=0.060s => ageMs=0)
    const immDir = new BattleVfxDirector({ maxParticles: 0 });
    immDir.trigger(
      {
        id: 'ko_live_imm_hit',
        kind: 'crit',
        sourceId: 'ally_front',
        targetId: 'foe_back_1',
        value: 120,
        effectiveness: 'neutral',
        label: '暴击 -120',
      },
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: pos,
        element: 'fire',
        delayMs: 0,
      },
    );
    immDir.triggerUnitDefeat('foe_back_1', pos, 35, { element: 'fire' });
    immDir.update(0.06);
    const immFx = getInternals(immDir).stageEffects.find((e) => e.kind === 'defeat_ring')!;
    expect(immFx.ageMs, 'ExploreScene delayMs=35ms defeat stays frozen at ageMs=0 during 75ms hitstop').toBe(0);
    expect(immDir.getHitstopRemainingMs()).toBeGreaterThan(0);
    const immRec = createCleaveRecorder();
    immDir.draw(immRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    expect(immRec.nonFiniteCalls).toEqual([]);
    expect(immRec.saveDepth()).toBe(0);
    expect(
      findV4CleaveBlades(immRec, pos, true).filter((sp) => isColorTokenMatch(sp.style, ELEMENT_COLORS.fire)).length,
      'ExploreScene 60ms hitstop frame draws 2 primary ±20° blades',
    ).toBe(2);
    expect(findV4DiamondChevrons(immRec).length, 'ExploreScene 60ms hitstop frame draws 8 diamond subpaths').toBe(8);

    // 3. Isolated defeat_ring at exact hitstop freeze frame (t=0, ageMs=0) on back-row (s=0.74 & live 16791 s=0.72):
    //    0 fills, alpha >= 0.75, silhouette-breaking cleaveHalfX >= 60px (> ±43px sprite), inkDeep >= 8px,
    //    negative-space diamonds anchored outside sprite (peelX >= 45px) right at t=0, exact Z-order
    for (const rowScale of [0.74, 0.72] as const) {
      const isoDir = new BattleVfxDirector({ maxParticles: 0 });
      isoDir.triggerUnitDefeat('ko_t0_iso', pos, 0, { element: 'fire' });
      const isoFx = getInternals(isoDir).stageEffects.find((e) => e.kind === 'defeat_ring')!;
      isoFx.scale = rowScale;
      isoFx.ageMs = 0;

      const isoRec = createCleaveRecorder();
      isoDir.draw(isoRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      assertCleanRecorder(isoRec, `t=0 isolated s=${rowScale}`);
      expect(isoRec.fills.length, `t=0 s=${rowScale}: 0 fills`).toBe(0);

      const blades = findV4CleaveBlades(isoRec, pos, true);
      const inkBlades = blades.filter((sp) => isColorTokenMatch(sp.style, PALETTE.inkDeep));
      const primary = blades.filter((sp) => isColorTokenMatch(sp.style, ELEMENT_COLORS.fire));
      const diamonds = findV4DiamondChevrons(isoRec);
      const priDiamonds = diamonds.filter((sp) => isColorTokenMatch(sp.style, ELEMENT_COLORS.fire));
      expect(primary.length, `t=0 s=${rowScale}: 2 primary ±20° blades`).toBe(2);
      expect(Math.max(...primary.map((b) => b.effectiveAlpha)), `t=0 s=${rowScale}: alpha >= 0.75`).toBeGreaterThanOrEqual(0.75);
      expect(Math.max(...inkBlades.map((b) => b.lineWidth)), `t=0 s=${rowScale}: bold inkDeep cutout >= 8.0px`).toBeGreaterThanOrEqual(8.0);
      expect(diamonds.length, `t=0 s=${rowScale}: 8 diamond subpaths (4 x 2 layers)`).toBe(8);

      const cleaveHalfX = Math.max(...primary.map((sp) => Math.abs(sp.points[1]!.x - sp.points[0]!.x) * 0.5));
      const shearHalfX = Math.min(...primary.map((sp) => Math.abs(sp.points[1]!.x - sp.points[0]!.x) * 0.5));
      const verticalCols = findVerticalColumns(isoRec);
      const maxColX = Math.max(...verticalCols.map((c) => Math.abs(c.points[0]!.x - pos.x)));
      expect(
        cleaveHalfX,
        `t=0 s=${rowScale}: cleaveHalfX (${cleaveHalfX.toFixed(2)}) must break >= 17px outside ±43px back-row sprite`,
      ).toBeGreaterThanOrEqual(60);
      expect(
        shearHalfX,
        `t=0 s=${rowScale}: counter-shear (${shearHalfX.toFixed(2)}) must also extend >= 9px outside ±43px back-row sprite`,
      ).toBeGreaterThanOrEqual(52);
      expect(
        cleaveHalfX - maxColX,
        `t=0 s=${rowScale}: cleaveHalfX (${cleaveHalfX.toFixed(2)}) breaks >= 35px past back-row columns (${maxColX.toFixed(2)})`,
      ).toBeGreaterThanOrEqual(35);

      // Negative-space diamond chevrons start strictly OUTSIDE the ±43px back-row sprite right at t=0
      const minT0PeelX = Math.min(
        ...priDiamonds.map((d) => Math.abs(d.points.reduce((acc, p) => acc + p.x, 0) / 4 - pos.x)),
      );
      expect(
        minT0PeelX,
        `t=0 s=${rowScale}: diamond peelX (${minT0PeelX.toFixed(2)}) starts strictly outside ±43px sprite (>= 45px)`,
      ).toBeGreaterThanOrEqual(45);

      const idx5d = new Set([...blades, ...diamonds].map((sp) => sp.strokeIndex));
      expect(idx5d.size, `t=0 s=${rowScale}: 6 batched 5d strokes`).toBe(6);
      expect(Math.min(...idx5d)).toBeGreaterThan(Math.max(...verticalCols.map((c) => c.strokeIndex)));
      expect(Math.max(...idx5d)).toBeLessThan(isoRec.strokes - 16);
    }

    // 4. Calm-mode zero-leak at t=0 (reducedMotion & reducedStimulus emit 0 blades, 0 diamonds, 0 fills)
    for (const mode of [
      { label: 'reducedMotion t=0', opts: { reducedMotion: true, maxParticles: 0 } },
      { label: 'reducedStimulus t=0', opts: { reducedMotion: false, reducedStimulus: true, maxParticles: 0 } },
    ] as const) {
      const calmDir = new BattleVfxDirector(mode.opts);
      calmDir.triggerUnitDefeat('ko_t0_calm', pos, 0, { element: 'fire', isBoss: true });
      const calmRec = createCleaveRecorder();
      calmDir.draw(calmRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      assertCleanRecorder(calmRec, mode.label);
      expect(calmRec.fills.length, `${mode.label}: 0 fills`).toBe(0);
      expect(findV4CleaveBlades(calmRec, pos, true).length, `${mode.label}: 0 5d blades`).toBe(0);
      expect(findV4DiamondChevrons(calmRec).length, `${mode.label}: 0 5d diamonds`).toBe(0);
    }

    // 5. Boss KO stroke budget at t=0 across ALL 5 elements + untyped (<= 52 non-mote / <= 68 total, 0 fills)
    const bossElements: ReadonlyArray<ElementId | undefined> = [...ALL_ELEMENTS, undefined];
    for (const element of bossElements) {
      const label = `t=0 boss ${element ?? 'untyped'}`;
      const bDir = new BattleVfxDirector({ maxParticles: 0 });
      bDir.triggerUnitDefeat('ko_t0_boss', BATTLE_STAGE_SLOTS.foeFront, 0, {
        ...(element ? { element } : {}),
        isBoss: true,
      });
      const bRec = createCleaveRecorder();
      bDir.draw(bRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      assertCleanRecorder(bRec, label);
      expect(bRec.fills.length, `${label}: 0 fills`).toBe(0);
      expect(bRec.strokes - 16, `${label}: non-mote strokes <= 52`).toBeLessThanOrEqual(52);
      expect(bRec.strokes, `${label}: total strokes <= 68`).toBeLessThanOrEqual(68);
      expect(findV4CleaveBlades(bRec, BATTLE_STAGE_SLOTS.foeFront, false).length, `${label}: 12 boss blades`).toBe(12);
      expect(findV4DiamondChevrons(bRec).length, `${label}: 8 diamond subpaths`).toBe(8);
    }
  });

  it('activates immediately across t in [0, 0.945] (>= 0.62 at hitstop t=0, smooth ramp >= 0.78 by t=0.07, >= 0.85 by t=0.10) and smooth tail fade with zero step cliff', () => {
    const pos = BATTLE_STAGE_SLOTS.foeBackSlots[1];

    const samplePrimaryAlpha = (t: number): number => {
      const dir = new BattleVfxDirector({ maxParticles: 0 });
      dir.triggerUnitDefeat('ko_onset', pos, 0, { element: 'fire' });
      const fx = getInternals(dir).stageEffects.find((e) => e.kind === 'defeat_ring')!;
      fx.ageMs = t * fx.durationMs;
      const rec = createCleaveRecorder();
      dir.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      assertCleanRecorder(rec, `t=${t.toFixed(3)}`);
      expect(rec.fills.length).toBe(0);
      const primary = findV4CleaveBlades(rec, pos, true).filter((sp) =>
        isColorTokenMatch(sp.style, ELEMENT_COLORS.fire),
      );
      if (primary.length === 0) return 0;
      return Math.max(...primary.map((b) => b.effectiveAlpha));
    };

    // Immediate bold presence on hitstop freeze frame t=0, smooth monotonic ramp into t=0.07, strictly inactive at/past t=0.945
    const a0 = samplePrimaryAlpha(0);
    const a015 = samplePrimaryAlpha(0.015);
    const a02 = samplePrimaryAlpha(0.02);
    expect(a0, 't=0.000 hitstop freeze frame must immediately render bold foreground alpha >= 0.62').toBeGreaterThanOrEqual(0.62);
    expect(a015, 't=0.015 ramps smoothly upward from t=0').toBeGreaterThan(a0);
    expect(a02, 't=0.020 ramps smoothly upward from t=0.015').toBeGreaterThan(a015);
    expect(samplePrimaryAlpha(0.945)).toBe(0);
    expect(samplePrimaryAlpha(0.96)).toBe(0);

    // Crisp early onset: strong foreground authority by t=0.07 and full authority by t=0.10..0.22
    expect(samplePrimaryAlpha(0.07), 't=0.07 must already reach strong foreground alpha').toBeGreaterThan(0.78);
    expect(samplePrimaryAlpha(0.10), 't=0.10 live capture window must hit full foreground authority').toBeGreaterThan(0.85);
    expect(samplePrimaryAlpha(0.16), 't=0.16 live capture window holds full foreground authority').toBeGreaterThan(0.86);
    expect(samplePrimaryAlpha(0.22), 't=0.22 live capture window holds full foreground authority').toBeGreaterThan(0.88);
    expect(samplePrimaryAlpha(0.72), 't=0.72 holds crisp presence prior to tail fade').toBeGreaterThan(0.42);
    expect(samplePrimaryAlpha(360 / 440), 'dt=0.36s late frame remains visible').toBeGreaterThan(0.18);
    expect(samplePrimaryAlpha(400 / 440), 'dt=0.40s late tail remains active').toBeGreaterThan(0.02);

    // Smooth 2ms fine tail across t=0.90..0.96 with zero cliff
    let prev = samplePrimaryAlpha(396 / 440);
    let maxTailStep = 0;
    for (let ms = 398; ms <= 424; ms += 2) {
      const cur = samplePrimaryAlpha(ms / 440);
      const delta = Math.abs(cur - prev);
      if (delta > maxTailStep) maxTailStep = delta;
      prev = cur;
    }
    expect(maxTailStep, '2ms tail step across t=0.90..0.96 must be < 0.02').toBeLessThan(0.02);
  });

  it('draws a bold silhouette-breaking ±20° 4-layer foreground X-cleave breaking decisively PAST sprite & vertical light columns on back-row & front-row across all elements and boss KOs, strictly AFTER columns & BEFORE motes', () => {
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
      { name: 'foeBack[0] water', pos: BATTLE_STAGE_SLOTS.foeBackSlots[0], element: 'water', backRow: true },
      { name: 'foeBack[1] fire', pos: BATTLE_STAGE_SLOTS.foeBackSlots[1], element: 'fire', backRow: true },
      { name: 'allyBack[0] untyped', pos: BATTLE_STAGE_SLOTS.allyBackSlots[0], backRow: true },
      { name: 'front boss fire', pos: BATTLE_STAGE_SLOTS.foeFront, element: 'fire', isBoss: true, backRow: false },
      { name: 'foeBack[1] boss water', pos: BATTLE_STAGE_SLOTS.foeBackSlots[1], element: 'water', isBoss: true, backRow: true },
    ];

    for (const sc of scenarios) {
      const expectedPrimary = sc.element ? ELEMENT_COLORS[sc.element] : PALETTE.jadeBright;

      for (const sampleT of [0.1, 0.16, 90 / 440, 360 / 440, 400 / 440] as const) {
        const dir = new BattleVfxDirector({ maxParticles: 0 });
        dir.triggerUnitDefeat('ko_v4', sc.pos, 0, {
          ...(sc.element ? { element: sc.element } : {}),
          ...(sc.isBoss ? { isBoss: true } : {}),
        });
        const fx = getInternals(dir).stageEffects.find((e) => e.kind === 'defeat_ring')!;
        fx.ageMs = sampleT * fx.durationMs;

        const rec = createCleaveRecorder();
        dir.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
        assertCleanRecorder(rec, `${sc.name} t=${sampleT.toFixed(3)}`);

        // Pure stroke-only, zero fills, exact ring ellipses only
        expect(rec.fills.length, `${sc.name} t=${sampleT.toFixed(3)}: 0 fills`).toBe(0);
        expect(rec.ellipses.length, `${sc.name}: exact ring ellipses`).toBe(sc.isBoss ? 4 : 2);
        if (sampleT >= 0.8) {
          expect(rec.curveCalls, `${sc.name} late: 0 curves`).toBe(0);
          expect(rec.arcCalls, `${sc.name} late: 0 arcs`).toBe(0);
        }

        // 4-layer X-cleave blades (+ boss dangerCoral echoes)
        const blades = findV4CleaveBlades(rec, sc.pos, sc.backRow);
        const inkBlades = blades.filter((sp) => isColorTokenMatch(sp.style, PALETTE.inkDeep));
        const primaryBlades = blades.filter((sp) => isColorTokenMatch(sp.style, expectedPrimary));
        const amberBlades = blades.filter((sp) => isColorTokenMatch(sp.style, PALETTE.amberBright));
        const razorBlades = blades.filter((sp) => isColorTokenMatch(sp.style, PALETTE.textPrimary));
        const coralBlades = blades.filter((sp) => isColorTokenMatch(sp.style, PALETTE.dangerCoral));

        expect(inkBlades.length, `${sc.name}: ink cutout backing blades`).toBe(sc.isBoss ? 4 : 2);
        expect(primaryBlades.length, `${sc.name}: 2 primary-colored blades`).toBe(2);
        expect(amberBlades.length, `${sc.name}: 2 amberBright inner edge blades`).toBe(2);
        expect(razorBlades.length, `${sc.name}: 2 textPrimary specular razor core blades`).toBe(2);
        expect(coralBlades.length, `${sc.name}: boss-only dangerCoral echoes`).toBe(sc.isBoss ? 2 : 0);

        // Verify bold 4-layer lineWidth hierarchy & exact ±20° angles + 0.84 counter-shear + 0.84 amber + 0.74 razor span ratios
        const bladeHalfX = (sp: RecordedSubpath): number =>
          Math.abs(sp.points[1]!.x - sp.points[0]!.x) * 0.5;
        const primarySpans = primaryBlades.map(bladeHalfX).sort((a, b) => b - a);
        const amberSpans = amberBlades.map(bladeHalfX).sort((a, b) => b - a);
        const razorSpans = razorBlades.map(bladeHalfX).sort((a, b) => b - a);

        const cleaveHalfX = primarySpans[0]!;
        const shearHalfX = primarySpans[1]!;
        expect(shearHalfX / cleaveHalfX, `${sc.name}: counter-shear ratio = 0.84`).toBeCloseTo(0.84, 2);
        expect(amberSpans[0]! / cleaveHalfX, `${sc.name}: amber inner edge ratio = 0.84`).toBeCloseTo(0.84, 2);
        expect(razorSpans[0]! / cleaveHalfX, `${sc.name}: razor core ratio = 0.74`).toBeCloseTo(0.74, 2);

        const maxInkW = Math.max(...inkBlades.map((b) => b.lineWidth));
        const maxPrimaryW = Math.max(...primaryBlades.map((b) => b.lineWidth));
        const maxAmberW = Math.max(...amberBlades.map((b) => b.lineWidth));
        const maxRazorW = Math.max(...razorBlades.map((b) => b.lineWidth));
        if (sampleT <= 0.25) {
          expect(maxInkW, `${sc.name}: early ink cutout >= 8.0px`).toBeGreaterThanOrEqual(8.0);
        }
        expect(maxInkW, `${sc.name}: ink cutout wider than primary`).toBeGreaterThan(maxPrimaryW + 1.2);
        expect(maxPrimaryW, `${sc.name}: primary wider than amber edge`).toBeGreaterThan(maxAmberW + 0.4);
        expect(maxAmberW, `${sc.name}: amber edge wider than razor core`).toBeGreaterThan(maxRazorW + 0.2);

        let hasPosTilt = false;
        let hasNegTilt = false;
        for (const b of primaryBlades) {
          const p0 = b.points[0]!;
          const p1 = b.points[1]!;
          const dx = p1.x - p0.x;
          const dy = p1.y - p0.y;
          const deg = (Math.atan2(Math.abs(dy), Math.abs(dx)) * 180) / Math.PI;
          expect(Math.abs(deg - 20), `${sc.name}: blade angle ~20°`).toBeLessThan(0.5);
          if (dx * dy > 0) hasPosTilt = true;
          else hasNegTilt = true;
        }
        expect(hasPosTilt && hasNegTilt, `${sc.name}: both +20° and -20° arms`).toBe(true);

        // Cleave decisively breaks PAST vertical light columns on BOTH sides!
        const verticalCols = findVerticalColumns(rec);
        const maxColOffsetX = Math.max(...verticalCols.map((c) => Math.abs(c.points[0]!.x - sc.pos.x)));
        if (!sc.isBoss && sampleT >= 0.16) {
          expect(
            cleaveHalfX - maxColOffsetX,
            `${sc.name} t=${sampleT.toFixed(2)}: cleaveHalfX (${cleaveHalfX.toFixed(1)}) must break >= 11px past vertical columns (${maxColOffsetX.toFixed(1)})`,
          ).toBeGreaterThanOrEqual(11);
        } else if (!sc.backRow && sc.isBoss) {
          expect(
            cleaveHalfX - maxColOffsetX,
            `${sc.name}: front boss cleave breaks >= 20px past vertical columns`,
          ).toBeGreaterThanOrEqual(20);
        }

        // Strict Z-order: 5d paints AFTER Section 6 vertical light columns & BEFORE final 16 rising motes
        const diamonds = findV4DiamondChevrons(rec);
        const section5dStrokeIndices = new Set([...blades, ...diamonds].map((sp) => sp.strokeIndex));
        expect(section5dStrokeIndices.size, `${sc.name}: tight 5d stroke batch (6 normal / 8 boss)`).toBe(
          sc.isBoss ? 8 : 6,
        );
        const lastColIdx = Math.max(...verticalCols.map((c) => c.strokeIndex));
        const firstMoteIdx = rec.strokes - 16;
        expect(Math.min(...section5dStrokeIndices)).toBeGreaterThan(lastColIdx);
        expect(Math.max(...section5dStrokeIndices)).toBeLessThan(firstMoteIdx);

        const moteSubpaths = rec.subpaths.filter((sp) => sp.strokeIndex >= firstMoteIdx);
        expect(moteSubpaths.length).toBe(32);
        for (const ms of moteSubpaths) {
          expect(ms.lineCap).toBe('round');
        }
      }
    }

    // Direct 16791 back-row capture reproduction: s = 0.72 at t = 0.16..0.22 breaks >= 22px outside ±43px sprite & >= 40px past ±24.5px columns
    for (const captureT of [0.16, 0.22] as const) {
      const dir = new BattleVfxDirector({ maxParticles: 0 });
      const pos = BATTLE_STAGE_SLOTS.foeBackSlots[1];
      dir.triggerUnitDefeat('ko_16791', pos, 0, { element: 'fire' });
      const fx = getInternals(dir).stageEffects.find((e) => e.kind === 'defeat_ring')!;
      fx.scale = 0.72;
      fx.ageMs = captureT * fx.durationMs;
      const rec = createCleaveRecorder();
      dir.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      assertCleanRecorder(rec, `16791 s=0.72 t=${captureT}`);

      const primary = findV4CleaveBlades(rec, pos, true).filter((sp) =>
        isColorTokenMatch(sp.style, ELEMENT_COLORS.fire),
      );
      const cleaveHalfX = Math.max(...primary.map((sp) => Math.abs(sp.points[1]!.x - sp.points[0]!.x) * 0.5));
      const maxColX = Math.max(...findVerticalColumns(rec).map((c) => Math.abs(c.points[0]!.x - pos.x)));
      expect(maxColX).toBeCloseTo(34 * 0.72, 2);
      expect(cleaveHalfX, `s=0.72 t=${captureT}: cleaveHalfX in [64, 72]`).toBeGreaterThanOrEqual(64);
      expect(cleaveHalfX, `s=0.72 t=${captureT}: cleaveHalfX <= 72`).toBeLessThanOrEqual(72);
      expect(cleaveHalfX - maxColX, `s=0.72 t=${captureT}: breaks >= 39px past columns`).toBeGreaterThanOrEqual(39);
    }
  });

  it('enforces Boss KO anti-clutter stroke budget (<= 52 non-mote, <= 68 total) across ALL 5 elements + untyped on foeFront & foeBackSlots[1] throughout active timeline', () => {
    const bossElements: ReadonlyArray<ElementId | undefined> = [
      'fire',
      'water',
      'wood',
      'metal',
      'earth',
      undefined,
    ];
    const bossSlots: ReadonlyArray<{ readonly name: string; readonly pos: Point2D; readonly backRow: boolean }> = [
      { name: 'foeFront', pos: BATTLE_STAGE_SLOTS.foeFront, backRow: false },
      { name: 'foeBackSlots[1]', pos: BATTLE_STAGE_SLOTS.foeBackSlots[1], backRow: true },
    ];
    const sampleTs = [0, 0.07, 0.1, 0.16, 0.205, 0.58] as const;

    for (const slot of bossSlots) {
      for (const element of bossElements) {
        const elLabel = element ?? 'untyped';
        for (const sampleT of sampleTs) {
          const dir = new BattleVfxDirector({ maxParticles: 0 });
          dir.triggerUnitDefeat('ko_boss_budget', slot.pos, 0, {
            ...(element ? { element } : {}),
            isBoss: true,
          });
          const fx = getInternals(dir).stageEffects.find((e) => e.kind === 'defeat_ring')!;
          fx.ageMs = sampleT * fx.durationMs;

          const rec = createCleaveRecorder();
          dir.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
          assertCleanRecorder(rec, `${slot.name} boss ${elLabel} t=${sampleT}`);
          expect(rec.fills.length, `${slot.name} boss ${elLabel} t=${sampleT}: 0 fills`).toBe(0);

          const nonMoteStrokes = rec.strokes - 16;
          expect(
            nonMoteStrokes,
            `${slot.name} boss ${elLabel} t=${sampleT}: non-mote strokes (${nonMoteStrokes}) must stay <= 52`,
          ).toBeLessThanOrEqual(52);
          expect(
            rec.strokes,
            `${slot.name} boss ${elLabel} t=${sampleT}: total strokes (${rec.strokes}) must stay <= 68`,
          ).toBeLessThanOrEqual(68);

          const blades = findV4CleaveBlades(rec, slot.pos, slot.backRow);
          const diamonds = findV4DiamondChevrons(rec);
          expect(
            new Set([...blades, ...diamonds].map((sp) => sp.strokeIndex)).size,
            `${slot.name} boss ${elLabel} t=${sampleT}: boss 5d tightly batched to 8 strokes`,
          ).toBe(8);
        }
      }
    }
  });

  it('emits 4 upgraded 2-layer beveled outward-peeling diamond-snap chevrons anchored in negative space outside the sprite at t=0 and peeling monotonically further outward', () => {
    const cases = [
      { name: 'back normal', pos: BATTLE_STAGE_SLOTS.foeBackSlots[1], backRow: true, isBoss: false, element: 'fire' as ElementId, expectedT0Min: 45, expectedPeelMin: 56, expectedPeelMax: 66 },
      { name: 'front normal', pos: BATTLE_STAGE_SLOTS.foeFront, backRow: false, isBoss: false, element: 'water' as ElementId, expectedT0Min: 66, expectedPeelMin: 86, expectedPeelMax: 96 },
      { name: 'front boss', pos: BATTLE_STAGE_SLOTS.foeFront, backRow: false, isBoss: true, element: 'metal' as ElementId, expectedT0Min: 72, expectedPeelMin: 94, expectedPeelMax: 108 },
    ] as const;

    for (const c of cases) {
      const expectedPrimary = ELEMENT_COLORS[c.element];
      const centerY = c.pos.y + (c.backRow ? -6 : -10);

      const measure = (dtSec: number): { meanR: number; maxCentroidX: number; maxSpanX: number } => {
        const dir = new BattleVfxDirector({ maxParticles: 0 });
        dir.triggerUnitDefeat('ko_dia', c.pos, 0, { element: c.element, isBoss: c.isBoss });
        dir.update(dtSec);
        const rec = createCleaveRecorder();
        dir.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
        assertCleanRecorder(rec, `${c.name} dt=${dtSec}`);
        expect(rec.fills.length).toBe(0);

        const diamonds = findV4DiamondChevrons(rec);
        const inkD = diamonds.filter((sp) => isColorTokenMatch(sp.style, PALETTE.inkDeep));
        const priD = diamonds.filter((sp) => isColorTokenMatch(sp.style, expectedPrimary));
        expect(diamonds.length).toBe(8);
        expect(inkD.length).toBe(4);
        expect(priD.length).toBe(4);
        expect(new Set(inkD.map((d) => d.strokeIndex)).size).toBe(1);
        expect(new Set(priD.map((d) => d.strokeIndex)).size).toBe(1);
        expect(Math.max(...inkD.map((d) => d.lineWidth))).toBeGreaterThan(
          Math.max(...priD.map((d) => d.lineWidth)) + 0.8,
        );

        let sumR = 0;
        let maxCentroidX = 0;
        let maxSpanX = 0;
        for (const d of priD) {
          expect(d.points.length).toBe(4);
          expect(d.closed).toBe(true);
          expect(polygonSignedArea(d.points)).toBeGreaterThan(1);
          const xs = d.points.map((p) => p.x);
          const ys = d.points.map((p) => p.y);
          const cx = xs.reduce((a, b) => a + b, 0) / 4;
          const cy = ys.reduce((a, b) => a + b, 0) / 4;
          const spanX = Math.max(...xs) - Math.min(...xs);
          expect(spanX, `${c.name}: diamond spanX stays < 20 (zero collision with 5c fissure detector)`).toBeLessThan(20);
          sumR += Math.hypot(cx - c.pos.x, cy - centerY);
          maxCentroidX = Math.max(maxCentroidX, Math.abs(cx - c.pos.x));
          maxSpanX = Math.max(maxSpanX, spanX);
        }
        return { meanR: sumR / 4, maxCentroidX, maxSpanX };
      };

      const m00 = measure(0);
      const m09 = measure(0.09);
      const m19 = measure(0.19);
      const m36 = measure(0.36);

      expect(m00.maxCentroidX, `${c.name}: t=0 peelX starts outside sprite >= ${c.expectedT0Min}px`).toBeGreaterThanOrEqual(c.expectedT0Min);
      expect(m09.meanR, `${c.name}: diamonds peel outward 0.00s -> 0.09s`).toBeGreaterThan(m00.meanR + 2);
      expect(m19.meanR, `${c.name}: diamonds peel outward 0.09s -> 0.19s`).toBeGreaterThan(m09.meanR + 2);
      expect(m36.meanR, `${c.name}: diamonds peel outward 0.19s -> 0.36s`).toBeGreaterThan(m19.meanR + 4);
      expect(m36.maxCentroidX, `${c.name}: late peelX reaches >= ${c.expectedPeelMin}px`).toBeGreaterThanOrEqual(c.expectedPeelMin);
      expect(m36.maxCentroidX, `${c.name}: late peelX stays <= ${c.expectedPeelMax}px`).toBeLessThanOrEqual(c.expectedPeelMax);
    }
  });

  it('enforces HUD corridors, viewport safe bounds, scale safety (0.01..2.0), degenerate input guards, and minimal Canvas2D mock safety', () => {
    const scaleCases = [
      { pos: BATTLE_STAGE_SLOTS.foeFront, backRow: false, isBoss: false, minY: 230, maxY: 382 },
      { pos: BATTLE_STAGE_SLOTS.foeFront, backRow: false, isBoss: true, minY: 230, maxY: 382 },
      { pos: BATTLE_STAGE_SLOTS.allyFront, backRow: false, isBoss: false, minY: 230, maxY: 382 },
      { pos: BATTLE_STAGE_SLOTS.foeBackSlots[0], backRow: true, isBoss: false, minY: 288, maxY: 384 },
      { pos: BATTLE_STAGE_SLOTS.foeBackSlots[1], backRow: true, isBoss: false, minY: 288, maxY: 384 },
      { pos: BATTLE_STAGE_SLOTS.foeBackSlots[1], backRow: true, isBoss: true, minY: 288, maxY: 384 },
      { pos: BATTLE_STAGE_SLOTS.allyBackSlots[0], backRow: true, isBoss: false, minY: 60, maxY: 384 },
      { pos: BATTLE_STAGE_SLOTS.allyBackSlots[1], backRow: true, isBoss: false, minY: 60, maxY: 384 },
    ] as const;

    for (const sc of scaleCases) {
      const staticReachX = sc.backRow ? (sc.isBoss ? 78 : 72) : sc.isBoss ? 116 : 104;
      for (const testScale of [0.01, 0.1, 0.72, 0.74, 1.0, 1.3, 2.0] as const) {
        const dir = new BattleVfxDirector({ maxParticles: 0 });
        dir.triggerUnitDefeat('ko_scale_v4', sc.pos, 0, { element: 'metal', isBoss: sc.isBoss });
        const fx = getInternals(dir).stageEffects.find((e) => e.kind === 'defeat_ring')!;
        fx.scale = testScale;
        fx.ageMs = 160; // t = 0.364 (peak span & active window)

        const rec = createCleaveRecorder();
        dir.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
        assertCleanRecorder(rec, `scale=${testScale} back=${String(sc.backRow)} boss=${String(sc.isBoss)}`);
        expect(rec.fills.length).toBe(0);

        const outerRx = rec.ellipses[0]!.worldRx;
        const maxAllowedX = testScale < 0.5 ? Math.min(staticReachX, outerRx) : staticReachX;

        const blades = findV4CleaveBlades(rec, sc.pos, sc.backRow);
        const diamonds = findV4DiamondChevrons(rec);
        expect(blades.length).toBe(sc.isBoss ? 12 : 8);
        expect(diamonds.length).toBe(8);

        for (const sp of [...blades, ...diamonds]) {
          for (const pt of sp.points) {
            expect(Math.abs(pt.x - sc.pos.x)).toBeLessThanOrEqual(maxAllowedX + 0.001);
            expect(pt.x).toBeGreaterThanOrEqual(VIEWPORT.safePadding);
            expect(pt.x).toBeLessThanOrEqual(VIEWPORT.width - VIEWPORT.safePadding);
            expect(pt.y).toBeGreaterThan(sc.minY);
            expect(pt.y).toBeLessThan(sc.maxY);
            if (sc.pos === BATTLE_STAGE_SLOTS.foeBackSlots[0]) {
              expect(pt.x, 'foeBackSlots[0] clears foeFront (780) by >= 100px').toBeGreaterThanOrEqual(
                BATTLE_STAGE_SLOTS.foeFront.x + 100,
              );
              expect(pt.x, 'foeBackSlots[0] clears foeBackSlots[1] (1156) by >= 100px').toBeLessThanOrEqual(
                BATTLE_STAGE_SLOTS.foeBackSlots[1].x - 100,
              );
            } else if (sc.pos === BATTLE_STAGE_SLOTS.foeBackSlots[1]) {
              expect(pt.x, 'foeBackSlots[1] clears foeBackSlots[0] (966) by >= 100px').toBeGreaterThanOrEqual(
                BATTLE_STAGE_SLOTS.foeBackSlots[0].x + 100,
              );
            } else if (sc.pos === BATTLE_STAGE_SLOTS.foeFront) {
              expect(pt.x, 'foeFront clears foeBackSlots[0] (966) by >= 70px').toBeLessThanOrEqual(
                BATTLE_STAGE_SLOTS.foeBackSlots[0].x - 70,
              );
            } else if (sc.pos === BATTLE_STAGE_SLOTS.allyBackSlots[1]) {
              expect(pt.x, 'allyBackSlots[1] clears allyFront (430) by >= 95px').toBeLessThanOrEqual(
                BATTLE_STAGE_SLOTS.allyFront.x - 95,
              );
            }
          }
        }
        for (const d of diamonds) {
          expect(polygonSignedArea(d.points), `scale=${testScale}: non-inverted convex diamond`).toBeGreaterThan(0);
        }
      }
    }

    // Degenerate input guards (NaN / Infinity / -Infinity / scale <= 0 / durationMs <= 0) safely no-op
    const degenerateMutations: ReadonlyArray<{
      readonly label: string;
      readonly mutate: (fx: DefeatEffectInternal) => void;
    }> = [
      { label: 'scale=0', mutate: (fx) => { fx.scale = 0; } },
      { label: 'scale=-1', mutate: (fx) => { fx.scale = -1; } },
      { label: 'scale=NaN', mutate: (fx) => { fx.scale = Number.NaN; } },
      { label: 'scale=+Infinity', mutate: (fx) => { fx.scale = Number.POSITIVE_INFINITY; } },
      { label: 'scale=-Infinity', mutate: (fx) => { fx.scale = Number.NEGATIVE_INFINITY; } },
      { label: 'x=NaN', mutate: (fx) => { fx.x = Number.NaN; } },
      { label: 'x=+Infinity', mutate: (fx) => { fx.x = Number.POSITIVE_INFINITY; } },
      { label: 'y=-Infinity', mutate: (fx) => { fx.y = Number.NEGATIVE_INFINITY; } },
      { label: 'durationMs=0', mutate: (fx) => { fx.durationMs = 0; } },
      { label: 'durationMs=-120', mutate: (fx) => { fx.durationMs = -120; } },
      { label: 'durationMs=NaN', mutate: (fx) => { fx.durationMs = Number.NaN; } },
      { label: 'durationMs=+Infinity', mutate: (fx) => { fx.durationMs = Number.POSITIVE_INFINITY; } },
      { label: 'ageMs=NaN', mutate: (fx) => { fx.ageMs = Number.NaN; } },
      { label: 'ageMs=+Infinity', mutate: (fx) => { fx.ageMs = Number.POSITIVE_INFINITY; } },
      { label: 'ageMs=-Infinity', mutate: (fx) => { fx.ageMs = Number.NEGATIVE_INFINITY; } },
    ];
    for (const { label, mutate } of degenerateMutations) {
      const badDir = new BattleVfxDirector({ maxParticles: 0 });
      badDir.triggerUnitDefeat('ko_bad_v4', BATTLE_STAGE_SLOTS.foeBackSlots[1], 0, {
        element: 'water',
        isBoss: true,
      });
      const fx = getInternals(badDir).stageEffects.find((e) => e.kind === 'defeat_ring')!;
      fx.ageMs = 70; // active 5d window (t = 0.159)
      mutate(fx);
      const badRec = createCleaveRecorder();
      expect(() => {
        badDir.draw(badRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      }, `degenerate ${label}: must not throw`).not.toThrow();
      assertCleanRecorder(badRec, `degenerate ${label}`);
      expect(badRec.paints.length, `degenerate ${label}: 0 paints`).toBe(0);
    }

    // Minimal Canvas2D mock safety across live early & late timestamps
    for (const dtSec of [0.05, 0.09, 0.36] as const) {
      const minDir = new BattleVfxDirector({ maxParticles: 0 });
      minDir.triggerUnitDefeat('ko_min_v4', BATTLE_STAGE_SLOTS.foeBackSlots[1], 0, {
        element: 'fire',
        isBoss: true,
      });
      minDir.update(dtSec);
      const minRec = createCleaveRecorder({ minimal: true });
      expect(() => {
        minDir.draw(minRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      }).not.toThrow();
      assertCleanRecorder(minRec, `minimal dt=${dtSec}`);
      expect(minRec.fills.length).toBe(0);
      expect(findV4CleaveBlades(minRec, BATTLE_STAGE_SLOTS.foeBackSlots[1], true).length).toBe(12);
      expect(findV4DiamondChevrons(minRec).length).toBe(8);
    }
  });

  it('preserves strict reducedMotion and reducedStimulus zero-leak parity (0 5d blades, 0 5d diamonds, 0 #FFF6DF, 0 fills, static rm, 0 rs sway)', () => {
    const pos = BATTLE_STAGE_SLOTS.foeBackSlots[1];

    // 1. reducedMotion
    const rmDir = new BattleVfxDirector({ reducedMotion: true });
    rmDir.triggerUnitDefeat('ko_rm_v4', pos, 0, { element: 'fire', isBoss: true });
    expect(rmDir.getActiveParticleCount()).toBe(0);

    rmDir.update(0.05); // t = 0.114
    const rmEarly = createCleaveRecorder();
    rmDir.draw(rmEarly.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    assertCleanRecorder(rmEarly, 'rm t=50ms');
    expect(findV4CleaveBlades(rmEarly, pos, true).length).toBe(0);
    expect(findV4DiamondChevrons(rmEarly).length).toBe(0);
    expect(rmEarly.paints.filter((p) => isColorTokenMatch(p.style, PALETTE.textPrimary)).length).toBe(0);
    expect(rmEarly.fills.length).toBe(0);

    rmDir.update(0.31); // 360ms
    const rmLate = createCleaveRecorder();
    rmDir.draw(rmLate.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    assertCleanRecorder(rmLate, 'rm t=360ms');
    expect(findV4CleaveBlades(rmLate, pos, true).length).toBe(0);
    expect(findV4DiamondChevrons(rmLate).length).toBe(0);
    expect(rmLate.pathVertices).toEqual(rmEarly.pathVertices);
    for (const p of rmLate.paints) {
      expect(p.effectiveAlpha).toBeLessThanOrEqual(0.551);
    }

    // 2. reducedStimulus
    const rsDir = new BattleVfxDirector({
      reducedMotion: false,
      reducedStimulus: true,
      maxParticles: 0,
    });
    rsDir.triggerUnitDefeat('ko_rs_v4', pos, 0, { element: 'fire', isBoss: true });

    let prevMoteXs: number[] | null = null;
    for (const targetMs of [0, 32, 44, 90, 220, 360] as const) {
      const fx = getInternals(rsDir).stageEffects.find((e) => e.kind === 'defeat_ring')!;
      fx.ageMs = targetMs;
      const rsRec = createCleaveRecorder();
      rsDir.draw(rsRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      assertCleanRecorder(rsRec, `rs ${targetMs}ms`);
      expect(findV4CleaveBlades(rsRec, pos, true).length).toBe(0);
      expect(findV4DiamondChevrons(rsRec).length).toBe(0);
      expect(rsRec.fills.length).toBe(0);

      const moteVerts = rsRec.pathVertices.slice(-16 * 4);
      const moteXs = Array.from({ length: 16 }, (_, idx) => Number(moteVerts[idx * 4]!.x.toFixed(3)));
      if (prevMoteXs !== null) {
        expect(moteXs, `rs ${targetMs}ms: 0 horizontal sway on rising motes`).toEqual(prevMoteXs);
      }
      prevMoteXs = moteXs;
    }
  });
});
