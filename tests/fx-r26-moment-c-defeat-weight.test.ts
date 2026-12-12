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

interface RecordedStrokedSubpath {
  readonly points: readonly Point2D[];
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

interface DefeatRecorder {
  readonly ctx: CanvasRenderingContext2D;
  readonly fills: string[];
  readonly strokes: number;
  readonly ellipses: RecordedEllipse[];
  readonly strokeSegments: RecordedStrokeSegment[];
  readonly strokedSubpaths: RecordedStrokedSubpath[];
  readonly pathVertices: Point2D[];
  readonly paints: RecordedPaint[];
  readonly nonFiniteCalls: string[];
  readonly saveDepth: () => number;
  readonly minSaveDepth: () => number;
}

const ALL_ELEMENTS: readonly ElementId[] = ['fire', 'water', 'metal', 'wood', 'earth'];

function parseColorAlpha(style: string): number {
  const rgba = /rgba\(\s*\d+\s*,\s*\d+\s*,\s*\d+\s*,\s*([0-9.]+)\s*\)/i.exec(style);
  if (rgba) {
    return Number.parseFloat(rgba[1]!);
  }
  return 1;
}

function isForbiddenWhiteOrIvory(style: string): boolean {
  const lower = style.toLowerCase();
  return (
    lower.includes('#fff6df') ||
    lower.includes('255, 246, 223') ||
    lower.includes('#ffffff') ||
    lower.includes('#fff)') ||
    lower === '#fff' ||
    lower.includes('255, 255, 255')
  );
}

function isColorTokenMatch(style: string, hex: string): boolean {
  const clean = hex.startsWith('#') ? hex.slice(1) : hex;
  const num = Number.parseInt(clean, 16);
  const r = (num >> 16) & 0xff;
  const g = (num >> 8) & 0xff;
  const b = num & 0xff;
  const lower = style.toLowerCase();
  return lower === hex.toLowerCase() || lower.includes(`rgba(${r}, ${g}, ${b},`);
}

function createDefeatRecorder(): DefeatRecorder {
  const fills: string[] = [];
  let strokes = 0;
  const ellipses: RecordedEllipse[] = [];
  const strokeSegments: RecordedStrokeSegment[] = [];
  const strokedSubpaths: RecordedStrokedSubpath[] = [];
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
  }

