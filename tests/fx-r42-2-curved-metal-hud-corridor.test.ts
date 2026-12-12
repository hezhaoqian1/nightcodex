import { describe, expect, it, vi } from 'vitest';
import { BATTLE_STAGE_SLOTS, VIEWPORT, type Point2D } from '../src/render/coords';
import type { SkillVisualTier } from '../src/render/fxSkillCatalog';
import { ELEMENT_COLORS, PALETTE } from '../src/render/palette';
import { BattleVfxDirector } from '../src/render/vfx';
import {
  WARM_IVORY_GLOW,
  drawElementProjectile,
  getElementalDrawOptions,
  type ElementalDrawOptions,
  type ElementalEffectView,
} from '../src/render/vfxElements';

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

interface SampledPoint {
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
  readonly closed: boolean;
  readonly samples: readonly SampledPoint[];
}

interface CurvedMetalRecorder {
  readonly ctx: CanvasRenderingContext2D;
  readonly opNames: string[];
  readonly paints: RecordedPaint[];
  readonly fills: RecordedPaint[];
  readonly strokes: RecordedPaint[];
  readonly worldPts: Point2D[];
  readonly samples: SampledPoint[];
  readonly rotations: number[];
  readonly lineWidths: number[];
  readonly nonFinite: string[];
  readonly beziers: () => number;
  readonly quadratics: () => number;
  readonly arcs: () => number;
  readonly ellipses: () => number;
  readonly saveDepth: () => number;
  readonly minSaveDepth: () => number;
}

