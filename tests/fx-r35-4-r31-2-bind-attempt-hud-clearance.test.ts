import { describe, expect, it } from 'vitest';
import { BATTLE_STAGE_SLOTS, VIEWPORT, type Point2D } from '../src/render/coords';
import { PALETTE } from '../src/render/palette';
import { BattleVfxDirector } from '../src/render/vfx';
import type { BattleEventView } from '../src/ui/viewModel';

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
}

interface InternalParticleSlot {
  active: boolean;
  kind: string;
  ageMs: number;
  durationMs: number;
  x: number;
  y: number;
  startX: number;
  startY: number;
  ctrlX: number;
  ctrlY: number;
  endX: number;
  endY: number;
  size: number;
  color: string;
  accentColor: string;
  alpha: number;
}

interface DirectorInternals {
  stageEffects: InternalStageEffect[];
  particles: InternalParticleSlot[];
  activeParticleCount: number;
}

interface Affine2D {
  readonly a: number;
  readonly b: number;
  readonly c: number;
  readonly d: number;
  readonly e: number;
  readonly f: number;
}

interface RecordedPaint {
  readonly op: 'stroke' | 'fill' | 'fillRect' | 'strokeRect';
  readonly style: string;
  readonly effectiveAlpha: number;
  readonly lineWidth: number;
  readonly minX: number;
  readonly maxX: number;
  readonly minY: number;
  readonly maxY: number;
}

interface BoundsRecorder {
  readonly ctx: CanvasRenderingContext2D;
  readonly paints: RecordedPaint[];
  readonly strokes: RecordedPaint[];
  readonly vertices: Point2D[];
  readonly nonFiniteCalls: string[];
  readonly domainViolations: string[];
  readonly shadowBlurWrites: number[];
  readonly saveDepth: () => number;
}

function getInternals(dir: BattleVfxDirector): DirectorInternals {
  return dir as unknown as DirectorInternals;
}

function makeBindEvent(id: string, targetId: string, value: number): BattleEventView {
  return {
    id,
    kind: 'bind_attempt',
    sourceId: 'ally_1',
    targetId,
    value,
    effectiveness: 'neutral',
    label: '缔契',
  };
}

function parseColorAlpha(style: string): number {
  const m = style.match(/rgba\(\s*[\d.]+\s*,\s*[\d.]+\s*,\s*[\d.]+\s*,\s*([\d.]+)\s*\)/i);
  return m?.[1] !== undefined ? Number(m[1]) : 1;
}

