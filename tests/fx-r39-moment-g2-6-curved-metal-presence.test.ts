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
}

interface G26Recorder {
  readonly ctx: CanvasRenderingContext2D;
  readonly opNames: string[];
  readonly paints: RecordedPaint[];
  readonly strokes: RecordedPaint[];
  readonly fills: RecordedPaint[];
  readonly worldPts: Point2D[];
  readonly samples: RecordedSample[];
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

function samePolyline(a: readonly Point2D[], b: readonly Point2D[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (Math.hypot(a[i]!.x - b[i]!.x, a[i]!.y - b[i]!.y) > 1e-2) return false;
  }
  return true;
}

function polygonOuterRadius(pts: readonly Point2D[]): number {
  if (pts.length === 0) return 0;
  let cx = 0;
  let cy = 0;
  for (const p of pts) {
    cx += p.x;
    cy += p.y;
  }
  cx /= pts.length;
  cy /= pts.length;
  let maxR = 0;
  for (const p of pts) {
    const r = Math.hypot(p.x - cx, p.y - cy);
    if (r > maxR) maxR = r;
  }
  return maxR;
}

function createRecorder(minimal = false): G26Recorder {
  const opNames: string[] = [];
  const paints: RecordedPaint[] = [];
  const strokes: RecordedPaint[] = [];
  const fills: RecordedPaint[] = [];
  const worldPts: Point2D[] = [];
  const samples: RecordedSample[] = [];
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
      const c = toWorld(x, y);
      const sf = Math.max(Math.hypot(m.a, m.b), Math.hypot(m.c, m.d));
      samples.push({ x: c.x, y: c.y, pad: r * sf });
      opNames.push('arc');
    },
    stroke(): void {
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
      opNames.push('ellipse');
    };
    ctxObj.quadraticCurveTo = (cx: number, cy: number, x: number, y: number) => {
      checkFinite('quadraticCurveTo', [cx, cy, x, y]);
      quadCount += 1;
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
    nonFinite,
    beziers: () => bezierCount,
    quadratics: () => quadCount,
    arcCount: () => arcTotal,
    ellipseCount: () => ellipseTotal,
    saveDepth: () => depth,
    minSaveDepth: () => minDepth,
  };
}

