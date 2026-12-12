import { describe, expect, it } from 'vitest';
import { BATTLE_STAGE_SLOTS, VIEWPORT, type Point2D } from '../src/render/coords';
import { PALETTE } from '../src/render/palette';
import { BattleVfxDirector, VFX_TIMING_MS } from '../src/render/vfx';
import type { BattleEventKind, BattleEventView } from '../src/ui/viewModel';

interface InternalStageEffect {
  kind: string;
  ageMs: number;
  durationMs: number;
  x: number;
  y: number;
  auxX: number;
  auxY: number;
  scale: number;
  angle: number;
  targetId: string | null;
  isBackRow?: boolean;
  suppressCoreFlare?: boolean;
}

interface InternalUnitHitFlash {
  unitId: string;
  ageMs: number;
  durationMs: number;
  isMultiHit?: boolean;
}

interface DirectorInternals {
  stageEffects: InternalStageEffect[];
  hitFlashes: InternalUnitHitFlash[];
  activeParticleCount: number;
  particles: Array<{ active: boolean }>;
  elapsedClockMs: number;
  lastShownGlobalFlashClockMs: number;
  globalFlashBeatAnchorMs: number;
  lastShownImpactFlashClockMs: number;
  lastShownUnitHitFlashMs: Map<string, number>;
}

interface Affine2D {
  readonly a: number;
  readonly b: number;
  readonly c: number;
  readonly d: number;
  readonly e: number;
  readonly f: number;
}

interface RecordedArc {
  readonly worldX: number;
  readonly worldY: number;
  readonly worldRadiusX: number;
  readonly worldRadiusY: number;
  readonly startAngle: number;
  readonly endAngle: number;
}

interface RecordedSeg {
  readonly x0: number;
  readonly y0: number;
  readonly x1: number;
  readonly y1: number;
}

interface RecordedPaint {
  readonly op: 'stroke' | 'fill' | 'fillRect' | 'strokeRect';
  readonly style: string;
  readonly globalAlpha: number;
  readonly effectiveAlpha: number;
  readonly lineWidth: number;
  readonly lineCap: CanvasLineCap;
  readonly lineJoin: CanvasLineJoin;
  readonly minX: number;
  readonly maxX: number;
  readonly minY: number;
  readonly maxY: number;
  readonly arcs: readonly RecordedArc[];
  readonly segs: readonly RecordedSeg[];
}

interface AuditRecorder {
  readonly ctx: CanvasRenderingContext2D;
  readonly paints: RecordedPaint[];
  readonly strokes: RecordedPaint[];
  readonly fills: RecordedPaint[];
  readonly nonFiniteCalls: string[];
  readonly domainViolations: string[];
  readonly blurGlowWrites: number[];
  readonly saveDepth: () => number;
}

function getInternals(dir: BattleVfxDirector): DirectorInternals {
  return dir as unknown as DirectorInternals;
}

function isolateStageKind(dir: BattleVfxDirector, kind: string): InternalStageEffect[] {
  const internals = getInternals(dir);
  internals.stageEffects = internals.stageEffects.filter((fx) => fx.kind === kind);
  internals.activeParticleCount = 0;
  for (const p of internals.particles) {
    if (p !== undefined) {
      p.active = false;
    }
  }
  return internals.stageEffects;
}

function makeEvent(
  overrides: Partial<BattleEventView> & { readonly id: string; readonly kind: BattleEventKind },
): BattleEventView {
  return {
    sourceId: 'ally_1',
    targetId: 'foe_1',
    value: 76,
    effectiveness: 'neutral',
    label: '',
    ...overrides,
  };
}

function parseColorAlpha(style: string): number {
  const m = /rgba\(\s*[\d.]+\s*,\s*[\d.]+\s*,\s*[\d.]+\s*,\s*([\d.]+)\s*\)/i.exec(style);
  return m?.[1] !== undefined ? Number(m[1]) : 1;
}

function hexToRgbTuple(hex: string): readonly [number, number, number] {
  const clean = hex.replace('#', '');
  return [
    Number.parseInt(clean.slice(0, 2), 16),
    Number.parseInt(clean.slice(2, 4), 16),
    Number.parseInt(clean.slice(4, 6), 16),
  ] as const;
}

