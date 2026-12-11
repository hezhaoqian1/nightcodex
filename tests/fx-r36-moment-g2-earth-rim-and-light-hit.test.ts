import { describe, expect, it, vi } from 'vitest';
import { BATTLE_STAGE_SLOTS, VIEWPORT, type Point2D } from '../src/render/coords';
import type { SkillVisualTier } from '../src/render/fxSkillCatalog';
import { ELEMENT_COLORS, PALETTE, hexToRgb, type ElementId } from '../src/render/palette';
import { BattleVfxDirector } from '../src/render/vfx';
import {
  WARM_IVORY_GLOW,
  drawEarthStrike,
  drawElementProjectile,
  drawMetalStrike,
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
}

interface RecordedSeg {
  readonly x0: number;
  readonly y0: number;
  readonly x1: number;
  readonly y1: number;
}

interface RecordedPaint {
  readonly op: 'fill' | 'stroke';
  readonly pathId: number;
  readonly style: string;
  readonly lineWidth: number;
  readonly effectiveAlpha: number;
  readonly pts: readonly Point2D[];
  readonly segs: readonly RecordedSeg[];
  readonly hadArc: boolean;
  readonly hadEllipse: boolean;
  readonly hadQuad: boolean;
  readonly hadBezier: boolean;
}

interface G2Recorder {
  readonly ctx: CanvasRenderingContext2D;
  readonly opNames: string[];
  readonly paints: RecordedPaint[];
  readonly strokes: RecordedPaint[];
  readonly fills: RecordedPaint[];
  readonly worldPts: Point2D[];
  readonly arcs: Array<{ readonly worldX: number; readonly worldY: number; readonly worldR: number }>;
  readonly ellipses: Array<{
    readonly worldX: number;
    readonly worldY: number;
    readonly worldRx: number;
    readonly worldRy: number;
  }>;
  readonly rotations: number[];
  readonly lineWidths: number[];
  readonly nonFinite: string[];
  readonly beziers: () => number;
  readonly quadratics: () => number;
  readonly arcCount: () => number;
  readonly ellipseCount: () => number;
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

function createRecorder(minimal = false): G2Recorder {
  const opNames: string[] = [];
  const paints: RecordedPaint[] = [];
  const strokes: RecordedPaint[] = [];
  const fills: RecordedPaint[] = [];
  const worldPts: Point2D[] = [];
  const arcs: Array<{ readonly worldX: number; readonly worldY: number; readonly worldR: number }> = [];
  const ellipses: Array<{
    readonly worldX: number;
    readonly worldY: number;
    readonly worldRx: number;
    readonly worldRy: number;
  }> = [];
  const rotations: number[] = [];
  const lineWidths: number[] = [];
  const nonFinite: string[] = [];

  let depth = 0;
  let minDepth = 0;
  let bezierCount = 0;
  let quadCount = 0;
  let arcTotal = 0;
  let ellipseTotal = 0;
  let pathId = 0;
  let curPts: Point2D[] = [];
  let curSegs: RecordedSeg[] = [];
  let curX = 0;
  let curY = 0;
  let hasCur = false;
  let curArc = false;
  let curEllipse = false;
  let curQuad = false;
  let curBezier = false;

  let m: AffineMatrix = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };
  let state: CanvasState = {
    fillStyle: PALETTE.inkDeep,
    strokeStyle: PALETTE.inkDeep,
    globalAlpha: 1,
    lineWidth: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
  };
  const stack: Array<{ state: CanvasState; mat: AffineMatrix }> = [];

  const toWorld = (x: number, y: number): Point2D => ({
    x: m.a * x + m.c * y + m.e,
    y: m.b * x + m.d * y + m.f,
  });

