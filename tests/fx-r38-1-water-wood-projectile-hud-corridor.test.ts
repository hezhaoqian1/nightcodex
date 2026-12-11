import { describe, expect, it, vi } from 'vitest';
import { BATTLE_STAGE_SLOTS, VIEWPORT, type Point2D } from '../src/render/coords';
import type { SkillVisualTier } from '../src/render/fxSkillCatalog';
import { ELEMENT_COLORS, PALETTE, type ElementId } from '../src/render/palette';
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

interface CorridorRecorder {
  readonly ctx: CanvasRenderingContext2D;
  readonly opNames: string[];
  readonly paints: RecordedPaint[];
  readonly fills: RecordedPaint[];
  readonly strokes: RecordedPaint[];
  readonly samples: SampledPoint[];
  readonly rotations: number[];
  readonly lineWidths: number[];
  readonly nonFinite: string[];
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

function createCorridorRecorder(minimal = false): CorridorRecorder {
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
  let curLocal: Point2D | null = null;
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
      curPathPts = [];
      opNames.push('beginPath');
    },
    closePath() {
      opNames.push('closePath');
    },
    moveTo(x: number, y: number) {
      checkFinite('moveTo', [x, y]);
      curLocal = { x, y };
      curPathPts.push(toWorld(x, y));
      opNames.push('moveTo');
    },
    lineTo(x: number, y: number) {
      checkFinite('lineTo', [x, y]);
      if (curLocal) {
        const steps = 10;
        for (let i = 1; i <= steps; i += 1) {
          const u = i / steps;
          curPathPts.push(
            toWorld(curLocal.x + (x - curLocal.x) * u, curLocal.y + (y - curLocal.y) * u),
          );
        }
      } else {
        curPathPts.push(toWorld(x, y));
      }
      curLocal = { x, y };
      opNames.push('lineTo');
    },
    arc(x: number, y: number, r: number, sa: number, ea: number) {
      checkFinite('arc', [x, y, r, sa, ea]);
      const steps = 32;
      for (let i = 0; i <= steps; i += 1) {
        const ang = sa + (ea - sa) * (i / steps);
        curPathPts.push(toWorld(x + Math.cos(ang) * r, y + Math.sin(ang) * r));
      }
      curLocal = { x: x + Math.cos(ea) * r, y: y + Math.sin(ea) * r };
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
      const cosR = Math.cos(rot);
      const sinR = Math.sin(rot);
      const steps = 24;
      for (let i = 0; i <= steps; i += 1) {
        const ang = sa + (ea - sa) * (i / steps);
        const ex = Math.cos(ang) * rx;
        const ey = Math.sin(ang) * ry;
        curPathPts.push(toWorld(x + ex * cosR - ey * sinR, y + ex * sinR + ey * cosR));
      }
      opNames.push('ellipse');
    };
    ctxObj.quadraticCurveTo = (cpx: number, cpy: number, x: number, y: number) => {
      checkFinite('quadraticCurveTo', [cpx, cpy, x, y]);
      if (curLocal) {
        const steps = 24;
        for (let i = 1; i <= steps; i += 1) {
          const u = i / steps;
          const inv = 1 - u;
          const qx = inv * inv * curLocal.x + 2 * inv * u * cpx + u * u * x;
          const qy = inv * inv * curLocal.y + 2 * inv * u * cpy + u * u * y;
          curPathPts.push(toWorld(qx, qy));
        }
      } else {
        curPathPts.push(toWorld(x, y));
      }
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
      if (curLocal) {
        const steps = 28;
        for (let i = 1; i <= steps; i += 1) {
          const u = i / steps;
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
          curPathPts.push(toWorld(bx, by));
        }
      } else {
        curPathPts.push(toWorld(x, y));
      }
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
    samples,
    rotations,
    lineWidths,
    nonFinite,
    saveDepth: () => depth,
    minSaveDepth: () => minDepth,
  };
}

function assertClean(rec: CorridorRecorder, label: string): void {
  expect(rec.saveDepth(), `${label}: balanced save/restore`).toBe(0);
  expect(rec.minSaveDepth(), `${label}: no save underflow`).toBe(0);
  expect(rec.nonFinite, `${label}: zero non-finite coords`).toEqual([]);
  for (const p of rec.paints) {
    expect(isHexStyle(p.style, '#FFFFFF'), `${label}: zero #FFFFFF`).toBe(false);
    expect(isHexStyle(p.style, '#000000'), `${label}: zero #000000`).toBe(false);
  }
}

