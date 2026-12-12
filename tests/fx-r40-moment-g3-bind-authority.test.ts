import { describe, expect, it, vi } from 'vitest';
import { BATTLE_STAGE_SLOTS, VIEWPORT, type Point2D } from '../src/render/coords';
import { PALETTE } from '../src/render/palette';
import { BattleVfxDirector } from '../src/render/vfx';
import type { BattleEventKind, BattleEventView } from '../src/ui/viewModel';

interface InternalStageEffect {
  kind: string;
  ageMs: number;
  durationMs: number;
  x: number;
  y: number;
  angle: number;
  scale: number;
  bindChancePct: number;
  targetId: string | null;
  isBackRow?: boolean;
  suppressCoreFlare?: boolean;
}

interface DirectorInternals {
  stageEffects: InternalStageEffect[];
  activeParticleCount: number;
  particles: Array<{ active: boolean }>;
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

interface RecordedRect {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
  readonly style: string;
}

interface RecordedPaint {
  readonly op: 'stroke' | 'fill' | 'fillRect' | 'strokeRect';
  readonly style: string;
  readonly effectiveAlpha: number;
  readonly lineWidth: number;
  readonly worldLineWidthX: number;
  readonly worldLineWidthY: number;
  readonly lineCap: CanvasLineCap;
  readonly lineJoin: CanvasLineJoin;
  readonly minX: number;
  readonly maxX: number;
  readonly minY: number;
  readonly maxY: number;
  readonly arcs: readonly RecordedArc[];
  readonly segs: readonly RecordedSeg[];
  readonly rect?: RecordedRect;
}

interface AuthorityRecorder {
  readonly ctx: CanvasRenderingContext2D;
  readonly paints: RecordedPaint[];
  readonly fills: RecordedPaint[];
  readonly strokes: RecordedPaint[];
  readonly fillRects: RecordedRect[];
  readonly strokeRects: RecordedRect[];
  readonly curves: number;
  readonly nonFiniteCalls: string[];
  readonly domainViolations: string[];
  readonly shadowBlurWrites: number[];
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
    if (p !== undefined) p.active = false;
  }
  return internals.stageEffects;
}

function makeEvent(
  id: string,
  kind: BattleEventKind,
  targetId = 'foe_b0',
  value = 78,
): BattleEventView {
  return {
    id,
    kind,
    sourceId: 'ally_1',
    targetId,
    value,
    effectiveness: 'neutral',
    label: kind === 'bind_success' ? '结契成功 · 入谱' : '结契',
  };
}

