import { describe, expect, it } from 'vitest';
import { BATTLE_STAGE_SLOTS, VIEWPORT } from '../src/render/coords';
import type { ElementId } from '../src/render/palette';
import { PALETTE } from '../src/render/palette';
import { BattleVfxDirector } from '../src/render/vfx';
import type { BattleEventKind, BattleEventView } from '../src/ui/viewModel';

interface RecordedArc {
  readonly worldX: number;
  readonly worldY: number;
  readonly worldRadius: number;
  readonly worldRadiusY?: number;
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
  readonly op: 'fillRect' | 'strokeRect';
}

interface PaintOp {
  readonly op: 'fill' | 'stroke' | 'fillRect' | 'strokeRect';
  readonly style: string;
  readonly globalAlpha: number;
  readonly effectiveAlpha: number;
  readonly lineWidth: number;
  readonly arcs: readonly RecordedArc[];
  readonly segs: readonly RecordedSeg[];
  readonly rect?: RecordedRect;
}

interface Recorder {
  readonly ctx: CanvasRenderingContext2D;
  readonly paints: PaintOp[];
  readonly fills: PaintOp[];
  readonly strokes: PaintOp[];
  readonly fillRects: RecordedRect[];
  readonly strokeRects: RecordedRect[];
  readonly curves: number;
  readonly nonFiniteCalls: string[];
  readonly shadowBlurWrites: number[];
  readonly saveDepth: () => number;
}

interface InternalStageEffect {
  kind: string;
  ageMs: number;
  durationMs: number;
  x: number;
  y: number;
  sourceX: number;
  sourceY: number;
  auxX: number;
  auxY: number;
  scale: number;
  angle: number;
  seedPhase: number;
  isBackRow?: boolean;
  isHeavy: boolean;
  isCrit?: boolean;
  isDisadvantage?: boolean;
  hasShieldOverlay?: boolean;
  suppressCoreFlare?: boolean;
  multiHitIndex?: number;
}

interface VfxInternals {
  stageEffects: InternalStageEffect[];
  activeParticleCount: number;
  particles: Array<{ active: boolean }>;
}

const ALL_ELEMENTS: readonly ElementId[] = ['metal', 'wood', 'water', 'fire', 'earth'];

function parseColorAlpha(style: string): number {
  const m = style.match(/rgba\(\s*[\d.]+\s*,\s*[\d.]+\s*,\s*[\d.]+\s*,\s*([\d.]+)\s*\)/i);
  return m?.[1] !== undefined ? Number(m[1]) : 1;
}

function hexToRgb(hex: string): readonly [number, number, number] {
  const clean = hex.replace('#', '');
  return [
    parseInt(clean.slice(0, 2), 16),
    parseInt(clean.slice(2, 4), 16),
    parseInt(clean.slice(4, 6), 16),
  ] as const;
}