  const checkFinite = (label: string, vals: readonly number[]): void => {
    for (let i = 0; i < vals.length; i += 1) {
      if (!Number.isFinite(vals[i])) {
        nonFinite.push(`${label}[${i}]=${String(vals[i])}`);
      }
    }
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
    font: '12px sans-serif',
    textAlign: 'center',
    textBaseline: 'middle',
    miterLimit: 10,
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
      curPts = [];
      curSegs = [];
      hasCur = false;
      curArc = false;
      curEllipse = false;
      curQuad = false;
      curBezier = false;
      opNames.push('beginPath');
    },
    closePath(): void {
      opNames.push('closePath');
    },
    moveTo(x: number, y: number): void {
      checkFinite('moveTo', [x, y]);
      const p = toWorld(x, y);
      worldPts.push(p);
      curPts.push(p);
      curX = p.x;
      curY = p.y;
      hasCur = true;
      opNames.push('moveTo');
    },
    lineTo(x: number, y: number): void {
      checkFinite('lineTo', [x, y]);
      const p = toWorld(x, y);
      worldPts.push(p);
      curPts.push(p);
      if (hasCur) {
        curSegs.push({ x0: curX, y0: curY, x1: p.x, y1: p.y });
      }
      curX = p.x;
      curY = p.y;
      hasCur = true;
      opNames.push('lineTo');
    },
    arc(x: number, y: number, r: number, sa: number, ea: number): void {
      checkFinite('arc', [x, y, r, sa, ea]);
      arcTotal += 1;
      curArc = true;
      const c = toWorld(x, y);
      const sf = Math.max(Math.hypot(m.a, m.b), Math.hypot(m.c, m.d));
      arcs.push({ worldX: c.x, worldY: c.y, worldR: r * sf });
      opNames.push('arc');
    },
    stroke(): void {
      lineWidths.push(state.lineWidth);
      const rec: RecordedPaint = {
        op: 'stroke',
        pathId,
        style: state.strokeStyle,
        lineWidth: Number(state.lineWidth.toFixed(4)),
        effectiveAlpha: Number((state.globalAlpha * parseAlpha(state.strokeStyle)).toFixed(5)),
        pts: curPts.slice(),
        segs: curSegs.slice(),
        hadArc: curArc,
        hadEllipse: curEllipse,
        hadQuad: curQuad,
        hadBezier: curBezier,
      };
      paints.push(rec);
      strokes.push(rec);
      opNames.push('stroke');
    },
    fill(): void {
      const rec: RecordedPaint = {
        op: 'fill',
        pathId,
        style: state.fillStyle,
        lineWidth: Number(state.lineWidth.toFixed(4)),
        effectiveAlpha: Number((state.globalAlpha * parseAlpha(state.fillStyle)).toFixed(5)),
        pts: curPts.slice(),
        segs: curSegs.slice(),
        hadArc: curArc,
        hadEllipse: curEllipse,
        hadQuad: curQuad,
        hadBezier: curBezier,
      };
      paints.push(rec);
      fills.push(rec);
      opNames.push('fill');
    },
    rect(): void {},
    clip(): void {},
    fillRect(): void {},
    strokeRect(): void {},
    clearRect(): void {},
    fillText(): void {},
    strokeText(): void {},
    measureText: (t: string) => ({ width: t.length * 10 }),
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
      ellipseTotal += 1;
      curEllipse = true;
      const c = toWorld(x, y);
      const sx = Math.hypot(m.a, m.b);
      const sy = Math.hypot(m.c, m.d);
      ellipses.push({ worldX: c.x, worldY: c.y, worldRx: rx * sx, worldRy: ry * sy });
      opNames.push('ellipse');
    };
    ctxObj.quadraticCurveTo = (cx: number, cy: number, x: number, y: number) => {
      checkFinite('quadraticCurveTo', [cx, cy, x, y]);
      quadCount += 1;
      curQuad = true;
      const p = toWorld(x, y);
      worldPts.push(p);
      curPts.push(p);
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
      bezierCount += 1;
      curBezier = true;
      const p = toWorld(x, y);
      worldPts.push(p);
      curPts.push(p);
      opNames.push('bezierCurveTo');
    };
    ctxObj.setLineDash = () => {};
  }

  return {
    ctx: ctxObj as unknown as CanvasRenderingContext2D,
    opNames,
    paints,
    strokes,
    fills,
    worldPts,
    arcs,
    ellipses,
    rotations,
    lineWidths,
    nonFinite,
    beziers: () => bezierCount,
    quadratics: () => quadCount,
    arcCount: () => arcTotal,
    ellipseCount: () => ellipseTotal,
    saveDepth: () => depth,
    minSaveDepth: () => minDepth,
  };
}

function geometryAndWidthSignature(rec: G2Recorder): string {
  const fmt = (n: number): string => (Object.is(n, -0) ? '0.000' : n.toFixed(3));
  return JSON.stringify({
    ops: rec.opNames,
    pts: rec.worldPts.map((p) => `${fmt(p.x)},${fmt(p.y)}`),
    arcs: rec.arcs.map((a) => `${fmt(a.worldX)},${fmt(a.worldY)},${fmt(a.worldR)}`),
    ell: rec.ellipses.map((e) => `${fmt(e.worldX)},${fmt(e.worldY)},${fmt(e.worldRx)},${fmt(e.worldRy)}`),
    rot: rec.rotations.map((r) => fmt(r)),
    lw: rec.lineWidths.map((w) => fmt(w)),
  });
}

function collectBounds(rec: G2Recorder): {
  readonly minX: number;
  readonly maxX: number;
  readonly minY: number;
  readonly maxY: number;
} {
  let minX = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  for (const p of rec.worldPts) {
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
  }
  for (const a of rec.arcs) {
    if (a.worldX - a.worldR < minX) minX = a.worldX - a.worldR;
    if (a.worldX + a.worldR > maxX) maxX = a.worldX + a.worldR;
    if (a.worldY - a.worldR < minY) minY = a.worldY - a.worldR;
    if (a.worldY + a.worldR > maxY) maxY = a.worldY + a.worldR;
  }
  for (const el of rec.ellipses) {
    if (el.worldX - el.worldRx < minX) minX = el.worldX - el.worldRx;
    if (el.worldX + el.worldRx > maxX) maxX = el.worldX + el.worldRx;
    if (el.worldY - el.worldRy < minY) minY = el.worldY - el.worldRy;
    if (el.worldY + el.worldRy > maxY) maxY = el.worldY + el.worldRy;
  }
  return { minX, maxX, minY, maxY };
}

function assertClean(rec: G2Recorder, label: string): void {
  expect(rec.saveDepth(), `${label}: balanced save/restore`).toBe(0);
  expect(rec.minSaveDepth(), `${label}: no save underflow`).toBe(0);
  expect(rec.nonFinite, `${label}: zero non-finite coords`).toEqual([]);
  for (const p of rec.paints) {
    expect(isHexStyle(p.style, '#FFFFFF'), `${label}: zero #FFFFFF`).toBe(false);
    expect(isHexStyle(p.style, '#000000'), `${label}: zero #000000`).toBe(false);
  }
}

function makeEffect(
  element: ElementId,
  overrides: Partial<ElementalEffectView> = {},
): ElementalEffectView {
  const anchor = overrides.isBackRow ? BATTLE_STAGE_SLOTS.foeBackSlots[0] : BATTLE_STAGE_SLOTS.foeFront;
  return {
    ageMs: 55,
    durationMs: 220,
    x: anchor.x,
    y: anchor.y,
    sourceX: BATTLE_STAGE_SLOTS.allyFront.x,
    sourceY: BATTLE_STAGE_SLOTS.allyFront.y,
    color: ELEMENT_COLORS[element],
    secondaryColor: PALETTE.amberBright,
    angle: 0,
    scale: overrides.isBackRow ? 0.74 : 0.96,
    seedPhase: 0.4,
    isHeavy: false,
    element,
    skillTier: 'light',
    isDetonate: false,
    isBackRow: false,
    isCrit: false,
    isDisadvantage: false,
    suppressCoreFlare: true,
    arcCurvature: 0,
    ...overrides,
  };
}