function parseRgb(style: string): readonly [number, number, number] | null {
  const s = style.trim().toLowerCase();
  if (s.startsWith('#') && s.length === 7) {
    return [
      Number.parseInt(s.slice(1, 3), 16),
      Number.parseInt(s.slice(3, 5), 16),
      Number.parseInt(s.slice(5, 7), 16),
    ];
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

function createCurvedMetalRecorder(minimal = false): CurvedMetalRecorder {
  const opNames: string[] = [];
  const paints: RecordedPaint[] = [];
  const fills: RecordedPaint[] = [];
  const strokes: RecordedPaint[] = [];
  const worldPts: Point2D[] = [];
  const samples: SampledPoint[] = [];
  const rotations: number[] = [];
  const lineWidths: number[] = [];
  const nonFinite: string[] = [];

  let depth = 0;
  let minDepth = 0;
  let bezierCount = 0;
  let quadCount = 0;
  let arcCount = 0;
  let ellipseCount = 0;
  let pathId = 0;
  let curLocal: Point2D | null = null;
  let subpathStart: Point2D | null = null;
  let curVertices: Point2D[] = [];
  let curPathPts: Point2D[] = [];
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

  const BOUNDARY_XS: readonly number[] = [320, 324, 886, 890];

  const sampleSegment = (p0Local: Point2D, p1Local: Point2D): void => {
    const w0 = toWorld(p0Local.x, p0Local.y);
    const w1 = toWorld(p1Local.x, p1Local.y);
    const dwx = w1.x - w0.x;
    const dwy = w1.y - w0.y;
    const steps = 32;
    for (let i = 1; i <= steps; i += 1) {
      const u = i / steps;
      curPathPts.push({ x: w0.x + dwx * u, y: w0.y + dwy * u });
    }
    if (Math.abs(dwx) > 1e-12) {
      for (const bx of BOUNDARY_XS) {
        const u = (bx - w0.x) / dwx;
        if (u > 0 && u < 1) {
          curPathPts.push({ x: bx, y: w0.y + dwy * u });
        }
      }
    }
  };

  const commitPaint = (op: 'fill' | 'stroke', style: string): void => {
    const pad = op === 'stroke' ? state.lineWidth * 0.5 : 0;
    const paintSamples: SampledPoint[] = curPathPts.map((p) => ({ x: p.x, y: p.y, pad }));
    for (const sp of paintSamples) samples.push(sp);
    const rec: RecordedPaint = {
      op,
      pathId,
      style,
      lineWidth: state.lineWidth,
      effectiveAlpha: state.globalAlpha * parseAlpha(style),
      pts: curVertices.slice(),
      closed: curClosed,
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
      if (v <= 0) {
        nonFinite.push(`lineWidth<=0:${String(v)}`);
      }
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
    save() {
      depth += 1;
      stack.push({ state: { ...state }, mat: { ...m } });
      opNames.push('save');
    },
    restore() {
      depth -= 1;
      if (depth < minDepth) minDepth = depth;
      const prev = stack.pop();
      if (prev) {
        state = prev.state;
        m = prev.mat;
      }
      opNames.push('restore');
    },
    translate(tx: number, ty: number) {
      checkFinite('translate', [tx, ty]);
      m = { ...m, e: m.a * tx + m.c * ty + m.e, f: m.b * tx + m.d * ty + m.f };
      opNames.push('translate');
    },
    scale(sx: number, sy: number) {
      checkFinite('scale', [sx, sy]);
      m = { ...m, a: m.a * sx, b: m.b * sx, c: m.c * sy, d: m.d * sy };
      opNames.push('scale');
    },
    rotate(ang: number) {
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
    beginPath() {
      pathId += 1;
      curLocal = null;
      subpathStart = null;
      curVertices = [];
      curPathPts = [];
      curClosed = false;
      opNames.push('beginPath');
    },
    closePath() {
      curClosed = true;
      if (curLocal && subpathStart) {
        sampleSegment(curLocal, subpathStart);
        curLocal = { x: subpathStart.x, y: subpathStart.y };
      }
      opNames.push('closePath');
    },
    moveTo(x: number, y: number) {
      checkFinite('moveTo', [x, y]);
      curLocal = { x, y };
      subpathStart = { x, y };
      const wp = toWorld(x, y);
      worldPts.push(wp);
      curVertices.push(wp);
      curPathPts.push(wp);
      opNames.push('moveTo');
    },
    lineTo(x: number, y: number) {
      checkFinite('lineTo', [x, y]);
      const wp = toWorld(x, y);
      worldPts.push(wp);
      curVertices.push(wp);
      if (curLocal) {
        sampleSegment(curLocal, { x, y });
      } else {
        subpathStart = { x, y };
        curPathPts.push(wp);
      }
      curLocal = { x, y };
      opNames.push('lineTo');
    },
    arc(x: number, y: number, r: number, sa: number, ea: number) {
      checkFinite('arc', [x, y, r, sa, ea]);
      arcCount += 1;
      const steps = 24;
      for (let i = 0; i <= steps; i += 1) {
        const ang = sa + (ea - sa) * (i / steps);
        curPathPts.push(toWorld(x + Math.cos(ang) * r, y + Math.sin(ang) * r));
      }
      opNames.push('arc');
    },
    stroke() {
      lineWidths.push(state.lineWidth);
      commitPaint('stroke', state.strokeStyle);
      opNames.push('stroke');
    },
    fill() {
      commitPaint('fill', state.fillStyle);
      opNames.push('fill');
    },
    rect() {},
    clip() {},
    fillRect() {},
    strokeRect() {},
    clearRect() {},
    fillText() {},
    strokeText() {},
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
      ellipseCount += 1;
      opNames.push('ellipse');
    };
    ctxObj.quadraticCurveTo = (cpx: number, cpy: number, x: number, y: number) => {
      checkFinite('quadraticCurveTo', [cpx, cpy, x, y]);
      quadCount += 1;
      curLocal = { x, y };
      curPathPts.push(toWorld(x, y));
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
      curLocal = { x, y };
      curPathPts.push(toWorld(x, y));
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
    worldPts,
    samples,
    rotations,
    lineWidths,
    nonFinite,
    beziers: () => bezierCount,
    quadratics: () => quadCount,
    arcs: () => arcCount,
    ellipses: () => ellipseCount,
    saveDepth: () => depth,
    minSaveDepth: () => minDepth,
  };
}

function assertCleanMetal(rec: CurvedMetalRecorder, label: string): void {
  expect(rec.saveDepth(), `${label}: balanced save/restore`).toBe(0);
  expect(rec.minSaveDepth(), `${label}: no save underflow`).toBe(0);
  expect(rec.nonFinite, `${label}: zero non-finite/non-positive values`).toEqual([]);
  expect(rec.beziers(), `${label}: Metal must emit 0 bezier curves`).toBe(0);
  expect(rec.quadratics(), `${label}: Metal must emit 0 quadratic curves`).toBe(0);
  expect(rec.arcs(), `${label}: Metal projectile must emit 0 arcs`).toBe(0);
  expect(rec.ellipses(), `${label}: Metal projectile must emit 0 ellipses`).toBe(0);
  for (const p of rec.paints) {
    expect(isHexStyle(p.style, '#FFFFFF'), `${label}: zero #FFFFFF`).toBe(false);
    expect(isHexStyle(p.style, '#000000'), `${label}: zero #000000`).toBe(false);
  }
}

function paintedBounds(
  rec: CurvedMetalRecorder,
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

function maxPerpDeviationWithPad(
  samples: readonly SampledPoint[],
  src: Point2D,
  dst: Point2D,
): number {
  const dx = dst.x - src.x;
  const dy = dst.y - src.y;
  const dist = Math.hypot(dx, dy);
  if (dist <= 1e-6) return 0;
  const nx = -dy / dist;
  const ny = dx / dist;
  let maxPerp = 0;
  for (const sp of samples) {
    const perp = Math.abs((sp.x - src.x) * nx + (sp.y - src.y) * ny) + sp.pad;
    if (perp > maxPerp) maxPerp = perp;
  }
  return maxPerp;
}

function maxPerpVertexDeviation(
  pts: readonly Point2D[],
  src: Point2D,
  dst: Point2D,
): number {
  const dx = dst.x - src.x;
  const dy = dst.y - src.y;
  const dist = Math.hypot(dx, dy);
  if (dist <= 1e-6) return 0;
  const nx = -dy / dist;
  const ny = dx / dist;
  let maxPerp = 0;
  for (const p of pts) {
    const perp = Math.abs((p.x - src.x) * nx + (p.y - src.y) * ny);
    if (perp > maxPerp) maxPerp = perp;
  }
  return maxPerp;
}

function geometrySignature(rec: CurvedMetalRecorder, includeLineWidth = false): string {
  const fmt = (n: number): string => (Object.is(n, -0) ? '0.000' : n.toFixed(3));
  return JSON.stringify({
    ops: rec.opNames,
    pts: rec.samples.map((p) =>
      includeLineWidth ? `${fmt(p.x)},${fmt(p.y)},${fmt(p.pad)}` : `${fmt(p.x)},${fmt(p.y)}`,
    ),
    rot: rec.rotations.map((r) => fmt(r)),
    ...(includeLineWidth ? { lw: rec.lineWidths.map((w) => fmt(w)) } : {}),
  });
}

function makeCurvedMetalEffect(
  overrides: Partial<ElementalEffectView> = {},
): ElementalEffectView {
  const durationMs = overrides.durationMs ?? 185;
  return {
    ageMs: durationMs * 0.5,
    durationMs,
    x: BATTLE_STAGE_SLOTS.foeBackSlots[1].x,
    y: BATTLE_STAGE_SLOTS.foeBackSlots[1].y,
    sourceX: BATTLE_STAGE_SLOTS.allyBackSlots[0].x,
    sourceY: BATTLE_STAGE_SLOTS.allyBackSlots[0].y,
    color: ELEMENT_COLORS.metal,
    secondaryColor: PALETTE.amberBright,
    angle: 0,
    scale: 0.9472,
    seedPhase: 0.4,
    isHeavy: true,
    element: 'metal',
    skillTier: 'ultimate',
    isDetonate: true,
    isBackRow: true,
    suppressCoreFlare: false,
    arcCurvature: -46,
    ...overrides,
  };
}

describe('[R42-2][P1] Curved Metal drawElementProjectile back-row [J]/[K] & ally [3] HUD corridor headroom clamp + glint normal envelope', () => {
  const optsNorm = getElementalDrawOptions(false, false);
  const optsStim = getElementalDrawOptions(false, true);
  const optsRm = getElementalDrawOptions(true, false);
  const optsBoth = getElementalDrawOptions(true, true);

  const BACK_CORRIDOR_TRAJECTORIES = [
    {
      label: 'allyBack0->foeBack1',
      src: BATTLE_STAGE_SLOTS.allyBackSlots[0],
      dst: BATTLE_STAGE_SLOTS.foeBackSlots[1],
      isBackRow: true,
      allyInBand: false,
    },
    {
      label: 'allyBack0->foeBack0',
      src: BATTLE_STAGE_SLOTS.allyBackSlots[0],
      dst: BATTLE_STAGE_SLOTS.foeBackSlots[0],
      isBackRow: true,
      allyInBand: false,
    },
    {
      label: 'allyBack1->foeBack1',
      src: BATTLE_STAGE_SLOTS.allyBackSlots[1],
      dst: BATTLE_STAGE_SLOTS.foeBackSlots[1],
      isBackRow: true,
      allyInBand: true,
    },
    {
      label: 'allyBack1->foeBack0',
      src: BATTLE_STAGE_SLOTS.allyBackSlots[1],
      dst: BATTLE_STAGE_SLOTS.foeBackSlots[0],
      isBackRow: true,
      allyInBand: true,
    },
    {
      label: 'allyFront->foeBack1',
      src: BATTLE_STAGE_SLOTS.allyFront,
      dst: BATTLE_STAGE_SLOTS.foeBackSlots[1],
      isBackRow: true,
      allyInBand: false,
    },
    {
      label: 'allyFront->foeBack0',
      src: BATTLE_STAGE_SLOTS.allyFront,
      dst: BATTLE_STAGE_SLOTS.foeBackSlots[0],
      isBackRow: true,
      allyInBand: false,
    },
    {
      label: 'foeBack1->allyFront',
      src: BATTLE_STAGE_SLOTS.foeBackSlots[1],
      dst: BATTLE_STAGE_SLOTS.allyFront,
      isBackRow: false,
      allyInBand: false,
    },
    {
      label: 'foeBack0->allyFront',
      src: BATTLE_STAGE_SLOTS.foeBackSlots[0],
      dst: BATTLE_STAGE_SLOTS.allyFront,
      isBackRow: false,
      allyInBand: false,
    },
    {
      label: 'foeBack1_y336->allyFront',
      src: { x: 1156, y: 336 },
      dst: BATTLE_STAGE_SLOTS.allyFront,
      isBackRow: false,
      allyInBand: false,
    },
    {
      label: 'foeBack1->allyBack0',
      src: BATTLE_STAGE_SLOTS.foeBackSlots[1],
      dst: BATTLE_STAGE_SLOTS.allyBackSlots[0],
      isBackRow: true,
      allyInBand: false,
    },
    {
      label: 'foeBack1->allyBack1',
      src: BATTLE_STAGE_SLOTS.foeBackSlots[1],
      dst: BATTLE_STAGE_SLOTS.allyBackSlots[1],
      isBackRow: true,
      allyInBand: true,
    },
    {
      label: 'foeBack0->allyBack0',
      src: BATTLE_STAGE_SLOTS.foeBackSlots[0],
      dst: BATTLE_STAGE_SLOTS.allyBackSlots[0],
      isBackRow: true,
      allyInBand: false,
    },
    {
      label: 'foeBack0->allyBack1',
      src: BATTLE_STAGE_SLOTS.foeBackSlots[0],
      dst: BATTLE_STAGE_SLOTS.allyBackSlots[1],
      isBackRow: true,
      allyInBand: true,
    },
  ] as const;

  const TIERS: readonly SkillVisualTier[] = ['light', 'heavy', 'ultimate'];
  const CURVATURES = [18, -18, 34, -34, 38, -38, 42, -42, 46, -46] as const;
  const T_SAMPLES = [0, 0.05, 0.15, 0.35, 0.5, 0.75, 0.84, 0.95] as const;

  it('eliminates the exact reported R42-2 curved Metal [J]/[K] 3.5px intrusion on allyBack0->foeBack1 and enforces the ±26.4px glint + rail normal envelope', () => {
    const reportedCases = [
      {
        label: 'allyBack0->foeBack1 ult s=0.9472 curv=-42 t=0.50 full',
        src: BATTLE_STAGE_SLOTS.allyBackSlots[0],
        dst: BATTLE_STAGE_SLOTS.foeBackSlots[1],
        curv: -42,
        t: 0.5,
        opts: optsNorm,
      },
      {
        label: 'allyBack0->foeBack1 ult s=0.9472 curv=-46 t=0.50 full',
        src: BATTLE_STAGE_SLOTS.allyBackSlots[0],
        dst: BATTLE_STAGE_SLOTS.foeBackSlots[1],
        curv: -46,
        t: 0.5,
        opts: optsNorm,
      },
      {
        label: 'allyBack0->foeBack1 ult s=0.9472 curv=-46 t=0.05 spearhead-entry full',
        src: BATTLE_STAGE_SLOTS.allyBackSlots[0],
        dst: BATTLE_STAGE_SLOTS.foeBackSlots[1],
        curv: -46,
        t: 0.05,
        opts: optsNorm,
      },
      {
        label: 'allyBack0->foeBack1 ult s=0.9472 curv=-46 t=0.75 late-flight full',
        src: BATTLE_STAGE_SLOTS.allyBackSlots[0],
        dst: BATTLE_STAGE_SLOTS.foeBackSlots[1],
        curv: -46,
        t: 0.75,
        opts: optsNorm,
      },
      {
        label: 'foeBack1->allyBack0 ult s=0.9472 curv=46 t=0.15 full',
        src: BATTLE_STAGE_SLOTS.foeBackSlots[1],
        dst: BATTLE_STAGE_SLOTS.allyBackSlots[0],
        curv: 46,
        t: 0.15,
        opts: optsNorm,
      },
      {
        label: 'allyBack0->foeBack1 ult s=0.9472 curv=-46 t=0.50 reducedStimulus',
        src: BATTLE_STAGE_SLOTS.allyBackSlots[0],
        dst: BATTLE_STAGE_SLOTS.foeBackSlots[1],
        curv: -46,
        t: 0.5,
        opts: optsStim,
      },
    ] as const;

    for (const c of reportedCases) {
      const durationMs = 185;
      const eff = makeCurvedMetalEffect({
        ageMs: durationMs * c.t,
        durationMs,
        sourceX: c.src.x,
        sourceY: c.src.y,
        x: c.dst.x,
        y: c.dst.y,
        scale: 0.9472,
        skillTier: 'ultimate',
        isHeavy: true,
        isDetonate: true,
        isBackRow: true,
        arcCurvature: c.curv,
      });
      const rec = createCurvedMetalRecorder(false);
      drawElementProjectile(rec.ctx, eff, c.opts);
      assertCleanMetal(rec, c.label);

      const corridorSamples = rec.samples.filter(
        (sp) => sp.x + sp.pad >= 890 && sp.x - sp.pad <= 1280,
      );
      expect(corridorSamples.length, `${c.label}: must sample corridor x in [890,1280]`).toBeGreaterThan(0);

      const b = paintedBounds(rec, (sp) => sp.x + sp.pad >= 890 && sp.x - sp.pad <= 1280);
      expect(
        b.minY,
        `${c.label}: minY=${b.minY.toFixed(2)} over x>=890 must clear [J]/[K] pill (y>288)`,
      ).toBeGreaterThan(288);
      expect(
        b.maxY,
        `${c.label}: maxY=${b.maxY.toFixed(2)} over x>=890 must clear back-row mini-plate (y<384)`,
      ).toBeLessThan(384);

      if (!c.opts.reducedStimulus) {
        const maxPerp = maxPerpDeviationWithPad(rec.samples, c.src, c.dst);
        expect(
          maxPerp,
          `${c.label}: total normal envelope including glintR & inkHalfW (${maxPerp.toFixed(2)}px) must stay <= 26.4px`,
        ).toBeLessThanOrEqual(26.4 + 1e-3);

        // Preserves visible bend (>6px) and bold inkDeep-backed curved rails
        const maxVertexPerp = maxPerpVertexDeviation(rec.worldPts, c.src, c.dst);
        expect(maxVertexPerp, `${c.label}: preserves visible ricochet bend (>6px)`).toBeGreaterThan(6);

        const railInkStrokes = rec.strokes.filter(
          (st) => isHexStyle(st.style, PALETTE.inkDeep) && st.pts.length === 3 && !st.closed,
        );
        expect(railInkStrokes.length, `${c.label}: preserves 3 curved rail inkDeep outlines`).toBe(3);
        for (const ink of railInkStrokes) {
          expect(ink.lineWidth, `${c.label}: canonical rail inkDeep >= 6.0px`).toBeGreaterThanOrEqual(6.0);
        }
      }
    }
  });

  it('keeps EVERY curved Metal vertex + lineWidth/2 strictly inside foe (288, 384), ally (270, 370), and ±26.4px normal envelope across all 13 canonical back-row trajectories, curvatures ±18..±46, tiers, t in [0, 1], and full/reducedStimulus/minimal mocks', () => {
    const durationMs = 185;
    const modeEntries: ReadonlyArray<readonly [string, ElementalDrawOptions]> = [
      ['full', optsNorm],
      ['reducedStimulus', optsStim],
    ];
    let checkedFoeCases = 0;
    let checkedAllyCases = 0;

    for (const tr of BACK_CORRIDOR_TRAJECTORIES) {
      for (const curv of CURVATURES) {
        for (const skillTier of TIERS) {
          for (const t of T_SAMPLES) {
            for (const [modeLabel, opts] of modeEntries) {
              const minimal = modeLabel === 'full' && t === 0.5 && Math.abs(curv) === 46;
              const eff = makeCurvedMetalEffect({
                ageMs: durationMs * t,
                durationMs,
                sourceX: tr.src.x,
                sourceY: tr.src.y,
                x: tr.dst.x,
                y: tr.dst.y,
                isBackRow: tr.isBackRow,
                scale: 1.28,
                skillTier,
                isHeavy: skillTier !== 'light',
                isDetonate: skillTier === 'ultimate',
                arcCurvature: curv,
              });
              const rec = createCurvedMetalRecorder(minimal);
              drawElementProjectile(rec.ctx, eff, opts);
              const label = `curved-metal ${tr.label} curv=${curv} tier=${skillTier} t=${t} mode=${modeLabel}`;
              assertCleanMetal(rec, label);
              if (modeLabel === 'full' && t <= 0.84) {
                expect(rec.paints.length, `${label}: must paint in active flight`).toBeGreaterThan(0);
              }

              // Global normal envelope <= 26.4px for all curved full-mode back-row shots
              if (modeLabel === 'full' && rec.samples.length > 0) {
                const maxPerp = maxPerpDeviationWithPad(rec.samples, tr.src, tr.dst);
                expect(
                  maxPerp,
                  `${label}: normal envelope (${maxPerp.toFixed(2)}px) exceeds ±26.4px budget`,
                ).toBeLessThanOrEqual(26.4 + 1e-3);
              }

              // Enemy back-row [J]/[K] corridor x in [890, 1280] -> strictly 288 < y < 384
              const foeSamples = rec.samples.filter(
                (sp) => sp.x + sp.pad >= 890 && sp.x - sp.pad <= 1280,
              );
              if (foeSamples.length > 0) {
                checkedFoeCases += 1;
                const b = paintedBounds(
                  rec,
                  (sp) => sp.x + sp.pad >= 890 && sp.x - sp.pad <= 1280,
                );
                expect(
                  b.minY,
                  `${label}: minY=${b.minY.toFixed(2)} clips [J]/[K] pill (y<=288)`,
                ).toBeGreaterThan(288);
                expect(
                  b.maxY,
                  `${label}: maxY=${b.maxY.toFixed(2)} clips back-row mini-plate (y>=384)`,
                ).toBeLessThan(384);
              }

              // Ally back-row [3] corridor x <= 320 -> strictly 270 < y < 370 (for allyBack1 trajectories)
              const allySamples = rec.samples.filter((sp) => sp.x - sp.pad <= 320);
              if (allySamples.length > 0) {
                checkedAllyCases += 1;
                const ba = paintedBounds(rec, (sp) => sp.x - sp.pad <= 320);
                if (tr.allyInBand) {
                  expect(
                    ba.minY,
                    `${label}: ally minY=${ba.minY.toFixed(2)} clips upper ally badge (y<=270)`,
                  ).toBeGreaterThan(270);
                  expect(
                    ba.maxY,
                    `${label}: ally maxY=${ba.maxY.toFixed(2)} clips ally [3] badge (y>=370)`,
                  ).toBeLessThan(370);
                } else {
                  expect(
                    ba.maxY,
                    `${label}: allyBack0 trajectory maxY=${ba.maxY.toFixed(2)} must stay above y=270`,
                  ).toBeLessThan(270);
                }
              }
            }
          }
        }
      }
    }

    expect(checkedFoeCases, 'must exercise >= 3000 curved Metal foe corridor cases').toBeGreaterThanOrEqual(3000);
    expect(checkedAllyCases, 'must exercise >= 1000 curved Metal ally corridor cases').toBeGreaterThanOrEqual(1000);
  });

  it('coordinates midpoint glintR with |bendY| inside ±26.4px across all curvatures while preserving Moment G2.6 v2 double-diamond collar, late-flight t=0.75 sustain, and corridor clearance when bend lies inside x >= 890', () => {
    const durationMs = 145;
    const trajectories = [
      { label: 'allyFront->foeBack0', src: BATTLE_STAGE_SLOTS.allyFront, dst: BATTLE_STAGE_SLOTS.foeBackSlots[0] },
      { label: 'allyFront->foeBack1', src: BATTLE_STAGE_SLOTS.allyFront, dst: BATTLE_STAGE_SLOTS.foeBackSlots[1] },
      { label: 'allyBack0->foeBack1', src: BATTLE_STAGE_SLOTS.allyBackSlots[0], dst: BATTLE_STAGE_SLOTS.foeBackSlots[1] },
      { label: 'foeBack0->foeBack1', src: BATTLE_STAGE_SLOTS.foeBackSlots[0], dst: BATTLE_STAGE_SLOTS.foeBackSlots[1] },
    ] as const;

    for (const tr of trajectories) {
      for (const tier of TIERS) {
        for (const curv of [18, -18, 28, -28, 34, -34, 42, -42, 46, -46] as const) {
          for (const scale of [0.516, 0.629, 0.9472, 1.28, 3.0] as const) {
            const eff = makeCurvedMetalEffect({
              ageMs: durationMs * 0.75,
              durationMs,
              sourceX: tr.src.x,
              sourceY: tr.src.y,
              x: tr.dst.x,
              y: tr.dst.y,
              isBackRow: true,
              scale,
              skillTier: tier,
              isHeavy: tier !== 'light',
              isDetonate: tier === 'ultimate',
              arcCurvature: curv,
              suppressCoreFlare: false,
            });
            const rec = createCurvedMetalRecorder(false);
            drawElementProjectile(rec.ctx, eff, optsNorm);
            const label = `glint ${tr.label} tier=${tier} curv=${curv} s=${scale}`;
            assertCleanMetal(rec, label);

            const glintStar = rec.strokes.find(
              (st) => isHexStyle(st.style, PALETTE.elMetal) && st.pts.length === 8 && st.closed,
            );
            const outerAmber = rec.strokes.find(
              (st) => isHexStyle(st.style, PALETTE.amberBright) && st.pts.length === 4 && st.closed,
            );
            const innerPrimary = rec.strokes.find(
              (st) => isHexStyle(st.style, PALETTE.textPrimary) && st.pts.length === 4 && st.closed,
            );
            expect(glintStar, `${label}: 4-point star glint present`).toBeDefined();
            expect(outerAmber, `${label}: outer amberBright diamond present`).toBeDefined();
            expect(innerPrimary, `${label}: inner textPrimary diamond present`).toBeDefined();

            // Glint star + double-diamond normal extent (with stroke pad) never exceeds ±26.4px
            const glintPerp = maxPerpDeviationWithPad(glintStar!.samples, tr.src, tr.dst);
            expect(
              glintPerp,
              `${label}: glint star normal extent (${glintPerp.toFixed(2)}px) must stay <= 26.4px`,
            ).toBeLessThanOrEqual(26.4 + 1e-3);

            // Moment G2.6 v2 lock on canonical allyFront->foeBack0 at curv=±28
            if (tr.label === 'allyFront->foeBack0' && Math.abs(curv) === 28) {
              const minGlint = tier === 'ultimate' ? 11.0 : tier === 'heavy' ? 10.0 : 8.5;
              const glintR = polygonOuterRadius(glintStar!.pts);
              expect(glintR, `${label}: Moment G2.6 v2 glintR >= ${minGlint}`).toBeGreaterThanOrEqual(
                minGlint - 1e-3,
              );
              const railBodies = rec.strokes.filter(
                (st) =>
                  (isHexStyle(st.style, PALETTE.elMetal) || isHexStyle(st.style, PALETTE.amberBright)) &&
                  st.pts.length === 3 &&
                  !st.closed,
              );
              expect(railBodies.length).toBe(tier === 'ultimate' ? 3 : 2);
              for (const rb of railBodies) {
                expect(rb.effectiveAlpha, `${label}: Moment G2.6 v2 t=0.75 cubic sustain`).toBeGreaterThanOrEqual(
                  0.45,
                );
              }
            }

            // Corridor clearance including midpoint glint inside x >= 890 (e.g. foeBack0->foeBack1)
            const foeSamples = rec.samples.filter((sp) => sp.x + sp.pad >= 890);
            if (foeSamples.length > 0) {
              const b = paintedBounds(rec, (sp) => sp.x + sp.pad >= 890);
              expect(b.minY, `${label}: foe corridor minY > 288`).toBeGreaterThan(288);
              expect(b.maxY, `${label}: foe corridor maxY < 384`).toBeLessThan(384);
            }
          }
        }
      }
    }
  });

  it('guards tight corridors, near-boundary/cross-boundary, vertical dx === 0, steep oblique, dual-corridor, extreme scale = 3.0, tier hierarchy, and degenerate inputs cleanly', () => {
    const durationMs = 185;

    // 1. Horizontal tight-corridor sweep across foe y = 288.03..383.0 and ally y = 271.0..368.5
    for (const yLine of [288.03, 288.5, 289.0, 290.0, 290.5, 291.5, 295.0, 306.0, 381.5, 383.0] as const) {
      for (const reverse of [false, true] as const) {
        for (const curv of [46, -46] as const) {
          for (const t of [0, 0.5, 0.78] as const) {
            const eff = makeCurvedMetalEffect({
              ageMs: durationMs * t,
              durationMs,
              sourceX: reverse ? 1156 : 886,
              sourceY: yLine,
              x: reverse ? 886 : 1156,
              y: yLine,
              isBackRow: false,
              scale: 3.0,
              skillTier: 'ultimate',
              isHeavy: true,
              isDetonate: true,
              arcCurvature: curv,
            });
            const rec = createCurvedMetalRecorder(false);
            drawElementProjectile(rec.ctx, eff, optsNorm);
            const label = `horiz foe y=${yLine} rev=${reverse} curv=${curv} t=${t}`;
            assertCleanMetal(rec, label);
            const foeSamples = rec.samples.filter((sp) => sp.x + sp.pad >= 890 && sp.x - sp.pad <= 1280);
            expect(foeSamples.length, `${label}: samples foe corridor`).toBeGreaterThan(0);
            const b = paintedBounds(rec, (sp) => sp.x + sp.pad >= 890 && sp.x - sp.pad <= 1280);
            expect(b.minY, `${label}: minY=${b.minY.toFixed(4)} clears y=288`).toBeGreaterThan(288);
            expect(b.maxY, `${label}: maxY=${b.maxY.toFixed(4)} clears y=384`).toBeLessThan(384);
          }
        }
      }
    }

    for (const yLine of [271.0, 271.5, 368.5] as const) {
      for (const reverse of [false, true] as const) {
        for (const curv of [46, -46] as const) {
          for (const t of [0, 0.5, 0.78] as const) {
            const eff = makeCurvedMetalEffect({
              ageMs: durationMs * t,
              durationMs,
              sourceX: reverse ? 320 : 196,
              sourceY: yLine,
              x: reverse ? 196 : 320,
              y: yLine,
              isBackRow: false,
              scale: 3.0,
              skillTier: 'ultimate',
              isHeavy: true,
              isDetonate: true,
              arcCurvature: curv,
            });
            const rec = createCurvedMetalRecorder(false);
            drawElementProjectile(rec.ctx, eff, optsNorm);
            const label = `horiz ally y=${yLine} rev=${reverse} curv=${curv} t=${t}`;
            assertCleanMetal(rec, label);
            const allySamples = rec.samples.filter((sp) => sp.x - sp.pad <= 320);
            expect(allySamples.length, `${label}: samples ally corridor`).toBeGreaterThan(0);
            const b = paintedBounds(rec, (sp) => sp.x - sp.pad <= 320);
            expect(b.minY, `${label}: minY=${b.minY.toFixed(4)} clears y=270`).toBeGreaterThan(270);
            expect(b.maxY, `${label}: maxY=${b.maxY.toFixed(4)} clears y=370`).toBeLessThan(370);
          }
        }
      }
    }

    // 2. Near-boundary, cross-boundary, vertical dx === 0, near-vertical 0 < |dx| <= 1, sub-1e-6, and steep 80-83deg oblique
    const boundaryCases = [
      { label: 'foe_vert_down_291.5->334', sx: 966, sy: 291.5, dx: 966, dy: 334, side: 'foe' as const },
      { label: 'foe_vert_up_334->291.5', sx: 966, sy: 334, dx: 966, dy: 291.5, side: 'foe' as const },
      { label: 'foe_vert_down_334->381.5', sx: 966, sy: 334, dx: 966, dy: 381.5, side: 'foe' as const },
      { label: 'ally_vert_down_271.5->318', sx: 256, sy: 271.5, dx: 256, dy: 318, side: 'ally' as const },
      { label: 'ally_vert_up_318->271.5', sx: 256, sy: 318, dx: 256, dy: 271.5, side: 'ally' as const },
      { label: 'ally_vert_down_318->368.5', sx: 256, sy: 318, dx: 256, dy: 368.5, side: 'ally' as const },
      { label: 'foe_near_vert_890', sx: 890.3, sy: 334, dx: 889.7, dy: 250, side: 'foe' as const },
      { label: 'foe_near_vert_886_fwd', sx: 886.4, sy: 334, dx: 885.5, dy: 291.5, side: 'foe886' as const },
      { label: 'foe_near_vert_886_rev', sx: 885.5, sy: 291.5, dx: 886.4, dy: 334, side: 'foe886' as const },
      { label: 'foe_sub_eps_886', sx: 886 + 4e-8, sy: 334, dx: 886 - 4e-8, dy: 291.5, side: 'foe886' as const },
      { label: 'ally_near_vert_320', sx: 319.7, sy: 318, dx: 320.3, dy: 228, side: 'ally' as const },
      { label: 'ally_sub_eps_320', sx: 320 - 4e-8, sy: 318, dx: 320 + 4e-8, dy: 271.5, side: 'ally' as const },
      { label: 'ally_83deg', sx: 322, sy: 254.2, dx: 318, dy: 286.2, side: 'ally' as const },
      { label: 'ally_buf4_(320.5,271)->(430,271)', sx: 320.5, sy: 271, dx: 430, dy: 271, side: 'ally324' as const },
      { label: 'foe_upper_(846,250)->(906,350)', sx: 846, sy: 250, dx: 906, dy: 350, side: 'foe' as const },
      { label: 'foe_upper_rev_(906,350)->(846,250)', sx: 906, sy: 350, dx: 846, dy: 250, side: 'foe' as const },
      { label: 'foe_lower_(846,422)->(906,322)', sx: 846, sy: 422, dx: 906, dy: 322, side: 'foe' as const },
      { label: 'foe_lower_rev_(906,322)->(846,422)', sx: 906, sy: 322, dx: 846, dy: 422, side: 'foe' as const },
      { label: 'foe_80deg_(876,210)->(896,370)', sx: 876, sy: 210, dx: 896, dy: 370, side: 'foe' as const },
      { label: 'foe_short_exit_(910,291.5)->(840,312)', sx: 910, sy: 291.5, dx: 840, dy: 312, side: 'foe' as const },
      { label: 'ally_upper_(360,232)->(300,332)', sx: 360, sy: 232, dx: 300, dy: 332, side: 'ally' as const },
      { label: 'ally_upper_rev_(300,332)->(360,232)', sx: 300, sy: 332, dx: 360, dy: 232, side: 'ally' as const },
      { label: 'ally_lower_(360,408)->(300,308)', sx: 360, sy: 408, dx: 300, dy: 308, side: 'ally' as const },
      { label: 'ally_lower_rev_(300,308)->(360,408)', sx: 300, sy: 308, dx: 360, dy: 408, side: 'ally' as const },
      { label: 'ally_80deg_(330,192)->(310,352)', sx: 330, sy: 192, dx: 310, dy: 352, side: 'ally' as const },
      { label: 'allyBack1->foeFront', sx: BATTLE_STAGE_SLOTS.allyBackSlots[1].x, sy: BATTLE_STAGE_SLOTS.allyBackSlots[1].y, dx: BATTLE_STAGE_SLOTS.foeFront.x, dy: BATTLE_STAGE_SLOTS.foeFront.y, side: 'ally' as const },
      { label: 'foeFront->allyBack1', sx: BATTLE_STAGE_SLOTS.foeFront.x, sy: BATTLE_STAGE_SLOTS.foeFront.y, dx: BATTLE_STAGE_SLOTS.allyBackSlots[1].x, dy: BATTLE_STAGE_SLOTS.allyBackSlots[1].y, side: 'ally' as const },
      { label: 'cliff_886_290.5->1156_334', sx: 886, sy: 290.5, dx: 1156, dy: 334, side: 'foe' as const },
      { label: 'cliff_196_180->1156_334', sx: 196, sy: 180, dx: 1156, dy: 334, side: 'foe' as const },
      { label: 'cliff_966_334->1156_381.5', sx: 966, sy: 334, dx: 1156, dy: 381.5, side: 'foe' as const },
      { label: 'band_430_312->898_291.5', sx: 430, sy: 312, dx: 898, dy: 291.5, side: 'foe' as const },
    ] as const;

    for (const bc of boundaryCases) {
      let checked = 0;
      for (const curv of [46, -46] as const) {
        for (const t of [0.05, 0.5, 0.78] as const) {
          const eff = makeCurvedMetalEffect({
            ageMs: durationMs * t,
            durationMs,
            sourceX: bc.sx,
            sourceY: bc.sy,
            x: bc.dx,
            y: bc.dy,
            isBackRow: false,
            scale: 3.0,
            skillTier: 'ultimate',
            isHeavy: true,
            isDetonate: true,
            arcCurvature: curv,
          });
          const rec = createCurvedMetalRecorder(false);
          expect(() => drawElementProjectile(rec.ctx, eff, optsNorm), `${bc.label} curv=${curv} t=${t}`).not.toThrow();
          const label = `boundary ${bc.label} curv=${curv} t=${t}`;
          assertCleanMetal(rec, label);
          if (bc.side === 'foe' || bc.side === 'foe886') {
            const threshold = bc.side === 'foe886' ? 886 : 890;
            const sps = rec.samples.filter((sp) => sp.x + sp.pad >= threshold && sp.x - sp.pad <= 1280);
            if (sps.length > 0) {
              checked += 1;
              const b = paintedBounds(rec, (sp) => sp.x + sp.pad >= threshold && sp.x - sp.pad <= 1280);
              expect(b.minY, `${label}: minY=${b.minY.toFixed(4)} clears y=288`).toBeGreaterThan(288);
              expect(b.maxY, `${label}: maxY=${b.maxY.toFixed(4)} clears y=384`).toBeLessThan(384);
            }
          } else {
            const threshold = bc.side === 'ally324' ? 324 : 320;
            const sps = rec.samples.filter((sp) => sp.x - sp.pad <= threshold);
            if (sps.length > 0) {
              checked += 1;
              const b = paintedBounds(rec, (sp) => sp.x - sp.pad <= threshold);
              expect(b.minY, `${label}: minY=${b.minY.toFixed(4)} clears y=270`).toBeGreaterThan(270);
              expect(b.maxY, `${label}: maxY=${b.maxY.toFixed(4)} clears y=370`).toBeLessThan(370);
            }
          }
        }
      }
      expect(checked, `boundary ${bc.label}: non-vacuous corridor verification`).toBeGreaterThan(0);
    }

    // 3. Dual-corridor simultaneous clearance (ally x<=320 AND foe x>=890 verified on the same curved shot)
    const dualCases = [
      { label: 'dual_(256,272)->(1156,334)', sx: 256, sy: 272, dx: 1156, dy: 334 },
      { label: 'dual_(256,318)->(1156,290)', sx: 256, sy: 318, dx: 1156, dy: 290 },
      { label: 'dual_rev_(1156,334)->(256,272)', sx: 1156, sy: 334, dx: 256, dy: 272 },
      { label: 'dual_rev_(1156,290)->(256,318)', sx: 1156, sy: 290, dx: 256, dy: 318 },
    ] as const;
    for (const dc of dualCases) {
      let bothChecked = 0;
      for (const curv of [46, -46] as const) {
        for (const t of [0.05, 0.42, 0.5, 0.78] as const) {
          const eff = makeCurvedMetalEffect({
            ageMs: durationMs * t,
            durationMs,
            sourceX: dc.sx,
            sourceY: dc.sy,
            x: dc.dx,
            y: dc.dy,
            isBackRow: true,
            scale: 3.0,
            skillTier: 'ultimate',
            isHeavy: true,
            isDetonate: true,
            arcCurvature: curv,
          });
          const rec = createCurvedMetalRecorder(false);
          drawElementProjectile(rec.ctx, eff, optsNorm);
          const label = `dual ${dc.label} curv=${curv} t=${t}`;
          assertCleanMetal(rec, label);
          const allySps = rec.samples.filter((sp) => sp.x - sp.pad <= 320);
          const foeSps = rec.samples.filter((sp) => sp.x + sp.pad >= 890);
          if (allySps.length > 0 && foeSps.length > 0) bothChecked += 1;
          if (allySps.length > 0) {
            const ba = paintedBounds(rec, (sp) => sp.x - sp.pad <= 320);
            expect(ba.minY, `${label}: ally minY clears y=270`).toBeGreaterThan(270);
            expect(ba.maxY, `${label}: ally maxY clears y=370`).toBeLessThan(370);
          }
          if (foeSps.length > 0) {
            const bf = paintedBounds(rec, (sp) => sp.x + sp.pad >= 890);
            expect(bf.minY, `${label}: foe minY clears y=288`).toBeGreaterThan(288);
            expect(bf.maxY, `${label}: foe maxY clears y=384`).toBeLessThan(384);
          }
        }
      }
      expect(bothChecked, `${dc.label}: verifies both corridors simultaneously`).toBeGreaterThan(0);
    }

    // 4. Tier hierarchy (light < heavy < ultimate) preserved even under tight corridor stroke scaling
    for (const yLine of [291.0, 290.0, 288.5] as const) {
      const inkByTier: Record<SkillVisualTier, number> = { light: 0, heavy: 0, ultimate: 0 };
      const bodyByTier: Record<SkillVisualTier, number> = { light: 0, heavy: 0, ultimate: 0 };
      for (const tier of TIERS) {
        const eff = makeCurvedMetalEffect({
          ageMs: durationMs * 0.5,
          durationMs,
          sourceX: 886,
          sourceY: yLine,
          x: 1156,
          y: yLine,
          isBackRow: true,
          scale: 0.96,
          skillTier: tier,
          isHeavy: tier !== 'light',
          isDetonate: tier === 'ultimate',
          arcCurvature: -42,
        });
        const rec = createCurvedMetalRecorder(false);
        drawElementProjectile(rec.ctx, eff, optsNorm);
        assertCleanMetal(rec, `tier-tight y=${yLine} tier=${tier}`);
        const railInks = rec.strokes.filter(
          (st) => isHexStyle(st.style, PALETTE.inkDeep) && st.pts.length === 3 && !st.closed,
        );
        const railBodies = rec.strokes.filter(
          (st) =>
            (isHexStyle(st.style, PALETTE.elMetal) || isHexStyle(st.style, PALETTE.amberBright)) &&
            st.pts.length === 3 &&
            !st.closed,
        );
        inkByTier[tier] = Math.max(...railInks.map((s) => s.lineWidth));
        bodyByTier[tier] = Math.max(...railBodies.map((s) => s.lineWidth));
      }
      expect(inkByTier.light, `y=${yLine}: ink light < heavy`).toBeLessThan(inkByTier.heavy);
      expect(inkByTier.heavy, `y=${yLine}: ink heavy < ult`).toBeLessThan(inkByTier.ultimate);
      expect(bodyByTier.light, `y=${yLine}: body light < heavy`).toBeLessThan(bodyByTier.heavy);
      expect(bodyByTier.heavy, `y=${yLine}: body heavy < ult`).toBeLessThan(bodyByTier.ultimate);
    }

    // 5. Degenerate / non-finite / scale <= 0 guards -> 0 paints, no throw
    for (const zc of [
      { label: 'zero_dist', overrides: { sourceX: 966, sourceY: 334, x: 966, y: 334 } },
      { label: 'NaN_sourceX', overrides: { sourceX: Number.NaN } },
      { label: 'Inf_x', overrides: { x: Number.POSITIVE_INFINITY } },
      { label: 'scale_zero', overrides: { scale: 0 } },
      { label: 'scale_neg', overrides: { scale: -1 } },
    ] as const) {
      const rec = createCurvedMetalRecorder(false);
      expect(() => drawElementProjectile(rec.ctx, makeCurvedMetalEffect(zc.overrides), optsNorm)).not.toThrow();
      assertCleanMetal(rec, zc.label);
      expect(rec.paints.length, `${zc.label}: 0 paints`).toBe(0);
    }
  });

  it('leaves front-to-front (allyFront <-> foeFront, !metalBackRow) 100% bit-for-bit untouched and preserves [R7-4] visible bend (> 6px) across canonical cross-row corridors', () => {
    const durationMs = 185;

    // 1. Exact bit-for-bit front-to-front verification across all 3 tiers & curvatures
    for (const tier of TIERS) {
      const isUlt = tier === 'ultimate';
      const isHeavyTier = tier === 'heavy';
      const scale = 1.28;
      const ageMs = 55;
      const t = ageMs / durationMs;
      const e = 1 - Math.pow(1 - t, 3);
      const s = Math.min(1.3, scale);
      const sFloor = Math.min(1, s / 0.5);
      const oyScale = isUlt
        ? Math.min(0.56, Math.max(0.48 * sFloor, s * 0.48))
        : Math.min(0.64, Math.max(0.46 * sFloor, s * 0.5));
      const maxBendY = Math.max(0, 26.4 - (isUlt ? 13 : 6.5) * oyScale);
      const expectedGlintR = Math.min(
        18,
        Math.max(
          (isUlt ? 11.5 : isHeavyTier ? 10.2 : 9.0) * sFloor,
          (12.5 + (isUlt ? 5.5 : isHeavyTier ? 3.2 : 0.8)) * s * (1 - t * 0.18),
        ),
      );
      const expectedHeadFrac = Math.min(1, Math.max(0.1, 0.68 + 0.32 * e));

      for (const curv of [28, -46] as const) {
        const expectedBendY = Math.max(-maxBendY, Math.min(maxBendY, curv * 0.5));
        const fwdRec = createCurvedMetalRecorder(false);
        const revRec = createCurvedMetalRecorder(false);
        drawElementProjectile(
          fwdRec.ctx,
          makeCurvedMetalEffect({
            ageMs,
            durationMs,
            sourceX: BATTLE_STAGE_SLOTS.allyFront.x,
            sourceY: BATTLE_STAGE_SLOTS.allyFront.y,
            x: BATTLE_STAGE_SLOTS.foeFront.x,
            y: BATTLE_STAGE_SLOTS.foeFront.y,
            isBackRow: false,
            scale,
            skillTier: tier,
            isHeavy: tier !== 'light',
            isDetonate: isUlt,
            arcCurvature: curv,
          }),
          optsNorm,
        );
        drawElementProjectile(
          revRec.ctx,
          makeCurvedMetalEffect({
            ageMs,
            durationMs,
            sourceX: BATTLE_STAGE_SLOTS.foeFront.x,
            sourceY: BATTLE_STAGE_SLOTS.foeFront.y,
            x: BATTLE_STAGE_SLOTS.allyFront.x,
            y: BATTLE_STAGE_SLOTS.allyFront.y,
            isBackRow: false,
            scale,
            skillTier: tier,
            isHeavy: tier !== 'light',
            isDetonate: isUlt,
            arcCurvature: -curv,
          }),
          optsNorm,
        );

        const label = `front<->front ${tier} curv=${curv}`;
        assertCleanMetal(fwdRec, `${label} fwd`);
        assertCleanMetal(revRec, `${label} rev`);
        expect(revRec.lineWidths, `${label}: identical lineWidths`).toEqual(fwdRec.lineWidths);

        // Exact unclamped midpoint bend rail positions
        const railBodies = fwdRec.strokes.filter(
          (st) =>
            (isHexStyle(st.style, PALETTE.elMetal) || isHexStyle(st.style, PALETTE.amberBright)) &&
            st.pts.length === 3 &&
            !st.closed,
        );
        const offsets = isUlt ? [-13, 0, 13] : [-6.5, 6.5];
        expect(railBodies.length).toBe(offsets.length);
        for (let i = 0; i < offsets.length; i += 1) {
          const bendPt = railBodies[i]!.pts[1]!;
          expect(bendPt.x, `${label} rail #${i} bendX`).toBeCloseTo(605, 5);
          expect(bendPt.y, `${label} rail #${i} exact unclamped bendY+oy`).toBeCloseTo(
            312 + expectedBendY + offsets[i]! * oyScale,
            5,
          );
          expect(railBodies[i]!.pts[2]!.x, `${label} rail #${i} headX`).toBeCloseTo(
            430 + 350 * expectedHeadFrac,
            5,
          );
        }

        // Exact unclamped glintR (reaches full 18px on ultimate front-to-front!)
        const glintStar = fwdRec.strokes.find(
          (st) => isHexStyle(st.style, PALETTE.elMetal) && st.pts.length === 8 && st.closed,
        )!;
        expect(polygonOuterRadius(glintStar.pts), `${label}: exact unclamped front glintR`).toBeCloseTo(
          expectedGlintR,
          5,
        );
        const fb = paintedBounds(fwdRec);
        const rb = paintedBounds(revRec);
        expect(rb.minY, `${label}: mirror-identical minY`).toBeCloseTo(fb.minY, 5);
        expect(rb.maxY, `${label}: mirror-identical maxY`).toBeCloseTo(fb.maxY, 5);
      }
    }

    // 2. [R7-4] visible ricochet bend (> 6px) preserved on all canonical curved corridors
    const r74Corridors = [
      { label: 'foeBack1->allyBack0', src: BATTLE_STAGE_SLOTS.foeBackSlots[1], dst: BATTLE_STAGE_SLOTS.allyBackSlots[0] },
      { label: 'allyBack0->foeBack1', src: BATTLE_STAGE_SLOTS.allyBackSlots[0], dst: BATTLE_STAGE_SLOTS.foeBackSlots[1] },
      { label: 'foeBack1->allyFront', src: BATTLE_STAGE_SLOTS.foeBackSlots[1], dst: BATTLE_STAGE_SLOTS.allyFront },
      { label: 'allyFront->foeBack1', src: BATTLE_STAGE_SLOTS.allyFront, dst: BATTLE_STAGE_SLOTS.foeBackSlots[1] },
    ] as const;

    for (const cor of r74Corridors) {
      for (const curv of [18, -34, 38, -42, 46, -46] as const) {
        const rec = createCurvedMetalRecorder(false);
        drawElementProjectile(
          rec.ctx,
          makeCurvedMetalEffect({
            ageMs: 55,
            durationMs: 185,
            sourceX: cor.src.x,
            sourceY: cor.src.y,
            x: cor.dst.x,
            y: cor.dst.y,
            isBackRow: undefined,
            scale: 1.28,
            skillTier: 'ultimate',
            isHeavy: true,
            isDetonate: true,
            arcCurvature: curv,
          }),
          optsNorm,
        );
        assertCleanMetal(rec, `R7-4 ${cor.label} curv=${curv}`);
        const maxPerp = maxPerpVertexDeviation(rec.worldPts, cor.src, cor.dst);
        expect(
          maxPerp,
          `R7-4 ${cor.label} curv=${curv}: visible ricochet bend must stay > 6px (got ${maxPerp.toFixed(2)}px)`,
        ).toBeGreaterThan(6);
      }
    }
  });

  it('preserves locked accessibility parity, 0 #FFF6DF in calm/suppressed, 0 Map.set churn, and end-to-end BattleVfxDirector multi-hit curved Metal [J]/[K] clearance', () => {
    const base = makeCurvedMetalEffect({
      ageMs: 74,
      durationMs: 185,
      sourceX: BATTLE_STAGE_SLOTS.allyBackSlots[0].x,
      sourceY: BATTLE_STAGE_SLOTS.allyBackSlots[0].y,
      x: BATTLE_STAGE_SLOTS.foeBackSlots[1].x,
      y: BATTLE_STAGE_SLOTS.foeBackSlots[1].y,
      scale: 0.9472,
      skillTier: 'ultimate',
      isHeavy: true,
      isDetonate: true,
      isBackRow: true,
      arcCurvature: -46,
    });

    const fullRec = createCurvedMetalRecorder(false);
    const govRec = createCurvedMetalRecorder(false);
    const steadyRec = createCurvedMetalRecorder(false);
    const liveRec = createCurvedMetalRecorder(false);
    const lateStimRec = createCurvedMetalRecorder(false);
    const rmRec = createCurvedMetalRecorder(false);
    const bothRec = createCurvedMetalRecorder(false);

    drawElementProjectile(fullRec.ctx, { ...base, suppressCoreFlare: false }, optsNorm);
    drawElementProjectile(govRec.ctx, { ...base, suppressCoreFlare: true }, optsNorm);
    drawElementProjectile(steadyRec.ctx, { ...base, suppressCoreFlare: false }, optsStim);
    drawElementProjectile(liveRec.ctx, { ...base, suppressCoreFlare: true }, optsStim);
    drawElementProjectile(lateStimRec.ctx, { ...base, ageMs: 130, suppressCoreFlare: false }, optsStim);
    drawElementProjectile(rmRec.ctx, { ...base, suppressCoreFlare: false }, optsRm);
    drawElementProjectile(bothRec.ctx, { ...base, suppressCoreFlare: true }, optsBoth);

    for (const [tag, rec] of [
      ['full', fullRec],
      ['gov', govRec],
      ['steady', steadyRec],
      ['live', liveRec],
      ['rm', rmRec],
      ['both', bothRec],
    ] as const) {
      assertCleanMetal(rec, `parity/${tag}`);
      expect(rec.paints.length, `parity/${tag}: active paint`).toBeGreaterThan(0);
    }

    // Exact fill counts (0 new fills): 2 in full unsuppressed (spearhead + ivory glint), 1 when suppressed
    expect(fullRec.fills.length).toBe(2);
    expect(govRec.fills.length).toBe(1);

    // 0 #FFF6DF in suppressed & calm modes
    for (const [tag, rec] of [
      ['gov', govRec],
      ['steady', steadyRec],
      ['live', liveRec],
      ['rm', rmRec],
      ['both', bothRec],
    ] as const) {
      expect(
        rec.paints.filter((p) => isHexStyle(p.style, WARM_IVORY_GLOW)),
        `parity/${tag}: 0 #FFF6DF`,
      ).toHaveLength(0);
    }

    // 1:1 steady === live parity & frozen reducedStimulus geometry
    expect(geometrySignature(liveRec, true)).toBe(geometrySignature(steadyRec, true));
    expect(geometrySignature(bothRec, true)).toBe(geometrySignature(rmRec, true));
    expect(geometrySignature(lateStimRec, true)).toBe(geometrySignature(steadyRec, true));

    // End-to-end BattleVfxDirector multi-hit curved Metal on allyBack0 <-> foeBack1
    for (const reducedStimulus of [false, true] as const) {
      for (const pair of [
        {
          label: 'e2e_allyBack0->foeBack1',
          src: BATTLE_STAGE_SLOTS.allyBackSlots[0],
          dst: BATTLE_STAGE_SLOTS.foeBackSlots[1],
        },
        {
          label: 'e2e_foeBack1->allyBack0',
          src: BATTLE_STAGE_SLOTS.foeBackSlots[1],
          dst: BATTLE_STAGE_SLOTS.allyBackSlots[0],
        },
      ] as const) {
        const dir = new BattleVfxDirector({ maxParticles: 0, reducedStimulus });
        for (let i = 0; i < 3; i += 1) {
          dir.trigger(
            {
              id: `r42_2_${pair.label}_${String(reducedStimulus)}_${i}`,
              kind: 'hit',
              sourceId: 'ally_b0',
              targetId: 'foe_b1',
              value: 64,
              effectiveness: 'advantage',
              label: '64 克▲',
            },
            {
              sourcePos: pair.src,
              targetPos: pair.dst,
              element: 'metal',
              skillTier: 'ultimate',
              isDetonate: true,
              delayMs: i * 45,
              multiHitIndex: i,
              multiHitTotal: 3,
            },
          );
        }
        const internal = dir as unknown as {
          stageEffects: Array<{ kind: string }>;
          activeParticleCount: number;
        };
        for (const dt of [0.06, 0.05, 0.05] as const) {
          dir.update(dt);
          internal.stageEffects = internal.stageEffects.filter((e) => e.kind === 'element_projectile');
          internal.activeParticleCount = 0;
          if (internal.stageEffects.length === 0) continue;
          const dirRec = createCurvedMetalRecorder(false);
          dir.draw(dirRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
          assertCleanMetal(dirRec, `${pair.label} stim=${reducedStimulus} dt=${dt}`);
          if (reducedStimulus) {
            expect(dirRec.paints.filter((p) => isHexStyle(p.style, WARM_IVORY_GLOW))).toHaveLength(0);
          }
          const pillZone = dirRec.samples.filter(
            (sp) => sp.x + sp.pad >= 890 && sp.x - sp.pad <= 1280,
          );
          if (pillZone.length > 0) {
            const pb = paintedBounds(dirRec, (sp) => sp.x + sp.pad >= 890 && sp.x - sp.pad <= 1280);
            expect(
              pb.minY,
              `${pair.label} stim=${reducedStimulus}: minY=${pb.minY.toFixed(2)} clears [J]/[K] pill (y>288)`,
            ).toBeGreaterThan(288);
            expect(
              pb.maxY,
              `${pair.label} stim=${reducedStimulus}: maxY=${pb.maxY.toFixed(2)} clears mini-plate (y<384)`,
            ).toBeLessThan(384);
          }
        }
      }
    }

    // Zero Map.prototype.set Tier-2 cache churn after warm-up
    const warmRec = createCurvedMetalRecorder(false);
    for (const opts of [optsNorm, optsStim, optsRm, optsBoth] as readonly ElementalDrawOptions[]) {
      drawElementProjectile(warmRec.ctx, base, opts);
      drawElementProjectile(warmRec.ctx, { ...base, suppressCoreFlare: true }, opts);
    }
    const mapSetSpy = vi.spyOn(Map.prototype, 'set');
    try {
      const hotRec = createCurvedMetalRecorder(false);
      for (const opts of [optsNorm, optsStim, optsRm, optsBoth] as readonly ElementalDrawOptions[]) {
        drawElementProjectile(hotRec.ctx, base, opts);
        drawElementProjectile(hotRec.ctx, { ...base, suppressCoreFlare: true }, opts);
      }
      expect(
        mapSetSpy,
        'R42-2 curved Metal corridor paths must stay 100% Tier-1 alpha cache (0 Map.set churn)',
      ).not.toHaveBeenCalled();
    } finally {
      mapSetSpy.mockRestore();
    }
  });
});