function isWarmIvoryStyle(style: string): boolean {
  const s = style.trim().toLowerCase().replace(/\s+/g, '');
  if (s === '#fff6df') return true;
  const rgb = s.match(/^rgba?\((\d+),(\d+),(\d+)/);
  if (rgb?.[1] !== undefined && rgb[2] !== undefined && rgb[3] !== undefined) {
    return Number(rgb[1]) === 255 && Number(rgb[2]) === 246 && Number(rgb[3]) === 223;
  }
  return false;
}

function createBoundsRecorder(): BoundsRecorder {
  let fillStyle: string = PALETTE.inkDeep;
  let strokeStyle: string = PALETTE.inkDeep;
  let globalAlpha = 1;
  let lineWidth = 1;
  let shadowBlurVal = 0;
  let depth = 0;
  let tf: Affine2D = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };
  const stack: Array<{
    fillStyle: string;
    strokeStyle: string;
    globalAlpha: number;
    lineWidth: number;
    tf: Affine2D;
  }> = [];

  let pathMinX = Infinity;
  let pathMaxX = -Infinity;
  let pathMinY = Infinity;
  let pathMaxY = -Infinity;
  let hasPathPoints = false;

  const paints: RecordedPaint[] = [];
  const strokes: RecordedPaint[] = [];
  const vertices: Point2D[] = [];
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

  const recordPoint = (lx: number, ly: number): void => {
    const w = toWorld(lx, ly);
    vertices.push(w);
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
    lineCap: 'butt',
    lineJoin: 'miter',
    miterLimit: 10,
    font: '12px sans-serif',
    textAlign: 'center',
    textBaseline: 'middle',
    save(): void {
      depth += 1;
      stack.push({ fillStyle, strokeStyle, globalAlpha, lineWidth, tf: { ...tf } });
    },
    restore(): void {
      depth -= 1;
      const top = stack.pop();
      if (top !== undefined) {
        fillStyle = top.fillStyle;
        strokeStyle = top.strokeStyle;
        globalAlpha = top.globalAlpha;
        lineWidth = top.lineWidth;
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
      recordPoint(x, y);
    },
    lineTo(x: number, y: number): void {
      checkFinite('lineTo', [x, y]);
      recordPoint(x, y);
    },
    arc(x: number, y: number, r: number, startAngle: number, endAngle: number): void {
      checkFinite('arc', [x, y, r, startAngle, endAngle]);
      if (r < 0) domainViolations.push(`arc negative r=${r}`);
      const steps = 32;
      for (let i = 0; i <= steps; i += 1) {
        const ang = startAngle + ((endAngle - startAngle) * i) / steps;
        recordPoint(x + Math.cos(ang) * r, y + Math.sin(ang) * r);
      }
      // Also sample analytical world-Y and world-X extrema when full sweep covers them
      const span = Math.abs(endAngle - startAngle);
      if (span >= Math.PI * 2 - 1e-4) {
        const extYAng = Math.atan2(tf.d, tf.b);
        const extXAng = Math.atan2(tf.c, tf.a);
        for (const a of [extYAng, extYAng + Math.PI, extXAng, extXAng + Math.PI]) {
          recordPoint(x + Math.cos(a) * r, y + Math.sin(a) * r);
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
        recordPoint(x + lx * cr - ly * sr, y + lx * sr + ly * cr);
      }
    },
    quadraticCurveTo(cpx: number, cpy: number, x: number, y: number): void {
      checkFinite('quadraticCurveTo', [cpx, cpy, x, y]);
      recordPoint(cpx, cpy);
      recordPoint(x, y);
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
      recordPoint(cp1x, cp1y);
      recordPoint(cp2x, cp2y);
      recordPoint(x, y);
    },
    stroke(): void {
      if (!hasPathPoints) return;
      const halfLw = lineWidth * 0.5;
      const rec: RecordedPaint = {
        op: 'stroke',
        style: strokeStyle,
        effectiveAlpha: globalAlpha * parseColorAlpha(strokeStyle),
        lineWidth,
        minX: pathMinX - halfLw,
        maxX: pathMaxX + halfLw,
        minY: pathMinY - halfLw,
        maxY: pathMaxY + halfLw,
      };
      paints.push(rec);
      strokes.push(rec);
    },
    fill(): void {
      if (!hasPathPoints) return;
      const rec: RecordedPaint = {
        op: 'fill',
        style: fillStyle,
        effectiveAlpha: globalAlpha * parseColorAlpha(fillStyle),
        lineWidth,
        minX: pathMinX,
        maxX: pathMaxX,
        minY: pathMinY,
        maxY: pathMaxY,
      };
      paints.push(rec);
    },
    fillRect(x: number, y: number, w: number, h: number): void {
      checkFinite('fillRect', [x, y, w, h]);
      const p0 = toWorld(x, y);
      const p1 = toWorld(x + w, y + h);
      paints.push({
        op: 'fillRect',
        style: fillStyle,
        effectiveAlpha: globalAlpha * parseColorAlpha(fillStyle),
        lineWidth,
        minX: Math.min(p0.x, p1.x),
        maxX: Math.max(p0.x, p1.x),
        minY: Math.min(p0.y, p1.y),
        maxY: Math.max(p0.y, p1.y),
      });
    },
    strokeRect(x: number, y: number, w: number, h: number): void {
      checkFinite('strokeRect', [x, y, w, h]);
      const halfLw = lineWidth * 0.5;
      const p0 = toWorld(x, y);
      const p1 = toWorld(x + w, y + h);
      const rec: RecordedPaint = {
        op: 'strokeRect',
        style: strokeStyle,
        effectiveAlpha: globalAlpha * parseColorAlpha(strokeStyle),
        lineWidth,
        minX: Math.min(p0.x, p1.x) - halfLw,
        maxX: Math.max(p0.x, p1.x) + halfLw,
        minY: Math.min(p0.y, p1.y) - halfLw,
        maxY: Math.max(p0.y, p1.y) + halfLw,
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
    vertices,
    nonFiniteCalls,
    domainViolations,
    shadowBlurWrites,
    saveDepth: () => depth,
  };
}

function assertCleanRecorder(rec: BoundsRecorder, label: string): void {
  expect(rec.nonFiniteCalls, `${label}: zero non-finite canvas calls`).toEqual([]);
  expect(rec.domainViolations, `${label}: zero canvas domain violations`).toEqual([]);
  expect(rec.shadowBlurWrites, `${label}: zero shadow-blur writes`).toEqual([]);
  expect(rec.saveDepth(), `${label}: balanced save/restore`).toBe(0);
}

function sampleQuadBezier(
  sx: number,
  sy: number,
  cx: number,
  cy: number,
  ex: number,
  ey: number,
  u: number,
): Point2D {
  const inv = 1 - u;
  return {
    x: inv * inv * sx + 2 * inv * u * cx + u * u * ex,
    y: inv * inv * sy + 2 * inv * u * cy + u * u * ey,
  };
}

describe('[R35-4][P2] + [R31-2][P1] bind_attempt HUD clearance (triggerBindAttempt sparks + drawBindAttempt rings/rays)', () => {
  const MODES = [
    { label: 'full', reducedMotion: false, reducedStimulus: false, expectedSparks: 12, calm: false },
    { label: 'reducedStimulus', reducedMotion: false, reducedStimulus: true, expectedSparks: 12, calm: true },
    { label: 'reducedMotion', reducedMotion: true, reducedStimulus: false, expectedSparks: 0, calm: true },
  ] as const;

  const TIME_FRACS = [0, 0.05, 0.15, 0.35, 0.55, 0.75, 0.95] as const;
  const SCALES = [1.0, 1.5] as const;
  const EXPLICIT_ANGLES = [0, Math.PI * 0.25, Math.PI * 0.5, Math.PI * 0.75] as const;

  it('[R35-4][P2] keeps front-row converge_spark start/ctrl/end, sampled Bezier p(u), and rendered paints strictly inside y in (219, 382) and x in [16, 1264] with exact 12 (full/RS) / 0 (RM) particles', () => {
    const frontAnchors: ReadonlyArray<{ readonly label: string; readonly pos: Point2D }> = [
      { label: 'foeFront(y=312)', pos: BATTLE_STAGE_SLOTS.foeFront },
      { label: 'foeFront(y=300)', pos: { x: BATTLE_STAGE_SLOTS.foeFront.x, y: 300 } },
    ];

    for (const anchor of frontAnchors) {
      for (const mode of MODES) {
        for (let seed = 0; seed < 6; seed += 1) {
          const dir = new BattleVfxDirector({
            reducedMotion: mode.reducedMotion,
            reducedStimulus: mode.reducedStimulus,
            maxParticles: 80,
          });
          dir.trigger(makeBindEvent(`r35_4_spark_${anchor.label}_${mode.label}_${seed}`, 'foe_1', 72), {
            targetPos: anchor.pos,
            bindChancePct: 72,
          });

          const internals = getInternals(dir);
          const sparks = internals.particles.filter((p) => p.active && p.kind === 'converge_spark');
          expect(sparks, `${anchor.label} ${mode.label} seed=${seed}: exact spark count`).toHaveLength(
            mode.expectedSparks,
          );

          // Verify every converge_spark start/ctrl/end & full Bezier curve p(u) clears front-row HUD band (219, 382)
          for (let idx = 0; idx < sparks.length; idx += 1) {
            const s = sparks[idx]!;
            const tag = `${anchor.label} ${mode.label} seed=${seed} spark[${idx}]`;
            expect(s.startY, `${tag}: startY > 219`).toBeGreaterThan(219);
            expect(s.startY, `${tag}: startY < 382`).toBeLessThan(382);
            expect(s.ctrlY, `${tag}: ctrlY > 219`).toBeGreaterThan(219);
            expect(s.ctrlY, `${tag}: ctrlY < 382`).toBeLessThan(382);
            expect(s.endY, `${tag}: endY > 219`).toBeGreaterThan(219);
            expect(s.endY, `${tag}: endY < 382`).toBeLessThan(382);
            expect(s.startX, `${tag}: startX >= 16`).toBeGreaterThanOrEqual(16);
            expect(s.startX, `${tag}: startX <= 1264`).toBeLessThanOrEqual(1264);
            expect(s.ctrlX, `${tag}: ctrlX >= 16`).toBeGreaterThanOrEqual(16);
            expect(s.ctrlX, `${tag}: ctrlX <= 1264`).toBeLessThanOrEqual(1264);
            expect(s.endX, `${tag}: endX >= 16`).toBeGreaterThanOrEqual(16);
            expect(s.endX, `${tag}: endX <= 1264`).toBeLessThanOrEqual(1264);

            for (let step = 0; step <= 20; step += 1) {
              const u = step / 20;
              const pt = sampleQuadBezier(s.startX, s.startY, s.ctrlX, s.ctrlY, s.endX, s.endY, u);
              expect(pt.y, `${tag} u=${u.toFixed(2)}: p(u).y > 219`).toBeGreaterThan(219);
              expect(pt.y, `${tag} u=${u.toFixed(2)}: p(u).y < 382`).toBeLessThan(382);
              expect(pt.x, `${tag} u=${u.toFixed(2)}: p(u).x >= 16`).toBeGreaterThanOrEqual(16);
              expect(pt.x, `${tag} u=${u.toFixed(2)}: p(u).x <= 1264`).toBeLessThanOrEqual(1264);
            }
          }

          // Isolate particles only and verify rendered spark diamonds stay inside (219, 382) across converge lifetime
          internals.stageEffects = [];
          for (const dtSec of [0, 0.05, 0.1, 0.14, 0.11]) {
            if (dtSec > 0) dir.update(dtSec);
            const liveRec = createBoundsRecorder();
            dir.draw(liveRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
            assertCleanRecorder(liveRec, `${anchor.label} ${mode.label} seed=${seed} sparks dt=${dtSec}`);
            if (mode.expectedSparks === 0) {
              expect(liveRec.paints.length).toBe(0);
              continue;
            }
            expect(liveRec.paints.length).toBeGreaterThan(0);
            for (const p of liveRec.paints) {
              expect(p.minY, `${anchor.label} ${mode.label} seed=${seed} dt=${dtSec}: minY > 219`).toBeGreaterThan(219);
              expect(p.maxY, `${anchor.label} ${mode.label} seed=${seed} dt=${dtSec}: maxY < 382`).toBeLessThan(382);
              expect(p.minX, `${anchor.label} ${mode.label} seed=${seed} dt=${dtSec}: minX >= 16`).toBeGreaterThanOrEqual(16);
              expect(p.maxX, `${anchor.label} ${mode.label} seed=${seed} dt=${dtSec}: maxX <= 1264`).toBeLessThanOrEqual(1264);
              if (mode.calm) {
                expect(
                  isWarmIvoryStyle(p.style),
                  `${anchor.label} ${mode.label} seed=${seed}: 0 #FFF6DF in calm modes`,
                ).toBe(false);
              }
            }
          }
        }
      }
    }
  });

  it('[R31-2][P1] keeps front-row drawBindAttempt rings, ticks, rays, and vertices strictly inside y in (219, 382) and x in [16, 1264] across full/RS/RM, seeds, angles, t=0..0.95, and scale=1.0/1.5', () => {
    const frontAnchors: ReadonlyArray<{ readonly label: string; readonly pos: Point2D }> = [
      { label: 'foeFront(y=312)', pos: BATTLE_STAGE_SLOTS.foeFront },
      { label: 'foeFront(y=300)', pos: { x: BATTLE_STAGE_SLOTS.foeFront.x, y: 300 } },
    ];

    for (const anchor of frontAnchors) {
      for (const mode of MODES) {
        for (let seed = 0; seed < 6; seed += 1) {
          const dir = new BattleVfxDirector({
            reducedMotion: mode.reducedMotion,
            reducedStimulus: mode.reducedStimulus,
            maxParticles: 0,
          });
          dir.trigger(makeBindEvent(`r31_2_ring_${anchor.label}_${mode.label}_${seed}`, 'foe_1', 72), {
            targetPos: anchor.pos,
            bindChancePct: 72,
          });

          const internals = getInternals(dir);
          const bindFx = internals.stageEffects.find((fx) => fx.kind === 'bind_attempt');
          expect(bindFx, `${anchor.label} ${mode.label}: bind_attempt stage effect present`).toBeDefined();
          if (!bindFx) continue;
          const testAngles = seed < EXPLICIT_ANGLES.length ? [EXPLICIT_ANGLES[seed]!] : [bindFx.angle];
          for (const ang of testAngles) {
            bindFx.angle = ang;
            for (const sc of SCALES) {
              bindFx.scale = sc;
              for (const tFrac of TIME_FRACS) {
                bindFx.ageMs = bindFx.durationMs * tFrac;
                const rec = createBoundsRecorder();
                dir.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
                const tag = `${anchor.label} ${mode.label} seed=${seed} ang=${ang.toFixed(2)} sc=${sc} t=${tFrac}`;
                assertCleanRecorder(rec, tag);
                expect(rec.strokes.length, `${tag}: renders strokes`).toBeGreaterThan(0);
                for (const p of rec.paints) {
                  expect(p.minY, `${tag}: paint minY > 219`).toBeGreaterThan(219);
                  expect(p.maxY, `${tag}: paint maxY < 382`).toBeLessThan(382);
                  expect(p.minX, `${tag}: paint minX >= 16`).toBeGreaterThanOrEqual(16);
                  expect(p.maxX, `${tag}: paint maxX <= 1264`).toBeLessThanOrEqual(1264);
                  if (mode.calm) {
                    expect(isWarmIvoryStyle(p.style), `${tag}: 0 #FFF6DF in calm mode`).toBe(false);
                  }
                }
                for (const v of rec.vertices) {
                  expect(v.y, `${tag}: vertex.y > 219`).toBeGreaterThan(219);
                  expect(v.y, `${tag}: vertex.y < 382`).toBeLessThan(382);
                  expect(v.x, `${tag}: vertex.x >= 16`).toBeGreaterThanOrEqual(16);
                  expect(v.x, `${tag}: vertex.x <= 1264`).toBeLessThanOrEqual(1264);
                }
              }
            }
          }
        }
      }
    }
  });

  it('keeps back-row drawBindAttempt geometry AND converge_spark trajectories strictly inside y in (288, 384) and x in [16, 1264] across foeBackSlots[0..1] (y=334 & y=336), full/RS/RM, and scale=1.0/1.5', () => {
    const backAnchors: ReadonlyArray<{ readonly label: string; readonly pos: Point2D }> = [
      { label: 'foeBack0(y=334)', pos: BATTLE_STAGE_SLOTS.foeBackSlots[0] },
      { label: 'foeBack1(y=334)', pos: BATTLE_STAGE_SLOTS.foeBackSlots[1] },
      { label: 'foeBack0(y=336)', pos: { x: BATTLE_STAGE_SLOTS.foeBackSlots[0].x, y: 336 } },
      { label: 'foeBack1(y=336)', pos: { x: BATTLE_STAGE_SLOTS.foeBackSlots[1].x, y: 336 } },
    ];

    for (const anchor of backAnchors) {
      for (const mode of MODES) {
        for (let seed = 0; seed < 4; seed += 1) {
          const dir = new BattleVfxDirector({
            reducedMotion: mode.reducedMotion,
            reducedStimulus: mode.reducedStimulus,
            maxParticles: 80,
          });
          dir.trigger(makeBindEvent(`r31_2_back_${anchor.label}_${mode.label}_${seed}`, 'foe_b0', 70), {
            targetPos: anchor.pos,
            bindChancePct: 70,
          });

          const internals = getInternals(dir);
          const sparks = internals.particles.filter((p) => p.active && p.kind === 'converge_spark');
          expect(sparks, `${anchor.label} ${mode.label} seed=${seed}: exact spark count`).toHaveLength(
            mode.expectedSparks,
          );

          for (let idx = 0; idx < sparks.length; idx += 1) {
            const s = sparks[idx]!;
            const tag = `${anchor.label} ${mode.label} seed=${seed} spark[${idx}]`;
            for (let step = 0; step <= 20; step += 1) {
              const u = step / 20;
              const pt = sampleQuadBezier(s.startX, s.startY, s.ctrlX, s.ctrlY, s.endX, s.endY, u);
              expect(pt.y, `${tag} u=${u.toFixed(2)}: p(u).y > 288`).toBeGreaterThan(288);
              expect(pt.y, `${tag} u=${u.toFixed(2)}: p(u).y < 384`).toBeLessThan(384);
              expect(pt.x, `${tag} u=${u.toFixed(2)}: p(u).x >= 16`).toBeGreaterThanOrEqual(16);
              expect(pt.x, `${tag} u=${u.toFixed(2)}: p(u).x <= 1264`).toBeLessThanOrEqual(1264);
            }
          }

          const bindFx = internals.stageEffects.find((fx) => fx.kind === 'bind_attempt');
          expect(bindFx?.isBackRow).toBe(true);
          if (!bindFx) continue;
          bindFx.angle = EXPLICIT_ANGLES[seed % EXPLICIT_ANGLES.length]!;

          for (const sc of SCALES) {
            bindFx.scale = sc;
            for (const tFrac of TIME_FRACS) {
              bindFx.ageMs = bindFx.durationMs * tFrac;
              const rec = createBoundsRecorder();
              dir.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
              const tag = `${anchor.label} ${mode.label} seed=${seed} sc=${sc} t=${tFrac}`;
              assertCleanRecorder(rec, tag);
              expect(rec.strokes.length, `${tag}: renders strokes`).toBeGreaterThan(0);
              for (const p of rec.paints) {
                expect(p.minY, `${tag}: paint minY > 288`).toBeGreaterThan(288);
                expect(p.maxY, `${tag}: paint maxY < 384`).toBeLessThan(384);
                expect(p.minX, `${tag}: paint minX >= 16`).toBeGreaterThanOrEqual(16);
                expect(p.maxX, `${tag}: paint maxX <= 1264`).toBeLessThanOrEqual(1264);
                if (mode.calm) {
                  expect(isWarmIvoryStyle(p.style), `${tag}: 0 #FFF6DF in calm mode`).toBe(false);
                }
              }
            }
          }
        }
      }
    }
  });

  it('guards non-finite scale/angle/bindChancePct and respects isBackRowX fallback while preserving locked spark/ring contracts', () => {
    // 1. Non-finite stage effect fields draw cleanly without NaN or unbalanced save/restore
    const guardDir = new BattleVfxDirector({ maxParticles: 0 });
    guardDir.trigger(makeBindEvent('r31_2_guard', 'foe_1', 68), {
      targetPos: BATTLE_STAGE_SLOTS.foeFront,
      bindChancePct: 68,
    });
    const guardFx = getInternals(guardDir).stageEffects.find((fx) => fx.kind === 'bind_attempt');
    expect(guardFx).toBeDefined();
    if (guardFx) {
      delete guardFx.isBackRow;
      guardFx.scale = Number.NaN;
      guardFx.angle = Number.NaN;
      guardFx.bindChancePct = Number.NaN;
      guardFx.ageMs = 120;
      const rec = createBoundsRecorder();
      guardDir.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      assertCleanRecorder(rec, 'non-finite scale/angle/bindChancePct fallback');
      expect(rec.strokes.length).toBeGreaterThan(0);
      for (const p of rec.paints) {
        expect(p.minY).toBeGreaterThan(219);
        expect(p.maxY).toBeLessThan(382);
        expect(p.minX).toBeGreaterThanOrEqual(16);
        expect(p.maxX).toBeLessThanOrEqual(1264);
      }
    }

    // 2. Front-row converge_spark preserves locked [110, 154] start radius & 28px end radius while clearing HUD
    const frontPos = BATTLE_STAGE_SLOTS.foeFront;
    const sparkDir = new BattleVfxDirector({ maxParticles: 80 });
    sparkDir.trigger(makeBindEvent('r35_4_contract', 'foe_1', 72), {
      targetPos: frontPos,
      bindChancePct: 72,
    });
    const sparks = getInternals(sparkDir).particles.filter(
      (p) => p.active && p.kind === 'converge_spark',
    );
    expect(sparks).toHaveLength(12);
    for (const s of sparks) {
      const startR = Math.hypot(s.startX - frontPos.x, s.startY - frontPos.y);
      const endR = Math.hypot(s.endX - frontPos.x, s.endY - frontPos.y);
      expect(startR).toBeGreaterThanOrEqual(110 - 0.01);
      expect(startR).toBeLessThanOrEqual(154 + 0.01);
      expect(endR).toBeCloseTo(28, 3);
    }
  });
});