function isColorToken(style: string, hex: string): boolean {
  const norm = style.trim().toLowerCase().replace(/\s+/g, '');
  if (norm === hex.toLowerCase()) return true;
  const rgb = /^rgba?\((\d+),(\d+),(\d+)/.exec(norm);
  if (rgb?.[1] !== undefined && rgb[2] !== undefined && rgb[3] !== undefined) {
    const [r, g, b] = hexToRgbTuple(hex);
    return Number(rgb[1]) === r && Number(rgb[2]) === g && Number(rgb[3]) === b;
  }
  return false;
}

function isWarmIvoryOrWhite(style: string): boolean {
  return isColorToken(style, '#FFF6DF') || isColorToken(style, '#FFFFFF');
}

function createAuditRecorder(): AuditRecorder {
  let fillStyle: string = PALETTE.inkDeep;
  let strokeStyle: string = PALETTE.inkDeep;
  let globalAlpha = 1;
  let lineWidth = 1;
  let lineCap: CanvasLineCap = 'butt';
  let lineJoin: CanvasLineJoin = 'miter';
  let miterLimit = 10;
  let blurVal = 0;
  let depth = 0;
  let tf: Affine2D = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };
  const stack: Array<{
    fillStyle: string;
    strokeStyle: string;
    globalAlpha: number;
    lineWidth: number;
    lineCap: CanvasLineCap;
    lineJoin: CanvasLineJoin;
    miterLimit: number;
    tf: Affine2D;
  }> = [];

  let curX = 0;
  let curY = 0;
  let hasCur = false;
  let pathMinX = Infinity;
  let pathMaxX = -Infinity;
  let pathMinY = Infinity;
  let pathMaxY = -Infinity;
  let hasPathPoints = false;
  let segs: RecordedSeg[] = [];
  let arcs: RecordedArc[] = [];
  let localSubpaths: Point2D[][] = [];
  let currentSubpath: Point2D[] | null = null;

  const paints: RecordedPaint[] = [];
  const strokes: RecordedPaint[] = [];
  const fills: RecordedPaint[] = [];
  const nonFiniteCalls: string[] = [];
  const domainViolations: string[] = [];
  const blurGlowWrites: number[] = [];

  const checkFinite = (label: string, vals: readonly number[]): void => {
    for (let i = 0; i < vals.length; i += 1) {
      if (!Number.isFinite(vals[i])) {
        nonFiniteCalls.push(`${label}[${i}]=${String(vals[i])}`);
      }
    }
  };

  const toWorld = (lx: number, ly: number): Point2D => ({
    x: tf.a * lx + tf.c * ly + tf.e,
    y: tf.b * lx + tf.d * ly + tf.f,
  });

  const trackWorldPt = (w: Point2D): void => {
    if (w.x < pathMinX) pathMinX = w.x;
    if (w.x > pathMaxX) pathMaxX = w.x;
    if (w.y < pathMinY) pathMinY = w.y;
    if (w.y > pathMaxY) pathMaxY = w.y;
    hasPathPoints = true;
  };

  const resetPath = (): void => {
    pathMinX = Infinity;
    pathMaxX = -Infinity;
    pathMinY = Infinity;
    pathMaxY = -Infinity;
    hasPathPoints = false;
    hasCur = false;
    segs = [];
    arcs = [];
    localSubpaths = [];
    currentSubpath = null;
  };

  const ctx = {
    get fillStyle(): string {
      return fillStyle;
    },
    set fillStyle(v: string) {
      fillStyle = String(v);
    },
    get strokeStyle(): string {
      return strokeStyle;
    },
    set strokeStyle(v: string) {
      strokeStyle = String(v);
    },
    get globalAlpha(): number {
      return globalAlpha;
    },
    set globalAlpha(v: number) {
      checkFinite('globalAlpha', [v]);
      if (v < 0 || v > 1) domainViolations.push(`globalAlpha=${v}`);
      globalAlpha = v;
    },
    get lineWidth(): number {
      return lineWidth;
    },
    set lineWidth(v: number) {
      checkFinite('lineWidth', [v]);
      if (v <= 0) domainViolations.push(`lineWidth=${v}`);
      lineWidth = v;
    },
    get shadowBlur(): number {
      return blurVal;
    },
    set shadowBlur(v: number) {
      checkFinite('shadowBlur', [v]);
      blurVal = v;
      if (v > 0) blurGlowWrites.push(v);
    },
    get lineCap(): CanvasLineCap {
      return lineCap;
    },
    set lineCap(v: CanvasLineCap) {
      lineCap = v;
    },
    get lineJoin(): CanvasLineJoin {
      return lineJoin;
    },
    set lineJoin(v: CanvasLineJoin) {
      lineJoin = v;
    },
    get miterLimit(): number {
      return miterLimit;
    },
    set miterLimit(v: number) {
      checkFinite('miterLimit', [v]);
      if (v <= 0) domainViolations.push(`miterLimit=${v}`);
      miterLimit = v;
    },
    font: '12px sans-serif',
    textAlign: 'center',
    textBaseline: 'middle',
    save(): void {
      depth += 1;
      stack.push({
        fillStyle,
        strokeStyle,
        globalAlpha,
        lineWidth,
        lineCap,
        lineJoin,
        miterLimit,
        tf: { ...tf },
      });
    },
    restore(): void {
      depth -= 1;
      const top = stack.pop();
      if (top !== undefined) {
        fillStyle = top.fillStyle;
        strokeStyle = top.strokeStyle;
        globalAlpha = top.globalAlpha;
        lineWidth = top.lineWidth;
        lineCap = top.lineCap;
        lineJoin = top.lineJoin;
        miterLimit = top.miterLimit;
        tf = top.tf;
      }
    },
    translate(x: number, y: number): void {
      checkFinite('translate', [x, y]);
      tf = {
        ...tf,
        e: tf.a * x + tf.c * y + tf.e,
        f: tf.b * x + tf.d * y + tf.f,
      };
    },
    scale(sx: number, sy: number): void {
      checkFinite('scale', [sx, sy]);
      tf = {
        a: tf.a * sx,
        b: tf.b * sx,
        c: tf.c * sy,
        d: tf.d * sy,
        e: tf.e,
        f: tf.f,
      };
    },
    rotate(rad: number): void {
      checkFinite('rotate', [rad]);
      const cos = Math.cos(rad);
      const sin = Math.sin(rad);
      tf = {
        a: tf.a * cos + tf.c * sin,
        b: tf.b * cos + tf.d * sin,
        c: tf.c * cos - tf.a * sin,
        d: tf.d * cos - tf.b * sin,
        e: tf.e,
        f: tf.f,
      };
    },
    beginPath(): void {
      resetPath();
    },
    closePath(): void {},
    moveTo(x: number, y: number): void {
      checkFinite('moveTo', [x, y]);
      const w = toWorld(x, y);
      trackWorldPt(w);
      curX = w.x;
      curY = w.y;
      hasCur = true;
      currentSubpath = [{ x, y }];
      localSubpaths.push(currentSubpath);
    },
    lineTo(x: number, y: number): void {
      checkFinite('lineTo', [x, y]);
      const w = toWorld(x, y);
      trackWorldPt(w);
      if (hasCur) {
        segs.push({ x0: curX, y0: curY, x1: w.x, y1: w.y });
      }
      curX = w.x;
      curY = w.y;
      hasCur = true;
      if (currentSubpath === null) {
        currentSubpath = [{ x, y }];
        localSubpaths.push(currentSubpath);
      } else {
        currentSubpath.push({ x, y });
      }
    },
    arc(x: number, y: number, r: number, startAngle: number, endAngle: number): void {
      checkFinite('arc', [x, y, r, startAngle, endAngle]);
      if (r < 0) domainViolations.push(`arc negative r=${r}`);
      const center = toWorld(x, y);
      const sx = Math.hypot(tf.a, tf.c);
      const sy = Math.hypot(tf.b, tf.d);
      arcs.push({
        worldX: center.x,
        worldY: center.y,
        worldRadiusX: r * sx,
        worldRadiusY: r * sy,
        startAngle,
        endAngle,
      });
      const steps = 32;
      for (let i = 0; i <= steps; i += 1) {
        const ang = startAngle + ((endAngle - startAngle) * i) / steps;
        trackWorldPt(toWorld(x + Math.cos(ang) * r, y + Math.sin(ang) * r));
      }
    },
    ellipse(
      x: number,
      y: number,
      rx: number,
      ry: number,
      rot: number,
      startAngle: number,
      endAngle: number,
    ): void {
      checkFinite('ellipse', [x, y, rx, ry, rot, startAngle, endAngle]);
      const cr = Math.cos(rot);
      const sr = Math.sin(rot);
      const steps = 32;
      for (let i = 0; i <= steps; i += 1) {
        const ang = startAngle + ((endAngle - startAngle) * i) / steps;
        const lx = Math.cos(ang) * rx;
        const ly = Math.sin(ang) * ry;
        trackWorldPt(toWorld(x + lx * cr - ly * sr, y + lx * sr + ly * cr));
      }
    },
    quadraticCurveTo(cpx: number, cpy: number, x: number, y: number): void {
      checkFinite('quadraticCurveTo', [cpx, cpy, x, y]);
      trackWorldPt(toWorld(cpx, cpy));
      trackWorldPt(toWorld(x, y));
    },
    bezierCurveTo(
      cp1x: number,
      cp1y: number,
      cp2x: number,
      cp2y: number,
      x: number,
      y: number,
    ): void {
      checkFinite('bezierCurveTo', [cp1x, cp1y, cp2x, cp2y, x, y]);
      trackWorldPt(toWorld(cp1x, cp1y));
      trackWorldPt(toWorld(cp2x, cp2y));
      trackWorldPt(toWorld(x, y));
    },
    stroke(): void {
      if (!hasPathPoints) return;
      const scaleX = Math.hypot(tf.a, tf.c);
      const scaleY = Math.hypot(tf.b, tf.d);
      const halfLwX = lineWidth * scaleX * 0.5;
      const halfLwY = lineWidth * scaleY * 0.5;
      let strokeMinX = pathMinX - halfLwX;
      let strokeMaxX = pathMaxX + halfLwX;
      let strokeMinY = pathMinY - halfLwY;
      let strokeMaxY = pathMaxY + halfLwY;

      if (lineJoin === 'miter') {
        const localHalfLw = lineWidth * 0.5;
        for (const poly of localSubpaths) {
          for (let i = 1; i + 1 < poly.length; i += 1) {
            const p0 = poly[i - 1]!;
            const p1 = poly[i]!;
            const p2 = poly[i + 1]!;
            const ux0 = p0.x - p1.x;
            const uy0 = p0.y - p1.y;
            const vx0 = p2.x - p1.x;
            const vy0 = p2.y - p1.y;
            const lu = Math.hypot(ux0, uy0);
            const lv = Math.hypot(vx0, vy0);
            if (lu < 1e-6 || lv < 1e-6) continue;
            const ux = ux0 / lu;
            const uy = uy0 / lu;
            const vx = vx0 / lv;
            const vy = vy0 / lv;
            const cosTheta = Math.max(-1, Math.min(1, ux * vx + uy * vy));
            const sinHalf = Math.sqrt(Math.max(0, (1 - cosTheta) * 0.5));
            const bx = -(ux + vx);
            const by = -(uy + vy);
            const bl = Math.hypot(bx, by);
            if (sinHalf > 1e-6 && bl > 1e-6 && 1 / sinHalf <= miterLimit) {
              const miterDist = localHalfLw / sinHalf;
              const mw = toWorld(p1.x + (bx / bl) * miterDist, p1.y + (by / bl) * miterDist);
              if (mw.x < strokeMinX) strokeMinX = mw.x;
              if (mw.x > strokeMaxX) strokeMaxX = mw.x;
              if (mw.y < strokeMinY) strokeMinY = mw.y;
              if (mw.y > strokeMaxY) strokeMaxY = mw.y;
            }
          }
        }
      }

      const rec: RecordedPaint = {
        op: 'stroke',
        style: strokeStyle,
        globalAlpha,
        effectiveAlpha: globalAlpha * parseColorAlpha(strokeStyle),
        lineWidth,
        lineCap,
        lineJoin,
        minX: strokeMinX,
        maxX: strokeMaxX,
        minY: strokeMinY,
        maxY: strokeMaxY,
        arcs: arcs.slice(),
        segs: segs.slice(),
      };
      paints.push(rec);
      strokes.push(rec);
    },
    fill(): void {
      if (!hasPathPoints) return;
      const rec: RecordedPaint = {
        op: 'fill',
        style: fillStyle,
        globalAlpha,
        effectiveAlpha: globalAlpha * parseColorAlpha(fillStyle),
        lineWidth,
        lineCap,
        lineJoin,
        minX: pathMinX,
        maxX: pathMaxX,
        minY: pathMinY,
        maxY: pathMaxY,
        arcs: arcs.slice(),
        segs: segs.slice(),
      };
      paints.push(rec);
      fills.push(rec);
    },
    fillRect(x: number, y: number, w: number, h: number): void {
      checkFinite('fillRect', [x, y, w, h]);
      const p0 = toWorld(x, y);
      const p1 = toWorld(x + w, y + h);
      const rec: RecordedPaint = {
        op: 'fillRect',
        style: fillStyle,
        globalAlpha,
        effectiveAlpha: globalAlpha * parseColorAlpha(fillStyle),
        lineWidth,
        lineCap,
        lineJoin,
        minX: Math.min(p0.x, p1.x),
        maxX: Math.max(p0.x, p1.x),
        minY: Math.min(p0.y, p1.y),
        maxY: Math.max(p0.y, p1.y),
        arcs: [],
        segs: [],
      };
      paints.push(rec);
      fills.push(rec);
    },
    strokeRect(x: number, y: number, w: number, h: number): void {
      checkFinite('strokeRect', [x, y, w, h]);
      const halfLwX = lineWidth * Math.hypot(tf.a, tf.c) * 0.5;
      const halfLwY = lineWidth * Math.hypot(tf.b, tf.d) * 0.5;
      const p0 = toWorld(x, y);
      const p1 = toWorld(x + w, y + h);
      const rec: RecordedPaint = {
        op: 'strokeRect',
        style: strokeStyle,
        globalAlpha,
        effectiveAlpha: globalAlpha * parseColorAlpha(strokeStyle),
        lineWidth,
        lineCap,
        lineJoin,
        minX: Math.min(p0.x, p1.x) - halfLwX,
        maxX: Math.max(p0.x, p1.x) + halfLwX,
        minY: Math.min(p0.y, p1.y) - halfLwY,
        maxY: Math.max(p0.y, p1.y) + halfLwY,
        arcs: [],
        segs: [],
      };
      paints.push(rec);
      strokes.push(rec);
    },
    setLineDash(): void {},
    clearRect(): void {},
    fillText(): void {},
    strokeText(): void {},
    measureText(text: string): { width: number } {
      return { width: text.length * 10 };
    },
    rect(): void {},
    roundRect(): void {},
    clip(): void {},
    setTransform(): void {},
    resetTransform(): void {},
    drawImage(): void {},
    createLinearGradient: () => ({ addColorStop: () => {} }),
    createRadialGradient: () => ({ addColorStop: () => {} }),
  } as unknown as CanvasRenderingContext2D;

  return {
    ctx,
    paints,
    strokes,
    fills,
    nonFiniteCalls,
    domainViolations,
    blurGlowWrites,
    saveDepth: () => depth,
  };
}