function isColorStyle(style: string, hex: string): boolean {
  const norm = style.trim().toLowerCase().replace(/\s+/g, '');
  if (norm === hex.toLowerCase()) return true;
  const rgb = norm.match(/^rgba?\((\d+),(\d+),(\d+)/);
  if (rgb?.[1] !== undefined && rgb[2] !== undefined && rgb[3] !== undefined) {
    const [r, g, b] = hexToRgb(hex);
    return Number(rgb[1]) === r && Number(rgb[2]) === g && Number(rgb[3]) === b;
  }
  return false;
}

function isForbiddenWhiteOrIvory(style: string): boolean {
  return isColorStyle(style, '#FFF6DF') || isColorStyle(style, '#FFFFFF');
}

function createCanvasRecorder(): Recorder {
  let fillStyle: string = PALETTE.inkDeep;
  let strokeStyle: string = PALETTE.inkDeep;
  let globalAlpha = 1;
  let lineWidth = 1;
  let shadowBlur = 0;
  let curves = 0;
  let mat = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };
  const stack: Array<{
    fillStyle: string;
    strokeStyle: string;
    globalAlpha: number;
    lineWidth: number;
    mat: typeof mat;
  }> = [];
  let depth = 0;
  let curX = 0;
  let curY = 0;
  let hasCur = false;
  let segs: RecordedSeg[] = [];
  let arcs: RecordedArc[] = [];
  const paints: PaintOp[] = [];
  const fills: PaintOp[] = [];
  const strokes: PaintOp[] = [];
  const fillRects: RecordedRect[] = [];
  const strokeRects: RecordedRect[] = [];
  const nonFiniteCalls: string[] = [];
  const shadowBlurWrites: number[] = [];

  const pt = (x: number, y: number) => ({
    x: mat.a * x + mat.c * y + mat.e,
    y: mat.b * x + mat.d * y + mat.f,
  });
  const check = (name: string, vals: readonly number[]) => {
    for (let i = 0; i < vals.length; i += 1) {
      if (!Number.isFinite(vals[i])) nonFiniteCalls.push(`${name}[${i}]=${String(vals[i])}`);
    }
  };
  const pushOp = (op: PaintOp['op'], style: string, rect?: RecordedRect) => {
    const isRectOp = op === 'fillRect' || op === 'strokeRect';
    const rec: PaintOp = {
      op,
      style,
      globalAlpha,
      effectiveAlpha: globalAlpha * parseColorAlpha(style),
      lineWidth,
      arcs: isRectOp ? [] : arcs.slice(),
      segs: isRectOp ? [] : segs.slice(),
      ...(rect !== undefined ? { rect } : {}),
    };
    paints.push(rec);
    if (op === 'fill' || op === 'fillRect') fills.push(rec);
    else strokes.push(rec);
  };

  const ctx = {
    get fillStyle() {
      return fillStyle;
    },
    set fillStyle(v: string) {
      fillStyle = String(v);
    },
    get strokeStyle() {
      return strokeStyle;
    },
    set strokeStyle(v: string) {
      strokeStyle = String(v);
    },
    get globalAlpha() {
      return globalAlpha;
    },
    set globalAlpha(v: number) {
      check('globalAlpha', [v]);
      globalAlpha = v;
    },
    get lineWidth() {
      return lineWidth;
    },
    set lineWidth(v: number) {
      check('lineWidth', [v]);
      lineWidth = v;
    },
    get shadowBlur() {
      return shadowBlur;
    },
    set shadowBlur(v: number) {
      check('shadowBlur', [v]);
      shadowBlur = v;
      if (v > 0) shadowBlurWrites.push(v);
    },
    lineCap: 'butt',
    lineJoin: 'miter',
    miterLimit: 10,
    font: '12px sans-serif',
    textAlign: 'center',
    textBaseline: 'middle',
    save() {
      depth += 1;
      stack.push({ fillStyle, strokeStyle, globalAlpha, lineWidth, mat: { ...mat } });
    },
    restore() {
      depth -= 1;
      const top = stack.pop();
      if (top) {
        fillStyle = top.fillStyle;
        strokeStyle = top.strokeStyle;
        globalAlpha = top.globalAlpha;
        lineWidth = top.lineWidth;
        mat = top.mat;
      }
    },
    translate(x: number, y: number) {
      check('translate', [x, y]);
      mat = {
        ...mat,
        e: mat.a * x + mat.c * y + mat.e,
        f: mat.b * x + mat.d * y + mat.f,
      };
    },
    scale(sx: number, sy: number) {
      check('scale', [sx, sy]);
      mat = {
        a: mat.a * sx,
        b: mat.b * sx,
        c: mat.c * sy,
        d: mat.d * sy,
        e: mat.e,
        f: mat.f,
      };
    },
    rotate(rad: number) {
      check('rotate', [rad]);
      const c = Math.cos(rad);
      const s = Math.sin(rad);
      mat = {
        a: mat.a * c + mat.c * s,
        b: mat.b * c + mat.d * s,
        c: -mat.a * s + mat.c * c,
        d: -mat.b * s + mat.d * c,
        e: mat.e,
        f: mat.f,
      };
    },
    beginPath() {
      segs = [];
      arcs = [];
      hasCur = false;
    },
    closePath() {},
    setLineDash() {},
    moveTo(x: number, y: number) {
      check('moveTo', [x, y]);
      const p = pt(x, y);
      curX = p.x;
      curY = p.y;
      hasCur = true;
    },
    lineTo(x: number, y: number) {
      check('lineTo', [x, y]);
      const p = pt(x, y);
      if (hasCur) segs.push({ x0: curX, y0: curY, x1: p.x, y1: p.y });
      curX = p.x;
      curY = p.y;
      hasCur = true;
    },
    bezierCurveTo(cp1x: number, cp1y: number, cp2x: number, cp2y: number, x: number, y: number) {
      check('bezierCurveTo', [cp1x, cp1y, cp2x, cp2y, x, y]);
      curves += 1;
      const p = pt(x, y);
      curX = p.x;
      curY = p.y;
      hasCur = true;
    },
    quadraticCurveTo(cpx: number, cpy: number, x: number, y: number) {
      check('quadraticCurveTo', [cpx, cpy, x, y]);
      curves += 1;
      const p = pt(x, y);
      curX = p.x;
      curY = p.y;
      hasCur = true;
    },
    arc(x: number, y: number, r: number, sa: number, ea: number) {
      check('arc', [x, y, r, sa, ea]);
      const p = pt(x, y);
      const sx = Math.hypot(mat.a, mat.b);
      const sy = Math.hypot(mat.c, mat.d);
      arcs.push({
        worldX: p.x,
        worldY: p.y,
        worldRadius: r * Math.max(sx, sy),
        startAngle: sa,
        endAngle: ea,
      });
    },
    ellipse(x: number, y: number, rx: number, ry: number, _rot: number, sa: number, ea: number) {
      check('ellipse', [x, y, rx, ry, sa, ea]);
      const p = pt(x, y);
      const sx = Math.hypot(mat.a, mat.b);
      const sy = Math.hypot(mat.c, mat.d);
      arcs.push({
        worldX: p.x,
        worldY: p.y,
        worldRadius: rx * sx,
        worldRadiusY: ry * sy,
        startAngle: sa,
        endAngle: ea,
      });
    },
    fill() {
      pushOp('fill', fillStyle);
    },
    stroke() {
      pushOp('stroke', strokeStyle);
    },
    fillRect(x: number, y: number, w: number, h: number) {
      check('fillRect', [x, y, w, h]);
      const p0 = pt(x, y);
      const p1 = pt(x + w, y + h);
      const rect: RecordedRect = {
        x: Math.min(p0.x, p1.x),
        y: Math.min(p0.y, p1.y),
        w: Math.abs(p1.x - p0.x),
        h: Math.abs(p1.y - p0.y),
        style: fillStyle,
        op: 'fillRect',
      };
      fillRects.push(rect);
      pushOp('fillRect', fillStyle, rect);
    },
    strokeRect(x: number, y: number, w: number, h: number) {
      check('strokeRect', [x, y, w, h]);
      const p0 = pt(x, y);
      const p1 = pt(x + w, y + h);
      const rect: RecordedRect = {
        x: Math.min(p0.x, p1.x),
        y: Math.min(p0.y, p1.y),
        w: Math.abs(p1.x - p0.x),
        h: Math.abs(p1.y - p0.y),
        style: strokeStyle,
        op: 'strokeRect',
      };
      strokeRects.push(rect);
      pushOp('strokeRect', strokeStyle, rect);
    },
    createRadialGradient() {
      return { addColorStop() {} };
    },
    createLinearGradient() {
      return { addColorStop() {} };
    },
    measureText(text: string) {
      return { width: text.length * 10 };
    },
    fillText() {},
    strokeText() {},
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
    shadowBlurWrites,
    saveDepth: () => depth,
  };
}

