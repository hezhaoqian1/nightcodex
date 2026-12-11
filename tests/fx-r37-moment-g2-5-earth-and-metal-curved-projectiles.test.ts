import { describe, expect, it, vi } from 'vitest';
import { BATTLE_STAGE_SLOTS, VIEWPORT, type Point2D } from '../src/render/coords';
import type { SkillVisualTier } from '../src/render/fxSkillCatalog';
import { ELEMENT_COLORS, PALETTE, hexToRgb, type ElementId } from '../src/render/palette';
import { BattleVfxDirector } from '../src/render/vfx';
import {
  WARM_IVORY_GLOW,
  drawElementProjectile,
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

interface RecordedSample {
  readonly x: number;
  readonly y: number;
  readonly pad: number;
}

interface RecordedPaint {
  readonly op: 'fill' | 'stroke';
  readonly pathId: number;
  readonly style: string;
  readonly lineWidth: number;
  readonly effectiveAlpha: number;
  readonly pts: readonly Point2D[];
  readonly segs: readonly RecordedSeg[];
  readonly closed: boolean;
  readonly hadArc: boolean;
  readonly hadEllipse: boolean;
  readonly hadQuad: boolean;
  readonly hadBezier: boolean;
}

interface G25Recorder {
  readonly ctx: CanvasRenderingContext2D;
  readonly opNames: string[];
  readonly paints: RecordedPaint[];
  readonly strokes: RecordedPaint[];
  readonly fills: RecordedPaint[];
  readonly worldPts: Point2D[];
  readonly samples: RecordedSample[];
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

function createRecorder(minimal = false): G25Recorder {
  const opNames: string[] = [];
  const paints: RecordedPaint[] = [];
  const strokes: RecordedPaint[] = [];
  const fills: RecordedPaint[] = [];
  const worldPts: Point2D[] = [];
  const samples: RecordedSample[] = [];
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
  let curClosed = false;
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

  const addPaintedSamples = (pad: number): void => {
    for (const p of curPts) {
      samples.push({ x: p.x, y: p.y, pad });
    }
    for (const seg of curSegs) {
      const steps = 16;
      for (let k = 1; k < steps; k += 1) {
        const u = k / steps;
        samples.push({
          x: seg.x0 + (seg.x1 - seg.x0) * u,
          y: seg.y0 + (seg.y1 - seg.y0) * u,
          pad,
        });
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
      curClosed = false;
      curArc = false;
      curEllipse = false;
      curQuad = false;
      curBezier = false;
      opNames.push('beginPath');
    },
    closePath(): void {
      curClosed = true;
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
      samples.push({ x: c.x, y: c.y, pad: r * sf });
      opNames.push('arc');
    },
    stroke(): void {
      lineWidths.push(state.lineWidth);
      const sf = Math.max(Math.hypot(m.a, m.b), Math.hypot(m.c, m.d));
      addPaintedSamples(state.lineWidth * sf * 0.5);
      const rec: RecordedPaint = {
        op: 'stroke',
        pathId,
        style: state.strokeStyle,
        lineWidth: Number(state.lineWidth.toFixed(4)),
        effectiveAlpha: Number((state.globalAlpha * parseAlpha(state.strokeStyle)).toFixed(5)),
        pts: curPts.slice(),
        segs: curSegs.slice(),
        closed: curClosed,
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
      addPaintedSamples(0);
      const rec: RecordedPaint = {
        op: 'fill',
        pathId,
        style: state.fillStyle,
        lineWidth: Number(state.lineWidth.toFixed(4)),
        effectiveAlpha: Number((state.globalAlpha * parseAlpha(state.fillStyle)).toFixed(5)),
        pts: curPts.slice(),
        segs: curSegs.slice(),
        closed: curClosed,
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
      samples.push({ x: c.x, y: c.y, pad: Math.max(rx * sx, ry * sy) });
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
    samples,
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

function geometryAndWidthSignature(rec: G25Recorder): string {
  const fmt = (n: number): string => (Object.is(n, -0) ? '0.000' : n.toFixed(3));
  return JSON.stringify({
    ops: rec.opNames,
    pts: rec.worldPts.map((p) => `${fmt(p.x)},${fmt(p.y)}`),
    rot: rec.rotations.map((r) => fmt(r)),
    lw: rec.lineWidths.map((w) => fmt(w)),
  });
}

function samePolyline(a: readonly Point2D[], b: readonly Point2D[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (Math.hypot(a[i]!.x - b[i]!.x, a[i]!.y - b[i]!.y) > 1e-2) return false;
  }
  return true;
}

function diamondRadius(pts: readonly Point2D[]): number {
  if (pts.length !== 4) return 0;
  const cx = (pts[0]!.x + pts[1]!.x + pts[2]!.x + pts[3]!.x) * 0.25;
  const cy = (pts[0]!.y + pts[1]!.y + pts[2]!.y + pts[3]!.y) * 0.25;
  return Math.hypot(pts[0]!.x - cx, pts[0]!.y - cy);
}

function paintedBounds(
  rec: G25Recorder,
  predicate: (sp: RecordedSample) => boolean = () => true,
): { readonly minX: number; readonly maxX: number; readonly minY: number; readonly maxY: number } {
  let minX = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  for (const sp of rec.samples) {
    if (!predicate(sp)) continue;
    if (sp.x - sp.pad < minX) minX = sp.x - sp.pad;
    if (sp.x + sp.pad > maxX) maxX = sp.x + sp.pad;
    if (sp.y - sp.pad < minY) minY = sp.y - sp.pad;
    if (sp.y + sp.pad > maxY) maxY = sp.y + sp.pad;
  }
  return { minX, maxX, minY, maxY };
}

function assertClean(rec: G25Recorder, label: string): void {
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
    ageMs: 24,
    durationMs: 165,
    x: anchor.x,
    y: anchor.y,
    sourceX: BATTLE_STAGE_SLOTS.allyFront.x,
    sourceY: BATTLE_STAGE_SLOTS.allyFront.y,
    color: ELEMENT_COLORS[element],
    secondaryColor: PALETTE.amberBright,
    angle: 0,
    scale: overrides.isBackRow ? 0.74 : 0.85,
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

describe('[R37] Moment G2.5 — Earth Projectile Basalt/Spur Mineral Lift & Curved Metal Cross-Row Core Spines + Ricochet Collar', () => {
  const optsFull: ElementalDrawOptions = getElementalDrawOptions(false, false);
  const optsStim: ElementalDrawOptions = getElementalDrawOptions(false, true);
  const optsRm: ElementalDrawOptions = getElementalDrawOptions(true, false);
  const optsBoth: ElementalDrawOptions = getElementalDrawOptions(true, true);

  it('drawElementProjectile("earth"): lifts ground fault core, adds ochre/sand-gold spur inner bevels, and upgrades ALL basalt monoliths with crown/leading/spine + trailing counter-shoulder bevels on light & disadvantage while preserving bounds, hierarchy, and calm contracts', () => {
    const tiers: readonly SkillVisualTier[] = ['light', 'heavy', 'ultimate'];
    const expectedSpurs: Record<SkillVisualTier, number> = { light: 2, heavy: 4, ultimate: 6 };
    const expectedSlabs: Record<SkillVisualTier, number> = { light: 3, heavy: 4, ultimate: 5 };

    // 1. Light & disadvantage Earth projectiles across front & back rows
    for (const isBackRow of [false, true] as const) {
      const target = isBackRow ? BATTLE_STAGE_SLOTS.foeBackSlots[0] : BATTLE_STAGE_SLOTS.foeFront;
      for (const isDisadvantage of [false, true] as const) {
        const eff = makeEffect('earth', {
          ageMs: 25,
          durationMs: 165,
          x: target.x,
          y: target.y,
          isBackRow,
          scale: isDisadvantage ? (isBackRow ? 0.61 : 0.7) : isBackRow ? 0.74 : 0.85,
          skillTier: 'light',
          isHeavy: false,
          isDisadvantage,
          suppressCoreFlare: true,
          arcCurvature: 0,
        });
        const rec = createRecorder(false);
        drawElementProjectile(rec.ctx, eff, optsFull);
        assertClean(rec, `earth proj light back=${String(isBackRow)} dis=${String(isDisadvantage)}`);

        // Strictly angular on straight Earth, 0 #FFF6DF, subordinate peak cap <= 0.82
        expect(rec.beziers()).toBe(0);
        expect(rec.quadratics()).toBe(0);
        expect(rec.arcCount()).toBe(0);
        expect(rec.paints.filter((p) => isHexStyle(p.style, WARM_IVORY_GLOW))).toHaveLength(0);
        expect(Math.max(0, ...rec.paints.map((p) => p.effectiveAlpha))).toBeLessThanOrEqual(0.82);

        // Zero new fills: exact 2 fills per monolith pillar
        expect(rec.fills.length).toBe(expectedSlabs.light * 2);

        // (a) Widened high-contrast amberBright inner ground fault core (>= 1.2px)
        const faultAmber = rec.strokes.find(
          (s, i) =>
            i >= 2 &&
            s.pathId === rec.strokes[i - 1]!.pathId &&
            s.pathId === rec.strokes[i - 2]!.pathId &&
            isHexStyle(rec.strokes[i - 2]!.style, PALETTE.inkDeep) &&
            isHexStyle(rec.strokes[i - 1]!.style, PALETTE.elEarth) &&
            isHexStyle(s.style, PALETTE.amberBright) &&
            s.pts.length >= 6,
        );
        expect(
          faultAmber,
          `earth light (back=${String(isBackRow)}, dis=${String(isDisadvantage)}) must emit widened PALETTE.amberBright fault core`,
        ).toBeDefined();
        const faultEarth = rec.strokes.find(
          (s) => s.pathId === faultAmber!.pathId && isHexStyle(s.style, PALETTE.elEarth),
        )!;
        expect(faultAmber!.lineWidth).toBeGreaterThanOrEqual(1.2 - 1e-4);
        expect(faultAmber!.lineWidth).toBeGreaterThanOrEqual(faultEarth.lineWidth * 0.56 - 1e-4);
        expect(
          compositeContrastVsFloor(faultAmber!.style, faultAmber!.effectiveAlpha),
          `earth fault core contrast vs #101724 (dis=${String(isDisadvantage)})`,
        ).toBeGreaterThanOrEqual(isDisadvantage ? 5.2 : 6.0);

        // (b) Ground spur ticks (pts.length === 3, inkDeep + elEarth) each emit warm ochre/sand-gold inner bevel
        const spurBevels = rec.strokes.filter(
          (s, i) =>
            i >= 2 &&
            s.pathId === rec.strokes[i - 1]!.pathId &&
            s.pathId === rec.strokes[i - 2]!.pathId &&
            isHexStyle(rec.strokes[i - 2]!.style, PALETTE.inkDeep) &&
            isHexStyle(rec.strokes[i - 1]!.style, PALETTE.elEarth) &&
            (isHexStyle(s.style, PALETTE.amberBright) || isHexStyle(s.style, PALETTE.amberPrimary)) &&
            s.pts.length === 3,
        );
        expect(
          spurBevels.length,
          `earth light (back=${String(isBackRow)}, dis=${String(isDisadvantage)}) must emit >= 2 warm ochre/sand-gold spur inner bevels`,
        ).toBeGreaterThanOrEqual(2);

        // (c) Rising monolith pillars emit fuller 4-segment amberBright crown+leading+central chisel spine bevels (lw >= 1.65)
        const crownSpineBevels = rec.strokes.filter(
          (s) =>
            isHexStyle(s.style, PALETTE.amberBright) &&
            s.segs.length === 4 &&
            !s.closed &&
            !rec.strokes.some((other) => other.pathId === s.pathId && isHexStyle(other.style, PALETTE.elEarth)),
        );
        expect(
          crownSpineBevels.length,
          `earth light (back=${String(isBackRow)}, dis=${String(isDisadvantage)}) must emit 4-seg crown+leading+spine amberBright bevel on all 3 pillars`,
        ).toBe(expectedSlabs.light);
        for (const bevel of crownSpineBevels) {
          expect(bevel.lineWidth).toBeGreaterThanOrEqual(1.65 - 1e-4);
          expect(
            compositeContrastVsFloor(bevel.style, bevel.effectiveAlpha),
            `earth monolith crown/spine contrast vs #101724 (dis=${String(isDisadvantage)})`,
          ).toBeGreaterThanOrEqual(isDisadvantage ? 5.5 : 6.2);
        }

        // (d) Rising monolith pillars emit trailing PALETTE.amberPrimary counter-shoulder bevels (txBase -> txShoulder -> txCrown)
        const counterShoulders = rec.strokes.filter(
          (s) =>
            isHexStyle(s.style, PALETTE.amberPrimary) &&
            s.pts.length === 3 &&
            s.segs.length === 2 &&
            !s.closed &&
            !rec.strokes.some((other) => other.pathId === s.pathId && isHexStyle(other.style, PALETTE.elEarth)),
        );
        expect(
          counterShoulders.length,
          `earth light (back=${String(isBackRow)}, dis=${String(isDisadvantage)}) must emit PALETTE.amberPrimary counter-shoulder bevel on all 3 pillars`,
        ).toBe(expectedSlabs.light);
        for (const cs of counterShoulders) {
          expect(cs.lineWidth).toBeGreaterThanOrEqual(1.3 - 1e-4);
          expect(
            compositeContrastVsFloor(cs.style, cs.effectiveAlpha),
            `earth monolith counter-shoulder contrast vs #101724 (dis=${String(isDisadvantage)})`,
          ).toBeGreaterThanOrEqual(isDisadvantage ? 3.8 : 4.3);
        }

        // [P2-1] Trailing amberPrimary counter-shoulder must stroke strictly BEFORE sunlit amberBright crown+spine
        for (let idx = 0; idx < expectedSlabs.light; idx += 1) {
          const counterIdx = rec.strokes.indexOf(counterShoulders[idx]!);
          const crownIdx = rec.strokes.indexOf(crownSpineBevels[idx]!);
          expect(
            counterIdx,
            `earth light (back=${String(isBackRow)}, dis=${String(isDisadvantage)}) monolith #${idx}: amberPrimary counter-shoulder must exist`,
          ).toBeGreaterThanOrEqual(0);
          expect(
            counterIdx,
            `earth light (back=${String(isBackRow)}, dis=${String(isDisadvantage)}) monolith #${idx}: amberPrimary counter-shoulder must strictly precede amberBright crown+spine`,
          ).toBeLessThan(crownIdx);
        }
      }
    }

    // 2. Strict effectiveness hierarchy: disadvantage < neutral < advantage
    {
      const disRec = createRecorder();
      const neuRec = createRecorder();
      const advRec = createRecorder();
      drawElementProjectile(
        disRec.ctx,
        makeEffect('earth', { skillTier: 'heavy', isHeavy: true, isDisadvantage: true, scale: 0.9 }),
        optsFull,
      );
      drawElementProjectile(
        neuRec.ctx,
        makeEffect('earth', { skillTier: 'heavy', isHeavy: true, isDisadvantage: false, scale: 1.1 }),
        optsFull,
      );
      drawElementProjectile(
        advRec.ctx,
        makeEffect('earth', {
          skillTier: 'heavy',
          isHeavy: true,
          isDisadvantage: false,
          color: PALETTE.amberBright,
          scale: 1.1,
        }),
        optsFull,
      );
      const peakAmber = (r: G25Recorder): number =>
        Math.max(0, ...r.strokes.filter((s) => isHexStyle(s.style, PALETTE.amberBright)).map((s) => s.effectiveAlpha));
      const peakOchre = (r: G25Recorder): number =>
        Math.max(0, ...r.strokes.filter((s) => isHexStyle(s.style, PALETTE.amberPrimary)).map((s) => s.effectiveAlpha));
      expect(peakAmber(disRec), 'disadvantage Earth amberBright rim < neutral').toBeLessThan(peakAmber(neuRec));
      expect(peakAmber(neuRec), 'neutral Earth amberBright rim < advantage').toBeLessThan(peakAmber(advRec));
      expect(peakOchre(disRec), 'disadvantage Earth amberPrimary counter-shoulder < neutral').toBeLessThan(
        peakOchre(neuRec),
      );
      expect(peakOchre(neuRec), 'neutral Earth amberPrimary counter-shoulder < advantage').toBeLessThan(
        peakOchre(advRec),
      );
    }

    // 3. Strict tier hierarchy: light < heavy < ultimate
    const tierSpurCounts: number[] = [];
    const tierCounterCounts: number[] = [];
    const tierCrownWidths: number[] = [];
    const tierFaultCoreWidths: number[] = [];
    const tierDrawCounts: number[] = [];

    for (const tier of tiers) {
      const eff = makeEffect('earth', {
        ageMs: 48,
        durationMs: 185,
        skillTier: tier,
        isHeavy: tier !== 'light',
        isDetonate: tier === 'ultimate',
        scale: 1.0,
      });
      const rec = createRecorder();
      drawElementProjectile(rec.ctx, eff, optsFull);
      assertClean(rec, `earth proj tier=${tier}`);

      const spurBevels = rec.strokes.filter(
        (s, i) =>
          i >= 2 &&
          s.pathId === rec.strokes[i - 1]!.pathId &&
          isHexStyle(rec.strokes[i - 1]!.style, PALETTE.elEarth) &&
          (isHexStyle(s.style, PALETTE.amberBright) || isHexStyle(s.style, PALETTE.amberPrimary)) &&
          s.pts.length === 3,
      );
      const counterShoulders = rec.strokes.filter(
        (s) =>
          isHexStyle(s.style, PALETTE.amberPrimary) &&
          s.pts.length === 3 &&
          !rec.strokes.some((other) => other.pathId === s.pathId && isHexStyle(other.style, PALETTE.elEarth)),
      );
      const crownBevels = rec.strokes.filter(
        (s) =>
          isHexStyle(s.style, PALETTE.amberBright) &&
          s.segs.length === 4 &&
          !s.closed &&
          !rec.strokes.some((other) => other.pathId === s.pathId && isHexStyle(other.style, PALETTE.elEarth)),
      );
      const faultCore = rec.strokes.find(
        (s) => isHexStyle(s.style, PALETTE.amberBright) && s.pts.length >= 6,
      )!;

      expect(spurBevels.length, `earth ${tier} spur bevels`).toBe(expectedSpurs[tier]);
      expect(counterShoulders.length, `earth ${tier} counter-shoulder bevels`).toBe(expectedSlabs[tier]);
      expect(crownBevels.length, `earth ${tier} crown+spine bevels`).toBe(expectedSlabs[tier]);
      for (let idx = 0; idx < expectedSlabs[tier]; idx += 1) {
        const counterIdx = rec.strokes.indexOf(counterShoulders[idx]!);
        const crownIdx = rec.strokes.indexOf(crownBevels[idx]!);
        expect(
          counterIdx,
          `earth ${tier} monolith #${idx}: amberPrimary counter-shoulder must strictly precede amberBright crown+spine`,
        ).toBeLessThan(crownIdx);
      }

      tierSpurCounts.push(spurBevels.length);
      tierCounterCounts.push(counterShoulders.length);
      tierCrownWidths.push(crownBevels[0]!.lineWidth);
      tierFaultCoreWidths.push(faultCore.lineWidth);
      tierDrawCounts.push(rec.strokes.length + rec.fills.length);
    }

    expect(tierSpurCounts[0]!).toBeLessThan(tierSpurCounts[1]!);
    expect(tierSpurCounts[1]!).toBeLessThan(tierSpurCounts[2]!);
    expect(tierCounterCounts[0]!).toBeLessThan(tierCounterCounts[1]!);
    expect(tierCounterCounts[1]!).toBeLessThan(tierCounterCounts[2]!);
    expect(tierCrownWidths[0]!).toBeLessThan(tierCrownWidths[1]!);
    expect(tierCrownWidths[1]!).toBeLessThan(tierCrownWidths[2]!);
    expect(tierFaultCoreWidths[0]!).toBeLessThan(tierFaultCoreWidths[1]!);
    expect(tierFaultCoreWidths[1]!).toBeLessThan(tierFaultCoreWidths[2]!);
    expect(tierDrawCounts[0]!).toBeLessThan(tierDrawCounts[1]!);
    expect(tierDrawCounts[1]!).toBeLessThan(tierDrawCounts[2]!);

    // 4. Extreme scale = 3.0 HUD bounds across front & back rows
    for (const target of [
      { label: 'foeFront', pos: BATTLE_STAGE_SLOTS.foeFront, isBackRow: false },
      { label: 'foeBack0', pos: BATTLE_STAGE_SLOTS.foeBackSlots[0], isBackRow: true },
      { label: 'foeBack1', pos: BATTLE_STAGE_SLOTS.foeBackSlots[1], isBackRow: true },
    ] as const) {
      const giant = makeEffect('earth', {
        ageMs: 40,
        durationMs: 185,
        x: target.pos.x,
        y: target.pos.y,
        isBackRow: target.isBackRow,
        scale: 3.0,
        skillTier: 'ultimate',
        isHeavy: true,
        isDetonate: true,
      });
      const rec = createRecorder();
      drawElementProjectile(rec.ctx, giant, optsFull);
      assertClean(rec, `earth proj giant ${target.label}`);
      const b = paintedBounds(rec);
      if (target.isBackRow) {
        expect(b.minY, `earth proj giant ${target.label} clears y=288`).toBeGreaterThan(288);
        expect(b.maxY, `earth proj giant ${target.label} clears y=384`).toBeLessThan(384);
      } else {
        expect(b.minY, `earth proj giant ${target.label} clears y=219`).toBeGreaterThan(219);
        expect(b.maxY, `earth proj giant ${target.label} clears y=382`).toBeLessThan(382);
      }
    }

    // 5. Calm parity: 0 #FFF6DF, comfortFills === fullFills, steady === live, frozen geom/lw, <= 0.74x stroke, minimal mock
    const calmBase = makeEffect('earth', {
      ageMs: 40,
      durationMs: 185,
      skillTier: 'light',
      isDisadvantage: true,
      scale: 0.85,
    });
    const fullRec = createRecorder();
    const steadyStim = createRecorder();
    const liveStim = createRecorder();
    const lateStim = createRecorder();
    const rmRec = createRecorder();
    const bothRec = createRecorder();
    const minRec = createRecorder(true);

    drawElementProjectile(fullRec.ctx, { ...calmBase, suppressCoreFlare: false }, optsFull);
    drawElementProjectile(steadyStim.ctx, { ...calmBase, suppressCoreFlare: false }, optsStim);
    drawElementProjectile(liveStim.ctx, { ...calmBase, suppressCoreFlare: true }, optsStim);
    drawElementProjectile(lateStim.ctx, { ...calmBase, ageMs: 135, suppressCoreFlare: false }, optsStim);
    drawElementProjectile(rmRec.ctx, { ...calmBase, suppressCoreFlare: false }, optsRm);
    drawElementProjectile(bothRec.ctx, { ...calmBase, suppressCoreFlare: true }, optsBoth);
    drawElementProjectile(minRec.ctx, { ...calmBase, arcCurvature: 24 }, optsFull);

    assertClean(minRec, 'earth proj minimal curved');
    expect(steadyStim.fills.length, 'earth comfortFills === fullFills').toBe(fullRec.fills.length);
    expect(liveStim.paints, 'earth steady === live reducedStimulus').toEqual(steadyStim.paints);
    expect(bothRec.paints, 'earth optsBoth === optsRm').toEqual(rmRec.paints);
    expect(geometryAndWidthSignature(lateStim)).toBe(geometryAndWidthSignature(steadyStim));
    const maxStroke = (r: G25Recorder): number => Math.max(0, ...r.strokes.map((s) => s.effectiveAlpha));
    expect(maxStroke(steadyStim)).toBeLessThanOrEqual(maxStroke(fullRec) * 0.74 + 1e-4);
    for (const r of [fullRec, steadyStim, liveStim, rmRec, bothRec]) {
      expect(r.paints.filter((p) => isHexStyle(p.style, WARM_IVORY_GLOW))).toHaveLength(0);
    }
  });

  it('drawElementProjectile("metal") curved cross-row (hasCurvature = true): boosts rail width, adds PALETTE.textPrimary/amberBright core metallic bevel spines & inkDeep-backed double-diamond ricochet collar with 0 curves/arcs, strict HUD clearance, hierarchy, and calm parity', () => {
    const tiers: readonly SkillVisualTier[] = ['light', 'heavy', 'ultimate'];
    const tierBodyWidths: number[] = [];
    const tierSpineWidths: number[] = [];
    const tierOuterDiamondWidths: number[] = [];
    const tierInnerDiamondWidths: number[] = [];

    for (const tier of tiers) {
      const expectedBeams = tier === 'ultimate' ? 3 : 2;
      const expectedEvenBeams = tier === 'ultimate' ? 2 : 1;
      for (const target of [
        { label: 'foeBack0', pos: BATTLE_STAGE_SLOTS.foeBackSlots[0], isBackRow: true },
        { label: 'foeBack1', pos: BATTLE_STAGE_SLOTS.foeBackSlots[1], isBackRow: true },
      ] as const) {
        for (const curvature of [28, -28] as const) {
          for (const suppressCoreFlare of [true, false] as const) {
            const eff = makeEffect('metal', {
              ageMs: 24,
              durationMs: 165,
              x: target.pos.x,
              y: target.pos.y,
              isBackRow: target.isBackRow,
              scale: target.isBackRow ? 0.74 : 1.0,
              skillTier: tier,
              isHeavy: tier !== 'light',
              isDetonate: tier === 'ultimate',
              suppressCoreFlare,
              arcCurvature: curvature,
            });
            const rec = createRecorder(false);
            drawElementProjectile(rec.ctx, eff, optsFull);
            const lbl = `metal curved(${curvature}) ${tier} ${target.label} sup=${String(suppressCoreFlare)}`;
            assertClean(rec, lbl);

            // Hard Metal invariant: strictly 0 curves & 0 arcs & 0 ellipses
            expect(rec.beziers(), `${lbl}: 0 bezier`).toBe(0);
            expect(rec.quadratics(), `${lbl}: 0 quad`).toBe(0);
            expect(rec.arcCount(), `${lbl}: 0 arc`).toBe(0);
            expect(rec.ellipseCount(), `${lbl}: 0 ellipse`).toBe(0);

            // Subordinate peak alpha cap <= 0.82
            expect(Math.max(0, ...rec.paints.map((p) => p.effectiveAlpha)), `${lbl}: peak <= 0.82`).toBeLessThanOrEqual(
              0.82,
            );

            // (a)-(c) Boosted curved rail metallic body strokes + [P1-1] exclusive mineral spine vs unburied #FFF6DF specular needle
            const evenRailSpines = rec.strokes.filter(
              (s) => isHexStyle(s.style, PALETTE.textPrimary) && s.pts.length === 3 && s.segs.length === 2 && !s.closed,
            );
            const oddRailSpines = rec.strokes.filter(
              (s) =>
                isHexStyle(s.style, PALETTE.amberBright) &&
                s.pts.length === 3 &&
                s.segs.length === 2 &&
                !s.closed &&
                !rec.strokes.some((other) => other.pathId === s.pathId && isHexStyle(other.style, PALETTE.inkDeep)),
            );
            const railBodies = rec.strokes.filter(
              (s, i) =>
                i > 0 &&
                s.pathId === rec.strokes[i - 1]!.pathId &&
                isHexStyle(rec.strokes[i - 1]!.style, PALETTE.inkDeep) &&
                (isHexStyle(s.style, PALETTE.elMetal) || isHexStyle(s.style, PALETTE.amberBright)) &&
                s.pts.length === 3 &&
                !s.closed,
            );
            expect(railBodies.length, `${lbl}: ${expectedBeams} inkDeep-backed curved rail bodies`).toBe(expectedBeams);
            const expectedMinLightW = 4.2 * 0.74 * (1 - (24 / 165) * 0.28);
            expect(
              Math.max(...railBodies.map((r) => r.lineWidth)),
              `${lbl}: boosted curved rail width`,
            ).toBeGreaterThanOrEqual(expectedMinLightW - 0.05);

            // Zero #FFF6DF when suppressed; zero new fills (exact 1 spearhead fill when suppressed, +1 ivory glint when unsuppressed)
            if (suppressCoreFlare) {
              expect(rec.paints.filter((p) => isHexStyle(p.style, WARM_IVORY_GLOW)), `${lbl}: 0 #FFF6DF`).toHaveLength(
                0,
              );
              expect(rec.fills.length, `${lbl}: 0 new fills`).toBe(1);

              // Suppressed/calm curved rails emit PALETTE.textPrimary even + PALETTE.amberBright odd centerline bevel spines
              expect(
                evenRailSpines.length,
                `${lbl}: must emit ${expectedEvenBeams} PALETTE.textPrimary curved rail core bevel spine(s)`,
              ).toBe(expectedEvenBeams);
              for (const spine of evenRailSpines) {
                expect(spine.lineWidth, `${lbl}: spine lw >= 1.1px`).toBeGreaterThanOrEqual(1.1 - 1e-4);
                expect(
                  compositeContrastVsFloor(spine.style, spine.effectiveAlpha),
                  `${lbl}: even rail textPrimary spine contrast vs #101724 >= 8.0:1`,
                ).toBeGreaterThanOrEqual(8.0);
              }
              expect(
                oddRailSpines.length,
                `${lbl}: must emit 1 independent PALETTE.amberBright odd rail core bevel spine`,
              ).toBe(1);
              expect(oddRailSpines[0]!.lineWidth).toBeGreaterThanOrEqual(1.1 - 1e-4);
            } else {
              expect(rec.fills.length, `${lbl}: spearhead + glint fill only`).toBe(2);

              // Unsuppressed curved rails skip mineral centerline spine so WARM_IVORY_GLOW (#FFF6DF) crowns rails unburied
              expect(
                evenRailSpines,
                `${lbl}: unsuppressed curved rails must NOT overpaint #FFF6DF needle with PALETTE.textPrimary spine`,
              ).toHaveLength(0);
              expect(
                oddRailSpines,
                `${lbl}: unsuppressed curved rails must NOT overpaint #FFF6DF needle with PALETTE.amberBright spine`,
              ).toHaveLength(0);

              const railIvoryStrokes = rec.strokes.filter(
                (s) => isHexStyle(s.style, WARM_IVORY_GLOW) && s.pts.length === 3 && s.segs.length === 2 && !s.closed,
              );
              expect(
                railIvoryStrokes.length,
                `${lbl}: unsuppressed curved metal emits exactly 1 #FFF6DF specular needle per rail`,
              ).toBe(expectedBeams);
              for (const ivory of railIvoryStrokes) {
                const ivIdx = rec.strokes.indexOf(ivory);
                const matchingBodies = railBodies.filter((b) => b.pathId === ivory.pathId);
                expect(matchingBodies.length, `${lbl}: ivory rail needle shares path with metallic body`).toBe(1);
                const bodyIdx = rec.strokes.indexOf(matchingBodies[0]!);
                expect(
                  ivIdx,
                  `${lbl}: #FFF6DF specular needle must paint strictly AFTER metallic rail body stroke`,
                ).toBeGreaterThan(bodyIdx);
                const subsequentMineralOverpaints = rec.strokes.slice(ivIdx + 1).filter(
                  (after) =>
                    (isHexStyle(after.style, PALETTE.textPrimary) || isHexStyle(after.style, PALETTE.amberBright)) &&
                    (after.pathId === ivory.pathId || samePolyline(after.pts, ivory.pts)),
                );
                expect(
                  subsequentMineralOverpaints,
                  `${lbl}: 0 subsequent textPrimary/amberBright overpaints on the same rail polyline after #FFF6DF`,
                ).toHaveLength(0);
              }
            }

            // (d) Midpoint ricochet inkDeep-backed sculpted double-diamond collar (outer amberBright + inner textPrimary)
            const outerAmberDiamonds = rec.strokes.filter(
              (s, i) =>
                i > 0 &&
                s.pathId === rec.strokes[i - 1]!.pathId &&
                isHexStyle(rec.strokes[i - 1]!.style, PALETTE.inkDeep) &&
                isHexStyle(s.style, PALETTE.amberBright) &&
                s.pts.length === 4 &&
                s.closed,
            );
            const innerPrimaryDiamonds = rec.strokes.filter(
              (s, i) =>
                i > 0 &&
                s.pathId === rec.strokes[i - 1]!.pathId &&
                isHexStyle(rec.strokes[i - 1]!.style, PALETTE.inkDeep) &&
                isHexStyle(s.style, PALETTE.textPrimary) &&
                s.pts.length === 4 &&
                s.closed,
            );
            expect(
              outerAmberDiamonds.length,
              `${lbl}: midpoint ricochet inkDeep-backed amberBright outer diamond`,
            ).toBe(1);
            expect(
              innerPrimaryDiamonds.length,
              `${lbl}: midpoint ricochet inkDeep-backed PALETTE.textPrimary inner diamond collar`,
            ).toBe(1);
            expect(
              compositeContrastVsFloor(innerPrimaryDiamonds[0]!.style, innerPrimaryDiamonds[0]!.effectiveAlpha),
              `${lbl}: inner diamond textPrimary contrast vs #101724 >= 8.0:1`,
            ).toBeGreaterThanOrEqual(8.0);

            // [P2-2] Widened radial separation (0.76 vs 0.40) & trimmed inner inkDeep halo (+1.1) so outer amberBright diamond is unclipped
            const innerInkDiamonds = rec.strokes.filter(
              (s, i) =>
                i + 1 < rec.strokes.length &&
                s.pathId === rec.strokes[i + 1]!.pathId &&
                isHexStyle(s.style, PALETTE.inkDeep) &&
                isHexStyle(rec.strokes[i + 1]!.style, PALETTE.textPrimary) &&
                s.pts.length === 4 &&
                s.closed,
            );
            expect(innerInkDiamonds.length, `${lbl}: midpoint ricochet inner inkDeep halo`).toBe(1);
            const outerR = diamondRadius(outerAmberDiamonds[0]!.pts);
            const innerR = diamondRadius(innerPrimaryDiamonds[0]!.pts);
            expect(outerR / innerR, `${lbl}: outer/inner diamond radius ratio 0.76/0.40`).toBeCloseTo(0.76 / 0.4, 2);
            expect(
              innerInkDiamonds[0]!.lineWidth,
              `${lbl}: trimmed inner inkDeep halo lineWidth === innerDiamondLw + 1.1`,
            ).toBeCloseTo(innerPrimaryDiamonds[0]!.lineWidth + 1.1, 3);
            const diamondPerpGap = (outerR - innerR) / Math.SQRT2;
            const combinedHalfStroke =
              outerAmberDiamonds[0]!.lineWidth * 0.5 + innerInkDiamonds[0]!.lineWidth * 0.5;
            expect(
              diamondPerpGap,
              `${lbl}: inner inkDeep halo must cleanly separate from outer amberBright diamond`,
            ).toBeGreaterThan(combinedHalfStroke);

            // (e) HUD bounds: check arrival over [J]/[K] pills (x >= 890) strictly inside y in (288, 384); front inside (219, 382)
            const arrivalRec = createRecorder(false);
            drawElementProjectile(arrivalRec.ctx, { ...eff, ageMs: 72 }, optsFull);
            assertClean(arrivalRec, `${lbl} arrival`);
            const backBand = arrivalRec.samples.filter((sp) => sp.x + sp.pad >= 890);
            expect(backBand.length, `${lbl}: arrival reaches back-row target over x>=890`).toBeGreaterThan(0);
            const bb = paintedBounds(arrivalRec, (sp) => sp.x + sp.pad >= 890);
            expect(bb.minY, `${lbl}: clears [J]/[K] pills y=288`).toBeGreaterThan(288);
            expect(bb.maxY, `${lbl}: clears back mini-plate y=384`).toBeLessThan(384);
            for (const boundRec of [rec, arrivalRec]) {
              const frontBand = boundRec.samples.filter((sp) => sp.x - sp.pad < 890);
              if (frontBand.length > 0) {
                const fb = paintedBounds(boundRec, (sp) => sp.x - sp.pad < 890);
                expect(fb.minY, `${lbl}: front band clears foePrimaryPlate y=219`).toBeGreaterThan(219);
                expect(fb.maxY, `${lbl}: front band clears target-lock y=382`).toBeLessThan(382);
              }
            }

            if (target.label === 'foeBack0' && curvature === 28 && suppressCoreFlare) {
              tierBodyWidths.push(Math.max(...railBodies.map((r) => r.lineWidth)));
              tierSpineWidths.push(Math.max(...evenRailSpines.map((s) => s.lineWidth)));
              tierOuterDiamondWidths.push(outerAmberDiamonds[0]!.lineWidth);
              tierInnerDiamondWidths.push(innerPrimaryDiamonds[0]!.lineWidth);
            }
          }
        }
      }
    }

    // Strict light < heavy < ultimate escalation across curved rail bodies, spines, and double-diamond collar
    expect(tierBodyWidths[0]!).toBeLessThan(tierBodyWidths[1]!);
    expect(tierBodyWidths[1]!).toBeLessThan(tierBodyWidths[2]!);
    expect(tierSpineWidths[0]!).toBeLessThan(tierSpineWidths[1]!);
    expect(tierSpineWidths[1]!).toBeLessThan(tierSpineWidths[2]!);
    expect(tierOuterDiamondWidths[0]!).toBeLessThan(tierOuterDiamondWidths[1]!);
    expect(tierOuterDiamondWidths[1]!).toBeLessThan(tierOuterDiamondWidths[2]!);
    expect(tierInnerDiamondWidths[0]!).toBeLessThan(tierInnerDiamondWidths[1]!);
    expect(tierInnerDiamondWidths[1]!).toBeLessThan(tierInnerDiamondWidths[2]!);

    // Extreme stress HUD check: scale = 3.0, ultimate, max arcCurvature = ±46 across back-row trajectories
    for (const tr of [
      { label: 'allyFront->foeBack0', src: BATTLE_STAGE_SLOTS.allyFront, dst: BATTLE_STAGE_SLOTS.foeBackSlots[0], back: true },
      { label: 'allyFront->foeBack1', src: BATTLE_STAGE_SLOTS.allyFront, dst: BATTLE_STAGE_SLOTS.foeBackSlots[1], back: true },
      { label: 'foeBack1->allyFront', src: BATTLE_STAGE_SLOTS.foeBackSlots[1], dst: BATTLE_STAGE_SLOTS.allyFront, back: false },
    ] as const) {
      for (const curvature of [46, -46] as const) {
        for (const ageMs of [24, 72] as const) {
          const giant = makeEffect('metal', {
            ageMs,
            durationMs: 185,
            sourceX: tr.src.x,
            sourceY: tr.src.y,
            x: tr.dst.x,
            y: tr.dst.y,
            isBackRow: tr.back,
            scale: 3.0,
            skillTier: 'ultimate',
            isHeavy: true,
            isDetonate: true,
            suppressCoreFlare: false,
            arcCurvature: curvature,
          });
          const rec = createRecorder();
          drawElementProjectile(rec.ctx, giant, optsFull);
          assertClean(rec, `metal curved stress ${tr.label} curv=${curvature} age=${ageMs}`);
          expect(rec.beziers() + rec.quadratics() + rec.arcCount() + rec.ellipseCount()).toBe(0);
          const backBand = rec.samples.filter((sp) => sp.x + sp.pad >= 890);
          if (backBand.length > 0) {
            const bb = paintedBounds(rec, (sp) => sp.x + sp.pad >= 890);
            expect(bb.minY, `stress ${tr.label} curv=${curvature} age=${ageMs} clears y=288`).toBeGreaterThan(288);
            expect(bb.maxY, `stress ${tr.label} curv=${curvature} age=${ageMs} clears y=384`).toBeLessThan(384);
          }
          // [P2-3] Stress loop must also verify frontBand (x - pad < 890) strictly clears foePrimaryPlate (y=219) & target-lock (y=382)
          const frontBand = rec.samples.filter((sp) => sp.x - sp.pad < 890);
          if (frontBand.length > 0) {
            const fb = paintedBounds(rec, (sp) => sp.x - sp.pad < 890);
            expect(
              fb.minY,
              `stress ${tr.label} curv=${curvature} age=${ageMs} front band clears foePrimaryPlate y=219`,
            ).toBeGreaterThan(219);
            expect(
              fb.maxY,
              `stress ${tr.label} curv=${curvature} age=${ageMs} front band clears target-lock y=382`,
            ).toBeLessThan(382);
          }
        }
      }
    }

    // Calm parity: 0 #FFF6DF, comfortFills === fullStraightFills, steady === live, frozen geom, minimal mock
    const calmBase = makeEffect('metal', {
      ageMs: 40,
      durationMs: 165,
      x: BATTLE_STAGE_SLOTS.foeBackSlots[0].x,
      y: BATTLE_STAGE_SLOTS.foeBackSlots[0].y,
      isBackRow: true,
      scale: 0.74,
      skillTier: 'heavy',
      isHeavy: true,
      arcCurvature: 28,
    });
    const fullStraight = createRecorder();
    const steadyStim = createRecorder();
    const liveStim = createRecorder();
    const lateStim = createRecorder();
    const rmRec = createRecorder();
    const bothRec = createRecorder();
    const minRec = createRecorder(true);

    drawElementProjectile(fullStraight.ctx, { ...calmBase, arcCurvature: 0, suppressCoreFlare: false }, optsFull);
    drawElementProjectile(steadyStim.ctx, { ...calmBase, suppressCoreFlare: false }, optsStim);
    drawElementProjectile(liveStim.ctx, { ...calmBase, suppressCoreFlare: true }, optsStim);
    drawElementProjectile(lateStim.ctx, { ...calmBase, ageMs: 120, suppressCoreFlare: false }, optsStim);
    drawElementProjectile(rmRec.ctx, { ...calmBase, suppressCoreFlare: false }, optsRm);
    drawElementProjectile(bothRec.ctx, { ...calmBase, suppressCoreFlare: true }, optsBoth);
    drawElementProjectile(minRec.ctx, { ...calmBase, suppressCoreFlare: true }, optsFull);

    assertClean(minRec, 'metal curved minimal mock');
    expect(minRec.beziers() + minRec.quadratics() + minRec.arcCount() + minRec.ellipseCount()).toBe(0);
    expect(steadyStim.fills.length, 'metal comfortFills === fullStraightFills').toBe(fullStraight.fills.length);
    expect(liveStim.paints, 'metal steady === live reducedStimulus').toEqual(steadyStim.paints);
    expect(bothRec.paints, 'metal optsBoth === optsRm').toEqual(rmRec.paints);
    expect(geometryAndWidthSignature(lateStim)).toBe(geometryAndWidthSignature(steadyStim));
    for (const r of [steadyStim, liveStim, rmRec, bothRec, minRec]) {
      expect(r.paints.filter((p) => isHexStyle(p.style, WARM_IVORY_GLOW))).toHaveLength(0);
    }
    for (const r of [steadyStim, liveStim]) {
      expect(
        r.strokes.filter((s) => isHexStyle(s.style, PALETTE.textPrimary)).length,
        'metal calm reducedStimulus emits mineral textPrimary bevel spine',
      ).toBeGreaterThanOrEqual(1);
      expect(
        r.strokes.filter((s) => isHexStyle(s.style, PALETTE.amberBright)).length,
        'metal calm reducedStimulus emits mineral amberBright bevel spine',
      ).toBeGreaterThanOrEqual(1);
    }

    // Zero Tier-2 WITH_ALPHA_CACHE Map.set churn after warm-up across both Moment G2.5 renderers
    const earthWarm = makeEffect('earth', { skillTier: 'ultimate', isHeavy: true, isDetonate: true });
    const metalWarm = makeEffect('metal', {
      skillTier: 'ultimate',
      isHeavy: true,
      isDetonate: true,
      arcCurvature: 28,
      suppressCoreFlare: false,
    });
    const warmRec = createRecorder();
    for (const opts of [optsFull, optsStim, optsRm, optsBoth] as readonly ElementalDrawOptions[]) {
      drawElementProjectile(warmRec.ctx, earthWarm, opts);
      drawElementProjectile(warmRec.ctx, { ...earthWarm, isDisadvantage: true }, opts);
      drawElementProjectile(warmRec.ctx, metalWarm, opts);
      drawElementProjectile(warmRec.ctx, { ...metalWarm, suppressCoreFlare: true }, opts);
    }
    const mapSetSpy = vi.spyOn(Map.prototype, 'set');
    try {
      const hotRec = createRecorder();
      for (const opts of [optsFull, optsStim, optsRm, optsBoth] as readonly ElementalDrawOptions[]) {
        drawElementProjectile(hotRec.ctx, earthWarm, opts);
        drawElementProjectile(hotRec.ctx, { ...earthWarm, isDisadvantage: true }, opts);
        drawElementProjectile(hotRec.ctx, metalWarm, opts);
        drawElementProjectile(hotRec.ctx, { ...metalWarm, suppressCoreFlare: true }, opts);
      }
      expect(mapSetSpy, 'Moment G2.5 colors must hit Tier-1 PALETTE_ALPHA_TABLES with 0 Map.set churn').not.toHaveBeenCalled();
    } finally {
      mapSetSpy.mockRestore();
    }
  });

  it('end-to-end BattleVfxDirector: curved cross-row Metal multi-hit snipe & disadvantage Earth projectile render Moment G2.5 lifts with 0 curves on Metal and 0 #FFF6DF in calm mode', () => {
    const makeHit = (id: string, effectiveness: BattleEventView['effectiveness']): BattleEventView => ({
      id,
      kind: 'hit',
      sourceId: 'ally_1',
      targetId: 'foe_2',
      value: effectiveness === 'disadvantage' ? 14 : 26,
      effectiveness,
      label: effectiveness === 'disadvantage' ? '14 阻▼' : '26',
    });

    const isolateProjectiles = (dir: BattleVfxDirector): G25Recorder => {
      const internal = dir as unknown as {
        stageEffects: Array<{ kind: string }>;
        activeParticleCount: number;
      };
      internal.stageEffects = internal.stageEffects.filter((e) => e.kind === 'element_projectile');
      internal.activeParticleCount = 0;
      expect(internal.stageEffects.length).toBeGreaterThan(0);
      const rec = createRecorder();
      dir.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      return rec;
    };

    // 1. Curved cross-row multi-hit Metal snipe (allyFront -> foeBackSlots[0])
    const metalFull = new BattleVfxDirector({ reducedMotion: false, reducedStimulus: false });
    const metalComfort = new BattleVfxDirector({ reducedMotion: false, reducedStimulus: true });
    const metalCtx = {
      sourcePos: BATTLE_STAGE_SLOTS.allyFront,
      targetPos: BATTLE_STAGE_SLOTS.foeBackSlots[0],
      element: 'metal' as const,
      skillTier: 'light' as const,
      multiHitIndex: 0,
      multiHitTotal: 2,
    };
    metalFull.trigger(makeHit('g25_e2e_metal_snipe', 'neutral'), metalCtx);
    metalComfort.trigger(makeHit('g25_e2e_metal_snipe', 'neutral'), metalCtx);
    metalFull.update(0.05);
    metalFull.update(0.025);
    metalComfort.update(0.05);
    metalComfort.update(0.025);

    const mfRec = isolateProjectiles(metalFull);
    const mcRec = isolateProjectiles(metalComfort);
    assertClean(mfRec, 'e2e curved metal full');
    assertClean(mcRec, 'e2e curved metal comfort');
    expect(mfRec.beziers() + mfRec.quadratics() + mfRec.arcCount() + mfRec.ellipseCount()).toBe(0);
    expect(
      mfRec.strokes.some((s) => isHexStyle(s.style, PALETTE.textPrimary) && s.pts.length === 3 && !s.closed),
      'e2e curved metal emits PALETTE.textPrimary curved rail core spine',
    ).toBe(true);
    expect(
      mfRec.strokes.some((s) => isHexStyle(s.style, PALETTE.textPrimary) && s.pts.length === 4 && s.closed),
      'e2e curved metal emits PALETTE.textPrimary midpoint ricochet diamond collar',
    ).toBe(true);
    expect(mcRec.paints.filter((p) => isHexStyle(p.style, WARM_IVORY_GLOW))).toHaveLength(0);

    // 2. Disadvantage Earth projectile (allyFront -> foeFront)
    const earthFull = new BattleVfxDirector({ reducedMotion: false, reducedStimulus: false });
    const earthComfort = new BattleVfxDirector({ reducedMotion: false, reducedStimulus: true });
    const earthCtx = {
      sourcePos: BATTLE_STAGE_SLOTS.allyFront,
      targetPos: BATTLE_STAGE_SLOTS.foeFront,
      element: 'earth' as const,
      skillTier: 'light' as const,
    };
    earthFull.trigger(makeHit('g25_e2e_earth_dis', 'disadvantage'), earthCtx);
    earthComfort.trigger(makeHit('g25_e2e_earth_dis', 'disadvantage'), earthCtx);
    earthFull.update(0.05);
    earthFull.update(0.025);
    earthComfort.update(0.05);
    earthComfort.update(0.025);

    const efRec = isolateProjectiles(earthFull);
    const ecRec = isolateProjectiles(earthComfort);
    assertClean(efRec, 'e2e earth dis full');
    assertClean(ecRec, 'e2e earth dis comfort');
    expect(
      efRec.strokes.filter((s) => isHexStyle(s.style, PALETTE.amberPrimary)).length,
      'e2e earth dis emits amberPrimary spur/counter-shoulder bevels',
    ).toBeGreaterThanOrEqual(4);
    expect(
      efRec.strokes.filter(
        (s) =>
          isHexStyle(s.style, PALETTE.amberBright) &&
          s.segs.length === 4 &&
          !s.closed &&
          !efRec.strokes.some((other) => other.pathId === s.pathId && isHexStyle(other.style, PALETTE.elEarth)),
      ).length,
      'e2e earth dis emits 4-seg crown+spine amberBright monolith bevels',
    ).toBe(3);
    expect(ecRec.fills.length, 'e2e earth dis comfortFills === fullFills').toBe(efRec.fills.length);
    expect(ecRec.paints.filter((p) => isHexStyle(p.style, WARM_IVORY_GLOW))).toHaveLength(0);
  });
});