function assertCleanRecorder(rec: AuditRecorder, label: string): void {
  expect(rec.nonFiniteCalls, `${label}: zero non-finite canvas args`).toEqual([]);
  expect(rec.domainViolations, `${label}: zero canvas domain violations`).toEqual([]);
  expect(rec.blurGlowWrites, `${label}: zero blur-glow writes`).toEqual([]);
  expect(rec.saveDepth(), `${label}: balanced save/restore`).toBe(0);
}

function getBindAttemptWings(rec: AuditRecorder): RecordedPaint[] {
  return rec.strokes.filter((s) => s.arcs.length === 0 && s.segs.length >= 6);
}

describe('[R42-1a][P1] triggerBindAttempt <3Hz flash throttle, steady-state reducedStimulus freeze, and retroactive suppression', () => {
  it('(i) stamps suppressCoreFlare=true when triggered at t=150ms after crit, shield_break, or recordExternalFlash(0), dimming wings & skipping PALETTE.textPrimary inner wing highlight while leaving >=340ms unsuppressed and not poisoning flash clock', () => {
    // Baseline fresh unsuppressed bind_attempt at lock-hold (ageMs = 0.65 * duration)
    const freshDir = new BattleVfxDirector({ maxParticles: 0 });
    freshDir.trigger(makeEvent({ id: 'r42_1a_fresh', kind: 'bind_attempt', targetId: 'foe_1' }), {
      targetPos: BATTLE_STAGE_SLOTS.foeFront,
      bindChancePct: 76,
    });
    const freshFx = isolateStageKind(freshDir, 'bind_attempt')[0]!;
    expect(freshFx.suppressCoreFlare).toBe(false);
    freshFx.ageMs = freshFx.durationMs * 0.65;
    const freshRec = createAuditRecorder();
    freshDir.draw(freshRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    assertCleanRecorder(freshRec, 'fresh unsuppressed bind_attempt');
    const freshWings = getBindAttemptWings(freshRec);
    expect(freshWings.some((s) => isColorToken(s.style, PALETTE.textPrimary))).toBe(true);
    const freshAmberWing = freshWings.find((s) => isColorToken(s.style, PALETTE.amberBright))!;
    expect(freshAmberWing).toBeDefined();

    const triggerPriorFlash = (dir: BattleVfxDirector, kind: 'crit' | 'shield_break' | 'external'): void => {
      if (kind === 'external') {
        dir.recordExternalFlash(0);
        return;
      }
      dir.trigger(makeEvent({ id: `r42_1a_prior_${kind}`, kind, targetId: 'foe_1', value: 84 }), {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'fire',
      });
    };

    for (const priorKind of ['crit', 'shield_break', 'external'] as const) {
      for (const slot of [
        { label: 'foeFront', pos: BATTLE_STAGE_SLOTS.foeFront },
        { label: 'foeBack0', pos: BATTLE_STAGE_SLOTS.foeBackSlots[0] },
      ] as const) {
        const dir = new BattleVfxDirector({ maxParticles: 0 });
        triggerPriorFlash(dir, priorKind);
        dir.update(0.15); // t = 150ms (strictly inside (30ms, 334ms) refractory window)

        dir.trigger(makeEvent({ id: `r42_1a_ba_${priorKind}_${slot.label}`, kind: 'bind_attempt', targetId: 'foe_1' }), {
          targetPos: slot.pos,
          bindChancePct: 76,
        });
        const baFx = isolateStageKind(dir, 'bind_attempt')[0]!;
        expect(
          baFx.suppressCoreFlare,
          `${priorKind} -> t=150ms ${slot.label}: bind_attempt must stamp suppressCoreFlare=true`,
        ).toBe(true);

        baFx.ageMs = baFx.durationMs * 0.65;
        const rec = createAuditRecorder();
        dir.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
        assertCleanRecorder(rec, `${priorKind} ${slot.label} suppressed bind_attempt`);

        const wings = getBindAttemptWings(rec);
        expect(wings.length, `${priorKind} ${slot.label}: dimmed 2-layer wings (inkDeep + amberPrimary)`).toBe(2);
        expect(
          wings.some((s) => isColorToken(s.style, PALETTE.textPrimary)),
          `${priorKind} ${slot.label}: must skip #EDE6D6 (PALETTE.textPrimary) inner wing highlight`,
        ).toBe(false);
        expect(
          wings.some((s) => isColorToken(s.style, PALETTE.amberBright)),
          `${priorKind} ${slot.label}: wings must not paint full amberBright`,
        ).toBe(false);
        const dampedWing = wings.find((s) => isColorToken(s.style, PALETTE.amberPrimary));
        expect(dampedWing, `${priorKind} ${slot.label}: wings step down to PALETTE.amberPrimary`).toBeDefined();
        expect(dampedWing!.effectiveAlpha).toBeLessThan(freshAmberWing.effectiveAlpha - 0.25);
        expect(rec.paints.some((p) => isWarmIvoryOrWhite(p.style))).toBe(false);
      }
    }

    // Outside refractory window (t = 350ms >= 334ms): bind_attempt keeps full flare unsuppressed
    const recoveredDir = new BattleVfxDirector({ maxParticles: 0 });
    recoveredDir.recordExternalFlash(0);
    recoveredDir.update(0.35);
    recoveredDir.trigger(makeEvent({ id: 'r42_1a_recovered', kind: 'bind_attempt', targetId: 'foe_1' }), {
      targetPos: BATTLE_STAGE_SLOTS.foeFront,
      bindChancePct: 76,
    });
    expect(isolateStageKind(recoveredDir, 'bind_attempt')[0]!.suppressCoreFlare).toBe(false);

    // Existing contract preserved: bind_attempt itself does NOT record onto the global flash clock
    const clockContractDir = new BattleVfxDirector({ maxParticles: 0 });
    clockContractDir.trigger(makeEvent({ id: 'r42_1a_clock_ba', kind: 'bind_attempt', targetId: 'foe_1' }), {
      targetPos: BATTLE_STAGE_SLOTS.foeFront,
      bindChancePct: 76,
    });
    clockContractDir.update(0.15);
    clockContractDir.trigger(makeEvent({ id: 'r42_1a_clock_crit', kind: 'crit', targetId: 'foe_1', value: 80 }), {
      sourcePos: BATTLE_STAGE_SLOTS.allyFront,
      targetPos: BATTLE_STAGE_SLOTS.foeFront,
      element: 'metal',
    });
    expect(
      getInternals(clockContractDir).stageEffects.some((fx) => fx.kind === 'impact_flash'),
      'bind_attempt must not poison global flash clock for a subsequent crit at t=150ms',
    ).toBe(true);
  });

  it('(ii) freezes suppressCoreFlare=true under steady-state reducedStimulus so toggling setReducedStimulus(false) at ageMs=100ms never bounces back to full wings or PALETTE.textPrimary highlight', () => {
    const fullDir = new BattleVfxDirector({ maxParticles: 0 });
    fullDir.trigger(makeEvent({ id: 'r42_1a_ii_full', kind: 'bind_attempt', targetId: 'foe_1' }), {
      targetPos: BATTLE_STAGE_SLOTS.foeFront,
      bindChancePct: 74,
    });
    fullDir.update(0.1);
    const fullRec = createAuditRecorder();
    fullDir.draw(fullRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    const fullAmberWing = getBindAttemptWings(fullRec).find((s) => isColorToken(s.style, PALETTE.amberBright))!;
    expect(fullAmberWing).toBeDefined();

    // Steady-state reducedStimulus: true -> advance 100ms -> dynamic setReducedStimulus(false)
    const rsDir = new BattleVfxDirector({ reducedMotion: false, reducedStimulus: true, maxParticles: 0 });
    rsDir.trigger(makeEvent({ id: 'r42_1a_ii_rs', kind: 'bind_attempt', targetId: 'foe_1' }), {
      targetPos: BATTLE_STAGE_SLOTS.foeFront,
      bindChancePct: 74,
    });
    const rsFx = isolateStageKind(rsDir, 'bind_attempt')[0]!;
    expect(rsFx.suppressCoreFlare, 'steady-state reducedStimulus must freeze suppressCoreFlare=true at spawn').toBe(true);

    rsDir.update(0.1); // ageMs = 100ms
    expect(rsFx.ageMs).toBeCloseTo(100, 4);
    rsDir.setReducedStimulus(false);

    const afterRec = createAuditRecorder();
    rsDir.draw(afterRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    assertCleanRecorder(afterRec, 'steady-state reducedStimulus -> toggle off at ageMs=100ms');

    const afterWings = getBindAttemptWings(afterRec);
    expect(
      afterWings.some((s) => isColorToken(s.style, PALETTE.textPrimary)),
      'must not bounce back to PALETTE.textPrimary inner wing highlight after setReducedStimulus(false)',
    ).toBe(false);
    expect(
      afterWings.some((s) => isColorToken(s.style, PALETTE.amberBright)),
      'must not bounce back to full PALETTE.amberBright wings after setReducedStimulus(false)',
    ).toBe(false);
    const dampedAfterWing = afterWings.find((s) => isColorToken(s.style, PALETTE.amberPrimary));
    expect(dampedAfterWing).toBeDefined();
    expect(dampedAfterWing!.effectiveAlpha).toBeLessThan(fullAmberWing.effectiveAlpha - 0.25);

    // Steady-state reducedMotion: true -> toggle off at ageMs=100ms also preserves suppressCoreFlare=true
    const rmDir = new BattleVfxDirector({ reducedMotion: true, reducedStimulus: false, maxParticles: 0 });
    rmDir.trigger(makeEvent({ id: 'r42_1a_ii_rm', kind: 'bind_attempt', targetId: 'foe_1' }), {
      targetPos: BATTLE_STAGE_SLOTS.foeFront,
      bindChancePct: 74,
    });
    expect(isolateStageKind(rmDir, 'bind_attempt')[0]!.suppressCoreFlare).toBe(true);
    rmDir.update(0.1);
    rmDir.setReducedMotion(false);
    const rmAfterRec = createAuditRecorder();
    rmDir.draw(rmAfterRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    expect(getBindAttemptWings(rmAfterRec).some((s) => isColorToken(s.style, PALETTE.textPrimary))).toBe(false);
  });

  it('(iii) retroactively stamps suppressCoreFlare=true on active and queued bind_attempt during pushStageEffect pull-forward and recordExternalFlash', () => {
    // 1. pushStageEffect pull-forward: queued bind_attempt paired at -70ms left behind when impact_flash pulls -70ms -> 0ms
    const pfQueuedDir = new BattleVfxDirector({ maxParticles: 0 });
    pfQueuedDir.trigger(makeEvent({ id: 'r42_1a_pf_q_ba', kind: 'bind_attempt', targetId: 'foe_b0' }), {
      targetPos: BATTLE_STAGE_SLOTS.foeBackSlots[0],
      bindChancePct: 75,
    });
    const queuedBa = getInternals(pfQueuedDir).stageEffects.find((fx) => fx.kind === 'bind_attempt')!;
    queuedBa.ageMs = -70; // queued at same beat as delayed hit on a different slot
    expect(queuedBa.suppressCoreFlare).toBe(false);

    pfQueuedDir.trigger(makeEvent({ id: 'r42_1a_pf_q_h70', kind: 'hit', targetId: 'foe_1', value: 30 }), {
      sourcePos: BATTLE_STAGE_SLOTS.allyFront,
      targetPos: BATTLE_STAGE_SLOTS.foeFront,
      delayMs: 70,
    });
    pfQueuedDir.trigger(makeEvent({ id: 'r42_1a_pf_q_c0', kind: 'crit', targetId: 'foe_1', value: 82 }), {
      sourcePos: BATTLE_STAGE_SLOTS.allyFront,
      targetPos: BATTLE_STAGE_SLOTS.foeFront,
      delayMs: 0,
    });
    expect(
      queuedBa.suppressCoreFlare,
      'pushStageEffect pull-forward (-70ms -> 0ms) must retroactively stamp suppressCoreFlare=true on queued bind_attempt',
    ).toBe(true);

    // 2. pushStageEffect pull-forward: active bind_attempt (ageMs=100ms) inside (30, 334) of newly pulled 0ms impact_flash
    const pfActiveDir = new BattleVfxDirector({ maxParticles: 0 });
    pfActiveDir.trigger(makeEvent({ id: 'r42_1a_pf_a_ba', kind: 'bind_attempt', targetId: 'foe_1' }), {
      targetPos: BATTLE_STAGE_SLOTS.foeFront,
      bindChancePct: 75,
    });
    pfActiveDir.update(0.1); // active bind_attempt at ageMs=100ms
    const activeBa = getInternals(pfActiveDir).stageEffects.find((fx) => fx.kind === 'bind_attempt')!;
    expect(activeBa.suppressCoreFlare).toBe(false);
    pfActiveDir.trigger(makeEvent({ id: 'r42_1a_pf_a_h70', kind: 'hit', targetId: 'foe_1', value: 30 }), {
      sourcePos: BATTLE_STAGE_SLOTS.allyFront,
      targetPos: BATTLE_STAGE_SLOTS.foeFront,
      delayMs: 70,
    });
    pfActiveDir.trigger(makeEvent({ id: 'r42_1a_pf_a_c0', kind: 'crit', targetId: 'foe_1', value: 82 }), {
      sourcePos: BATTLE_STAGE_SLOTS.allyFront,
      targetPos: BATTLE_STAGE_SLOTS.foeFront,
      delayMs: 0,
    });
    expect(
      activeBa.suppressCoreFlare,
      'pushStageEffect pull-forward into (30, 334) of active bind_attempt must stamp suppressCoreFlare=true',
    ).toBe(true);

    // 3. recordExternalFlash: retroactively suppresses BOTH queued (ageMs=-150) AND active (ageMs=0 / ageMs=150) bind_attempt
    const extQueuedDir = new BattleVfxDirector({ maxParticles: 0 });
    extQueuedDir.trigger(makeEvent({ id: 'r42_1a_ext_q', kind: 'bind_attempt', targetId: 'foe_1' }), {
      targetPos: BATTLE_STAGE_SLOTS.foeFront,
      bindChancePct: 75,
    });
    const extQueuedBa = getInternals(extQueuedDir).stageEffects.find((fx) => fx.kind === 'bind_attempt')!;
    extQueuedBa.ageMs = -150;
    extQueuedDir.recordExternalFlash(0);
    expect(
      extQueuedBa.suppressCoreFlare,
      'recordExternalFlash(0) must retroactively stamp suppressCoreFlare=true on queued bind_attempt (-150ms)',
    ).toBe(true);

    const extActiveFutureDir = new BattleVfxDirector({ maxParticles: 0 });
    extActiveFutureDir.trigger(makeEvent({ id: 'r42_1a_ext_af', kind: 'bind_attempt', targetId: 'foe_1' }), {
      targetPos: BATTLE_STAGE_SLOTS.foeFront,
      bindChancePct: 75,
    });
    const extActiveFutureBa = getInternals(extActiveFutureDir).stageEffects.find((fx) => fx.kind === 'bind_attempt')!;
    extActiveFutureDir.recordExternalFlash(150);
    expect(
      extActiveFutureBa.suppressCoreFlare,
      'recordExternalFlash(150) must retroactively stamp suppressCoreFlare=true on active bind_attempt (ageMs=0)',
    ).toBe(true);

    const extActiveNowDir = new BattleVfxDirector({ maxParticles: 0 });
    extActiveNowDir.trigger(makeEvent({ id: 'r42_1a_ext_an', kind: 'bind_attempt', targetId: 'foe_1' }), {
      targetPos: BATTLE_STAGE_SLOTS.foeFront,
      bindChancePct: 75,
    });
    extActiveNowDir.update(0.15);
    const extActiveNowBa = getInternals(extActiveNowDir).stageEffects.find((fx) => fx.kind === 'bind_attempt')!;
    extActiveNowDir.recordExternalFlash(0);
    expect(
      extActiveNowBa.suppressCoreFlare,
      'recordExternalFlash(0) at t=150ms must retroactively stamp suppressCoreFlare=true on active bind_attempt (ageMs=150)',
    ).toBe(true);

    // Same-beat (<=30ms) & outside-window (>=334ms) external flashes must NOT falsely suppress bind_attempt
    const extSafeDir = new BattleVfxDirector({ maxParticles: 0 });
    extSafeDir.trigger(makeEvent({ id: 'r42_1a_ext_safe', kind: 'bind_attempt', targetId: 'foe_1' }), {
      targetPos: BATTLE_STAGE_SLOTS.foeFront,
      bindChancePct: 75,
    });
    const extSafeBa = getInternals(extSafeDir).stageEffects.find((fx) => fx.kind === 'bind_attempt')!;
    extSafeDir.recordExternalFlash(10);
    extSafeDir.recordExternalFlash(400);
    expect(extSafeBa.suppressCoreFlare).toBe(false);
  });

  it('(iv) bidirectionally suppresses active/queued bind_attempt on non-pull-forward new flashes (crit, shield_break, hit, level_up, bind_success, UnitHitFlash pull-forward) regardless of trigger order while preserving <=30ms same-beat and >=334ms safe windows', () => {
    // Baseline fresh unsuppressed bind_attempt at ageMs=150ms for wing luminance comparison
    const baseDir = new BattleVfxDirector({ maxParticles: 0 });
    baseDir.trigger(makeEvent({ id: 'r42_1a_iv_base', kind: 'bind_attempt', targetId: 'foe_1' }), {
      targetPos: BATTLE_STAGE_SLOTS.foeFront,
      bindChancePct: 76,
    });
    baseDir.update(0.15);
    const baseRec = createAuditRecorder();
    baseDir.draw(baseRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    const baseAmberWing = getBindAttemptWings(baseRec).find((s) =>
      isColorToken(s.style, PALETTE.amberBright),
    )!;
    expect(baseAmberWing).toBeDefined();

    type FlashVariant = 'crit' | 'shield_break' | 'hit_neutral' | 'hit_disadvantage' | 'level_up' | 'bind_success';
    const fireFlash = (dir: BattleVfxDirector, variant: FlashVariant, delayMs: number, tag: string): void => {
      if (variant === 'crit') {
        dir.trigger(makeEvent({ id: `r42_1a_iv_${tag}_crit`, kind: 'crit', targetId: 'foe_1', value: 84 }), {
          sourcePos: BATTLE_STAGE_SLOTS.allyFront,
          targetPos: BATTLE_STAGE_SLOTS.foeFront,
          element: 'fire',
          delayMs,
        });
      } else if (variant === 'shield_break') {
        dir.trigger(
          makeEvent({ id: `r42_1a_iv_${tag}_sb`, kind: 'shield_break', targetId: 'foe_1', value: null }),
          {
            targetPos: BATTLE_STAGE_SLOTS.foeFront,
            delayMs,
          },
        );
      } else if (variant === 'hit_neutral') {
        dir.trigger(makeEvent({ id: `r42_1a_iv_${tag}_hn`, kind: 'hit', targetId: 'foe_1', value: 42 }), {
          sourcePos: BATTLE_STAGE_SLOTS.allyFront,
          targetPos: BATTLE_STAGE_SLOTS.foeFront,
          element: 'wood',
          delayMs,
        });
      } else if (variant === 'hit_disadvantage') {
        // UnitHitFlash-only path (emitImpactFlash === false)
        dir.trigger(
          makeEvent({
            id: `r42_1a_iv_${tag}_hd`,
            kind: 'hit',
            targetId: 'foe_1',
            value: 14,
            effectiveness: 'disadvantage',
          }),
          {
            sourcePos: BATTLE_STAGE_SLOTS.allyFront,
            targetPos: BATTLE_STAGE_SLOTS.foeFront,
            element: 'water',
            delayMs,
          },
        );
      } else if (variant === 'level_up') {
        dir.triggerLevelUp(5, BATTLE_STAGE_SLOTS.allyFront, '气血+3 · 攻+1 · 防+1', delayMs);
      } else {
        // Different target so bind_success does not clear foe_1's bind_attempt
        dir.trigger(
          makeEvent({ id: `r42_1a_iv_${tag}_bs`, kind: 'bind_success', targetId: 'foe_b0', value: 90 }),
          {
            targetPos: BATTLE_STAGE_SLOTS.foeBackSlots[0],
            codexButtonPos: { x: 1096, y: 24 },
            delayMs,
          },
        );
      }
    };

    const allVariants: readonly FlashVariant[] = [
      'crit',
      'shield_break',
      'hit_neutral',
      'hit_disadvantage',
      'level_up',
      'bind_success',
    ];

    // (1) t=0ms bind_attempt (suppressCoreFlare===false) -> update(0.15) (150ms, still active) -> direct delayMs=0 flash
    for (const variant of allVariants) {
      const dir = new BattleVfxDirector({ maxParticles: 0 });
      dir.trigger(makeEvent({ id: `r42_1a_iv_act_${variant}`, kind: 'bind_attempt', targetId: 'foe_1' }), {
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        bindChancePct: 76,
      });
      const baFx = getInternals(dir).stageEffects.find((fx) => fx.kind === 'bind_attempt')!;
      expect(baFx.suppressCoreFlare, `${variant}: initial bind_attempt starts unsuppressed`).toBe(false);

      dir.update(0.15); // t=150ms (active bind_attempt at ageMs=150ms, well inside 720ms duration)
      fireFlash(dir, variant, 0, `act_${variant}`);

      expect(
        baFx.suppressCoreFlare,
        `${variant} at t=150ms (non-pull-forward delayMs=0) must immediately stamp suppressCoreFlare=true on active bind_attempt`,
      ).toBe(true);

      // Visual proof: dimmed 2-layer wings, zero PALETTE.textPrimary (#EDE6D6) inner wing highlight
      isolateStageKind(dir, 'bind_attempt');
      const rec = createAuditRecorder();
      dir.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      assertCleanRecorder(rec, `active retroactive ${variant}`);
      const wings = getBindAttemptWings(rec);
      expect(wings.length, `${variant}: dimmed 2-layer wings`).toBe(2);
      expect(
        wings.some((s) => isColorToken(s.style, PALETTE.textPrimary)),
        `${variant}: no #EDE6D6 (PALETTE.textPrimary) inner wing highlight`,
      ).toBe(false);
      expect(
        wings.some((s) => isColorToken(s.style, PALETTE.amberBright)),
        `${variant}: no full amberBright wings`,
      ).toBe(false);
      const dampedWing = wings.find((s) => isColorToken(s.style, PALETTE.amberPrimary));
      expect(dampedWing, `${variant}: wings step down to PALETTE.amberPrimary`).toBeDefined();
      expect(dampedWing!.effectiveAlpha).toBeLessThan(baseAmberWing.effectiveAlpha - 0.25);
    }

    // (2) Same-frame order independence: bind_attempt -> flash(delayMs: 150) === flash(delayMs: 150) -> bind_attempt
    for (const variant of allVariants) {
      const baFirstDir = new BattleVfxDirector({ maxParticles: 0 });
      baFirstDir.trigger(
        makeEvent({ id: `r42_1a_iv_ord1_ba_${variant}`, kind: 'bind_attempt', targetId: 'foe_1' }),
        {
          targetPos: BATTLE_STAGE_SLOTS.foeFront,
          bindChancePct: 76,
        },
      );
      const baFirst = getInternals(baFirstDir).stageEffects.find((fx) => fx.kind === 'bind_attempt')!;
      expect(baFirst.suppressCoreFlare).toBe(false);
      fireFlash(baFirstDir, variant, 150, `ord1_${variant}`);
      expect(
        baFirst.suppressCoreFlare,
        `order [bind_attempt -> ${variant}(delayMs=150)] must stamp suppressCoreFlare=true`,
      ).toBe(true);

      const flashFirstDir = new BattleVfxDirector({ maxParticles: 0 });
      fireFlash(flashFirstDir, variant, 150, `ord2_${variant}`);
      flashFirstDir.trigger(
        makeEvent({ id: `r42_1a_iv_ord2_ba_${variant}`, kind: 'bind_attempt', targetId: 'foe_1' }),
        {
          targetPos: BATTLE_STAGE_SLOTS.foeFront,
          bindChancePct: 76,
        },
      );
      const baSecond = getInternals(flashFirstDir).stageEffects.find((fx) => fx.kind === 'bind_attempt')!;
      expect(
        baSecond.suppressCoreFlare,
        `order [${variant}(delayMs=150) -> bind_attempt] must also stamp suppressCoreFlare=true`,
      ).toBe(true);
    }

    // (3) setUnitHitFlash pull-forward from outside refractory (>=334ms) into refractory (<334ms)
    const uhfPullDir = new BattleVfxDirector({ maxParticles: 0 });
    uhfPullDir.trigger(makeEvent({ id: 'r42_1a_iv_uhf_ba', kind: 'bind_attempt', targetId: 'foe_1' }), {
      targetPos: BATTLE_STAGE_SLOTS.foeFront,
      bindChancePct: 76,
    });
    const uhfBa = getInternals(uhfPullDir).stageEffects.find((fx) => fx.kind === 'bind_attempt')!;
    fireFlash(uhfPullDir, 'hit_disadvantage', 350, 'uhf_350');
    expect(uhfBa.suppressCoreFlare, 'hit_disadvantage at 350ms (>=334ms) stays unsuppressed').toBe(false);
    fireFlash(uhfPullDir, 'hit_disadvantage', 325, 'uhf_325'); // <=30ms coalesce pulls -350ms -> -325ms
    expect(
      uhfBa.suppressCoreFlare,
      'setUnitHitFlash pull-forward (-350ms -> -325ms) into (30, 334) must stamp suppressCoreFlare=true',
    ).toBe(true);

    // (4) Positive safe-window guards: <=30ms same-beat (including fx-r40:947-954 pattern) & >=334ms (e.g. 420ms bind_success)
    //     must NEVER falsely suppress bind_attempt
    for (const variant of allVariants) {
      const sameBeatDir = new BattleVfxDirector({ maxParticles: 0 });
      sameBeatDir.trigger(
        makeEvent({ id: `r42_1a_iv_sb_ba_${variant}`, kind: 'bind_attempt', targetId: 'foe_1' }),
        {
          targetPos: BATTLE_STAGE_SLOTS.foeFront,
          bindChancePct: 76,
        },
      );
      const sbBa = getInternals(sameBeatDir).stageEffects.find((fx) => fx.kind === 'bind_attempt')!;
      fireFlash(sameBeatDir, variant, 0, `sb0_${variant}`);
      expect(
        sbBa.suppressCoreFlare,
        `same-beat (0ms <= 30ms) ${variant} must NOT falsely suppress bind_attempt`,
      ).toBe(false);

      const boundary30Dir = new BattleVfxDirector({ maxParticles: 0 });
      boundary30Dir.trigger(
        makeEvent({ id: `r42_1a_iv_b30_ba_${variant}`, kind: 'bind_attempt', targetId: 'foe_1' }),
        {
          targetPos: BATTLE_STAGE_SLOTS.foeFront,
          bindChancePct: 76,
        },
      );
      const b30Ba = getInternals(boundary30Dir).stageEffects.find((fx) => fx.kind === 'bind_attempt')!;
      fireFlash(boundary30Dir, variant, 30, `b30_${variant}`);
      expect(
        b30Ba.suppressCoreFlare,
        `same-beat boundary (30ms <= 30ms) ${variant} must NOT falsely suppress bind_attempt`,
      ).toBe(false);

      const safeDelayedDir = new BattleVfxDirector({ maxParticles: 0 });
      safeDelayedDir.trigger(
        makeEvent({ id: `r42_1a_iv_sd_ba_${variant}`, kind: 'bind_attempt', targetId: 'foe_1' }),
        {
          targetPos: BATTLE_STAGE_SLOTS.foeFront,
          bindChancePct: 76,
        },
      );
      const sdBa = getInternals(safeDelayedDir).stageEffects.find((fx) => fx.kind === 'bind_attempt')!;
      fireFlash(safeDelayedDir, variant, 334, `sd334_${variant}`);
      expect(
        sdBa.suppressCoreFlare,
        `safe-window boundary (334ms >= 334ms) ${variant} must NOT falsely suppress bind_attempt`,
      ).toBe(false);
    }

    // Normal 420ms bind_attempt -> bind_success (on another target so bind_attempt stays alive) stays unsuppressed
    const safe420Dir = new BattleVfxDirector({ maxParticles: 0 });
    safe420Dir.trigger(makeEvent({ id: 'r42_1a_iv_420_ba', kind: 'bind_attempt', targetId: 'foe_1' }), {
      targetPos: BATTLE_STAGE_SLOTS.foeFront,
      bindChancePct: 76,
    });
    const safe420Ba = getInternals(safe420Dir).stageEffects.find((fx) => fx.kind === 'bind_attempt')!;
    safe420Dir.update(0.42); // 420ms >= 334ms safe window
    fireFlash(safe420Dir, 'bind_success', 0, 'safe420_bs');
    expect(
      safe420Ba.suppressCoreFlare,
      'normal 420ms bind_success (>= 334ms safe window) must NOT falsely suppress active bind_attempt',
    ).toBe(false);

    // Exact refractory inner edges (31ms and 333ms) suppress, while already-suppressed level_up/bind_success never falsely suppresses
    for (const edgeDelay of [31, 333] as const) {
      const edgeDir = new BattleVfxDirector({ maxParticles: 0 });
      edgeDir.trigger(makeEvent({ id: `r42_1a_iv_edge_${edgeDelay}`, kind: 'bind_attempt', targetId: 'foe_1' }), {
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        bindChancePct: 76,
      });
      const edgeBa = getInternals(edgeDir).stageEffects.find((fx) => fx.kind === 'bind_attempt')!;
      fireFlash(edgeDir, 'hit_disadvantage', edgeDelay, `edge_${edgeDelay}`);
      expect(
        edgeBa.suppressCoreFlare,
        `inner refractory edge (${edgeDelay}ms in (30, 334)) must stamp suppressCoreFlare=true`,
      ).toBe(true);
    }

    // Suppressed level_up (blocked by a future 350ms crit) must NOT spuriously suppress bind_attempt at t=0
    const supLuDir = new BattleVfxDirector({ maxParticles: 0 });
    supLuDir.trigger(makeEvent({ id: 'r42_1a_iv_suplu_ba', kind: 'bind_attempt', targetId: 'foe_1' }), {
      targetPos: BATTLE_STAGE_SLOTS.foeFront,
      bindChancePct: 76,
    });
    const supLuBa = getInternals(supLuDir).stageEffects.find((fx) => fx.kind === 'bind_attempt')!;
    fireFlash(supLuDir, 'crit', 350, 'suplu_c350'); // >=334ms safe from bind_attempt
    expect(supLuBa.suppressCoreFlare).toBe(false);
    fireFlash(supLuDir, 'level_up', 150, 'suplu_lu150'); // suppressed by crit@350ms (diff=200ms)
    const supLuFx = getInternals(supLuDir).stageEffects.find((fx) => fx.kind === 'level_up')!;
    expect(supLuFx.suppressCoreFlare).toBe(true);
    expect(
      supLuBa.suppressCoreFlare,
      'already-suppressed level_up at 150ms must NOT spuriously suppress bind_attempt at 0ms',
    ).toBe(false);
  });
});

describe('[R42-1b][P1] drawBindAttempt front-row right wing tip strictly clears foeBackSlots[0] crown (x < 916)', () => {
  it('keeps foeFront (780, 312) t=0..0.95 & scale=1.0/1.5 right wing tip + inkDeep half lineWidth (2.4px) strictly < 916 while preserving bilateral authority contract', () => {
    const frontPos = BATTLE_STAGE_SLOTS.foeFront; // (780, 312)
    const dir = new BattleVfxDirector({ maxParticles: 0 });
    dir.trigger(makeEvent({ id: 'r42_1b_front', kind: 'bind_attempt', targetId: 'foe_1' }), {
      targetPos: frontPos,
      bindChancePct: 78,
    });
    const fx = isolateStageKind(dir, 'bind_attempt')[0]!;

    for (const scale of [1.0, 1.5] as const) {
      fx.scale = scale;
      for (const tFrac of [0, 0.05, 0.15, 0.35, 0.58, 0.85, 0.95] as const) {
        fx.ageMs = fx.durationMs * tFrac;
        const rec = createAuditRecorder();
        dir.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
        const tag = `foeFront scale=${scale} t=${tFrac}`;
        assertCleanRecorder(rec, tag);

        const wings = getBindAttemptWings(rec);
        expect(wings.length, `${tag}: 3-layer bilateral wing strokes`).toBe(3);

        for (const p of rec.paints) {
          expect(
            p.maxX,
            `${tag}: paint maxX=${p.maxX.toFixed(2)} must stay strictly < 916 (foeBackSlots[0] crown clearance)`,
          ).toBeLessThan(916);
        }

        const inkWing = wings.find((s) => isColorToken(s.style, PALETTE.inkDeep))!;
        expect(inkWing.lineJoin).toBe('round');
        expect(inkWing.lineCap).toBe('round');
        expect(
          Math.abs((inkWing.maxX - frontPos.x) - (frontPos.x - inkWing.minX)),
          `${tag}: wings remain bilaterally symmetric`,
        ).toBeLessThan(0.01);

        if (tFrac === 0) {
          // 780 + 133 + 2.4 (half of inkDeep 4.8px) = 915.4 < 916
          expect(inkWing.maxX, `${tag}: exact t=0 outer edge 915.4 < 916`).toBeCloseTo(915.4, 2);
          const outerRing = rec.strokes.find(
            (s) => s.arcs.length === 1 && Math.abs(s.arcs[0]!.endAngle - s.arcs[0]!.startAngle) >= Math.PI * 2 - 1e-4,
          )!;
          const outerR = outerRing.arcs[0]!.worldRadiusX;
          for (const ws of wings) {
            const minInner = Math.min(...ws.segs.flatMap((g) => [Math.abs(g.x0 - frontPos.x), Math.abs(g.x1 - frontPos.x)]));
            const maxOuter = Math.max(...ws.segs.flatMap((g) => [Math.abs(g.x0 - frontPos.x), Math.abs(g.x1 - frontPos.x)]));
            expect(minInner, `${tag}: zero outerR piercing`).toBeGreaterThanOrEqual(outerR + 1);
            expect(maxOuter, `${tag}: retains >10px readable wing span`).toBeGreaterThan(minInner + 10);
          }
        }
      }
    }
  });
});

describe('[R42-5][P1] drawBindSuccess Phase-2 codexButtonPos triple arrival rings honor suppressCoreFlare', () => {
  it('dims Phase-2 codexButtonPos triple arrival rings (peak alpha <= 0.48) and steps colors down to PALETTE.amberPrimary / PALETTE.jadeMid under <3Hz suppressCoreFlare while preserving full brightness when unsuppressed and fx-r16 locked stroke counts', () => {
    const codexPos: Point2D = { x: 1096, y: 24 };

    const getCodexRings = (rec: AuditRecorder): RecordedPaint[] =>
      rec.strokes.filter(
        (s) =>
          s.arcs.length === 1 &&
          Math.hypot(s.arcs[0]!.worldX - codexPos.x, s.arcs[0]!.worldY - codexPos.y) <= 1,
      );

    for (const slot of [
      { label: 'foeFront', pos: BATTLE_STAGE_SLOTS.foeFront },
      { label: 'foeBack0', pos: BATTLE_STAGE_SLOTS.foeBackSlots[0] },
    ] as const) {
      // 1. Trigger inside <3Hz refractory window (crit at t=0 -> bind_success at t=150ms)
      const supDir = new BattleVfxDirector({ maxParticles: 0 });
      supDir.trigger(makeEvent({ id: `r42_5_prior_${slot.label}`, kind: 'crit', targetId: 'foe_1', value: 88 }), {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: slot.pos,
        element: 'fire',
      });
      supDir.update(0.15);
      supDir.trigger(makeEvent({ id: `r42_5_sup_${slot.label}`, kind: 'bind_success', targetId: 'foe_1', value: 92 }), {
        targetPos: slot.pos,
        codexButtonPos: codexPos,
      });
      const supFx = isolateStageKind(supDir, 'bind_success')[0]!;
      expect(supFx.suppressCoreFlare, `${slot.label}: bind_success inside <3Hz window stamps suppressCoreFlare=true`).toBe(
        true,
      );

      // 2. Fresh unsuppressed full-mode bind_success & steady-state reducedStimulus bind_success
      const fullDir = new BattleVfxDirector({ maxParticles: 0 });
      const rsDir = new BattleVfxDirector({ reducedMotion: false, reducedStimulus: true, maxParticles: 0 });
      for (const d of [fullDir, rsDir]) {
        d.trigger(makeEvent({ id: `r42_5_base_${slot.label}`, kind: 'bind_success', targetId: 'foe_1', value: 92 }), {
          targetPos: slot.pos,
          codexButtonPos: codexPos,
        });
      }
      const fullFx = isolateStageKind(fullDir, 'bind_success')[0]!;
      const rsFx = isolateStageKind(rsDir, 'bind_success')[0]!;
      expect(fullFx.suppressCoreFlare).toBe(false);

      // Sample exact Phase-2 onset (t=0.50 -> ageMs=215ms) and prompt target frame (t=0.55 -> ageMs≈236.5ms)
      for (const tFrac of [0.5, 0.55, 0.7] as const) {
        supFx.ageMs = supFx.durationMs * tFrac;
        fullFx.ageMs = fullFx.durationMs * tFrac;
        rsFx.ageMs = rsFx.durationMs * tFrac;

        const supRec = createAuditRecorder();
        const fullRec = createAuditRecorder();
        const rsRec = createAuditRecorder();
        supDir.draw(supRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
        fullDir.draw(fullRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
        rsDir.draw(rsRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');

        assertCleanRecorder(supRec, `${slot.label} t=${tFrac} suppressed`);
        assertCleanRecorder(fullRec, `${slot.label} t=${tFrac} full`);
        assertCleanRecorder(rsRec, `${slot.label} t=${tFrac} rs`);

        // Locked fx-r16 contracts: fullStrokes === rsStrokes + 1, exact 3 codex rings, 3 target rings, 8 starburst rays
        expect(fullRec.strokes.length, `${slot.label} t=${tFrac}: fullStrokes === rsStrokes + 1`).toBe(
          rsRec.strokes.length + 1,
        );
        expect(supRec.strokes.length, `${slot.label} t=${tFrac}: supStrokes === fullStrokes`).toBe(
          fullRec.strokes.length,
        );

        const supCodex = getCodexRings(supRec);
        const fullCodex = getCodexRings(fullRec);
        expect(supCodex, `${slot.label} t=${tFrac}: exact 3 suppressed codex arrival rings`).toHaveLength(3);
        expect(fullCodex, `${slot.label} t=${tFrac}: exact 3 full codex arrival rings`).toHaveLength(3);

        // Suppressed codex rings: effectiveAlpha <= 0.48, 0 amberBright, 0 jadeBright, stepped to amberPrimary / jadeMid
        for (const ring of supCodex) {
          expect(
            ring.effectiveAlpha,
            `${slot.label} t=${tFrac}: suppressed arrival ring alpha <= 0.48`,
          ).toBeLessThanOrEqual(0.48 + 1e-4);
          expect(
            isColorToken(ring.style, PALETTE.amberBright),
            `${slot.label} t=${tFrac}: suppressed arrival ring must NOT use PALETTE.amberBright`,
          ).toBe(false);
          expect(
            isColorToken(ring.style, PALETTE.jadeBright),
            `${slot.label} t=${tFrac}: suppressed arrival ring must NOT use PALETTE.jadeBright`,
          ).toBe(false);
        }
        expect(isColorToken(supCodex[0]!.style, PALETTE.amberPrimary)).toBe(true);
        expect(isColorToken(supCodex[1]!.style, PALETTE.amberPrimary)).toBe(true);
        expect(isColorToken(supCodex[2]!.style, PALETTE.jadeMid)).toBe(true);
        expect(supRec.paints.some((p) => isWarmIvoryOrWhite(p.style))).toBe(false);

        // Unsuppressed full-mode codex rings keep exact original full brightness & amberBright / jadeBright palette
        expect(isColorToken(fullCodex[0]!.style, PALETTE.amberPrimary)).toBe(true);
        expect(isColorToken(fullCodex[1]!.style, PALETTE.amberBright)).toBe(true);
        expect(isColorToken(fullCodex[2]!.style, PALETTE.jadeBright)).toBe(true);
        if (tFrac === 0.55) {
          expect(fullCodex[1]!.effectiveAlpha).toBeCloseTo(0.9, 3);
          expect(supCodex[1]!.effectiveAlpha).toBeCloseTo(0.9 * 0.48, 3);
        }
      }
    }
  });
});

describe('[R42-8][P2] pushStageEffect targetless impact_flash (trackedId === null) pull-forward & unit <3Hz cooldown guard', () => {
  it('never pulls an unrelated foe-1 UnitHitFlash (delayed at -200ms after flashing at t=-100ms) forward to 0ms when a targetId: null impact_flash attempts pull-forward', () => {
    // Case A1: Direct prompt scenario — foe-1 flashed at t=-100ms, has delayed UnitHitFlash at -200ms;
    // targetId: null delayed impact_flash at -200ms receives chained pull-forward flashes (-120 -> -40 -> 0ms).
    const chainDir = new BattleVfxDirector({ maxParticles: 0 });
    const chainInt = getInternals(chainDir);
    chainInt.elapsedClockMs = 400;
    chainInt.lastShownUnitHitFlashMs.set('foe-1', 300); // flashed 100ms ago (t = -100ms)
    chainInt.hitFlashes.push({ unitId: 'foe-1', ageMs: -200, durationMs: VFX_TIMING_MS.hitFlash });

    chainDir.trigger(makeEvent({ id: 'r42_8_null_200', kind: 'shield_break', targetId: null, value: null }), {
      targetPos: BATTLE_STAGE_SLOTS.foeFront,
      delayMs: 200,
    });
    for (const stepDelay of [120, 40, 0] as const) {
      chainDir.trigger(
        makeEvent({ id: `r42_8_null_${stepDelay}`, kind: 'shield_break', targetId: null, value: null }),
        {
          targetPos: BATTLE_STAGE_SLOTS.foeFront,
          delayMs: stepDelay,
        },
      );
    }

    expect(
      chainDir.getUnitTransform('foe-1').hitFlash,
      'targetId: null pull-forward must NEVER trigger immediate white flash on foe-1 within 100ms of prior flash',
    ).toBe(0);
    const foe1Flash = chainInt.hitFlashes.find((h) => h.unitId === 'foe-1');
    expect(foe1Flash, 'foe-1 unrelated UnitHitFlash remains intact at -200ms').toBeDefined();
    expect(foe1Flash!.ageMs, 'foe-1 unrelated UnitHitFlash must NOT be pulled forward toward 0ms').toBeCloseTo(
      -200,
      4,
    );

    // Case A2: Same-beat (<=30ms) targetId: null pull-forward (-200ms -> -180ms) still must NOT touch foe-1 UnitHitFlash
    const sameBeatDir = new BattleVfxDirector({ maxParticles: 0 });
    const sameBeatInt = getInternals(sameBeatDir);
    sameBeatInt.elapsedClockMs = 400;
    sameBeatInt.lastShownUnitHitFlashMs.set('foe-1', 300);
    sameBeatInt.hitFlashes.push({ unitId: 'foe-1', ageMs: -200, durationMs: VFX_TIMING_MS.hitFlash });

    sameBeatDir.trigger(makeEvent({ id: 'r42_8_sb_200', kind: 'shield_break', targetId: null, value: null }), {
      targetPos: BATTLE_STAGE_SLOTS.foeFront,
      delayMs: 200,
    });
    sameBeatDir.trigger(makeEvent({ id: 'r42_8_sb_180', kind: 'shield_break', targetId: null, value: null }), {
      targetPos: BATTLE_STAGE_SLOTS.foeFront,
      delayMs: 180,
    });
    expect(
      sameBeatInt.stageEffects.find((fx) => fx.kind === 'impact_flash')?.ageMs,
      'same-beat targetless impact_flash may still pull -200ms -> -180ms (<=30ms from foe-1)',
    ).toBeCloseTo(-180, 4);
    expect(
      sameBeatInt.hitFlashes.find((h) => h.unitId === 'foe-1')?.ageMs,
      'same-beat targetless pull-forward must leave unrelated foe-1 UnitHitFlash untouched at -200ms',
    ).toBeCloseTo(-200, 4);
  });

  it('Case A3 (pure public trigger flow): enqueues targetless shield_break(-70ms) alongside foe-1 disadvantage hit(-70ms) and refuses targetless pull-forward to 0ms', () => {
    // Pure public trigger flow — foe-1 delayed disadvantage hit (70ms, UnitHitFlash-only, no impact_flash)
    // + targetless shield_break (70ms, enqueues targetId:null impact_flash at -70ms), followed by immediate targetless
    // shield_break (0ms): foe-1 must NOT be pulled to 0ms AND no 14.3Hz strobe!
    const pubDir = new BattleVfxDirector({ maxParticles: 0 });
    const pubInt = getInternals(pubDir);
    pubDir.trigger(
      makeEvent({
        id: 'r42_8_pub_hit70',
        kind: 'hit',
        targetId: 'foe-1',
        value: 22,
        effectiveness: 'disadvantage',
      }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeBackSlots[0],
        delayMs: 70,
      },
    );
    expect(
      pubInt.hitFlashes.some((h) => h.unitId === 'foe-1' && Math.abs(h.ageMs + 70) < 1e-4),
      'disadvantage hit enqueues UnitHitFlash(foe-1, -70ms)',
    ).toBe(true);
    expect(
      pubInt.stageEffects.some((fx) => fx.kind === 'impact_flash'),
      'disadvantage hit emits no impact_flash so targetless shield_break(-70ms) can enqueue cleanly',
    ).toBe(false);

    pubDir.trigger(makeEvent({ id: 'r42_8_pub_sb70', kind: 'shield_break', targetId: null, value: null }), {
      targetPos: BATTLE_STAGE_SLOTS.foeFront,
      delayMs: 70,
    });
    expect(
      pubInt.stageEffects.some(
        (fx) => fx.kind === 'impact_flash' && fx.targetId === null && Math.abs(fx.ageMs + 70) < 1e-4,
      ),
      'pre-condition: targetless shield_break(-70ms) impact_flash MUST be enqueued before pub_sb0 fires',
    ).toBe(true);

    pubDir.trigger(makeEvent({ id: 'r42_8_pub_sb0', kind: 'shield_break', targetId: null, value: null }), {
      targetPos: BATTLE_STAGE_SLOTS.foeFront,
      delayMs: 0,
    });
    expect(
      pubDir.getUnitTransform('foe-1').hitFlash,
      'unrelated foe-1 at foeBackSlots[0] must NEVER be pulled to 0ms by targetless shield_break at foeFront',
    ).toBe(0);
    expect(
      pubInt.hitFlashes.find((h) => h.unitId === 'foe-1')?.ageMs,
      'unrelated foe-1 UnitHitFlash stays at -70ms',
    ).toBeCloseTo(-70, 4);
    expect(
      pubInt.stageEffects.find((fx) => fx.kind === 'impact_flash' && fx.targetId === null)?.ageMs,
      'targetless impact_flash must stay at -70ms instead of pulling to 0ms and strobing 70ms before foe-1',
    ).toBeCloseTo(-70, 4);
  });

  it('refuses to force-pull a same-trackedId UnitHitFlash when that unit violates <3Hz cooldown, while preserving legitimate cooled-down same-unit pull-forward', () => {
    // Case B1: Same trackedId === 'foe-1', unit flashed 100ms ago (cooldown active), queued impact_flash + UnitHitFlash at -70ms
    const cdDir = new BattleVfxDirector({ maxParticles: 0 });
    const cdInt = getInternals(cdDir);
    cdInt.elapsedClockMs = 400;
    cdInt.lastShownUnitHitFlashMs.set('foe-1', 300); // 100ms ago (< 334ms unit cooldown!)
    cdInt.hitFlashes.push({ unitId: 'foe-1', ageMs: -70, durationMs: VFX_TIMING_MS.hitFlash });

    cdDir.trigger(makeEvent({ id: 'r42_8_cd_70', kind: 'shield_break', targetId: 'foe-1', value: null }), {
      targetPos: BATTLE_STAGE_SLOTS.foeFront,
      delayMs: 70,
    });
    cdDir.trigger(makeEvent({ id: 'r42_8_cd_0', kind: 'shield_break', targetId: 'foe-1', value: null }), {
      targetPos: BATTLE_STAGE_SLOTS.foeFront,
      delayMs: 0,
    });

    expect(
      cdDir.getUnitTransform('foe-1').hitFlash,
      'matching trackedId pull-forward must NOT force-pull foe-1 UnitHitFlash while on <3Hz unit cooldown',
    ).toBe(0);
    // Advance across the old 70ms beat: suppressed UnitHitFlash must NOT fire a 14.3Hz follow-up white flash either
    let peakAfter = 0;
    for (let step = 0; step < 12; step += 1) {
      cdDir.update(0.01);
      peakAfter = Math.max(peakAfter, cdDir.getUnitTransform('foe-1').hitFlash);
    }
    expect(peakAfter, 'suppressed out-of-budget UnitHitFlash must not strobe at +70ms either').toBe(0);

    // Case B2: Pure public same-beat global window (t=0 unit-only disadvantage hit -> t=20ms within <=30ms beat anchor):
    // pulling a -60ms impact_flash on foe-1 to -5ms (pulledClockMs=25ms <= 30ms beat anchor) must NOT force-pull
    // foe-1's -60ms UnitHitFlash to -5ms (which would cross 0ms at t=25ms, snapping brightness to 1.0 and extending past 33ms)!
    const beatDir = new BattleVfxDirector({ maxParticles: 0 });
    const beatInt = getInternals(beatDir);
    beatDir.trigger(
      makeEvent({ id: 'r42_8_b2_0', kind: 'hit', targetId: 'foe-1', value: 10, effectiveness: 'disadvantage' }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'water',
      },
    );
    beatDir.update(0.02); // t=20ms: foe-1 hitFlash mid-decay (~0.848), global beat anchor=0 (20ms <= 30ms!)
    const decayingBefore = beatDir.getUnitTransform('foe-1').hitFlash;
    expect(decayingBefore).toBeGreaterThan(0.7);
    expect(decayingBefore).toBeLessThan(0.95);

    // Enqueue a -60ms impact_flash + paired -60ms UnitHitFlash on foe-1, then pull impact_flash forward to -5ms
    beatInt.hitFlashes.push({ unitId: 'foe-1', ageMs: -60, durationMs: VFX_TIMING_MS.hitFlash });
    beatInt.stageEffects.push({
      kind: 'impact_flash',
      ageMs: -60,
      durationMs: 145,
      x: BATTLE_STAGE_SLOTS.foeFront.x,
      y: BATTLE_STAGE_SLOTS.foeFront.y,
      auxX: 0,
      auxY: 0,
      scale: 1,
      angle: 0,
      targetId: 'foe-1',
    });
    beatDir.trigger(makeEvent({ id: 'r42_8_b2_pull', kind: 'shield_break', targetId: 'foe-1', value: null }), {
      targetPos: BATTLE_STAGE_SLOTS.foeFront,
      delayMs: 5,
    });
    expect(beatInt.hitFlashes, 'out-of-budget queued foe-1 UnitHitFlash is suppressed instead of pulled to -5ms').toHaveLength(1);
    expect(beatDir.getUnitTransform('foe-1').hitFlash).toBeCloseTo(decayingBefore, 4);

    // Advance 5ms (t=25ms): brightness continues decaying monotonically (never snaps back to 1.0)
    beatDir.update(0.005);
    expect(beatDir.getUnitTransform('foe-1').hitFlash).toBeLessThan(decayingBefore);
    // Advance past 33ms expiry through +80ms: stays strictly dark (0) with zero delayed strobe
    beatDir.update(0.01); // t=35ms (>33ms)
    expect(beatDir.getUnitTransform('foe-1').hitFlash).toBe(0);
    for (let step = 0; step < 8; step += 1) {
      beatDir.update(0.01);
      expect(beatDir.getUnitTransform('foe-1').hitFlash).toBe(0);
    }

    // Case C: Legitimate cooled-down same-trackedId pull-forward still syncs UnitHitFlash cleanly to 0ms
    const okDir = new BattleVfxDirector({ maxParticles: 0 });
    okDir.trigger(makeEvent({ id: 'r42_8_ok_70', kind: 'crit', targetId: 'foe-1', value: 78 }), {
      sourcePos: BATTLE_STAGE_SLOTS.allyFront,
      targetPos: BATTLE_STAGE_SLOTS.foeFront,
      element: 'fire',
      delayMs: 70,
    });
    okDir.trigger(makeEvent({ id: 'r42_8_ok_0', kind: 'hit', targetId: 'foe-1', value: 26 }), {
      sourcePos: BATTLE_STAGE_SLOTS.allyFront,
      targetPos: BATTLE_STAGE_SLOTS.foeFront,
      element: 'fire',
      delayMs: 0,
    });
    expect(
      okDir.getUnitTransform('foe-1').hitFlash,
      'legitimate cooled-down same-unit pull-forward still synchronizes UnitHitFlash to 0ms',
    ).toBeCloseTo(1, 4);
  });
});
