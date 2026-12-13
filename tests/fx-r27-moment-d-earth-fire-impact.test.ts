import { describe, expect, it, vi } from 'vitest';
import { BATTLE_STAGE_SLOTS, VIEWPORT, type Point2D } from '../src/render/coords';
import { ELEMENT_COLORS, PALETTE, type ElementId } from '../src/render/palette';
import { BattleVfxDirector } from '../src/render/vfx';
import {
  WARM_IVORY_GLOW,
  drawEarthStrike,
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
  shadowBlur: number;
}

interface RecordedPaint {
  readonly op: 'stroke' | 'fill';
  readonly pathId: number;
  readonly style: string;
  readonly lineWidth: number;
  readonly effectiveAlpha: number;
  readonly pts: readonly Point2D[];
  readonly arcs: ReadonlyArray<{ readonly worldX: number; readonly worldY: number; readonly worldR: number }>;
  readonly ellipses: ReadonlyArray<{
    readonly worldX: number;
    readonly worldY: number;
    readonly worldRx: number;
    readonly worldRy: number;
  }>;
  readonly hadQuad: boolean;
  readonly hadBezier: boolean;
}

interface MomentDRecorder {
  readonly ctx: CanvasRenderingContext2D;
  readonly opNames: string[];
  readonly paints: RecordedPaint[];
  readonly strokes: RecordedPaint[];
  readonly fills: RecordedPaint[];
  readonly worldPts: Point2D[];
  readonly quadCtrlPts: Point2D[];
  readonly bezierCtrlPts: Point2D[];
  readonly arcs: Array<{ readonly worldX: number; readonly worldY: number; readonly worldR: number }>;
  readonly ellipses: Array<{
    readonly worldX: number;
    readonly worldY: number;
    readonly worldRx: number;
    readonly worldRy: number;
  }>;
  readonly rotations: number[];
  readonly lineWidths: number[];
  readonly beziers: () => number;
  readonly quadratics: () => number;
  readonly nonFinite: string[];
  readonly shadowBlurViolations: number[];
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

function createRecorder(minimal = false): MomentDRecorder {
  const opNames: string[] = [];
  const paints: RecordedPaint[] = [];
  const strokes: RecordedPaint[] = [];
  const fills: RecordedPaint[] = [];
  const worldPts: Point2D[] = [];
  const quadCtrlPts: Point2D[] = [];
  const bezierCtrlPts: Point2D[] = [];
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
  const shadowBlurViolations: number[] = [];

  let depth = 0;
  let minDepth = 0;
  let bezierCount = 0;
  let quadCount = 0;
  let pathId = 0;
  let curPathPts: Point2D[] = [];
  let curPathArcs: Array<{ readonly worldX: number; readonly worldY: number; readonly worldR: number }> = [];
  let curPathEllipses: Array<{
    readonly worldX: number;
    readonly worldY: number;
    readonly worldRx: number;
    readonly worldRy: number;
  }> = [];
  let curPathQuad = false;
  let curPathBezier = false;

  let m: AffineMatrix = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };
  let state: CanvasState = {
    fillStyle: PALETTE.inkDeep,
    strokeStyle: PALETTE.inkDeep,
    globalAlpha: 1,
    lineWidth: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
    shadowBlur: 0,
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
    get shadowBlur(): number {
      return state.shadowBlur;
    },
    set shadowBlur(v: number) {
      state.shadowBlur = v;
      if (v > 0) shadowBlurViolations.push(v);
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
      curPathPts = [];
      curPathArcs = [];
      curPathEllipses = [];
      curPathQuad = false;
      curPathBezier = false;
      opNames.push('beginPath');
    },
    closePath() {
      opNames.push('closePath');
    },
    moveTo(x: number, y: number) {
      checkFinite('moveTo', [x, y]);
      const p = toWorld(x, y);
      worldPts.push(p);
      curPathPts.push(p);
      opNames.push('moveTo');
    },
    lineTo(x: number, y: number) {
      checkFinite('lineTo', [x, y]);
      const p = toWorld(x, y);
      worldPts.push(p);
      curPathPts.push(p);
      opNames.push('lineTo');
    },
    arc(x: number, y: number, r: number, sa: number, ea: number) {
      checkFinite('arc', [x, y, r, sa, ea]);
      const c = toWorld(x, y);
      const sf = Math.max(Math.hypot(m.a, m.b), Math.hypot(m.c, m.d));
      const rec = { worldX: c.x, worldY: c.y, worldR: r * sf };
      arcs.push(rec);
      curPathArcs.push(rec);
      opNames.push('arc');
    },
    stroke() {
      lineWidths.push(state.lineWidth);
      const rec: RecordedPaint = {
        op: 'stroke',
        pathId,
        style: state.strokeStyle,
        lineWidth: state.lineWidth,
        effectiveAlpha: state.globalAlpha * parseAlpha(state.strokeStyle),
        pts: curPathPts.slice(),
        arcs: curPathArcs.slice(),
        ellipses: curPathEllipses.slice(),
        hadQuad: curPathQuad,
        hadBezier: curPathBezier,
      };
      paints.push(rec);
      strokes.push(rec);
      opNames.push('stroke');
    },
    fill() {
      const rec: RecordedPaint = {
        op: 'fill',
        pathId,
        style: state.fillStyle,
        lineWidth: state.lineWidth,
        effectiveAlpha: state.globalAlpha * parseAlpha(state.fillStyle),
        pts: curPathPts.slice(),
        arcs: curPathArcs.slice(),
        ellipses: curPathEllipses.slice(),
        hadQuad: curPathQuad,
        hadBezier: curPathBezier,
      };
      paints.push(rec);
      fills.push(rec);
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
      const c = toWorld(x, y);
      const sx = Math.hypot(m.a, m.b);
      const sy = Math.hypot(m.c, m.d);
      const rec = { worldX: c.x, worldY: c.y, worldRx: rx * sx, worldRy: ry * sy };
      ellipses.push(rec);
      curPathEllipses.push(rec);
      opNames.push('ellipse');
    };
    ctxObj.quadraticCurveTo = (cx: number, cy: number, x: number, y: number) => {
      checkFinite('quadraticCurveTo', [cx, cy, x, y]);
      quadCount += 1;
      curPathQuad = true;
      quadCtrlPts.push(toWorld(cx, cy));
      const pt = toWorld(x, y);
      worldPts.push(pt);
      curPathPts.push(pt);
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
      curPathBezier = true;
      bezierCtrlPts.push(toWorld(c1x, c1y), toWorld(c2x, c2y));
      const pt = toWorld(x, y);
      worldPts.push(pt);
      curPathPts.push(pt);
      opNames.push('bezierCurveTo');
    };
    ctxObj.setLineDash = () => {};
    ctxObj.measureText = (t: string) => ({ width: t.length * 10 });
  }

