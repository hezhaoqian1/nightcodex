import { describe, expect, it, vi } from 'vitest';
import { BATTLE_STAGE_SLOTS, VIEWPORT, type Point2D } from '../src/render/coords';
import type { SkillVisualTier } from '../src/render/fxSkillCatalog';
import { ELEMENT_COLORS, PALETTE, hexToRgb, type ElementId } from '../src/render/palette';
import { BattleVfxDirector, type VfxTriggerContext } from '../src/render/vfx';
import {
  WARM_IVORY_GLOW,
  drawElementProjectile,
  getElementalDrawOptions,
  type ElementalDrawOptions,
  type ElementalEffectView,
} from '../src/render/vfxElements';
import type { BattleEventKind, BattleEventView } from '../src/ui/viewModel';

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
  miterLimit: number;
}

interface RecordedSeg {
  readonly x0: number;
  readonly y0: number;
  readonly x1: number;
  readonly y1: number;
}

interface RecordedArc {
  readonly worldX: number;
  readonly worldY: number;
  readonly worldRadius: number;
  readonly startAngle: number;
  readonly endAngle: number;
}

interface SampledPoint {
  readonly x: number;
  readonly y: number;
  readonly pad: number;
}

interface RecordedPaint {
  readonly op: 'fill' | 'stroke';
  readonly pathId: number;
  readonly style: string;
  readonly globalAlpha: number;
  readonly effectiveAlpha: number;
  readonly lineWidth: number;
  readonly pts: readonly Point2D[];
  readonly segs: readonly RecordedSeg[];
  readonly closed: boolean;
  readonly isArcPath: boolean;
  readonly arcRadius: number;
  readonly samples: readonly SampledPoint[];
}

interface G4Recorder {
  readonly ctx: CanvasRenderingContext2D;
  readonly opNames: string[];
  readonly paints: RecordedPaint[];
  readonly fills: RecordedPaint[];
  readonly strokes: RecordedPaint[];
  readonly arcs: RecordedArc[];
  readonly samples: SampledPoint[];
  readonly rotations: number[];
  readonly lineWidths: number[];
  readonly nonFinite: string[];
  readonly blurViolations: number[];
  readonly curves: () => number;
  readonly saveDepth: () => number;
  readonly minSaveDepth: () => number;
}

interface InternalStageEffect {
  kind: string;
  ageMs: number;
  durationMs: number;
  x: number;
  y: number;
  sourceX: number;
  sourceY: number;
  angle: number;
  scale: number;
  isBackRow?: boolean;
  element?: ElementId | null;
}

interface DirectorInternals {
  stageEffects: InternalStageEffect[];
  particles: Array<{ active: boolean }>;
  activeParticleCount: number;
}

const DARK_FLOOR_HEX = '#101724';
const ALLY_BACK_0_KEYCAP_BOX = {
  minX: 158,
  maxX: 234,
  minY: 184,
  maxY: 296,
} as const;

function getInternals(dir: BattleVfxDirector): DirectorInternals {
  return dir as unknown as DirectorInternals;
}

function isolateStageKind(dir: BattleVfxDirector, kind: string): InternalStageEffect {
  const internals = getInternals(dir);
  internals.stageEffects = internals.stageEffects.filter((fx) => fx.kind === kind);
  internals.activeParticleCount = 0;
  for (const p of internals.particles) {
    if (p !== undefined) {
      p.active = false;
    }
  }
  expect(internals.stageEffects.length, `expected exactly 1 isolated ${kind}`).toBe(1);
  return internals.stageEffects[0]!;
}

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

