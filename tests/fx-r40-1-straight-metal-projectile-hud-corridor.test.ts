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
  readonly style: string;
  readonly lineWidth: number;
  readonly effectiveAlpha: number;
  readonly samples: readonly SampledPoint[];
}

interface MetalCorridorRecorder {
  readonly ctx: CanvasRenderingContext2D;
  readonly opNames: string[];
  readonly paints: RecordedPaint[];
  readonly fills: RecordedPaint[];
  readonly strokes: RecordedPaint[];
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

function createMetalCorridorRecorder(minimal = false): MetalCorridorRecorder {
  const opNames: string[] = [];
  const paints: RecordedPaint[] = [];
  const fills: RecordedPaint[] = [];
  const strokes: RecordedPaint[] = [];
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
  let curLocal: Point2D | null = null;
  let subpathStart: Point2D | null = null;
  let curPathPts: Point2D[] = [];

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
      style,
      lineWidth: state.lineWidth,
      effectiveAlpha: state.globalAlpha * parseAlpha(style),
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
      curLocal = null;
      subpathStart = null;
      curPathPts = [];
      opNames.push('beginPath');
    },
    closePath() {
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
      curPathPts.push(toWorld(x, y));
      opNames.push('moveTo');
    },
    lineTo(x: number, y: number) {
      checkFinite('lineTo', [x, y]);
      if (curLocal) {
        sampleSegment(curLocal, { x, y });
      } else {
        subpathStart = { x, y };
        curPathPts.push(toWorld(x, y));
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

function assertCleanMetal(rec: MetalCorridorRecorder, label: string): void {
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
  rec: MetalCorridorRecorder,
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

function geometrySignature(rec: MetalCorridorRecorder, includeLineWidth = false): string {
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

function makeStraightMetalEffect(
  overrides: Partial<ElementalEffectView> = {},
): ElementalEffectView {
  const durationMs = overrides.durationMs ?? 200;
  return {
    ageMs: durationMs * 0.5,
    durationMs,
    x: BATTLE_STAGE_SLOTS.foeBackSlots[1].x,
    y: BATTLE_STAGE_SLOTS.foeBackSlots[1].y,
    sourceX: BATTLE_STAGE_SLOTS.allyFront.x,
    sourceY: BATTLE_STAGE_SLOTS.allyFront.y,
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
    arcCurvature: 0,
    ...overrides,
  };
}

describe('[R40-1][P1] Straight Metal drawElementProjectile back-row [J]/[K] HUD corridor headroom clamp', () => {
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
    },
    {
      label: 'allyBack0->foeBack0',
      src: BATTLE_STAGE_SLOTS.allyBackSlots[0],
      dst: BATTLE_STAGE_SLOTS.foeBackSlots[0],
      isBackRow: true,
    },
    {
      label: 'allyBack1->foeBack1',
      src: BATTLE_STAGE_SLOTS.allyBackSlots[1],
      dst: BATTLE_STAGE_SLOTS.foeBackSlots[1],
      isBackRow: true,
    },
    {
      label: 'allyBack1->foeBack0',
      src: BATTLE_STAGE_SLOTS.allyBackSlots[1],
      dst: BATTLE_STAGE_SLOTS.foeBackSlots[0],
      isBackRow: true,
    },
    {
      label: 'allyFront->foeBack1',
      src: BATTLE_STAGE_SLOTS.allyFront,
      dst: BATTLE_STAGE_SLOTS.foeBackSlots[1],
      isBackRow: true,
    },
    {
      label: 'allyFront->foeBack0',
      src: BATTLE_STAGE_SLOTS.allyFront,
      dst: BATTLE_STAGE_SLOTS.foeBackSlots[0],
      isBackRow: true,
    },
    {
      label: 'foeBack1->allyFront',
      src: BATTLE_STAGE_SLOTS.foeBackSlots[1],
      dst: BATTLE_STAGE_SLOTS.allyFront,
      isBackRow: false,
    },
    {
      label: 'foeBack0->allyFront',
      src: BATTLE_STAGE_SLOTS.foeBackSlots[0],
      dst: BATTLE_STAGE_SLOTS.allyFront,
      isBackRow: false,
    },
    {
      label: 'foeBack1_y336->allyFront',
      src: { x: 1156, y: 336 },
      dst: BATTLE_STAGE_SLOTS.allyFront,
      isBackRow: false,
    },
    {
      label: 'foeBack1->allyBack0',
      src: BATTLE_STAGE_SLOTS.foeBackSlots[1],
      dst: BATTLE_STAGE_SLOTS.allyBackSlots[0],
      isBackRow: true,
    },
    {
      label: 'foeBack1->allyBack1',
      src: BATTLE_STAGE_SLOTS.foeBackSlots[1],
      dst: BATTLE_STAGE_SLOTS.allyBackSlots[1],
      isBackRow: true,
    },
    {
      label: 'foeBack0->allyBack0',
      src: BATTLE_STAGE_SLOTS.foeBackSlots[0],
      dst: BATTLE_STAGE_SLOTS.allyBackSlots[0],
      isBackRow: true,
    },
    {
      label: 'foeBack0->allyBack1',
      src: BATTLE_STAGE_SLOTS.foeBackSlots[0],
      dst: BATTLE_STAGE_SLOTS.allyBackSlots[1],
      isBackRow: true,
    },
  ] as const;

  const TIERS: readonly SkillVisualTier[] = ['light', 'heavy', 'ultimate'];
  const T_SAMPLES = [0, 0.05, 0.15, 0.35, 0.5, 0.75, 0.95] as const;

  it('eliminates the exact reported straight Metal [J]/[K] pill & mini-plate intrusions in full and reducedStimulus modes', () => {
    const reportedCases: ReadonlyArray<{
      readonly label: string;
      readonly eff: ElementalEffectView;
      readonly opts: ElementalDrawOptions;
    }> = [
      {
        label: 'allyFront->foeBack1 ult s=0.9472 t=0.50 full',
        eff: makeStraightMetalEffect({
          sourceX: BATTLE_STAGE_SLOTS.allyFront.x,
          sourceY: BATTLE_STAGE_SLOTS.allyFront.y,
          x: BATTLE_STAGE_SLOTS.foeBackSlots[1].x,
          y: BATTLE_STAGE_SLOTS.foeBackSlots[1].y,
          scale: 0.9472,
          ageMs: 100,
          durationMs: 200,
          skillTier: 'ultimate',
          isHeavy: true,
          isDetonate: true,
          isBackRow: true,
        }),
        opts: optsNorm,
      },
      {
        label: 'allyFront->foeBack1 ult s=0.9472 t=0.50 reducedStimulus',
        eff: makeStraightMetalEffect({
          sourceX: BATTLE_STAGE_SLOTS.allyFront.x,
          sourceY: BATTLE_STAGE_SLOTS.allyFront.y,
          x: BATTLE_STAGE_SLOTS.foeBackSlots[1].x,
          y: BATTLE_STAGE_SLOTS.foeBackSlots[1].y,
          scale: 0.9472,
          ageMs: 100,
          durationMs: 200,
          skillTier: 'ultimate',
          isHeavy: true,
          isDetonate: true,
          isBackRow: true,
        }),
        opts: optsStim,
      },
      {
        label: 'allyFront->foeBack0 ult t=0.75 full',
        eff: makeStraightMetalEffect({
          sourceX: BATTLE_STAGE_SLOTS.allyFront.x,
          sourceY: BATTLE_STAGE_SLOTS.allyFront.y,
          x: BATTLE_STAGE_SLOTS.foeBackSlots[0].x,
          y: BATTLE_STAGE_SLOTS.foeBackSlots[0].y,
          scale: 0.96,
          ageMs: 150,
          durationMs: 200,
          skillTier: 'ultimate',
          isHeavy: true,
          isDetonate: true,
          isBackRow: true,
        }),
        opts: optsNorm,
      },
      {
        label: 'allyBack0->foeBack1 heavy t=0.50 full',
        eff: makeStraightMetalEffect({
          sourceX: BATTLE_STAGE_SLOTS.allyBackSlots[0].x,
          sourceY: BATTLE_STAGE_SLOTS.allyBackSlots[0].y,
          x: BATTLE_STAGE_SLOTS.foeBackSlots[1].x,
          y: BATTLE_STAGE_SLOTS.foeBackSlots[1].y,
          scale: 0.96,
          ageMs: 100,
          durationMs: 200,
          skillTier: 'heavy',
          isHeavy: true,
          isDetonate: false,
          isBackRow: true,
        }),
        opts: optsNorm,
      },
      {
        label: 'allyBack0->foeBack1 ult t=0.50 full',
        eff: makeStraightMetalEffect({
          sourceX: BATTLE_STAGE_SLOTS.allyBackSlots[0].x,
          sourceY: BATTLE_STAGE_SLOTS.allyBackSlots[0].y,
          x: BATTLE_STAGE_SLOTS.foeBackSlots[1].x,
          y: BATTLE_STAGE_SLOTS.foeBackSlots[1].y,
          scale: 0.96,
          ageMs: 100,
          durationMs: 200,
          skillTier: 'ultimate',
          isHeavy: true,
          isDetonate: true,
          isBackRow: true,
        }),
        opts: optsNorm,
      },
    ];

    for (const c of reportedCases) {
      const rec = createMetalCorridorRecorder(false);
      drawElementProjectile(rec.ctx, c.eff, c.opts);
      assertCleanMetal(rec, c.label);

      const corridorSamples = rec.samples.filter(
        (sp) => sp.x + sp.pad >= 890 && sp.x - sp.pad <= 1280,
      );
      expect(corridorSamples.length, `${c.label}: must sample corridor x in [890,1280]`).toBeGreaterThan(0);

      const b = paintedBounds(rec, (sp) => sp.x + sp.pad >= 890 && sp.x - sp.pad <= 1280);
      expect(
        b.minY,
        `${c.label}: minY=${b.minY.toFixed(2)} over x in [890,1280] must clear [J]/[K] pill (y>288)`,
      ).toBeGreaterThan(288);
      expect(
        b.maxY,
        `${c.label}: maxY=${b.maxY.toFixed(2)} over x in [890,1280] must clear back-row mini-plate (y<384)`,
      ).toBeLessThan(384);

      // Lances must stay bold & readable (never vanished to a 0px sliver)
      const salvoSpanY = b.maxY - b.minY;
      expect(salvoSpanY, `${c.label}: salvo height stays bold (${salvoSpanY.toFixed(2)}px)`).toBeGreaterThan(14);
      const inkStrokes = rec.strokes.filter((s) => isHexStyle(s.style, PALETTE.inkDeep));
      expect(inkStrokes.length, `${c.label}: preserves exact beam inkDeep outline count`).toBe(
        c.eff.skillTier === 'ultimate' ? 3 : 2,
      );
      for (const ink of inkStrokes) {
        expect(ink.lineWidth, `${c.label}: canonical back-row inkDeep outline stays >= 1.5px`).toBeGreaterThanOrEqual(
          1.5,
        );
      }
    }
  });

  it('keeps EVERY straight Metal vertex + lineWidth/2 strictly inside y in (288, 384) over x in [890, 1280] across all 13 canonical back-row trajectories, tiers, t, full/reducedStimulus/reducedMotion, and full/minimal mocks', () => {
    const durationMs = 200;
    const modeEntries: ReadonlyArray<readonly [string, ElementalDrawOptions]> = [
      ['full', optsNorm],
      ['reducedStimulus', optsStim],
      ['reducedMotion', optsRm],
      ['both', optsBoth],
    ];
    let checkedCorridorCases = 0;

    for (const tr of BACK_CORRIDOR_TRAJECTORIES) {
      for (const skillTier of TIERS) {
        for (const t of T_SAMPLES) {
          for (const [modeLabel, opts] of modeEntries) {
            for (const minimal of [false, true] as const) {
              const eff = makeStraightMetalEffect({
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
                arcCurvature: 0,
              });
              const rec = createMetalCorridorRecorder(minimal);
              drawElementProjectile(rec.ctx, eff, opts);
              const label = `metal ${tr.label} tier=${skillTier} t=${t} mode=${modeLabel} min=${minimal}`;
              assertCleanMetal(rec, label);
              if (t <= 0.75) {
                expect(rec.paints.length, `${label}: must paint while alpha > 0.01`).toBeGreaterThan(0);
              }

              const corridorSamples = rec.samples.filter(
                (sp) => sp.x + sp.pad >= 890 && sp.x - sp.pad <= 1280,
              );
              if (corridorSamples.length > 0) {
                checkedCorridorCases += 1;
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
            }
          }
        }
      }
    }

    expect(checkedCorridorCases, 'must exercise > 1400 straight Metal back-row corridor cases').toBeGreaterThanOrEqual(
      1400,
    );
  });

  it('clears ally back-row [3] badge (y in (270, 370) over x <= 320) and holds under extreme scale = 3.0 stress', () => {
    const durationMs = 200;

    // 1. Ally back-row [3] badge corridor over x <= 320
    const allyPairs = [
      {
        label: 'allyBack1->foeFront',
        src: BATTLE_STAGE_SLOTS.allyBackSlots[1],
        dst: BATTLE_STAGE_SLOTS.foeFront,
        isBackRow: false,
        tSamples: [0.05, 0.15] as const,
      },
      {
        label: 'foeFront->allyBack1',
        src: BATTLE_STAGE_SLOTS.foeFront,
        dst: BATTLE_STAGE_SLOTS.allyBackSlots[1],
        isBackRow: true,
        tSamples: [0.35, 0.5, 0.75, 0.78] as const,
      },
      {
        label: 'foeBack1->allyBack1',
        src: BATTLE_STAGE_SLOTS.foeBackSlots[1],
        dst: BATTLE_STAGE_SLOTS.allyBackSlots[1],
        isBackRow: true,
        tSamples: [0.5, 0.75, 0.78] as const,
      },
    ] as const;

    for (const pair of allyPairs) {
      for (const t of pair.tSamples) {
        for (const opts of [optsNorm, optsStim] as const) {
          const eff = makeStraightMetalEffect({
            ageMs: durationMs * t,
            durationMs,
            sourceX: pair.src.x,
            sourceY: pair.src.y,
            x: pair.dst.x,
            y: pair.dst.y,
            isBackRow: pair.isBackRow,
            scale: 3.0,
            skillTier: 'ultimate',
            isHeavy: true,
            isDetonate: true,
          });
          const rec = createMetalCorridorRecorder(false);
          drawElementProjectile(rec.ctx, eff, opts);
          const label = `metal ${pair.label} t=${t} stim=${opts.reducedStimulus}`;
          assertCleanMetal(rec, label);

          const allySamples = rec.samples.filter((sp) => sp.x - sp.pad <= 320);
          if (!opts.reducedStimulus) {
            expect(allySamples.length, `${label}: must sample ally back-row x<=320`).toBeGreaterThan(0);
          }
          if (allySamples.length > 0) {
            const b = paintedBounds(rec, (sp) => sp.x - sp.pad <= 320);
            expect(b.minY, `${label}: minY=${b.minY.toFixed(2)} must clear y=270`).toBeGreaterThan(270);
            expect(b.maxY, `${label}: maxY=${b.maxY.toFixed(2)} must clear [3] badge y=370`).toBeLessThan(370);
          }
        }
      }
    }

    // 2. Extreme scale = 3.0 stress on foe back-row corridor (forward & reverse, isBackRow true/false)
    for (const pair of [
      {
        label: 'giant_allyFront->foeBack1',
        src: BATTLE_STAGE_SLOTS.allyFront,
        dst: BATTLE_STAGE_SLOTS.foeBackSlots[1],
        isBackRow: true,
      },
      {
        label: 'giant_allyBack0->foeBack1',
        src: BATTLE_STAGE_SLOTS.allyBackSlots[0],
        dst: BATTLE_STAGE_SLOTS.foeBackSlots[1],
        isBackRow: true,
      },
      {
        label: 'giant_foeBack1->allyFront',
        src: BATTLE_STAGE_SLOTS.foeBackSlots[1],
        dst: BATTLE_STAGE_SLOTS.allyFront,
        isBackRow: false,
      },
      {
        label: 'giant_foeBack1->allyBack0',
        src: BATTLE_STAGE_SLOTS.foeBackSlots[1],
        dst: BATTLE_STAGE_SLOTS.allyBackSlots[0],
        isBackRow: true,
      },
    ] as const) {
      for (const t of [0, 0.15, 0.5, 0.75, 0.95] as const) {
        for (const opts of [optsNorm, optsStim] as const) {
          const eff = makeStraightMetalEffect({
            ageMs: durationMs * t,
            durationMs,
            sourceX: pair.src.x,
            sourceY: pair.src.y,
            x: pair.dst.x,
            y: pair.dst.y,
            isBackRow: pair.isBackRow,
            scale: 3.0,
            skillTier: 'ultimate',
            isHeavy: true,
            isDetonate: true,
          });
          const rec = createMetalCorridorRecorder(false);
          drawElementProjectile(rec.ctx, eff, opts);
          const label = `metal ${pair.label} t=${t} stim=${opts.reducedStimulus}`;
          assertCleanMetal(rec, label);
          const backSamples = rec.samples.filter((sp) => sp.x + sp.pad >= 890);
          if (backSamples.length > 0) {
            const b = paintedBounds(rec, (sp) => sp.x + sp.pad >= 890);
            expect(b.minY, `${label}: clears y=288`).toBeGreaterThan(288);
            expect(b.maxY, `${label}: clears y=384`).toBeLessThan(384);
          }
        }
      }
    }
  });

  it('leaves front-to-front (allyFront <-> foeFront) 100% bit-for-bit untouched with full dramatic fan spread and leaves off-corridor shots unclamped', () => {
    const frontPairs = [
      {
        label: 'allyFront->foeFront',
        src: BATTLE_STAGE_SLOTS.allyFront,
        dst: BATTLE_STAGE_SLOTS.foeFront,
      },
      {
        label: 'foeFront->allyFront',
        src: BATTLE_STAGE_SLOTS.foeFront,
        dst: BATTLE_STAGE_SLOTS.allyFront,
      },
    ] as const;

    for (const pair of frontPairs) {
      const eff = makeStraightMetalEffect({
        ageMs: 90,
        durationMs: 200,
        sourceX: pair.src.x,
        sourceY: pair.src.y,
        x: pair.dst.x,
        y: pair.dst.y,
        isBackRow: false,
        scale: 1.0,
        skillTier: 'ultimate',
        isHeavy: true,
        isDetonate: true,
      });
      const rec = createMetalCorridorRecorder(false);
      drawElementProjectile(rec.ctx, eff, optsNorm);
      assertCleanMetal(rec, pair.label);

      // Exact unclamped METAL_PROJ_FAN_ULT = [-0.07, 0, 0.07] rotations preserved after base angle rotation
      expect(rec.rotations.slice(1)).toEqual([-0.07, 0, 0.07]);
      expect(rec.fills.length).toBe(3);

      // Exact bit-for-bit pre-R40-1 lineWidths (inkDeep=2.0, bevel=1.8*(1-0.45*0.28), ivory=2.4*(1-0.45*0.35))
      const expectedInkLw = 2.0;
      const expectedBevelLw = Math.max(1.05, 1.8 * (1 - 0.45 * 0.28));
      const expectedIvoryLw = Math.max(1.0, 2.4 * (1 - 0.45 * 0.35));
      expect(rec.lineWidths, `${pair.label}: exact bit-for-bit lineWidths`).toEqual([
        expectedInkLw,
        expectedBevelLw,
        expectedIvoryLw,
        expectedInkLw,
        expectedBevelLw,
        expectedIvoryLw,
        expectedInkLw,
        expectedBevelLw,
        expectedIvoryLw,
      ]);

      // Exact bit-for-bit pre-R40-1 geometry bounds (dist=350, e=1-0.55^3, oy=±13, fanA=±0.07, tipExtend=4.6)
      const expectedE = 1 - 0.55 * 0.55 * 0.55;
      const expectedHeadX = 350 * (0.68 + 0.32 * expectedE);
      const expectedTailX = expectedHeadX - 350 * (0.56 + 0.2 * 0.55);
      const expectedTipReach = expectedHeadX + 4.6;
      const expectedDevY = 13 + expectedTipReach * Math.sin(0.07) + expectedBevelLw * 0.5;
      const b = paintedBounds(rec);
      expect(b.minY, `${pair.label}: exact unclamped minY`).toBeCloseTo(312 - expectedDevY, 6);
      expect(b.maxY, `${pair.label}: exact unclamped maxY`).toBeCloseTo(312 + expectedDevY, 6);
      const expectedMinX =
        pair.src.x < pair.dst.x
          ? pair.src.x + expectedTailX * Math.cos(0.07) - expectedIvoryLw * 0.5
          : pair.src.x - expectedTipReach - expectedBevelLw * 0.5;
      const expectedMaxX =
        pair.src.x < pair.dst.x
          ? pair.src.x + expectedTipReach + expectedBevelLw * 0.5
          : pair.src.x - expectedTailX * Math.cos(0.07) + expectedIvoryLw * 0.5;
      expect(b.minX, `${pair.label}: exact unclamped minX`).toBeCloseTo(expectedMinX, 6);
      expect(b.maxX, `${pair.label}: exact unclamped maxX`).toBeCloseTo(expectedMaxX, 6);

      const maxDev = Math.max(312 - b.minY, b.maxY - 312);
      expect(maxDev, `${pair.label}: preserves full dramatic unclamped spread (>35px)`).toBeGreaterThan(35);
      expect(b.minY, `${pair.label}: clears top front plate y=219`).toBeGreaterThan(219);
      expect(b.maxY, `${pair.label}: clears bottom front lock y=382`).toBeLessThan(382);
    }

    // Symmetrical front-to-front geometry verification: allyFront->foeFront and foeFront->allyFront
    // produce exact mirror-identical spans and exact lineWidths across all 3 tiers
    for (const tier of TIERS) {
      const fwdRec = createMetalCorridorRecorder(false);
      const revRec = createMetalCorridorRecorder(false);
      drawElementProjectile(
        fwdRec.ctx,
        makeStraightMetalEffect({
          ageMs: 90,
          durationMs: 200,
          sourceX: BATTLE_STAGE_SLOTS.allyFront.x,
          sourceY: BATTLE_STAGE_SLOTS.allyFront.y,
          x: BATTLE_STAGE_SLOTS.foeFront.x,
          y: BATTLE_STAGE_SLOTS.foeFront.y,
          isBackRow: false,
          scale: 1.0,
          skillTier: tier,
          isHeavy: tier !== 'light',
          isDetonate: tier === 'ultimate',
        }),
        optsNorm,
      );
      drawElementProjectile(
        revRec.ctx,
        makeStraightMetalEffect({
          ageMs: 90,
          durationMs: 200,
          sourceX: BATTLE_STAGE_SLOTS.foeFront.x,
          sourceY: BATTLE_STAGE_SLOTS.foeFront.y,
          x: BATTLE_STAGE_SLOTS.allyFront.x,
          y: BATTLE_STAGE_SLOTS.allyFront.y,
          isBackRow: false,
          scale: 1.0,
          skillTier: tier,
          isHeavy: tier !== 'light',
          isDetonate: tier === 'ultimate',
        }),
        optsNorm,
      );
      expect(revRec.lineWidths, `front<->front ${tier}: identical lineWidths`).toEqual(fwdRec.lineWidths);
      const fb = paintedBounds(fwdRec);
      const rb = paintedBounds(revRec);
      expect(rb.minY, `front<->front ${tier}: mirror-identical minY`).toBeCloseTo(fb.minY, 6);
      expect(rb.maxY, `front<->front ${tier}: mirror-identical maxY`).toBeCloseTo(fb.maxY, 6);
      expect(rb.maxX - rb.minX, `front<->front ${tier}: mirror-identical X span`).toBeCloseTo(
        fb.maxX - fb.minX,
        6,
      );
    }

    // Off-corridor trajectories strictly above y=288 or below y=384 stay unclamped
    for (const offY of [180, 440] as const) {
      const offEff = makeStraightMetalEffect({
        ageMs: 90,
        durationMs: 200,
        sourceX: 900,
        sourceY: offY,
        x: 1156,
        y: offY,
        isBackRow: true,
        scale: 0.96,
        skillTier: 'ultimate',
        isHeavy: true,
        isDetonate: true,
      });
      const offRec = createMetalCorridorRecorder(false);
      drawElementProjectile(offRec.ctx, offEff, optsNorm);
      assertCleanMetal(offRec, `off-corridor y=${offY}`);
      expect(offRec.rotations.slice(1)).toEqual([-0.07, 0, 0.07]);
    }
  });

  it('handles tight-corridor minHeadroom in [0.5, 10], [886, 900) isBackRow=false, vertical dx === 0, and degenerate/non-finite inputs cleanly', () => {
    const durationMs = 200;

    // 1. Tight diagonal & [886, 900) non-backRow-flagged trajectories
    const tightCases = [
      {
        label: 'cliff_886_291.5->1156_334',
        src: { x: 886, y: 291.5 },
        dst: { x: 1156, y: 334 },
        isBackRow: false,
        tSamples: [0, 0.15, 0.5, 0.78] as const,
      },
      {
        label: 'cliff_196_180->1156_334',
        src: { x: 196, y: 180 },
        dst: { x: 1156, y: 334 },
        isBackRow: true,
        tSamples: [0.15, 0.35, 0.5, 0.78] as const,
      },
      {
        label: 'cliff_966_334->1156_381.5',
        src: { x: 966, y: 334 },
        dst: { x: 1156, y: 381.5 },
        isBackRow: true,
        tSamples: [0, 0.15, 0.5, 0.78] as const,
      },
      {
        label: 'tight_top_0.5_886_290.5->1156_334',
        src: { x: 886, y: 290.5 },
        dst: { x: 1156, y: 334 },
        isBackRow: false,
        tSamples: [0, 0.15, 0.5, 0.78] as const,
      },
      {
        label: 'band_892_291.5->430_312_nonBackRowFlag',
        src: { x: 892, y: 291.5 },
        dst: BATTLE_STAGE_SLOTS.allyFront,
        isBackRow: false,
        tSamples: [0, 0.05] as const,
      },
      {
        label: 'band_430_312->898_291.5_nonBackRowFlag',
        src: BATTLE_STAGE_SLOTS.allyFront,
        dst: { x: 898, y: 291.5 },
        isBackRow: false,
        tSamples: [0.75, 0.78] as const,
      },
    ] as const;

    for (const tc of tightCases) {
      for (const t of tc.tSamples) {
        for (const opts of [optsNorm, optsStim] as const) {
          const eff = makeStraightMetalEffect({
            ageMs: durationMs * t,
            durationMs,
            sourceX: tc.src.x,
            sourceY: tc.src.y,
            x: tc.dst.x,
            y: tc.dst.y,
            isBackRow: tc.isBackRow,
            scale: 3.0,
            skillTier: 'ultimate',
            isHeavy: true,
            isDetonate: true,
          });
          const rec = createMetalCorridorRecorder(false);
          drawElementProjectile(rec.ctx, eff, opts);
          const label = `tight ${tc.label} t=${t} stim=${opts.reducedStimulus}`;
          assertCleanMetal(rec, label);
          const corridorSamples = rec.samples.filter(
            (sp) => sp.x + sp.pad >= 890 && sp.x - sp.pad <= 1280,
          );
          if (!opts.reducedStimulus || (tc.src.x >= 886 && tc.dst.x >= 886)) {
            expect(corridorSamples.length, `${label}: must sample corridor`).toBeGreaterThan(0);
          }
          if (corridorSamples.length > 0) {
            const b = paintedBounds(rec, (sp) => sp.x + sp.pad >= 890 && sp.x - sp.pad <= 1280);
            expect(b.minY, `${label}: minY=${b.minY.toFixed(2)} clears y=288`).toBeGreaterThan(288);
            expect(b.maxY, `${label}: maxY=${b.maxY.toFixed(2)} clears y=384`).toBeLessThan(384);
          }
        }
      }
    }

    // 2. Horizontal tight-corridor sweep across minHeadroom in [-1.0, 10] (foe y=289.0..383.0 & ally y=271.0/271.5/368.5)
    for (const yLine of [289.0, 290.0, 290.5, 291.0, 291.5, 292.0, 293.2, 295.0, 300.0, 381.0, 381.5, 383.0] as const) {
      for (const reverse of [false, true] as const) {
        for (const t of [0, 0.5, 0.78] as const) {
          for (const opts of [optsNorm, optsStim] as const) {
            const eff = makeStraightMetalEffect({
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
            });
            const rec = createMetalCorridorRecorder(false);
            drawElementProjectile(rec.ctx, eff, opts);
            const label = `horiz foe y=${yLine} rev=${reverse} t=${t} stim=${opts.reducedStimulus}`;
            assertCleanMetal(rec, label);
            const b = paintedBounds(rec, (sp) => sp.x + sp.pad >= 890 && sp.x - sp.pad <= 1280);
            expect(b.minY, `${label}: clears y=288`).toBeGreaterThan(288);
            expect(b.maxY, `${label}: clears y=384`).toBeLessThan(384);
          }
        }
      }
    }

    for (const yLine of [271.0, 271.5, 368.5] as const) {
      for (const reverse of [false, true] as const) {
        for (const t of [0, 0.5, 0.78] as const) {
          for (const opts of [optsNorm, optsStim] as const) {
            const eff = makeStraightMetalEffect({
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
            });
            const rec = createMetalCorridorRecorder(false);
            drawElementProjectile(rec.ctx, eff, opts);
            const label = `horiz ally y=${yLine} rev=${reverse} t=${t} stim=${opts.reducedStimulus}`;
            assertCleanMetal(rec, label);
            const allySamples = rec.samples.filter((sp) => sp.x - sp.pad <= 320);
            expect(allySamples.length, `${label}: must sample ally corridor x<=320`).toBeGreaterThan(0);
            const b = paintedBounds(rec, (sp) => sp.x - sp.pad <= 320);
            expect(b.minY, `${label}: minY=${b.minY.toFixed(2)} clears y=270`).toBeGreaterThan(270);
            expect(b.maxY, `${label}: maxY=${b.maxY.toFixed(2)} clears y=370`).toBeLessThan(370);
          }
        }
      }
    }

    // 3. Vertical dx === 0 shots inside x >= 886 (downward & upward, including tight top/bottom endpoints)
    const verticalCases = [
      { label: 'vert_down_291.5->334', sy: 291.5, dy: 334 },
      { label: 'vert_up_334->291.5', sy: 334, dy: 291.5 },
      { label: 'vert_down_334->381.5', sy: 334, dy: 381.5 },
      { label: 'vert_up_381.5->334', sy: 381.5, dy: 334 },
    ] as const;

    for (const vc of verticalCases) {
      for (const t of [0, 0.5, 0.78] as const) {
        const eff = makeStraightMetalEffect({
          ageMs: durationMs * t,
          durationMs,
          sourceX: 966,
          sourceY: vc.sy,
          x: 966,
          y: vc.dy,
          isBackRow: true,
          scale: 3.0,
          skillTier: 'ultimate',
          isHeavy: true,
          isDetonate: true,
        });
        const rec = createMetalCorridorRecorder(false);
        expect(() => drawElementProjectile(rec.ctx, eff, optsNorm), `${vc.label} t=${t}`).not.toThrow();
        assertCleanMetal(rec, `${vc.label} t=${t}`);
        expect(rec.samples.length).toBeGreaterThan(0);
        const b = paintedBounds(rec);
        expect(b.minY, `${vc.label} t=${t}: minY=${b.minY.toFixed(2)} clears y=288`).toBeGreaterThan(288);
        expect(b.maxY, `${vc.label} t=${t}: maxY=${b.maxY.toFixed(2)} clears y=384`).toBeLessThan(384);
      }
    }

    // 3b. [P2-1] Ally corridor dx === 0 anti-collapse lock (ink.lineWidth >= 1.5 & bold salvoSpanY) + tight vertical endpoints
    for (const vc of [
      { label: 'ally_vert_down_300->340', sy: 300, dy: 340 },
      { label: 'ally_vert_up_340->300', sy: 340, dy: 300 },
    ] as const) {
      for (const t of [0.05, 0.5, 0.78] as const) {
        for (const opts of [optsNorm, optsStim] as const) {
          const eff = makeStraightMetalEffect({
            ageMs: durationMs * t,
            durationMs,
            sourceX: 256,
            sourceY: vc.sy,
            x: 256,
            y: vc.dy,
            isBackRow: true,
            scale: 0.96,
            skillTier: 'ultimate',
            isHeavy: true,
            isDetonate: true,
          });
          const rec = createMetalCorridorRecorder(false);
          expect(() => drawElementProjectile(rec.ctx, eff, opts), `${vc.label} t=${t}`).not.toThrow();
          const label = `${vc.label} t=${t} stim=${opts.reducedStimulus}`;
          assertCleanMetal(rec, label);
          const allySamples = rec.samples.filter((sp) => sp.x - sp.pad <= 320);
          expect(allySamples.length, `${label}: samples ally corridor`).toBeGreaterThan(0);
          const b = paintedBounds(rec, (sp) => sp.x - sp.pad <= 320);
          expect(b.minY, `${label}: minY=${b.minY.toFixed(2)} clears y=270`).toBeGreaterThan(270);
          expect(b.maxY, `${label}: maxY=${b.maxY.toFixed(2)} clears y=370`).toBeLessThan(370);
          const salvoSpanY = b.maxY - b.minY;
          expect(salvoSpanY, `${label}: ally dx===0 salvoSpanY must not collapse`).toBeGreaterThan(14);
          const inkStrokes = rec.strokes.filter((st) => isHexStyle(st.style, PALETTE.inkDeep));
          expect(inkStrokes.length, `${label}: preserves 3 inkDeep outlines`).toBe(3);
          for (const ink of inkStrokes) {
            expect(ink.lineWidth, `${label}: ally dx===0 ink.lineWidth >= 1.5`).toBeGreaterThanOrEqual(1.5);
          }
        }
      }
    }

    for (const vc of [
      { label: 'ally_vert_tight_down_271.5->318', sy: 271.5, dy: 318 },
      { label: 'ally_vert_tight_up_318->271.5', sy: 318, dy: 271.5 },
      { label: 'ally_vert_tight_down_318->368.5', sy: 318, dy: 368.5 },
      { label: 'ally_vert_tight_up_368.5->318', sy: 368.5, dy: 318 },
    ] as const) {
      for (const t of [0, 0.5, 0.78] as const) {
        const eff = makeStraightMetalEffect({
          ageMs: durationMs * t,
          durationMs,
          sourceX: 256,
          sourceY: vc.sy,
          x: 256,
          y: vc.dy,
          isBackRow: true,
          scale: 3.0,
          skillTier: 'ultimate',
          isHeavy: true,
          isDetonate: true,
        });
        const rec = createMetalCorridorRecorder(false);
        expect(() => drawElementProjectile(rec.ctx, eff, optsNorm), `${vc.label} t=${t}`).not.toThrow();
        assertCleanMetal(rec, `${vc.label} t=${t}`);
        const allySamples = rec.samples.filter((sp) => sp.x - sp.pad <= 320);
        expect(allySamples.length, `${vc.label} t=${t}: samples ally corridor`).toBeGreaterThan(0);
        const b = paintedBounds(rec, (sp) => sp.x - sp.pad <= 320);
        expect(b.minY, `${vc.label} t=${t}: minY=${b.minY.toFixed(2)} clears y=270`).toBeGreaterThan(270);
        expect(b.maxY, `${vc.label} t=${t}: maxY=${b.maxY.toFixed(2)} clears y=370`).toBeLessThan(370);
      }
    }

    // 4. Degenerate / non-finite / scale <= 0 guards -> 0 paints, no throw
    const zeroPaintCases: ReadonlyArray<{ readonly label: string; readonly overrides: Partial<ElementalEffectView> }> = [
      { label: 'zero_dist', overrides: { sourceX: 966, sourceY: 334, x: 966, y: 334 } },
      { label: 'NaN_sourceX', overrides: { sourceX: Number.NaN } },
      { label: 'Inf_x', overrides: { x: Number.POSITIVE_INFINITY } },
      { label: 'scale_zero', overrides: { scale: 0 } },
      { label: 'scale_neg', overrides: { scale: -1 } },
    ];
    for (const zc of zeroPaintCases) {
      const rec = createMetalCorridorRecorder(false);
      expect(() => drawElementProjectile(rec.ctx, makeStraightMetalEffect(zc.overrides), optsNorm)).not.toThrow();
      assertCleanMetal(rec, zc.label);
      expect(rec.paints.length, `${zc.label}: 0 paints`).toBe(0);
    }
  });

  it('[P1-1] strictly preserves light < heavy < ultimate lineWidth hierarchy (ink outline, metallic bevel, ivory core) when corridorTrueHeadroom < 4 (including [P2-1] sub-pixel narrow headroom) while clearing (288, 384)', () => {
    const durationMs = 200;
    for (const yLine of [291.0, 290.5, 290.0, 289.0, 288.5, 288.2, 288.03] as const) {
      for (const t of [0.0, 0.5, 0.78] as const) {
        for (const opts of [optsNorm, optsStim] as const) {
          const inkByTier: Record<SkillVisualTier, number> = { light: 0, heavy: 0, ultimate: 0 };
          const bevelByTier: Record<SkillVisualTier, number> = { light: 0, heavy: 0, ultimate: 0 };
          const ivoryByTier: Record<SkillVisualTier, number> = { light: 0, heavy: 0, ultimate: 0 };

          for (const skillTier of TIERS) {
            const eff = makeStraightMetalEffect({
              ageMs: durationMs * t,
              durationMs,
              sourceX: 886,
              sourceY: yLine,
              x: 1156,
              y: yLine,
              isBackRow: true,
              scale: 0.96,
              skillTier,
              isHeavy: skillTier !== 'light',
              isDetonate: skillTier === 'ultimate',
            });
            const rec = createMetalCorridorRecorder(false);
            drawElementProjectile(rec.ctx, eff, opts);
            const label = `P1-1 y=${yLine} t=${t} stim=${opts.reducedStimulus} tier=${skillTier}`;
            assertCleanMetal(rec, label);

            const corridorSamples = rec.samples.filter(
              (sp) => sp.x + sp.pad >= 890 && sp.x - sp.pad <= 1280,
            );
            expect(corridorSamples.length, `${label}: samples corridor`).toBeGreaterThan(0);
            const b = paintedBounds(rec, (sp) => sp.x + sp.pad >= 890 && sp.x - sp.pad <= 1280);
            expect(b.minY, `${label}: minY=${b.minY.toFixed(3)} clears y=288`).toBeGreaterThan(288);
            expect(b.maxY, `${label}: maxY=${b.maxY.toFixed(3)} clears y=384`).toBeLessThan(384);

            const inkStrokes = rec.strokes.filter((st) => isHexStyle(st.style, PALETTE.inkDeep));
            const bevelStrokes = rec.strokes.filter(
              (st) => isHexStyle(st.style, PALETTE.textPrimary) || isHexStyle(st.style, PALETTE.amberBright),
            );
            const ivoryStrokes = rec.strokes.filter((st) => isHexStyle(st.style, WARM_IVORY_GLOW));
            const expectedLances = skillTier === 'ultimate' ? 3 : 2;
            expect(inkStrokes.length, `${label}: ink outline count`).toBe(expectedLances);
            expect(bevelStrokes.length, `${label}: bevel ridge count`).toBe(expectedLances);
            if (!opts.reducedStimulus) {
              expect(ivoryStrokes.length, `${label}: ivory core count`).toBe(expectedLances);
              const firstIvory = ivoryStrokes[0];
              expect(firstIvory, `${label}: ivory stroke present`).toBeDefined();
              if (firstIvory) ivoryByTier[skillTier] = firstIvory.lineWidth;
            } else {
              expect(ivoryStrokes.length, `${label}: 0 ivory in reducedStimulus`).toBe(0);
            }

            const firstInk = inkStrokes[0];
            const firstBevel = bevelStrokes[0];
            expect(firstInk, `${label}: ink stroke present`).toBeDefined();
            expect(firstBevel, `${label}: bevel stroke present`).toBeDefined();
            if (firstInk) inkByTier[skillTier] = firstInk.lineWidth;
            if (firstBevel) bevelByTier[skillTier] = firstBevel.lineWidth;
          }

          const tag = `P1-1 y=${yLine} t=${t} stim=${opts.reducedStimulus}`;
          expect(
            inkByTier.light,
            `${tag}: ink light(${inkByTier.light.toFixed(4)}) < heavy(${inkByTier.heavy.toFixed(4)})`,
          ).toBeLessThan(inkByTier.heavy);
          expect(
            inkByTier.heavy,
            `${tag}: ink heavy(${inkByTier.heavy.toFixed(4)}) < ult(${inkByTier.ultimate.toFixed(4)})`,
          ).toBeLessThan(inkByTier.ultimate);

          expect(
            bevelByTier.light,
            `${tag}: bevel light(${bevelByTier.light.toFixed(4)}) < heavy(${bevelByTier.heavy.toFixed(4)})`,
          ).toBeLessThan(bevelByTier.heavy);
          expect(
            bevelByTier.heavy,
            `${tag}: bevel heavy(${bevelByTier.heavy.toFixed(4)}) < ult(${bevelByTier.ultimate.toFixed(4)})`,
          ).toBeLessThan(bevelByTier.ultimate);

          if (!opts.reducedStimulus) {
            expect(
              ivoryByTier.light,
              `${tag}: ivory light(${ivoryByTier.light.toFixed(4)}) < heavy(${ivoryByTier.heavy.toFixed(4)})`,
            ).toBeLessThan(ivoryByTier.heavy);
            expect(
              ivoryByTier.heavy,
              `${tag}: ivory heavy(${ivoryByTier.heavy.toFixed(4)}) < ult(${ivoryByTier.ultimate.toFixed(4)})`,
            ).toBeLessThan(ivoryByTier.ultimate);
          }
        }
      }
    }
  });

  it('[v3 P1-1] eliminates residual 0.02/0.01/0.0005 hard-floor intrusions on near-vertical ally/foe boundary crossings, 83deg tight oblique, and 0.03px horizontal sliver', () => {
    const durationMs = 200;

    // [P1-1] v3 hard-floor regression suite: near-vertical ally/foe crossings, 83deg tight oblique, and 0.03px horizontal sliver
    const v3HardFloorCases = [
      {
        label: 'v3_P1_1_ally_near_vert_(319.7,318)->(320.3,228)',
        sx: 319.7,
        sy: 318,
        dx: 320.3,
        dy: 228,
        t: 0.05,
        scale: 0.96,
        corridor: 'ally320' as const,
      },
      {
        label: 'v3_P1_1_ally_ultra_vert_(319.97,318)->(320.03,265)',
        sx: 319.97,
        sy: 318,
        dx: 320.03,
        dy: 265,
        t: 0.78,
        scale: 0.96,
        corridor: 'ally320' as const,
      },
      {
        label: 'v3_P1_1_foe_near_vert_890_(890.3,334)->(889.7,250)_t005',
        sx: 890.3,
        sy: 334,
        dx: 889.7,
        dy: 250,
        t: 0.05,
        scale: 0.96,
        corridor: 'foe890' as const,
      },
      {
        label: 'v3_P1_1_foe_near_vert_890_(890.3,334)->(889.7,250)_t078',
        sx: 890.3,
        sy: 334,
        dx: 889.7,
        dy: 250,
        t: 0.78,
        scale: 0.96,
        corridor: 'foe890' as const,
      },
      {
        label: 'v3_P1_1_ally_83deg_(322,254.2)->(318,286.2)_t050',
        sx: 322,
        sy: 254.2,
        dx: 318,
        dy: 286.2,
        t: 0.5,
        scale: 0.96,
        corridor: 'ally320' as const,
      },
      {
        label: 'v3_P1_1_ally_83deg_(322,254.2)->(318,286.2)_t078',
        sx: 322,
        sy: 254.2,
        dx: 318,
        dy: 286.2,
        t: 0.78,
        scale: 0.96,
        corridor: 'ally320' as const,
      },
      {
        label: 'v3_P1_1_foe_horiz_0.03_(886,288.03)->(1156,288.03)_t0',
        sx: 886,
        sy: 288.03,
        dx: 1156,
        dy: 288.03,
        t: 0,
        scale: 0.96,
        corridor: 'foe890' as const,
      },
    ] as const;

    for (const c of v3HardFloorCases) {
      for (const opts of [optsNorm, optsStim] as const) {
        const eff = makeStraightMetalEffect({
          ageMs: durationMs * c.t,
          durationMs,
          sourceX: c.sx,
          sourceY: c.sy,
          x: c.dx,
          y: c.dy,
          isBackRow: false,
          scale: c.scale,
          skillTier: 'ultimate',
          isHeavy: true,
          isDetonate: true,
        });
        const rec = createMetalCorridorRecorder(false);
        drawElementProjectile(rec.ctx, eff, opts);
        const label = `${c.label} stim=${opts.reducedStimulus}`;
        assertCleanMetal(rec, label);
        if (c.corridor === 'ally320') {
          const allySamples = rec.samples.filter((sp) => sp.x - sp.pad <= 320);
          expect(allySamples.length, `${label}: must sample ally corridor x<=320`).toBeGreaterThan(0);
          const b = paintedBounds(rec, (sp) => sp.x - sp.pad <= 320);
          expect(b.minY, `${label}: minY=${b.minY.toFixed(4)} must clear y=270`).toBeGreaterThan(270);
          expect(b.maxY, `${label}: maxY=${b.maxY.toFixed(4)} must clear y=370`).toBeLessThan(370);
        } else {
          const foeSamples = rec.samples.filter((sp) => sp.x + sp.pad >= 890);
          expect(foeSamples.length, `${label}: must sample foe corridor x>=890`).toBeGreaterThan(0);
          const b = paintedBounds(rec, (sp) => sp.x + sp.pad >= 890);
          expect(b.minY, `${label}: minY=${b.minY.toFixed(4)} must clear y=288`).toBeGreaterThan(288);
          expect(b.maxY, `${label}: maxY=${b.maxY.toFixed(4)} must clear y=384`).toBeLessThan(384);
        }
      }
    }
  });

  it('[P1-2] guards near-vertical boundary-crossing trajectories (0 < |dx| <= 1) on both foe (x >= 886/890) and ally (x <= 320) corridors (forward, reverse, sub-1e-6, non-vacuous)', () => {
    const durationMs = 200;

    // [P1-2] + [P2-1] Enemy near-vertical crossing x=886 (forward & reverse) — MUST sample x+pad>=886 (no silent vacuous pass)
    for (const dir of [
      { label: 'fwd_(886.4,334)->(885.5,291.5)', sx: 886.4, sy: 334, dx: 885.5, dy: 291.5 },
      { label: 'rev_(885.5,291.5)->(886.4,334)', sx: 885.5, sy: 291.5, dx: 886.4, dy: 334 },
    ] as const) {
      for (const isBackRow of [false, true] as const) {
        for (const opts of [optsNorm, optsStim] as const) {
          const eff = makeStraightMetalEffect({
            ageMs: durationMs * 0.78,
            durationMs,
            sourceX: dir.sx,
            sourceY: dir.sy,
            x: dir.dx,
            y: dir.dy,
            isBackRow,
            scale: 0.96,
            skillTier: 'ultimate',
            isHeavy: true,
            isDetonate: true,
          });
          const rec = createMetalCorridorRecorder(false);
          drawElementProjectile(rec.ctx, eff, opts);
          const label = `P1-2 foe near-vert ${dir.label} isBackRow=${isBackRow} stim=${opts.reducedStimulus}`;
          assertCleanMetal(rec, label);
          expect(rec.paints.length, `${label}: paints non-empty`).toBeGreaterThan(0);

          const samples886 = rec.samples.filter((sp) => sp.x + sp.pad >= 886);
          expect(samples886.length, `${label}: must sample corridor x+pad>=886`).toBeGreaterThan(0);
          const b886 = paintedBounds(rec, (sp) => sp.x + sp.pad >= 886);
          expect(b886.minY, `${label}: x>=886 minY=${b886.minY.toFixed(3)} clears y=288`).toBeGreaterThan(288);
          expect(b886.maxY, `${label}: x>=886 maxY=${b886.maxY.toFixed(3)} clears y=384`).toBeLessThan(384);

          const foeSamples = rec.samples.filter((sp) => sp.x + sp.pad >= 890);
          if (foeSamples.length > 0) {
            const b = paintedBounds(rec, (sp) => sp.x + sp.pad >= 890);
            expect(b.minY, `${label}: x>=890 minY=${b.minY.toFixed(3)} clears y=288`).toBeGreaterThan(288);
            expect(b.maxY, `${label}: x>=890 maxY=${b.maxY.toFixed(3)} clears y=384`).toBeLessThan(384);
          }
        }
      }
    }

    // [P2-1] Ally near-vertical crossing x=320 (forward & reverse)
    for (const dir of [
      { label: 'fwd_(319.6,318)->(320.5,271.5)', sx: 319.6, sy: 318, dx: 320.5, dy: 271.5 },
      { label: 'rev_(320.5,271.5)->(319.6,318)', sx: 320.5, sy: 271.5, dx: 319.6, dy: 318 },
    ] as const) {
      for (const isBackRow of [false, true] as const) {
        for (const opts of [optsNorm, optsStim] as const) {
          const eff = makeStraightMetalEffect({
            ageMs: durationMs * 0.78,
            durationMs,
            sourceX: dir.sx,
            sourceY: dir.sy,
            x: dir.dx,
            y: dir.dy,
            isBackRow,
            scale: 0.96,
            skillTier: 'ultimate',
            isHeavy: true,
            isDetonate: true,
          });
          const rec = createMetalCorridorRecorder(false);
          drawElementProjectile(rec.ctx, eff, opts);
          const label = `P1-2 ally near-vert ${dir.label} isBackRow=${isBackRow} stim=${opts.reducedStimulus}`;
          assertCleanMetal(rec, label);
          expect(rec.paints.length, `${label}: paints non-empty`).toBeGreaterThan(0);
          const allySamples = rec.samples.filter((sp) => sp.x - sp.pad <= 320);
          expect(allySamples.length, `${label}: samples ally corridor x<=320`).toBeGreaterThan(0);
          const b = paintedBounds(rec, (sp) => sp.x - sp.pad <= 320);
          expect(b.minY, `${label}: minY=${b.minY.toFixed(3)} clears y=270`).toBeGreaterThan(270);
          expect(b.maxY, `${label}: maxY=${b.maxY.toFixed(3)} clears y=370`).toBeLessThan(370);
        }
      }
    }

    // [P1-2] + [P2-1] Sub-1e-6 |dx| boundary crossings (forward & reverse) with mandatory non-empty sampling
    const subEpsCases = [
      { label: 'foe_sub_eps_886_fwd', sx: 886 + 4e-8, sy: 334, dx: 886 - 4e-8, dy: 291.5, isFoe: true },
      { label: 'foe_sub_eps_886_rev', sx: 886 - 4e-8, sy: 291.5, dx: 886 + 4e-8, dy: 334, isFoe: true },
      { label: 'ally_sub_eps_320_fwd', sx: 320 - 4e-8, sy: 318, dx: 320 + 4e-8, dy: 271.5, isFoe: false },
      { label: 'ally_sub_eps_320_rev', sx: 320 + 4e-8, sy: 271.5, dx: 320 - 4e-8, dy: 318, isFoe: false },
    ] as const;
    for (const sc of subEpsCases) {
      const eff = makeStraightMetalEffect({
        ageMs: durationMs * 0.78,
        durationMs,
        sourceX: sc.sx,
        sourceY: sc.sy,
        x: sc.dx,
        y: sc.dy,
        isBackRow: false,
        scale: 0.96,
        skillTier: 'ultimate',
        isHeavy: true,
        isDetonate: true,
      });
      const rec = createMetalCorridorRecorder(false);
      drawElementProjectile(rec.ctx, eff, optsNorm);
      assertCleanMetal(rec, `P1-2 ${sc.label}`);
      if (sc.isFoe) {
        const samples886 = rec.samples.filter((sp) => sp.x + sp.pad >= 886);
        expect(samples886.length, `P1-2 ${sc.label}: must sample corridor x+pad>=886`).toBeGreaterThan(0);
        const b886 = paintedBounds(rec, (sp) => sp.x + sp.pad >= 886);
        expect(b886.minY, `P1-2 ${sc.label}: x>=886 clears y=288`).toBeGreaterThan(288);
        expect(b886.maxY, `P1-2 ${sc.label}: x>=886 clears y=384`).toBeLessThan(384);

        const foeSamples = rec.samples.filter((sp) => sp.x + sp.pad >= 890);
        if (foeSamples.length > 0) {
          const b = paintedBounds(rec, (sp) => sp.x + sp.pad >= 890);
          expect(b.minY, `P1-2 ${sc.label}: x>=890 clears y=288`).toBeGreaterThan(288);
          expect(b.maxY, `P1-2 ${sc.label}: x>=890 clears y=384`).toBeLessThan(384);
        }
      } else {
        const allySamples = rec.samples.filter((sp) => sp.x - sp.pad <= 320);
        expect(allySamples.length, `P1-2 ${sc.label}: samples ally corridor`).toBeGreaterThan(0);
        const b = paintedBounds(rec, (sp) => sp.x - sp.pad <= 320);
        expect(b.minY, `P1-2 ${sc.label}: clears y=270`).toBeGreaterThan(270);
        expect(b.maxY, `P1-2 ${sc.label}: clears y=370`).toBeLessThan(370);
      }
    }

  });

  it('[v3 P2-2 + P2-1] enforces ally symmetric 4px corridor buffer (x <= 324) and simultaneous dual-corridor clearance', () => {
    const durationMs = 200;

    // [P2-2] Ally symmetric 4px buffer (x <= 324): (320.5, 271) <-> (430, 271) must not bleed out of bounds into x <= 320
    for (const bufCase of [
      { label: 'ally_buf4_(320.5,271)->(430,271)', sx: 320.5, sy: 271, dx: 430, dy: 271, tSamples: [0, 0.05] as const, mustSampleStim: false },
      { label: 'ally_buf4_rev_(430,271)->(320.5,271)', sx: 430, sy: 271, dx: 320.5, dy: 271, tSamples: [0.78] as const, mustSampleStim: false },
      { label: 'ally_buf4_rev_short_(335,271)->(320.5,271)', sx: 335, sy: 271, dx: 320.5, dy: 271, tSamples: [0.5, 0.78] as const, mustSampleStim: true },
      { label: 'ally_buf4_tight_(320.1,271)->(430,271)', sx: 320.1, sy: 271, dx: 430, dy: 271, tSamples: [0] as const, mustSampleStim: false },
    ] as const) {
      for (const t of bufCase.tSamples) {
        for (const opts of [optsNorm, optsStim] as const) {
          const eff = makeStraightMetalEffect({
            ageMs: durationMs * t,
            durationMs,
            sourceX: bufCase.sx,
            sourceY: bufCase.sy,
            x: bufCase.dx,
            y: bufCase.dy,
            isBackRow: false,
            scale: 0.96,
            skillTier: 'ultimate',
            isHeavy: true,
            isDetonate: true,
          });
          const rec = createMetalCorridorRecorder(false);
          drawElementProjectile(rec.ctx, eff, opts);
          const label = `P2-2 ${bufCase.label} t=${t} stim=${opts.reducedStimulus}`;
          assertCleanMetal(rec, label);
          const bufSamples324 = rec.samples.filter((sp) => sp.x - sp.pad <= 324);
          if (!opts.reducedStimulus || bufCase.mustSampleStim) {
            expect(bufSamples324.length, `${label}: must sample ally 4px buffer x<=324`).toBeGreaterThan(0);
          }
          if (bufSamples324.length > 0) {
            const b324 = paintedBounds(rec, (sp) => sp.x - sp.pad <= 324);
            expect(b324.minY, `${label}: x<=324 minY=${b324.minY.toFixed(3)} clears y=270`).toBeGreaterThan(270);
            expect(b324.maxY, `${label}: x<=324 maxY=${b324.maxY.toFixed(3)} clears y=370`).toBeLessThan(370);
          }
          const bleed320 = rec.samples.filter((sp) => sp.x - sp.pad <= 320);
          if (bleed320.length > 0) {
            const b320 = paintedBounds(rec, (sp) => sp.x - sp.pad <= 320);
            expect(b320.minY, `${label}: x<=320 bleed minY=${b320.minY.toFixed(3)} clears y=270`).toBeGreaterThan(270);
            expect(b320.maxY, `${label}: x<=320 bleed maxY=${b320.maxY.toFixed(3)} clears y=370`).toBeLessThan(370);
          }
        }
      }
    }

    // [P2-1] Dual-corridor simultaneous clearance (ally x<=320 AND foe x>=890 verified on the same shot)
    const dualCorridorCases = [
      { label: 'dual_(256,272)->(1156,334)', sx: 256, sy: 272, dx: 1156, dy: 334 },
      { label: 'dual_(256,318)->(1156,290)', sx: 256, sy: 318, dx: 1156, dy: 290 },
      { label: 'dual_rev_(1156,334)->(256,272)', sx: 1156, sy: 334, dx: 256, dy: 272 },
      { label: 'dual_rev_(1156,290)->(256,318)', sx: 1156, sy: 290, dx: 256, dy: 318 },
    ] as const;
    for (const dc of dualCorridorCases) {
      let bothCorridorsChecked = 0;
      for (const t of [0.05, 0.42, 0.5, 0.78] as const) {
        for (const opts of [optsNorm, optsStim] as const) {
          const eff = makeStraightMetalEffect({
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
          });
          const rec = createMetalCorridorRecorder(false);
          drawElementProjectile(rec.ctx, eff, opts);
          const label = `P2-1 ${dc.label} t=${t} stim=${opts.reducedStimulus}`;
          assertCleanMetal(rec, label);
          const allySamples = rec.samples.filter((sp) => sp.x - sp.pad <= 320);
          const foeSamples = rec.samples.filter((sp) => sp.x + sp.pad >= 890);
          if (allySamples.length > 0 && foeSamples.length > 0) {
            bothCorridorsChecked += 1;
          }
          if (allySamples.length > 0) {
            const ba = paintedBounds(rec, (sp) => sp.x - sp.pad <= 320);
            expect(ba.minY, `${label}: ally minY=${ba.minY.toFixed(3)} clears y=270`).toBeGreaterThan(270);
            expect(ba.maxY, `${label}: ally maxY=${ba.maxY.toFixed(3)} clears y=370`).toBeLessThan(370);
          }
          if (foeSamples.length > 0) {
            const bf = paintedBounds(rec, (sp) => sp.x + sp.pad >= 890);
            expect(bf.minY, `${label}: foe minY=${bf.minY.toFixed(3)} clears y=288`).toBeGreaterThan(288);
            expect(bf.maxY, `${label}: foe maxY=${bf.maxY.toFixed(3)} clears y=384`).toBeLessThan(384);
          }
        }
      }
      expect(bothCorridorsChecked, `P2-1 ${dc.label}: must verify both corridors simultaneously`).toBeGreaterThan(0);
    }
  });

  it('[P1-3] keeps steep oblique boundary-crossing trajectories strictly inside foe (288, 384) and ally (270, 370) corridors across t = 0.0 / 0.05 / 0.50 / 0.78', () => {
    const durationMs = 200;
    const steepT = [0.0, 0.05, 0.5, 0.78] as const;
    let foeCheckedCases = 0;
    let allyCheckedCases = 0;

    // Foe upper & lower oblique crossings (forward, reverse, and ultra-steep 80deg)
    const foeSteepCases = [
      { label: 'foe_upper_(846,250)->(906,350)', sx: 846, sy: 250, dx: 906, dy: 350, mustSampleAllT: true },
      { label: 'foe_upper_rev_(906,350)->(846,250)', sx: 906, sy: 350, dx: 846, dy: 250, mustSampleAllT: false },
      { label: 'foe_lower_(846,422)->(906,322)', sx: 846, sy: 422, dx: 906, dy: 322, mustSampleAllT: true },
      { label: 'foe_lower_rev_(906,322)->(846,422)', sx: 906, sy: 322, dx: 846, dy: 422, mustSampleAllT: false },
      { label: 'foe_80deg_(876,210)->(896,370)', sx: 876, sy: 210, dx: 896, dy: 370, mustSampleAllT: false },
    ] as const;

    for (const sc of foeSteepCases) {
      let caseChecked = 0;
      for (const t of steepT) {
        for (const opts of [optsNorm, optsStim] as const) {
          const eff = makeStraightMetalEffect({
            ageMs: durationMs * t,
            durationMs,
            sourceX: sc.sx,
            sourceY: sc.sy,
            x: sc.dx,
            y: sc.dy,
            isBackRow: true,
            scale: 3.0,
            skillTier: 'ultimate',
            isHeavy: true,
            isDetonate: true,
          });
          const rec = createMetalCorridorRecorder(false);
          drawElementProjectile(rec.ctx, eff, opts);
          const label = `P1-3 ${sc.label} t=${t} stim=${opts.reducedStimulus}`;
          assertCleanMetal(rec, label);
          const foeSamples = rec.samples.filter(
            (sp) => sp.x + sp.pad >= 890 && sp.x - sp.pad <= 1280,
          );
          if (sc.mustSampleAllT) {
            expect(foeSamples.length, `${label}: must sample foe corridor x>=890`).toBeGreaterThan(0);
          }
          if (foeSamples.length > 0) {
            caseChecked += 1;
            foeCheckedCases += 1;
            const b = paintedBounds(rec, (sp) => sp.x + sp.pad >= 890 && sp.x - sp.pad <= 1280);
            expect(b.minY, `${label}: minY=${b.minY.toFixed(2)} clears y=288`).toBeGreaterThan(288);
            expect(b.maxY, `${label}: maxY=${b.maxY.toFixed(2)} clears y=384`).toBeLessThan(384);
          }
        }
      }
      expect(caseChecked, `P1-3 ${sc.label}: must execute non-empty foe corridor checks`).toBeGreaterThan(0);
    }
    expect(foeCheckedCases, 'P1-3: foeCheckedCases > 0').toBeGreaterThan(0);

    // Ally upper & lower oblique crossings (forward, reverse, and ultra-steep 80deg)
    const allySteepCases = [
      { label: 'ally_upper_(360,232)->(300,332)', sx: 360, sy: 232, dx: 300, dy: 332, mustSampleAllT: true },
      { label: 'ally_upper_rev_(300,332)->(360,232)', sx: 300, sy: 332, dx: 360, dy: 232, mustSampleAllT: false },
      { label: 'ally_lower_(360,408)->(300,308)', sx: 360, sy: 408, dx: 300, dy: 308, mustSampleAllT: true },
      { label: 'ally_lower_rev_(300,308)->(360,408)', sx: 300, sy: 308, dx: 360, dy: 408, mustSampleAllT: false },
      { label: 'ally_80deg_(330,192)->(310,352)', sx: 330, sy: 192, dx: 310, dy: 352, mustSampleAllT: false },
    ] as const;

    for (const sc of allySteepCases) {
      let caseChecked = 0;
      for (const t of steepT) {
        for (const opts of [optsNorm, optsStim] as const) {
          const eff = makeStraightMetalEffect({
            ageMs: durationMs * t,
            durationMs,
            sourceX: sc.sx,
            sourceY: sc.sy,
            x: sc.dx,
            y: sc.dy,
            isBackRow: true,
            scale: 3.0,
            skillTier: 'ultimate',
            isHeavy: true,
            isDetonate: true,
          });
          const rec = createMetalCorridorRecorder(false);
          drawElementProjectile(rec.ctx, eff, opts);
          const label = `P1-3 ${sc.label} t=${t} stim=${opts.reducedStimulus}`;
          assertCleanMetal(rec, label);
          const allySamples = rec.samples.filter((sp) => sp.x - sp.pad <= 320);
          if (sc.mustSampleAllT) {
            expect(allySamples.length, `${label}: must sample ally corridor x<=320`).toBeGreaterThan(0);
          }
          if (allySamples.length > 0) {
            caseChecked += 1;
            allyCheckedCases += 1;
            const b = paintedBounds(rec, (sp) => sp.x - sp.pad <= 320);
            expect(b.minY, `${label}: minY=${b.minY.toFixed(2)} clears y=270`).toBeGreaterThan(270);
            expect(b.maxY, `${label}: maxY=${b.maxY.toFixed(2)} clears y=370`).toBeLessThan(370);
          }
        }
      }
      expect(caseChecked, `P1-3 ${sc.label}: must execute non-empty ally corridor checks`).toBeGreaterThan(0);
    }
    expect(allyCheckedCases, 'P1-3: allyCheckedCases > 0').toBeGreaterThan(0);
  });

  it('preserves locked accessibility parity (1:1 steady === live, 0 #FFF6DF in calm/suppressed, comfortFills === fullFills, frozen reducedStimulus geom, 0 Map.set churn) & BattleVfxDirector end-to-end straight Metal clearance', () => {
    const parityCases = [
      {
        label: 'allyFront->foeBack1_ult',
        eff: makeStraightMetalEffect({
          sourceX: BATTLE_STAGE_SLOTS.allyFront.x,
          sourceY: BATTLE_STAGE_SLOTS.allyFront.y,
          x: BATTLE_STAGE_SLOTS.foeBackSlots[1].x,
          y: BATTLE_STAGE_SLOTS.foeBackSlots[1].y,
          isBackRow: true,
          scale: 0.9472,
          skillTier: 'ultimate',
          isHeavy: true,
          isDetonate: true,
        }),
      },
      {
        label: 'allyBack0->foeBack1_ult',
        eff: makeStraightMetalEffect({
          sourceX: BATTLE_STAGE_SLOTS.allyBackSlots[0].x,
          sourceY: BATTLE_STAGE_SLOTS.allyBackSlots[0].y,
          x: BATTLE_STAGE_SLOTS.foeBackSlots[1].x,
          y: BATTLE_STAGE_SLOTS.foeBackSlots[1].y,
          isBackRow: true,
          scale: 0.96,
          skillTier: 'ultimate',
          isHeavy: true,
          isDetonate: true,
        }),
      },
      {
        label: 'foeBack1->allyFront_heavy',
        eff: makeStraightMetalEffect({
          sourceX: BATTLE_STAGE_SLOTS.foeBackSlots[1].x,
          sourceY: BATTLE_STAGE_SLOTS.foeBackSlots[1].y,
          x: BATTLE_STAGE_SLOTS.allyFront.x,
          y: BATTLE_STAGE_SLOTS.allyFront.y,
          isBackRow: false,
          scale: 1.0,
          skillTier: 'heavy',
          isHeavy: true,
          isDetonate: false,
        }),
      },
    ] as const;

    for (const c of parityCases) {
      const fullRec = createMetalCorridorRecorder(false);
      const steadyRec = createMetalCorridorRecorder(false);
      const liveRec = createMetalCorridorRecorder(false);
      const lateStimRec = createMetalCorridorRecorder(false);
      const govRec = createMetalCorridorRecorder(false);
      const rmRec = createMetalCorridorRecorder(false);

      drawElementProjectile(
        fullRec.ctx,
        { ...c.eff, ageMs: c.eff.durationMs * 0.2, suppressCoreFlare: false },
        optsNorm,
      );
      drawElementProjectile(
        steadyRec.ctx,
        { ...c.eff, ageMs: c.eff.durationMs * 0.2, suppressCoreFlare: false },
        optsStim,
      );
      drawElementProjectile(
        liveRec.ctx,
        { ...c.eff, ageMs: c.eff.durationMs * 0.2, suppressCoreFlare: true },
        optsStim,
      );
      drawElementProjectile(
        lateStimRec.ctx,
        { ...c.eff, ageMs: c.eff.durationMs * 0.7, suppressCoreFlare: false },
        optsStim,
      );
      drawElementProjectile(
        govRec.ctx,
        { ...c.eff, ageMs: c.eff.durationMs * 0.2, suppressCoreFlare: true },
        optsNorm,
      );
      drawElementProjectile(
        rmRec.ctx,
        { ...c.eff, ageMs: c.eff.durationMs * 0.2, suppressCoreFlare: false },
        optsRm,
      );

      for (const [tag, rec] of [
        ['full', fullRec],
        ['steady', steadyRec],
        ['live', liveRec],
        ['gov', govRec],
        ['rm', rmRec],
      ] as const) {
        assertCleanMetal(rec, `${c.label}/${tag}`);
        const backSamples = rec.samples.filter((sp) => sp.x + sp.pad >= 890);
        expect(backSamples.length, `${c.label}/${tag}: must sample corridor x>=890`).toBeGreaterThan(0);
        const b = paintedBounds(rec, (sp) => sp.x + sp.pad >= 890);
        expect(b.minY, `${c.label}/${tag}: clears y=288`).toBeGreaterThan(288);
        expect(b.maxY, `${c.label}/${tag}: clears y=384`).toBeLessThan(384);
      }

      // 0 #FFF6DF in calm & governor-suppressed modes
      expect(steadyRec.paints.filter((p) => isHexStyle(p.style, WARM_IVORY_GLOW))).toHaveLength(0);
      expect(liveRec.paints.filter((p) => isHexStyle(p.style, WARM_IVORY_GLOW))).toHaveLength(0);
      expect(govRec.paints.filter((p) => isHexStyle(p.style, WARM_IVORY_GLOW))).toHaveLength(0);
      expect(rmRec.paints.filter((p) => isHexStyle(p.style, WARM_IVORY_GLOW))).toHaveLength(0);

      // Exact fill count parity: comfortFills === fullFills
      expect(steadyRec.fills.length, `${c.label}: comfortFills === fullFills`).toBe(fullRec.fills.length);

      // 1:1 steady === live parity (geometry, lineWidths, and paints)
      expect(geometrySignature(liveRec, true), `${c.label}: 1:1 steady === live geom`).toBe(
        geometrySignature(steadyRec, true),
      );
      expect(
        liveRec.paints.map((p) => `${p.op}:${p.style}:${p.effectiveAlpha.toFixed(4)}`),
        `${c.label}: 1:1 steady === live paints`,
      ).toEqual(steadyRec.paints.map((p) => `${p.op}:${p.style}:${p.effectiveAlpha.toFixed(4)}`));

      // Frozen geometry + lineWidths across t=0.2..0.7 in reducedStimulus
      expect(geometrySignature(lateStimRec, true), `${c.label}: frozen reducedStimulus geom`).toBe(
        geometrySignature(steadyRec, true),
      );
    }

    // End-to-end BattleVfxDirector check: straight ultimate Metal (single-hit full & reducedStimulus,
    // plus multi-hit reducedStimulus fallback to straight path) across allyFront & allyBack0 -> foeBack1
    for (const reducedStimulus of [false, true] as const) {
      for (const pair of [
        {
          label: 'e2e_allyFront->foeBack1',
          src: BATTLE_STAGE_SLOTS.allyFront,
          dst: BATTLE_STAGE_SLOTS.foeBackSlots[1],
        },
        {
          label: 'e2e_allyBack0->foeBack1',
          src: BATTLE_STAGE_SLOTS.allyBackSlots[0],
          dst: BATTLE_STAGE_SLOTS.foeBackSlots[1],
        },
      ] as const) {
        const dir = new BattleVfxDirector({ maxParticles: 0, reducedStimulus });
        const hitCount = reducedStimulus ? 3 : 1;
        for (let i = 0; i < hitCount; i += 1) {
          dir.trigger(
            {
              id: `r40_1_${pair.label}_${String(reducedStimulus)}_${i}`,
              kind: 'hit',
              sourceId: 'ally_1',
              targetId: 'foe_b1',
              value: 68,
              effectiveness: 'advantage',
              label: '68 克▲',
            },
            {
              sourcePos: pair.src,
              targetPos: pair.dst,
              element: 'metal',
              skillTier: 'ultimate',
              isDetonate: true,
              ...(hitCount > 1 ? { delayMs: i * 45, multiHitIndex: i, multiHitTotal: hitCount } : {}),
            },
          );
        }
        dir.update(0.11);
        const dirRec = createMetalCorridorRecorder(false);
        dir.draw(dirRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
        expect(dirRec.saveDepth()).toBe(0);
        expect(dirRec.nonFinite).toEqual([]);
        expect(dirRec.beziers() + dirRec.quadratics()).toBe(0);
        if (reducedStimulus) {
          expect(dirRec.paints.filter((p) => isHexStyle(p.style, WARM_IVORY_GLOW))).toHaveLength(0);
        }
        const pillZone = dirRec.samples.filter(
          (sp) => sp.x + sp.pad >= 892 && sp.x - sp.pad <= 1040,
        );
        expect(pillZone.length, `${pair.label} stim=${reducedStimulus}: must sample [J] pill corridor`).toBeGreaterThan(
          0,
        );
        const pb = paintedBounds(dirRec, (sp) => sp.x + sp.pad >= 892 && sp.x - sp.pad <= 1040);
        expect(
          pb.minY,
          `${pair.label} stim=${reducedStimulus}: minY=${pb.minY.toFixed(2)} clears [J] pill (y>288)`,
        ).toBeGreaterThan(288);
        expect(
          pb.maxY,
          `${pair.label} stim=${reducedStimulus}: maxY=${pb.maxY.toFixed(2)} clears back-row mini-plate (y<384)`,
        ).toBeLessThan(384);
      }
    }

    // Zero Map.prototype.set Tier-2 cache churn after warm-up
    const mapSetSpy = vi.spyOn(Map.prototype, 'set');
    try {
      const hotRec = createMetalCorridorRecorder(false);
      for (const c of parityCases) {
        for (const opts of [optsNorm, optsStim, optsRm] as readonly ElementalDrawOptions[]) {
          drawElementProjectile(hotRec.ctx, c.eff, opts);
        }
      }
      expect(
        mapSetSpy,
        'R40-1 straight Metal corridor paths must stay 100% Tier-1 alpha cache (0 Map.set churn)',
      ).not.toHaveBeenCalled();
    } finally {
      mapSetSpy.mockRestore();
    }
  });
});