  return {
    ctx: ctxObj as unknown as CanvasRenderingContext2D,
    opNames,
    paints,
    strokes,
    fills,
    worldPts,
    quadCtrlPts,
    bezierCtrlPts,
    arcs,
    ellipses,
    rotations,
    lineWidths,
    beziers: () => bezierCount,
    quadratics: () => quadCount,
    nonFinite,
    shadowBlurViolations,
    saveDepth: () => depth,
    minSaveDepth: () => minDepth,
  };
}

function geometryAndWidthSignature(rec: MomentDRecorder): string {
  const fmt = (n: number): string => (Object.is(n, -0) ? '0.000' : n.toFixed(3));
  return JSON.stringify({
    ops: rec.opNames,
    pts: rec.worldPts.map((p) => `${fmt(p.x)},${fmt(p.y)}`),
    quad: rec.quadCtrlPts.map((p) => `${fmt(p.x)},${fmt(p.y)}`),
    bez: rec.bezierCtrlPts.map((p) => `${fmt(p.x)},${fmt(p.y)}`),
    arcs: rec.arcs.map((a) => `${fmt(a.worldX)},${fmt(a.worldY)},${fmt(a.worldR)}`),
    ell: rec.ellipses.map((e) => `${fmt(e.worldX)},${fmt(e.worldY)},${fmt(e.worldRx)},${fmt(e.worldRy)}`),
    rot: rec.rotations.map((r) => fmt(r)),
    lw: rec.lineWidths.map((w) => fmt(w)),
  });
}