describe('[R36] Moment G2 — Earth Dark-Floor Rim Highlight & Light Cross-Row Projectile/Strike Readability', () => {
  const optsFull: ElementalDrawOptions = getElementalDrawOptions(false, false);
  const optsStim: ElementalDrawOptions = getElementalDrawOptions(false, true);
  const optsRm: ElementalDrawOptions = getElementalDrawOptions(true, false);
  const optsBoth: ElementalDrawOptions = getElementalDrawOptions(true, true);

  it('drawEarthStrike: adds high-contrast warm sand-gold crater-lip rim, monolith shoulder bevel, and radiating fissure bevel highlights on light & disadvantage while preserving hierarchy and calm contracts', () => {
    const tiers: readonly SkillVisualTier[] = ['light', 'heavy', 'ultimate'];
    const expectedCracks: Record<SkillVisualTier, number> = { light: 5, heavy: 6, ultimate: 8 };
    const tierFissureBevels: number[] = [];
    const tierBevelWidths: number[] = [];
    const tierDrawCounts: number[] = [];

    for (const isBackRow of [false, true] as const) {
      const groundY = isBackRow ? 22 : 28;
      // 1. Disadvantage & neutral light Earth strikes crack open the dark floor visibly
      for (const isDisadvantage of [false, true] as const) {
        const eff = makeEffect('earth', {
          skillTier: 'light',
          isHeavy: false,
          isBackRow,
          isDisadvantage,
          suppressCoreFlare: true,
        });
        const rec = createRecorder(false);
        drawEarthStrike(rec.ctx, eff, 0.2, 0.55, 0.92, optsFull);
        assertClean(rec, `earth light back=${String(isBackRow)} dis=${String(isDisadvantage)}`);

        // Strictly angular: 0 curves, 0 #FFF6DF
        expect(rec.beziers()).toBe(0);
        expect(rec.quadratics()).toBe(0);
        expect(rec.paints.filter((p) => isHexStyle(p.style, WARM_IVORY_GLOW))).toHaveLength(0);

        // Warm sand-gold (PALETTE.amberBright) + warm ochre-gold (PALETTE.amberPrimary) fissure inner bevels
        // starting at (0, groundY) on independent pathIds (ALL 5 radiating fissures covered on light & disadvantage!)
        const fissureBevels = rec.strokes.filter(
          (s) =>
            (isHexStyle(s.style, PALETTE.amberBright) || isHexStyle(s.style, PALETTE.amberPrimary)) &&
            s.pts.length >= 3 &&
            Math.abs(s.pts[0]!.x) < 0.01 &&
            Math.abs(s.pts[0]!.y - groundY) < 0.01,
        );
        expect(
          fissureBevels.length,
          `earth light (back=${String(isBackRow)}, dis=${String(isDisadvantage)}) must emit >= 5 warm mineral fissure inner bevels`,
        ).toBeGreaterThanOrEqual(5);

        // At least 3 primary fissures gleam in warm sand-gold PALETTE.amberBright with >= 5.0:1 contrast vs #101724
        const brightFissureBevels = fissureBevels.filter((s) => isHexStyle(s.style, PALETTE.amberBright));
        expect(
          brightFissureBevels.length,
          `earth light (back=${String(isBackRow)}, dis=${String(isDisadvantage)}) must emit >= 3 PALETTE.amberBright primary fissure bevels`,
        ).toBeGreaterThanOrEqual(3);
        const bestFissureContrast = Math.max(
          ...brightFissureBevels.map((s) => compositeContrastVsFloor(s.style, s.effectiveAlpha)),
        );
        expect(
          bestFissureContrast,
          `earth fissure sand-gold bevel contrast vs #101724 (dis=${String(isDisadvantage)})`,
        ).toBeGreaterThanOrEqual(isDisadvantage ? 5.0 : 7.5);

        // Chiseled warm sand-gold crater-lip polygonal rim inside the ground shockwave ellipse (>= 8 vertices, closed)
        const craterLipRim = rec.strokes.find(
          (s) => isHexStyle(s.style, PALETTE.amberBright) && s.pts.length >= 8 && !s.hadEllipse && !s.hadArc,
        );
        expect(
          craterLipRim,
          `earth light (back=${String(isBackRow)}, dis=${String(isDisadvantage)}) must emit chiseled PALETTE.amberBright crater-lip rim`,
        ).toBeDefined();
        expect(
          compositeContrastVsFloor(craterLipRim!.style, craterLipRim!.effectiveAlpha),
          `crater-lip rim contrast vs #101724 (dis=${String(isDisadvantage)})`,
        ).toBeGreaterThanOrEqual(isDisadvantage ? 5.0 : 7.5);

        // Counter-side warm ochre-gold (PALETTE.amberPrimary) monolith shoulder rim lifts the shadow edge off the dark floor
        const shoulderOchreRim = rec.strokes.find(
          (s) => isHexStyle(s.style, PALETTE.amberPrimary) && s.pts.length === 2,
        );
        expect(
          shoulderOchreRim,
          `earth light (back=${String(isBackRow)}, dis=${String(isDisadvantage)}) must emit PALETTE.amberPrimary monolith counter-shoulder rim`,
        ).toBeDefined();
      }
    }

    // 2. Strict effectiveness hierarchy: disadvantage < neutral < advantage
    {
      const disRec = createRecorder();
      const neuRec = createRecorder();
      const advRec = createRecorder();
      drawEarthStrike(
        disRec.ctx,
        makeEffect('earth', { skillTier: 'heavy', isHeavy: true, isDisadvantage: true }),
        0.2,
        0.55,
        0.92,
        optsFull,
      );
      drawEarthStrike(
        neuRec.ctx,
        makeEffect('earth', { skillTier: 'heavy', isHeavy: true, isDisadvantage: false }),
        0.2,
        0.55,
        0.92,
        optsFull,
      );
      drawEarthStrike(
        advRec.ctx,
        makeEffect('earth', {
          skillTier: 'heavy',
          isHeavy: true,
          isDisadvantage: false,
          color: PALETTE.amberBright,
        }),
        0.2,
        0.55,
        0.92,
        optsFull,
      );

      const peakAmber = (r: G2Recorder): number =>
        Math.max(0, ...r.strokes.filter((s) => isHexStyle(s.style, PALETTE.amberBright)).map((s) => s.effectiveAlpha));
      expect(peakAmber(disRec), 'disadvantage Earth amber rim < neutral').toBeLessThan(peakAmber(neuRec) * 0.8);
      expect(advRec.strokes.length, 'advantage Earth adds forward breakthrough (+2 strokes)').toBe(
        neuRec.strokes.length + 2,
      );
    }

    // 3. Strict tier hierarchy: light < heavy < ultimate (fissure bevel counts, widths, total draws)
    for (const tier of tiers) {
      const eff = makeEffect('earth', {
        skillTier: tier,
        isHeavy: tier !== 'light',
        isDetonate: tier === 'ultimate',
        scale: 1.0,
      });
      const rec = createRecorder();
      drawEarthStrike(rec.ctx, eff, 0.2, 0.55, 0.92, optsFull);
      assertClean(rec, `earth tier=${tier}`);

      const fissureBevels = rec.strokes.filter(
        (s) =>
          (isHexStyle(s.style, PALETTE.amberBright) || isHexStyle(s.style, PALETTE.amberPrimary)) &&
          s.pts.length >= 3 &&
          Math.abs(s.pts[0]!.x) < 0.01 &&
          Math.abs(s.pts[0]!.y - 28) < 0.01,
      );
      expect(fissureBevels.length, `earth ${tier} fissure bevels`).toBe(expectedCracks[tier]);
      tierFissureBevels.push(fissureBevels.length);
      tierBevelWidths.push(Math.max(...fissureBevels.map((s) => s.lineWidth)));
      tierDrawCounts.push(rec.strokes.length + rec.fills.length);
    }
    expect(tierFissureBevels[0]!).toBeLessThan(tierFissureBevels[1]!);
    expect(tierFissureBevels[1]!).toBeLessThan(tierFissureBevels[2]!);
    expect(tierBevelWidths[0]!).toBeLessThan(tierBevelWidths[1]!);
    expect(tierBevelWidths[1]!).toBeLessThan(tierBevelWidths[2]!);
    expect(tierDrawCounts[0]!).toBeLessThan(tierDrawCounts[1]!);
    expect(tierDrawCounts[1]!).toBeLessThan(tierDrawCounts[2]!);

    // 4. Extreme scale = 3.0 HUD clearances & calm/parity/minimal/zero-Map.set invariants
    for (const anchor of [
      BATTLE_STAGE_SLOTS.foeFront,
      ...BATTLE_STAGE_SLOTS.foeBackSlots,
      BATTLE_STAGE_SLOTS.allyBackSlots[1],
    ]) {
      const isBackRow = anchor.x <= 320 || anchor.x >= 900;
      const giant = makeEffect('earth', {
        x: anchor.x,
        y: anchor.y,
        isBackRow,
        scale: 3.0,
        skillTier: 'ultimate',
        isHeavy: true,
        isDetonate: true,
      });
      const rec = createRecorder();
      rec.ctx.save();
      rec.ctx.translate(anchor.x, anchor.y);
      drawEarthStrike(rec.ctx, giant, 0.05, 1.0, 0.95, optsFull);
      rec.ctx.restore();
      assertClean(rec, `earth giant (${anchor.x},${anchor.y})`);
      const b = collectBounds(rec);
      if (anchor.x >= 900) {
        expect(b.minY, 'earth back-row clears y=288').toBeGreaterThan(288);
        expect(b.maxY, 'earth back-row clears y=384').toBeLessThan(384);
        expect(b.minX, 'earth back-row clears x=910').toBeGreaterThan(910);
      } else if (anchor.x <= 320) {
        expect(b.maxY, 'earth allyBack[1] clears y=370').toBeLessThan(370);
      } else {
        expect(b.minY, 'earth front-row clears y=219').toBeGreaterThan(219);
        expect(b.maxY, 'earth front-row clears y=382').toBeLessThan(382);
      }
    }

    // Calm modes: 0 #FFF6DF, steady===live, OPTS_BOTH===OPTS_MOTION, comfortFills===fullFills, frozen geom/lw, minimal mock
    const calmBase = makeEffect('earth', { skillTier: 'light', isDisadvantage: true, scale: 0.96 });
    const fullRec = createRecorder();
    const stimSteady = createRecorder();
    const stimLive = createRecorder();
    const stimLate = createRecorder();
    const rmRec = createRecorder();
    const bothRec = createRecorder();
    const minRec = createRecorder(true);

    drawEarthStrike(fullRec.ctx, { ...calmBase, suppressCoreFlare: false }, 0.2, 0.48, 0.92, optsFull);
    drawEarthStrike(stimSteady.ctx, { ...calmBase, suppressCoreFlare: false }, 0.2, 0.48, 0.92, optsStim);
    drawEarthStrike(stimLive.ctx, { ...calmBase, suppressCoreFlare: true }, 0.2, 0.48, 0.92, optsStim);
    drawEarthStrike(stimLate.ctx, { ...calmBase, suppressCoreFlare: false }, 0.7, 0.97, 0.45, optsStim);
    drawEarthStrike(rmRec.ctx, { ...calmBase, suppressCoreFlare: false }, 0.2, 0.48, 0.92, optsRm);
    drawEarthStrike(bothRec.ctx, { ...calmBase, suppressCoreFlare: true }, 0.2, 0.48, 0.92, optsBoth);
    drawEarthStrike(minRec.ctx, calmBase, 0.2, 0.48, 0.92, optsFull);

    assertClean(minRec, 'earth minimal mock');
    expect(stimSteady.fills.length).toBe(fullRec.fills.length);
    expect(stimLive.paints).toEqual(stimSteady.paints);
    expect(bothRec.paints).toEqual(rmRec.paints);
    expect(geometryAndWidthSignature(stimLate)).toBe(geometryAndWidthSignature(stimSteady));
    for (const rec of [stimSteady, stimLive, rmRec, bothRec]) {
      expect(rec.paints.filter((p) => isHexStyle(p.style, WARM_IVORY_GLOW))).toHaveLength(0);
    }
    for (const f of bothRec.fills) {
      expect(f.effectiveAlpha).toBeLessThanOrEqual(0.25 + 1e-4);
    }
  });

  it('drawElementProjectile("metal"): upgrades light cross-row shaft core silhouette with high-contrast mineral dual-rail bevel & diamond tip across straight & curved paths with 0 curves/arcs and strict light < heavy < ultimate', () => {
    const tiers: readonly SkillVisualTier[] = ['light', 'heavy', 'ultimate'];
    const tierSpineWidths: number[] = [];
    const tierInkWidths: number[] = [];

    for (const tier of tiers) {
      const beamCount = tier === 'ultimate' ? 3 : 2;
      for (const isBackRow of [false, true] as const) {
        const target = isBackRow ? BATTLE_STAGE_SLOTS.foeBackSlots[0] : BATTLE_STAGE_SLOTS.foeFront;
        // Plain light [J] cross-row hits have suppressCoreFlare: true; sample at peak flight (ageMs=24, durationMs=165)
        const straightEff = makeEffect('metal', {
          ageMs: 24,
          durationMs: 165,
          x: target.x,
          y: target.y,
          isBackRow,
          scale: isBackRow ? 0.74 : 1.0,
          skillTier: tier,
          isHeavy: tier !== 'light',
          isDetonate: tier === 'ultimate',
          suppressCoreFlare: tier === 'light',
          arcCurvature: 0,
        });
        const rec = createRecorder(false);
        drawElementProjectile(rec.ctx, straightEff, optsFull);
        assertClean(rec, `metal proj straight ${tier} back=${String(isBackRow)}`);

        // Subordinate projectile peak alpha cap <= 0.82 preserved ([8d9efd84 P1-1])
        expect(Math.max(0, ...rec.paints.map((p) => p.effectiveAlpha))).toBeLessThanOrEqual(0.82);

        // Hard Metal invariant: strictly 0 curves & 0 arcs
        expect(rec.beziers()).toBe(0);
        expect(rec.quadratics()).toBe(0);
        expect(rec.arcCount()).toBe(0);

        // Exact beam fills & inkDeep outlines preserved (fx-r26 contract)
        expect(rec.fills.length).toBe(beamCount);
        const inkOutlines = rec.strokes.filter((s) => isHexStyle(s.style, PALETTE.inkDeep));
        expect(inkOutlines.length).toBe(beamCount);
        for (const ink of inkOutlines) {
          expect(ink.lineWidth).toBeGreaterThanOrEqual(1.5);
        }

        // Crisp high-contrast mineral dual-rail bevel + diamond tip + shaft spine strokes
        // (1 per beam: PALETTE.textPrimary on even beams, PALETTE.amberBright on odd beam)
        const mineralShaftSpines = rec.strokes.filter(
          (s) =>
            (isHexStyle(s.style, PALETTE.textPrimary) || isHexStyle(s.style, PALETTE.amberBright)) &&
            s.segs.length >= 6,
        );
        expect(
          mineralShaftSpines.length,
          `metal straight ${tier} (back=${String(isBackRow)}) must emit 1 dual-rail bevel + diamond tip mineral stroke per beam`,
        ).toBe(beamCount);

        const primaryShaft = mineralShaftSpines.find((s) => isHexStyle(s.style, PALETTE.textPrimary));
        expect(primaryShaft, `metal straight ${tier} even beam uses crisp PALETTE.textPrimary bevel/spine`).toBeDefined();
        expect(
          compositeContrastVsFloor(primaryShaft!.style, primaryShaft!.effectiveAlpha),
          `metal ${tier} peak cross-row shaft contrast vs #101724 floor`,
        ).toBeGreaterThanOrEqual(7.5);

        // Even mid-decay at t=0.25 retains >= 4.5:1 WCAG AA contrast against dark navy floor
        const decayRec = createRecorder(false);
        drawElementProjectile(decayRec.ctx, { ...straightEff, ageMs: 55, durationMs: 220 }, optsFull);
        const decayPrimary = decayRec.strokes.find(
          (s) => isHexStyle(s.style, PALETTE.textPrimary) && s.segs.length >= 6,
        );
        expect(decayPrimary).toBeDefined();
        expect(compositeContrastVsFloor(decayPrimary!.style, decayPrimary!.effectiveAlpha)).toBeGreaterThanOrEqual(4.5);

        if (!isBackRow) {
          tierSpineWidths.push(primaryShaft!.lineWidth);
          tierInkWidths.push(inkOutlines[0]!.lineWidth);
        }

        // Curved cross-row metal projectile: 0 curves/arcs + crisp PALETTE.textPrimary beveled spearhead ridge
        const curvedRec = createRecorder(false);
        drawElementProjectile(curvedRec.ctx, { ...straightEff, arcCurvature: 28 }, optsFull);
        assertClean(curvedRec, `metal proj curved ${tier} back=${String(isBackRow)}`);
        expect(curvedRec.beziers()).toBe(0);
        expect(curvedRec.quadratics()).toBe(0);
        expect(curvedRec.arcCount()).toBe(0);
        const curvedTipRidge = curvedRec.strokes.find(
          (s) => isHexStyle(s.style, PALETTE.textPrimary) && s.segs.length >= 3,
        );
        expect(
          curvedTipRidge,
          `metal curved ${tier} (back=${String(isBackRow)}) must emit crisp PALETTE.textPrimary spearhead bevel ridge`,
        ).toBeDefined();

        // Calm parity: steady vs live reducedStimulus 1:1, 0 #FFF6DF, comfortFills === fullFills, frozen geometry
        const fullUnsup = createRecorder();
        const steadyStim = createRecorder();
        const liveStim = createRecorder();
        const lateStim = createRecorder();
        const rmRec = createRecorder();
        const bothRec = createRecorder();
        const minRec = createRecorder(true);

        drawElementProjectile(fullUnsup.ctx, { ...straightEff, suppressCoreFlare: false }, optsFull);
        drawElementProjectile(steadyStim.ctx, { ...straightEff, suppressCoreFlare: false }, optsStim);
        drawElementProjectile(liveStim.ctx, { ...straightEff, suppressCoreFlare: true }, optsStim);
        drawElementProjectile(
          lateStim.ctx,
          { ...straightEff, ageMs: 155, durationMs: 220, suppressCoreFlare: false },
          optsStim,
        );
        drawElementProjectile(rmRec.ctx, { ...straightEff, suppressCoreFlare: false }, optsRm);
        drawElementProjectile(bothRec.ctx, { ...straightEff, suppressCoreFlare: true }, optsBoth);
        drawElementProjectile(minRec.ctx, straightEff, optsFull);

        assertClean(minRec, `metal proj minimal ${tier}`);
        expect(minRec.beziers() + minRec.quadratics() + minRec.arcCount()).toBe(0);
        expect(steadyStim.fills.length).toBe(fullUnsup.fills.length);
        expect(liveStim.paints).toEqual(steadyStim.paints);
        expect(geometryAndWidthSignature(liveStim)).toBe(geometryAndWidthSignature(steadyStim));
        expect(geometryAndWidthSignature(lateStim)).toBe(geometryAndWidthSignature(steadyStim));
        expect(bothRec.paints).toEqual(rmRec.paints);
        for (const calmRec of [steadyStim, liveStim, rmRec, bothRec]) {
          expect(calmRec.paints.filter((p) => isHexStyle(p.style, WARM_IVORY_GLOW))).toHaveLength(0);
        }
      }
    }

    // Strict light < heavy < ultimate width escalation
    expect(tierSpineWidths[0]!).toBeLessThan(tierSpineWidths[1]!);
    expect(tierSpineWidths[1]!).toBeLessThan(tierSpineWidths[2]!);
    expect(tierInkWidths[0]!).toBeLessThan(tierInkWidths[1]!);
    expect(tierInkWidths[1]!).toBeLessThan(tierInkWidths[2]!);
  });

  it('drawMetalStrike: adds restrained outward angular graze spark needles on light & back-row strikes with 0 curves/arcs, strict HUD clearances, hierarchy, calm parity, and zero Map.set churn', () => {
    const tiers: readonly SkillVisualTier[] = ['light', 'heavy', 'ultimate'];
    const expectedNeedles: Record<SkillVisualTier, number> = { light: 2, heavy: 3, ultimate: 4 };
    const tierReach: number[] = [];
    const tierWidth: number[] = [];
    const tierSegs: number[] = [];

    // 1. Light back-row [J] hit (s = 0.74, suppressCoreFlare = true) visibly kisses past sprite perimeter
    for (const isBackRow of [false, true] as const) {
      const anchor = isBackRow ? BATTLE_STAGE_SLOTS.foeBackSlots[0] : BATTLE_STAGE_SLOTS.foeFront;
      const eff = makeEffect('metal', {
        x: anchor.x,
        y: anchor.y,
        isBackRow,
        scale: isBackRow ? 0.74 : 0.92,
        skillTier: 'light',
        isHeavy: false,
        suppressCoreFlare: true,
      });
      const rec = createRecorder();
      rec.ctx.save();
      rec.ctx.translate(anchor.x, anchor.y);
      drawMetalStrike(rec.ctx, eff, 0.2, 0.45, 0.95, optsFull);
      rec.ctx.restore();
      assertClean(rec, `metal strike light back=${String(isBackRow)}`);

      // Hard Metal invariant: 0 beziers, 0 quads, 0 arcs, 0 ellipses
      expect(rec.beziers()).toBe(0);
      expect(rec.quadratics()).toBe(0);
      expect(rec.arcCount()).toBe(0);
      expect(rec.ellipseCount()).toBe(0);

      // Outward angular graze spark needles: inkDeep-backed PALETTE.textPrimary (2 needles = 4 straight segments on light)
      const grazeStroke = rec.strokes.find(
        (s, i) =>
          i > 0 &&
          s.pathId === rec.strokes[i - 1]!.pathId &&
          isHexStyle(rec.strokes[i - 1]!.style, PALETTE.inkDeep) &&
          isHexStyle(s.style, PALETTE.textPrimary) &&
          rec.strokes[i - 1]!.lineWidth > s.lineWidth,
      );
      expect(
        grazeStroke,
        `metal strike light (back=${String(isBackRow)}) must emit inkDeep-backed PALETTE.textPrimary outward graze spark needles`,
      ).toBeDefined();
      expect(grazeStroke!.segs.length).toBe(4);
      expect(compositeContrastVsFloor(grazeStroke!.style, grazeStroke!.effectiveAlpha)).toBeGreaterThanOrEqual(9.5);

      const maxGrazeR = Math.max(
        ...grazeStroke!.pts.map((p) => Math.hypot(p.x - anchor.x, p.y - anchor.y)),
      );
      expect(
        maxGrazeR,
        `metal light graze needles reach past sprite silhouette (back=${String(isBackRow)})`,
      ).toBeGreaterThanOrEqual(isBackRow ? 34 : 46);
      expect(maxGrazeR).toBeLessThanOrEqual(isBackRow ? 43.51 : 67.51);

      // HUD clearance check on light back-row & front-row
      const b = collectBounds(rec);
      if (isBackRow) {
        expect(b.minY).toBeGreaterThan(288);
        expect(b.maxY).toBeLessThan(384);
        expect(b.minX).toBeGreaterThan(910);
      } else {
        expect(b.minY).toBeGreaterThan(219);
        expect(b.maxY).toBeLessThan(382);
      }
    }

    // 2. Strict tier hierarchy: light < heavy < ultimate (needle segments, radial reach, lineWidth)
    for (const tier of tiers) {
      const eff = makeEffect('metal', {
        skillTier: tier,
        isHeavy: tier !== 'light',
        isDetonate: tier === 'ultimate',
        scale: 1.0,
        suppressCoreFlare: tier === 'light',
      });
      const rec = createRecorder();
      drawMetalStrike(rec.ctx, eff, 0.2, 0.45, 0.95, optsFull);
      assertClean(rec, `metal strike tier=${tier}`);
      const graze = rec.strokes.find((s) => isHexStyle(s.style, PALETTE.textPrimary));
      expect(graze, `metal strike ${tier} emits graze needles`).toBeDefined();
      expect(graze!.segs.length).toBe(expectedNeedles[tier] * 2);
      tierSegs.push(graze!.segs.length);
      tierWidth.push(graze!.lineWidth);
      tierReach.push(Math.max(...graze!.pts.map((p) => Math.hypot(p.x, p.y))));
    }
    expect(tierSegs[0]!).toBeLessThan(tierSegs[1]!);
    expect(tierSegs[1]!).toBeLessThan(tierSegs[2]!);
    expect(tierWidth[0]!).toBeLessThan(tierWidth[1]!);
    expect(tierWidth[1]!).toBeLessThan(tierWidth[2]!);
    expect(tierReach[0]!).toBeLessThan(tierReach[1]!);
    expect(tierReach[1]!).toBeLessThan(tierReach[2]!);

    // 3. Extreme stress scale = 3.0 + tilt = ±0.34 across all front/back slots: HUD clearances & maxRadial <= 44 (back)
    for (const tilt of [0, -0.34, 0.34] as const) {
      for (const anchor of [
        BATTLE_STAGE_SLOTS.foeFront,
        ...BATTLE_STAGE_SLOTS.foeBackSlots,
        BATTLE_STAGE_SLOTS.allyBackSlots[1],
      ]) {
        const isBackRow = anchor.x <= 320 || anchor.x >= 900;
        const giant = makeEffect('metal', {
          x: anchor.x,
          y: anchor.y,
          isBackRow,
          scale: 3.0,
          angle: 0.17,
          strikeTiltOffsetRad: tilt,
          skillTier: 'ultimate',
          isHeavy: true,
          isDetonate: true,
          suppressCoreFlare: false,
        });
        const rec = createRecorder();
        rec.ctx.save();
        rec.ctx.translate(anchor.x, anchor.y);
        drawMetalStrike(rec.ctx, giant, 0.2, 1.0, 1.0, optsFull);
        rec.ctx.restore();
        assertClean(rec, `metal giant (${anchor.x},${anchor.y}) tilt=${tilt}`);
        expect(rec.beziers() + rec.quadratics() + rec.arcCount() + rec.ellipseCount()).toBe(0);

        const maxR = Math.max(...rec.worldPts.map((p) => Math.hypot(p.x - anchor.x, p.y - anchor.y)));
        const b = collectBounds(rec);
        if (anchor.x >= 900) {
          expect(maxR, `back-row maxRadial <= 44 (tilt=${tilt})`).toBeLessThanOrEqual(44.01);
          expect(b.minY, `back-row minY > 288 (tilt=${tilt})`).toBeGreaterThan(288);
          expect(b.maxY, `back-row maxY < 384 (tilt=${tilt})`).toBeLessThan(384);
          expect(b.minX, `back-row minX > 910 (tilt=${tilt})`).toBeGreaterThan(910);
          if (anchor.x >= 1150) {
            expect(b.maxX).toBeLessThanOrEqual(VIEWPORT.width - VIEWPORT.safePadding);
          }
        } else if (anchor.x <= 320) {
          expect(maxR).toBeLessThanOrEqual(44.01);
          expect(b.maxY).toBeLessThan(370);
        } else {
          expect(b.minY).toBeGreaterThan(219);
          expect(b.maxY).toBeLessThan(382);
        }
      }
    }

    // 4. Calm parity, comfortFills === fullFills, elMetal stroke contract, minimal mock, and 0 Map.set churn
    const metalLightCrit = makeEffect('metal', {
      skillTier: 'light',
      isHeavy: false,
      isCrit: true,
      scale: 0.96,
    });
    const fullRec = createRecorder();
    const stimSteady = createRecorder();
    const stimLive = createRecorder();
    const stimLate = createRecorder();
    const rmRec = createRecorder();
    const bothRec = createRecorder();
    const minRec = createRecorder(true);

    drawMetalStrike(fullRec.ctx, { ...metalLightCrit, suppressCoreFlare: false }, 0.2, 0.48, 0.95, optsFull);
    drawMetalStrike(stimSteady.ctx, { ...metalLightCrit, suppressCoreFlare: false }, 0.2, 0.48, 0.95, optsStim);
    drawMetalStrike(stimLive.ctx, { ...metalLightCrit, suppressCoreFlare: true }, 0.2, 0.48, 0.95, optsStim);
    drawMetalStrike(stimLate.ctx, { ...metalLightCrit, suppressCoreFlare: false }, 0.7, 0.97, 0.45, optsStim);
    drawMetalStrike(rmRec.ctx, { ...metalLightCrit, suppressCoreFlare: false }, 0.2, 0.48, 0.95, optsRm);
    drawMetalStrike(bothRec.ctx, { ...metalLightCrit, suppressCoreFlare: true }, 0.2, 0.48, 0.95, optsBoth);
    drawMetalStrike(minRec.ctx, metalLightCrit, 0.2, 0.48, 0.95, optsFull);

    assertClean(minRec, 'metal strike minimal mock');
    expect(minRec.beziers() + minRec.quadratics() + minRec.arcCount()).toBe(0);
    expect(stimSteady.fills.length, 'metal comfortFills === fullFills').toBe(fullRec.fills.length);
    expect(stimSteady.strokes.filter((s) => isHexStyle(s.style, PALETTE.elMetal))).toHaveLength(3);
    expect(stimLive.paints).toEqual(stimSteady.paints);
    expect(bothRec.paints).toEqual(rmRec.paints);
    expect(geometryAndWidthSignature(stimLate)).toBe(geometryAndWidthSignature(stimSteady));
    for (const calmRec of [stimSteady, stimLive, rmRec, bothRec]) {
      expect(calmRec.paints.filter((p) => isHexStyle(p.style, WARM_IVORY_GLOW))).toHaveLength(0);
    }

    // Zero Tier-2 WITH_ALPHA_CACHE Map.set churn after warm-up across all Moment G2 renderers
    const earthWarm = makeEffect('earth', { skillTier: 'ultimate', isHeavy: true, isDetonate: true });
    const metalWarm = makeEffect('metal', { skillTier: 'ultimate', isHeavy: true, isDetonate: true });
    const warmRec = createRecorder();
    for (const opts of [optsFull, optsStim, optsRm, optsBoth] as readonly ElementalDrawOptions[]) {
      drawEarthStrike(warmRec.ctx, earthWarm, 0.2, 0.55, 0.92, opts);
      drawElementProjectile(warmRec.ctx, metalWarm, opts);
      drawElementProjectile(warmRec.ctx, { ...metalWarm, arcCurvature: 24 }, opts);
      drawMetalStrike(warmRec.ctx, metalWarm, 0.2, 0.55, 0.92, opts);
    }
    const mapSetSpy = vi.spyOn(Map.prototype, 'set');
    try {
      const hotRec = createRecorder();
      for (const opts of [optsFull, optsStim, optsRm, optsBoth] as readonly ElementalDrawOptions[]) {
        drawEarthStrike(hotRec.ctx, earthWarm, 0.2, 0.55, 0.92, opts);
        drawElementProjectile(hotRec.ctx, metalWarm, opts);
        drawElementProjectile(hotRec.ctx, { ...metalWarm, arcCurvature: 24 }, opts);
        drawMetalStrike(hotRec.ctx, metalWarm, 0.2, 0.55, 0.92, opts);
      }
      expect(mapSetSpy, 'Moment G2 colors must hit Tier-1 PALETTE_ALPHA_TABLES with 0 Map.set churn').not.toHaveBeenCalled();
    } finally {
      mapSetSpy.mockRestore();
    }
  });

  it('end-to-end BattleVfxDirector: light cross-row [J] Metal hit & disadvantage Earth hit emit Moment G2 highlights with 0 #FFF6DF in calm modes and comfortFills === fullFills', () => {
    const makeHit = (id: string, effectiveness: BattleEventView['effectiveness']): BattleEventView => ({
      id,
      kind: 'hit',
      sourceId: 'ally_1',
      targetId: 'foe_2',
      value: effectiveness === 'disadvantage' ? 16 : 28,
      effectiveness,
      label: effectiveness === 'disadvantage' ? '16 阻▼' : '28',
    });

    // 1. Light [J] cross-row Metal hit (allyFront -> foeBackSlots[0])
    const metalFull = new BattleVfxDirector({ reducedMotion: false, reducedStimulus: false });
    const metalComfort = new BattleVfxDirector({ reducedMotion: false, reducedStimulus: true });
    const metalCtx = {
      sourcePos: BATTLE_STAGE_SLOTS.allyFront,
      targetPos: BATTLE_STAGE_SLOTS.foeBackSlots[0],
      element: 'metal' as const,
      skillTier: 'light' as const,
    };
    metalFull.trigger(makeHit('g2_e2e_metal_j', 'neutral'), metalCtx);
    metalComfort.trigger(makeHit('g2_e2e_metal_j', 'neutral'), metalCtx);
    metalFull.update(0.06);
    metalComfort.update(0.06);

    const mfRec = createRecorder();
    const mcRec = createRecorder();
    metalFull.draw(mfRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    metalComfort.draw(mcRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    assertClean(mfRec, 'e2e metal light full');
    assertClean(mcRec, 'e2e metal light comfort');
    expect(mfRec.beziers() + mfRec.quadratics()).toBe(0);
    expect(mfRec.strokes.some((s) => isHexStyle(s.style, PALETTE.textPrimary))).toBe(true);
    expect(mcRec.fills.length, 'e2e metal light comfortFills === fullFills').toBe(mfRec.fills.length);
    expect(mcRec.paints.filter((p) => isHexStyle(p.style, WARM_IVORY_GLOW))).toHaveLength(0);

    // 2. Disadvantage Earth hit (allyFront -> foeFront)
    const earthFull = new BattleVfxDirector({ reducedMotion: false, reducedStimulus: false });
    const earthComfort = new BattleVfxDirector({ reducedMotion: false, reducedStimulus: true });
    const earthCtx = {
      sourcePos: BATTLE_STAGE_SLOTS.allyFront,
      targetPos: BATTLE_STAGE_SLOTS.foeFront,
      element: 'earth' as const,
      skillTier: 'light' as const,
    };
    earthFull.trigger(makeHit('g2_e2e_earth_dis', 'disadvantage'), earthCtx);
    earthComfort.trigger(makeHit('g2_e2e_earth_dis', 'disadvantage'), earthCtx);
    earthFull.update(0.06);
    earthComfort.update(0.06);

    const efRec = createRecorder();
    const ecRec = createRecorder();
    earthFull.draw(efRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    earthComfort.draw(ecRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    assertClean(efRec, 'e2e earth dis full');
    assertClean(ecRec, 'e2e earth dis comfort');
    expect(efRec.strokes.some((s) => isHexStyle(s.style, PALETTE.amberBright))).toBe(true);
    expect(efRec.strokes.some((s) => isHexStyle(s.style, PALETTE.amberPrimary))).toBe(true);
    expect(ecRec.paints.filter((p) => isHexStyle(p.style, WARM_IVORY_GLOW))).toHaveLength(0);
  });
});