function createG4Recorder(minimal = false): G4Recorder {
  const opNames: string[] = [];
  const paints: RecordedPaint[] = [];
  const fills: RecordedPaint[] = [];
  const strokes: RecordedPaint[] = [];
  const arcs: RecordedArc[] = [];
  const samples: SampledPoint[] = [];
  const rotations: number[] = [];
  const lineWidths: number[] = [];
  const nonFinite: string[] = [];
  const blurViolations: number[] = [];

  let depth = 0;
  let minDepth = 0;
  let curveCount = 0;
  let pathId = 0;
  let curLocal: Point2D | null = null;
  let subpathStartLocal: Point2D | null = null;
  let curPts: Point2D[] = [];
  let curSamplePts: Point2D[] = [];
  let curSegs: RecordedSeg[] = [];
  let curClosed = false;
  let curIsArc = false;
  let curArcRadius = 0;

  let m: AffineMatrix = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };
  let state: CanvasState = {
    fillStyle: PALETTE.inkDeep,
    strokeStyle: PALETTE.inkDeep,
    globalAlpha: 1,
    lineWidth: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
    miterLimit: 10,
  };
  const stack: Array<{ state: CanvasState; mat: AffineMatrix }> = [];

  const toWorld = (x: number, y: number): Point2D => ({
    x: m.a * x + m.c * y + m.e,
    y: m.b * x + m.d * y + m.f,
  });

  const scaleMag = (): number => Math.max(Math.hypot(m.a, m.b), Math.hypot(m.c, m.d));

  const checkFinite = (label: string, vals: readonly number[]): void => {
    for (let i = 0; i < vals.length; i += 1) {
      if (!Number.isFinite(vals[i])) {
        nonFinite.push(`${label}[${i}]=${String(vals[i])}`);
      }
    }
  };

  const commitPaint = (op: 'fill' | 'stroke', style: string): void => {
    const pad = op === 'stroke' ? state.lineWidth * scaleMag() * 0.5 : 0;
    const paintSamples: SampledPoint[] = curSamplePts.map((p) => ({ x: p.x, y: p.y, pad }));
    for (const sp of paintSamples) {
      samples.push(sp);
    }
    const rec: RecordedPaint = {
      op,
      pathId,
      style,
      globalAlpha: state.globalAlpha,
      effectiveAlpha: state.globalAlpha * parseAlpha(style),
      lineWidth: state.lineWidth,
      pts: curPts.slice(),
      segs: curSegs.slice(),
      closed: curClosed,
      isArcPath: curIsArc,
      arcRadius: curArcRadius,
      samples: paintSamples,
    };
    paints.push(rec);
    if (op === 'fill') fills.push(rec);
    else strokes.push(rec);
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
    get miterLimit(): number {
      return state.miterLimit;
    },
    set miterLimit(v: number) {
      checkFinite('miterLimit', [v]);
      state.miterLimit = v;
    },
    get shadowBlur(): number {
      return 0;
    },
    set shadowBlur(v: number) {
      checkFinite('shadowBlur', [v]);
      if (v > 0) blurViolations.push(v);
    },
    font: '12px sans-serif',
    textAlign: 'center',
    textBaseline: 'middle',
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
      curLocal = null;
      subpathStartLocal = null;
      curPts = [];
      curSamplePts = [];
      curSegs = [];
      curClosed = false;
      curIsArc = false;
      curArcRadius = 0;
      opNames.push('beginPath');
    },
    closePath(): void {
      curClosed = true;
      if (curLocal && subpathStartLocal) {
        const w0 = toWorld(curLocal.x, curLocal.y);
        const w1 = toWorld(subpathStartLocal.x, subpathStartLocal.y);
        if (Math.hypot(w1.x - w0.x, w1.y - w0.y) > 1e-6) {
          curSegs.push({ x0: w0.x, y0: w0.y, x1: w1.x, y1: w1.y });
          for (let i = 1; i <= 10; i += 1) {
            const u = i / 10;
            curSamplePts.push(
              toWorld(
                curLocal.x + (subpathStartLocal.x - curLocal.x) * u,
                curLocal.y + (subpathStartLocal.y - curLocal.y) * u,
              ),
            );
          }
        }
        curLocal = { x: subpathStartLocal.x, y: subpathStartLocal.y };
      }
      opNames.push('closePath');
    },
    moveTo(x: number, y: number): void {
      checkFinite('moveTo', [x, y]);
      curLocal = { x, y };
      subpathStartLocal = { x, y };
      const w = toWorld(x, y);
      curPts.push(w);
      curSamplePts.push(w);
      opNames.push('moveTo');
    },
    lineTo(x: number, y: number): void {
      checkFinite('lineTo', [x, y]);
      const wEnd = toWorld(x, y);
      if (curLocal) {
        const wStart = toWorld(curLocal.x, curLocal.y);
        curSegs.push({ x0: wStart.x, y0: wStart.y, x1: wEnd.x, y1: wEnd.y });
        for (let i = 1; i <= 10; i += 1) {
          const u = i / 10;
          curSamplePts.push(
            toWorld(curLocal.x + (x - curLocal.x) * u, curLocal.y + (y - curLocal.y) * u),
          );
        }
      } else {
        subpathStartLocal = { x, y };
        curSamplePts.push(wEnd);
      }
      curPts.push(wEnd);
      curLocal = { x, y };
      opNames.push('lineTo');
    },
    arc(x: number, y: number, r: number, sa: number, ea: number): void {
      checkFinite('arc', [x, y, r, sa, ea]);
      curveCount += 1;
      const center = toWorld(x, y);
      const worldRadius = r * scaleMag();
      const steps = 24;
      let prev: Point2D | null = null;
      for (let i = 0; i <= steps; i += 1) {
        const ang = sa + (ea - sa) * (i / steps);
        const pt = toWorld(x + Math.cos(ang) * r, y + Math.sin(ang) * r);
        curSamplePts.push(pt);
        curPts.push(pt);
        if (prev !== null) {
          curSegs.push({ x0: prev.x, y0: prev.y, x1: pt.x, y1: pt.y });
        }
        prev = pt;
      }
      curLocal = { x: x + Math.cos(ea) * r, y: y + Math.sin(ea) * r };
      curIsArc = true;
      curArcRadius = worldRadius;
      arcs.push({
        worldX: center.x,
        worldY: center.y,
        worldRadius,
        startAngle: sa,
        endAngle: ea,
      });
      opNames.push('arc');
    },
    stroke(): void {
      lineWidths.push(state.lineWidth);
      commitPaint('stroke', state.strokeStyle);
      opNames.push('stroke');
    },
    fill(): void {
      commitPaint('fill', state.fillStyle);
      opNames.push('fill');
    },
    rect(): void {},
    clip(): void {},
    fillRect(): void {},
    strokeRect(): void {},
    clearRect(): void {},
    fillText(): void {},
    strokeText(): void {},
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
      curveCount += 1;
      const cosR = Math.cos(rot);
      const sinR = Math.sin(rot);
      for (let i = 0; i <= 20; i += 1) {
        const ang = sa + (ea - sa) * (i / 20);
        const ex = Math.cos(ang) * rx;
        const ey = Math.sin(ang) * ry;
        curSamplePts.push(toWorld(x + ex * cosR - ey * sinR, y + ex * sinR + ey * cosR));
      }
      opNames.push('ellipse');
    };
    ctxObj.quadraticCurveTo = (cpx: number, cpy: number, x: number, y: number) => {
      checkFinite('quadraticCurveTo', [cpx, cpy, x, y]);
      curveCount += 1;
      const wEnd = toWorld(x, y);
      if (curLocal) {
        for (let i = 1; i <= 20; i += 1) {
          const u = i / 20;
          const inv = 1 - u;
          const qx = inv * inv * curLocal.x + 2 * inv * u * cpx + u * u * x;
          const qy = inv * inv * curLocal.y + 2 * inv * u * cpy + u * u * y;
          curSamplePts.push(toWorld(qx, qy));
        }
      } else {
        curSamplePts.push(wEnd);
      }
      curPts.push(wEnd);
      curLocal = { x, y };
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
      curveCount += 1;
      const wEnd = toWorld(x, y);
      if (curLocal) {
        for (let i = 1; i <= 24; i += 1) {
          const u = i / 24;
          const inv = 1 - u;
          const bx =
            inv * inv * inv * curLocal.x +
            3 * inv * inv * u * c1x +
            3 * inv * u * u * c2x +
            u * u * u * x;
          const by =
            inv * inv * inv * curLocal.y +
            3 * inv * inv * u * c1y +
            3 * inv * u * u * c2y +
            u * u * u * y;
          curSamplePts.push(toWorld(bx, by));
        }
      } else {
        curSamplePts.push(wEnd);
      }
      curPts.push(wEnd);
      curLocal = { x, y };
      opNames.push('bezierCurveTo');
    };
    ctxObj.setLineDash = () => {};
    ctxObj.measureText = (t: string) => ({ width: t.length * 10 });
  }

  return {
    ctx: ctxObj as unknown as CanvasRenderingContext2D,
    opNames,
    paints,
    fills,
    strokes,
    arcs,
    samples,
    rotations,
    lineWidths,
    nonFinite,
    blurViolations,
    curves: () => curveCount,
    saveDepth: () => depth,
    minSaveDepth: () => minDepth,
  };
}