function assertClean(rec: MomentDRecorder, label: string): void {
  expect(rec.saveDepth(), `${label}: balanced save/restore`).toBe(0);
  expect(rec.minSaveDepth(), `${label}: no save underflow`).toBe(0);
  expect(rec.nonFinite, `${label}: zero non-finite coords`).toEqual([]);
  expect(rec.shadowBlurViolations, `${label}: zero shadowBlur`).toEqual([]);
  for (const p of rec.paints) {
    expect(isHexStyle(p.style, '#FFFFFF'), `${label}: zero #FFFFFF`).toBe(false);
    expect(isHexStyle(p.style, '#000000'), `${label}: zero #000000`).toBe(false);
  }
}

function verticalBounds(rec: MomentDRecorder): { readonly minY: number; readonly maxY: number } {
  let minY = Number.POSITIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  for (const p of rec.worldPts) {
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
  }
  for (const a of rec.arcs) {
    if (a.worldY - a.worldR < minY) minY = a.worldY - a.worldR;
    if (a.worldY + a.worldR > maxY) maxY = a.worldY + a.worldR;
  }
  for (const el of rec.ellipses) {
    if (el.worldY - el.worldRy < minY) minY = el.worldY - el.worldRy;
    if (el.worldY + el.worldRy > maxY) maxY = el.worldY + el.worldRy;
  }
  return { minY, maxY };
}

function maxExcursion(rec: MomentDRecorder, cx: number, cy: number): number {
  let maxD = 0;
  for (const p of rec.worldPts) {
    const d = Math.hypot(p.x - cx, p.y - cy);
    if (d > maxD) maxD = d;
  }
  for (const a of rec.arcs) {
    const d = Math.hypot(a.worldX - cx, a.worldY - cy) + a.worldR;
    if (d > maxD) maxD = d;
  }
  for (const el of rec.ellipses) {
    const d = Math.hypot(el.worldX - cx, el.worldY - cy) + Math.max(el.worldRx, el.worldRy);
    if (d > maxD) maxD = d;
  }
  return maxD;
}

function makeEffect(
  element: ElementId,
  overrides: Partial<ElementalEffectView> = {},
): ElementalEffectView {
  const anchor = overrides.isBackRow ? BATTLE_STAGE_SLOTS.foeBackSlots[0]! : BATTLE_STAGE_SLOTS.foeFront;
  return {
    ageMs: 50,
    durationMs: 200,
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
    skillTier: 'light',
    isBackRow: false,
    suppressCoreFlare: false,
    ...overrides,
  };
}