function paintedBounds(
  rec: G26Recorder,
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

function assertClean(rec: G26Recorder, label: string): void {
  expect(rec.saveDepth(), `${label}: balanced save/restore`).toBe(0);
  expect(rec.minSaveDepth(), `${label}: no save underflow`).toBe(0);
  expect(rec.nonFinite, `${label}: zero non-finite coords`).toEqual([]);
  for (const p of rec.paints) {
    expect(isHexStyle(p.style, '#FFFFFF'), `${label}: zero #FFFFFF`).toBe(false);
    expect(isHexStyle(p.style, '#000000'), `${label}: zero #000000`).toBe(false);
  }
}

function makeCurvedMetalEffect(
  overrides: Partial<ElementalEffectView> = {},
): ElementalEffectView {
  const isBackRow = overrides.isBackRow ?? true;
  const target = isBackRow ? BATTLE_STAGE_SLOTS.foeBackSlots[0] : BATTLE_STAGE_SLOTS.foeFront;
  return {
    ageMs: 145 * 0.75,
    durationMs: 145,
    x: target.x,
    y: target.y,
    sourceX: BATTLE_STAGE_SLOTS.allyFront.x,
    sourceY: BATTLE_STAGE_SLOTS.allyFront.y,
    color: ELEMENT_COLORS.metal,
    secondaryColor: PALETTE.amberBright,
    angle: 0,
    scale: 0.629,
    seedPhase: 0.4,
    isHeavy: false,
    element: 'metal',
    skillTier: 'light',
    isDetonate: false,
    isBackRow,
    isCrit: false,
    isDisadvantage: false,
    suppressCoreFlare: false,
    arcCurvature: 28,
    ...overrides,
  };
}

describe('[R39] Moment G2.6 — Curved Metal Late-Flight Blade Weight, Sustained Readability & Unclipped Double-Diamond Ricochet Collar', () => {
  const optsFull: ElementalDrawOptions = getElementalDrawOptions(false, false);
  const optsStim: ElementalDrawOptions = getElementalDrawOptions(false, true);
  const optsRm: ElementalDrawOptions = getElementalDrawOptions(true, false);
  const optsBoth: ElementalDrawOptions = getElementalDrawOptions(true, true);

  it('keeps late-flight (t = 0.75..0.84) back-row light (s = 0.629) & disadvantage (s = 0.516) curved Metal rails bold (>= 3.4px body, >= 1.25px unburied #FFF6DF core, non-overlapping twin rails, sustained contrast) with 0 curves/arcs and <= 0.82 peak alpha', () => {
    const scaleCases = [
      { label: 'backLight(0.629)', scale: 0.629, isDisadvantage: false },
      { label: 'backDisadv(0.516)', scale: 0.516, isDisadvantage: true },
    ] as const;

    for (const sc of scaleCases) {
      for (const fracT of [0.75, 0.8, 0.84] as const) {
        for (const curvature of [28, -28] as const) {
          for (const suppressCoreFlare of [false, true] as const) {
            const eff = makeCurvedMetalEffect({
              ageMs: 145 * fracT,
              durationMs: 145,
              scale: sc.scale,
              isDisadvantage: sc.isDisadvantage,
              arcCurvature: curvature,
              suppressCoreFlare,
            });
            const rec = createRecorder(false);
            drawElementProjectile(rec.ctx, eff, optsFull);
            const lbl = `${sc.label} t=${fracT} curv=${curvature} sup=${String(suppressCoreFlare)}`;
            assertClean(rec, lbl);

            // Hard Metal invariants
            expect(rec.beziers(), `${lbl}: 0 bezier`).toBe(0);
            expect(rec.quadratics(), `${lbl}: 0 quad`).toBe(0);
            expect(rec.arcCount(), `${lbl}: 0 arc`).toBe(0);
            expect(rec.ellipseCount(), `${lbl}: 0 ellipse`).toBe(0);
            expect(rec.paints.length, `${lbl}: late-flight curved metal must remain visible`).toBeGreaterThan(0);
            expect(
              Math.max(0, ...rec.paints.map((p) => p.effectiveAlpha)),
              `${lbl}: subordinate alpha cap <= 0.82`,
            ).toBeLessThanOrEqual(0.82);

            // Ink-backed curved rail bodies >= 3.4px with firm inkDeep cutout (>= body + 2.6px)
            const railBodies = rec.strokes.filter(
              (s, i) =>
                i > 0 &&
                s.pathId === rec.strokes[i - 1]!.pathId &&
                isHexStyle(rec.strokes[i - 1]!.style, PALETTE.inkDeep) &&
                (isHexStyle(s.style, PALETTE.elMetal) || isHexStyle(s.style, PALETTE.amberBright)) &&
                s.pts.length === 3 &&
                !s.closed,
            );
            expect(railBodies.length, `${lbl}: 2 inkDeep-backed curved rails`).toBe(2);
            for (const body of railBodies) {
              const ink = rec.strokes.find(
                (s) => s.pathId === body.pathId && isHexStyle(s.style, PALETTE.inkDeep),
              )!;
              expect(body.lineWidth, `${lbl}: curved rail body width >= 3.4px`).toBeGreaterThanOrEqual(3.4 - 1e-4);
              expect(
                ink.lineWidth,
                `${lbl}: curved rail inkDeep cutout >= body + 2.6px`,
              ).toBeGreaterThanOrEqual(body.lineWidth + 2.6 - 1e-3);
              if (fracT <= 0.75) {
                expect(
                  body.effectiveAlpha,
                  `${lbl}: sustained late-flight body alpha at t=0.75`,
                ).toBeGreaterThanOrEqual(0.35);
                expect(
                  compositeContrastVsFloor(body.style, body.effectiveAlpha),
                  `${lbl}: t=0.75 rail body clears >= 2.8:1 over dark floor`,
                ).toBeGreaterThanOrEqual(2.8);
              } else {
                expect(
                  body.effectiveAlpha,
                  `${lbl}: visible late-flight taper at t=${fracT}`,
                ).toBeGreaterThanOrEqual(0.24);
              }
            }

            // Twin rail midpoint bend separation prevents rail #1's inkDeep from cannibalizing rail #0's metallic core
            const bend0 = railBodies[0]!.pts[1]!;
            const bend1 = railBodies[1]!.pts[1]!;
            const railBendSep = Math.hypot(bend1.x - bend0.x, bend1.y - bend0.y);
            const rail0BodyHalf = railBodies[0]!.lineWidth * 0.5;
            const rail1Ink = rec.strokes.find(
              (s) => s.pathId === railBodies[1]!.pathId && isHexStyle(s.style, PALETTE.inkDeep),
            )!;
            expect(
              railBendSep,
              `${lbl}: twin rail bend spacing clears rail#1 inkDeep from rail#0 body`,
            ).toBeGreaterThan(rail0BodyHalf + rail1Ink.lineWidth * 0.5);

            if (!suppressCoreFlare) {
              // Path-1: unburied #FFF6DF specular core >= 1.25px and strictly narrower than body
              expect(rec.fills.length, `${lbl}: exact 2 fills (spearhead + ivory glint star)`).toBe(2);
              const ivoryRails = rec.strokes.filter(
                (s) => isHexStyle(s.style, WARM_IVORY_GLOW) && s.pts.length === 3 && !s.closed,
              );
              expect(ivoryRails.length, `${lbl}: 1 #FFF6DF specular razor per curved rail`).toBe(2);
              for (const iv of ivoryRails) {
                expect(iv.lineWidth, `${lbl}: #FFF6DF needle >= 1.25px`).toBeGreaterThanOrEqual(1.25 - 1e-4);
                const matchingBody = railBodies.find((b) => b.pathId === iv.pathId)!;
                expect(matchingBody).toBeDefined();
                expect(matchingBody.lineWidth, `${lbl}: body strictly wider than #FFF6DF needle`).toBeGreaterThan(
                  iv.lineWidth,
                );
                const ivIdx = rec.strokes.indexOf(iv);
                const bodyIdx = rec.strokes.indexOf(matchingBody);
                expect(ivIdx, `${lbl}: #FFF6DF paints strictly after body`).toBeGreaterThan(bodyIdx);
                const overpaints = rec.strokes
                  .slice(ivIdx + 1)
                  .filter(
                    (after) =>
                      (isHexStyle(after.style, PALETTE.textPrimary) ||
                        isHexStyle(after.style, PALETTE.amberBright)) &&
                      (after.pathId === iv.pathId || samePolyline(after.pts, iv.pts)),
                  );
                expect(overpaints, `${lbl}: #FFF6DF stays unburied`).toHaveLength(0);
              }
            } else {
              // Path-2: 0 #FFF6DF, exact 1 spearhead fill, mineral centerline spine intact
              expect(rec.fills.length, `${lbl}: exact 1 spearhead fill`).toBe(1);
              expect(
                rec.paints.filter((p) => isHexStyle(p.style, WARM_IVORY_GLOW)),
                `${lbl}: suppressed path emits 0 #FFF6DF`,
              ).toHaveLength(0);
              const primarySpine = rec.strokes.find(
                (s) => isHexStyle(s.style, PALETTE.textPrimary) && s.pts.length === 3 && !s.closed,
              );
              expect(primarySpine, `${lbl}: suppressed path emits PALETTE.textPrimary mineral spine`).toBeDefined();
              expect(primarySpine!.lineWidth, `${lbl}: mineral spine >= 1.25px`).toBeGreaterThanOrEqual(1.25 - 1e-4);
            }
          }
        }
      }
    }
  });

  it('keeps the midpoint sculpted double-diamond ricochet collar persistent across t in [0.05, 0.85] with glintR >= 8.5px and ZERO inner-ink sub-pixel clipping (ea1945ad [P2-1]) across all real scales including s = 0.516 disadvantage', () => {
    const tiers: readonly SkillVisualTier[] = ['light', 'heavy', 'ultimate'];
    const scales = [0.516, 0.629, 0.74, 0.96, 1.0, 1.3] as const;
    const fracs = [0.05, 0.15, 0.45, 0.75, 0.84] as const;

    for (const tier of tiers) {
      const minGlintForTier = tier === 'ultimate' ? 11.0 : tier === 'heavy' ? 10.0 : 8.5;
      for (const scale of scales) {
        const isBackRow = scale < 0.97;
        for (const fracT of fracs) {
          const eff = makeCurvedMetalEffect({
            ageMs: 145 * fracT,
            durationMs: 145,
            scale,
            isBackRow,
            skillTier: tier,
            isHeavy: tier !== 'light',
            isDetonate: tier === 'ultimate',
            isDisadvantage: scale <= 0.52,
            arcCurvature: 28,
            suppressCoreFlare: false,
          });
          const rec = createRecorder(false);
          drawElementProjectile(rec.ctx, eff, optsFull);
          const lbl = `collar tier=${tier} s=${scale} t=${fracT}`;
          assertClean(rec, lbl);

          // Outer amberBright diamond, inner textPrimary diamond, inner inkDeep halo, and 4-point glint star
          const outerAmber = rec.strokes.find(
            (s, i) =>
              i > 0 &&
              s.pathId === rec.strokes[i - 1]!.pathId &&
              isHexStyle(rec.strokes[i - 1]!.style, PALETTE.inkDeep) &&
              isHexStyle(s.style, PALETTE.amberBright) &&
              s.pts.length === 4 &&
              s.closed,
          );
          const innerPrimary = rec.strokes.find(
            (s, i) =>
              i > 0 &&
              s.pathId === rec.strokes[i - 1]!.pathId &&
              isHexStyle(rec.strokes[i - 1]!.style, PALETTE.inkDeep) &&
              isHexStyle(s.style, PALETTE.textPrimary) &&
              s.pts.length === 4 &&
              s.closed,
          );
          const innerInk = rec.strokes.find(
            (s, i) =>
              i + 1 < rec.strokes.length &&
              s.pathId === rec.strokes[i + 1]!.pathId &&
              isHexStyle(s.style, PALETTE.inkDeep) &&
              isHexStyle(rec.strokes[i + 1]!.style, PALETTE.textPrimary) &&
              s.pts.length === 4 &&
              s.closed,
          );
          const glintStar = rec.strokes.find(
            (s) => isHexStyle(s.style, PALETTE.elMetal) && s.pts.length === 8 && s.closed,
          );

          expect(outerAmber, `${lbl}: outer amberBright diamond present`).toBeDefined();
          expect(innerPrimary, `${lbl}: inner textPrimary diamond present`).toBeDefined();
          expect(innerInk, `${lbl}: inner inkDeep halo present`).toBeDefined();
          expect(glintStar, `${lbl}: 4-point star glint present`).toBeDefined();

          const glintR = polygonOuterRadius(glintStar!.pts);
          expect(glintR, `${lbl}: glintR >= ${minGlintForTier}px`).toBeGreaterThanOrEqual(minGlintForTier - 1e-3);
          expect(glintR, `${lbl}: glintR strictly capped <= 18px`).toBeLessThanOrEqual(18 + 1e-3);

          // Zero sub-pixel inner-ink clipping against outer amberBright diamond ([P2-1] closed across all scales!)
          const outerR = polygonOuterRadius(outerAmber!.pts);
          const innerR = polygonOuterRadius(innerPrimary!.pts);
          const diamondPerpGap = (outerR - innerR) / Math.SQRT2;
          const combinedHalfStroke = outerAmber!.lineWidth * 0.5 + innerInk!.lineWidth * 0.5;
          expect(
            diamondPerpGap,
            `${lbl}: perpendicular gap (${diamondPerpGap.toFixed(3)}) must strictly exceed combined half-stroke (${combinedHalfStroke.toFixed(3)})`,
          ).toBeGreaterThan(combinedHalfStroke + 0.25);
        }
      }
    }
  });

  it('preserves strict light < heavy < ultimate escalation, smooth scale-down for tiny s < 0.3, strict HUD clearance at scale=3.0 curv=±46, calm parity, and zero Map.set churn', () => {
    // 1. Strict light < heavy < ultimate escalation at late-flight back-row s = 0.629
    const bodyWidths: number[] = [];
    const ivoryWidths: number[] = [];
    const glintRadii: number[] = [];
    for (const tier of ['light', 'heavy', 'ultimate'] as const) {
      const rec = createRecorder(false);
      drawElementProjectile(
        rec.ctx,
        makeCurvedMetalEffect({
          ageMs: 145 * 0.78,
          durationMs: 145,
          scale: 0.629,
          skillTier: tier,
          isHeavy: tier !== 'light',
          isDetonate: tier === 'ultimate',
        }),
        optsFull,
      );
      assertClean(rec, `tier=${tier}`);
      const bodies = rec.strokes.filter(
        (s, i) =>
          i > 0 &&
          s.pathId === rec.strokes[i - 1]!.pathId &&
          isHexStyle(rec.strokes[i - 1]!.style, PALETTE.inkDeep) &&
          (isHexStyle(s.style, PALETTE.elMetal) || isHexStyle(s.style, PALETTE.amberBright)) &&
          s.pts.length === 3 &&
          !s.closed,
      );
      const ivories = rec.strokes.filter(
        (s) => isHexStyle(s.style, WARM_IVORY_GLOW) && s.pts.length === 3 && !s.closed,
      );
      const star = rec.strokes.find((s) => isHexStyle(s.style, PALETTE.elMetal) && s.pts.length === 8 && s.closed)!;
      bodyWidths.push(Math.max(...bodies.map((b) => b.lineWidth)));
      ivoryWidths.push(Math.max(...ivories.map((iv) => iv.lineWidth)));
      glintRadii.push(polygonOuterRadius(star.pts));
    }
    expect(bodyWidths[0]!).toBeLessThan(bodyWidths[1]!);
    expect(bodyWidths[1]!).toBeLessThan(bodyWidths[2]!);
    expect(ivoryWidths[0]!).toBeLessThan(ivoryWidths[1]!);
    expect(ivoryWidths[1]!).toBeLessThan(ivoryWidths[2]!);
    expect(glintRadii[0]!).toBeLessThan(glintRadii[1]!);
    expect(glintRadii[1]!).toBeLessThan(glintRadii[2]!);

    // 2. Tiny degenerate scale (s = 0.20, 0.10, 0.05, 0.01) scales down smoothly while keeping ivoryLw < bodyLw
    //    and verifying [P2-2] curvedRidge + glintStar lineWidths genuinely scale down with sFloor to 0.6px floor
    const tiny20 = createRecorder(false);
    const tiny10 = createRecorder(false);
    const tiny05 = createRecorder(false);
    const tiny01 = createRecorder(false);
    const normalLight = createRecorder(false);
    drawElementProjectile(tiny20.ctx, makeCurvedMetalEffect({ scale: 0.2 }), optsFull);
    drawElementProjectile(tiny10.ctx, makeCurvedMetalEffect({ scale: 0.1 }), optsFull);
    drawElementProjectile(tiny05.ctx, makeCurvedMetalEffect({ scale: 0.05 }), optsFull);
    drawElementProjectile(tiny01.ctx, makeCurvedMetalEffect({ scale: 0.01 }), optsFull);
    drawElementProjectile(normalLight.ctx, makeCurvedMetalEffect({ scale: 0.629 }), optsFull);
    assertClean(tiny20, 'tiny s=0.20');
    assertClean(tiny10, 'tiny s=0.10');
    assertClean(tiny05, 'tiny s=0.05');
    assertClean(tiny01, 'tiny s=0.01');
    for (const [label, r] of [
      ['s=0.20', tiny20],
      ['s=0.10', tiny10],
      ['s=0.05', tiny05],
      ['s=0.01', tiny01],
    ] as const) {
      const ivs = r.strokes.filter((s) => isHexStyle(s.style, WARM_IVORY_GLOW) && s.pts.length === 3);
      expect(ivs.length, `${label}: emits 2 ivory needles`).toBe(2);
      for (const iv of ivs) {
        const body = r.strokes.find(
          (s) => s.pathId === iv.pathId && (isHexStyle(s.style, PALETTE.elMetal) || isHexStyle(s.style, PALETTE.amberBright)),
        )!;
        expect(body.lineWidth, `${label}: body strictly wider than ivory even at tiny scale`).toBeGreaterThan(
          iv.lineWidth,
        );
      }
    }
    const maxBody = (r: G26Recorder): number =>
      Math.max(
        ...r.strokes
          .filter(
            (s) =>
              (isHexStyle(s.style, PALETTE.elMetal) || isHexStyle(s.style, PALETTE.amberBright)) &&
              s.pts.length === 3 &&
              !s.closed,
          )
          .map((s) => s.lineWidth),
      );
    const glintStarLw = (r: G26Recorder): number =>
      r.strokes.find((s) => isHexStyle(s.style, PALETTE.elMetal) && s.pts.length === 8 && s.closed)!.lineWidth;
    const curvedRidgeLw = (r: G26Recorder): number =>
      r.strokes.find((s) => isHexStyle(s.style, PALETTE.textPrimary) && s.pts.length === 5 && !s.closed)!.lineWidth;

    expect(maxBody(tiny20)).toBeLessThan(maxBody(normalLight));
    expect(glintStarLw(tiny20), '[P2-2] glintStar scales down at s=0.20').toBeLessThan(glintStarLw(normalLight));
    expect(glintStarLw(tiny01), '[P2-2] glintStar hits 0.6 floor at s=0.01').toBeCloseTo(0.6, 4);
    expect(glintStarLw(tiny10), '[P2-2] glintStar hits 0.6 floor at s=0.10').toBeCloseTo(0.6, 4);
    expect(curvedRidgeLw(tiny20), '[P2-2] curvedRidge scales down at s=0.20').toBeLessThan(curvedRidgeLw(normalLight));
    expect(curvedRidgeLw(tiny01), '[P2-2] curvedRidge hits 0.6 floor at s=0.01').toBeCloseTo(0.6, 4);
    expect(curvedRidgeLw(tiny10), '[P2-2] curvedRidge hits 0.6 floor at s=0.10').toBeCloseTo(0.6, 4);

    // 3. Extreme stress HUD clearance: scale = 3.0, ultimate, arcCurvature = ±46 across front/back trajectories & late ages
    for (const tr of [
      { label: 'allyFront->foeBack0', src: BATTLE_STAGE_SLOTS.allyFront, dst: BATTLE_STAGE_SLOTS.foeBackSlots[0], back: true },
      { label: 'allyFront->foeBack1', src: BATTLE_STAGE_SLOTS.allyFront, dst: BATTLE_STAGE_SLOTS.foeBackSlots[1], back: true },
      { label: 'foeBack1->allyFront', src: BATTLE_STAGE_SLOTS.foeBackSlots[1], dst: BATTLE_STAGE_SLOTS.allyFront, back: false },
    ] as const) {
      for (const curv of [46, -46] as const) {
        for (const ageMs of [24, 72, 140, 155] as const) {
          const rec = createRecorder(false);
          drawElementProjectile(
            rec.ctx,
            makeCurvedMetalEffect({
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
              arcCurvature: curv,
            }),
            optsFull,
          );
          assertClean(rec, `stress ${tr.label} curv=${curv} age=${ageMs}`);
          expect(rec.paints.length, `stress ${tr.label} curv=${curv} age=${ageMs} must actively draw`).toBeGreaterThan(0);
          expect(rec.beziers() + rec.quadratics() + rec.arcCount() + rec.ellipseCount()).toBe(0);
          const backBand = rec.samples.filter((sp) => sp.x + sp.pad >= 890);
          if (backBand.length > 0) {
            const bb = paintedBounds(rec, (sp) => sp.x + sp.pad >= 890);
            expect(bb.minY, `stress ${tr.label} curv=${curv} age=${ageMs} clears y=288`).toBeGreaterThan(288);
            expect(bb.maxY, `stress ${tr.label} curv=${curv} age=${ageMs} clears y=384`).toBeLessThan(384);
          }
          const frontBand = rec.samples.filter((sp) => sp.x - sp.pad < 890);
          if (frontBand.length > 0) {
            const fb = paintedBounds(rec, (sp) => sp.x - sp.pad < 890);
            expect(fb.minY, `stress ${tr.label} curv=${curv} age=${ageMs} clears y=219`).toBeGreaterThan(219);
            expect(fb.maxY, `stress ${tr.label} curv=${curv} age=${ageMs} clears y=382`).toBeLessThan(382);
          }
        }
      }
    }

    // Also verify foeBack1->allyBack0 diagonal cross-row at scale=3.0, ultimate, curv=±46 stays 100% clear of
    // foePrimaryPlate, snipePill0 ([J]/[K]), and foeFrontLockPill (matching [R7-4] HUD zones)
    const hudZones = [
      { name: 'foePrimaryPlate', xMin: 646, xMax: 914, yMin: Number.NEGATIVE_INFINITY, yMax: 219 },
      { name: 'snipePill0', xMin: 892, xMax: 1040, yMin: 256, yMax: 288 },
      { name: 'foeFrontLockPill', xMin: 712, xMax: 848, yMin: 382, yMax: 422 },
    ] as const;
    for (const curv of [46, -46] as const) {
      for (const ageMs of [10, 55, 110, 145] as const) {
        const rec = createRecorder(false);
        drawElementProjectile(
          rec.ctx,
          makeCurvedMetalEffect({
            ageMs,
            durationMs: 185,
            sourceX: BATTLE_STAGE_SLOTS.foeBackSlots[1].x,
            sourceY: BATTLE_STAGE_SLOTS.foeBackSlots[1].y,
            x: BATTLE_STAGE_SLOTS.allyBackSlots[0].x,
            y: BATTLE_STAGE_SLOTS.allyBackSlots[0].y,
            isBackRow: true,
            scale: 3.0,
            skillTier: 'ultimate',
            isHeavy: true,
            isDetonate: true,
            arcCurvature: curv,
          }),
          optsFull,
        );
        assertClean(rec, `stress foeBack1->allyBack0 curv=${curv} age=${ageMs}`);
        expect(rec.paints.length).toBeGreaterThan(0);
        for (const sp of rec.samples) {
          for (const z of hudZones) {
            const inside = sp.x >= z.xMin && sp.x <= z.xMax && sp.y >= z.yMin && sp.y <= z.yMax;
            expect(
              inside,
              `stress foeBack1->allyBack0 curv=${curv} age=${ageMs}: (${sp.x.toFixed(1)}, ${sp.y.toFixed(1)}) clipped ${z.name}`,
            ).toBe(false);
          }
        }
      }
    }

    // 4. Calm parity (steady === live 1:1, unconditional active paint > 0, 0 #FFF6DF, minimal mock) & 0 Map.set churn
    const base = makeCurvedMetalEffect({ ageMs: 108, durationMs: 145, scale: 0.629 });
    const steadyStim = createRecorder();
    const liveStim = createRecorder();
    const rmRec = createRecorder();
    const bothRec = createRecorder();
    const minRec = createRecorder(true);
    drawElementProjectile(steadyStim.ctx, { ...base, suppressCoreFlare: false }, optsStim);
    drawElementProjectile(liveStim.ctx, { ...base, suppressCoreFlare: true }, optsStim);
    drawElementProjectile(rmRec.ctx, { ...base, suppressCoreFlare: false }, optsRm);
    drawElementProjectile(bothRec.ctx, { ...base, suppressCoreFlare: true }, optsBoth);
    drawElementProjectile(minRec.ctx, { ...base, suppressCoreFlare: false }, optsFull);

    assertClean(minRec, 'minimal mock curved metal');
    expect(minRec.paints.length).toBeGreaterThan(0);
    for (const [label, r] of [
      ['steadyStim', steadyStim],
      ['liveStim', liveStim],
      ['rmRec', rmRec],
      ['bothRec', bothRec],
    ] as const) {
      assertClean(r, label);
      expect(r.paints.length, `${label}: must actively paint so calm parity & 0 #FFF6DF assertions are non-vacuous`).toBeGreaterThan(0);
      expect(r.paints.filter((p) => isHexStyle(p.style, WARM_IVORY_GLOW)), `${label}: 0 #FFF6DF`).toHaveLength(0);
    }
    expect(liveStim.paints).toEqual(steadyStim.paints);
    expect(bothRec.paints).toEqual(rmRec.paints);

    // Late-flight (t = 0.82) calm exclusion: calm modes do NOT receive curved Metal alpha boost
    const lateEffect = makeCurvedMetalEffect({ ageMs: 145 * 0.82, durationMs: 145, scale: 0.629 });
    const fullLate = createRecorder();
    const stimLate = createRecorder();
    const rmLate = createRecorder();
    drawElementProjectile(fullLate.ctx, lateEffect, optsFull);
    drawElementProjectile(stimLate.ctx, lateEffect, optsStim);
    drawElementProjectile(rmLate.ctx, lateEffect, optsRm);
    expect(fullLate.paints.length, 't=0.82 full curved metal actively paints').toBeGreaterThan(0);
    const fullLateMaxAlpha = Math.max(0, ...fullLate.paints.map((p) => p.effectiveAlpha));
    expect(fullLateMaxAlpha, 't=0.82 full curved metal stays vivid').toBeGreaterThanOrEqual(0.32);
    for (const [label, r] of [
      ['stimLate', stimLate],
      ['rmLate', rmLate],
    ] as const) {
      const calmMaxAlpha = Math.max(0, ...r.paints.map((p) => p.effectiveAlpha));
      expect(r.paints.length, `${label} t=0.82: calm early-returns without curved alpha boost`).toBe(0);
      expect(calmMaxAlpha, `${label} t=0.82: strictly fainter than full curved metal`).toBeLessThan(fullLateMaxAlpha);
    }

    // Zero Tier-2 WITH_ALPHA_CACHE Map.set churn after warm-up
    const warmRec = createRecorder();
    for (const opts of [optsFull, optsStim, optsRm, optsBoth] as readonly ElementalDrawOptions[]) {
      drawElementProjectile(warmRec.ctx, base, opts);
      drawElementProjectile(warmRec.ctx, { ...base, suppressCoreFlare: true }, opts);
    }
    const mapSetSpy = vi.spyOn(Map.prototype, 'set');
    try {
      const hotRec = createRecorder();
      for (const opts of [optsFull, optsStim, optsRm, optsBoth] as readonly ElementalDrawOptions[]) {
        drawElementProjectile(hotRec.ctx, base, opts);
        drawElementProjectile(hotRec.ctx, { ...base, suppressCoreFlare: true }, opts);
      }
      expect(mapSetSpy, 'Moment G2.6 curved Metal must have 0 Map.set churn').not.toHaveBeenCalled();
    } finally {
      mapSetSpy.mockRestore();
    }
  });

  it('[P1-1] separates adjacent curved Metal rails on heavy (s = 1.10..1.30) and ultimate (s = 0.516..1.30) so rail #1/#2 inkDeep halos NEVER bury rail #0/#1 #FFF6DF cores while preserving HUD zone clearance and cross-element/straight-Metal parity', () => {
    const cases: readonly {
      readonly tier: SkillVisualTier;
      readonly scales: readonly number[];
      readonly expectedRails: number;
    }[] = [
      { tier: 'ultimate', scales: [0.516, 0.629, 0.9472, 1.28, 1.3], expectedRails: 3 },
      { tier: 'heavy', scales: [1.1, 1.2, 1.3], expectedRails: 2 },
    ];

    for (const c of cases) {
      for (const scale of c.scales) {
        const isBackRow = scale < 0.97;
        for (const fracT of [0.05, 0.15, 0.45, 0.75, 0.85] as const) {
          for (const curv of [28, -28, 46, -46] as const) {
            const eff = makeCurvedMetalEffect({
              ageMs: 185 * fracT,
              durationMs: 185,
              scale,
              isBackRow,
              skillTier: c.tier,
              isHeavy: true,
              isDetonate: c.tier === 'ultimate',
              isDisadvantage: scale <= 0.52,
              arcCurvature: curv,
              suppressCoreFlare: false,
            });
            const rec = createRecorder(false);
            drawElementProjectile(rec.ctx, eff, optsFull);
            const lbl = `railSep ${c.tier} s=${scale} t=${fracT} curv=${curv}`;
            assertClean(rec, lbl);
            expect(rec.beziers() + rec.quadratics() + rec.arcCount() + rec.ellipseCount(), `${lbl}: 0 curves/arcs`).toBe(0);

            const railBodies = rec.strokes.filter(
              (s, i) =>
                i > 0 &&
                s.pathId === rec.strokes[i - 1]!.pathId &&
                isHexStyle(rec.strokes[i - 1]!.style, PALETTE.inkDeep) &&
                (isHexStyle(s.style, PALETTE.elMetal) || isHexStyle(s.style, PALETTE.amberBright)) &&
                s.pts.length === 3 &&
                !s.closed,
            );
            const railIvories = rec.strokes.filter(
              (s) => isHexStyle(s.style, WARM_IVORY_GLOW) && s.pts.length === 3 && !s.closed,
            );
            expect(railBodies.length, `${lbl}: ${c.expectedRails} curved rail bodies`).toBe(c.expectedRails);
            expect(railIvories.length, `${lbl}: ${c.expectedRails} #FFF6DF specular cores`).toBe(c.expectedRails);

            for (let i = 0; i < railBodies.length - 1; i += 1) {
              const prevBody = railBodies[i]!;
              const nextBody = railBodies[i + 1]!;
              const prevIvory = railIvories.find((iv) => iv.pathId === prevBody.pathId)!;
              const nextInk = rec.strokes.find(
                (s) => s.pathId === nextBody.pathId && isHexStyle(s.style, PALETTE.inkDeep),
              )!;
              expect(prevIvory, `${lbl}: rail #${i} ivory exists`).toBeDefined();
              expect(nextInk, `${lbl}: rail #${i + 1} inkDeep exists`).toBeDefined();

              const bendPrev = prevBody.pts[1]!;
              const bendNext = nextBody.pts[1]!;
              const railBendSep = Math.hypot(bendNext.x - bendPrev.x, bendNext.y - bendPrev.y);
              const corePlusInkHalf = prevIvory.lineWidth * 0.5 + nextInk.lineWidth * 0.5;
              expect(
                railBendSep,
                `${lbl}: rail #${i}->#${i + 1} bend sep (${railBendSep.toFixed(3)}) must clear rail #${i} #FFF6DF core + rail #${i + 1} inkDeep halo (${corePlusInkHalf.toFixed(3)})`,
              ).toBeGreaterThan(corePlusInkHalf);

              if (c.tier === 'heavy') {
                expect(
                  railBendSep,
                  `${lbl}: heavy twin rails keep >= 1.5px core-to-ink margin`,
                ).toBeGreaterThan(corePlusInkHalf + 1.5);
              }
            }
          }
        }
      }
    }

    // Cross-element (earth/wood/water/fire) curved + straight Metal (arcCurvature = 0) zero-regression parity:
    // none of them receive the curved Metal late-flight fade boost (all early-return at t = 0.82 while actively painting at t = 0.50).
    const nonBoostCases: readonly { readonly label: string; readonly element: ElementId; readonly arcCurvature: number }[] = [
      { label: 'curved-earth', element: 'earth', arcCurvature: 28 },
      { label: 'curved-wood', element: 'wood', arcCurvature: 28 },
      { label: 'curved-water', element: 'water', arcCurvature: 28 },
      { label: 'curved-fire', element: 'fire', arcCurvature: 28 },
      { label: 'straight-metal', element: 'metal', arcCurvature: 0 },
    ];
    for (const nc of nonBoostCases) {
      const midEff = makeCurvedMetalEffect({
        element: nc.element,
        color: ELEMENT_COLORS[nc.element],
        arcCurvature: nc.arcCurvature,
        ageMs: 145 * 0.5,
        durationMs: 145,
        scale: 0.74,
      });
      const lateEff = { ...midEff, ageMs: 145 * 0.82 };

      const midRec = createRecorder(false);
      const midCalmRec = createRecorder(false);
      const lateRec = createRecorder(false);
      drawElementProjectile(midRec.ctx, midEff, optsFull);
      drawElementProjectile(midCalmRec.ctx, midEff, optsStim);
      drawElementProjectile(lateRec.ctx, lateEff, optsFull);

      assertClean(midRec, `${nc.label} mid full`);
      assertClean(midCalmRec, `${nc.label} mid calm`);
      assertClean(lateRec, `${nc.label} late full`);
      expect(midRec.paints.length, `${nc.label}: actively paints at t=0.50`).toBeGreaterThan(0);
      expect(midCalmRec.paints.length, `${nc.label}: calm actively paints at t=0.50`).toBeGreaterThan(0);
      expect(
        midCalmRec.paints.filter((p) => isHexStyle(p.style, WARM_IVORY_GLOW)),
        `${nc.label}: calm emits 0 #FFF6DF`,
      ).toHaveLength(0);
      expect(
        Math.max(0, ...midRec.paints.map((p) => p.effectiveAlpha)),
        `${nc.label}: peak alpha <= 0.82`,
      ).toBeLessThanOrEqual(0.82);
      expect(
        lateRec.paints.length,
        `${nc.label}: keeps standard easeOutCubic decay (no curved Metal fade boost at t=0.82)`,
      ).toBe(0);
      if (nc.element === 'metal') {
        expect(
          midRec.beziers() + midRec.quadratics() + midRec.arcCount() + midRec.ellipseCount(),
          'straight metal: strictly 0 curves/arcs',
        ).toBe(0);
      }
    }
  });

  it('end-to-end BattleVfxDirector: reproduces late-flight cross-row curved Metal hit & shield_break captures (t ≈ 0.78) with bold rails, gleaming collar, 0 curves, non-vacuous active calm (t ∈ [0.45, 0.65]) with 0 #FFF6DF, and no calm boost at t = 0.82', () => {
    const makeEv = (
      id: string,
      kind: BattleEventView['kind'],
      effectiveness: BattleEventView['effectiveness'],
    ): BattleEventView => ({
      id,
      kind,
      sourceId: 'ally_1',
      targetId: 'foe_2',
      value: kind === 'shield_break' ? 0 : 28,
      effectiveness,
      label: kind === 'shield_break' ? '破盾' : '28',
    });

    const getInternals = (dir: BattleVfxDirector) =>
      dir as unknown as {
        stageEffects: Array<{ kind: string; ageMs: number; durationMs: number }>;
        activeParticleCount: number;
      };

    const drawProjectiles = (dir: BattleVfxDirector): { readonly rec: G26Recorder; readonly t: number } => {
      const internal = getInternals(dir);
      internal.stageEffects = internal.stageEffects.filter((e) => e.kind === 'element_projectile');
      internal.activeParticleCount = 0;
      expect(internal.stageEffects.length).toBeGreaterThan(0);
      const proj = internal.stageEffects[0]!;
      const t = proj.ageMs / proj.durationMs;
      const rec = createRecorder();
      dir.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      return { rec, t };
    };

    const advanceProjectileTo = (dir: BattleVfxDirector, targetT: number): void => {
      const internal = getInternals(dir);
      for (let step = 0; step < 50; step += 1) {
        const proj = internal.stageEffects.find((e) => e.kind === 'element_projectile');
        if (proj && proj.ageMs / proj.durationMs >= targetT) break;
        dir.update(0.01);
      }
    };

    const scenarios = [
      { label: 'hit-neutral', effectiveness: 'neutral' as const, withShieldBreak: false },
      { label: 'hit-advantage', effectiveness: 'advantage' as const, withShieldBreak: false },
      { label: 'shield_break-neutral', effectiveness: 'neutral' as const, withShieldBreak: true },
      { label: 'shield_break-advantage', effectiveness: 'advantage' as const, withShieldBreak: true },
    ] as const;

    for (const sc of scenarios) {
      const fullDir = new BattleVfxDirector({ reducedMotion: false, reducedStimulus: false });
      const calmDir = new BattleVfxDirector({ reducedMotion: false, reducedStimulus: true });
      const ctx = {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeBackSlots[0],
        element: 'metal' as ElementId,
        skillTier: 'light' as const,
        multiHitIndex: 0,
        multiHitTotal: 2,
      };
      const hitEv = makeEv(`g26_e2e_${sc.label}_hit`, 'hit', sc.effectiveness);
      fullDir.trigger(hitEv, ctx);
      calmDir.trigger(hitEv, ctx);

      if (sc.withShieldBreak) {
        const breakEv = makeEv(`g26_e2e_${sc.label}_break`, 'shield_break', null);
        const breakCtx = { targetPos: BATTLE_STAGE_SLOTS.foeBackSlots[0], delayMs: 0 };
        fullDir.trigger(breakEv, breakCtx);
        calmDir.trigger(breakEv, breakCtx);
        expect(
          getInternals(fullDir).stageEffects.some((e) => e.kind === 'frost_ring'),
          `${sc.label}: genuine shield_break spawns frost_ring`,
        ).toBe(true);
        expect(
          getInternals(calmDir).stageEffects.some((e) => e.kind === 'frost_ring'),
          `${sc.label}: calm genuine shield_break spawns frost_ring`,
        ).toBe(true);
      }

      // 1. Sample fullDir in late flight [0.75, 0.86]
      advanceProjectileTo(fullDir, 0.76);
      const { rec: fRec, t: fullT } = drawProjectiles(fullDir);
      expect(fullT, `${sc.label} full e2e sampled in late flight [0.75, 0.86]`).toBeGreaterThanOrEqual(0.75);
      expect(fullT, `${sc.label} full e2e sampled in late flight [0.75, 0.86]`).toBeLessThanOrEqual(0.86);
      assertClean(fRec, `e2e late-flight curved metal full (${sc.label})`);
      expect(fRec.paints.length, `${sc.label}: full e2e actively paints in late flight`).toBeGreaterThan(0);
      expect(fRec.beziers() + fRec.quadratics() + fRec.arcCount() + fRec.ellipseCount()).toBe(0);

      const railBodies = fRec.strokes.filter(
        (s, i) =>
          i > 0 &&
          s.pathId === fRec.strokes[i - 1]!.pathId &&
          isHexStyle(fRec.strokes[i - 1]!.style, PALETTE.inkDeep) &&
          (isHexStyle(s.style, PALETTE.elMetal) || isHexStyle(s.style, PALETTE.amberBright)) &&
          s.pts.length === 3 &&
          !s.closed,
      );
      expect(railBodies.length).toBe(2);
      for (const b of railBodies) {
        expect(b.lineWidth).toBeGreaterThanOrEqual(3.4 - 1e-4);
        expect(b.effectiveAlpha).toBeGreaterThanOrEqual(0.32);
      }
      if (sc.effectiveness === 'advantage') {
        const ivories = fRec.strokes.filter((s) => isHexStyle(s.style, WARM_IVORY_GLOW) && s.pts.length === 3);
        expect(ivories.length, `${sc.label}: advantage curved metal emits 2 unburied #FFF6DF needles in late flight`).toBe(2);
        for (const iv of ivories) {
          expect(iv.lineWidth).toBeGreaterThanOrEqual(1.25 - 1e-4);
        }
      }
      const star = fRec.strokes.find((s) => isHexStyle(s.style, PALETTE.elMetal) && s.pts.length === 8 && s.closed);
      expect(star, `${sc.label}: keeps midpoint ricochet collar`).toBeDefined();
      expect(polygonOuterRadius(star!.pts)).toBeGreaterThanOrEqual(8.5);

      // 2. Sample calmDir while actively painting (t ∈ [0.45, 0.65]): unconditional paints.length > 0 + 0 #FFF6DF
      advanceProjectileTo(calmDir, 0.5);
      const { rec: cRec, t: calmActiveT } = drawProjectiles(calmDir);
      expect(calmActiveT, `${sc.label} calm active sample in [0.45, 0.65]`).toBeGreaterThanOrEqual(0.45);
      expect(calmActiveT, `${sc.label} calm active sample in [0.45, 0.65]`).toBeLessThanOrEqual(0.65);
      assertClean(cRec, `e2e active curved metal calm (${sc.label})`);
      expect(cRec.paints.length, `${sc.label}: calmDir actively paints at t ∈ [0.45, 0.65]`).toBeGreaterThan(0);
      expect(
        cRec.paints.filter((p) => isHexStyle(p.style, WARM_IVORY_GLOW)),
        `${sc.label}: active calmDir emits 0 #FFF6DF`,
      ).toHaveLength(0);

      // 3. Dedicated late-flight (t ≈ 0.82) check proving calmDir does NOT receive curved alpha boost
      advanceProjectileTo(fullDir, 0.82);
      advanceProjectileTo(calmDir, 0.82);
      const { rec: fLateRec, t: fullLateT } = drawProjectiles(fullDir);
      const { rec: cLateRec, t: calmLateT } = drawProjectiles(calmDir);
      expect(fullLateT, `${sc.label} full late sample >= 0.80`).toBeGreaterThanOrEqual(0.8);
      expect(fullLateT, `${sc.label} full late sample <= 0.90`).toBeLessThanOrEqual(0.9);
      expect(calmLateT, `${sc.label} calm late sample >= 0.80`).toBeGreaterThanOrEqual(0.8);
      expect(calmLateT, `${sc.label} calm late sample <= 0.90`).toBeLessThanOrEqual(0.9);
      assertClean(fLateRec, `e2e t=0.82 full (${sc.label})`);
      assertClean(cLateRec, `e2e t=0.82 calm (${sc.label})`);

      const fullLateMaxAlpha = Math.max(0, ...fLateRec.paints.map((p) => p.effectiveAlpha));
      const calmLateMaxAlpha = Math.max(0, ...cLateRec.paints.map((p) => p.effectiveAlpha));
      expect(fLateRec.paints.length, `${sc.label}: full curved Metal stays visible at t≈0.82`).toBeGreaterThan(0);
      expect(fullLateMaxAlpha, `${sc.label}: full curved Metal sustains alpha at t≈0.82`).toBeGreaterThanOrEqual(0.24);
      expect(cLateRec.paints.length, `${sc.label}: calm mode early-returns without curved alpha boost at t≈0.82`).toBe(0);
      expect(
        calmLateMaxAlpha,
        `${sc.label}: calm mode stays strictly fainter than full curved Metal at t≈0.82`,
      ).toBeLessThan(fullLateMaxAlpha);
    }
  });
});