function parseColorAlpha(style: string): number {
  const m = style.match(/rgba\(\s*[\d.]+\s*,\s*[\d.]+\s*,\s*[\d.]+\s*,\s*([\d.]+)\s*\)/i);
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
  const rgb = norm.match(/^rgba?\((\d+),(\d+),(\d+)/);
  if (rgb?.[1] !== undefined && rgb[2] !== undefined && rgb[3] !== undefined) {
    const [r, g, b] = hexToRgbTuple(hex);
    return Number(rgb[1]) === r && Number(rgb[2]) === g && Number(rgb[3]) === b;
  }
  return false;
}

function isWarmIvoryOrWhite(style: string): boolean {
  return isColorToken(style, '#FFF6DF') || isColorToken(style, '#FFFFFF');
}

function createAuthorityRecorder(): AuthorityRecorder {
  let fillStyle: string = PALETTE.inkDeep;
  let strokeStyle: string = PALETTE.inkDeep;
  let globalAlpha = 1;
  let lineWidth = 1;
  let lineCap: CanvasLineCap = 'butt';
  let lineJoin: CanvasLineJoin = 'miter';
  let miterLimit = 10;
  let shadowBlurVal = 0;
  let depth = 0;
  let curves = 0;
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
  const fills: RecordedPaint[] = [];
  const strokes: RecordedPaint[] = [];
  const fillRects: RecordedRect[] = [];
  const strokeRects: RecordedRect[] = [];
  const nonFiniteCalls: string[] = [];
  const domainViolations: string[] = [];
  const shadowBlurWrites: number[] = [];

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
      return shadowBlurVal;
    },
    set shadowBlur(v: number) {
      checkFinite('shadowBlur', [v]);
      shadowBlurVal = v;
      if (v > 0) shadowBlurWrites.push(v);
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
      if (Math.abs(endAngle - startAngle) >= Math.PI * 2 - 1e-4) {
        const extYAng = Math.atan2(tf.d, tf.b);
        const extXAng = Math.atan2(tf.c, tf.a);
        for (const a of [extYAng, extYAng + Math.PI, extXAng, extXAng + Math.PI]) {
          trackWorldPt(toWorld(x + Math.cos(a) * r, y + Math.sin(a) * r));
        }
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
      if (rx < 0 || ry < 0) domainViolations.push(`ellipse negative rx=${rx},ry=${ry}`);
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
      curves += 1;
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
      curves += 1;
      trackWorldPt(toWorld(cp1x, cp1y));
      trackWorldPt(toWorld(cp2x, cp2y));
      trackWorldPt(toWorld(x, y));
    },
    stroke(): void {
      if (!hasPathPoints) return;
      const scaleX = Math.hypot(tf.a, tf.c);
      const scaleY = Math.hypot(tf.b, tf.d);
      const worldLwX = lineWidth * scaleX;
      const worldLwY = lineWidth * scaleY;
      const halfLwX = worldLwX * 0.5;
      const halfLwY = worldLwY * 0.5;
      let strokeMinX = pathMinX - halfLwX;
      let strokeMaxX = pathMaxX + halfLwX;
      let strokeMinY = pathMinY - halfLwY;
      let strokeMaxY = pathMaxY + halfLwY;

      // Simulate true Canvas2D lineJoin === 'miter' outer spike projection in local space -> world space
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
        effectiveAlpha: globalAlpha * parseColorAlpha(strokeStyle),
        lineWidth,
        worldLineWidthX: worldLwX,
        worldLineWidthY: worldLwY,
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
      const worldLwX = lineWidth * Math.hypot(tf.a, tf.c);
      const worldLwY = lineWidth * Math.hypot(tf.b, tf.d);
      const rec: RecordedPaint = {
        op: 'fill',
        style: fillStyle,
        effectiveAlpha: globalAlpha * parseColorAlpha(fillStyle),
        lineWidth,
        worldLineWidthX: worldLwX,
        worldLineWidthY: worldLwY,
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
      const worldLwX = lineWidth * Math.hypot(tf.a, tf.c);
      const worldLwY = lineWidth * Math.hypot(tf.b, tf.d);
      const p0 = toWorld(x, y);
      const p1 = toWorld(x + w, y + h);
      const rect: RecordedRect = {
        x: Math.min(p0.x, p1.x),
        y: Math.min(p0.y, p1.y),
        w: Math.abs(p1.x - p0.x),
        h: Math.abs(p1.y - p0.y),
        style: fillStyle,
      };
      fillRects.push(rect);
      const rec: RecordedPaint = {
        op: 'fillRect',
        style: fillStyle,
        effectiveAlpha: globalAlpha * parseColorAlpha(fillStyle),
        lineWidth,
        worldLineWidthX: worldLwX,
        worldLineWidthY: worldLwY,
        lineCap,
        lineJoin,
        minX: rect.x,
        maxX: rect.x + rect.w,
        minY: rect.y,
        maxY: rect.y + rect.h,
        arcs: [],
        segs: [],
        rect,
      };
      paints.push(rec);
      fills.push(rec);
    },
    strokeRect(x: number, y: number, w: number, h: number): void {
      checkFinite('strokeRect', [x, y, w, h]);
      const worldLwX = lineWidth * Math.hypot(tf.a, tf.c);
      const worldLwY = lineWidth * Math.hypot(tf.b, tf.d);
      const halfLwX = worldLwX * 0.5;
      const halfLwY = worldLwY * 0.5;
      const p0 = toWorld(x, y);
      const p1 = toWorld(x + w, y + h);
      const rect: RecordedRect = {
        x: Math.min(p0.x, p1.x),
        y: Math.min(p0.y, p1.y),
        w: Math.abs(p1.x - p0.x),
        h: Math.abs(p1.y - p0.y),
        style: strokeStyle,
      };
      strokeRects.push(rect);
      const rec: RecordedPaint = {
        op: 'strokeRect',
        style: strokeStyle,
        effectiveAlpha: globalAlpha * parseColorAlpha(strokeStyle),
        lineWidth,
        worldLineWidthX: worldLwX,
        worldLineWidthY: worldLwY,
        lineCap,
        lineJoin,
        minX: rect.x - halfLwX,
        maxX: rect.x + rect.w + halfLwX,
        minY: rect.y - halfLwY,
        maxY: rect.y + rect.h + halfLwY,
        arcs: [],
        segs: [],
        rect,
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
    fills,
    strokes,
    fillRects,
    strokeRects,
    get curves() {
      return curves;
    },
    nonFiniteCalls,
    domainViolations,
    shadowBlurWrites,
    saveDepth: () => depth,
  };
}

function assertCleanRecorder(rec: AuthorityRecorder, label: string): void {
  expect(rec.nonFiniteCalls, `${label}: zero non-finite canvas args`).toEqual([]);
  expect(rec.domainViolations, `${label}: zero canvas domain violations`).toEqual([]);
  expect(rec.shadowBlurWrites, `${label}: zero blur-glow writes`).toEqual([]);
  expect(rec.saveDepth(), `${label}: balanced save/restore`).toBe(0);
}

describe('[R40][Moment G3] Back-Row bind_attempt & bind_success Ceremonial Seal Authority', () => {
  it('lifts back-row drawBindAttempt outerR >= 30px (<= 39px), adds inkDeep contrast backing beneath outer/inner/progress arcs, and draws full-only bilateral horizontal ritual wing-brackets strictly inside (288, 384)', () => {
    for (const slot of [
      { label: 'foeBack0', pos: BATTLE_STAGE_SLOTS.foeBackSlots[0] },
      { label: 'foeBack1', pos: BATTLE_STAGE_SLOTS.foeBackSlots[1] },
    ] as const) {
      for (const scale of [1.0, 0.74] as const) {
        const fullDir = new BattleVfxDirector({ maxParticles: 0 });
        const rsDir = new BattleVfxDirector({ reducedMotion: false, reducedStimulus: true, maxParticles: 0 });
        const rmDir = new BattleVfxDirector({ reducedMotion: true, reducedStimulus: false, maxParticles: 0 });

        for (const d of [fullDir, rsDir, rmDir]) {
          d.trigger(makeEvent(`g3_ba_${slot.label}_${scale}`, 'bind_attempt', 'foe_b0', 78), {
            targetPos: slot.pos,
            bindChancePct: 78,
          });
          const fx = isolateStageKind(d, 'bind_attempt')[0]!;
          fx.scale = scale;
          fx.ageMs = fx.durationMs * 0.65; // deep in lock-hold phase where old outerR shrank to 20.7-28px
        }

        const fullRec = createAuthorityRecorder();
        const rsRec = createAuthorityRecorder();
        const rmRec = createAuthorityRecorder();
        fullDir.draw(fullRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
        rsDir.draw(rsRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
        rmDir.draw(rmRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');

        assertCleanRecorder(fullRec, `${slot.label} scale=${scale} full`);
        assertCleanRecorder(rsRec, `${slot.label} scale=${scale} rs`);
        assertCleanRecorder(rmRec, `${slot.label} scale=${scale} rm`);

        // 1. Back-row outer ring radius lifted cleanly into [30, 39]px (60-78px diameter)
        const fullRingArcs = fullRec.strokes.filter(
          (s) => s.arcs.length === 1 && Math.abs(s.arcs[0]!.endAngle - s.arcs[0]!.startAngle) >= Math.PI * 2 - 1e-4,
        );
        expect(fullRingArcs.length, `${slot.label} scale=${scale}: outer ring + inkDeep backing`).toBeGreaterThanOrEqual(2);
        const outerR = fullRingArcs[0]!.arcs[0]!.worldRadiusX;
        expect(outerR, `${slot.label} scale=${scale}: back-row outerR >= 30px`).toBeGreaterThanOrEqual(30);
        expect(outerR, `${slot.label} scale=${scale}: back-row outerR <= 39px`).toBeLessThanOrEqual(39 + 1e-4);

        // 2. Crisp PALETTE.inkDeep contrast backing beneath outer ring, 4 inner arcs, and progress arc
        const inkOuterIdx = fullRec.strokes.findIndex(
          (s) =>
            isColorToken(s.style, PALETTE.inkDeep) &&
            s.lineWidth >= 4.4 &&
            s.arcs.length === 1 &&
            Math.abs(s.arcs[0]!.worldRadiusX - outerR) < 0.25,
        );
        const colorOuterIdx = fullRec.strokes.findIndex(
          (s, idx) =>
            idx > inkOuterIdx &&
            !isColorToken(s.style, PALETTE.inkDeep) &&
            s.arcs.length === 1 &&
            Math.abs(s.arcs[0]!.worldRadiusX - outerR) < 0.25,
        );
        expect(inkOuterIdx, `${slot.label} scale=${scale}: inkDeep backing beneath outer ring`).toBeGreaterThanOrEqual(0);
        expect(colorOuterIdx, `${slot.label} scale=${scale}: colored outer ring painted atop inkDeep backing`).toBeGreaterThan(inkOuterIdx);

        const inkInnerArcs = fullRec.strokes.filter(
          (s) =>
            isColorToken(s.style, PALETTE.inkDeep) &&
            s.lineWidth >= 4.0 &&
            s.arcs.length === 1 &&
            Math.abs(s.arcs[0]!.endAngle - s.arcs[0]!.startAngle) > 1.0 &&
            Math.abs(s.arcs[0]!.endAngle - s.arcs[0]!.startAngle) < 1.5,
        );
        expect(inkInnerArcs.length, `${slot.label} scale=${scale}: inkDeep backing beneath all 4 inner arcs`).toBe(4);

        const inkProgress = fullRec.strokes.find(
          (s) =>
            isColorToken(s.style, PALETTE.inkDeep) &&
            s.lineWidth >= 5.0 &&
            s.arcs.length === 1 &&
            s.arcs[0]!.worldRadiusX < outerR - 8,
        );
        expect(inkProgress, `${slot.label} scale=${scale}: inkDeep backing beneath progress arc`).toBeDefined();

        // 3. Full-mode bilateral horizontal ritual wing-brackets (inkDeep + amberBright + textPrimary, 0 curves, 0 extra fills)
        const wingStrokes = fullRec.strokes.filter(
          (s) =>
            s.arcs.length === 0 &&
            s.segs.length >= 4 &&
            s.segs.some((g) => Math.max(Math.abs(g.x0 - slot.pos.x), Math.abs(g.x1 - slot.pos.x)) >= 46),
        );
        expect(wingStrokes.length, `${slot.label} scale=${scale}: full mode emits 3-layer horizontal wing-brackets`).toBeGreaterThanOrEqual(3);
        expect(wingStrokes.some((s) => isColorToken(s.style, PALETTE.inkDeep))).toBe(true);
        expect(wingStrokes.some((s) => isColorToken(s.style, PALETTE.amberBright))).toBe(true);
        expect(wingStrokes.some((s) => isColorToken(s.style, PALETTE.textPrimary))).toBe(true);

        for (const ws of wingStrokes) {
          expect(ws.minX, `${slot.label}: wings stay within ±57px horizontal`).toBeGreaterThanOrEqual(slot.pos.x - 57);
          expect(ws.maxX, `${slot.label}: wings stay within ±57px horizontal`).toBeLessThanOrEqual(slot.pos.x + 57);
          expect(ws.minY, `${slot.label}: wings clamped within ±17px vertical`).toBeGreaterThanOrEqual(slot.pos.y - 17);
          expect(ws.maxY, `${slot.label}: wings clamped within ±17px vertical`).toBeLessThanOrEqual(slot.pos.y + 17);
        }
        expect(fullRec.curves, `${slot.label}: 0 curves added`).toBe(0);

        // 4. Calm-mode restraint: wing-brackets omitted in rs & rm, 0 #FFF6DF, 0 new fills, comfortStrokes < fullStrokes
        const rsWings = rsRec.strokes.filter(
          (s) =>
            s.arcs.length === 0 &&
            s.segs.length >= 4 &&
            s.segs.some((g) => Math.max(Math.abs(g.x0 - slot.pos.x), Math.abs(g.x1 - slot.pos.x)) >= 46),
        );
        const rmWings = rmRec.strokes.filter(
          (s) =>
            s.arcs.length === 0 &&
            s.segs.length >= 4 &&
            s.segs.some((g) => Math.max(Math.abs(g.x0 - slot.pos.x), Math.abs(g.x1 - slot.pos.x)) >= 46),
        );
        expect(rsWings.length, `${slot.label}: reducedStimulus omits horizontal wing-brackets`).toBe(0);
        expect(rmWings.length, `${slot.label}: reducedMotion omits horizontal wing-brackets`).toBe(0);
        expect(rsRec.fills.length, `${slot.label}: comfortFills <= fullFills`).toBeLessThanOrEqual(fullRec.fills.length);
        expect(rmRec.fills.length, `${slot.label}: reducedMotion remains 0 fills`).toBe(0);
        expect(rsRec.strokes.length, `${slot.label}: rs strokes < full strokes`).toBeLessThan(fullRec.strokes.length);
        expect(rmRec.strokes.length, `${slot.label}: rm strokes < full strokes`).toBeLessThan(fullRec.strokes.length);
        expect(rsRec.paints.some((p) => isWarmIvoryOrWhite(p.style))).toBe(false);
        expect(rmRec.paints.some((p) => isWarmIvoryOrWhite(p.style))).toBe(false);
      }
    }
  });

  it('upgrades drawBindSuccess with inkDeep shockwave/starburst contrast backing, 44x44 back-row carved outer seal frame, and bilateral gold-jade ceremonial banner wings while keeping calm modes restrained', () => {
    for (const slot of [
      { label: 'foeBack0', pos: BATTLE_STAGE_SLOTS.foeBackSlots[0], backRow: true, minWingReach: 48, maxWingReach: 60.5, maxWingDy: 17.5, expectedOuterSeal: 44, expectedInnerSeal: 32 },
      { label: 'foeBack1', pos: BATTLE_STAGE_SLOTS.foeBackSlots[1], backRow: true, minWingReach: 48, maxWingReach: 60.5, maxWingDy: 17.5, expectedOuterSeal: 44, expectedInnerSeal: 32 },
      { label: 'foeFront', pos: BATTLE_STAGE_SLOTS.foeFront, backRow: false, minWingReach: 66, maxWingReach: 80.5, maxWingDy: 22.5, expectedOuterSeal: 52, expectedInnerSeal: 44 },
    ] as const) {
      const fullDir = new BattleVfxDirector({ maxParticles: 0 });
      const supDir = new BattleVfxDirector({ maxParticles: 0 });
      const rsDir = new BattleVfxDirector({ reducedMotion: false, reducedStimulus: true, maxParticles: 0 });
      const rmDir = new BattleVfxDirector({ reducedMotion: true, reducedStimulus: false, maxParticles: 0 });

      for (const d of [fullDir, supDir, rsDir, rmDir]) {
        d.trigger(makeEvent(`g3_bs_${slot.label}`, 'bind_success', 'foe_b0', 92), {
          targetPos: slot.pos,
          codexButtonPos: { x: 1096, y: 24 },
        });
        const fx = isolateStageKind(d, 'bind_success')[0]!;
        fx.ageMs = fx.durationMs * 0.35; // settled hero frame (stampScale === 1)
      }
      isolateStageKind(supDir, 'bind_success')[0]!.suppressCoreFlare = true;

      const fullRec = createAuthorityRecorder();
      const supRec = createAuthorityRecorder();
      const rsRec = createAuthorityRecorder();
      const rmRec = createAuthorityRecorder();
      fullDir.draw(fullRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      supDir.draw(supRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      rsDir.draw(rsRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      rmDir.draw(rmRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');

      assertCleanRecorder(fullRec, `${slot.label} bind_success full`);
      assertCleanRecorder(supRec, `${slot.label} bind_success suppressCoreFlare`);
      assertCleanRecorder(rsRec, `${slot.label} bind_success rs`);
      assertCleanRecorder(rmRec, `${slot.label} bind_success rm`);

      // 1. inkDeep contrast cutout backing painted BEFORE the 3 concentric shockwaves & 8 starburst rays
      const firstArcIdx = fullRec.strokes.findIndex((s) => s.arcs.length > 0);
      const inkBackdropIdx = fullRec.strokes.findIndex(
        (s) => isColorToken(s.style, PALETTE.inkDeep) && s.lineWidth >= 4.2 && s.segs.length >= 60,
      );
      expect(inkBackdropIdx, `${slot.label}: inkDeep contrast backdrop stroke exists`).toBeGreaterThanOrEqual(0);
      expect(inkBackdropIdx, `${slot.label}: inkDeep backdrop painted BEFORE bright shockwaves`).toBeLessThan(firstArcIdx);

      // 2. Back-row carved seal outer block lifted to 44x44 while preserving locked 32x32 golden core
      const outerSealRect = fullRec.fillRects.find(
        (r) => Math.abs(r.w - slot.expectedOuterSeal) < 0.5 && Math.abs(r.h - slot.expectedOuterSeal) < 0.5,
      );
      const innerSealRect = fullRec.fillRects.find(
        (r) => Math.abs(r.w - slot.expectedInnerSeal) < 0.5 && Math.abs(r.h - slot.expectedInnerSeal) < 0.5,
      );
      expect(outerSealRect, `${slot.label}: outer inkDeep seal ${slot.expectedOuterSeal}x${slot.expectedOuterSeal}`).toBeDefined();
      expect(innerSealRect, `${slot.label}: inner golden seal ${slot.expectedInnerSeal}x${slot.expectedInnerSeal}`).toBeDefined();

      // 3. Bilateral sculpted gold-jade ceremonial banner wings (amberBright + jadeBright, 0 fills, 0 curves, 0 #FFF6DF)
      const amberWing = fullRec.strokes.find(
        (s) =>
          isColorToken(s.style, PALETTE.amberBright) &&
          s.arcs.length === 0 &&
          s.segs.length === 10,
      );
      const jadeWing = fullRec.strokes.find(
        (s) =>
          isColorToken(s.style, PALETTE.jadeBright) &&
          s.arcs.length === 0 &&
          s.segs.length === 6,
      );
      expect(amberWing, `${slot.label}: bilateral sculpted amberBright banner wings`).toBeDefined();
      expect(jadeWing, `${slot.label}: bilateral sculpted jadeBright chevron notches`).toBeDefined();
      expect(fullRec.curves, `${slot.label}: 0 curves added`).toBe(0);

      for (const wing of [amberWing!, jadeWing!]) {
        expect(isWarmIvoryOrWhite(wing.style), `${slot.label}: 0 #FFF6DF/#FFFFFF on wings`).toBe(false);
        const leftReach = slot.pos.x - wing.minX;
        const rightReach = wing.maxX - slot.pos.x;
        expect(Math.abs(leftReach - rightReach), `${slot.label}: bilateral symmetry`).toBeLessThan(0.5);
        expect(wing.maxX - slot.pos.x, `${slot.label}: wing reach <= ${slot.maxWingReach}`).toBeLessThanOrEqual(slot.maxWingReach);
        expect(slot.pos.y - wing.minY, `${slot.label}: wing top dy <= ${slot.maxWingDy}`).toBeLessThanOrEqual(slot.maxWingDy);
        expect(wing.maxY - slot.pos.y, `${slot.label}: wing bottom dy <= ${slot.maxWingDy}`).toBeLessThanOrEqual(slot.maxWingDy);
      }
      expect(amberWing!.maxX - slot.pos.x, `${slot.label}: amber banner wings span >= ${slot.minWingReach}px`).toBeGreaterThanOrEqual(slot.minWingReach);

      // 4. suppressCoreFlare attenuates wing alpha & keeps 0 #FFF6DF/#FFFFFF
      expect(supRec.paints.some((p) => isWarmIvoryOrWhite(p.style))).toBe(false);
      const supAmberWing = supRec.strokes.find((s) => s.arcs.length === 0 && s.segs.length === 10);
      expect(supAmberWing).toBeDefined();
      expect(supAmberWing!.effectiveAlpha).toBeLessThanOrEqual(0.45 + 1e-4);

      // 5. Calm-mode restraint & strict locked counts
      expect(rsRec.fills.length, `${slot.label}: rs fills <= full fills`).toBeLessThanOrEqual(fullRec.fills.length);
      expect(rmRec.fills.length, `${slot.label}: rm fills === 0`).toBe(0);
      expect(rsRec.strokes.length, `${slot.label}: rs strokes < full strokes`).toBeLessThan(fullRec.strokes.length);
      expect(rmRec.strokes.length, `${slot.label}: rm strokes <= full strokes`).toBeLessThanOrEqual(fullRec.strokes.length);
      expect(rsRec.paints.some((p) => isWarmIvoryOrWhite(p.style)), `${slot.label}: 0 #FFF6DF in rs`).toBe(false);
      expect(rmRec.paints.some((p) => isWarmIvoryOrWhite(p.style)), `${slot.label}: 0 #FFF6DF in rm`).toBe(false);
      const rsWing = rsRec.strokes.find((s) => s.arcs.length === 0 && s.segs.length === 10);
      expect(rsWing?.effectiveAlpha ?? 0, `${slot.label}: rs wing alpha softly damped <= 0.32`).toBeLessThanOrEqual(0.32);
    }
  });

  it('clears HUD corridors and viewport bounds across ALL 6 canonical battle stage slots for both drawBindAttempt & drawBindSuccess with zero Map.set draw churn', () => {
    const slotSpecs: ReadonlyArray<{
      readonly label: string;
      readonly pos: Point2D;
      readonly minY: number;
      readonly maxY: number;
    }> = [
      { label: 'allyFront', pos: BATTLE_STAGE_SLOTS.allyFront, minY: 219, maxY: 382 },
      { label: 'allyBack0', pos: BATTLE_STAGE_SLOTS.allyBackSlots[0], minY: 60, maxY: 384 },
      { label: 'allyBack1', pos: BATTLE_STAGE_SLOTS.allyBackSlots[1], minY: 270, maxY: 370 },
      { label: 'foeFront', pos: BATTLE_STAGE_SLOTS.foeFront, minY: 219, maxY: 382 },
      { label: 'foeFront(y=300)', pos: { x: BATTLE_STAGE_SLOTS.foeFront.x, y: 300 }, minY: 219, maxY: 382 },
      { label: 'foeBack0(y=334)', pos: BATTLE_STAGE_SLOTS.foeBackSlots[0], minY: 288, maxY: 384 },
      { label: 'foeBack0(y=336)', pos: { x: BATTLE_STAGE_SLOTS.foeBackSlots[0].x, y: 336 }, minY: 288, maxY: 384 },
      { label: 'foeBack1(y=334)', pos: BATTLE_STAGE_SLOTS.foeBackSlots[1], minY: 288, maxY: 384 },
      { label: 'foeBack1(y=336)', pos: { x: BATTLE_STAGE_SLOTS.foeBackSlots[1].x, y: 336 }, minY: 288, maxY: 384 },
    ];

    const modes = [
      { label: 'full', reducedMotion: false, reducedStimulus: false },
      { label: 'rs', reducedMotion: false, reducedStimulus: true },
      { label: 'rm', reducedMotion: true, reducedStimulus: false },
    ] as const;

    const kinds = ['bind_attempt', 'bind_success'] as const;
    const scales = [0.74, 1.0, 1.5] as const;
    const tFracs = [0, 0.04, 0.2, 0.35, 0.65, 0.85] as const;

    for (const kind of kinds) {
      for (const slot of slotSpecs) {
        for (const mode of modes) {
          const dir = new BattleVfxDirector({
            reducedMotion: mode.reducedMotion,
            reducedStimulus: mode.reducedStimulus,
            maxParticles: 0,
          });
          dir.trigger(makeEvent(`g3_hud_${kind}_${slot.label}_${mode.label}`, kind, 'foe_1', 80), {
            targetPos: slot.pos,
            bindChancePct: 80,
            codexButtonPos: { x: 1096, y: 24 },
          });
          const fx = isolateStageKind(dir, kind)[0]!;

          for (const sc of scales) {
            fx.scale = sc;
            for (const tFrac of tFracs) {
              fx.ageMs = fx.durationMs * tFrac;
              const rec = createAuthorityRecorder();
              dir.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
              const tag = `${kind} ${slot.label} ${mode.label} sc=${sc} t=${tFrac}`;
              assertCleanRecorder(rec, tag);
              expect(rec.strokes.length, `${tag}: emits strokes`).toBeGreaterThan(0);

              for (const p of rec.paints) {
                // Skip codex arrival triple-ring near top-right y=24 when auditing target slot HUD corridor
                if (kind === 'bind_success' && p.maxY < 60 && p.minX > 900) {
                  continue;
                }
                expect(p.minY, `${tag}: minY=${p.minY.toFixed(2)} > ${slot.minY}`).toBeGreaterThan(slot.minY);
                expect(p.maxY, `${tag}: maxY=${p.maxY.toFixed(2)} < ${slot.maxY}`).toBeLessThan(slot.maxY);
                expect(p.minX, `${tag}: minX >= 16`).toBeGreaterThanOrEqual(16);
                expect(p.maxX, `${tag}: maxX <= 1264`).toBeLessThanOrEqual(1264);
                if (mode.reducedMotion || mode.reducedStimulus) {
                  expect(isWarmIvoryOrWhite(p.style), `${tag}: 0 #FFF6DF/#FFFFFF in calm mode`).toBe(false);
                }
              }
            }
          }
        }
      }
    }

    // Zero steady-state Map.prototype.set churn during hot drawBindAttempt & drawBindSuccess frames
    const warmDir = new BattleVfxDirector({ maxParticles: 0 });
    warmDir.trigger(makeEvent('g3_churn_ba', 'bind_attempt', 'foe_b0', 76), {
      targetPos: BATTLE_STAGE_SLOTS.foeBackSlots[0],
      bindChancePct: 76,
    });
    warmDir.trigger(makeEvent('g3_churn_bs', 'bind_success', 'foe_b1', 90), {
      targetPos: BATTLE_STAGE_SLOTS.foeBackSlots[1],
      codexButtonPos: { x: 1096, y: 24 },
    });
    warmDir.update(0.18);
    // Warm up color alpha cache once
    warmDir.draw(createAuthorityRecorder().ctx, VIEWPORT.width, VIEWPORT.height, 'world');

    const mapSetSpy = vi.spyOn(Map.prototype, 'set');
    try {
      const baFx = getInternals(warmDir).stageEffects.find((e) => e.kind === 'bind_attempt');
      const bsFx = getInternals(warmDir).stageEffects.find((e) => e.kind === 'bind_success');
      const startBaAge = baFx?.ageMs ?? 0;
      const startBsAge = bsFx?.ageMs ?? 0;
      for (let frame = 0; frame < 5; frame += 1) {
        warmDir.update(0.016);
        warmDir.draw(createAuthorityRecorder().ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      }
      expect(baFx!.ageMs, 'update(0.016) actually advances bind_attempt across 5 frames').toBeGreaterThan(startBaAge + 60);
      expect(bsFx!.ageMs, 'update(0.016) actually advances bind_success across 5 frames').toBeGreaterThan(startBsAge + 60);
      expect(mapSetSpy.mock.calls.length, 'zero steady-state Map.set churn across animated update+draw frames').toBe(0);
    } finally {
      mapSetSpy.mockRestore();
    }
  });

  it('[P2-4] recorder accurately simulates Canvas2D ctx.scale stroke scaling and sharp lineJoin=miter outer spike projection', () => {
    const rec = createAuthorityRecorder();
    const { ctx } = rec;
    // 1. Acute arrowhead with lineJoin='miter' projects outer tip strictly past vertex + halfLw
    ctx.save();
    ctx.lineWidth = 4.4;
    ctx.lineJoin = 'miter';
    ctx.beginPath();
    ctx.moveTo(40, -6);
    ctx.lineTo(54, 0);
    ctx.lineTo(40, 6);
    ctx.stroke();
    ctx.restore();
    // Exact miter tip: dx=14, dy=6, L=hypot(14,6)=15.2315, sin(half)=6/15.2315=0.3939, miter=2.2/0.3939=5.585 -> 59.585 > 57
    expect(rec.strokes[0]!.maxX).toBeGreaterThan(59.5);
    expect(rec.strokes[0]!.lineJoin).toBe('miter');

    // 2. Same acute arrowhead with lineJoin='round' has zero miter projection (maxX === 54 + 2.2 = 56.2)
    ctx.save();
    ctx.lineWidth = 4.4;
    ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.moveTo(40, -6);
    ctx.lineTo(54, 0);
    ctx.lineTo(40, 6);
    ctx.stroke();
    ctx.restore();
    expect(rec.strokes[1]!.maxX).toBeCloseTo(56.2, 3);
    expect(rec.strokes[1]!.lineJoin).toBe('round');

    // 3. ctx.scale transforms effective stroke lineWidth in world space
    ctx.save();
    ctx.scale(2, 0.5);
    ctx.lineWidth = 4;
    ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(10, 0);
    ctx.stroke();
    ctx.restore();
    expect(rec.strokes[2]!.worldLineWidthX).toBeCloseTo(8, 3);
    expect(rec.strokes[2]!.worldLineWidthY).toBeCloseTo(2, 3);
    expect(rec.strokes[2]!.maxX).toBeCloseTo(24, 3); // 10*2 + 8/2 = 24
    expect(rec.strokes[2]!.maxY).toBeCloseTo(1, 3); // 0 + 2/2 = 1
    assertCleanRecorder(rec, 'recorder miter & scale self-check');
  });

  it('[P1-1][P2-2] couples drawBindAttempt wing-brackets dynamically to outerR across front/back rows & small scale=0.3 with zero miter spikes and zero lineCap leakage', () => {
    const getOuterR = (rec: AuthorityRecorder): number => {
      const ring = rec.strokes.find(
        (s) => s.arcs.length === 1 && Math.abs(s.arcs[0]!.endAngle - s.arcs[0]!.startAngle) >= Math.PI * 2 - 1e-4,
      );
      expect(ring, 'outer ring arc exists').toBeDefined();
      return ring!.arcs[0]!.worldRadiusX;
    };
    const getWingStrokes = (rec: AuthorityRecorder): RecordedPaint[] =>
      rec.strokes.filter((s) => s.arcs.length === 0 && s.segs.length >= 6);
    const wingMinInnerX = (ws: RecordedPaint, cx: number): number =>
      Math.min(...ws.segs.flatMap((g) => [Math.abs(g.x0 - cx), Math.abs(g.x1 - cx)]));
    const wingMaxOuterX = (ws: RecordedPaint, cx: number): number =>
      Math.max(...ws.segs.flatMap((g) => [Math.abs(g.x0 - cx), Math.abs(g.x1 - cx)]));

    // 1. Front row foeFront (780, 312) scale=1: t=0 must NOT pierce outerR; lock-hold t=420..700ms must track tightly (<=10px gap)
    const frontPos = BATTLE_STAGE_SLOTS.foeFront;
    const frontDir = new BattleVfxDirector({ maxParticles: 0 });
    frontDir.trigger(makeEvent('p1_1_front', 'bind_attempt', 'foe_1', 78), {
      targetPos: frontPos,
      bindChancePct: 78,
    });
    const frontFx = isolateStageKind(frontDir, 'bind_attempt')[0]!;
    frontFx.scale = 1;

    frontFx.ageMs = 0;
    const frontT0 = createAuthorityRecorder();
    frontDir.draw(frontT0.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    assertCleanRecorder(frontT0, 'front t=0');
    const frontOuterT0 = getOuterR(frontT0);
    const frontWingsT0 = getWingStrokes(frontT0);
    expect(frontWingsT0.length, 'front t=0 emits 3 wing strokes').toBe(3);
    for (const ws of frontWingsT0) {
      expect(ws.lineJoin, 'front t=0 wing must not use miter join').not.toBe('miter');
      expect(wingMinInnerX(ws, frontPos.x), 'front t=0 wingInnerX >= outerR + 1 (zero ring piercing)').toBeGreaterThanOrEqual(
        frontOuterT0 + 1,
      );
      expect(wingMaxOuterX(ws, frontPos.x), 'front t=0 wingTipX strictly outside wingInnerX').toBeGreaterThan(
        wingMinInnerX(ws, frontPos.x) + 10,
      );
    }

    for (const holdMs of [420, 560, 700] as const) {
      frontFx.ageMs = holdMs;
      const frontHold = createAuthorityRecorder();
      frontDir.draw(frontHold.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      assertCleanRecorder(frontHold, `front hold ${holdMs}ms`);
      const holdOuterR = getOuterR(frontHold);
      const holdWings = getWingStrokes(frontHold);
      expect(holdWings.length).toBe(3);
      for (const ws of holdWings) {
        expect(ws.lineJoin, `front hold ${holdMs}ms wing must not use miter`).not.toBe('miter');
        const innerX = wingMinInnerX(ws, frontPos.x);
        expect(innerX, `front hold ${holdMs}ms: wingInnerX >= outerR + 1`).toBeGreaterThanOrEqual(holdOuterR + 1);
        expect(innerX - holdOuterR, `front hold ${holdMs}ms: wing tracks outerR within <= 10px (no 22px gap)`).toBeLessThanOrEqual(10);
      }
      // [P2-2] Verify section 1b wing-bracket ctx.lineCap = 'round' does NOT leak to front-row 8 outer ticks or 4 inner arcs
      const frontLastWingIdx = frontHold.strokes.reduce(
        (acc, s, idx) => (s.arcs.length === 0 && s.segs.length >= 6 ? idx : acc),
        -1,
      );
      const frontTicksAfterWings = frontHold.strokes.filter(
        (s, idx) => idx > frontLastWingIdx && s.arcs.length === 0 && s.segs.length === 1,
      );
      const frontInnerArcs = frontHold.strokes.filter(
        (s, idx) =>
          idx > frontLastWingIdx &&
          s.arcs.length === 1 &&
          Math.abs(s.arcs[0]!.endAngle - s.arcs[0]!.startAngle) > 1.0 &&
          Math.abs(s.arcs[0]!.endAngle - s.arcs[0]!.startAngle) < 1.5,
      );
      expect(frontTicksAfterWings.length, `front hold ${holdMs}ms: 8 outer direction ticks`).toBe(8);
      expect(frontInnerArcs.length, `front hold ${holdMs}ms: 4 inner arc pairs (8 strokes)`).toBe(8);
      for (const ts of frontTicksAfterWings) {
        expect(ts.lineCap, `front hold ${holdMs}ms: outer ticks keep lineCap='butt'`).toBe('butt');
      }
      for (const ia of frontInnerArcs) {
        expect(ia.lineCap, `front hold ${holdMs}ms: inner arcs keep lineCap='butt'`).toBe('butt');
      }
      expect(wingMinInnerX(holdWings[0]!, frontPos.x), 'front wings contract inward from t=0 to lock-hold').toBeLessThan(
        wingMinInnerX(frontWingsT0[0]!, frontPos.x) - 30,
      );
    }

    // 2. Back row foeBack0 scale=1: t=0 and t=420..700ms zero miter spikes, <= +-57px incl. lineWidth, tight to outerR
    const backPos = BATTLE_STAGE_SLOTS.foeBackSlots[0];
    const backDir = new BattleVfxDirector({ maxParticles: 0 });
    backDir.trigger(makeEvent('p1_1_back', 'bind_attempt', 'foe_b0', 78), {
      targetPos: backPos,
      bindChancePct: 78,
    });
    const backFx = isolateStageKind(backDir, 'bind_attempt')[0]!;
    backFx.scale = 1;
    for (const ageMs of [0, 420, 620] as const) {
      backFx.ageMs = ageMs;
      const backRec = createAuthorityRecorder();
      backDir.draw(backRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      assertCleanRecorder(backRec, `back age=${ageMs}`);
      const backOuterR = getOuterR(backRec);
      const backWings = getWingStrokes(backRec);
      expect(backWings.length).toBe(3);
      for (const ws of backWings) {
        expect(ws.lineJoin, `back age=${ageMs}: wing must not use miter`).not.toBe('miter');
        expect(ws.minX, `back age=${ageMs}: minX >= pos.x - 57`).toBeGreaterThanOrEqual(backPos.x - 57);
        expect(ws.maxX, `back age=${ageMs}: maxX <= pos.x + 57`).toBeLessThanOrEqual(backPos.x + 57);
        const innerX = wingMinInnerX(ws, backPos.x);
        expect(innerX, `back age=${ageMs}: wingInnerX >= outerR + 1`).toBeGreaterThanOrEqual(backOuterR + 1);
        expect(innerX - backOuterR, `back age=${ageMs}: wing tightly hugs outerR`).toBeLessThanOrEqual(10);
      }

      // [P2-2] Verify section 1b wing-bracket ctx.lineCap = 'round' does NOT leak to 8 outer ticks or 4 inner arcs
      const lastWingIdx = backRec.strokes.reduce(
        (acc, s, idx) => (s.arcs.length === 0 && s.segs.length >= 6 ? idx : acc),
        -1,
      );
      const tickStrokes = backRec.strokes.filter(
        (s, idx) => idx > lastWingIdx && s.arcs.length === 0 && s.segs.length === 1,
      );
      const innerArcStrokes = backRec.strokes.filter(
        (s, idx) =>
          idx > lastWingIdx &&
          s.arcs.length === 1 &&
          Math.abs(s.arcs[0]!.endAngle - s.arcs[0]!.startAngle) > 1.0 &&
          Math.abs(s.arcs[0]!.endAngle - s.arcs[0]!.startAngle) < 1.5,
      );
      expect(tickStrokes.length, `back age=${ageMs}: 8 outer direction ticks found`).toBe(8);
      expect(innerArcStrokes.length, `back age=${ageMs}: 4 inner arc pairs (8 strokes) found`).toBe(8);
      for (const ts of tickStrokes) {
        expect(ts.lineCap, `back age=${ageMs}: outer ticks must not inherit lineCap='round'`).toBe('butt');
      }
      for (const ia of innerArcStrokes) {
        expect(ia.lineCap, `back age=${ageMs}: inner arcs must not inherit lineCap='round'`).toBe('butt');
      }
    }

    // 3. Small scale=0.3: wings shrink proportionally on both front and back rows
    for (const cfg of [
      { label: 'front', pos: frontPos },
      { label: 'back', pos: backPos },
    ] as const) {
      const scDir = new BattleVfxDirector({ maxParticles: 0 });
      scDir.trigger(makeEvent(`p1_1_sc03_${cfg.label}`, 'bind_attempt', 'foe_1', 78), {
        targetPos: cfg.pos,
        bindChancePct: 78,
      });
      const scFx = isolateStageKind(scDir, 'bind_attempt')[0]!;
      scFx.ageMs = 420;
      scFx.scale = 1.0;
      const fullSc = createAuthorityRecorder();
      scDir.draw(fullSc.ctx, VIEWPORT.width, VIEWPORT.height, 'world');

      scFx.scale = 0.3;
      const smallSc = createAuthorityRecorder();
      scDir.draw(smallSc.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      assertCleanRecorder(smallSc, `${cfg.label} scale=0.3`);

      const fullWing = getWingStrokes(fullSc)[0]!;
      const smallWing = getWingStrokes(smallSc)[0]!;
      const smallOuter = getOuterR(smallSc);
      expect(wingMaxOuterX(smallWing, cfg.pos.x), `${cfg.label} scale=0.3: wing span scales down`).toBeLessThan(
        wingMaxOuterX(fullWing, cfg.pos.x) * 0.55,
      );
      expect(wingMinInnerX(smallWing, cfg.pos.x), `${cfg.label} scale=0.3: zero ring piercing`).toBeGreaterThanOrEqual(
        smallOuter + 0.5,
      );
      expect(wingMinInnerX(smallWing, cfg.pos.x) - smallOuter, `${cfg.label} scale=0.3: tracks outerR`).toBeLessThanOrEqual(6);
      expect(smallWing.maxY - smallWing.minY, `${cfg.label} scale=0.3: wing height scales down`).toBeLessThan(
        (fullWing.maxY - fullWing.minY) * 0.65,
      );
    }
  });

  it('[P1-2] converges back-row drawBindAttempt outerR & innerR smoothly from frame 0 (0->60->150->300->420ms, >=6px contraction) with zero cliff at scale=0.499 vs 0.500', () => {
    const sampleRadii = (pos: Point2D, scale: number, ageMs: number): { outerR: number; innerR: number } => {
      const dir = new BattleVfxDirector({ maxParticles: 0 });
      dir.trigger(makeEvent(`p1_2_${scale}_${ageMs}`, 'bind_attempt', 'foe_b0', 78), {
        targetPos: pos,
        bindChancePct: 78,
      });
      const fx = isolateStageKind(dir, 'bind_attempt')[0]!;
      fx.scale = scale;
      fx.ageMs = ageMs;
      const rec = createAuthorityRecorder();
      dir.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      assertCleanRecorder(rec, `p1_2 sc=${scale} age=${ageMs}`);
      const outerArc = rec.strokes.find(
        (s) => s.arcs.length === 1 && Math.abs(s.arcs[0]!.endAngle - s.arcs[0]!.startAngle) >= Math.PI * 2 - 1e-4,
      );
      const innerArc = rec.strokes.find(
        (s) =>
          s.arcs.length === 1 &&
          Math.abs(s.arcs[0]!.endAngle - s.arcs[0]!.startAngle) > 1.0 &&
          Math.abs(s.arcs[0]!.endAngle - s.arcs[0]!.startAngle) < 1.5,
      );
      expect(outerArc).toBeDefined();
      expect(innerArc).toBeDefined();
      return {
        outerR: outerArc!.arcs[0]!.worldRadiusX,
        innerR: innerArc!.arcs[0]!.worldRadiusX,
      };
    };

    for (const pos of BATTLE_STAGE_SLOTS.foeBackSlots) {
      const times = [0, 60, 150, 300, 420] as const;
      const samples = times.map((ms) => sampleRadii(pos, 1.0, ms));
      expect(samples[1]!.outerR, 'outerR(60ms) < outerR(0ms) - 1.5 (zero initial stall)').toBeLessThan(
        samples[0]!.outerR - 1.5,
      );
      expect(samples[1]!.innerR, 'innerR(60ms) < innerR(0ms) - 1.2 (zero initial stall)').toBeLessThan(
        samples[0]!.innerR - 1.2,
      );
      for (let i = 1; i < samples.length; i += 1) {
        expect(samples[i]!.outerR, `outerR strictly decreasing at ${times[i]}ms`).toBeLessThan(samples[i - 1]!.outerR);
        expect(samples[i]!.innerR, `innerR strictly decreasing at ${times[i]}ms`).toBeLessThan(samples[i - 1]!.innerR);
      }
      expect(samples[0]!.outerR - samples[4]!.outerR, 'total outerR contraction >= 6px').toBeGreaterThanOrEqual(6);
      expect(samples[0]!.innerR - samples[4]!.innerR, 'total innerR contraction >= 6px').toBeGreaterThanOrEqual(6);
      expect(samples[4]!.outerR, 'locked outerR retains authority >= 31px').toBeGreaterThanOrEqual(31);

      // Continuous scaling across scale=0.499 vs 0.500 (zero discontinuity cliff)
      for (const ageMs of [0, 420] as const) {
        const sLow = sampleRadii(pos, 0.499, ageMs);
        const sHigh = sampleRadii(pos, 0.5, ageMs);
        expect(Math.abs(sHigh.outerR - sLow.outerR), `age=${ageMs}: outerR cliff < 0.5px`).toBeLessThan(0.5);
        expect(Math.abs(sHigh.innerR - sLow.innerR), `age=${ageMs}: innerR cliff < 0.5px`).toBeLessThan(0.5);
      }
    }
  });

  it('[P1-3] keeps reducedStimulus compact and uninflated in both drawBindSuccess (wings <= 34/48px, jade frame 1.6px) and drawBindAttempt (rsStrokes <= rmStrokes, rs lineWidth <= full)', () => {
    // 1. drawBindSuccess reducedStimulus restraint
    for (const slot of [
      { label: 'foeBack0', pos: BATTLE_STAGE_SLOTS.foeBackSlots[0], backRow: true, maxRsWingX: 34 },
      { label: 'foeBack1', pos: BATTLE_STAGE_SLOTS.foeBackSlots[1], backRow: true, maxRsWingX: 34 },
      { label: 'foeFront', pos: BATTLE_STAGE_SLOTS.foeFront, backRow: false, maxRsWingX: 48 },
    ] as const) {
      const fullDir = new BattleVfxDirector({ maxParticles: 0 });
      const rsDir = new BattleVfxDirector({ reducedMotion: false, reducedStimulus: true, maxParticles: 0 });
      const rmDir = new BattleVfxDirector({ reducedMotion: true, reducedStimulus: false, maxParticles: 0 });

      for (const d of [fullDir, rsDir, rmDir]) {
        d.trigger(makeEvent(`p1_3_bs_${slot.label}`, 'bind_success', 'foe_b0', 90), {
          targetPos: slot.pos,
          codexButtonPos: { x: 1096, y: 24 },
        });
        const fx = isolateStageKind(d, 'bind_success')[0]!;
        fx.ageMs = fx.durationMs * 0.35;
      }

      const fullRec = createAuthorityRecorder();
      const rsRec = createAuthorityRecorder();
      const rmRec = createAuthorityRecorder();
      fullDir.draw(fullRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      rsDir.draw(rsRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      rmDir.draw(rmRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');

      // Locked r16 stroke/fill contract
      expect(fullRec.strokes.length, `${slot.label}: fullStrokes === rsStrokes + 1`).toBe(rsRec.strokes.length + 1);
      expect(fullRec.fills.length, `${slot.label}: fullFills === rsFills`).toBe(rsRec.fills.length);

      // Wings in rs stay compactly hugged to static outer ring (<= 34px backRow / <= 48px frontRow) and zero miter
      const rsAmberWing = rsRec.strokes.find((s) => s.arcs.length === 0 && s.segs.length === 10);
      const rsJadeWing = rsRec.strokes.find((s) => s.arcs.length === 0 && s.segs.length === 6);
      expect(rsAmberWing, `${slot.label}: rs amber wing exists`).toBeDefined();
      expect(rsJadeWing, `${slot.label}: rs jade wing exists`).toBeDefined();
      for (const rw of [rsAmberWing!, rsJadeWing!]) {
        expect(rw.lineJoin, `${slot.label}: rs wing must not use miter`).not.toBe('miter');
        expect(rw.maxX - slot.pos.x, `${slot.label}: rs wing outer X <= ${slot.maxRsWingX}`).toBeLessThanOrEqual(
          slot.maxRsWingX,
        );
        expect(slot.pos.x - rw.minX, `${slot.label}: rs wing left X <= ${slot.maxRsWingX}`).toBeLessThanOrEqual(
          slot.maxRsWingX,
        );
      }

      // Full wings also avoid miter
      const fullAmberWing = fullRec.strokes.find((s) => s.arcs.length === 0 && s.segs.length === 10);
      const fullJadeWing = fullRec.strokes.find((s) => s.arcs.length === 0 && s.segs.length === 6);
      expect(fullAmberWing!.lineJoin).not.toBe('miter');
      expect(fullJadeWing!.lineJoin).not.toBe('miter');

      // Outer jade seal frame strokeRect lineWidth === 1.6 in BOTH rs and rm
      const rsJadeFrame = rsRec.strokes.find((s) => s.op === 'strokeRect' && isColorToken(s.style, PALETTE.jadeBright));
      const rmJadeFrame = rmRec.strokes.find((s) => s.op === 'strokeRect' && isColorToken(s.style, PALETTE.jadeBright));
      expect(rsJadeFrame?.lineWidth, `${slot.label}: rs jade frame lineWidth === 1.6`).toBeCloseTo(1.6, 3);
      expect(rmJadeFrame?.lineWidth, `${slot.label}: rm jade frame lineWidth === 1.6`).toBeCloseTo(1.6, 3);

      // inkDeep backdrop in rs stays light & eye-friendly (strictly thinner than full)
      const fullBackdrop = fullRec.strokes.find((s) => isColorToken(s.style, PALETTE.inkDeep) && s.segs.length >= 60);
      const rsBackdrop = rsRec.strokes.find((s) => isColorToken(s.style, PALETTE.inkDeep) && s.segs.length >= 60);
      expect(rsBackdrop, `${slot.label}: rs inkDeep backdrop exists`).toBeDefined();
      expect(rsBackdrop!.lineWidth, `${slot.label}: rs backdrop thinner than full`).toBeLessThan(
        fullBackdrop!.lineWidth - 1.5,
      );
      expect(rsBackdrop!.maxX - slot.pos.x, `${slot.label}: rs backdrop stays <= ${slot.maxRsWingX}`).toBeLessThanOrEqual(
        slot.maxRsWingX,
      );
    }

    // 2. drawBindAttempt reducedStimulus: rsStrokes <= rmStrokes and rs lineWidth <= full
    for (const slot of [
      { label: 'foeBack0', pos: BATTLE_STAGE_SLOTS.foeBackSlots[0] },
      { label: 'foeFront', pos: BATTLE_STAGE_SLOTS.foeFront },
    ] as const) {
      const fullDir = new BattleVfxDirector({ maxParticles: 0 });
      const rsDir = new BattleVfxDirector({ reducedMotion: false, reducedStimulus: true, maxParticles: 0 });
      const rmDir = new BattleVfxDirector({ reducedMotion: true, reducedStimulus: false, maxParticles: 0 });

      for (const d of [fullDir, rsDir, rmDir]) {
        d.trigger(makeEvent(`p1_3_ba_${slot.label}`, 'bind_attempt', 'foe_b0', 78), {
          targetPos: slot.pos,
          bindChancePct: 78,
        });
        const fx = isolateStageKind(d, 'bind_attempt')[0]!;
        fx.ageMs = fx.durationMs * 0.65;
      }

      const fullRec = createAuthorityRecorder();
      const rsRec = createAuthorityRecorder();
      const rmRec = createAuthorityRecorder();
      fullDir.draw(fullRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      rsDir.draw(rsRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      rmDir.draw(rmRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');

      expect(rsRec.strokes.length, `${slot.label}: rs strokes <= rm strokes`).toBeLessThanOrEqual(rmRec.strokes.length);
      expect(rsRec.strokes.length, `${slot.label}: rs strokes < full strokes`).toBeLessThan(fullRec.strokes.length);

      const rsMaxLw = Math.max(...rsRec.strokes.map((s) => s.lineWidth));
      const fullMaxLw = Math.max(...fullRec.strokes.map((s) => s.lineWidth));
      expect(rsMaxLw, `${slot.label}: rs max lineWidth <= full max lineWidth`).toBeLessThanOrEqual(fullMaxLw);

      // Outer ring in rs has single arc stroke (no inkDeep backing) and lineWidth <= 2.4; back-row static outerR restrained
      const rsOuterArcs = rsRec.strokes.filter(
        (s) => s.arcs.length === 1 && Math.abs(s.arcs[0]!.endAngle - s.arcs[0]!.startAngle) >= Math.PI * 2 - 1e-4,
      );
      expect(rsOuterArcs.length, `${slot.label}: rs emits 1 outer ring arc (no inkDeep arc inflation)`).toBe(1);
      expect(rsOuterArcs[0]!.lineWidth, `${slot.label}: rs outer ring lineWidth === 2.4`).toBeCloseTo(2.4, 3);
      if (slot.label === 'foeBack0') {
        expect(rsOuterArcs[0]!.arcs[0]!.worldRadiusX, 'back-row rs static outerR stays restrained <= 30px').toBeLessThanOrEqual(
          30,
        );
      }
    }
  });

  it('[P2-1] prevents active bind_attempt & bind_success from bouncing back to full flare brightness after live setReducedStimulus(true) -> setReducedStimulus(false)', () => {
    const pos = BATTLE_STAGE_SLOTS.foeBackSlots[0];

    // 1. Live toggle on bind_attempt
    const baFull = new BattleVfxDirector({ maxParticles: 0 });
    const baToggle = new BattleVfxDirector({ maxParticles: 0 });
    for (const d of [baFull, baToggle]) {
      d.trigger(makeEvent('p2_1_ba', 'bind_attempt', 'foe_b0', 78), {
        targetPos: pos,
        bindChancePct: 78,
      });
      const fx = isolateStageKind(d, 'bind_attempt')[0]!;
      fx.ageMs = fx.durationMs * 0.65;
    }

    baToggle.setReducedStimulus(true);
    baToggle.draw(createAuthorityRecorder().ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    expect(isolateStageKind(baToggle, 'bind_attempt')[0]!.suppressCoreFlare).toBe(true);

    baToggle.setReducedStimulus(false);
    const baFullRec = createAuthorityRecorder();
    const baAfterRec = createAuthorityRecorder();
    baFull.draw(baFullRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    baToggle.draw(baAfterRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    assertCleanRecorder(baAfterRec, 'bind_attempt after live rs toggle-back');

    const baFullWings = baFullRec.strokes.filter((s) => s.arcs.length === 0 && s.segs.length >= 6);
    const baAfterWings = baAfterRec.strokes.filter((s) => s.arcs.length === 0 && s.segs.length >= 6);
    expect(baFullWings.some((s) => isColorToken(s.style, PALETTE.textPrimary)), 'full bind_attempt emits textPrimary highlight').toBe(true);
    expect(baAfterWings.some((s) => isColorToken(s.style, PALETTE.textPrimary)), 'suppressed bind_attempt skips textPrimary wing highlight').toBe(false);
    const fullAmberWing = baFullWings.find((s) => isColorToken(s.style, PALETTE.amberBright));
    const afterAmberWing = baAfterWings.find((s) => !isColorToken(s.style, PALETTE.inkDeep));
    expect(afterAmberWing, 'suppressed bind_attempt retains damped wing contour').toBeDefined();
    expect(afterAmberWing!.effectiveAlpha, 'suppressed bind_attempt wing alpha stays damped').toBeLessThan(
      fullAmberWing!.effectiveAlpha - 0.25,
    );

    // 2. Live toggle on bind_success
    const bsFull = new BattleVfxDirector({ maxParticles: 0 });
    const bsToggle = new BattleVfxDirector({ maxParticles: 0 });
    for (const d of [bsFull, bsToggle]) {
      d.trigger(makeEvent('p2_1_bs', 'bind_success', 'foe_b0', 92), {
        targetPos: pos,
        codexButtonPos: { x: 1096, y: 24 },
      });
      const fx = isolateStageKind(d, 'bind_success')[0]!;
      fx.ageMs = fx.durationMs * 0.35;
    }

    bsToggle.setReducedStimulus(true);
    bsToggle.draw(createAuthorityRecorder().ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    expect(isolateStageKind(bsToggle, 'bind_success')[0]!.suppressCoreFlare).toBe(true);

    bsToggle.setReducedStimulus(false);
    const bsFullRec = createAuthorityRecorder();
    const bsAfterRec = createAuthorityRecorder();
    bsFull.draw(bsFullRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    bsToggle.draw(bsAfterRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    assertCleanRecorder(bsAfterRec, 'bind_success after live rs toggle-back');

    expect(bsAfterRec.paints.some((p) => isWarmIvoryOrWhite(p.style)), '0 #FFF6DF/#FFFFFF after toggle-back').toBe(false);
    const bsFullArcs = bsFullRec.strokes.filter((s) => s.arcs.length === 1);
    const bsAfterArcs = bsAfterRec.strokes.filter((s) => s.arcs.length === 1);
    expect(bsAfterArcs[0]!.effectiveAlpha, 'outer shockwave alpha stays damped').toBeLessThan(
      bsFullArcs[0]!.effectiveAlpha - 0.03,
    );
    expect(bsAfterArcs[0]!.lineWidth, 'outer shockwave lineWidth stays damped').toBeLessThan(
      bsFullArcs[0]!.lineWidth,
    );
    expect(bsAfterArcs[1]!.effectiveAlpha, 'jade shockwave alpha stays damped').toBeLessThan(
      bsFullArcs[1]!.effectiveAlpha - 0.03,
    );
    expect(bsAfterArcs[1]!.lineWidth, 'jade shockwave lineWidth stays damped').toBeLessThan(
      bsFullArcs[1]!.lineWidth,
    );
    const bsFullStar = bsFullRec.strokes.find((s) => s.arcs.length === 0 && s.segs.length === 1);
    const bsAfterStar = bsAfterRec.strokes.find((s) => s.arcs.length === 0 && s.segs.length === 1);
    expect(bsAfterStar!.effectiveAlpha, 'starburst alpha stays damped').toBeLessThan(
      bsFullStar!.effectiveAlpha - 0.04,
    );
    expect(bsAfterStar!.lineWidth, 'starburst lineWidth stays damped').toBeLessThan(bsFullStar!.lineWidth);
    const bsAfterJadeFrame = bsAfterRec.strokes.find(
      (s) => s.op === 'strokeRect' && isColorToken(s.style, PALETTE.jadeBright),
    );
    expect(bsAfterJadeFrame?.lineWidth, 'jade frame stays restrained at 1.6px after toggle-back').toBeCloseTo(1.6, 3);
  });
});