describe('Moment D — Fire Luminous Flame Plume & Earth Seismic Mass (vfxElements.ts)', () => {
  const optsNorm = getElementalDrawOptions(false, false);
  const optsStim = getElementalDrawOptions(false, true);
  const optsRm = getElementalDrawOptions(true, false);

  it('renders an incandescent PALETTE.amberPrimary inner flame-heart fill + PALETTE.amberBright rim stroke in drawElementProjectile("fire") across straight & curved paths with 0 #FFF6DF when suppressed', () => {
    for (const arcCurvature of [0, 28] as const) {
      for (const tier of ['light', 'heavy', 'ultimate'] as const) {
        const eff = makeEffect('fire', {
          skillTier: tier,
          isHeavy: tier !== 'light',
          isDetonate: tier === 'ultimate',
          arcCurvature,
        });

        const rec = createRecorder(false);
        drawElementProjectile(rec.ctx, eff, optsNorm);
        assertClean(rec, `fire proj curv=${arcCurvature} tier=${tier}`);

        // Outer silhouette lifted above muddy terracotta (>= 0.78 * projAlpha)
        const elFireFills = rec.fills.filter((f) => isHexStyle(f.style, PALETTE.elFire));
        expect(elFireFills.length, `fire outer silhouette fill (${tier})`).toBeGreaterThanOrEqual(1);

        // Glowing inner flame heart in PALETTE.amberPrimary nested inside outer plume
        const amberHeartFills = rec.fills.filter((f) => isHexStyle(f.style, PALETTE.amberPrimary));
        expect(
          amberHeartFills.length,
          `fire curv=${arcCurvature} tier=${tier} must emit PALETTE.amberPrimary inner flame-heart fill`,
        ).toBeGreaterThanOrEqual(1);
        expect(
          amberHeartFills[0]!.effectiveAlpha,
          `fire flame heart must shine brighter than outer silhouette (${tier})`,
        ).toBeGreaterThan(elFireFills[0]!.effectiveAlpha);

        // Crisp PALETTE.amberBright leading-edge rim stroke on ALL tiers (light/heavy/ultimate)
        const amberRimStrokes = rec.strokes.filter((s) => isHexStyle(s.style, PALETTE.amberBright));
        expect(
          amberRimStrokes.length,
          `fire curv=${arcCurvature} tier=${tier} must emit PALETTE.amberBright leading-edge rim stroke`,
        ).toBeGreaterThanOrEqual(1);

        // suppressCoreFlare: true emits strictly 0 #FFF6DF while preserving luminous flame heart & rim
        const supRec = createRecorder(false);
        drawElementProjectile(supRec.ctx, { ...eff, suppressCoreFlare: true }, optsNorm);
        assertClean(supRec, `fire suppressed curv=${arcCurvature} tier=${tier}`);
        expect(
          supRec.paints.filter((p) => isHexStyle(p.style, WARM_IVORY_GLOW)),
          `suppressed fire curv=${arcCurvature} tier=${tier} must emit 0 #FFF6DF`,
        ).toHaveLength(0);
        expect(supRec.fills.filter((f) => isHexStyle(f.style, PALETTE.amberPrimary)).length).toBeGreaterThanOrEqual(1);
        expect(supRec.strokes.filter((s) => isHexStyle(s.style, PALETTE.amberBright)).length).toBeGreaterThanOrEqual(1);

        // Minimal Canvas2D stub safety (no bezierCurveTo/quadraticCurveTo/ellipse)
        const minRec = createRecorder(true);
        drawElementProjectile(minRec.ctx, eff, optsNorm);
        assertClean(minRec, `fire minimal curv=${arcCurvature} tier=${tier}`);
        expect(minRec.fills.filter((f) => isHexStyle(f.style, PALETTE.amberPrimary)).length).toBeGreaterThanOrEqual(1);
        expect(minRec.strokes.filter((s) => isHexStyle(s.style, PALETTE.amberBright)).length).toBeGreaterThanOrEqual(1);
      }
    }
  });

  it('preserves fire comfortFills === fullFills, reducedStimulus <= 0.74x stroke attenuation, and frozen geometry + lineWidth across t=0.2..0.7', () => {
    const eff = makeEffect('fire', { skillTier: 'ultimate', isHeavy: true, isDetonate: true });

    // Direct drawElementProjectile parity & attenuation
    const normRec = createRecorder();
    const stimEarly = createRecorder();
    const stimLate = createRecorder();
    drawElementProjectile(normRec.ctx, { ...eff, ageMs: 40, durationMs: 200 }, optsNorm);
    drawElementProjectile(stimEarly.ctx, { ...eff, ageMs: 40, durationMs: 200 }, optsStim);
    drawElementProjectile(stimLate.ctx, { ...eff, ageMs: 140, durationMs: 200 }, optsStim);
    assertClean(stimEarly, 'fire stim early');
    assertClean(stimLate, 'fire stim late');

    expect(stimEarly.fills.length, 'fire reducedStimulus preserves exact comfortFills === fullFills').toBe(
      normRec.fills.length,
    );
    expect(
      geometryAndWidthSignature(stimLate),
      'fire reducedStimulus freezes geometry AND lineWidth identically from t=0.2 to t=0.7',
    ).toBe(geometryAndWidthSignature(stimEarly));

    const maxNonIvoryStroke = (r: MomentDRecorder): number =>
      Math.max(0, ...r.strokes.filter((s) => !isHexStyle(s.style, WARM_IVORY_GLOW)).map((s) => s.effectiveAlpha));
    expect(maxNonIvoryStroke(stimEarly)).toBeLessThanOrEqual(maxNonIvoryStroke(normRec) * 0.74 + 1e-4);

    // End-to-end BattleVfxDirector fire advantage crit comfortFills === fullFills parity
    const fullDir = new BattleVfxDirector({ reducedMotion: false, reducedStimulus: false });
    const comfortDir = new BattleVfxDirector({ reducedMotion: false, reducedStimulus: true });
    const ev = {
      id: 'moment_d_fire_parity',
      kind: 'crit' as const,
      sourceId: 'a0',
      targetId: 'f0',
      value: 48,
      effectiveness: 'advantage' as const,
      label: '48 克▲',
    };
    const ctxArg = {
      sourcePos: BATTLE_STAGE_SLOTS.allyFront,
      targetPos: BATTLE_STAGE_SLOTS.foeFront,
      element: 'fire' as const,
    };
    fullDir.trigger(ev, ctxArg);
    comfortDir.trigger(ev, ctxArg);
    fullDir.update(0.016);
    comfortDir.update(0.016);
    const fullWorld = createRecorder();
    const comfortWorld = createRecorder();
    fullDir.draw(fullWorld.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    comfortDir.draw(comfortWorld.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    expect(comfortWorld.fills.length, 'BattleVfxDirector fire crit comfortFills === fullFills').toBe(
      fullWorld.fills.length,
    );
  });

  it('upgrades drawElementProjectile("earth") with PALETTE.inkDeep-backed tectonic fault, amber fracture ridges, wide faceted trapezoidal monoliths, and dramatic Light->Ultimate escalation bounded inside HUD caps', () => {
    const tierDrawCounts: number[] = [];
    const tierInkBackedFaultLw: number[] = [];

    for (const tier of ['light', 'heavy', 'ultimate'] as const) {
      const eff = makeEffect('earth', {
        ageMs: 65,
        durationMs: 200,
        skillTier: tier,
        isHeavy: tier !== 'light',
        isDetonate: tier === 'ultimate',
      });
      const rec = createRecorder(false);
      drawElementProjectile(rec.ctx, eff, optsNorm);
      assertClean(rec, `earth proj tier=${tier}`);

      // Zero #FFF6DF paints
      expect(rec.paints.filter((p) => isHexStyle(p.style, WARM_IVORY_GLOW))).toHaveLength(0);

      // Bold PALETTE.inkDeep-backed tectonic ground fault line beneath PALETTE.elEarth (+2.4px wider)
      const faultBacking = rec.strokes.find(
        (s, i) =>
          i > 0 &&
          s.pathId === rec.strokes[i - 1]!.pathId &&
          isHexStyle(rec.strokes[i - 1]!.style, PALETTE.inkDeep) &&
          isHexStyle(s.style, PALETTE.elEarth) &&
          rec.strokes[i - 1]!.lineWidth >= s.lineWidth + 2.4 - 1e-4,
      );
      expect(faultBacking, `earth proj ${tier} must back elEarth fault with wider PALETTE.inkDeep (+2.4px)`).toBeDefined();
      tierInkBackedFaultLw.push(faultBacking!.lineWidth);

      // Faceted trapezoidal monolith slabs (>= 5 vertices each, dual-tone elEarth + inkMid fills, inkDeep outline, amberBright fracture rim)
      const expectedSlabs = tier === 'ultimate' ? 5 : tier === 'heavy' ? 4 : 3;
      const trapezoidalSlabs = rec.fills.filter(
        (f) => f.pts.length >= 6 && (isHexStyle(f.style, PALETTE.elEarth) || isHexStyle(f.style, PALETTE.inkMid)),
      );
      expect(
        trapezoidalSlabs.length,
        `earth proj ${tier} must render ${expectedSlabs} chiseled trapezoidal monolith slabs (>=6 pts)`,
      ).toBeGreaterThanOrEqual(expectedSlabs);

      // Shaded inner basalt facet fills (2 fills per slab -> >= 2 * expectedSlabs total fills)
      expect(
        rec.fills.length,
        `earth proj ${tier} must render dual-tone faceted stone slabs (>= 2 fills per monolith)`,
      ).toBeGreaterThanOrEqual(expectedSlabs * 2);

      // Heavy PALETTE.inkDeep outline on monoliths + crisp PALETTE.amberBright fracture rim highlights
      const inkOutlines = rec.strokes.filter((s) => s.pts.length >= 6 && isHexStyle(s.style, PALETTE.inkDeep));
      const amberRidges = rec.strokes.filter((s) => isHexStyle(s.style, PALETTE.amberBright));
      expect(inkOutlines.length, `earth proj ${tier} monoliths outlined in PALETTE.inkDeep`).toBeGreaterThanOrEqual(
        expectedSlabs,
      );
      expect(amberRidges.length, `earth proj ${tier} emits PALETTE.amberBright fracture rims`).toBeGreaterThanOrEqual(
        expectedSlabs + 1,
      );

      tierDrawCounts.push(rec.strokes.length + rec.fills.length);
    }

    // Strict dramatic Light < Heavy < Ultimate escalation
    expect(tierDrawCounts[0]!).toBeLessThan(tierDrawCounts[1]!);
    expect(tierDrawCounts[1]!).toBeLessThan(tierDrawCounts[2]!);
    expect(tierInkBackedFaultLw[0]!).toBeLessThan(tierInkBackedFaultLw[2]!);

    // HUD clearance caps on both back-row and front-row (even at scale = 3.0)
    for (const isBackRow of [false, true] as const) {
      const target = isBackRow ? BATTLE_STAGE_SLOTS.foeBackSlots[0]! : BATTLE_STAGE_SLOTS.foeFront;
      const giantEff = makeEffect('earth', {
        x: target.x,
        y: target.y,
        isBackRow,
        scale: 3.0,
        skillTier: 'ultimate',
        isHeavy: true,
        isDetonate: true,
      });
      const rec = createRecorder(false);
      drawElementProjectile(rec.ctx, giantEff, optsNorm);
      assertClean(rec, `earth proj giant back=${String(isBackRow)}`);
      const { minY, maxY } = verticalBounds(rec);
      if (isBackRow) {
        expect(minY, 'earth back-row projectile must clear [J]/[K] y=288').toBeGreaterThan(288);
        expect(maxY, 'earth back-row projectile must clear mini-plate y=384').toBeLessThan(384);
      } else {
        expect(minY, 'earth front-row projectile must clear foePrimaryPlate y=219').toBeGreaterThan(219);
        expect(maxY, 'earth front-row projectile must clear target-lock y=382').toBeLessThan(382);
      }
    }

    // reducedStimulus freeze (geometry + lineWidth), stroke <= 0.74x, fill parity, minimal mock safety
    const earthUlt = makeEffect('earth', { skillTier: 'ultimate', isHeavy: true, isDetonate: true });
    const normRec = createRecorder(false);
    const stimEarly = createRecorder(false);
    const stimLate = createRecorder(false);
    const minRec = createRecorder(true);
    drawElementProjectile(normRec.ctx, { ...earthUlt, ageMs: 40, durationMs: 200 }, optsNorm);
    drawElementProjectile(stimEarly.ctx, { ...earthUlt, ageMs: 40, durationMs: 200 }, optsStim);
    drawElementProjectile(stimLate.ctx, { ...earthUlt, ageMs: 140, durationMs: 200 }, optsStim);
    drawElementProjectile(minRec.ctx, { ...earthUlt, ageMs: 65, durationMs: 200, arcCurvature: 26 }, optsNorm);
    assertClean(minRec, 'earth proj minimal curved');
    expect(stimEarly.fills.length).toBe(normRec.fills.length);
    expect(geometryAndWidthSignature(stimLate)).toBe(geometryAndWidthSignature(stimEarly));
    const maxStroke = (r: MomentDRecorder) => Math.max(0, ...r.strokes.map((s) => s.effectiveAlpha));
    expect(maxStroke(stimEarly)).toBeLessThanOrEqual(maxStroke(normRec) * 0.74 + 1e-4);
  });

  it('upgrades drawEarthStrike with heavy PALETTE.inkDeep fissure & monolith borders, faceted basalt bevels, dramatic Light->Ultimate escalation, strict HUD bounds, and zero cache churn', () => {
    const tierDrawCounts: number[] = [];

    for (const tier of ['light', 'heavy', 'ultimate'] as const) {
      const eff = makeEffect('earth', {
        skillTier: tier,
        isHeavy: tier === 'ultimate',
        isDetonate: tier === 'ultimate',
      });
      const rec = createRecorder(false);
      drawEarthStrike(rec.ctx, eff, 0.2, 0.55, 0.92, optsNorm);
      assertClean(rec, `earth strike tier=${tier}`);

      // Strictly angular: 0 bezierCurveTo / 0 quadraticCurveTo, 0 #FFF6DF
      expect(rec.beziers(), `drawEarthStrike(${tier}) emits 0 bezierCurveTo`).toBe(0);
      expect(rec.quadratics(), `drawEarthStrike(${tier}) emits 0 quadraticCurveTo`).toBe(0);
      expect(rec.paints.filter((p) => isHexStyle(p.style, WARM_IVORY_GLOW))).toHaveLength(0);

      // Plunging monolith backed by heavy PALETTE.inkDeep border beneath PALETTE.elEarth
      const monoInkBacked = rec.strokes.some(
        (s, i) =>
          i > 0 &&
          s.pts.length === 5 &&
          s.pathId === rec.strokes[i - 1]!.pathId &&
          isHexStyle(rec.strokes[i - 1]!.style, PALETTE.inkDeep) &&
          isHexStyle(s.style, PALETTE.elEarth) &&
          rec.strokes[i - 1]!.lineWidth >= s.lineWidth + 2.0 - 1e-4,
      );
      expect(monoInkBacked, `drawEarthStrike(${tier}) monolith must have heavy PALETTE.inkDeep border`).toBe(true);

      // Radiating ground fissures backed by wider PALETTE.inkDeep beneath PALETTE.elEarth on the exact same pathId
      const inkBackedCracks = rec.strokes.filter(
        (s, i) =>
          i > 0 &&
          s.pts.length === 4 &&
          s.pathId === rec.strokes[i - 1]!.pathId &&
          isHexStyle(rec.strokes[i - 1]!.style, PALETTE.inkDeep) &&
          isHexStyle(s.style, PALETTE.elEarth) &&
          rec.strokes[i - 1]!.lineWidth >= s.lineWidth + 2.2 - 1e-4,
      );
      const expectedCracks = tier === 'ultimate' ? 8 : tier === 'heavy' ? 6 : 5;
      expect(
        inkBackedCracks.length,
        `drawEarthStrike(${tier}) must draw ${expectedCracks} inkDeep-backed basalt fissures`,
      ).toBeGreaterThanOrEqual(expectedCracks);

      // Flank pillars are chiseled trapezoidal monoliths (>= 5 pts) with sunlit PALETTE.amberBright bevel rims
      const expectedFlanks = tier === 'ultimate' ? 4 : 2;
      const flankMonoliths = rec.fills.filter(
        (f) => f.pts.length >= 5 && (isHexStyle(f.style, PALETTE.elEarth) || isHexStyle(f.style, PALETTE.amberMuted)),
      );
      expect(
        flankMonoliths.length,
        `drawEarthStrike(${tier}) must render ${expectedFlanks} chiseled trapezoidal flank monoliths`,
      ).toBeGreaterThanOrEqual(expectedFlanks);

      const amberBevels = rec.strokes.filter((s) => isHexStyle(s.style, PALETTE.amberBright));
      // 3 vertical crush lines + monolith crown bevel + flank monolith bevels
      expect(
        amberBevels.length,
        `drawEarthStrike(${tier}) must emit sunlit PALETTE.amberBright bevel ridges`,
      ).toBeGreaterThanOrEqual(3 + 1 + expectedFlanks);

      tierDrawCounts.push(rec.strokes.length + rec.fills.length);
    }

    expect(tierDrawCounts[0]!).toBeLessThan(tierDrawCounts[1]!);
    expect(tierDrawCounts[1]!).toBeLessThan(tierDrawCounts[2]!);

    // Extreme scale = 3.0 HUD & radial excursion caps across front & back rows
    for (const anchor of [BATTLE_STAGE_SLOTS.foeFront, ...BATTLE_STAGE_SLOTS.foeBackSlots, BATTLE_STAGE_SLOTS.allyBackSlots[1]]) {
      const isBackRow = anchor.x <= 320 || anchor.x >= 900;
      const giantEff = makeEffect('earth', {
        x: anchor.x,
        y: anchor.y,
        isBackRow,
        scale: 3.0,
        skillTier: 'ultimate',
        isHeavy: true,
        isDetonate: true,
      });
      const rec = createRecorder(false);
      rec.ctx.save();
      rec.ctx.translate(anchor.x, anchor.y);
      drawEarthStrike(rec.ctx, giantEff, 0.05, 1.0, 0.95, optsNorm);
      rec.ctx.restore();
      assertClean(rec, `earth strike giant (${anchor.x},${anchor.y})`);

      expect(maxExcursion(rec, anchor.x, anchor.y)).toBeLessThanOrEqual(isBackRow ? 84 : 114);
      const { minY, maxY } = verticalBounds(rec);
      if (anchor.x >= 900) {
        expect(minY, 'earth back-row strike clears [J]/[K] y=288').toBeGreaterThan(288);
        expect(maxY, 'earth back-row strike clears mini-plate y=384').toBeLessThan(384);
      } else if (anchor.x <= 320) {
        expect(maxY, 'earth allyBack[1] strike clears [3] badge y=370').toBeLessThan(370);
      } else {
        expect(minY, 'earth front-row strike clears foePrimaryPlate y=219').toBeGreaterThan(219);
        expect(maxY, 'earth front-row strike clears target-lock y=382').toBeLessThan(382);
      }
    }

    // reducedMotion fill alpha <= 0.25 & 0 ivory; reducedStimulus freeze + <= 0.74x strokes + minimal mock safety + 0 Map.set churn
    const ultEff = makeEffect('earth', { skillTier: 'ultimate', isHeavy: true, isDetonate: true });
    const rmRec = createRecorder(false);
    drawEarthStrike(rmRec.ctx, ultEff, 0.2, 0.6, 1.0, optsRm);
    assertClean(rmRec, 'earth strike reducedMotion');
    for (const f of rmRec.fills) {
      expect(f.effectiveAlpha, 'reducedMotion drawEarthStrike fill <= 0.25').toBeLessThanOrEqual(0.25 + 1e-4);
    }

    const stimEarly = createRecorder(false);
    const stimLate = createRecorder(false);
    const normRec = createRecorder(false);
    drawEarthStrike(normRec.ctx, ultEff, 0.2, 0.5, 0.95, optsNorm);
    drawEarthStrike(stimEarly.ctx, ultEff, 0.2, 0.488, 0.95, optsStim);
    drawEarthStrike(stimLate.ctx, ultEff, 0.7, 0.973, 0.45, optsStim);
    expect(stimEarly.fills.length).toBe(normRec.fills.length);
    expect(geometryAndWidthSignature(stimLate)).toBe(geometryAndWidthSignature(stimEarly));
    const maxStroke = (r: MomentDRecorder) => Math.max(0, ...r.strokes.map((s) => s.effectiveAlpha));
    expect(maxStroke(stimEarly)).toBeLessThanOrEqual(maxStroke(normRec) * 0.74 + 1e-4);

    const minRec = createRecorder(true);
    drawEarthStrike(minRec.ctx, ultEff, 0.2, 0.6, 0.95, optsNorm);
    assertClean(minRec, 'earth strike minimal mock');
    expect(minRec.paints.length).toBeGreaterThan(10);

    // Zero Tier-2 WITH_ALPHA_CACHE Map.set churn after warm-up
    const warm = createRecorder(false);
    for (const opts of [optsNorm, optsStim, optsRm] as readonly ElementalDrawOptions[]) {
      drawElementProjectile(warm.ctx, makeEffect('fire', { skillTier: 'ultimate', isDetonate: true }), opts);
      drawElementProjectile(warm.ctx, ultEff, opts);
      drawEarthStrike(warm.ctx, ultEff, 0.2, 0.6, 0.95, opts);
    }
    const mapSetSpy = vi.spyOn(Map.prototype, 'set');
    try {
      const hot = createRecorder(false);
      for (const opts of [optsNorm, optsStim, optsRm] as readonly ElementalDrawOptions[]) {
        drawElementProjectile(hot.ctx, makeEffect('fire', { skillTier: 'ultimate', isDetonate: true }), opts);
        drawElementProjectile(hot.ctx, ultEff, opts);
        drawEarthStrike(hot.ctx, ultEff, 0.2, 0.6, 0.95, opts);
      }
      expect(mapSetSpy, 'Moment D colors must stay 100% Tier-1 PALETTE_ALPHA_TABLES (0 Map.set churn)').not.toHaveBeenCalled();
    } finally {
      mapSetSpy.mockRestore();
    }
  });
});