function assertClean(rec: G4Recorder, label: string): void {
  expect(rec.saveDepth(), `${label}: balanced save/restore`).toBe(0);
  expect(rec.minSaveDepth(), `${label}: no save underflow`).toBe(0);
  expect(rec.nonFinite, `${label}: zero non-finite coords`).toEqual([]);
  expect(rec.blurViolations, `${label}: zero blur glow`).toEqual([]);
  for (const p of rec.paints) {
    expect(isHexStyle(p.style, '#FFFFFF'), `${label}: zero #FFFFFF`).toBe(false);
    expect(isHexStyle(p.style, '#000000'), `${label}: zero #000000`).toBe(false);
    expect(isHexStyle(p.style, WARM_IVORY_GLOW), `${label}: zero #FFF6DF`).toBe(false);
  }
}

function paintedBounds(
  rec: G4Recorder,
  filter?: (sp: SampledPoint) => boolean,
): { readonly minX: number; readonly maxX: number; readonly minY: number; readonly maxY: number } {
  let minX = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  for (const sp of rec.samples) {
    if (filter && !filter(sp)) continue;
    if (sp.x - sp.pad < minX) minX = sp.x - sp.pad;
    if (sp.x + sp.pad > maxX) maxX = sp.x + sp.pad;
    if (sp.y - sp.pad < minY) minY = sp.y - sp.pad;
    if (sp.y + sp.pad > maxY) maxY = sp.y + sp.pad;
  }
  return { minX, maxX, minY, maxY };
}

function geometrySignature(rec: G4Recorder): string {
  const fmt = (n: number): string => (Object.is(n, -0) ? '0.000' : n.toFixed(3));
  return JSON.stringify({
    ops: rec.opNames,
    pts: rec.samples.map((p) => `${fmt(p.x)},${fmt(p.y)},${fmt(p.pad)}`),
    rot: rec.rotations.map((r) => fmt(r)),
    lw: rec.lineWidths.map((w) => fmt(w)),
  });
}

function makeEarthEffect(overrides: Partial<ElementalEffectView> = {}): ElementalEffectView {
  const durationMs = overrides.durationMs ?? 145;
  return {
    ageMs: durationMs * 0.04,
    durationMs,
    x: BATTLE_STAGE_SLOTS.foeFront.x,
    y: BATTLE_STAGE_SLOTS.foeFront.y,
    sourceX: BATTLE_STAGE_SLOTS.allyFront.x,
    sourceY: BATTLE_STAGE_SLOTS.allyFront.y,
    color: ELEMENT_COLORS.earth,
    secondaryColor: PALETTE.amberBright,
    angle: 0,
    scale: 0.7225,
    seedPhase: 0.4,
    isHeavy: false,
    element: 'earth',
    skillTier: 'light',
    isDetonate: false,
    isBackRow: false,
    isCrit: false,
    isDisadvantage: true,
    suppressCoreFlare: true,
    arcCurvature: 0,
    ...overrides,
  };
}

