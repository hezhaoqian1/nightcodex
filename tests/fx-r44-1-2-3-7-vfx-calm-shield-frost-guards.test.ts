import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

import { BATTLE_STAGE_SLOTS, VIEWPORT, type Point2D } from '../src/render/coords';
import { PALETTE, hexToRgb, type ElementId } from '../src/render/palette';
import { BattleVfxDirector } from '../src/render/vfx';
import { WARM_IVORY_GLOW } from '../src/render/vfxElements';
import type { BattleEventKind, BattleEventView } from '../src/ui/viewModel';

interface RectBox {
  readonly minX: number;
  readonly maxX: number;
  readonly minY: number;
  readonly maxY: number;
}

interface Affine2D {
  readonly a: number;
  readonly b: number;
  readonly c: number;
  readonly d: number;
  readonly e: number;
  readonly f: number;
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

interface RecordedPaint {
  readonly op: 'fill' | 'stroke' | 'fillRect' | 'strokeRect';
  readonly style: string;
  readonly globalAlpha: number;
  readonly effectiveAlpha: number;
  readonly lineWidth: number;
  readonly lineJoin: CanvasLineJoin;
  readonly segs: readonly RecordedSeg[];
  readonly arcs: readonly RecordedArc[];
}

interface AuditRecorder {
  readonly ctx: CanvasRenderingContext2D;
  readonly paints: RecordedPaint[];
  readonly fills: RecordedPaint[];
  readonly strokes: RecordedPaint[];
  readonly arcs: RecordedArc[];
  readonly nonFiniteCalls: string[];
  readonly domainViolations: string[];
  readonly blurGlowWrites: number[];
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
  auxX: number;
  auxY: number;
  color: string;
  secondaryColor: string;
  angle: number;
  scale: number;
  seedPhase: number;
  bindChancePct: number;
  targetId: string | null;
  sourceId?: string | null;
  label: string;
  isHeavy: boolean;
  element?: ElementId | null;
  isCrit?: boolean;
  isBackRow?: boolean;
  suppressCoreFlare?: boolean;
}

interface InternalParticleSlot {
  active: boolean;
  kind: string;
}

interface DirectorInternals {
  stageEffects: InternalStageEffect[];
  particles: InternalParticleSlot[];
  activeParticleCount: number;
  multiHitShieldBurstCount: number;
  drawMissGhost(ctx: CanvasRenderingContext2D, effect: InternalStageEffect): void;
  drawFrostRing(ctx: CanvasRenderingContext2D, effect: InternalStageEffect): void;
  drawBindFailRage(ctx: CanvasRenderingContext2D, effect: InternalStageEffect): void;
  drawBossIntro(
    ctx: CanvasRenderingContext2D,
    effect: InternalStageEffect,
    width: number,
    height: number,
  ): void;
}

// allyBackSlots[0] (196, 222) sprite + [2] keycap tight protection box
const ALLY_BACK_0_KEYCAP_BOX: RectBox = {
  minX: 158,
  maxX: 234,
  minY: 184,
  maxY: 296,
};

// allyBackSlots[1] [3] keycap upper edge clearance ceiling
const ALLY_BACK_1_LOWER_CAP_Y = 370;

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

function countActiveParticlesByKind(dir: BattleVfxDirector, kind: string): number {
  return getInternals(dir).particles.filter((p) => p !== undefined && p.active && p.kind === kind)
    .length;
}

function makeEvent(
  overrides: Partial<BattleEventView> & { readonly id: string; readonly kind: BattleEventKind },
): BattleEventView {
  return {
    id: overrides.id,
    kind: overrides.kind,
    sourceId: overrides.sourceId !== undefined ? overrides.sourceId : 'ally_1',
    targetId: overrides.targetId !== undefined ? overrides.targetId : 'foe_1',
    value: overrides.value !== undefined ? overrides.value : 18,
    effectiveness: overrides.effectiveness !== undefined ? overrides.effectiveness : 'neutral',
    label: overrides.label !== undefined ? overrides.label : '',
  };
}

function parseStyleAlpha(style: string): number {
  const m = /rgba\(\s*[\d.]+\s*,\s*[\d.]+\s*,\s*[\d.]+\s*,\s*([\d.]+)\s*\)/i.exec(style);
  if (m?.[1] !== undefined) {
    const parsed = Number(m[1]);
    return Number.isFinite(parsed) ? parsed : 1;
  }
  return 1;
}

function isColorToken(style: string, hex: string): boolean {
  const norm = style.trim().toLowerCase().replace(/\s+/g, '');
  if (norm === hex.toLowerCase()) return true;
  const rgb = /^rgba?\((\d+),(\d+),(\d+)/.exec(norm);
  if (rgb?.[1] !== undefined && rgb[2] !== undefined && rgb[3] !== undefined) {
    const { r, g, b } = hexToRgb(hex);
    return Number(rgb[1]) === r && Number(rgb[2]) === g && Number(rgb[3]) === b;
  }
  return false;
}

function isWarmIvoryStyle(style: string): boolean {
  return isColorToken(style, WARM_IVORY_GLOW);
}

function createAuditRecorder(): AuditRecorder {
  const paints: RecordedPaint[] = [];
  const fills: RecordedPaint[] = [];
  const strokes: RecordedPaint[] = [];
  const arcs: RecordedArc[] = [];
  const nonFiniteCalls: string[] = [];
  const domainViolations: string[] = [];
  const blurGlowWrites: number[] = [];

  interface Snap {
    mat: Affine2D;
    fillStyle: string;
    strokeStyle: string;
    globalAlpha: number;
    lineWidth: number;
    lineCap: CanvasLineCap;
    lineJoin: CanvasLineJoin;
  }

  let cur: Snap = {
    mat: { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 },
    fillStyle: PALETTE.inkDeep,
    strokeStyle: PALETTE.inkDeep,
    globalAlpha: 1,
    lineWidth: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
  };
  const stack: Snap[] = [];
  let depth = 0;
  let minDepth = 0;

  let hasCur = false;
  let curX = 0;
  let curY = 0;
  let subStartX = 0;
  let subStartY = 0;
  let curSegs: RecordedSeg[] = [];
  let curArcs: RecordedArc[] = [];

  const toWorld = (x: number, y: number): Point2D => ({
    x: cur.mat.a * x + cur.mat.c * y + cur.mat.e,
    y: cur.mat.b * x + cur.mat.d * y + cur.mat.f,
  });

  const scaleMag = (): number =>
    Math.max(Math.hypot(cur.mat.a, cur.mat.b), Math.hypot(cur.mat.c, cur.mat.d));

  const checkNums = (op: string, ...nums: number[]): void => {
    for (let i = 0; i < nums.length; i += 1) {
      if (!Number.isFinite(nums[i])) {
        nonFiniteCalls.push(`${op}[${i}]=${String(nums[i])}`);
      }
    }
  };

  const rawCtx: Record<string, unknown> = {
    get fillStyle(): string {
      return cur.fillStyle;
    },
    set fillStyle(v: unknown) {
      cur.fillStyle = typeof v === 'string' ? v : 'gradient';
    },
    get strokeStyle(): string {
      return cur.strokeStyle;
    },
    set strokeStyle(v: unknown) {
      cur.strokeStyle = typeof v === 'string' ? v : 'gradient';
    },
    get globalAlpha(): number {
      return cur.globalAlpha;
    },
    set globalAlpha(v: number) {
      checkNums('globalAlpha', v);
      if (v < 0 || v > 1) domainViolations.push(`globalAlpha=${v}`);
      cur.globalAlpha = v;
    },
    get lineWidth(): number {
      return cur.lineWidth;
    },
    set lineWidth(v: number) {
      checkNums('lineWidth', v);
      if (v <= 0) domainViolations.push(`lineWidth=${v}`);
      cur.lineWidth = v;
    },
    get lineCap(): CanvasLineCap {
      return cur.lineCap;
    },
    set lineCap(v: CanvasLineCap) {
      cur.lineCap = v;
    },
    get lineJoin(): CanvasLineJoin {
      return cur.lineJoin;
    },
    set lineJoin(v: CanvasLineJoin) {
      cur.lineJoin = v;
    },
    get shadowBlur(): number {
      return 0;
    },
    set shadowBlur(v: number) {
      checkNums('blurGlow', v);
      if (v > 0) blurGlowWrites.push(v);
    },
    miterLimit: 10,
    font: '14px sans-serif',
    textAlign: 'center',
    textBaseline: 'middle',
    save(): void {
      depth += 1;
      stack.push({
        mat: { ...cur.mat },
        fillStyle: cur.fillStyle,
        strokeStyle: cur.strokeStyle,
        globalAlpha: cur.globalAlpha,
        lineWidth: cur.lineWidth,
        lineCap: cur.lineCap,
        lineJoin: cur.lineJoin,
      });
    },
    restore(): void {
      depth -= 1;
      if (depth < minDepth) minDepth = depth;
      const prev = stack.pop();
      if (prev !== undefined) {
        cur = prev;
      }
    },
    translate(x: number, y: number): void {
      checkNums('translate', x, y);
      cur.mat = {
        ...cur.mat,
        e: cur.mat.a * x + cur.mat.c * y + cur.mat.e,
        f: cur.mat.b * x + cur.mat.d * y + cur.mat.f,
      };
    },
    scale(sx: number, sy: number): void {
      checkNums('scale', sx, sy);
      cur.mat = {
        a: cur.mat.a * sx,
        b: cur.mat.b * sx,
        c: cur.mat.c * sy,
        d: cur.mat.d * sy,
        e: cur.mat.e,
        f: cur.mat.f,
      };
    },
    rotate(rad: number): void {
      checkNums('rotate', rad);
      const cos = Math.cos(rad);
      const sin = Math.sin(rad);
      const { a, b, c, d, e, f } = cur.mat;
      cur.mat = {
        a: a * cos + c * sin,
        b: b * cos + d * sin,
        c: -a * sin + c * cos,
        d: -b * sin + d * cos,
        e,
        f,
      };
    },
    beginPath(): void {
      hasCur = false;
      curSegs = [];
      curArcs = [];
    },
    closePath(): void {
      if (hasCur && (Math.abs(curX - subStartX) > 1e-6 || Math.abs(curY - subStartY) > 1e-6)) {
        curSegs.push({ x0: curX, y0: curY, x1: subStartX, y1: subStartY });
        curX = subStartX;
        curY = subStartY;
      }
    },
    moveTo(x: number, y: number): void {
      checkNums('moveTo', x, y);
      const wp = toWorld(x, y);
      curX = wp.x;
      curY = wp.y;
      subStartX = wp.x;
      subStartY = wp.y;
      hasCur = true;
    },
    lineTo(x: number, y: number): void {
      checkNums('lineTo', x, y);
      const wp = toWorld(x, y);
      if (hasCur) {
        curSegs.push({ x0: curX, y0: curY, x1: wp.x, y1: wp.y });
      } else {
        subStartX = wp.x;
        subStartY = wp.y;
      }
      curX = wp.x;
      curY = wp.y;
      hasCur = true;
    },
    arc(x: number, y: number, r: number, startAngle: number, endAngle: number): void {
      checkNums('arc', x, y, r, startAngle, endAngle);
      if (r < 0) domainViolations.push(`arc r=${r}`);
      const center = toWorld(x, y);
      const worldRadius = r * scaleMag();
      const steps = 32;
      let prevPt: Point2D | null = null;
      for (let i = 0; i <= steps; i += 1) {
        const a = startAngle + ((endAngle - startAngle) * i) / steps;
        const pt = toWorld(x + Math.cos(a) * r, y + Math.sin(a) * r);
        if (prevPt !== null) {
          curSegs.push({ x0: prevPt.x, y0: prevPt.y, x1: pt.x, y1: pt.y });
        }
        prevPt = pt;
      }
      const arcRec: RecordedArc = {
        worldX: center.x,
        worldY: center.y,
        worldRadius,
        startAngle,
        endAngle,
      };
      curArcs.push(arcRec);
      arcs.push(arcRec);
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
      checkNums('ellipse', x, y, rx, ry, rot, startAngle, endAngle);
      if (rx < 0 || ry < 0) domainViolations.push(`ellipse rx=${rx},ry=${ry}`);
    },
    quadraticCurveTo(cpx: number, cpy: number, x: number, y: number): void {
      checkNums('quadraticCurveTo', cpx, cpy, x, y);
    },
    bezierCurveTo(
      cp1x: number,
      cp1y: number,
      cp2x: number,
      cp2y: number,
      x: number,
      y: number,
    ): void {
      checkNums('bezierCurveTo', cp1x, cp1y, cp2x, cp2y, x, y);
    },
    rect(x: number, y: number, w: number, h: number): void {
      checkNums('rect', x, y, w, h);
    },
    clip(): void {},
    fill(): void {
      const rec: RecordedPaint = {
        op: 'fill',
        style: cur.fillStyle,
        globalAlpha: cur.globalAlpha,
        effectiveAlpha: cur.globalAlpha * parseStyleAlpha(cur.fillStyle),
        lineWidth: cur.lineWidth,
        lineJoin: cur.lineJoin,
        segs: curSegs.slice(),
        arcs: curArcs.slice(),
      };
      paints.push(rec);
      fills.push(rec);
    },
    stroke(): void {
      const rec: RecordedPaint = {
        op: 'stroke',
        style: cur.strokeStyle,
        globalAlpha: cur.globalAlpha,
        effectiveAlpha: cur.globalAlpha * parseStyleAlpha(cur.strokeStyle),
        lineWidth: cur.lineWidth,
        lineJoin: cur.lineJoin,
        segs: curSegs.slice(),
        arcs: curArcs.slice(),
      };
      paints.push(rec);
      strokes.push(rec);
    },
    fillRect(x: number, y: number, w: number, h: number): void {
      checkNums('fillRect', x, y, w, h);
      const rec: RecordedPaint = {
        op: 'fillRect',
        style: cur.fillStyle,
        globalAlpha: cur.globalAlpha,
        effectiveAlpha: cur.globalAlpha * parseStyleAlpha(cur.fillStyle),
        lineWidth: cur.lineWidth,
        lineJoin: cur.lineJoin,
        segs: [],
        arcs: [],
      };
      paints.push(rec);
      fills.push(rec);
    },
    strokeRect(x: number, y: number, w: number, h: number): void {
      checkNums('strokeRect', x, y, w, h);
      const rec: RecordedPaint = {
        op: 'strokeRect',
        style: cur.strokeStyle,
        globalAlpha: cur.globalAlpha,
        effectiveAlpha: cur.globalAlpha * parseStyleAlpha(cur.strokeStyle),
        lineWidth: cur.lineWidth,
        lineJoin: cur.lineJoin,
        segs: [],
        arcs: [],
      };
      paints.push(rec);
      strokes.push(rec);
    },
    setLineDash(): void {},
    fillText(_text: string, x: number, y: number): void {
      checkNums('fillText', x, y);
    },
    strokeText(_text: string, x: number, y: number): void {
      checkNums('strokeText', x, y);
    },
    measureText(text: string): { width: number } {
      return { width: text.length * 10 };
    },
    createRadialGradient(
      x0: number,
      y0: number,
      r0: number,
      x1: number,
      y1: number,
      r1: number,
    ): { addColorStop(): void } {
      checkNums('createRadialGradient', x0, y0, r0, x1, y1, r1);
      return { addColorStop(): void {} };
    },
    createLinearGradient(
      x0: number,
      y0: number,
      x1: number,
      y1: number,
    ): { addColorStop(): void } {
      checkNums('createLinearGradient', x0, y0, x1, y1);
      return { addColorStop(): void {} };
    },
  };

  return {
    ctx: rawCtx as unknown as CanvasRenderingContext2D,
    paints,
    fills,
    strokes,
    arcs,
    nonFiniteCalls,
    domainViolations,
    blurGlowWrites,
    saveDepth: () => depth,
    minSaveDepth: () => minDepth,
  };
}

function assertCleanRecorder(rec: AuditRecorder, label: string): void {
  expect(rec.nonFiniteCalls, `${label}: zero non-finite Canvas2D args`).toEqual([]);
  expect(rec.domainViolations, `${label}: zero Canvas2D domain violations`).toEqual([]);
  expect(rec.blurGlowWrites, `${label}: zero blur-glow writes`).toEqual([]);
  expect(rec.saveDepth(), `${label}: balanced save/restore`).toBe(0);
  expect(rec.minSaveDepth(), `${label}: no restore underflow`).toBeGreaterThanOrEqual(0);
}

function strokeLineWidths(rec: AuditRecorder): number[] {
  return rec.strokes.map((s) => Number(s.lineWidth.toFixed(6)));
}

function segmentToBoxDistance(seg: RecordedSeg, box: RectBox): number {
  const sampleCount = 32;
  let minDist = Number.POSITIVE_INFINITY;
  for (let i = 0; i <= sampleCount; i += 1) {
    const u = i / sampleCount;
    const px = seg.x0 + (seg.x1 - seg.x0) * u;
    const py = seg.y0 + (seg.y1 - seg.y0) * u;
    const dx = px < box.minX ? box.minX - px : px > box.maxX ? px - box.maxX : 0;
    const dy = py < box.minY ? box.minY - py : py > box.maxY ? py - box.maxY : 0;
    const d = Math.hypot(dx, dy);
    if (d < minDist) {
      minDist = d;
    }
  }
  return minDist;
}

function assertClearsAllyBack0Keycap(rec: AuditRecorder, label: string): void {
  for (let si = 0; si < rec.strokes.length; si += 1) {
    const st = rec.strokes[si]!;
    const hw = st.lineWidth * 0.5;
    for (let gi = 0; gi < st.segs.length; gi += 1) {
      const seg = st.segs[gi]!;
      const dist = segmentToBoxDistance(seg, ALLY_BACK_0_KEYCAP_BOX);
      expect(
        dist,
        `${label} stroke#${si} seg#${gi} (${seg.x0.toFixed(1)},${seg.y0.toFixed(1)})->(${seg.x1.toFixed(1)},${seg.y1.toFixed(1)}) hw=${hw.toFixed(2)} intruded into [2] box`,
      ).toBeGreaterThan(hw + 0.01);

      const steps = 16;
      for (let k = 0; k <= steps; k += 1) {
        const u = k / steps;
        const px = seg.x0 + (seg.x1 - seg.x0) * u;
        const py = seg.y0 + (seg.y1 - seg.y0) * u;
        const hitsTightBoxWithHw =
          px + hw >= ALLY_BACK_0_KEYCAP_BOX.minX &&
          px - hw <= ALLY_BACK_0_KEYCAP_BOX.maxX &&
          py + hw >= ALLY_BACK_0_KEYCAP_BOX.minY &&
          py - hw <= ALLY_BACK_0_KEYCAP_BOX.maxY;
        expect(hitsTightBoxWithHw, `${label} stroke#${si} seg#${gi} overlaps [2] box`).toBe(false);
        expect(
          px - hw > 235 || py - hw > 297,
          `${label} stroke#${si} seg#${gi} (${px.toFixed(1)},${py.toFixed(1)}) hw=${hw.toFixed(2)} clears [2] boundary`,
        ).toBe(true);
        expect(
          py + hw,
          `${label} stroke#${si} seg#${gi} bottom clears [3] keycap < ${ALLY_BACK_1_LOWER_CAP_Y}`,
        ).toBeLessThan(ALLY_BACK_1_LOWER_CAP_Y);
      }
    }
  }
}

describe('[R44-1][P1] reducedMotion widthDecay fix & calm-mode lineWidth freeze across 7 VFX renderers', () => {
  it('freezes drawShieldAbsorb and drawShieldPierce lineWidths identically across t=0.1 and t=0.85 in BOTH reducedMotion and reducedStimulus while keeping full mode dynamic', () => {
    for (const kind of ['shield_absorb', 'shield_pierce'] as const) {
      for (const mode of [
        { label: 'rm', opts: { reducedMotion: true, reducedStimulus: false, maxParticles: 0 } },
        { label: 'rs', opts: { reducedMotion: false, reducedStimulus: true, maxParticles: 0 } },
      ] as const) {
        const dir = new BattleVfxDirector(mode.opts);
        dir.trigger(makeEvent({ id: `r44_1_${kind}_${mode.label}`, kind: 'hit', value: 20 }), {
          sourcePos: BATTLE_STAGE_SLOTS.allyFront,
          targetPos: BATTLE_STAGE_SLOTS.foeFront,
          element: 'water',
          shieldAbsorbed: kind === 'shield_absorb' ? 20 : 0,
          piercesShield: kind === 'shield_pierce',
        });
        const fx = isolateStageKind(dir, kind);

        fx.ageMs = fx.durationMs * 0.1;
        const early = createAuditRecorder();
        dir.draw(early.ctx, VIEWPORT.width, VIEWPORT.height, 'world');

        fx.ageMs = fx.durationMs * 0.85;
        const late = createAuditRecorder();
        dir.draw(late.ctx, VIEWPORT.width, VIEWPORT.height, 'world');

        assertCleanRecorder(early, `${kind} ${mode.label} t=0.1`);
        assertCleanRecorder(late, `${kind} ${mode.label} t=0.85`);
        expect(early.strokes.length).toBeGreaterThanOrEqual(3);
        expect(
          strokeLineWidths(late),
          `${kind} ${mode.label}: lineWidth must remain 100% frozen from t=0.1 to t=0.85`,
        ).toEqual(strokeLineWidths(early));
      }

      // Full mode still shrinks lineWidth dynamically across t=0.1 -> t=0.85
      const fullDir = new BattleVfxDirector({ reducedMotion: false, reducedStimulus: false, maxParticles: 0 });
      fullDir.trigger(makeEvent({ id: `r44_1_${kind}_full`, kind: 'hit', value: 20 }), {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'water',
        shieldAbsorbed: kind === 'shield_absorb' ? 20 : 0,
        piercesShield: kind === 'shield_pierce',
      });
      const fullFx = isolateStageKind(fullDir, kind);
      fullFx.ageMs = fullFx.durationMs * 0.1;
      const fullEarly = createAuditRecorder();
      fullDir.draw(fullEarly.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      fullFx.ageMs = fullFx.durationMs * 0.85;
      const fullLate = createAuditRecorder();
      fullDir.draw(fullLate.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      expect(strokeLineWidths(fullLate)).not.toEqual(strokeLineWidths(fullEarly));
    }
  });

  it('freezes drawFrostRing, drawLevelUp (preserving >=14 fills), drawCorrodeBurst, drawBindSuccess, and drawStrikeArc plain-hit lineWidths in calm modes while preserving full mode & fx-r24 ivory contract', () => {
    // 1. drawFrostRing (rm & rs frozen; full dynamic; rs ivory <= 0.36 preserved)
    for (const mode of [
      { label: 'rm', opts: { reducedMotion: true, reducedStimulus: false, maxParticles: 0 } },
      { label: 'rs', opts: { reducedMotion: false, reducedStimulus: true, maxParticles: 0 } },
    ] as const) {
      const dir = new BattleVfxDirector(mode.opts);
      dir.trigger(makeEvent({ id: `r44_1_frost_${mode.label}`, kind: 'shield_break', label: '破盾' }), {
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
      });
      const fx = isolateStageKind(dir, 'frost_ring');

      fx.ageMs = fx.durationMs * 0.1;
      const early = createAuditRecorder();
      dir.draw(early.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      fx.ageMs = fx.durationMs * 0.85;
      const late = createAuditRecorder();
      dir.draw(late.ctx, VIEWPORT.width, VIEWPORT.height, 'world');

      assertCleanRecorder(early, `frost_ring ${mode.label} t=0.1`);
      assertCleanRecorder(late, `frost_ring ${mode.label} t=0.85`);
      expect(early.strokes.length).toBeGreaterThanOrEqual(8);
      expect(
        strokeLineWidths(late),
        `frost_ring ${mode.label}: lineWidth must remain 100% frozen from t=0.1 to t=0.85`,
      ).toEqual(strokeLineWidths(early));

      if (mode.label === 'rs') {
        const ivoryEarly = early.paints.filter((p) => isWarmIvoryStyle(p.style));
        expect(ivoryEarly.length).toBeGreaterThan(0);
        for (const p of ivoryEarly) {
          expect(p.effectiveAlpha).toBeLessThanOrEqual(0.36);
        }
      }
    }
    {
      const fullDir = new BattleVfxDirector({ maxParticles: 0 });
      fullDir.trigger(makeEvent({ id: 'r44_1_frost_full', kind: 'shield_break', label: '破盾' }), {
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
      });
      const fx = isolateStageKind(fullDir, 'frost_ring');
      fx.ageMs = fx.durationMs * 0.1;
      const early = createAuditRecorder();
      fullDir.draw(early.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      fx.ageMs = fx.durationMs * 0.85;
      const late = createAuditRecorder();
      fullDir.draw(late.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      expect(strokeLineWidths(late)).not.toEqual(strokeLineWidths(early));
    }

    // 2. drawLevelUp (rs & rm frozen; default particles keep >=14 fills; full dynamic)
    for (const mode of [
      { label: 'rm', opts: { reducedMotion: true, reducedStimulus: false, maxParticles: 0 } },
      { label: 'rs', opts: { reducedMotion: false, reducedStimulus: true, maxParticles: 0 } },
    ] as const) {
      const dir = new BattleVfxDirector(mode.opts);
      dir.triggerLevelUp(6, BATTLE_STAGE_SLOTS.allyFront);
      const fx = isolateStageKind(dir, 'level_up');

      fx.ageMs = fx.durationMs * 0.1;
      const early = createAuditRecorder();
      dir.draw(early.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      fx.ageMs = fx.durationMs * 0.85;
      const late = createAuditRecorder();
      dir.draw(late.ctx, VIEWPORT.width, VIEWPORT.height, 'world');

      assertCleanRecorder(early, `level_up ${mode.label} t=0.1`);
      assertCleanRecorder(late, `level_up ${mode.label} t=0.85`);
      expect(
        strokeLineWidths(late),
        `level_up ${mode.label}: lineWidth must remain 100% frozen from t=0.1 to t=0.85`,
      ).toEqual(strokeLineWidths(early));
    }
    {
      // Verify fx-moments >=14 fills contract with default particles
      const rsParticlesDir = new BattleVfxDirector({ reducedMotion: false, reducedStimulus: true });
      rsParticlesDir.triggerLevelUp(6, BATTLE_STAGE_SLOTS.allyFront);
      rsParticlesDir.update(0.22);
      const rec = createAuditRecorder();
      rsParticlesDir.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      assertCleanRecorder(rec, 'level_up rs particles');
      expect(rec.fills.length).toBeGreaterThanOrEqual(14);

      const fullDir = new BattleVfxDirector({ maxParticles: 0 });
      fullDir.triggerLevelUp(6, BATTLE_STAGE_SLOTS.allyFront);
      const fx = isolateStageKind(fullDir, 'level_up');
      fx.ageMs = fx.durationMs * 0.1;
      const early = createAuditRecorder();
      fullDir.draw(early.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      fx.ageMs = fx.durationMs * 0.85;
      const late = createAuditRecorder();
      fullDir.draw(late.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      expect(strokeLineWidths(late)).not.toEqual(strokeLineWidths(early));
    }

    // 3. drawCorrodeBurst (rm & rs frozen; full dynamic)
    for (const mode of [
      { label: 'rm', opts: { reducedMotion: true, reducedStimulus: false, maxParticles: 0 } },
      { label: 'rs', opts: { reducedMotion: false, reducedStimulus: true, maxParticles: 0 } },
    ] as const) {
      const dir = new BattleVfxDirector(mode.opts);
      dir.trigger(makeEvent({ id: `r44_1_corrode_${mode.label}`, kind: 'corrode_tick', value: 14 }), {
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
      });
      const fx = isolateStageKind(dir, 'corrode_burst');

      fx.ageMs = fx.durationMs * 0.1;
      const early = createAuditRecorder();
      dir.draw(early.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      fx.ageMs = fx.durationMs * 0.85;
      const late = createAuditRecorder();
      dir.draw(late.ctx, VIEWPORT.width, VIEWPORT.height, 'world');

      assertCleanRecorder(early, `corrode_burst ${mode.label} t=0.1`);
      assertCleanRecorder(late, `corrode_burst ${mode.label} t=0.85`);
      expect(early.strokes.length).toBe(2);
      expect(
        strokeLineWidths(late),
        `corrode_burst ${mode.label}: lineWidth must remain 100% frozen from t=0.1 to t=0.85`,
      ).toEqual(strokeLineWidths(early));
    }
    {
      const fullDir = new BattleVfxDirector({ maxParticles: 0 });
      fullDir.trigger(makeEvent({ id: 'r44_1_corrode_full', kind: 'corrode_tick', value: 14 }), {
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
      });
      const fx = isolateStageKind(fullDir, 'corrode_burst');
      fx.ageMs = fx.durationMs * 0.1;
      const early = createAuditRecorder();
      fullDir.draw(early.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      fx.ageMs = fx.durationMs * 0.85;
      const late = createAuditRecorder();
      fullDir.draw(late.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      expect(strokeLineWidths(late)).not.toEqual(strokeLineWidths(early));
    }

    // 4. drawBindSuccess (rm & rs frozen; full dynamic; preserves stroke/fill counts)
    for (const mode of [
      { label: 'rm', opts: { reducedMotion: true, reducedStimulus: false, maxParticles: 0 } },
      { label: 'rs', opts: { reducedMotion: false, reducedStimulus: true, maxParticles: 0 } },
    ] as const) {
      const dir = new BattleVfxDirector(mode.opts);
      dir.trigger(makeEvent({ id: `r44_1_bs_${mode.label}`, kind: 'bind_success', value: 85 }), {
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        codexButtonPos: { x: 1060, y: 24 },
      });
      const fx = isolateStageKind(dir, 'bind_success');

      // Sample t=0.1 and t=0.45 (both before t>=0.5 arrival ripple, and also verify first 14 target strokes at t=0.85)
      fx.ageMs = fx.durationMs * 0.1;
      const early = createAuditRecorder();
      dir.draw(early.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      fx.ageMs = fx.durationMs * 0.85;
      const late = createAuditRecorder();
      dir.draw(late.ctx, VIEWPORT.width, VIEWPORT.height, 'world');

      assertCleanRecorder(early, `bind_success ${mode.label} t=0.1`);
      assertCleanRecorder(late, `bind_success ${mode.label} t=0.85`);
      // Target strokes match 1:1 (late adds 3 constant codex arrival ring strokes at end)
      const earlyLw = strokeLineWidths(early);
      const lateTargetLw = strokeLineWidths(late).slice(0, earlyLw.length);
      expect(
        lateTargetLw,
        `bind_success ${mode.label}: target seal & shockwave lineWidths must stay 100% frozen from t=0.1 to t=0.85`,
      ).toEqual(earlyLw);
    }
    {
      const fullDir = new BattleVfxDirector({ maxParticles: 0 });
      fullDir.trigger(makeEvent({ id: 'r44_1_bs_full', kind: 'bind_success', value: 85 }), {
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        codexButtonPos: { x: 1060, y: 24 },
      });
      const fx = isolateStageKind(fullDir, 'bind_success');
      fx.ageMs = fx.durationMs * 0.1;
      const early = createAuditRecorder();
      fullDir.draw(early.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      fx.ageMs = fx.durationMs * 0.45;
      const mid = createAuditRecorder();
      fullDir.draw(mid.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      expect(strokeLineWidths(mid)).not.toEqual(strokeLineWidths(early));
    }

    // 5. drawStrikeArc plain hit rs branch (metal chevron + water arc at t=0.05 vs t=0.42 active window, plus untyped at t=0.1 vs t=0.85)
    for (const element of ['metal', 'water'] as const) {
      const rsDir = new BattleVfxDirector({ reducedMotion: false, reducedStimulus: true, maxParticles: 0 });
      rsDir.trigger(makeEvent({ id: `r44_1_strike_rs_${element}`, kind: 'hit', value: 16 }), {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element,
        skillTier: 'light',
      });
      const fx = isolateStageKind(rsDir, 'strike_arc');

      fx.ageMs = fx.durationMs * 0.05;
      const early = createAuditRecorder();
      rsDir.draw(early.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      fx.ageMs = fx.durationMs * 0.42;
      const late = createAuditRecorder();
      rsDir.draw(late.ctx, VIEWPORT.width, VIEWPORT.height, 'world');

      assertCleanRecorder(early, `strike_arc rs ${element} t=0.05`);
      assertCleanRecorder(late, `strike_arc rs ${element} t=0.42`);
      expect(early.strokes.length).toBeGreaterThan(0);
      expect(
        strokeLineWidths(late),
        `strike_arc rs ${element}: plain-hit contact mark lineWidth must stay 100% frozen across active window`,
      ).toEqual(strokeLineWidths(early));
      expect(
        strokeLineWidths(late)[strokeLineWidths(late).length - 1],
        `strike_arc rs ${element}: contact mark uses frozen canonical calm contact width (~1.7277)`,
      ).toBeCloseTo(1.8 * (1 - (25 / 280) * 0.45), 4);

      // Full mode remains dynamic
      const fullDir = new BattleVfxDirector({ maxParticles: 0 });
      fullDir.trigger(makeEvent({ id: `r44_1_strike_full_${element}`, kind: 'hit', value: 16 }), {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element,
        skillTier: 'light',
      });
      const fullFx = isolateStageKind(fullDir, 'strike_arc');
      fullFx.ageMs = fullFx.durationMs * 0.05;
      const fullEarly = createAuditRecorder();
      fullDir.draw(fullEarly.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      fullFx.ageMs = fullFx.durationMs * 0.42;
      const fullLate = createAuditRecorder();
      fullDir.draw(fullLate.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      expect(strokeLineWidths(fullLate)).not.toEqual(strokeLineWidths(fullEarly));
    }

    // Untyped fallback strike_arc in rm & rs freezes lineWidth across t=0.1 vs t=0.85 (after t=0.55 telegraph ends, compare last 2 slash strokes)
    for (const mode of [
      { label: 'rm', opts: { reducedMotion: true, reducedStimulus: false, maxParticles: 0 } },
      { label: 'rs', opts: { reducedMotion: false, reducedStimulus: true, maxParticles: 0 } },
    ] as const) {
      const dir = new BattleVfxDirector(mode.opts);
      dir.trigger(makeEvent({ id: `r44_1_strike_untyped_${mode.label}`, kind: 'hit', value: 16 }), {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        skillTier: 'light',
      });
      const fx = isolateStageKind(dir, 'strike_arc');

      fx.ageMs = fx.durationMs * 0.1;
      const early = createAuditRecorder();
      dir.draw(early.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      fx.ageMs = fx.durationMs * 0.85;
      const late = createAuditRecorder();
      dir.draw(late.ctx, VIEWPORT.width, VIEWPORT.height, 'world');

      assertCleanRecorder(early, `strike_arc untyped ${mode.label} t=0.1`);
      assertCleanRecorder(late, `strike_arc untyped ${mode.label} t=0.85`);
      // Index 1 and 2 in early (after telegraph) correspond to index 0 and 1 in late (after telegraph ends at t=0.55)
      const earlySlash = strokeLineWidths(early).slice(1, 3);
      const lateSlash = strokeLineWidths(late).slice(0, 2);
      expect(earlySlash).toHaveLength(2);
      expect(
        lateSlash,
        `strike_arc untyped ${mode.label}: fallback slash lineWidths stay frozen from t=0.1 to t=0.85`,
      ).toEqual(earlySlash);
    }
  });
});

describe('[R44-2(B)][P1] trigger() case miss resets multi-hit shield burst ledger symmetrically with hit/crit', () => {
  it('resets pair ledger when Cast 2 starts with Hit #0 miss so Hit #1 shielded absorb/pierce emits fresh 4 particles while Hit #2 still coalesces', () => {
    const calmOpts = { reducedMotion: false, reducedStimulus: true, maxParticles: 96 } as const;

    // 1. shield_absorb: Cast 1 (shielded 2-hit) -> Cast 2 (Hit #0 miss -> Hit #1 shielded -> Hit #2 shielded)
    const absDir = new BattleVfxDirector(calmOpts);
    for (let i = 0; i < 2; i += 1) {
      absDir.trigger(makeEvent({ id: `r44_2b_c1_abs_${i}`, kind: 'hit', value: 0 }), {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'water',
        skillTier: 'light',
        delayMs: i * 45,
        multiHitIndex: i,
        multiHitTotal: 2,
        shieldAbsorbed: 20,
      });
    }
    expect(countActiveParticlesByKind(absDir, 'shard')).toBe(4);
    expect(getInternals(absDir).multiHitShieldBurstCount).toBe(1);

    // Cast 2 starts with Hit #0 = miss (multiHitIndex: 0, multiHitTotal: 3)
    absDir.trigger(makeEvent({ id: 'r44_2b_c2_miss_0', kind: 'miss', value: 0 }), {
      sourcePos: BATTLE_STAGE_SLOTS.allyFront,
      targetPos: BATTLE_STAGE_SLOTS.foeFront,
      element: 'water',
      skillTier: 'light',
      delayMs: 220,
      multiHitIndex: 0,
      multiHitTotal: 3,
    });
    // Cast 2 Hit #1 & #2 land on shield (staggered 265/310ms)
    for (let i = 1; i <= 2; i += 1) {
      absDir.trigger(makeEvent({ id: `r44_2b_c2_abs_${i}`, kind: 'hit', value: 0 }), {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'water',
        skillTier: 'light',
        delayMs: 220 + i * 45,
        multiHitIndex: i,
        multiHitTotal: 3,
        shieldAbsorbed: 16,
      });
    }
    expect(
      countActiveParticlesByKind(absDir, 'shard'),
      'Cast 2 starting with Hit #0 miss must reset ledger so Hit #1 earns 4 fresh shards (total 8) and Hit #2 emits 0',
    ).toBe(8);
    expect(
      getInternals(absDir).stageEffects.filter((fx) => fx.kind === 'shield_absorb').length,
      'Cast 1 (1) + Cast 2 merged Hit #1/#2 (1) = 2 shield_absorb overlays',
    ).toBe(2);

    // 2. shield_pierce: Cast 1 (pierce 2-hit) -> Cast 2 (Hit #0 miss -> Hit #1 pierce -> Hit #2 pierce)
    const prcDir = new BattleVfxDirector(calmOpts);
    for (let i = 0; i < 2; i += 1) {
      prcDir.trigger(makeEvent({ id: `r44_2b_c1_prc_${i}`, kind: 'hit', value: 24 }), {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'water',
        skillTier: 'light',
        delayMs: i * 45,
        multiHitIndex: i,
        multiHitTotal: 2,
        piercesShield: true,
      });
    }
    expect(countActiveParticlesByKind(prcDir, 'metal_gleam')).toBe(4);

    prcDir.trigger(makeEvent({ id: 'r44_2b_c2_prc_miss_0', kind: 'miss', value: 0 }), {
      sourcePos: BATTLE_STAGE_SLOTS.allyFront,
      targetPos: BATTLE_STAGE_SLOTS.foeFront,
      element: 'water',
      skillTier: 'light',
      delayMs: 220,
      multiHitIndex: 0,
      multiHitTotal: 3,
    });
    for (let i = 1; i <= 2; i += 1) {
      prcDir.trigger(makeEvent({ id: `r44_2b_c2_prc_${i}`, kind: 'hit', value: 24 }), {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'water',
        skillTier: 'light',
        delayMs: 220 + i * 45,
        multiHitIndex: i,
        multiHitTotal: 3,
        piercesShield: true,
      });
    }
    expect(
      countActiveParticlesByKind(prcDir, 'metal_gleam'),
      'Cast 2 starting with Hit #0 miss must emit 4 fresh pierce sparks for Hit #1 (total 8) and 0 for Hit #2',
    ).toBe(8);

    // 3. Single-hit miss removes pair ledger entry cleanly, whereas follow-up miss (multiHitIndex > 0) preserves active burst
    const singleMissDir = new BattleVfxDirector(calmOpts);
    singleMissDir.trigger(makeEvent({ id: 'r44_2b_sm_0', kind: 'hit', value: 0 }), {
      sourcePos: BATTLE_STAGE_SLOTS.allyFront,
      targetPos: BATTLE_STAGE_SLOTS.foeFront,
      element: 'water',
      delayMs: 0,
      multiHitIndex: 0,
      multiHitTotal: 3,
      shieldAbsorbed: 20,
    });
    expect(getInternals(singleMissDir).multiHitShieldBurstCount).toBe(1);

    // Follow-up Hit #1 = miss must NOT reset the active cast's burst bit
    singleMissDir.trigger(makeEvent({ id: 'r44_2b_sm_1_miss', kind: 'miss', value: 0 }), {
      sourcePos: BATTLE_STAGE_SLOTS.allyFront,
      targetPos: BATTLE_STAGE_SLOTS.foeFront,
      element: 'water',
      delayMs: 220,
      multiHitIndex: 1,
      multiHitTotal: 3,
    });
    expect(getInternals(singleMissDir).multiHitShieldBurstCount).toBe(1);
    singleMissDir.trigger(makeEvent({ id: 'r44_2b_sm_2', kind: 'hit', value: 0 }), {
      sourcePos: BATTLE_STAGE_SLOTS.allyFront,
      targetPos: BATTLE_STAGE_SLOTS.foeFront,
      element: 'water',
      delayMs: 440,
      multiHitIndex: 2,
      multiHitTotal: 3,
      shieldAbsorbed: 20,
    });
    expect(
      countActiveParticlesByKind(singleMissDir, 'shard'),
      'follow-up Hit #1 miss inside same multi-hit cast must not reset ledger (Hit #2 emits 0 duplicate shards)',
    ).toBe(4);

    // Single-hit miss clears pair slot completely
    singleMissDir.trigger(makeEvent({ id: 'r44_2b_sm_single', kind: 'miss', value: 0 }), {
      sourcePos: BATTLE_STAGE_SLOTS.allyFront,
      targetPos: BATTLE_STAGE_SLOTS.foeFront,
      element: 'water',
    });
    expect(getInternals(singleMissDir).multiHitShieldBurstCount).toBe(0);
  });
});

describe('[R44-3][P1] drawFrostRing clears [2] keycap box at allyBackSlots[1] (256, 318)', () => {
  it('shrinks maxOuterR/maxDomeR/maxInnerR and lightning boltLen to 26/20/21 at allyBackSlots[1] so every stroke + half-lineWidth clears [158..234]x[184..296] and y < 370 across full/rs/rm and scale=2.0', () => {
    const allyBack1 = BATTLE_STAGE_SLOTS.allyBackSlots[1]; // (256, 318)
    const modes = [
      { label: 'full', reducedMotion: false, reducedStimulus: false },
      { label: 'rs', reducedMotion: false, reducedStimulus: true },
      { label: 'rm', reducedMotion: true, reducedStimulus: false },
    ] as const;

    for (const mode of modes) {
      const dir = new BattleVfxDirector({
        reducedMotion: mode.reducedMotion,
        reducedStimulus: mode.reducedStimulus,
        maxParticles: 0,
      });
      dir.trigger(makeEvent({ id: `r44_3_ab1_${mode.label}`, kind: 'shield_break', label: '破盾' }), {
        targetPos: allyBack1,
      });
      const fx = isolateStageKind(dir, 'frost_ring');

      for (const sc of [0.85, 1.0, 2.0] as const) {
        fx.scale = sc;
        for (const angle of [0, 0.45, Math.PI * 0.75] as const) {
          fx.angle = angle;
          for (const frac of [0, 0.1, 0.25, 0.5, 0.85] as const) {
            fx.ageMs = fx.durationMs * frac;
            const rec = createAuditRecorder();
            dir.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
            const tag = `frost_ring allyBack[1] ${mode.label} s=${sc} ang=${angle.toFixed(2)} t=${frac}`;
            assertCleanRecorder(rec, tag);
            expect(rec.strokes.length, `${tag}: renders visible frost ring`).toBeGreaterThanOrEqual(8);
            expect(rec.arcs.length, `${tag}: renders dome + outer rings`).toBe(2);
            expect(rec.arcs[0]!.worldRadius, `${tag}: domeR <= 20`).toBeLessThanOrEqual(20 + 1e-4);
            expect(rec.arcs[1]!.worldRadius, `${tag}: outerR <= 26`).toBeLessThanOrEqual(26 + 1e-4);
            assertClearsAllyBack0Keycap(rec, tag);
          }
        }
      }
    }
  });

  it('keeps front-row, foeBackSlots[0]/[1], and allyBackSlots[0] frost_ring radii 100% unchanged', () => {
    const unchangedSlots: ReadonlyArray<{
      readonly label: string;
      readonly pos: Point2D;
      readonly expectedDomeR: number;
      readonly expectedOuterR: number;
    }> = [
      { label: 'allyFront', pos: BATTLE_STAGE_SLOTS.allyFront, expectedDomeR: 52, expectedOuterR: 68 },
      { label: 'foeFront', pos: BATTLE_STAGE_SLOTS.foeFront, expectedDomeR: 52, expectedOuterR: 68 },
      { label: 'foeBack[0]', pos: BATTLE_STAGE_SLOTS.foeBackSlots[0], expectedDomeR: 34, expectedOuterR: 44 },
      { label: 'foeBack[1]', pos: BATTLE_STAGE_SLOTS.foeBackSlots[1], expectedDomeR: 34, expectedOuterR: 44 },
      { label: 'allyBack[0]', pos: BATTLE_STAGE_SLOTS.allyBackSlots[0], expectedDomeR: 34, expectedOuterR: 44 },
    ];

    for (const slot of unchangedSlots) {
      const dir = new BattleVfxDirector({ maxParticles: 0 });
      dir.trigger(makeEvent({ id: `r44_3_keep_${slot.label}`, kind: 'shield_break', label: '破盾' }), {
        targetPos: slot.pos,
      });
      const fx = isolateStageKind(dir, 'frost_ring');
      fx.scale = 2.0;
      fx.ageMs = fx.durationMs * 0.5;
      const rec = createAuditRecorder();
      dir.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      assertCleanRecorder(rec, `frost_ring unchanged ${slot.label}`);
      expect(rec.arcs.length).toBe(2);
      expect(rec.arcs[0]!.worldRadius, `${slot.label}: domeR`).toBeCloseTo(slot.expectedDomeR, 4);
      expect(rec.arcs[1]!.worldRadius, `${slot.label}: outerR`).toBeCloseTo(slot.expectedOuterR, 4);
    }
  });
});

describe('[R44-7a/b][P2] drawBindAttempt suppressFlare diamond dimming & NaN/domain entry guards', () => {
  it('[R44-7a] dims all 4 corner lock diamond pins and the progress arc tip diamond to PALETTE.amberPrimary * 0.72 under !calm && suppressFlare while keeping unsuppressed full & calm modes intact', () => {
    for (const slot of [
      { label: 'foeFront', pos: BATTLE_STAGE_SLOTS.foeFront },
      { label: 'foeBack0', pos: BATTLE_STAGE_SLOTS.foeBackSlots[0] },
    ] as const) {
      // 1. Fresh unsuppressed full mode
      const freshDir = new BattleVfxDirector({ maxParticles: 0 });
      freshDir.trigger(makeEvent({ id: `r44_7a_fresh_${slot.label}`, kind: 'bind_attempt' }), {
        targetPos: slot.pos,
        bindChancePct: 76,
      });
      const freshFx = isolateStageKind(freshDir, 'bind_attempt');
      expect(freshFx.suppressCoreFlare).toBe(false);
      freshFx.ageMs = freshFx.durationMs * 0.65;
      const freshRec = createAuditRecorder();
      freshDir.draw(freshRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      assertCleanRecorder(freshRec, `bind_attempt fresh ${slot.label}`);
      expect(freshRec.fills.length, `${slot.label} fresh: 4 corner pins + 1 progress tip`).toBe(5);
      for (let i = 0; i < 4; i += 1) {
        expect(isColorToken(freshRec.fills[i]!.style, PALETTE.amberBright)).toBe(true);
      }
      expect(isColorToken(freshRec.fills[4]!.style, PALETTE.textPrimary)).toBe(true);
      const baseDiamondAlpha = freshRec.fills[0]!.effectiveAlpha;
      expect(baseDiamondAlpha).toBeGreaterThan(0.95);

      // 2. Refractory-suppressed full mode (!calm && suppressFlare)
      const supDir = new BattleVfxDirector({ maxParticles: 0 });
      supDir.recordExternalFlash(0);
      supDir.update(0.15);
      supDir.trigger(makeEvent({ id: `r44_7a_sup_${slot.label}`, kind: 'bind_attempt' }), {
        targetPos: slot.pos,
        bindChancePct: 76,
      });
      const supFx = isolateStageKind(supDir, 'bind_attempt');
      expect(supFx.suppressCoreFlare).toBe(true);
      supFx.ageMs = supFx.durationMs * 0.65;
      const supRec = createAuditRecorder();
      supDir.draw(supRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      assertCleanRecorder(supRec, `bind_attempt suppressed ${slot.label}`);
      expect(supRec.fills.length, `${slot.label} suppressed: 4 corner pins + 1 progress tip`).toBe(5);
      for (let i = 0; i < 5; i += 1) {
        const fill = supRec.fills[i]!;
        expect(
          isColorToken(fill.style, PALETTE.amberPrimary),
          `${slot.label} fill#${i} must step down to PALETTE.amberPrimary under !calm && suppressFlare`,
        ).toBe(true);
        expect(
          fill.effectiveAlpha,
          `${slot.label} fill#${i} alpha must scale by 0.72`,
        ).toBeCloseTo(baseDiamondAlpha * 0.72, 4);
      }

      // 3. Calm reducedStimulus retains its calm alpha (not double-multiplied by 0.72)
      const rsDir = new BattleVfxDirector({ reducedMotion: false, reducedStimulus: true, maxParticles: 0 });
      rsDir.trigger(makeEvent({ id: `r44_7a_rs_${slot.label}`, kind: 'bind_attempt' }), {
        targetPos: slot.pos,
        bindChancePct: 76,
      });
      const rsFx = isolateStageKind(rsDir, 'bind_attempt');
      rsFx.ageMs = rsFx.durationMs * 0.65;
      const rsRec = createAuditRecorder();
      rsDir.draw(rsRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      assertCleanRecorder(rsRec, `bind_attempt rs ${slot.label}`);
      expect(rsRec.fills.length).toBe(5);
      expect(isColorToken(rsRec.fills[0]!.style, PALETTE.amberBright)).toBe(true);
      expect(isColorToken(rsRec.fills[4]!.style, PALETTE.textPrimary)).toBe(true);
    }
  });

  it('[R44-7b] guards drawMissGhost, drawFrostRing, drawBindFailRage, and drawBossIntro against NaN/Infinity/negative ageMs/non-positive durationMs and sanitizes secondary angles', () => {
    const dir = new BattleVfxDirector({ maxParticles: 0 });
    const internals = getInternals(dir);

    const makeBaseEffect = (kind: string): InternalStageEffect => ({
      kind,
      ageMs: 120,
      durationMs: 420,
      x: BATTLE_STAGE_SLOTS.foeFront.x,
      y: BATTLE_STAGE_SLOTS.foeFront.y,
      sourceX: BATTLE_STAGE_SLOTS.allyFront.x,
      sourceY: BATTLE_STAGE_SLOTS.allyFront.y,
      auxX: 1,
      auxY: 0,
      color: PALETTE.elWater,
      secondaryColor: PALETTE.jadeBright,
      angle: 0.25,
      scale: 1,
      seedPhase: 0.5,
      bindChancePct: 0,
      targetId: 'foe_1',
      sourceId: 'ally_1',
      label: '镇庭首领',
      isHeavy: false,
      isBackRow: false,
      suppressCoreFlare: false,
    });

    const commonInvalidPatches: ReadonlyArray<Partial<InternalStageEffect>> = [
      { x: Number.NaN },
      { y: Number.POSITIVE_INFINITY },
      { ageMs: Number.NaN },
      { ageMs: -1 },
      { durationMs: 0 },
      { durationMs: -100 },
      { durationMs: Number.NaN },
    ];

    // 1. drawMissGhost
    for (let i = 0; i < commonInvalidPatches.length; i += 1) {
      const rec = createAuditRecorder();
      internals.drawMissGhost(rec.ctx, { ...makeBaseEffect('miss_ghost'), ...commonInvalidPatches[i] });
      assertCleanRecorder(rec, `drawMissGhost invalid[${i}]`);
      expect(rec.paints.length, `drawMissGhost invalid[${i}] emits 0 paints`).toBe(0);
    }
    {
      const rec = createAuditRecorder();
      internals.drawMissGhost(rec.ctx, {
        ...makeBaseEffect('miss_ghost'),
        auxX: Number.NaN,
        auxY: Number.POSITIVE_INFINITY,
      });
      assertCleanRecorder(rec, 'drawMissGhost non-finite aux fallback');
      expect(rec.paints.length).toBeGreaterThan(0);
    }

    // 2. drawFrostRing
    const frostInvalidPatches: ReadonlyArray<Partial<InternalStageEffect>> = [
      ...commonInvalidPatches,
      { scale: 0 },
      { scale: -1 },
      { scale: Number.NaN },
    ];
    for (let i = 0; i < frostInvalidPatches.length; i += 1) {
      const rec = createAuditRecorder();
      internals.drawFrostRing(rec.ctx, { ...makeBaseEffect('frost_ring'), ...frostInvalidPatches[i] });
      assertCleanRecorder(rec, `drawFrostRing invalid[${i}]`);
      expect(rec.paints.length, `drawFrostRing invalid[${i}] emits 0 paints`).toBe(0);
    }
    {
      const rec = createAuditRecorder();
      internals.drawFrostRing(rec.ctx, { ...makeBaseEffect('frost_ring'), angle: Number.NaN });
      assertCleanRecorder(rec, 'drawFrostRing non-finite angle fallback');
      expect(rec.paints.length).toBeGreaterThan(0);
    }

    // 3. drawBindFailRage
    for (let i = 0; i < commonInvalidPatches.length; i += 1) {
      const rec = createAuditRecorder();
      internals.drawBindFailRage(rec.ctx, {
        ...makeBaseEffect('bind_fail_rage'),
        ...commonInvalidPatches[i],
      });
      assertCleanRecorder(rec, `drawBindFailRage invalid[${i}]`);
      expect(rec.paints.length, `drawBindFailRage invalid[${i}] emits 0 paints`).toBe(0);
    }
    {
      const rec = createAuditRecorder();
      internals.drawBindFailRage(rec.ctx, {
        ...makeBaseEffect('bind_fail_rage'),
        angle: Number.POSITIVE_INFINITY,
      });
      assertCleanRecorder(rec, 'drawBindFailRage non-finite angle fallback');
      expect(rec.paints.length).toBeGreaterThan(0);
    }

    // 4. drawBossIntro
    const bossInvalidCases: ReadonlyArray<{
      readonly patch: Partial<InternalStageEffect>;
      readonly w: number;
      readonly h: number;
    }> = [
      { patch: { ageMs: Number.NaN }, w: VIEWPORT.width, h: VIEWPORT.height },
      { patch: { ageMs: -5 }, w: VIEWPORT.width, h: VIEWPORT.height },
      { patch: { durationMs: 0 }, w: VIEWPORT.width, h: VIEWPORT.height },
      { patch: { durationMs: -50 }, w: VIEWPORT.width, h: VIEWPORT.height },
      { patch: { durationMs: Number.NaN }, w: VIEWPORT.width, h: VIEWPORT.height },
      { patch: {}, w: 0, h: VIEWPORT.height },
      { patch: {}, w: Number.NaN, h: VIEWPORT.height },
      { patch: {}, w: VIEWPORT.width, h: -10 },
      { patch: {}, w: VIEWPORT.width, h: Number.POSITIVE_INFINITY },
    ];
    for (let i = 0; i < bossInvalidCases.length; i += 1) {
      const c = bossInvalidCases[i]!;
      const rec = createAuditRecorder();
      internals.drawBossIntro(
        rec.ctx,
        { ...makeBaseEffect('boss_intro'), ageMs: 600, durationMs: 1450, ...c.patch },
        c.w,
        c.h,
      );
      assertCleanRecorder(rec, `drawBossIntro invalid[${i}]`);
      expect(rec.paints.length, `drawBossIntro invalid[${i}] emits 0 paints`).toBe(0);
    }
    {
      const rec = createAuditRecorder();
      internals.drawBossIntro(
        rec.ctx,
        { ...makeBaseEffect('boss_intro'), ageMs: 600, durationMs: 1450, seedPhase: Number.NaN },
        VIEWPORT.width,
        VIEWPORT.height,
      );
      assertCleanRecorder(rec, 'drawBossIntro non-finite seedPhase fallback');
      expect(rec.paints.length).toBeGreaterThan(0);
    }
  });

  it('keeps src/render/vfx.ts strictly hygienic (zero blur-glow literal, zero any, zero ts-ignore/eslint-disable)', () => {
    const vfxSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/render/vfx.ts'), 'utf8');
    const forbiddenBlurProp = `${'shadow'}${'Blur'}`;
    expect(vfxSrc).not.toContain(forbiddenBlurProp);
    expect(vfxSrc).not.toMatch(/:\s*any\b|\bas\s+any\b/);
    expect(vfxSrc).not.toContain(`${'@'}ts-ignore`);
    expect(vfxSrc).not.toContain(`${'@'}ts-expect-error`);
    expect(vfxSrc).not.toContain(`${'eslint'}-disable`);
  });
});