function paintedBounds(
  rec: CorridorRecorder,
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

function geometrySignature(rec: CorridorRecorder, includeLineWidth = false): string {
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

function makeProjectileEffect(
  element: 'wood' | 'water',
  overrides: Partial<ElementalEffectView> = {},
): ElementalEffectView {
  const durationMs = overrides.durationMs ?? 185;
  return {
    ageMs: durationMs * 0.25,
    durationMs,
    x: BATTLE_STAGE_SLOTS.foeBackSlots[1].x,
    y: BATTLE_STAGE_SLOTS.foeBackSlots[1].y,
    sourceX: BATTLE_STAGE_SLOTS.allyBackSlots[0].x,
    sourceY: BATTLE_STAGE_SLOTS.allyBackSlots[0].y,
    color: ELEMENT_COLORS[element],
    secondaryColor: PALETTE.amberBright,
    angle: 0,
    scale: 1.28,
    seedPhase: 0.4,
    isHeavy: true,
    element,
    skillTier: 'ultimate',
    isDetonate: true,
    isBackRow: true,
    suppressCoreFlare: false,
    arcCurvature: 0,
    ...overrides,
  };
}

describe('[R38-1][P1] Water & Wood drawElementProjectile back-row [J]/[K] HUD corridor headroom clamp', () => {
  const optsNorm = getElementalDrawOptions(false, false);
  const optsStim = getElementalDrawOptions(false, true);
  const optsRm = getElementalDrawOptions(true, false);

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
  const T_SAMPLES = [0, 0.05, 0.15, 0.35, 0.55, 0.75, 0.78, 0.95] as const;
  const CURVATURES = [0, -46, 46, -34, 34] as const;

  it.each(['wood', 'water'] as const)(
    'keeps EVERY %s projectile vertex (including lineWidth/2, leaves, barbs, and spray arcs) strictly inside y in (288, 384) over x in [890, 1280] across all canonical back-row pairs, tiers, t, curvatures, and full/minimal mocks',
    (element) => {
      const durationMs = 200;
      let checkedCorridorCases = 0;

      for (const tr of BACK_CORRIDOR_TRAJECTORIES) {
        for (const skillTier of TIERS) {
          for (const t of T_SAMPLES) {
            for (const arcCurvature of CURVATURES) {
              for (const minimal of [false, true] as const) {
                const eff = makeProjectileEffect(element, {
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
                  arcCurvature,
                });

                const rec = createCorridorRecorder(minimal);
                drawElementProjectile(rec.ctx, eff, optsNorm);
                const label = `${element} ${tr.label} tier=${skillTier} t=${t} curv=${arcCurvature} min=${minimal}`;
                assertClean(rec, label);
                if (t <= 0.78) {
                  expect(rec.paints.length, `${label}: must draw while alpha > 0.01`).toBeGreaterThan(0);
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
                    `${label}: minY=${b.minY.toFixed(2)} over x in [890,1280] clips [J]/[K] pill (y<=288)`,
                  ).toBeGreaterThan(288);
                  expect(
                    b.maxY,
                    `${label}: maxY=${b.maxY.toFixed(2)} over x in [890,1280] clips bottom back-row HUD (y>=384)`,
                  ).toBeLessThan(384);
                }
              }
            }
          }
        }
      }

      expect(checkedCorridorCases, `${element}: must exercise back-row corridor cases`).toBeGreaterThanOrEqual(1700);
    },
  );

  it('also clears ally back-row [3] badge (y in (270, 370) over x <= 320) and stays bounded at extreme scale=3.0', () => {
    const durationMs = 200;

    for (const element of ['wood', 'water'] as const) {
      // Ally back[1] -> foeFront and reverse: clear y in (270, 370) over x <= 320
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
          tSamples: [0.35, 0.65, 0.75] as const,
        },
      ] as const;

      for (const pair of allyPairs) {
        for (const arcCurvature of [0, -46, 46] as const) {
          for (const t of pair.tSamples) {
            const eff = makeProjectileEffect(element, {
              ageMs: durationMs * t,
              durationMs,
              sourceX: pair.src.x,
              sourceY: pair.src.y,
              x: pair.dst.x,
              y: pair.dst.y,
              isBackRow: pair.isBackRow,
              scale: 1.28,
              skillTier: 'ultimate',
              isHeavy: true,
              isDetonate: true,
              arcCurvature,
            });
            const rec = createCorridorRecorder(false);
            drawElementProjectile(rec.ctx, eff, optsNorm);
            assertClean(rec, `${element} ${pair.label} t=${t} curv=${arcCurvature}`);
            const allySamples = rec.samples.filter((sp) => sp.x - sp.pad <= 320);
            expect(
              allySamples.length,
              `${element} ${pair.label} t=${t} curv=${arcCurvature}: must sample ally back-row x<=320`,
            ).toBeGreaterThan(0);
            const b = paintedBounds(rec, (sp) => sp.x - sp.pad <= 320);
            expect(
              b.minY,
              `${element} ${pair.label} t=${t} curv=${arcCurvature}: minY=${b.minY.toFixed(2)} must clear y=270`,
            ).toBeGreaterThan(270);
            expect(
              b.maxY,
              `${element} ${pair.label} t=${t} curv=${arcCurvature}: maxY=${b.maxY.toFixed(2)} must clear [3] badge y=370`,
            ).toBeLessThan(370);
          }
        }
      }

      // Extreme scale=3.0 stress on tightest corridor (allyBack[0] -> foeBack[1] & foeBack[1] -> allyFront)
      for (const pair of [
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
      ] as const) {
        for (const arcCurvature of [0, -46, 46] as const) {
          for (const minimal of [false, true] as const) {
            const eff = makeProjectileEffect(element, {
              ageMs: 30,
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
              arcCurvature,
            });
            const rec = createCorridorRecorder(minimal);
            drawElementProjectile(rec.ctx, eff, optsNorm);
            assertClean(rec, `${element} ${pair.label} curv=${arcCurvature} min=${minimal}`);
            const backSamples = rec.samples.filter((sp) => sp.x + sp.pad >= 890);
            expect(
              backSamples.length,
              `${element} ${pair.label} curv=${arcCurvature} min=${minimal}: must sample back-row x>=890`,
            ).toBeGreaterThan(0);
            const b = paintedBounds(rec, (sp) => sp.x + sp.pad >= 890);
            expect(b.minY).toBeGreaterThan(288);
            expect(b.maxY).toBeLessThan(384);
          }
        }
      }
    }
  });

  it('preserves full dramatic front-row visual amplitude (allyFront <-> foeFront) while staying inside front corridor y in (219, 382)', () => {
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

    for (const element of ['wood', 'water'] as const) {
      for (const pair of frontPairs) {
        for (const arcCurvature of [0, -46, 46] as const) {
          const eff = makeProjectileEffect(element, {
            ageMs: 45,
            durationMs: 185,
            sourceX: pair.src.x,
            sourceY: pair.src.y,
            x: pair.dst.x,
            y: pair.dst.y,
            isBackRow: false,
            scale: 1.28,
            skillTier: 'ultimate',
            isHeavy: true,
            isDetonate: true,
            arcCurvature,
          });
          const rec = createCorridorRecorder(false);
          drawElementProjectile(rec.ctx, eff, optsNorm);
          assertClean(rec, `${element} ${pair.label} curv=${arcCurvature}`);

          const b = paintedBounds(rec);
          expect(
            b.minY,
            `${element} ${pair.label} curv=${arcCurvature}: clears top front plate y=219`,
          ).toBeGreaterThan(219);
          expect(
            b.maxY,
            `${element} ${pair.label} curv=${arcCurvature}: clears bottom front lock y=382`,
          ).toBeLessThan(382);

          const maxDevFromCenter = Math.max(312 - b.minY, b.maxY - 312);
          if (arcCurvature === 0) {
            expect(
              maxDevFromCenter,
              `${element} ${pair.label} straight ult preserves full dramatic amplitude (> 26px)`,
            ).toBeGreaterThan(26);
          } else {
            const skywardCurve =
              (pair.src.x < pair.dst.x && arcCurvature < 0) ||
              (pair.src.x > pair.dst.x && arcCurvature > 0);
            const minExpectedDev = skywardCurve || element === 'wood' ? 42 : 31;
            expect(
              maxDevFromCenter,
              `${element} ${pair.label} curved ult preserves full dramatic arc amplitude (> ${minExpectedDev}px)`,
            ).toBeGreaterThan(minExpectedDev);
          }
        }
      }
    }
  });

  it('preserves locked accessibility parity (1:1 steady === live, 0 #FFF6DF in calm/suppressed modes, comfortFills <= fullFills, frozen reducedStimulus geometry, 0 Map.set churn) & BattleVfxDirector end-to-end clearance', () => {
    const parityCases = [
      {
        label: 'wood_allyBack0_to_foeBack1_straight',
        eff: makeProjectileEffect('wood', {
          sourceX: BATTLE_STAGE_SLOTS.allyBackSlots[0].x,
          sourceY: BATTLE_STAGE_SLOTS.allyBackSlots[0].y,
          x: BATTLE_STAGE_SLOTS.foeBackSlots[1].x,
          y: BATTLE_STAGE_SLOTS.foeBackSlots[1].y,
          isBackRow: true,
          arcCurvature: 0,
        }),
      },
      {
        label: 'wood_foeBack1_to_allyFront_curved',
        eff: makeProjectileEffect('wood', {
          sourceX: BATTLE_STAGE_SLOTS.foeBackSlots[1].x,
          sourceY: BATTLE_STAGE_SLOTS.foeBackSlots[1].y,
          x: BATTLE_STAGE_SLOTS.allyFront.x,
          y: BATTLE_STAGE_SLOTS.allyFront.y,
          isBackRow: false,
          arcCurvature: -46,
        }),
      },
      {
        label: 'water_allyBack0_to_foeBack1_straight',
        eff: makeProjectileEffect('water', {
          sourceX: BATTLE_STAGE_SLOTS.allyBackSlots[0].x,
          sourceY: BATTLE_STAGE_SLOTS.allyBackSlots[0].y,
          x: BATTLE_STAGE_SLOTS.foeBackSlots[1].x,
          y: BATTLE_STAGE_SLOTS.foeBackSlots[1].y,
          isBackRow: true,
          arcCurvature: 0,
        }),
      },
      {
        label: 'water_foeBack1_to_allyFront_curved',
        eff: makeProjectileEffect('water', {
          sourceX: BATTLE_STAGE_SLOTS.foeBackSlots[1].x,
          sourceY: BATTLE_STAGE_SLOTS.foeBackSlots[1].y,
          x: BATTLE_STAGE_SLOTS.allyFront.x,
          y: BATTLE_STAGE_SLOTS.allyFront.y,
          isBackRow: false,
          arcCurvature: -46,
        }),
      },
    ] as const;

    for (const c of parityCases) {
      const fullRec = createCorridorRecorder(false);
      const steadyRec = createCorridorRecorder(false);
      const liveRec = createCorridorRecorder(false);
      const lateStimRec = createCorridorRecorder(false);
      const govRec = createCorridorRecorder(false);
      const rmRec = createCorridorRecorder(false);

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
        assertClean(rec, `${c.label}/${tag}`);
        const backSamples = rec.samples.filter((sp) => sp.x + sp.pad >= 890);
        expect(
          backSamples.length,
          `${c.label}/${tag}: must sample back-row corridor x>=890`,
        ).toBeGreaterThan(0);
        const b = paintedBounds(rec, (sp) => sp.x + sp.pad >= 890);
        expect(b.minY, `${c.label}/${tag} clears y=288`).toBeGreaterThan(288);
        expect(b.maxY, `${c.label}/${tag} clears y=384`).toBeLessThan(384);
      }

      // 0 #FFF6DF in calm & governor-suppressed modes
      expect(steadyRec.paints.filter((p) => isHexStyle(p.style, WARM_IVORY_GLOW))).toHaveLength(0);
      expect(liveRec.paints.filter((p) => isHexStyle(p.style, WARM_IVORY_GLOW))).toHaveLength(0);
      expect(govRec.paints.filter((p) => isHexStyle(p.style, WARM_IVORY_GLOW))).toHaveLength(0);
      expect(rmRec.paints.filter((p) => isHexStyle(p.style, WARM_IVORY_GLOW))).toHaveLength(0);

      // comfortFills <= fullFills (exact equality for straight)
      expect(steadyRec.fills.length, `${c.label}: comfortFills <= fullFills`).toBeLessThanOrEqual(
        fullRec.fills.length,
      );

      // 1:1 steady === live parity (geometry & paints)
      expect(geometrySignature(liveRec, true), `${c.label}: 1:1 steady === live geom`).toBe(
        geometrySignature(steadyRec, true),
      );
      expect(
        liveRec.paints.map((p) => `${p.op}:${p.style}:${p.effectiveAlpha.toFixed(4)}`),
        `${c.label}: 1:1 steady === live paints`,
      ).toEqual(steadyRec.paints.map((p) => `${p.op}:${p.style}:${p.effectiveAlpha.toFixed(4)}`));

      // Frozen geometry across t=0.2..0.7 under reducedStimulus
      expect(geometrySignature(lateStimRec, false), `${c.label}: frozen reducedStimulus geom`).toBe(
        geometrySignature(steadyRec, false),
      );
    }

    // End-to-end BattleVfxDirector smoke check for multi-hit curved allyBack[0] -> foeBack[1] wood & water
    for (const element of ['wood', 'water'] as readonly ElementId[]) {
      const dir = new BattleVfxDirector({ maxParticles: 0 });
      for (let i = 0; i < 3; i += 1) {
        dir.trigger(
          {
            id: `r38_1_${element}_${i}`,
            kind: 'hit',
            sourceId: 'ally_b0',
            targetId: 'foe_b1',
            value: 34,
            effectiveness: 'advantage',
            label: '34 克▲',
          },
          {
            sourcePos: BATTLE_STAGE_SLOTS.allyBackSlots[0],
            targetPos: BATTLE_STAGE_SLOTS.foeBackSlots[1],
            element,
            skillTier: 'ultimate',
            isDetonate: true,
            delayMs: i * 45,
            multiHitIndex: i,
            multiHitTotal: 3,
          },
        );
      }
      dir.update(0.11);
      const dirRec = createCorridorRecorder(false);
      dir.draw(dirRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      assertClean(dirRec, `director ${element} allyBack0->foeBack1`);
      const pillZoneSamples = dirRec.samples.filter(
        (sp) => sp.x + sp.pad >= 892 && sp.x - sp.pad <= 1040,
      );
      expect(
        pillZoneSamples.length,
        `director ${element} allyBack0->foeBack1 must enter [J] pill corridor x in [892,1040] after 75ms hitstop`,
      ).toBeGreaterThan(0);
      const pb = paintedBounds(
        dirRec,
        (sp) => sp.x + sp.pad >= 892 && sp.x - sp.pad <= 1040,
      );
      expect(
        pb.minY,
        `director ${element} allyBack0->foeBack1 over [J] pill x in [892,1040] clears y=288`,
      ).toBeGreaterThan(288);
      expect(
        pb.maxY,
        `director ${element} allyBack0->foeBack1 over [J] pill x in [892,1040] clears y=384`,
      ).toBeLessThan(384);
    }

    // Zero Map.prototype.set Tier-2 cache churn after warm-up
    const mapSetSpy = vi.spyOn(Map.prototype, 'set');
    try {
      const hotRec = createCorridorRecorder(false);
      for (const c of parityCases) {
        for (const opts of [optsNorm, optsStim, optsRm] as readonly ElementalDrawOptions[]) {
          drawElementProjectile(hotRec.ctx, c.eff, opts);
        }
      }
      expect(
        mapSetSpy,
        'R38-1 wood/water corridor paths must stay 100% Tier-1 alpha cache (0 Map.set churn)',
      ).not.toHaveBeenCalled();
    } finally {
      mapSetSpy.mockRestore();
    }
  });

  it('[P1-2][P2-3] eliminates the minHeadroom <= 1/2 cliff, tight-boundary spray/stroke floor leaks, and [886, 900) isBackRow=false bypass while leaving off-corridor shots untouched', () => {
    const durationMs = 200;
    const tightCases = [
      {
        label: 'cliff_886_291.5->1156_334',
        src: { x: 886, y: 291.5 },
        dst: { x: 1156, y: 334 },
        isBackRow: false,
        tSamples: [0.15, 0.35, 0.55] as const,
      },
      {
        label: 'cliff_196_180->1156_334',
        src: { x: 196, y: 180 },
        dst: { x: 1156, y: 334 },
        isBackRow: true,
        tSamples: [0.15, 0.35, 0.55] as const,
      },
      {
        label: 'cliff_966_334->1156_381',
        src: { x: 966, y: 334 },
        dst: { x: 1156, y: 381 },
        isBackRow: true,
        tSamples: [0.15, 0.35, 0.55] as const,
      },
      {
        label: 'tight_top_0.5_886_290.5->1156_334',
        src: { x: 886, y: 290.5 },
        dst: { x: 1156, y: 334 },
        isBackRow: false,
        tSamples: [0.15, 0.35, 0.55] as const,
      },
      {
        label: 'tight_top_3.2_886_293.2->1156_334',
        src: { x: 886, y: 293.2 },
        dst: { x: 1156, y: 334 },
        isBackRow: false,
        tSamples: [0.15, 0.35, 0.55] as const,
      },
      {
        label: 'tight_bottom_0.5_966_334->1156_381.5',
        src: { x: 966, y: 334 },
        dst: { x: 1156, y: 381.5 },
        isBackRow: true,
        tSamples: [0.15, 0.35, 0.55] as const,
      },
      {
        label: 'band_892_291.5->430_312_nonBackRowFlag',
        src: { x: 892, y: 291.5 },
        dst: BATTLE_STAGE_SLOTS.allyFront,
        isBackRow: false,
        tSamples: [0.05] as const,
      },
      {
        label: 'band_430_312->898_291.5_nonBackRowFlag',
        src: BATTLE_STAGE_SLOTS.allyFront,
        dst: { x: 898, y: 291.5 },
        isBackRow: false,
        tSamples: [0.75] as const,
      },
    ] as const;

    for (const element of ['wood', 'water'] as const) {
      for (const tc of tightCases) {
        for (const arcCurvature of [0, -46, 46] as const) {
          for (const t of tc.tSamples) {
            for (const minimal of [false, true] as const) {
              const eff = makeProjectileEffect(element, {
                ageMs: durationMs * t,
                durationMs,
                sourceX: tc.src.x,
                sourceY: tc.src.y,
                x: tc.dst.x,
                y: tc.dst.y,
                isBackRow: tc.isBackRow,
                scale: 1.28,
                skillTier: 'ultimate',
                isHeavy: true,
                isDetonate: true,
                arcCurvature,
              });
              const rec = createCorridorRecorder(minimal);
              drawElementProjectile(rec.ctx, eff, optsNorm);
              const label = `${element} ${tc.label} t=${t} curv=${arcCurvature} min=${minimal}`;
              assertClean(rec, label);
              const corridorSamples = rec.samples.filter(
                (sp) => sp.x + sp.pad >= 890 && sp.x - sp.pad <= 1280,
              );
              expect(
                corridorSamples.length,
                `${label}: must sample corridor x in [890,1280]`,
              ).toBeGreaterThan(0);
              const b = paintedBounds(
                rec,
                (sp) => sp.x + sp.pad >= 890 && sp.x - sp.pad <= 1280,
              );
              expect(
                b.minY,
                `${label}: minY=${b.minY.toFixed(2)} must stay smoothly inside y>288 (no cliff/floor leak)`,
              ).toBeGreaterThan(288);
              expect(
                b.maxY,
                `${label}: maxY=${b.maxY.toFixed(2)} must stay smoothly inside y<384 (no cliff/floor leak)`,
              ).toBeLessThan(384);
            }
          }
        }
      }

      // Horizontal tight-boundary sweep across minHeadroom in [0.5, 10] (both directions, scale=3.0)
      for (const yLine of [290.5, 291.5, 292.0, 293.2, 295.0, 300.0, 381.0, 381.5] as const) {
        for (const reverse of [false, true] as const) {
          for (const arcCurvature of [0, -46, 46] as const) {
            for (const minimal of [false, true] as const) {
              const eff = makeProjectileEffect(element, {
                ageMs: 45,
                durationMs: 200,
                sourceX: reverse ? 1156 : 886,
                sourceY: yLine,
                x: reverse ? 886 : 1156,
                y: yLine,
                isBackRow: false,
                scale: 3.0,
                skillTier: 'ultimate',
                isHeavy: true,
                isDetonate: true,
                arcCurvature,
              });
              const rec = createCorridorRecorder(minimal);
              drawElementProjectile(rec.ctx, eff, optsNorm);
              const label = `${element} horiz y=${yLine} rev=${reverse} curv=${arcCurvature} min=${minimal}`;
              assertClean(rec, label);
              const corridorSamples = rec.samples.filter(
                (sp) => sp.x + sp.pad >= 890 && sp.x - sp.pad <= 1280,
              );
              expect(corridorSamples.length, `${label}: must sample corridor`).toBeGreaterThan(0);
              const b = paintedBounds(
                rec,
                (sp) => sp.x + sp.pad >= 890 && sp.x - sp.pad <= 1280,
              );
              expect(b.minY, `${label}: clears y=288`).toBeGreaterThan(288);
              expect(b.maxY, `${label}: clears y=384`).toBeLessThan(384);
            }
          }
        }
      }

      // Off-corridor trajectories strictly above y=288 (yMaxEnd <= 288) or below y=384 (yMinEnd >= 384) stay unclamped
      for (const offY of [180, 440] as const) {
        const offEff = makeProjectileEffect(element, {
          ageMs: 45,
          durationMs: 185,
          sourceX: 900,
          sourceY: offY,
          x: 1156,
          y: offY,
          isBackRow: true,
          scale: 1.28,
          skillTier: 'ultimate',
          isHeavy: true,
          isDetonate: true,
          arcCurvature: 0,
        });
        const offRec = createCorridorRecorder(false);
        drawElementProjectile(offRec.ctx, offEff, optsNorm);
        assertClean(offRec, `${element} off-corridor y=${offY}`);
        const offBounds = paintedBounds(offRec);
        const offDev = Math.max(offY - offBounds.minY, offBounds.maxY - offY);
        expect(
          offDev,
          `${element} off-corridor y=${offY} keeps full back-row amplitude (>16px)`,
        ).toBeGreaterThan(16);
      }
    }
  });

  it('[P2-1] guards dx === 0 (sourceX === x >= 886), non-finite coords (NaN/Infinity), and scale <= 0 safely', () => {
    for (const element of ['wood', 'water'] as const) {
      const zeroPaintCases: Array<{ readonly label: string; readonly overrides: Partial<ElementalEffectView> }> = [
        {
          label: 'dx===0_dy===0_backRow',
          overrides: { sourceX: 966, sourceY: 334, x: 966, y: 334, isBackRow: true },
        },
        {
          label: 'NaN_sourceX',
          overrides: { sourceX: Number.NaN, sourceY: 334, x: 1156, y: 334 },
        },
        {
          label: 'NaN_sourceY',
          overrides: { sourceX: 966, sourceY: Number.NaN, x: 1156, y: 334 },
        },
        {
          label: 'Infinity_x',
          overrides: { sourceX: 966, sourceY: 334, x: Number.POSITIVE_INFINITY, y: 334 },
        },
        {
          label: 'NegInfinity_y',
          overrides: { sourceX: 966, sourceY: 334, x: 1156, y: Number.NEGATIVE_INFINITY },
        },
        {
          label: 'scale_zero',
          overrides: { sourceX: 966, sourceY: 334, x: 1156, y: 334, scale: 0 },
        },
        {
          label: 'scale_negative',
          overrides: { sourceX: 966, sourceY: 334, x: 1156, y: 334, scale: -1.5 },
        },
        {
          label: 'scale_NaN',
          overrides: { sourceX: 966, sourceY: 334, x: 1156, y: 334, scale: Number.NaN },
        },
      ];

      for (const zc of zeroPaintCases) {
        const eff = makeProjectileEffect(element, zc.overrides);
        const rec = createCorridorRecorder(false);
        expect(() => drawElementProjectile(rec.ctx, eff, optsNorm), `${element} ${zc.label}`).not.toThrow();
        assertClean(rec, `${element} ${zc.label}`);
        expect(rec.paints.length, `${element} ${zc.label}: 0 paints`).toBe(0);
      }

      // Vertical back-row shot (dx === 0, dy !== 0, sourceX === x === 966 >= 886): no throw, finite, bounded in (288, 384)
      const vertEff = makeProjectileEffect(element, {
        sourceX: 966,
        sourceY: 291.5,
        x: 966,
        y: 334,
        isBackRow: true,
        arcCurvature: 0,
      });
      const vertRec = createCorridorRecorder(false);
      expect(() => drawElementProjectile(vertRec.ctx, vertEff, optsNorm), `${element} dx===0 vertical`).not.toThrow();
      assertClean(vertRec, `${element} dx===0 vertical`);
      expect(vertRec.samples.length, `${element} dx===0 vertical draws samples`).toBeGreaterThan(0);
      const vb = paintedBounds(vertRec);
      expect(vb.minY, `${element} dx===0 vertical clears y=288`).toBeGreaterThan(288);
      expect(vb.maxY, `${element} dx===0 vertical clears y=384`).toBeLessThan(384);
    }
  });
});