function assertCleanCanvas(rec: Recorder, label: string): void {
  expect(rec.nonFiniteCalls, `${label}: zero non-finite Canvas2D args`).toEqual([]);
  expect(rec.saveDepth(), `${label}: balanced save/restore`).toBe(0);
  expect(rec.shadowBlurWrites, `${label}: zero shadowBlur`).toEqual([]);
}

function collectYBoundsAround(
  rec: Recorder,
  centerX: number,
  centerY: number,
  maxDist: number,
): { minY: number; maxY: number } {
  let minY = Number.POSITIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  for (const op of rec.paints) {
    for (const a of op.arcs) {
      if (Math.abs(a.worldX - centerX) > maxDist || Math.abs(a.worldY - centerY) > maxDist) continue;
      const ry = a.worldRadiusY ?? a.worldRadius;
      minY = Math.min(minY, a.worldY - ry);
      maxY = Math.max(maxY, a.worldY + ry);
    }
    for (const s of op.segs) {
      if (
        (Math.abs(s.x0 - centerX) > maxDist && Math.abs(s.x1 - centerX) > maxDist) ||
        (Math.abs(s.y0 - centerY) > maxDist && Math.abs(s.y1 - centerY) > maxDist)
      ) {
        continue;
      }
      minY = Math.min(minY, s.y0, s.y1);
      maxY = Math.max(maxY, s.y0, s.y1);
    }
    if (op.rect !== undefined) {
      const cx = op.rect.x + op.rect.w * 0.5;
      const cy = op.rect.y + op.rect.h * 0.5;
      if (Math.abs(cx - centerX) <= maxDist && Math.abs(cy - centerY) <= maxDist) {
        minY = Math.min(minY, op.rect.y);
        maxY = Math.max(maxY, op.rect.y + op.rect.h);
      }
    }
  }
  return { minY, maxY };
}

function makeEvent(
  overrides: Partial<BattleEventView> & { id: string; kind: BattleEventKind },
): BattleEventView {
  return {
    sourceId: 'ally_1',
    targetId: 'foe_1',
    value: 14,
    effectiveness: 'neutral',
    label: '',
    ...overrides,
  };
}

function getInternals(dir: BattleVfxDirector): VfxInternals {
  return dir as unknown as VfxInternals;
}

function isolateStageKind(dir: BattleVfxDirector, kind: string): InternalStageEffect[] {
  const internals = getInternals(dir);
  internals.stageEffects = internals.stageEffects.filter((e) => e.kind === kind);
  internals.activeParticleCount = 0;
  for (const p of internals.particles) p.active = false;
  return internals.stageEffects;
}

