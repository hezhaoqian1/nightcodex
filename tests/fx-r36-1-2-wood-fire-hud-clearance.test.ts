import { describe, expect, it, vi } from 'vitest';
import { BATTLE_STAGE_SLOTS, VIEWPORT, type Point2D } from '../src/render/coords';
import { ELEMENT_COLORS, PALETTE, type ElementId } from '../src/render/palette';
import { BattleVfxDirector } from '../src/render/vfx';
import {
  WARM_IVORY_GLOW,
  drawElementProjectile,
  drawFireStrike,
  drawWoodStrike,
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

interface RecordedArcSpan {
  readonly worldX: number;
  readonly worldY: number;
  readonly worldR: number;
  readonly startAngle: number;
  readonly endAngle: number;
  readonly pad: number;
}

interface RecordedPaint {
  readonly op: 'fill' | 'stroke';
  readonly style: string;
  readonly lineWidth: number;
  readonly effectiveAlpha: number;
  readonly samples: readonly SampledPoint[];
  readonly arcs: readonly RecordedArcSpan[];
}

interface ClearanceRecorder {
  readonly ctx: CanvasRenderingContext2D;
  readonly opNames: string[];
  readonly paints: RecordedPaint[];
  readonly fills: RecordedPaint[];
  readonly strokes: RecordedPaint[];
  readonly samples: SampledPoint[];
  readonly arcs: RecordedArcSpan[];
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

function createClearanceRecorder(minimal = false): ClearanceRecorder {
  const opNames: string[] = [];
  const paints: RecordedPaint[] = [];
  const fills: RecordedPaint[] = [];
  const strokes: RecordedPaint[] = [];
  const samples: SampledPoint[] = [];
  const arcs: RecordedArcSpan[] = [];
  const rotations: number[] = [];
  const lineWidths: number[] = [];
  const nonFinite: string[] = [];

  let depth = 0;
  let minDepth = 0;
  let curLocal: Point2D | null = null;
  let curPathPts: Point2D[] = [];
  let curPathArcs: Array<{
    readonly worldX: number;
    readonly worldY: number;
    readonly worldR: number;
    readonly startAngle: number;
    readonly endAngle: number;
  }> = [];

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
    const paintArcs: RecordedArcSpan[] = curPathArcs.map((a) => ({ ...a, pad }));
    for (const sp of paintSamples) samples.push(sp);
    for (const ar of paintArcs) arcs.push(ar);
    const rec: RecordedPaint = {
      op,
      style,
      lineWidth: state.lineWidth,
      effectiveAlpha: state.globalAlpha * parseAlpha(style),
      samples: paintSamples,
      arcs: paintArcs,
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
      curPathArcs = [];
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
        const steps = 8;
        for (let i = 1; i <= steps; i += 1) {
          const u = i / steps;
          curPathPts.push(toWorld(curLocal.x + (x - curLocal.x) * u, curLocal.y + (y - curLocal.y) * u));
        }
      } else {
        curPathPts.push(toWorld(x, y));
      }
      curLocal = { x, y };
      opNames.push('lineTo');
    },
    arc(x: number, y: number, r: number, sa: number, ea: number) {
      checkFinite('arc', [x, y, r, sa, ea]);
      const c = toWorld(x, y);
      const sf = Math.max(Math.hypot(m.a, m.b), Math.hypot(m.c, m.d));
      const worldR = r * sf;
      curPathArcs.push({ worldX: c.x, worldY: c.y, worldR, startAngle: sa, endAngle: ea });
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
    arcs,
    rotations,
    lineWidths,
    nonFinite,
    saveDepth: () => depth,
    minSaveDepth: () => minDepth,
  };
}

function assertClean(rec: ClearanceRecorder, label: string): void {
  expect(rec.saveDepth(), `${label}: balanced save/restore`).toBe(0);
  expect(rec.minSaveDepth(), `${label}: no save underflow`).toBe(0);
  expect(rec.nonFinite, `${label}: zero non-finite coords`).toEqual([]);
  for (const p of rec.paints) {
    expect(isHexStyle(p.style, '#FFFFFF'), `${label}: zero #FFFFFF`).toBe(false);
    expect(isHexStyle(p.style, '#000000'), `${label}: zero #000000`).toBe(false);
  }
}

function paintedBounds(
  rec: ClearanceRecorder,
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

function geometrySignature(rec: ClearanceRecorder, includeLineWidth = true): string {
  const fmt = (n: number): string => (Object.is(n, -0) ? '0.000' : n.toFixed(3));
  return JSON.stringify({
    ops: rec.opNames,
    pts: rec.samples.map((p) => (includeLineWidth ? `${fmt(p.x)},${fmt(p.y)},${fmt(p.pad)}` : `${fmt(p.x)},${fmt(p.y)}`)),
    rot: rec.rotations.map((r) => fmt(r)),
    ...(includeLineWidth ? { lw: rec.lineWidths.map((w) => fmt(w)) } : {}),
  });
}

function makeEffect(
  element: ElementId,
  overrides: Partial<ElementalEffectView> = {},
): ElementalEffectView {
  const anchor = overrides.isBackRow ? BATTLE_STAGE_SLOTS.foeBackSlots[0] : BATTLE_STAGE_SLOTS.foeFront;
  return {
    ageMs: 40,
    durationMs: 240,
    x: anchor.x,
    y: anchor.y,
    sourceX: BATTLE_STAGE_SLOTS.allyFront.x,
    sourceY: BATTLE_STAGE_SLOTS.allyFront.y,
    color: ELEMENT_COLORS[element],
    secondaryColor: PALETTE.amberBright,
    angle: 0,
    scale: 1.0,
    seedPhase: 0.4,
    isHeavy: false,
    element,
    skillTier: 'ultimate',
    isDetonate: true,
    isBackRow: false,
    suppressCoreFlare: false,
    ...overrides,
  };
}

describe('R36-1 & R36-2 — Wood & Fire HUD Clearance Regressions (vfxElements.ts)', () => {
  const optsNorm = getElementalDrawOptions(false, false);
  const optsStim = getElementalDrawOptions(false, true);
  const optsRm = getElementalDrawOptions(true, false);

  it('[R36-1a][P1] keeps drawWoodStrike front-row ultimate whorl ring & rotated thorns strictly inside y in (219, 382) across scales 1.24..1.5, all spinB phases, and multi-hit tilts', () => {
    const frontTargets = [
      { label: 'foeFront', pos: BATTLE_STAGE_SLOTS.foeFront, source: BATTLE_STAGE_SLOTS.allyFront },
      { label: 'foeFront_from_allyBack0', pos: BATTLE_STAGE_SLOTS.foeFront, source: BATTLE_STAGE_SLOTS.allyBackSlots[0] },
      { label: 'allyFront', pos: BATTLE_STAGE_SLOTS.allyFront, source: BATTLE_STAGE_SLOTS.foeFront },
    ] as const;

    for (const cfg of frontTargets) {
      for (const scale of [1.45, 1.24, 1.5] as const) {
        for (const seedPhase of [0, 1.0, 2.2, 3.8, 4.2, 5.1] as const) {
          for (const tilt of [0, -0.34, 0.34] as const) {
            const eff = makeEffect('wood', {
              x: cfg.pos.x,
              y: cfg.pos.y,
              sourceX: cfg.source.x,
              sourceY: cfg.source.y,
              isBackRow: false,
              scale,
              seedPhase,
              isHeavy: true,
              skillTier: 'ultimate',
              isDetonate: true,
              strikeTiltOffsetRad: tilt,
            });
            const rec = createClearanceRecorder(false);
            rec.ctx.save();
            rec.ctx.translate(cfg.pos.x, cfg.pos.y);
            drawWoodStrike(rec.ctx, eff, 0.12, 1.0, 0.95, optsNorm);
            rec.ctx.restore();
            assertClean(rec, `wood front ${cfg.label} s=${scale} seed=${seedPhase} tilt=${tilt}`);

            const b = paintedBounds(rec);
            expect(
              b.minY,
              `wood front ${cfg.label} s=${scale} seed=${seedPhase} tilt=${tilt}: minY=${b.minY.toFixed(2)} must clear top plate y=219`,
            ).toBeGreaterThan(219);
            expect(
              b.maxY,
              `wood front ${cfg.label} s=${scale} seed=${seedPhase} tilt=${tilt}: maxY=${b.maxY.toFixed(2)} must clear bottom target-lock y=382`,
            ).toBeLessThan(382);

            const maxArcR = Math.max(...rec.arcs.map((a) => a.worldR));
            expect(
              maxArcR,
              `wood front ${cfg.label} s=${scale}: outer whorl ring radius must cap <= 68`,
            ).toBeLessThanOrEqual(68 + 1e-4);
          }
        }
      }
    }
  });

  it('[R36-1b][P1] damps drawWoodStrike back-row tilt & span so foeBack (966,334)/(1156,336) stays strictly inside y in (288, 384) and x > 910 across +/-0.34 multi-hit tilts and scale <= 1.45', () => {
    const backAnchors = [
      { label: 'foeBack0', pos: BATTLE_STAGE_SLOTS.foeBackSlots[0], minX: 910, minY: 288, maxY: 384 },
      { label: 'foeBack1', pos: BATTLE_STAGE_SLOTS.foeBackSlots[1], minX: 910, minY: 288, maxY: 384 },
      { label: 'foeBack1_y336', pos: { x: 1156, y: 336 }, minX: 910, minY: 288, maxY: 384 },
      { label: 'allyBack1', pos: BATTLE_STAGE_SLOTS.allyBackSlots[1], minX: 0, minY: 270, maxY: 370 },
    ] as const;

    for (const cfg of backAnchors) {
      const sources =
        cfg.pos.x >= 900
          ? [BATTLE_STAGE_SLOTS.allyFront, BATTLE_STAGE_SLOTS.allyBackSlots[0]]
          : [BATTLE_STAGE_SLOTS.foeFront];
      for (const source of sources) {
        for (const scale of [1.08, 1.45] as const) {
          for (const seedPhase of [0, 1.5, 3.1, 4.7] as const) {
            for (const tilt of [0, -0.34, 0.34] as const) {
              const eff = makeEffect('wood', {
                x: cfg.pos.x,
                y: cfg.pos.y,
                sourceX: source.x,
                sourceY: source.y,
                isBackRow: true,
                scale,
                seedPhase,
                isHeavy: true,
                skillTier: 'ultimate',
                isDetonate: true,
                strikeTiltOffsetRad: tilt,
              });
              const rec = createClearanceRecorder(false);
              rec.ctx.save();
              rec.ctx.translate(cfg.pos.x, cfg.pos.y);
              drawWoodStrike(rec.ctx, eff, 0.12, 1.0, 0.95, optsNorm);
              rec.ctx.restore();
              assertClean(rec, `wood back ${cfg.label} s=${scale} seed=${seedPhase} tilt=${tilt}`);

              const b = paintedBounds(rec);
              expect(
                b.minY,
                `wood back ${cfg.label} s=${scale} tilt=${tilt}: minY=${b.minY.toFixed(2)} must clear y=${cfg.minY}`,
              ).toBeGreaterThan(cfg.minY);
              expect(
                b.maxY,
                `wood back ${cfg.label} s=${scale} tilt=${tilt}: maxY=${b.maxY.toFixed(2)} must clear y=${cfg.maxY}`,
              ).toBeLessThan(cfg.maxY);
              if (cfg.minX > 0) {
                expect(
                  b.minX,
                  `wood back ${cfg.label} s=${scale} tilt=${tilt}: minX=${b.minX.toFixed(2)} must clear x=${cfg.minX}`,
                ).toBeGreaterThan(cfg.minX);
              }
            }
          }
        }
      }
    }
  });

  it('[R36-2a][P2] accounts for sourceBackRow in drawElementProjectile("fire") so foeBack[1] -> allyFront flame licks over [J]/[K] (x >= 890) stay strictly inside y in (288, 384) without shrinking front-to-front fire projectiles', () => {
    const trajectories = [
      { label: 'foeBack1->allyFront', src: BATTLE_STAGE_SLOTS.foeBackSlots[1], dst: BATTLE_STAGE_SLOTS.allyFront, isBackRow: false },
      { label: 'foeBack1_y336->allyFront', src: { x: 1156, y: 336 }, dst: BATTLE_STAGE_SLOTS.allyFront, isBackRow: false },
      { label: 'foeBack0->allyFront', src: BATTLE_STAGE_SLOTS.foeBackSlots[0], dst: BATTLE_STAGE_SLOTS.allyFront, isBackRow: false },
      { label: 'foeBack1->allyBack0', src: BATTLE_STAGE_SLOTS.foeBackSlots[1], dst: BATTLE_STAGE_SLOTS.allyBackSlots[0], isBackRow: true },
      { label: 'allyBack0->foeBack1', src: BATTLE_STAGE_SLOTS.allyBackSlots[0], dst: BATTLE_STAGE_SLOTS.foeBackSlots[1], isBackRow: true },
      { label: 'allyFront->foeBack1', src: BATTLE_STAGE_SLOTS.allyFront, dst: BATTLE_STAGE_SLOTS.foeBackSlots[1], isBackRow: true },
      { label: 'allyBack1->foeFront', src: BATTLE_STAGE_SLOTS.allyBackSlots[1], dst: BATTLE_STAGE_SLOTS.foeFront, isBackRow: false },
    ] as const;

    for (const tr of trajectories) {
      for (const ageMs of [0, 20, 45, 80] as const) {
        for (const seedPhase of [0, 1.2, 2.5, 4.1] as const) {
          for (const arcCurvature of [0, 34, -34, 46, -46] as const) {
            for (const minimal of [false, true] as const) {
              const eff = makeEffect('fire', {
                ageMs,
                durationMs: 185,
                sourceX: tr.src.x,
                sourceY: tr.src.y,
                x: tr.dst.x,
                y: tr.dst.y,
                isBackRow: tr.isBackRow,
                scale: 1.28,
                seedPhase,
                isHeavy: true,
                skillTier: 'ultimate',
                isDetonate: true,
                arcCurvature,
              });
              const rec = createClearanceRecorder(minimal);
              drawElementProjectile(rec.ctx, eff, optsNorm);
              assertClean(rec, `fire proj ${tr.label} age=${ageMs} curv=${arcCurvature} min=${minimal}`);

              // Check every painted pixel in the [J]/[K] snipe pill + back-row mini-plate zone (x >= 890)
              const backBandSamples = rec.samples.filter((sp) => sp.x + sp.pad >= 890);
              if (backBandSamples.length > 0) {
                const b = paintedBounds(rec, (sp) => sp.x + sp.pad >= 890);
                expect(
                  b.minY,
                  `fire proj ${tr.label} age=${ageMs} seed=${seedPhase} curv=${arcCurvature} min=${minimal}: minY=${b.minY.toFixed(2)} over x>=890 clips [J]/[K] pill (y<=288)`,
                ).toBeGreaterThan(288);
                expect(
                  b.maxY,
                  `fire proj ${tr.label} age=${ageMs} seed=${seedPhase} curv=${arcCurvature} min=${minimal}: maxY=${b.maxY.toFixed(2)} over x>=890 clips mini-plate (y>=384)`,
                ).toBeLessThan(384);
              }
              if (tr.label === 'allyBack1->foeFront') {
                const allyBandSamples = rec.samples.filter((sp) => sp.x - sp.pad <= 320);
                if (allyBandSamples.length > 0) {
                  const ab = paintedBounds(rec, (sp) => sp.x - sp.pad <= 320);
                  expect(ab.minY, `fire proj ${tr.label} over x<=320 clears y=270`).toBeGreaterThan(270);
                  expect(ab.maxY, `fire proj ${tr.label} over x<=320 clears [3] badge y=370`).toBeLessThan(370);
                }
              }
            }
          }
        }
      }
    }

    // Verify normal front-to-front fire ultimate is NOT shrunk (retains full plume span)
    const frontEff = makeEffect('fire', {
      ageMs: 0,
      durationMs: 185,
      sourceX: BATTLE_STAGE_SLOTS.allyFront.x,
      sourceY: BATTLE_STAGE_SLOTS.allyFront.y,
      x: BATTLE_STAGE_SLOTS.foeFront.x,
      y: BATTLE_STAGE_SLOTS.foeFront.y,
      isBackRow: false,
      scale: 1.28,
      seedPhase: 0.4,
      isHeavy: true,
      skillTier: 'ultimate',
      isDetonate: true,
      arcCurvature: 0,
    });
    const frontRec = createClearanceRecorder(false);
    drawElementProjectile(frontRec.ctx, frontEff, optsNorm);
    assertClean(frontRec, 'fire front-to-front baseline');
    const fb = paintedBounds(frontRec);
    // Full front-to-front ultimate flame lick reaches > 42px from centerline y=312 (not damped to back-row ~31px)
    expect(Math.max(312 - fb.minY, fb.maxY - 312)).toBeGreaterThan(42);
  });

  it('[R36-2b][P2] damps drawFireStrike back-row multi-hit tilt so foeBack (966,334)/(1156,336) stays strictly inside y in (288, 384) across +/-0.34 tilts, scale <= 1.45, and all t in [0, 1]', () => {
    const anchors = [
      { label: 'foeBack0', pos: BATTLE_STAGE_SLOTS.foeBackSlots[0], minY: 288, maxY: 384 },
      { label: 'foeBack1', pos: BATTLE_STAGE_SLOTS.foeBackSlots[1], minY: 288, maxY: 384 },
      { label: 'foeBack1_y336', pos: { x: 1156, y: 336 }, minY: 288, maxY: 384 },
      { label: 'allyBack1', pos: BATTLE_STAGE_SLOTS.allyBackSlots[1], minY: 270, maxY: 370 },
    ] as const;

    for (const cfg of anchors) {
      for (const scale of [1.05, 1.45] as const) {
        for (const t of [0.05, 0.25, 0.65, 0.95] as const) {
          for (const seedPhase of [0, 0.8, 1.6, 2.4, 3.2, 4.5] as const) {
            for (const tilt of [0, -0.34, 0.34] as const) {
              const eff = makeEffect('fire', {
                x: cfg.pos.x,
                y: cfg.pos.y,
                isBackRow: true,
                scale,
                seedPhase,
                isHeavy: true,
                skillTier: 'ultimate',
                isDetonate: true,
                strikeTiltOffsetRad: tilt,
              });
              const rec = createClearanceRecorder(false);
              rec.ctx.save();
              rec.ctx.translate(cfg.pos.x, cfg.pos.y);
              drawFireStrike(rec.ctx, eff, t, 1.0, 0.95, optsNorm);
              rec.ctx.restore();
              assertClean(rec, `fire strike back ${cfg.label} s=${scale} t=${t} tilt=${tilt}`);

              const b = paintedBounds(rec);
              expect(
                b.minY,
                `fire strike back ${cfg.label} s=${scale} t=${t} seed=${seedPhase} tilt=${tilt}: minY=${b.minY.toFixed(2)} must clear y=${cfg.minY}`,
              ).toBeGreaterThan(cfg.minY);
              expect(
                b.maxY,
                `fire strike back ${cfg.label} s=${scale} t=${t} seed=${seedPhase} tilt=${tilt}: maxY=${b.maxY.toFixed(2)} must clear y=${cfg.maxY}`,
              ).toBeLessThan(cfg.maxY);
            }
          }
        }
      }
    }
  });

  it('preserves locked accessibility parity (0 #FFF6DF in calm modes, comfortFills === fullFills, 1:1 steady === live, frozen reducedStimulus geometry, and 0 Map.set churn)', () => {
    const cases: ReadonlyArray<{
      readonly label: string;
      readonly draw: (ctx: CanvasRenderingContext2D, eff: ElementalEffectView, opts: ElementalDrawOptions, t?: number) => void;
      readonly eff: ElementalEffectView;
    }> = [
      {
        label: 'wood_front_ult',
        draw: (ctx, eff, opts, t = 0.2) => {
          ctx.save();
          ctx.translate(eff.x, eff.y);
          drawWoodStrike(ctx, eff, t, 0.85, 0.95, opts);
          ctx.restore();
        },
        eff: makeEffect('wood', {
          x: BATTLE_STAGE_SLOTS.foeFront.x,
          y: BATTLE_STAGE_SLOTS.foeFront.y,
          isBackRow: false,
          scale: 1.45,
          isHeavy: true,
          skillTier: 'ultimate',
          isDetonate: true,
          strikeTiltOffsetRad: 0.34,
        }),
      },
      {
        label: 'wood_back_ult',
        draw: (ctx, eff, opts, t = 0.2) => {
          ctx.save();
          ctx.translate(eff.x, eff.y);
          drawWoodStrike(ctx, eff, t, 0.85, 0.95, opts);
          ctx.restore();
        },
        eff: makeEffect('wood', {
          x: BATTLE_STAGE_SLOTS.foeBackSlots[0].x,
          y: BATTLE_STAGE_SLOTS.foeBackSlots[0].y,
          isBackRow: true,
          scale: 1.2,
          isHeavy: true,
          skillTier: 'ultimate',
          isDetonate: true,
          strikeTiltOffsetRad: -0.34,
        }),
      },
      {
        label: 'fire_back_ult',
        draw: (ctx, eff, opts, t = 0.2) => {
          ctx.save();
          ctx.translate(eff.x, eff.y);
          drawFireStrike(ctx, eff, t, 0.85, 0.95, opts);
          ctx.restore();
        },
        eff: makeEffect('fire', {
          x: BATTLE_STAGE_SLOTS.foeBackSlots[0].x,
          y: BATTLE_STAGE_SLOTS.foeBackSlots[0].y,
          isBackRow: true,
          scale: 1.2,
          isHeavy: true,
          skillTier: 'ultimate',
          isDetonate: true,
          strikeTiltOffsetRad: 0.34,
        }),
      },
      {
        label: 'fire_proj_foeBack1_to_allyFront',
        draw: (ctx, eff, opts, t = 0.2) => {
          drawElementProjectile(ctx, { ...eff, ageMs: t * eff.durationMs }, opts);
        },
        eff: makeEffect('fire', {
          ageMs: 37,
          durationMs: 185,
          sourceX: BATTLE_STAGE_SLOTS.foeBackSlots[1].x,
          sourceY: BATTLE_STAGE_SLOTS.foeBackSlots[1].y,
          x: BATTLE_STAGE_SLOTS.allyFront.x,
          y: BATTLE_STAGE_SLOTS.allyFront.y,
          isBackRow: false,
          scale: 1.28,
          isHeavy: true,
          skillTier: 'ultimate',
          isDetonate: true,
          arcCurvature: 34,
        }),
      },
    ];

    for (const c of cases) {
      const fullRec = createClearanceRecorder(false);
      const steadyRec = createClearanceRecorder(false);
      const liveRec = createClearanceRecorder(false);
      const lateStimRec = createClearanceRecorder(false);
      const rmRec = createClearanceRecorder(false);

      c.draw(fullRec.ctx, { ...c.eff, suppressCoreFlare: false }, optsNorm, 0.2);
      c.draw(steadyRec.ctx, { ...c.eff, suppressCoreFlare: false }, optsStim, 0.2);
      c.draw(liveRec.ctx, { ...c.eff, suppressCoreFlare: true }, optsStim, 0.2);
      c.draw(lateStimRec.ctx, { ...c.eff, suppressCoreFlare: false }, optsStim, 0.7);
      c.draw(rmRec.ctx, { ...c.eff, suppressCoreFlare: false }, optsRm, 0.2);

      assertClean(fullRec, `${c.label}/full`);
      assertClean(steadyRec, `${c.label}/steady`);
      assertClean(liveRec, `${c.label}/live`);
      assertClean(rmRec, `${c.label}/rm`);

      // 0 #FFF6DF in reducedStimulus & reducedMotion
      expect(steadyRec.paints.filter((p) => isHexStyle(p.style, WARM_IVORY_GLOW))).toHaveLength(0);
      expect(liveRec.paints.filter((p) => isHexStyle(p.style, WARM_IVORY_GLOW))).toHaveLength(0);
      expect(rmRec.paints.filter((p) => isHexStyle(p.style, WARM_IVORY_GLOW))).toHaveLength(0);

      // comfortFills === fullFills & 1:1 steady === live parity
      expect(steadyRec.fills.length, `${c.label}: comfortFills === fullFills`).toBe(fullRec.fills.length);
      expect(geometrySignature(liveRec), `${c.label}: 1:1 steady === live geometry`).toBe(
        geometrySignature(steadyRec),
      );
      expect(
        liveRec.paints.map((p) => `${p.op}:${p.style}:${p.effectiveAlpha.toFixed(4)}`),
        `${c.label}: 1:1 steady === live paints`,
      ).toEqual(steadyRec.paints.map((p) => `${p.op}:${p.style}:${p.effectiveAlpha.toFixed(4)}`));

      // Frozen geometry across t=0.2..0.7 in reducedStimulus (+ lineWidth frozen on projectile)
      const freezeLw = c.label.startsWith('fire_proj_');
      expect(
        geometrySignature(lateStimRec, freezeLw),
        `${c.label}: frozen reducedStimulus geometry`,
      ).toBe(geometrySignature(steadyRec, freezeLw));
    }

    // End-to-end BattleVfxDirector smoke check for foeBack[1] -> allyFront fire ultimate
    const dir = new BattleVfxDirector({ maxParticles: 0 });
    dir.trigger(
      {
        id: 'r36_fire_foeback1',
        kind: 'crit',
        sourceId: 'foe_b1',
        targetId: 'ally_0',
        value: 52,
        effectiveness: 'advantage',
        label: '52 克▲',
      },
      {
        sourcePos: BATTLE_STAGE_SLOTS.foeBackSlots[1],
        targetPos: BATTLE_STAGE_SLOTS.allyFront,
        element: 'fire',
        skillTier: 'ultimate',
        isDetonate: true,
      },
    );
    dir.update(0.02);
    const dirRec = createClearanceRecorder(false);
    dir.draw(dirRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    assertClean(dirRec, 'director foeBack1->allyFront fire ult');

    // Zero Map.prototype.set Tier-2 cache churn after warm-up
    const mapSetSpy = vi.spyOn(Map.prototype, 'set');
    try {
      const hotRec = createClearanceRecorder(false);
      for (const c of cases) {
        for (const opts of [optsNorm, optsStim, optsRm] as readonly ElementalDrawOptions[]) {
          c.draw(hotRec.ctx, c.eff, opts, 0.25);
        }
      }
      expect(mapSetSpy, 'R36 wood/fire paths must stay 100% Tier-1 alpha cache (0 Map.set churn)').not.toHaveBeenCalled();
    } finally {
      mapSetSpy.mockRestore();
    }
  });
});