function makeHitEvent(
  overrides: Partial<BattleEventView> & { readonly id: string; readonly kind?: BattleEventKind },
): BattleEventView {
  return {
    id: overrides.id,
    kind: overrides.kind ?? 'hit',
    sourceId: overrides.sourceId ?? 'ally_1',
    targetId: overrides.targetId ?? 'foe_1',
    value: overrides.value !== undefined ? overrides.value : 0,
    effectiveness: overrides.effectiveness !== undefined ? overrides.effectiveness : 'disadvantage',
    label: overrides.label ?? '盾 -16',
  };
}

describe('[R42][Moment G4] Early-phase Earth sunlit monoliths + vein core & Frame-0 gold-amber Shield-Absorb blunt deflect', () => {
  const optsFull: ElementalDrawOptions = getElementalDrawOptions(false, false);
  const optsStim: ElementalDrawOptions = getElementalDrawOptions(false, true);
  const optsRm: ElementalDrawOptions = getElementalDrawOptions(true, false);
  const optsBoth: ElementalDrawOptions = getElementalDrawOptions(true, true);

  it('Earth projectile at early post-hitstop t=0.04: penetrates >=80% corridor, erupts all 3 sunlit monoliths with warm amberPrimary lit chisel planes, bold inkDeep trench, and thickened amberBright fault core', () => {
    const eff = makeEarthEffect({ ageMs: 145 * 0.04, durationMs: 145 });
    const rec = createG4Recorder(false);
    drawElementProjectile(rec.ctx, eff, optsFull);
    assertClean(rec, 'earth front dis t=0.04');

    // Strictly angular (0 curves/arcs) on straight Earth, exact 2 fills per monolith (3 * 2 = 6)
    expect(rec.curves(), 'straight earth emits 0 curves/arcs').toBe(0);
    expect(
      rec.fills.length,
      'at t=0.04 post-hitstop all 3 light monoliths must have erupted (exact 3*2=6 fills)',
    ).toBe(6);

    // 1. Ground tectonic fissure penetrates >= 88% of allyFront(430)->foeFront(780) corridor (430 + 350*0.88 = 738, right to foe shield rim)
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
    expect(faultAmber, 'must emit inkDeep -> elEarth -> amberBright tectonic fault core').toBeDefined();
    const faultInk = rec.strokes.find(
      (s) => s.pathId === faultAmber!.pathId && isHexStyle(s.style, PALETTE.inkDeep),
    )!;
    const faultEarth = rec.strokes.find(
      (s) => s.pathId === faultAmber!.pathId && isHexStyle(s.style, PALETTE.elEarth),
    )!;

    const faultMaxX = Math.max(...faultAmber!.pts.map((p) => p.x));
    const corridorReachX =
      BATTLE_STAGE_SLOTS.allyFront.x +
      (BATTLE_STAGE_SLOTS.foeFront.x - BATTLE_STAGE_SLOTS.allyFront.x) * 0.88;
    expect(
      faultMaxX,
      `early earth fault at t=0.04 must reach >= 88% corridor (x>=${corridorReachX.toFixed(1)}, got ${faultMaxX.toFixed(1)})`,
    ).toBeGreaterThanOrEqual(corridorReachX);
    expect(
      faultAmber!.lineWidth,
      'early earth fault amberBright core must be thickened >= 1.8px',
    ).toBeGreaterThanOrEqual(1.8 - 1e-4);
    expect(
      faultInk.lineWidth - faultEarth.lineWidth,
      'front-row earth fault inkDeep trench must wrap >= +3.4px around elEarth',
    ).toBeGreaterThanOrEqual(3.4 - 1e-4);
    expect(
      compositeContrastVsFloor(faultAmber!.style, faultAmber!.effectiveAlpha),
      'early disadvantage earth fault amberBright core contrast vs #101724 >= 5.25:1 (lifted above baseline 4.81:1)',
    ).toBeGreaterThanOrEqual(5.25);

    // 2. All 3 monoliths lift off dark indigo floor with elEarth 6-pt body + amberPrimary 5-pt sunlit chisel facet
    const outerBodies = rec.fills.filter((f) => f.pts.length === 6 && isHexStyle(f.style, PALETTE.elEarth));
    const litFacets = rec.fills.filter((f) => f.pts.length === 5 && isHexStyle(f.style, PALETTE.amberPrimary));
    const darkInkMidBodies = rec.fills.filter((f) => isHexStyle(f.style, PALETTE.inkMid));
    expect(outerBodies.length, 'all 3 full-mode monolith bodies use sunlit sandstone PALETTE.elEarth').toBe(3);
    expect(litFacets.length, 'all 3 full-mode monoliths paint PALETTE.amberPrimary lit chisel planes').toBe(3);
    expect(darkInkMidBodies.length, 'full-mode monoliths must not sink into dark inkMid fill').toBe(0);

    // Monolith emergence height at t=0.04: mid-corridor spike >= 26px tall, 3rd (shield-adjacent) spike >= 20px tall
    const groundY = BATTLE_STAGE_SLOTS.allyFront.y + 28; // 340
    const pillarHeights = outerBodies.map((b) => groundY - Math.min(...b.pts.map((p) => p.y)));
    expect(pillarHeights[0]!, '1st pillar rises >= 21px at t=0.04').toBeGreaterThanOrEqual(21);
    expect(pillarHeights[1]!, 'mid-corridor 2nd pillar rises >= 26px at t=0.04').toBeGreaterThanOrEqual(26);
    expect(pillarHeights[2]!, 'shield-front 3rd pillar already rises >= 20px at t=0.04').toBeGreaterThanOrEqual(20);

    // 3. Monolith sunlit bevel rims & ink contour strengthened on !calm
    const crownRims = rec.strokes.filter(
      (s) =>
        isHexStyle(s.style, PALETTE.amberBright) &&
        s.segs.length === 4 &&
        !s.closed &&
        !rec.strokes.some((o) => o.pathId === s.pathId && isHexStyle(o.style, PALETTE.elEarth)),
    );
    const counterShoulders = rec.strokes.filter(
      (s) =>
        isHexStyle(s.style, PALETTE.amberPrimary) &&
        s.pts.length === 3 &&
        s.segs.length === 2 &&
        !s.closed &&
        !rec.strokes.some((o) => o.pathId === s.pathId && isHexStyle(o.style, PALETTE.elEarth)),
    );
    expect(crownRims.length, 'all 3 monoliths emit amberBright crown+leading+spine rim').toBe(3);
    expect(counterShoulders.length, 'all 3 monoliths emit amberPrimary counter-shoulder bevel').toBe(3);
    for (const rim of crownRims) {
      expect(rim.lineWidth, 'full-mode crown/spine rim >= 1.9px').toBeGreaterThanOrEqual(1.9 - 1e-4);
    }
    for (const cs of counterShoulders) {
      expect(cs.lineWidth, 'full-mode counter-shoulder >= 1.5px').toBeGreaterThanOrEqual(1.5 - 1e-4);
    }

    // 4. Monotonic emergence across t = 0.00 -> 0.04 -> 0.12 while staying within front maxPillarH=68
    const early0 = createG4Recorder(false);
    const mid12 = createG4Recorder(false);
    drawElementProjectile(early0.ctx, makeEarthEffect({ ageMs: 0, durationMs: 145 }), optsFull);
    drawElementProjectile(mid12.ctx, makeEarthEffect({ ageMs: 145 * 0.12, durationMs: 145 }), optsFull);
    assertClean(early0, 'earth t=0');
    assertClean(mid12, 'earth t=0.12');
    const maxReach = (r: G4Recorder): number => Math.max(...r.samples.map((sp) => sp.x));
    expect(maxReach(early0)).toBeLessThan(maxReach(rec));
    expect(maxReach(rec)).toBeLessThanOrEqual(maxReach(mid12) + 1e-4);
    const thirdHeightAt04 = pillarHeights[2]!;
    const thirdBody12 = mid12.fills.filter((f) => f.pts.length === 6 && isHexStyle(f.style, PALETTE.elEarth))[2]!;
    const thirdHeightAt12 = groundY - Math.min(...thirdBody12.pts.map((p) => p.y));
    expect(thirdHeightAt12, '3rd monolith grows monotonically from t=0.04 to t=0.12').toBeGreaterThan(
      thirdHeightAt04,
    );
  });

  it('drawShieldAbsorb at hitstop frame t=0.00: authoritative opacity (>=0.75, smooth ramp), expanded onset arc, gold-amber blunt contact diamond + dual-layer chevron + bright rebound sparks, preserving last-2 ctx.arc() and radius caps', () => {
    const dir = new BattleVfxDirector({ reducedMotion: false, reducedStimulus: false });
    dir.trigger(makeHitEvent({ id: 'g4_shield_t0' }), {
      sourcePos: BATTLE_STAGE_SLOTS.allyFront,
      targetPos: BATTLE_STAGE_SLOTS.foeFront,
      element: 'earth',
      skillTier: 'light',
      shieldAbsorbed: 18,
    });
    const fx = isolateStageKind(dir, 'shield_absorb');

    // Frame 0 (during 45ms hitstop, ageMs = 0)
    fx.ageMs = 0;
    const rec0 = createG4Recorder(false);
    dir.draw(rec0.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    assertClean(rec0, 'shield_absorb full t=0');

    // Frame +16ms (next 60fps frame) for smooth non-strobing ramp check
    fx.ageMs = 16;
    const rec16 = createG4Recorder(false);
    dir.draw(rec16.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    assertClean(rec16, 'shield_absorb full t=16ms');

    // 1. Frame-0 presence lifted from 0.45 -> >= 0.76 with smooth <= 0.15 per-frame ramp
    const alpha0 = rec0.strokes[0]!.globalAlpha;
    const alpha16 = rec16.strokes[0]!.globalAlpha;
    expect(alpha0, 'frame-0 shield_absorb globalAlpha lifted >= 0.76').toBeGreaterThanOrEqual(0.76);
    expect(alpha0, 'frame-0 shield_absorb globalAlpha <= 0.85').toBeLessThanOrEqual(0.85);
    expect(alpha16 - alpha0, '16ms onset ramp stays smooth (< 0.15)').toBeGreaterThan(0);
    expect(alpha16 - alpha0, '16ms onset ramp stays smooth (< 0.15)').toBeLessThan(0.15);

    // 2. Preserves exact 2 ctx.arc() calls (outer + 0.84 inner) AND pre-expanded frame-0 radius (eOnset >= 0.20)
    expect(rec0.arcs.length, 'preserves exact 2 facing ctx.arc() calls').toBe(2);
    expect(rec0.arcs[1]!.worldRadius).toBeCloseTo(rec0.arcs[0]!.worldRadius * 0.84, 4);
    expect(
      rec0.arcs[0]!.worldRadius,
      `frame-0 arcR must start pre-expanded >= 36*scale (${(36 * fx.scale).toFixed(2)})`,
    ).toBeGreaterThanOrEqual(36 * fx.scale);

    // 3. Sculpted gold-amber blunt impact contact diamond fill + dual-layer chevron (amberPrimary + amberBright core)
    const goldDiamondFills = rec0.fills.filter(
      (f) => f.pts.length === 4 && isHexStyle(f.style, PALETTE.amberBright),
    );
    expect(goldDiamondFills.length, 'full mode paints warm amberBright blunt contact diamond fill at apex').toBe(1);

    const amberPrimaryChevrons = rec0.strokes.filter(
      (s) => !s.isArcPath && s.pts.length === 3 && isHexStyle(s.style, PALETTE.amberPrimary),
    );
    const amberBrightChevrons = rec0.strokes.filter(
      (s) => !s.isArcPath && s.pts.length === 3 && isHexStyle(s.style, PALETTE.amberBright),
    );
    expect(amberPrimaryChevrons.length, 'retains amberPrimary contact chevron').toBe(1);
    expect(amberBrightChevrons.length, 'layers luminous amberBright core spine atop contact chevron').toBe(1);
    expect(
      amberPrimaryChevrons[0]!.lineWidth,
      'front-row contact chevron widened >= 3.8px',
    ).toBeGreaterThanOrEqual(3.8 - 1e-4);

    // 4. Rebounding outward graze ticks preserve 1 amberPrimary + 2 jadeBright AND add amberBright rebound flare cores + >=10px reach
    const amberPrimaryTicks = rec0.strokes.filter(
      (s) => !s.isArcPath && s.pts.length === 2 && isHexStyle(s.style, PALETTE.amberPrimary),
    );
    const jadeTicks = rec0.strokes.filter(
      (s) => !s.isArcPath && s.pts.length === 2 && isHexStyle(s.style, PALETTE.jadeBright),
    );
    const amberBrightTicks = rec0.strokes.filter(
      (s) => !s.isArcPath && s.pts.length === 2 && isHexStyle(s.style, PALETTE.amberBright),
    );
    expect(amberPrimaryTicks.length, 'preserves exact 1 amberPrimary center tick').toBe(1);
    expect(jadeTicks.length, 'preserves exact 2 jadeBright flanking ticks').toBe(2);
    expect(
      amberBrightTicks.length,
      'layers amberBright impact deflection sparkle core on rebound ticks',
    ).toBeGreaterThanOrEqual(3);

    const centerTipDist = Math.max(
      ...amberPrimaryTicks[0]!.pts.map((p) =>
        Math.hypot(p.x - BATTLE_STAGE_SLOTS.foeFront.x, p.y - BATTLE_STAGE_SLOTS.foeFront.y),
      ),
    );
    expect(
      centerTipDist - rec0.arcs[0]!.worldRadius,
      'frame-0 outward rebound tick reaches >= 10px beyond deflection arc',
    ).toBeGreaterThanOrEqual(10 - 1e-3);

    // Strictly incoming hemisphere (toward allyFront, i.e. x < foeFront.x)
    for (const st of [...amberPrimaryChevrons, ...amberBrightChevrons, ...amberPrimaryTicks, ...jadeTicks, ...amberBrightTicks]) {
      for (const p of st.pts) {
        expect(p.x, 'impact wedge & rebound ticks stay strictly on incoming hemisphere').toBeLessThan(
          BATTLE_STAGE_SLOTS.foeFront.x,
        );
      }
    }

    // Stress scale=2.0 stays strictly <= 74px front / <= 56px back
    fx.scale = 2.0;
    for (const frac of [0, 0.2, 0.65] as const) {
      fx.ageMs = fx.durationMs * frac;
      const stressRec = createG4Recorder(false);
      dir.draw(stressRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      assertClean(stressRec, `shield_absorb stress t=${frac}`);
      for (const sp of stressRec.samples) {
        expect(
          Math.hypot(sp.x - BATTLE_STAGE_SLOTS.foeFront.x, sp.y - BATTLE_STAGE_SLOTS.foeFront.y),
          `stress front shield_absorb stays <= 74px`,
        ).toBeLessThanOrEqual(74.05);
      }
    }
  });

  it('locks HUD clearances (Earth back-row (288,384) & allyBack1 (270,370); ShieldAbsorb allyBack1 [2] keycap clearance), calm/accessibility parity (0 #FFF6DF, frozen geom, steady===live, calm shield_absorb stays restrained), and 0 Map.set churn', () => {
    // 1. Earth back-row corridor (288, 384) over x >= 890 across straight & ±46 curved, scale=3.0, all tiers
    const tiers: readonly SkillVisualTier[] = ['light', 'heavy', 'ultimate'];
    const backPairs = [
      { src: BATTLE_STAGE_SLOTS.allyBackSlots[0], dst: BATTLE_STAGE_SLOTS.foeBackSlots[1], back: true },
      { src: BATTLE_STAGE_SLOTS.foeBackSlots[1], dst: BATTLE_STAGE_SLOTS.allyFront, back: false },
      { src: BATTLE_STAGE_SLOTS.allyFront, dst: BATTLE_STAGE_SLOTS.foeBackSlots[0], back: true },
    ] as const;
    for (const pair of backPairs) {
      for (const skillTier of tiers) {
        for (const arcCurvature of [0, -46, 46] as const) {
          for (const t of [0, 0.04, 0.25, 0.6] as const) {
            const rec = createG4Recorder(false);
            drawElementProjectile(
              rec.ctx,
              makeEarthEffect({
                ageMs: 200 * t,
                durationMs: 200,
                sourceX: pair.src.x,
                sourceY: pair.src.y,
                x: pair.dst.x,
                y: pair.dst.y,
                isBackRow: pair.back,
                scale: 3.0,
                skillTier,
                isHeavy: skillTier !== 'light',
                isDetonate: skillTier === 'ultimate',
                isDisadvantage: false,
                arcCurvature,
              }),
              optsFull,
            );
            const tag = `earth corr ${skillTier} curv=${arcCurvature} t=${t}`;
            assertClean(rec, tag);
            const band = rec.samples.filter((sp) => sp.x + sp.pad >= 890 && sp.x - sp.pad <= 1280);
            if (band.length > 0) {
              const b = paintedBounds(rec, (sp) => sp.x + sp.pad >= 890 && sp.x - sp.pad <= 1280);
              expect(b.minY, `${tag}: clears [J]/[K] y=288`).toBeGreaterThan(288);
              expect(b.maxY, `${tag}: clears back-row HUD y=384`).toBeLessThan(384);
            }
          }
        }
      }
    }

    // 2. drawShieldAbsorb at allyBackSlots[1] (256, 318) strictly clears [2] keycap [158..234]x[184..296] (x - hw > 235 || y - hw > 297)
    const allyBack1 = BATTLE_STAGE_SLOTS.allyBackSlots[1];
    const absDir = new BattleVfxDirector({ reducedMotion: false, reducedStimulus: false });
    absDir.trigger(makeHitEvent({ id: 'g4_allyback1', targetId: 'ally_3', sourceId: 'foe_1' }), {
      sourcePos: BATTLE_STAGE_SLOTS.foeFront,
      targetPos: allyBack1,
      element: 'earth',
      skillTier: 'heavy',
      shieldAbsorbed: 25,
    });
    const absFx = isolateStageKind(absDir, 'shield_absorb');
    absFx.scale = 1.5;
    for (const ang of [0, Math.PI, -Math.PI * 0.75] as const) {
      absFx.angle = ang;
      for (const frac of [0, 0.05, 0.35] as const) {
        absFx.ageMs = absFx.durationMs * frac;
        const rec = createG4Recorder(false);
        absDir.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
        const tag = `shield_absorb allyBack1 ang=${ang.toFixed(2)} t=${frac}`;
        assertClean(rec, tag);
        expect(rec.arcs.length, `${tag}: exact 2 arcs`).toBe(2);
        for (const st of rec.strokes) {
          const hw = st.lineWidth * 0.5;
          for (const sp of st.samples) {
            const hitsKeycap =
              sp.x + hw >= ALLY_BACK_0_KEYCAP_BOX.minX &&
              sp.x - hw <= ALLY_BACK_0_KEYCAP_BOX.maxX &&
              sp.y + hw >= ALLY_BACK_0_KEYCAP_BOX.minY &&
              sp.y - hw <= ALLY_BACK_0_KEYCAP_BOX.maxY;
            expect(hitsKeycap, `${tag}: sample (${sp.x.toFixed(1)},${sp.y.toFixed(1)}) hw=${hw.toFixed(2)}`).toBe(false);
            expect(
              sp.x - hw > 235 || sp.y - hw > 297,
              `${tag}: sample (${sp.x.toFixed(1)},${sp.y.toFixed(1)}) hw=${hw.toFixed(2)} clears [2] keycap`,
            ).toBe(true);
            expect(sp.y + hw, `${tag}: clears [3] keycap < 370`).toBeLessThan(370);
          }
        }
      }
    }

    // 3. Calm parity: Earth & ShieldAbsorb stay restrained, frozen, 0 #FFF6DF, steady === live 1:1
    const earthBase = makeEarthEffect({ ageMs: 36, durationMs: 145 });
    const earthSteady = createG4Recorder(false);
    const earthLive = createG4Recorder(false);
    const earthLate = createG4Recorder(false);
    const earthRm = createG4Recorder(false);
    const earthBoth = createG4Recorder(false);
    drawElementProjectile(earthSteady.ctx, { ...earthBase, suppressCoreFlare: false }, optsStim);
    drawElementProjectile(earthLive.ctx, { ...earthBase, suppressCoreFlare: true }, optsStim);
    drawElementProjectile(earthLate.ctx, { ...earthBase, ageMs: 110, suppressCoreFlare: false }, optsStim);
    drawElementProjectile(earthRm.ctx, { ...earthBase, suppressCoreFlare: false }, optsRm);
    drawElementProjectile(earthBoth.ctx, { ...earthBase, suppressCoreFlare: true }, optsBoth);
    assertClean(earthSteady, 'earth rs steady');
    assertClean(earthLive, 'earth rs live');
    expect(geometrySignature(earthLive)).toBe(geometrySignature(earthSteady));
    expect(geometrySignature(earthLate)).toBe(geometrySignature(earthSteady));
    expect(geometrySignature(earthBoth)).toBe(geometrySignature(earthRm));
    // Calm Earth stays muted (no amberPrimary monolith lit facet fill in calm)
    expect(
      earthSteady.fills.filter((f) => isHexStyle(f.style, PALETTE.amberPrimary)),
      'calm Earth keeps restrained sandstone/inkMid fills without full-mode amberPrimary lift',
    ).toHaveLength(0);

    // Calm ShieldAbsorb: 0 fills, restrained frame-0 rawAlpha (0.45 * 0.72 = 0.324 <= 0.36), frozen geometry
    const shieldTriggerCtx: VfxTriggerContext = {
      sourcePos: BATTLE_STAGE_SLOTS.allyFront,
      targetPos: BATTLE_STAGE_SLOTS.foeFront,
      element: 'earth',
      skillTier: 'light',
      shieldAbsorbed: 18,
    };
    const rsSteadyDir = new BattleVfxDirector({ reducedMotion: false, reducedStimulus: true });
    const rsLiveDir = new BattleVfxDirector({ reducedMotion: false, reducedStimulus: false });
    const rmDir = new BattleVfxDirector({ reducedMotion: true, reducedStimulus: false });
    rsSteadyDir.trigger(makeHitEvent({ id: 'g4_rs_steady' }), shieldTriggerCtx);
    rsLiveDir.trigger(makeHitEvent({ id: 'g4_rs_live' }), shieldTriggerCtx);
    rsLiveDir.setReducedStimulus(true);
    rmDir.trigger(makeHitEvent({ id: 'g4_rm' }), shieldTriggerCtx);

    const rsSteadyFx = isolateStageKind(rsSteadyDir, 'shield_absorb');
    const rsLiveFx = isolateStageKind(rsLiveDir, 'shield_absorb');
    const rmFx = isolateStageKind(rmDir, 'shield_absorb');
    rsSteadyFx.ageMs = 0;
    rsLiveFx.ageMs = 0;
    rmFx.ageMs = 0;

    const rsS0 = createG4Recorder(false);
    const rsL0 = createG4Recorder(false);
    const rm0 = createG4Recorder(false);
    rsSteadyDir.draw(rsS0.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    rsLiveDir.draw(rsL0.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    rmDir.draw(rm0.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    assertClean(rsS0, 'shield_absorb rs steady t=0');
    assertClean(rsL0, 'shield_absorb rs live t=0');
    assertClean(rm0, 'shield_absorb rm t=0');

    expect(rsS0.fills.length, 'reducedStimulus shield_absorb emits 0 fills').toBe(0);
    expect(rm0.fills.length, 'reducedMotion shield_absorb emits 0 fills').toBe(0);
    expect(rsS0.strokes[0]!.globalAlpha, 'rs shield_absorb stays restrained at t=0 (<= 0.35)').toBeLessThanOrEqual(
      0.35,
    );
    expect(rm0.strokes[0]!.globalAlpha, 'rm shield_absorb stays restrained at t=0 (<= 0.25)').toBeLessThanOrEqual(
      0.25,
    );
    expect(geometrySignature(rsL0), 'shield_absorb steady === live 1:1').toBe(geometrySignature(rsS0));

    rsSteadyFx.ageMs = 200;
    const rsS200 = createG4Recorder(false);
    rsSteadyDir.draw(rsS200.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    expect(geometrySignature(rsS200), 'shield_absorb rs geometry frozen across t=0 vs t=200ms').toBe(
      geometrySignature(rsS0),
    );

    // 4. End-to-end fx-full-disadvantage capture window (50ms total after 45ms hitstop) + 0 Map.set churn
    const e2eDir = new BattleVfxDirector({ reducedMotion: false, reducedStimulus: false });
    e2eDir.trigger(makeHitEvent({ id: 'g4_e2e_disadvantage' }), shieldTriggerCtx);
    // Step 45ms hitstop + 5ms live progression (exact captureDelayMs = 50ms window)
    e2eDir.update(0.05);
    const warmRec = createG4Recorder(false);
    e2eDir.draw(warmRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    assertClean(warmRec, 'e2e fx-full-disadvantage warm');
    expect(
      warmRec.fills.some((f) => f.pts.length === 5 && isHexStyle(f.style, PALETTE.amberPrimary)),
      'e2e fx-full-disadvantage emits sunlit amberPrimary Earth monolith chisel planes',
    ).toBe(true);
    expect(
      warmRec.fills.some((f) => f.pts.length === 4 && isHexStyle(f.style, PALETTE.amberBright)),
      'e2e fx-full-disadvantage emits gold-amber ShieldAbsorb blunt contact diamond',
    ).toBe(true);
    expect(
      warmRec.strokes.some((s) => !s.isArcPath && s.pts.length === 3 && isHexStyle(s.style, PALETTE.amberBright)),
      'e2e fx-full-disadvantage emits amberBright ShieldAbsorb blunt deflection chevron core',
    ).toBe(true);

    const mapSetSpy = vi.spyOn(Map.prototype, 'set');
    try {
      const hotRec = createG4Recorder(false);
      e2eDir.draw(hotRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      drawElementProjectile(hotRec.ctx, makeEarthEffect({ ageMs: 145 * 0.04 }), optsFull);
      drawElementProjectile(hotRec.ctx, makeEarthEffect({ ageMs: 145 * 0.04 }), optsStim);
      expect(mapSetSpy, 'Moment G4 render paths must hit Tier-1 PALETTE_ALPHA_TABLES with 0 Map.set churn').not.toHaveBeenCalled();
    } finally {
      mapSetSpy.mockRestore();
    }
  });
});