  let cur: Snap = {
    mat: { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 },
    fillStyle: PALETTE.inkDeep,
    strokeStyle: PALETTE.inkDeep,
    globalAlpha: 1,
    lineWidth: 1,
  };
  const stack: Snap[] = [];
  let depth = 0;
  let minDepth = 0;
  let curPathPts: Point2D[] = [];
  let curSubpaths: Point2D[][] = [];
  let activeSubpath: Point2D[] | null = null;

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
    font: '700 14px sans-serif',
    lineCap: 'butt',
    lineJoin: 'miter',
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
      });
    },
    restore() {
      depth -= 1;
      if (depth < minDepth) {
        minDepth = depth;
      }
      const prev = stack.pop();
      if (prev) {
        cur = prev;
      }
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
    closePath() {},
    moveTo(x: number, y: number) {
      checkNums('moveTo', x, y);
      const wp = toWorld(x, y);
      curPathPts.push(wp);
      pathVertices.push(wp);
      activeSubpath = [wp];
      curSubpaths.push(activeSubpath);
    },
    lineTo(x: number, y: number) {
      checkNums('lineTo', x, y);
      const wp = toWorld(x, y);
      curPathPts.push(wp);
      pathVertices.push(wp);
      if (!activeSubpath) {
        activeSubpath = [wp];
        curSubpaths.push(activeSubpath);
      } else {
        activeSubpath.push(wp);
      }
    },
    quadraticCurveTo(cx: number, cy: number, x: number, y: number) {
      checkNums('quadraticCurveTo', cx, cy, x, y);
      const wp = toWorld(x, y);
      curPathPts.push(wp);
      pathVertices.push(wp);
      if (activeSubpath) {
        activeSubpath.push(wp);
      }
    },
    bezierCurveTo(c1x: number, c1y: number, c2x: number, c2y: number, x: number, y: number) {
      checkNums('bezierCurveTo', c1x, c1y, c2x, c2y, x, y);
      const wp = toWorld(x, y);
      curPathPts.push(wp);
      pathVertices.push(wp);
      if (activeSubpath) {
        activeSubpath.push(wp);
      }
    },
    arc(x: number, y: number, r: number, s: number, e: number) {
      checkNums('arc', x, y, r, s, e);
    },
    ellipse(x: number, y: number, rx: number, ry: number, rot: number, s: number, e: number) {
      checkNums('ellipse', x, y, rx, ry, rot, s, e);
      const wp = toWorld(x, y);
      const sm = scaleMag();
      ellipses.push({
        worldX: wp.x,
        worldY: wp.y,
        worldRx: Math.abs(rx) * sm,
        worldRy: Math.abs(ry) * sm,
      });
    },
    rect(x: number, y: number, w: number, h: number) {
      checkNums('rect', x, y, w, h);
    },
    setLineDash(segs: number[]) {
      checkNums('setLineDash', ...segs);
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
        if (sp.length >= 2) {
          strokedSubpaths.push({
            points: sp.slice(),
            style: cur.strokeStyle,
            effectiveAlpha: effAlpha,
            lineWidth: cur.lineWidth,
            depth,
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
    fillText() {},
    strokeText() {},
    measureText(text: string) {
      return { width: text.length * 10 };
    },
    createRadialGradient(x0: number, y0: number, r0: number, x1: number, y1: number, r1: number) {
      checkNums('createRadialGradient', x0, y0, r0, x1, y1, r1);
      return { addColorStop() {} };
    },
    createLinearGradient(x0: number, y0: number, x1: number, y1: number) {
      checkNums('createLinearGradient', x0, y0, x1, y1);
      return { addColorStop() {} };
    },
  };

  return {
    ctx: rawCtx as unknown as CanvasRenderingContext2D,
    fills,
    get strokes() {
      return strokes;
    },
    ellipses,
    strokeSegments,
    strokedSubpaths,
    pathVertices,
    paints,
    nonFiniteCalls,
    saveDepth: () => depth,
    minSaveDepth: () => minDepth,
  };
}

function assertCleanRecorder(rec: DefeatRecorder, label: string): void {
  expect(rec.nonFiniteCalls, `${label}: zero non-finite canvas calls`).toEqual([]);
  expect(rec.saveDepth(), `${label}: balanced save/restore`).toBe(0);
  expect(rec.minSaveDepth(), `${label}: no restore underflow`).toBeGreaterThanOrEqual(0);
  const forbidden = rec.paints.filter((p) => isForbiddenWhiteOrIvory(p.style));
  expect(forbidden.length, `${label}: zero #FFF6DF or #FFFFFF paints`).toBe(0);
}

/**
 * Finds the depth-2 jagged 3-segment body-center soul-shatter fissure polylines
 * (4 vertices per fracture arm, crossing the creature torso band [pos.y - 35, pos.y + 15]).
 */
function findBodyFissurePolylines(rec: DefeatRecorder, anchor: Point2D): RecordedStrokedSubpath[] {
  return rec.strokedSubpaths.filter((sp) => {
    if (sp.depth !== 2 || sp.points.length !== 4) return false;
    const ys = sp.points.map((p) => p.y);
    const minY = Math.min(...ys);
    const maxY = Math.max(...ys);
    const xs = sp.points.map((p) => p.x);
    const spanX = Math.max(...xs) - Math.min(...xs);
    // Must cross torso zone [anchor.y - 35, anchor.y + 15] diagonally
    return spanX >= 20 && minY <= anchor.y + 15 && maxY >= anchor.y - 35;
  });
}

/**
 * Finds the depth-2 contracting 4-bracket inward seal collapse polylines
 * (3 vertices per corner bracket, clustered around creature torso).
 */
function findBodyCollapseBrackets(rec: DefeatRecorder, anchor: Point2D): RecordedStrokedSubpath[] {
  return rec.strokedSubpaths.filter((sp) => {
    if (sp.depth !== 2 || sp.points.length !== 3) return false;
    const ys = sp.points.map((p) => p.y);
    const minY = Math.min(...ys);
    const maxY = Math.max(...ys);
    return minY >= anchor.y - 70 && maxY <= anchor.y + 55;
  });
}

/**
 * Vertical ascending spirit light-columns in drawDefeatRing Section 6
 * (reads strokedSubpaths at depth 2 so batched ink backings + individual bright columns are both measured).
 */
function findVerticalAscensionColumns(rec: DefeatRecorder): RecordedStrokeSegment[] {
  const out: RecordedStrokeSegment[] = [];
  for (const sp of rec.strokedSubpaths) {
    if (sp.depth !== 2 || sp.points.length !== 2) continue;
    const p0 = sp.points[0]!;
    const p1 = sp.points[1]!;
    if (Math.abs(p0.x - p1.x) < 0.01 && Math.abs(p1.y - p0.y) > 15) {
      out.push({
        x0: p0.x,
        y0: p0.y,
        x1: p1.x,
        y1: p1.y,
        style: sp.style,
        effectiveAlpha: sp.effectiveAlpha,
        lineWidth: sp.lineWidth,
        depth: sp.depth,
      });
    }
  }
  return out;
}

describe('Moment C — Decisive KO / Defeat Ceremony Visual Weight (drawDefeatRing)', () => {
  it('emits mid-body soul-shatter fissure, contracting seal brackets, and dark-ink-backed ascension columns across normal, elemental, back-row, and boss defeats with strict stroke-only & HUD bounds', () => {
    const scenarios: ReadonlyArray<{
      readonly name: string;
      readonly pos: Point2D;
      readonly element?: ElementId;
      readonly isBoss?: boolean;
      readonly backRow: boolean;
    }> = [
      { name: 'front normal', pos: BATTLE_STAGE_SLOTS.foeFront, backRow: false },
      ...ALL_ELEMENTS.map((element) => ({
        name: `front ${element}`,
        pos: BATTLE_STAGE_SLOTS.foeFront,
        element,
        backRow: false,
      })),
      { name: 'foeBack[1] fire', pos: BATTLE_STAGE_SLOTS.foeBackSlots[1], element: 'fire', backRow: true },
      { name: 'allyBack[0] untyped', pos: BATTLE_STAGE_SLOTS.allyBackSlots[0], backRow: true },
      { name: 'front boss fire', pos: BATTLE_STAGE_SLOTS.foeFront, element: 'fire', isBoss: true, backRow: false },
      { name: 'foeBack[1] boss', pos: BATTLE_STAGE_SLOTS.foeBackSlots[1], isBoss: true, backRow: true },
    ];

    for (const sc of scenarios) {
      // Stroke-only isolation (maxParticles: 0 -> strictly 0 fills)
      const dir = new BattleVfxDirector({ maxParticles: 0 });
      dir.triggerUnitDefeat('ko_unit', sc.pos, 0, {
        ...(sc.element ? { element: sc.element } : {}),
        ...(sc.isBoss ? { isBoss: true } : {}),
      });
      dir.update(0.06); // t = 60 / 440 = 0.136

      const rec = createDefeatRecorder();
      dir.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      assertCleanRecorder(rec, sc.name);
      expect(rec.fills.length, `${sc.name}: drawDefeatRing must emit strictly 0 ctx.fill() calls`).toBe(0);

      // 1. Mid-body soul-shatter fissure cross (2 diagonal jagged 3-segment fractures with inkDeep backing + primary color + amber core)
      const fissures = findBodyFissurePolylines(rec, sc.pos);
      const inkFissures = fissures.filter((sp) => isColorTokenMatch(sp.style, PALETTE.inkDeep));
      const expectedPrimary = sc.element ? ELEMENT_COLORS[sc.element] : PALETTE.jadeBright;
      const primaryFissures = fissures.filter((sp) => isColorTokenMatch(sp.style, expectedPrimary));
      const amberFissures = fissures.filter((sp) => isColorTokenMatch(sp.style, PALETTE.amberBright));

      expect(inkFissures.length, `${sc.name}: 2 ink-backed diagonal body fissures`).toBeGreaterThanOrEqual(2);
      expect(
        Math.max(...inkFissures.map((sp) => sp.lineWidth)),
        `${sc.name}: body fissure ink backing must carry decisive weight (>= 3.5px early)`,
      ).toBeGreaterThanOrEqual(3.5);
      expect(primaryFissures.length, `${sc.name}: primary-colored body fissure strokes`).toBeGreaterThanOrEqual(2);
      expect(amberFissures.length, `${sc.name}: amberBright inner fissure core strokes`).toBeGreaterThanOrEqual(2);

      // 2. Contracting 4-bracket inward seal collapse (4 ink-backed + 4 bright brackets; boss adds outer dangerCoral brackets)
      const brackets = findBodyCollapseBrackets(rec, sc.pos);
      const inkBrackets = brackets.filter((sp) => isColorTokenMatch(sp.style, PALETTE.inkDeep));
      const amberBrackets = brackets.filter((sp) => isColorTokenMatch(sp.style, PALETTE.amberBright));
      expect(inkBrackets.length, `${sc.name}: >= 4 ink-backed corner collapse brackets`).toBeGreaterThanOrEqual(4);
      expect(amberBrackets.length, `${sc.name}: 4 amberBright corner collapse brackets`).toBeGreaterThanOrEqual(4);

      // 3. Dark-ink-backed ascending vertical spirit columns (5*2=10 normal, 7*2=14 boss)
      const verticalCols = findVerticalAscensionColumns(rec);
      const expectedCols = sc.isBoss ? 7 : 5;
      const inkCols = verticalCols.filter((c) => isColorTokenMatch(c.style, PALETTE.inkDeep));
      const brightCols = verticalCols.filter(
        (c) => isColorTokenMatch(c.style, PALETTE.jadeBright) || isColorTokenMatch(c.style, PALETTE.amberBright),
      );
      expect(inkCols.length, `${sc.name}: exact ${expectedCols} dark-ink column backings`).toBe(expectedCols);
      expect(brightCols.length, `${sc.name}: exact ${expectedCols} bright ascension columns`).toBe(expectedCols);
      const maxInkColW = Math.max(...inkCols.map((c) => c.lineWidth));
      const maxBrightColW = Math.max(...brightCols.map((c) => c.lineWidth));
      expect(maxInkColW, `${sc.name}: column ink backing wider than bright core`).toBeGreaterThan(maxBrightColW + 1.5);

      // 4. Viewport safe-padding & HUD clearance across ALL vertices and ellipses
      for (const el of rec.ellipses) {
        expect(el.worldX + el.worldRx, `${sc.name}: ellipse right bound`).toBeLessThanOrEqual(
          VIEWPORT.width - VIEWPORT.safePadding,
        );
        expect(el.worldX - el.worldRx, `${sc.name}: ellipse left bound`).toBeGreaterThanOrEqual(
          VIEWPORT.safePadding,
        );
      }
      for (const v of rec.pathVertices) {
        expect(v.x, `${sc.name}: vertex left safe bound`).toBeGreaterThanOrEqual(VIEWPORT.safePadding);
        expect(v.x, `${sc.name}: vertex right safe bound`).toBeLessThanOrEqual(
          VIEWPORT.width - VIEWPORT.safePadding,
        );
        expect(v.y, `${sc.name}: vertex below top HUD (y >= 60)`).toBeGreaterThanOrEqual(60);
      }
      // Body-zone fissure & brackets on back row clear [J]/[K] snipe pills (y > 288) & mini-plates (y < 384)
      if (sc.pos === BATTLE_STAGE_SLOTS.foeBackSlots[1]) {
        for (const sp of [...fissures, ...brackets]) {
          for (const pt of sp.points) {
            expect(pt.y, `${sc.name}: body KO geometry clears [J]/[K] snipe pill (y > 288)`).toBeGreaterThan(288);
            expect(pt.y, `${sc.name}: body KO geometry clears mini-plate (y < 384)`).toBeLessThan(384);
          }
        }
      }

      // 5. Contracting bracket animation: brackets visibly contract inward from t=40ms to t=220ms
      const earlyDir = new BattleVfxDirector({ maxParticles: 0 });
      earlyDir.triggerUnitDefeat('ko_contract', sc.pos, 0, {
        ...(sc.element ? { element: sc.element } : {}),
        ...(sc.isBoss ? { isBoss: true } : {}),
      });
      earlyDir.update(0.03);
      const earlyRec = createDefeatRecorder();
      earlyDir.draw(earlyRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');

      earlyDir.update(0.19); // 220ms total (t = 0.50, still <= 0.78)
      const midRec = createDefeatRecorder();
      earlyDir.draw(midRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');

      const avgRadius = (sps: RecordedStrokedSubpath[]): number => {
        const apexes = sps.map((sp) => sp.points[1]!);
        const total = apexes.reduce((sum, p) => sum + Math.hypot(p.x - sc.pos.x, p.y - sc.pos.y), 0);
        return total / Math.max(1, apexes.length);
      };
      const earlyAmberBrackets = findBodyCollapseBrackets(earlyRec, sc.pos).filter((sp) =>
        isColorTokenMatch(sp.style, PALETTE.amberBright),
      );
      const midAmberBrackets = findBodyCollapseBrackets(midRec, sc.pos).filter((sp) =>
        isColorTokenMatch(sp.style, PALETTE.amberBright),
      );
      expect(midAmberBrackets.length).toBeGreaterThanOrEqual(4);
      expect(
        avgRadius(midAmberBrackets),
        `${sc.name}: 4-bracket seal frame must contract inward over time`,
      ).toBeLessThan(avgRadius(earlyAmberBrackets) - 4);

      // 6. Full expiry to 0 active effects & 0 particles after 950ms (with particles enabled)
      const expDir = new BattleVfxDirector();
      expDir.triggerUnitDefeat('ko_exp', sc.pos, 0, {
        ...(sc.element ? { element: sc.element } : {}),
        ...(sc.isBoss ? { isBoss: true } : {}),
      });
      expect(expDir.getActiveParticleCount(), `${sc.name}: exact 10 ash particles`).toBe(10);
      expDir.update(0.95);
      expect(expDir.getActiveEffectCount(), `${sc.name}: 0 active effects after 950ms`).toBe(0);
      expect(expDir.getActiveParticleCount(), `${sc.name}: 0 active particles after 950ms`).toBe(0);
    }

    // Synthetic upper back-row slot (y = 154) still stays strictly y >= 60 across all pathVertices
    const highBackDir = new BattleVfxDirector({ maxParticles: 0 });
    highBackDir.triggerUnitDefeat('ally_high', { x: 196, y: 154 }, 0, { isBoss: true });
    highBackDir.update(0.12);
    const highBackRec = createDefeatRecorder();
    highBackDir.draw(highBackRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    assertCleanRecorder(highBackRec, 'synthetic upper back-row y=154');
    for (const v of highBackRec.pathVertices) {
      expect(v.y, 'Upper back-row (y=154) defeat vertices stay >= 60').toBeGreaterThanOrEqual(60);
    }
  });

  it('makes full-mode body-fissure & ascension contrast meaningfully bolder than reducedStimulus and escalates boss KOs with wider fissure span and dangerCoral body brackets', () => {
    const pos = BATTLE_STAGE_SLOTS.foeFront;

    const fullNorm = new BattleVfxDirector({ maxParticles: 0 });
    const fullBoss = new BattleVfxDirector({ maxParticles: 0 });
    const rsNorm = new BattleVfxDirector({ reducedMotion: false, reducedStimulus: true, maxParticles: 0 });

    fullNorm.triggerUnitDefeat('foe_norm', pos, 0, { element: 'fire' });
    fullBoss.triggerUnitDefeat('foe_boss', pos, 0, { element: 'fire', isBoss: true });
    rsNorm.triggerUnitDefeat('foe_rs', pos, 0, { element: 'fire' });

    fullNorm.update(0.08);
    fullBoss.update(0.08);
    rsNorm.update(0.08);

    const normRec = createDefeatRecorder();
    const bossRec = createDefeatRecorder();
    const rsRec = createDefeatRecorder();

    fullNorm.draw(normRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    fullBoss.draw(bossRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    rsNorm.draw(rsRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');

    assertCleanRecorder(normRec, 'fullNorm');
    assertCleanRecorder(bossRec, 'fullBoss');
    assertCleanRecorder(rsRec, 'rsNorm');

    // Full mode vs reducedStimulus contrast & weight gap
    const normFissures = findBodyFissurePolylines(normRec, pos);
    const rsFissures = findBodyFissurePolylines(rsRec, pos);
    expect(normFissures.length, 'full mode emits mid-body fissures').toBeGreaterThanOrEqual(6);
    expect(rsFissures.length, 'reducedStimulus omits mid-body dramatic fissures').toBe(0);

    const normCols = findVerticalAscensionColumns(normRec);
    const rsCols = findVerticalAscensionColumns(rsRec);
    expect(normCols.length, 'full mode emits ink-backed 5*2=10 vertical column strokes').toBe(10);
    expect(rsCols.length, 'reducedStimulus preserves exact 5 unbacked vertical column strokes').toBe(5);
    expect(Math.max(...normCols.map((c) => c.lineWidth))).toBeGreaterThan(
      Math.max(...rsCols.map((c) => c.lineWidth)) + 1.5,
    );

    // Rising mote cross strokes (final 16 strokes) are bolder in full mode than reducedStimulus
    const normMotePaints = normRec.paints.slice(-16);
    const rsMotePaints = rsRec.paints.slice(-16);
    expect(normMotePaints[0]!.lineWidth).toBeGreaterThan(rsMotePaints[0]!.lineWidth + 0.25);

    // Boss vs Normal escalation: strictly larger fissure span + dangerCoral body brackets
    const bossFissures = findBodyFissurePolylines(bossRec, pos);
    const maxSpanX = (sps: RecordedStrokedSubpath[]): number =>
      Math.max(
        0,
        ...sps.map((sp) => {
          const xs = sp.points.map((p) => p.x);
          return Math.max(...xs) - Math.min(...xs);
        }),
      );
    expect(
      maxSpanX(bossFissures),
      'Boss KO mid-body fissure span must strictly exceed normal KO span',
    ).toBeGreaterThan(maxSpanX(normFissures) + 8);

    const bossCoralBrackets = findBodyCollapseBrackets(bossRec, pos).filter((sp) =>
      isColorTokenMatch(sp.style, PALETTE.dangerCoral),
    );
    const normCoralBrackets = findBodyCollapseBrackets(normRec, pos).filter((sp) =>
      isColorTokenMatch(sp.style, PALETTE.dangerCoral),
    );
    expect(bossCoralBrackets.length, 'Boss KO emits 4 dangerCoral contracting body brackets').toBe(4);
    expect(normCoralBrackets.length, 'Normal KO does not emit boss dangerCoral body brackets').toBe(0);

    // Back-row boss fissure span also strictly exceeds back-row normal fissure span
    const backPos = BATTLE_STAGE_SLOTS.foeBackSlots[1];
    const backNormDir = new BattleVfxDirector({ maxParticles: 0 });
    const backBossDir = new BattleVfxDirector({ maxParticles: 0 });
    backNormDir.triggerUnitDefeat('b_norm', backPos, 0);
    backBossDir.triggerUnitDefeat('b_boss', backPos, 0, { isBoss: true });
    backNormDir.update(0.12);
    backBossDir.update(0.12);
    const backNormRec = createDefeatRecorder();
    const backBossRec = createDefeatRecorder();
    backNormDir.draw(backNormRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    backBossDir.draw(backBossRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    expect(maxSpanX(findBodyFissurePolylines(backBossRec, backPos))).toBeGreaterThan(
      maxSpanX(findBodyFissurePolylines(backNormRec, backPos)) + 3,
    );
  });

  it('preserves strict reducedMotion & reducedStimulus calm invariants (0 fills, 0 ivory, static rm, exact 5 rs columns & 16 cleave segments, alpha <= 0.55)', () => {
    const pos = BATTLE_STAGE_SLOTS.foeFront;

    // 1. reducedMotion
    const rmDir = new BattleVfxDirector({ reducedMotion: true });
    rmDir.triggerUnitDefeat('foe_rm', pos, 0, { isBoss: true, element: 'water' });
    expect(rmDir.getActiveParticleCount()).toBe(0);

    rmDir.update(0.05);
    const rmRec1 = createDefeatRecorder();
    rmDir.draw(rmRec1.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    assertCleanRecorder(rmRec1, 'rm t=50ms');
    expect(rmRec1.fills.length).toBe(0);
    for (const p of rmRec1.paints) {
      expect(p.effectiveAlpha).toBeLessThanOrEqual(0.551);
    }

    rmDir.update(0.18);
    const rmRec2 = createDefeatRecorder();
    rmDir.draw(rmRec2.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    assertCleanRecorder(rmRec2, 'rm t=230ms');
    expect(rmRec2.fills.length).toBe(0);
    expect(rmRec2.pathVertices).toEqual(rmRec1.pathVertices);

    // 2. reducedStimulus
    const rsDir = new BattleVfxDirector({ reducedMotion: false, reducedStimulus: true, maxParticles: 0 });
    const normDir = new BattleVfxDirector({ maxParticles: 0 });
    rsDir.triggerUnitDefeat('foe_rs', pos, 0);
    normDir.triggerUnitDefeat('foe_norm', pos, 0);

    rsDir.update(0.06);
    normDir.update(0.06);
    const rsRec1 = createDefeatRecorder();
    const normRec1 = createDefeatRecorder();
    rsDir.draw(rsRec1.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    normDir.draw(normRec1.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    assertCleanRecorder(rsRec1, 'rs t=60ms');
    expect(rsRec1.fills.length).toBe(0);

    const maxRsAlpha = Math.max(...rsRec1.paints.map((p) => p.effectiveAlpha));
    const maxNormAlpha = Math.max(...normRec1.paints.map((p) => p.effectiveAlpha));
    expect(maxRsAlpha).toBeLessThan(maxNormAlpha * 0.72);

    const rsCols = findVerticalAscensionColumns(rsRec1);
    const rsSingleSegCols = rsRec1.strokeSegments.filter(
      (seg) => Math.abs(seg.x0 - seg.x1) < 0.01 && Math.abs(seg.y1 - seg.y0) > 15,
    );
    expect(rsCols.length).toBe(5);
    expect(rsSingleSegCols.length).toBe(5);
    for (const col of rsCols) {
      expect(col.effectiveAlpha).toBeLessThanOrEqual(0.551);
    }

    // Full-mode mid-body fissure & collapse frame dissolve cleanly past t > 0.78 (360ms / 440ms = 0.818)
    normDir.update(0.30);
    const lateNormRec = createDefeatRecorder();
    normDir.draw(lateNormRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    assertCleanRecorder(lateNormRec, 'norm late t=360ms');
    expect(findBodyFissurePolylines(lateNormRec, pos).length).toBe(0);
    expect(findBodyCollapseBrackets(lateNormRec, pos).length).toBe(0);

    const groundY = pos.y + 30;
    const rsCleaveSegs = rsRec1.strokeSegments.filter(
      (s) => Math.abs(s.x0 - s.x1) > 0.5 && Math.abs(s.y0 - groundY) < 40 && Math.abs(s.y1 - groundY) < 40,
    );
    expect(rsCleaveSegs.length).toBe(16);

    // Final 16*4 vertices remain the rising motes with 0 horizontal sway in reducedStimulus
    rsDir.update(0.16);
    const rsRec2 = createDefeatRecorder();
    rsDir.draw(rsRec2.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    assertCleanRecorder(rsRec2, 'rs t=220ms');

    const moteVerts1 = rsRec1.pathVertices.slice(-16 * 4);
    const moteVerts2 = rsRec2.pathVertices.slice(-16 * 4);
    const moteXs1 = Array.from({ length: 16 }, (_, idx) => Number(moteVerts1[idx * 4]!.x.toFixed(3)));
    const moteXs2 = Array.from({ length: 16 }, (_, idx) => Number(moteVerts2[idx * 4]!.x.toFixed(3)));
    expect(moteXs2).toEqual(moteXs1);
    for (const p of rsRec1.paints.slice(-16)) {
      expect(p.effectiveAlpha).toBeLessThanOrEqual(0.551);
    }
  });
});