describe('R16 Track A — Moment 1: Resisted (阻▼) Blunt-Deflection Visual Mark', () => {
  it('emits strictly 1 cool straight-segment stroke (3 segments: obtuse deflect chevron + back-rebound tick) with 0 fills, 0 curves/arcs, 0 #FFF6DF/#FFFFFF, and <= 0.48 full / <= 0.34 calm alpha across all elements + untyped', () => {
    for (const element of [...ALL_ELEMENTS, null] as const) {
      const fullDir = new BattleVfxDirector({ maxParticles: 0 });
      const rmDir = new BattleVfxDirector({ reducedMotion: true, maxParticles: 0 });
      const rsDir = new BattleVfxDirector({ reducedMotion: false, reducedStimulus: true, maxParticles: 0 });

      const ev = makeEvent({
        id: `r16_dis_${element ?? 'untyped'}`,
        kind: 'hit',
        value: 12,
        effectiveness: 'disadvantage',
      });
      const triggerCtx = {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        ...(element !== null ? { element } : {}),
        skillTier: 'light' as const,
      };

      fullDir.trigger(ev, triggerCtx);
      rmDir.trigger(ev, triggerCtx);
      rsDir.trigger(ev, triggerCtx);

      // Verify full metal world draw emits 0 curves and 0 arcs even with resisted_deflect active
      if (element === 'metal') {
        const metalFullWorld = new BattleVfxDirector({ maxParticles: 0 });
        metalFullWorld.trigger(ev, triggerCtx);
        metalFullWorld.update(0.07);
        const worldRec = createCanvasRecorder();
        metalFullWorld.draw(worldRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
        assertCleanCanvas(worldRec, 'metal resisted full world');
        expect(worldRec.curves, 'metal resisted world draw must emit 0 curves').toBe(0);
      }

      const fullFx = isolateStageKind(fullDir, 'resisted_deflect');
      const rmFx = isolateStageKind(rmDir, 'resisted_deflect');
      const rsFx = isolateStageKind(rsDir, 'resisted_deflect');
      expect(fullFx.length, `${element ?? 'untyped'}: spawns exact 1 resisted_deflect`).toBe(1);
      expect(rmFx.length, `${element ?? 'untyped'}: rm spawns exact 1 resisted_deflect`).toBe(1);
      expect(rsFx.length, `${element ?? 'untyped'}: rs spawns exact 1 resisted_deflect`).toBe(1);

      fullDir.update(0.07); // 45ms hitstop + 25ms sim
      rmDir.update(0.025);
      rsDir.update(0.07);

      const fullRec = createCanvasRecorder();
      const rmRec = createCanvasRecorder();
      const rsRec = createCanvasRecorder();
      fullDir.draw(fullRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      rmDir.draw(rmRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      rsDir.draw(rsRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');

      assertCleanCanvas(fullRec, `full resisted_deflect ${element ?? 'untyped'}`);
      assertCleanCanvas(rmRec, `rm resisted_deflect ${element ?? 'untyped'}`);
      assertCleanCanvas(rsRec, `rs resisted_deflect ${element ?? 'untyped'}`);

      // Strictly 1 single ctx.stroke(), 3 straight segments, 0 fills, 0 arcs/curves, 0 #FFF6DF/#FFFFFF
      for (const [mode, rec] of [
        ['full', fullRec],
        ['rm', rmRec],
        ['rs', rsRec],
      ] as const) {
        expect(rec.strokes.length, `${mode} ${element ?? 'untyped'}: strictly 1 stroke()`).toBe(1);
        expect(rec.fills.length, `${mode} ${element ?? 'untyped'}: strictly 0 fills`).toBe(0);
        expect(rec.curves, `${mode} ${element ?? 'untyped'}: strictly 0 curves`).toBe(0);
        expect(rec.strokes[0]!.arcs.length, `${mode} ${element ?? 'untyped'}: strictly 0 arcs`).toBe(0);
        expect(
          rec.strokes[0]!.segs.length,
          `${mode} ${element ?? 'untyped'}: exact 3 straight segments (2 chevron + 1 rebound tick)`,
        ).toBe(3);
        expect(
          isForbiddenWhiteOrIvory(rec.strokes[0]!.style),
          `${mode} ${element ?? 'untyped'}: zero #FFF6DF/#FFFFFF`,
        ).toBe(false);
        for (const seg of rec.strokes[0]!.segs) {
          expect(
            seg.x0,
            `${mode} ${element ?? 'untyped'}: deflected mark stays on incoming impact face (< foeFront.x)`,
          ).toBeLessThan(BATTLE_STAGE_SLOTS.foeFront.x);
          expect(
            seg.x1,
            `${mode} ${element ?? 'untyped'}: deflected mark stays on incoming impact face (< foeFront.x)`,
          ).toBeLessThan(BATTLE_STAGE_SLOTS.foeFront.x);
        }
      }

      // Cool palette & strict alpha ceilings (<= 0.48 full, <= 0.34 calm)
      expect(isColorStyle(fullRec.strokes[0]!.style, PALETTE.elMetal)).toBe(true);
      expect(fullRec.strokes[0]!.effectiveAlpha).toBeLessThanOrEqual(0.48 + 1e-4);
      expect(fullRec.strokes[0]!.effectiveAlpha).toBeGreaterThan(0.2);

      expect(isColorStyle(rmRec.strokes[0]!.style, PALETTE.textSecondary)).toBe(true);
      expect(rmRec.strokes[0]!.effectiveAlpha).toBeLessThanOrEqual(0.34 + 1e-4);
      expect(rmRec.strokes[0]!.effectiveAlpha).toBeGreaterThan(0.15);

      expect(isColorStyle(rsRec.strokes[0]!.style, PALETTE.textSecondary)).toBe(true);
      expect(rsRec.strokes[0]!.effectiveAlpha).toBeLessThanOrEqual(0.34 + 1e-4);
      expect(rsRec.strokes[0]!.effectiveAlpha).toBeGreaterThan(0.15);
    }

    // Reverse attack direction (foeFront -> allyFront): mark flips cleanly to right/incoming face (> allyFront.x)
    const revDir = new BattleVfxDirector({ maxParticles: 0 });
    revDir.trigger(
      makeEvent({ id: 'r16_dis_rev', kind: 'hit', sourceId: 'foe_1', targetId: 'ally_1', value: 11, effectiveness: 'disadvantage' }),
      { sourcePos: BATTLE_STAGE_SLOTS.foeFront, targetPos: BATTLE_STAGE_SLOTS.allyFront, element: 'metal' },
    );
    isolateStageKind(revDir, 'resisted_deflect');
    revDir.update(0.07);
    const revRec = createCanvasRecorder();
    revDir.draw(revRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    assertCleanCanvas(revRec, 'reverse foe->ally resisted_deflect');
    expect(revRec.strokes.length).toBe(1);
    for (const seg of revRec.strokes[0]!.segs) {
      expect(seg.x0).toBeGreaterThan(BATTLE_STAGE_SLOTS.allyFront.x);
      expect(seg.x1).toBeGreaterThan(BATTLE_STAGE_SLOTS.allyFront.x);
    }
  });

  it('clamps radius strictly <= 24 (backRow) / <= 32 (frontRow) across all stage slots even at scale=3.0 and rejects non-finite/invalid fields', () => {
    const slots = [
      { label: 'foeFront', pos: BATTLE_STAGE_SLOTS.foeFront, src: BATTLE_STAGE_SLOTS.allyFront, maxR: 32, minY: 219, maxY: 382 },
      { label: 'foeBack0', pos: BATTLE_STAGE_SLOTS.foeBackSlots[0], src: BATTLE_STAGE_SLOTS.allyFront, maxR: 24, minY: 288, maxY: 384 },
      { label: 'foeBack1', pos: BATTLE_STAGE_SLOTS.foeBackSlots[1], src: BATTLE_STAGE_SLOTS.allyFront, maxR: 24, minY: 288, maxY: 384 },
      { label: 'allyFront', pos: BATTLE_STAGE_SLOTS.allyFront, src: BATTLE_STAGE_SLOTS.foeFront, maxR: 32, minY: 219, maxY: 382 },
      { label: 'allyBack1', pos: BATTLE_STAGE_SLOTS.allyBackSlots[1], src: BATTLE_STAGE_SLOTS.foeFront, maxR: 24, minY: 270, maxY: 370 },
    ] as const;

    for (const s of slots) {
      const dir = new BattleVfxDirector({ maxParticles: 0 });
      dir.trigger(
        makeEvent({ id: `r16_clamp_${s.label}`, kind: 'hit', value: 9, effectiveness: 'disadvantage' }),
        { sourcePos: s.src, targetPos: s.pos, element: 'earth' },
      );
      const fxList = isolateStageKind(dir, 'resisted_deflect');
      expect(fxList.length).toBe(1);
      const fx = fxList[0]!;
      fx.scale = 3.0; // extreme stress scale
      for (const tFrac of [0, 0.25, 0.85]) {
        fx.ageMs = fx.durationMs * tFrac;
        const rec = createCanvasRecorder();
        dir.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
        assertCleanCanvas(rec, `resisted_deflect clamp ${s.label} t=${tFrac}`);
        expect(rec.strokes.length).toBe(1);
        for (const seg of rec.strokes[0]!.segs) {
          const r0 = Math.hypot(seg.x0 - s.pos.x, seg.y0 - s.pos.y);
          const r1 = Math.hypot(seg.x1 - s.pos.x, seg.y1 - s.pos.y);
          expect(r0, `${s.label} t=${tFrac}: r0 <= ${s.maxR}`).toBeLessThanOrEqual(s.maxR);
          expect(r1, `${s.label} t=${tFrac}: r1 <= ${s.maxR}`).toBeLessThanOrEqual(s.maxR);
        }
        const bounds = collectYBoundsAround(rec, s.pos.x, s.pos.y, 120);
        expect(bounds.minY, `${s.label} minY > ${s.minY}`).toBeGreaterThan(s.minY);
        expect(bounds.maxY, `${s.label} maxY < ${s.maxY}`).toBeLessThan(s.maxY);
      }
    }

    // Degenerate / non-finite entry guards
    const badCases: ReadonlyArray<Partial<InternalStageEffect>> = [
      { x: Number.NaN },
      { y: Number.POSITIVE_INFINITY },
      { ageMs: -10 },
      { durationMs: 0 },
      { scale: 0 },
      { scale: Number.NaN },
    ];
    for (let i = 0; i < badCases.length; i += 1) {
      const dir = new BattleVfxDirector({ maxParticles: 0 });
      dir.trigger(
        makeEvent({ id: `r16_bad_${i}`, kind: 'hit', value: 8, effectiveness: 'disadvantage' }),
        { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: BATTLE_STAGE_SLOTS.foeFront, element: 'metal' },
      );
      const fxList = isolateStageKind(dir, 'resisted_deflect');
      Object.assign(fxList[0]!, badCases[i]);
      const rec = createCanvasRecorder();
      dir.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      assertCleanCanvas(rec, `resisted_deflect invalid[${i}]`);
      expect(rec.paints.length).toBe(0);
    }
  });

  it('skips shielded, pierced, multi-hit follow-up, heavy/ultimate, crit, neutral, and advantage hits; coalesces duplicate beats; freezes statically under rm/rs and expires cleanly', () => {
    const baseCtx = {
      sourcePos: BATTLE_STAGE_SLOTS.allyFront,
      targetPos: BATTLE_STAGE_SLOTS.foeFront,
      element: 'water' as const,
    };
    const skipCases: ReadonlyArray<{
      readonly label: string;
      readonly ev: BattleEventView;
      readonly ctx: Record<string, unknown>;
    }> = [
      {
        label: 'shieldAbsorbed > 0',
        ev: makeEvent({ id: 'skip_abs', kind: 'hit', value: 8, effectiveness: 'disadvantage' }),
        ctx: { ...baseCtx, shieldAbsorbed: 12 },
      },
      {
        label: 'piercesShield: true',
        ev: makeEvent({ id: 'skip_prc', kind: 'hit', value: 12, effectiveness: 'disadvantage' }),
        ctx: { ...baseCtx, piercesShield: true },
      },
      {
        label: 'multiHitIndex > 0',
        ev: makeEvent({ id: 'skip_mh1', kind: 'hit', value: 10, effectiveness: 'disadvantage' }),
        ctx: { ...baseCtx, multiHitIndex: 1, multiHitTotal: 2 },
      },
      {
        label: 'ultimate (isHeavy)',
        ev: makeEvent({ id: 'skip_ult', kind: 'hit', value: 24, effectiveness: 'disadvantage' }),
        ctx: { ...baseCtx, skillTier: 'ultimate' },
      },
      {
        label: 'detonate (isHeavy)',
        ev: makeEvent({ id: 'skip_det', kind: 'hit', value: 24, effectiveness: 'disadvantage' }),
        ctx: { ...baseCtx, isDetonate: true },
      },
      {
        label: 'crit',
        ev: makeEvent({ id: 'skip_crit', kind: 'crit', value: 30, effectiveness: 'disadvantage' }),
        ctx: baseCtx,
      },
      {
        label: 'neutral hit',
        ev: makeEvent({ id: 'skip_neu', kind: 'hit', value: 22, effectiveness: 'neutral' }),
        ctx: baseCtx,
      },
      {
        label: 'advantage hit',
        ev: makeEvent({ id: 'skip_adv', kind: 'hit', value: 36, effectiveness: 'advantage' }),
        ctx: baseCtx,
      },
    ];

    for (const c of skipCases) {
      const dir = new BattleVfxDirector({ maxParticles: 0 });
      dir.trigger(c.ev, c.ctx);
      const deflects = getInternals(dir).stageEffects.filter((e) => e.kind === 'resisted_deflect');
      expect(deflects.length, `${c.label}: must NOT spawn resisted_deflect`).toBe(0);
    }

    // Defensive draw guard if skip flags are stamped directly onto an existing resisted_deflect
    for (const flagPatch of [
      { hasShieldOverlay: true },
      { multiHitIndex: 1 },
      { isHeavy: true },
      { isCrit: true },
    ] as const) {
      const dir = new BattleVfxDirector({ maxParticles: 0 });
      dir.trigger(
        makeEvent({ id: 'def_guard', kind: 'hit', value: 10, effectiveness: 'disadvantage' }),
        baseCtx,
      );
      const fxList = isolateStageKind(dir, 'resisted_deflect');
      Object.assign(fxList[0]!, flagPatch);
      const rec = createCanvasRecorder();
      dir.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      assertCleanCanvas(rec, `defensive guard ${JSON.stringify(flagPatch)}`);
      expect(rec.paints.length).toBe(0);
    }

    // Same-target same-beat coalescing (<=30ms)
    const coalDir = new BattleVfxDirector({ maxParticles: 0 });
    coalDir.trigger(
      makeEvent({ id: 'coal_r1', kind: 'hit', value: 9, effectiveness: 'disadvantage' }),
      { ...baseCtx, delayMs: 0 },
    );
    coalDir.trigger(
      makeEvent({ id: 'coal_r2', kind: 'hit', value: 9, effectiveness: 'disadvantage' }),
      { ...baseCtx, delayMs: 12 },
    );
    expect(
      getInternals(coalDir).stageEffects.filter((e) => e.kind === 'resisted_deflect').length,
      'same-beat resisted hits must coalesce into 1 resisted_deflect slot',
    ).toBe(1);

    // Same-beat shield overlay suppresses/prunes resisted_deflect in both arrival orders
    const shieldAfterDir = new BattleVfxDirector({ maxParticles: 0 });
    shieldAfterDir.trigger(
      makeEvent({ id: 'sh_after_1', kind: 'hit', value: 9, effectiveness: 'disadvantage' }),
      { ...baseCtx, delayMs: 0 },
    );
    shieldAfterDir.trigger(
      makeEvent({ id: 'sh_after_2', kind: 'hit', value: 4, effectiveness: 'neutral' }),
      { ...baseCtx, shieldAbsorbed: 12, delayMs: 10 },
    );
    expect(
      getInternals(shieldAfterDir).stageEffects.filter((e) => e.kind === 'resisted_deflect').length,
      'same-beat shield_absorb arriving after resisted hit must prune resisted_deflect',
    ).toBe(0);

    const shieldBeforeDir = new BattleVfxDirector({ maxParticles: 0 });
    shieldBeforeDir.trigger(
      makeEvent({ id: 'sh_before_1', kind: 'hit', value: 4, effectiveness: 'neutral' }),
      { ...baseCtx, piercesShield: true, delayMs: 0 },
    );
    shieldBeforeDir.trigger(
      makeEvent({ id: 'sh_before_2', kind: 'hit', value: 9, effectiveness: 'disadvantage' }),
      { ...baseCtx, delayMs: 10 },
    );
    expect(
      getInternals(shieldBeforeDir).stageEffects.filter((e) => e.kind === 'resisted_deflect').length,
      'resisted hit arriving within 30ms of shield_pierce must not stack resisted_deflect',
    ).toBe(0);

    // Static geometry freeze under BOTH reducedMotion and reducedStimulus + clean expiry
    for (const mode of [
      { label: 'rm', opts: { reducedMotion: true, reducedStimulus: false, maxParticles: 0 } },
      { label: 'rs', opts: { reducedMotion: false, reducedStimulus: true, maxParticles: 0 } },
    ] as const) {
      const dir = new BattleVfxDirector(mode.opts);
      dir.trigger(
        makeEvent({ id: `freeze_${mode.label}`, kind: 'hit', value: 10, effectiveness: 'disadvantage' }),
        baseCtx,
      );
      const fxList = isolateStageKind(dir, 'resisted_deflect');
      const fx = fxList[0]!;
      fx.ageMs = 20;
      const early = createCanvasRecorder();
      dir.draw(early.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      fx.ageMs = 110;
      const late = createCanvasRecorder();
      dir.draw(late.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      assertCleanCanvas(early, `${mode.label} early`);
      assertCleanCanvas(late, `${mode.label} late`);
      expect(late.strokes[0]!.segs, `${mode.label}: resisted_deflect geometry stays statically frozen`).toEqual(
        early.strokes[0]!.segs,
      );
      // Clean expiry
      dir.update(0.35);
      expect(getInternals(dir).stageEffects.length, `${mode.label}: expires cleanly`).toBe(0);
    }
  });
});

describe('R16 Track A — Moment 2: Pact-Capture Confirmation Ceremony (drawBindSuccess)', () => {
  it('guards non-finite and non-positive fields safely without emitting NaN canvas calls', () => {
    const invalidPatches: ReadonlyArray<Partial<InternalStageEffect>> = [
      { x: Number.NaN },
      { y: Number.NEGATIVE_INFINITY },
      { ageMs: -1 },
      { ageMs: Number.NaN },
      { durationMs: 0 },
      { durationMs: -100 },
      { scale: 0 },
      { scale: Number.NaN },
    ];

    for (let i = 0; i < invalidPatches.length; i += 1) {
      const dir = new BattleVfxDirector({ maxParticles: 0 });
      dir.trigger(makeEvent({ id: `bs_bad_${i}`, kind: 'bind_success', value: 80 }), {
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
      });
      const fxList = isolateStageKind(dir, 'bind_success');
      Object.assign(fxList[0]!, invalidPatches[i]);
      const rec = createCanvasRecorder();
      dir.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      assertCleanCanvas(rec, `bind_success invalid[${i}]`);
      expect(rec.paints.length).toBe(0);
    }

    // Non-finite auxX/auxY at t >= 0.5 still draws main ceremony cleanly and skips arrival ripple safely
    const badAuxDir = new BattleVfxDirector({ maxParticles: 0 });
    badAuxDir.trigger(makeEvent({ id: 'bs_bad_aux', kind: 'bind_success', value: 80 }), {
      targetPos: BATTLE_STAGE_SLOTS.foeFront,
    });
    const fxList = isolateStageKind(badAuxDir, 'bind_success');
    fxList[0]!.ageMs = fxList[0]!.durationMs * 0.7;
    fxList[0]!.auxX = Number.NaN;
    fxList[0]!.auxY = Number.POSITIVE_INFINITY;
    fxList[0]!.seedPhase = Number.NaN;
    const auxRec = createCanvasRecorder();
    badAuxDir.draw(auxRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    assertCleanCanvas(auxRec, 'bind_success non-finite aux/seed');
    expect(auxRec.paints.length).toBeGreaterThan(0);
  });

  it('scales and clamps back-row and front-row bind_success geometry within strict HUD clearances across all t and scale=2.0', () => {
    const configs = [
      {
        label: 'foeBack0',
        pos: BATTLE_STAGE_SLOTS.foeBackSlots[0],
        isBackRow: true,
        maxOuter: 44,
        maxJade: 34,
        maxInner: 26,
        maxStar: 42,
        expectedSealSize: 32,
        minY: 288,
        maxY: 384,
      },
      {
        label: 'foeBack1',
        pos: BATTLE_STAGE_SLOTS.foeBackSlots[1],
        isBackRow: true,
        maxOuter: 44,
        maxJade: 34,
        maxInner: 26,
        maxStar: 42,
        expectedSealSize: 32,
        minY: 288,
        maxY: 384,
      },
      {
        label: 'foeFront',
        pos: BATTLE_STAGE_SLOTS.foeFront,
        isBackRow: false,
        maxOuter: 68,
        maxJade: 52,
        maxInner: 40,
        maxStar: 64,
        expectedSealSize: 44,
        minY: 219,
        maxY: 382,
      },
    ] as const;

    for (const cfg of configs) {
      const dir = new BattleVfxDirector({ maxParticles: 0 });
      dir.trigger(makeEvent({ id: `bs_clr_${cfg.label}`, kind: 'bind_success', value: 85 }), {
        targetPos: cfg.pos,
        codexButtonPos: { x: 1060, y: 24 },
      });
      const fxList = isolateStageKind(dir, 'bind_success');
      expect(fxList.length).toBe(1);
      const fx = fxList[0]!;
      expect(fx.isBackRow, `${cfg.label}: isBackRow stamped`).toBe(cfg.isBackRow);

      // Verify seal half size at settled t=0.35 (stampScale === 1)
      fx.ageMs = fx.durationMs * 0.35;
      const settledRec = createCanvasRecorder();
      dir.draw(settledRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      assertCleanCanvas(settledRec, `${cfg.label} settled`);
      const centerSq = settledRec.fillRects.find(
        (r) => Math.abs(r.w - cfg.expectedSealSize) < 0.5 && Math.abs(r.h - cfg.expectedSealSize) < 0.5,
      );
      expect(centerSq, `${cfg.label}: seal center square ${cfg.expectedSealSize}x${cfg.expectedSealSize}`).toBeDefined();

      // Test extreme scale=2.0 across t = 0 (peak slam), 0.1, 0.35, 0.85
      fx.scale = 2.0;
      for (const tFrac of [0, 0.1, 0.35, 0.85]) {
        fx.ageMs = fx.durationMs * tFrac;
        const rec = createCanvasRecorder();
        dir.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
        assertCleanCanvas(rec, `${cfg.label} scale=2 t=${tFrac}`);

        // Check concentric ring caps around targetPos (ignoring codex arrival ripple near y=24)
        const targetArcs = rec.strokes
          .flatMap((s) => s.arcs)
          .filter((a) => Math.abs(a.worldY - cfg.pos.y) < 120);
        expect(targetArcs.length, `${cfg.label} t=${tFrac}: 3 concentric rings`).toBe(3);
        expect(targetArcs[0]!.worldRadius, `${cfg.label} outerRingR <= ${cfg.maxOuter}`).toBeLessThanOrEqual(
          cfg.maxOuter + 1e-4,
        );
        expect(targetArcs[1]!.worldRadius, `${cfg.label} jadeRingR <= ${cfg.maxJade}`).toBeLessThanOrEqual(
          cfg.maxJade + 1e-4,
        );
        expect(targetArcs[2]!.worldRadius, `${cfg.label} innerRingR <= ${cfg.maxInner}`).toBeLessThanOrEqual(
          cfg.maxInner + 1e-4,
        );

        // Check starburst ray reach <= maxStar
        const starburstSegs = rec.strokes
          .filter((s) => s.op === 'stroke' && s.segs.length === 1 && s.arcs.length === 0)
          .flatMap((s) => s.segs);
        expect(starburstSegs.length, `${cfg.label} t=${tFrac}: 8 starburst rays`).toBe(8);
        for (const seg of starburstSegs) {
          const tipR = Math.hypot(seg.x1 - cfg.pos.x, seg.y1 - cfg.pos.y);
          expect(tipR, `${cfg.label} t=${tFrac}: starburst tip <= ${cfg.maxStar}`).toBeLessThanOrEqual(
            cfg.maxStar + 1e-4,
          );
        }

        // Check overall Y clearance around targetPos
        const bounds = collectYBoundsAround(rec, cfg.pos.x, cfg.pos.y, 120);
        expect(bounds.minY, `${cfg.label} t=${tFrac}: top ${bounds.minY.toFixed(1)} > ${cfg.minY}`).toBeGreaterThan(
          cfg.minY,
        );
        expect(bounds.maxY, `${cfg.label} t=${tFrac}: bottom ${bounds.maxY.toFixed(1)} < ${cfg.maxY}`).toBeLessThan(
          cfg.maxY,
        );
      }

      // Also verify fallback isBackRowX(effect.x) when effect.isBackRow is omitted
      delete fx.isBackRow;
      fx.ageMs = fx.durationMs * 0.85;
      const fallbackRec = createCanvasRecorder();
      dir.draw(fallbackRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      assertCleanCanvas(fallbackRec, `${cfg.label} fallback isBackRowX`);
      const fallbackBounds = collectYBoundsAround(fallbackRec, cfg.pos.x, cfg.pos.y, 120);
      expect(fallbackBounds.minY).toBeGreaterThan(cfg.minY);
      expect(fallbackBounds.maxY).toBeLessThan(cfg.maxY);
    }
  });

  it('adds strictly +1 ctx.stroke() inward-snapping 4-corner registration brackets in full mode only, honors suppressCoreFlare, and keeps rm/rs 100% calm & statically frozen', () => {
    for (const slot of [
      { label: 'foeFront', pos: BATTLE_STAGE_SLOTS.foeFront },
      { label: 'foeBack0', pos: BATTLE_STAGE_SLOTS.foeBackSlots[0] },
    ] as const) {
      const fullDir = new BattleVfxDirector({ maxParticles: 0 });
      const supDir = new BattleVfxDirector({ maxParticles: 0 });
      const rsDir = new BattleVfxDirector({ reducedMotion: false, reducedStimulus: true, maxParticles: 0 });
      const rmDir = new BattleVfxDirector({ reducedMotion: true, reducedStimulus: false, maxParticles: 0 });

      const ev = makeEvent({ id: `bs_br_${slot.label}`, kind: 'bind_success', value: 88 });
      const trigCtx = { targetPos: slot.pos, codexButtonPos: { x: 1060, y: 24 } };
      fullDir.trigger(ev, trigCtx);
      supDir.trigger(ev, trigCtx);
      rsDir.trigger(ev, trigCtx);
      rmDir.trigger(ev, trigCtx);

      const fullFx = isolateStageKind(fullDir, 'bind_success')[0]!;
      const supFx = isolateStageKind(supDir, 'bind_success')[0]!;
      const rsFx = isolateStageKind(rsDir, 'bind_success')[0]!;
      const rmFx = isolateStageKind(rmDir, 'bind_success')[0]!;
      supFx.suppressCoreFlare = true;

      // Sample early (t=0.04) and settled (t=0.35)
      fullFx.ageMs = fullFx.durationMs * 0.04;
      supFx.ageMs = supFx.durationMs * 0.04;
      rsFx.ageMs = rsFx.durationMs * 0.04;
      rmFx.ageMs = rmFx.durationMs * 0.04;

      const fullEarly = createCanvasRecorder();
      const supEarly = createCanvasRecorder();
      const rsEarly = createCanvasRecorder();
      const rmEarly = createCanvasRecorder();
      fullDir.draw(fullEarly.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      supDir.draw(supEarly.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      rsDir.draw(rsEarly.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      rmDir.draw(rmEarly.ctx, VIEWPORT.width, VIEWPORT.height, 'world');

      assertCleanCanvas(fullEarly, `${slot.label} full early`);
      assertCleanCanvas(supEarly, `${slot.label} sup early`);
      assertCleanCanvas(rsEarly, `${slot.label} rs early`);
      assertCleanCanvas(rmEarly, `${slot.label} rm early`);

      // Full mode adds strictly +1 ctx.stroke() vs reducedStimulus (and 0 extra fills!)
      expect(
        fullEarly.strokes.length,
        `${slot.label}: full mode must emit strictly +1 stroke (4-corner brackets) vs reducedStimulus`,
      ).toBe(rsEarly.strokes.length + 1);
      expect(
        fullEarly.fills.length,
        `${slot.label}: full mode must emit 0 extra fills vs reducedStimulus`,
      ).toBe(rsEarly.fills.length);
      expect(fullEarly.curves, `${slot.label}: 0 curves added`).toBe(0);

      // Identify the 4-corner bracket stroke (8 straight segments, 0 arcs)
      const bracketEarly = fullEarly.strokes.find((s) => s.segs.length === 8 && s.arcs.length === 0);
      expect(bracketEarly, `${slot.label}: 4-corner brackets emit 8 straight L-segments in 1 stroke`).toBeDefined();
      expect(isForbiddenWhiteOrIvory(bracketEarly!.style)).toBe(false);

      // Zero 8-segment bracket stroke in rm and rs
      expect(rsEarly.strokes.some((s) => s.segs.length === 8)).toBe(false);
      expect(rmEarly.strokes.some((s) => s.segs.length === 8)).toBe(false);
      expect(rmEarly.fills.length, `${slot.label}: reducedMotion remains 0 fills (stroke-only)`).toBe(0);

      // Verify suppressCoreFlare honors zero #FFF6DF/#FFFFFF AND attenuates bracket alpha <= 0.45
      expect(supEarly.paints.some((p) => isForbiddenWhiteOrIvory(p.style))).toBe(false);
      const supBracket = supEarly.strokes.find((s) => s.segs.length === 8 && s.arcs.length === 0);
      expect(supBracket).toBeDefined();
      expect(supBracket!.effectiveAlpha).toBeLessThanOrEqual(0.45 + 1e-4);
      expect(supBracket!.effectiveAlpha).toBeLessThan(bracketEarly!.effectiveAlpha - 0.25);

      // Verify brackets visibly snap INWARD from t=0.04 to t=0.35
      fullFx.ageMs = fullFx.durationMs * 0.35;
      rsFx.ageMs = rsFx.durationMs * 0.35;
      rmFx.ageMs = rmFx.durationMs * 0.35;

      const fullSettled = createCanvasRecorder();
      const rsSettled = createCanvasRecorder();
      const rmSettled = createCanvasRecorder();
      fullDir.draw(fullSettled.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      rsDir.draw(rsSettled.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      rmDir.draw(rmSettled.ctx, VIEWPORT.width, VIEWPORT.height, 'world');

      const bracketSettled = fullSettled.strokes.find((s) => s.segs.length === 8 && s.arcs.length === 0);
      expect(bracketSettled).toBeDefined();
      const maxExtent = (op: PaintOp) =>
        Math.max(
          ...op.segs.flatMap((g) => [Math.abs(g.x0 - slot.pos.x), Math.abs(g.x1 - slot.pos.x)]),
        );
      expect(
        maxExtent(bracketSettled!),
        `${slot.label}: registration brackets snap inward from early slam to settled frame`,
      ).toBeLessThan(maxExtent(bracketEarly!) - 4);

      // Verify both reducedStimulus AND reducedMotion stay 100% statically frozen across time
      const geomSig = (r: Recorder) =>
        r.strokes
          .flatMap((s) => [
            ...s.arcs.map((a) => `A:${a.worldRadius.toFixed(2)}`),
            ...s.segs.map((g) => `S:${g.x0.toFixed(1)},${g.y0.toFixed(1)}->${g.x1.toFixed(1)},${g.y1.toFixed(1)}`),
          ])
          .join('|');
      expect(geomSig(rsSettled), `${slot.label}: rs drawBindSuccess stays statically frozen`).toBe(geomSig(rsEarly));
      expect(geomSig(rmSettled), `${slot.label}: rm drawBindSuccess stays statically frozen`).toBe(geomSig(rmEarly));
      expect(rmSettled.paints.some((p) => isForbiddenWhiteOrIvory(p.style))).toBe(false);
    }
  });
});
