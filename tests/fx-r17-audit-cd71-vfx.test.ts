import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { BATTLE_STAGE_SLOTS, VIEWPORT, type Point2D } from '../src/render/coords';
import { PALETTE, type ElementId } from '../src/render/palette';
import { BattleVfxDirector, type VfxTriggerContext } from '../src/render/vfx';
import type { BattleEventKind, BattleEventView } from '../src/ui/viewModel';

interface PaintOp {
  readonly op: 'fill' | 'stroke' | 'fillRect' | 'strokeRect';
  readonly style: string;
  readonly globalAlpha: number;
  readonly effectiveAlpha: number;
  readonly lineWidth: number;
  readonly vertices: readonly Point2D[];
  readonly rect?: { readonly x: number; readonly y: number; readonly w: number; readonly h: number };
}

interface CalloutPillBox {
  readonly text: string;
  readonly minX: number;
  readonly maxX: number;
  readonly minY: number;
  readonly maxY: number;
}

interface Recorder {
  readonly ctx: CanvasRenderingContext2D;
  readonly paints: PaintOp[];
  readonly fills: PaintOp[];
  readonly strokes: PaintOp[];
  readonly pillBoxes: CalloutPillBox[];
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
  scale: number;
  targetId: string | null;
  label: string;
  suppressCoreFlare?: boolean;
}

interface InternalParticle {
  active: boolean;
  kind: string;
  ageMs: number;
  durationMs: number;
  color: string;
  accentColor: string;
  alpha: number;
  suppressCoreFlare: boolean;
}

interface InternalCallout {
  text: string;
  x: number;
  y: number;
  ageMs: number;
  durationMs: number;
  fontSize: number;
  banner: boolean;
  tier: 'major' | 'minor';
}

interface DirectorInternals {
  stageEffects: InternalStageEffect[];
  hitFlashes: Array<{ unitId: string; ageMs: number; durationMs: number }>;
  particles: InternalParticle[];
  activeParticleCount: number;
  callouts: InternalCallout[];
  pendingExternalFlashClocksMs: number[];
  lastShownGlobalFlashClockMs: number;
}

const ALL_ELEMENTS: readonly ElementId[] = ['metal', 'wood', 'water', 'fire', 'earth'];

function getInternals(dir: BattleVfxDirector): DirectorInternals {
  return dir as unknown as DirectorInternals;
}

function makeEvent(
  overrides: Partial<BattleEventView> & { readonly id: string; readonly kind: BattleEventKind },
): BattleEventView {
  return {
    id: overrides.id,
    kind: overrides.kind,
    sourceId: overrides.sourceId !== undefined ? overrides.sourceId : 'ally_1',
    targetId: overrides.targetId !== undefined ? overrides.targetId : 'foe_1',
    value: overrides.value !== undefined ? overrides.value : 32,
    effectiveness: overrides.effectiveness !== undefined ? overrides.effectiveness : 'neutral',
    label: overrides.label !== undefined ? overrides.label : '',
  };
}

function parseColorAlpha(style: string): number {
  const m = style.match(/rgba\(\s*[\d.]+\s*,\s*[\d.]+\s*,\s*[\d.]+\s*,\s*([\d.]+)\s*\)/i);
  return m?.[1] !== undefined ? Number(m[1]) : 1;
}

function isWarmIvory(style: string): boolean {
  const s = style.trim().toLowerCase().replace(/\s+/g, '');
  if (s === '#fff6df') return true;
  const rgb = s.match(/^rgba?\((\d+),(\d+),(\d+)/);
  if (rgb?.[1] !== undefined && rgb[2] !== undefined && rgb[3] !== undefined) {
    return Number(rgb[1]) === 255 && Number(rgb[2]) === 246 && Number(rgb[3]) === 223;
  }
  return false;
}

function isPureWhite(style: string): boolean {
  const s = style.trim().toLowerCase().replace(/\s+/g, '');
  if (s === '#ffffff' || s === '#fff' || s === 'white') return true;
  const rgb = s.match(/^rgba?\((\d+),(\d+),(\d+)/);
  if (rgb?.[1] !== undefined && rgb[2] !== undefined && rgb[3] !== undefined) {
    return Number(rgb[1]) === 255 && Number(rgb[2]) === 255 && Number(rgb[3]) === 255;
  }
  return false;
}

function measureRealisticTextWidth(text: string, fontSize: number): number {
  let units = 0;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code === 0x20) {
      units += 0.3;
    } else if (code > 0x2e7f) {
      units += 1.0;
    } else if (code >= 0x25a0 && code <= 0x25ff) {
      units += 0.95;
    } else {
      units += 0.62;
    }
  }
  return units * fontSize;
}

function createRecorder(): Recorder {
  let fillStyle: string = PALETTE.inkDeep;
  let strokeStyle: string = PALETTE.inkDeep;
  let globalAlpha = 1;
  let lineWidth = 1;
  let shadowBlur = 0;
  let font = '700 16px sans-serif';
  let mat = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };
  const stack: Array<{
    fillStyle: string;
    strokeStyle: string;
    globalAlpha: number;
    lineWidth: number;
    font: string;
    mat: typeof mat;
  }> = [];
  let depth = 0;
  let curVertices: Point2D[] = [];
  let pendingPillBounds: { minX: number; maxX: number; minY: number; maxY: number } | null = null;
  const paints: PaintOp[] = [];
  const fills: PaintOp[] = [];
  const strokes: PaintOp[] = [];
  const pillBoxes: CalloutPillBox[] = [];
  const nonFiniteCalls: string[] = [];
  const shadowBlurWrites: number[] = [];

  const pt = (x: number, y: number): Point2D => ({
    x: mat.a * x + mat.c * y + mat.e,
    y: mat.b * x + mat.d * y + mat.f,
  });

  const checkFinite = (label: string, vals: readonly number[]): void => {
    for (let i = 0; i < vals.length; i += 1) {
      if (!Number.isFinite(vals[i])) {
        nonFiniteCalls.push(`${label}[${i}]=${String(vals[i])}`);
      }
    }
  };

  const pushOp = (op: PaintOp['op'], style: string, rect?: PaintOp['rect']): void => {
    const rec: PaintOp = {
      op,
      style,
      globalAlpha,
      effectiveAlpha: globalAlpha * parseColorAlpha(style),
      lineWidth,
      vertices: op === 'fillRect' || op === 'strokeRect' ? [] : curVertices.slice(),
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
      checkFinite('globalAlpha', [v]);
      globalAlpha = v;
    },
    get lineWidth() {
      return lineWidth;
    },
    set lineWidth(v: number) {
      checkFinite('lineWidth', [v]);
      lineWidth = v;
    },
    get shadowBlur() {
      return shadowBlur;
    },
    set shadowBlur(v: number) {
      checkFinite('shadowBlur', [v]);
      shadowBlur = v;
      if (v > 0) shadowBlurWrites.push(v);
    },
    get font() {
      return font;
    },
    set font(v: string) {
      font = String(v);
    },
    lineCap: 'butt',
    lineJoin: 'miter',
    miterLimit: 10,
    textAlign: 'center',
    textBaseline: 'middle',
    save() {
      depth += 1;
      stack.push({ fillStyle, strokeStyle, globalAlpha, lineWidth, font, mat: { ...mat } });
    },
    restore() {
      depth -= 1;
      const top = stack.pop();
      if (top) {
        fillStyle = top.fillStyle;
        strokeStyle = top.strokeStyle;
        globalAlpha = top.globalAlpha;
        lineWidth = top.lineWidth;
        font = top.font;
        mat = top.mat;
      }
      if (depth === 0) {
        pendingPillBounds = null;
      }
    },
    translate(x: number, y: number) {
      checkFinite('translate', [x, y]);
      mat = {
        ...mat,
        e: mat.a * x + mat.c * y + mat.e,
        f: mat.b * x + mat.d * y + mat.f,
      };
    },
    scale(sx: number, sy: number) {
      checkFinite('scale', [sx, sy]);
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
      checkFinite('rotate', [rad]);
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
      curVertices = [];
    },
    closePath() {},
    setLineDash() {},
    rect(x: number, y: number, w: number, h: number) {
      checkFinite('rect', [x, y, w, h]);
    },
    clip() {},
    moveTo(x: number, y: number) {
      checkFinite('moveTo', [x, y]);
      curVertices.push(pt(x, y));
    },
    lineTo(x: number, y: number) {
      checkFinite('lineTo', [x, y]);
      curVertices.push(pt(x, y));
    },
    quadraticCurveTo(cpx: number, cpy: number, x: number, y: number) {
      checkFinite('quadraticCurveTo', [cpx, cpy, x, y]);
      curVertices.push(pt(x, y));
    },
    bezierCurveTo(cp1x: number, cp1y: number, cp2x: number, cp2y: number, x: number, y: number) {
      checkFinite('bezierCurveTo', [cp1x, cp1y, cp2x, cp2y, x, y]);
      curVertices.push(pt(x, y));
    },
    arc(x: number, y: number, r: number, sa: number, ea: number) {
      checkFinite('arc', [x, y, r, sa, ea]);
    },
    ellipse(x: number, y: number, rx: number, ry: number, rot: number, sa: number, ea: number) {
      checkFinite('ellipse', [x, y, rx, ry, rot, sa, ea]);
    },
    fill() {
      pushOp('fill', fillStyle);
      if (curVertices.length === 8) {
        let minX = Number.POSITIVE_INFINITY;
        let maxX = Number.NEGATIVE_INFINITY;
        let minY = Number.POSITIVE_INFINITY;
        let maxY = Number.NEGATIVE_INFINITY;
        for (const v of curVertices) {
          if (v.x < minX) minX = v.x;
          if (v.x > maxX) maxX = v.x;
          if (v.y < minY) minY = v.y;
          if (v.y > maxY) maxY = v.y;
        }
        pendingPillBounds = { minX, maxX, minY, maxY };
      }
    },
    stroke() {
      pushOp('stroke', strokeStyle);
      if (curVertices.length === 8 && pendingPillBounds !== null) {
        const sx = Math.hypot(mat.a, mat.b);
        const sy = Math.hypot(mat.c, mat.d);
        const padX = lineWidth * 0.5 * sx;
        const padY = lineWidth * 0.5 * sy;
        pendingPillBounds = {
          minX: pendingPillBounds.minX - padX,
          maxX: pendingPillBounds.maxX + padX,
          minY: pendingPillBounds.minY - padY,
          maxY: pendingPillBounds.maxY + padY,
        };
      }
    },
    fillRect(x: number, y: number, w: number, h: number) {
      checkFinite('fillRect', [x, y, w, h]);
      const p0 = pt(x, y);
      const p1 = pt(x + w, y + h);
      const rect = {
        x: Math.min(p0.x, p1.x),
        y: Math.min(p0.y, p1.y),
        w: Math.abs(p1.x - p0.x),
        h: Math.abs(p1.y - p0.y),
      };
      pushOp('fillRect', fillStyle, rect);
      if (pendingPillBounds === null && rect.h > 4) {
        pendingPillBounds = {
          minX: rect.x,
          maxX: rect.x + rect.w,
          minY: rect.y,
          maxY: rect.y + rect.h,
        };
      }
    },
    strokeRect(x: number, y: number, w: number, h: number) {
      checkFinite('strokeRect', [x, y, w, h]);
      const p0 = pt(x, y);
      const p1 = pt(x + w, y + h);
      const rect = {
        x: Math.min(p0.x, p1.x),
        y: Math.min(p0.y, p1.y),
        w: Math.abs(p1.x - p0.x),
        h: Math.abs(p1.y - p0.y),
      };
      pushOp('strokeRect', strokeStyle, rect);
    },
    createRadialGradient() {
      return { addColorStop() {} };
    },
    createLinearGradient() {
      return { addColorStop() {} };
    },
    measureText(text: string) {
      const m = /(\d+(?:\.\d+)?)px/.exec(font);
      const fs = m?.[1] !== undefined ? Number.parseFloat(m[1]) : 16;
      return { width: measureRealisticTextWidth(text, fs) };
    },
    strokeText(_text: string, x: number, y: number) {
      checkFinite('strokeText', [x, y]);
    },
    fillText(text: string, x: number, y: number) {
      checkFinite('fillText', [x, y]);
      if (pendingPillBounds !== null) {
        pillBoxes.push({ text, ...pendingPillBounds });
        pendingPillBounds = null;
      }
    },
  } as unknown as CanvasRenderingContext2D;

  return {
    ctx,
    paints,
    fills,
    strokes,
    pillBoxes,
    nonFiniteCalls,
    shadowBlurWrites,
    saveDepth: () => depth,
  };
}

function assertCleanCanvas(rec: Recorder, label: string): void {
  expect(rec.nonFiniteCalls, `${label}: zero non-finite Canvas2D args`).toEqual([]);
  expect(rec.saveDepth(), `${label}: balanced save/restore`).toBe(0);
  expect(rec.shadowBlurWrites, `${label}: zero shadowBlur`).toEqual([]);
  for (const p of rec.paints) {
    expect(isPureWhite(p.style), `${label}: zero #FFFFFF (${p.style})`).toBe(false);
  }
}

function rectsOverlap(
  a: { readonly minX: number; readonly maxX: number; readonly minY: number; readonly maxY: number },
  b: { readonly minX: number; readonly maxX: number; readonly minY: number; readonly maxY: number },
  eps = 0.05,
): boolean {
  return (
    a.maxX > b.minX + eps &&
    a.minX < b.maxX - eps &&
    a.maxY > b.minY + eps &&
    a.minY < b.maxY - eps
  );
}

describe('R17 Audit cd715b56 — VFX Fixes ([cd71-1], [cd71-3], [cd71-4])', () => {
  describe('[cd71-1][P1] Callout chamfered pill scrim + 1px rim collision, safe-padding clamp, and crown sizing', () => {
    it('clamps the full drawn chamfered pill scrim + outer rim stroke strictly inside VIEWPORT.safePadding across peak popScale (1.12x, 1.28x, 1.48x)', () => {
      const cases: ReadonlyArray<{
        readonly label: string;
        readonly event: BattleEventView;
        readonly ctx: VfxTriggerContext;
        readonly sampleAgeSec: number;
      }> = [
        {
          label: 'right-edge crit 1.48x',
          event: makeEvent({ id: 'cd71_edge_crit', kind: 'crit', value: 94, effectiveness: 'advantage' }),
          ctx: { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: { x: 1260, y: 200 }, element: 'fire' },
          sampleAgeSec: 0.055,
        },
        {
          label: 'right-edge shield_break 1.48x',
          event: makeEvent({ id: 'cd71_edge_brk', kind: 'shield_break', value: null, label: '破盾' }),
          ctx: { targetPos: { x: 1268, y: 200 } },
          sampleAgeSec: 0.055,
        },
        {
          label: 'right-edge bind_success 1.12x CJK',
          event: makeEvent({ id: 'cd71_edge_bind', kind: 'bind_success', value: 88 }),
          ctx: { targetPos: { x: 1260, y: 210 } },
          sampleAgeSec: 0.067,
        },
        {
          label: 'left-edge advantage 1.28x',
          event: makeEvent({ id: 'cd71_edge_adv', kind: 'hit', value: 42, effectiveness: 'advantage' }),
          ctx: { sourcePos: BATTLE_STAGE_SLOTS.foeFront, targetPos: { x: 20, y: 200 }, element: 'wood' },
          sampleAgeSec: 0.055,
        },
        {
          label: 'left-edge disadvantage 1.12x',
          event: makeEvent({ id: 'cd71_edge_dis', kind: 'hit', value: 12, effectiveness: 'disadvantage' }),
          ctx: { sourcePos: BATTLE_STAGE_SLOTS.foeFront, targetPos: { x: 20, y: 220 }, element: 'metal' },
          sampleAgeSec: 0.067,
        },
        {
          label: 'left-edge minor status tag',
          event: makeEvent({ id: 'cd71_edge_min', kind: 'weakness_add', value: 1, label: '鸣+1' }),
          ctx: { targetPos: { x: 12, y: 220 } },
          sampleAgeSec: 0.14,
        },
      ];

      for (const sc of cases) {
        const dir = new BattleVfxDirector({ calloutClarity: true, maxParticles: 0 });
        dir.trigger(sc.event, sc.ctx);
        // Push callout to extreme edge to directly verify drawCallout safe-padding clamp on pill + rim
        const internals = getInternals(dir);
        expect(internals.callouts.length).toBeGreaterThanOrEqual(1);
        const c = internals.callouts[0]!;
        c.x = sc.label.startsWith('left') ? 0 : VIEWPORT.width;
        c.y = 0;
        c.ageMs = sc.sampleAgeSec * 1000;

        const rec = createRecorder();
        dir.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
        assertCleanCanvas(rec, sc.label);
        expect(rec.pillBoxes.length, `${sc.label}: expected rendered pill box`).toBe(1);
        const box = rec.pillBoxes[0]!;
        expect(
          box.minX,
          `${sc.label}: outer pill+rim left (${box.minX.toFixed(2)}) must stay >= safePadding (${VIEWPORT.safePadding})`,
        ).toBeGreaterThanOrEqual(VIEWPORT.safePadding - 0.01);
        expect(
          box.maxX,
          `${sc.label}: outer pill+rim right (${box.maxX.toFixed(2)}) must stay <= ${VIEWPORT.width - VIEWPORT.safePadding}`,
        ).toBeLessThanOrEqual(VIEWPORT.width - VIEWPORT.safePadding + 0.01);
        expect(
          box.minY,
          `${sc.label}: outer pill+rim top (${box.minY.toFixed(2)}) must stay >= safePadding (${VIEWPORT.safePadding})`,
        ).toBeGreaterThanOrEqual(VIEWPORT.safePadding - 0.01);
        expect(
          box.maxY,
          `${sc.label}: outer pill+rim bottom (${box.maxY.toFixed(2)}) must stay <= ${VIEWPORT.height - VIEWPORT.safePadding}`,
        ).toBeLessThanOrEqual(VIEWPORT.height - VIEWPORT.safePadding + 0.01);
      }
    });

    it('prevents actual chamfered pill scrim + rim overlaps across simultaneous CJK, chevron, 1.12x, and 1.48x callouts and clears Phase-3 actor crowns & HUD rects', () => {
      // 1. Two wide right-edge CJK/chevron callouts at foeBackSlots[1] (1156, 334):
      //    bind_success ('结契成功 · 入谱', popScale=1.12) + crit ('94 暴击 克▲', popScale=1.48) + shield_break ('破盾', popScale=1.48)
      const pairDir = new BattleVfxDirector({ calloutClarity: false, maxParticles: 0 });
      pairDir.trigger(
        makeEvent({ id: 'cd71_ov_1', kind: 'crit', targetId: 'foe_b1', value: 94, effectiveness: 'advantage' }),
        { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: BATTLE_STAGE_SLOTS.foeBackSlots[1], element: 'fire' },
      );
      pairDir.trigger(
        makeEvent({ id: 'cd71_ov_2', kind: 'bind_success', targetId: 'foe_b2', value: 88 }),
        { targetPos: BATTLE_STAGE_SLOTS.foeBackSlots[1] },
      );
      pairDir.trigger(
        makeEvent({ id: 'cd71_ov_3', kind: 'shield_break', targetId: 'foe_b3', value: null, label: '破盾' }),
        { targetPos: BATTLE_STAGE_SLOTS.foeBackSlots[1] },
      );
      pairDir.trigger(
        makeEvent({ id: 'cd71_ov_4', kind: 'hit', targetId: 'foe_b4', value: 17, effectiveness: 'advantage' }),
        { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: BATTLE_STAGE_SLOTS.foeBackSlots[0], element: 'wood' },
      );

      for (const sampleMs of [0, 55, 67, 140, 280]) {
        const internals = getInternals(pairDir);
        for (const c of internals.callouts) {
          c.ageMs = sampleMs;
        }
        const rec = createRecorder();
        pairDir.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
        assertCleanCanvas(rec, `pair overlap t=${sampleMs}ms`);
        expect(rec.pillBoxes.length).toBe(4);
        for (let i = 0; i < rec.pillBoxes.length; i += 1) {
          const a = rec.pillBoxes[i]!;
          expect(a.minX, `t=${sampleMs}ms "${a.text}" minX >= safePadding`).toBeGreaterThanOrEqual(
            VIEWPORT.safePadding - 0.01,
          );
          expect(a.maxX, `t=${sampleMs}ms "${a.text}" maxX <= right safe edge`).toBeLessThanOrEqual(
            VIEWPORT.width - VIEWPORT.safePadding + 0.01,
          );
          for (let j = i + 1; j < rec.pillBoxes.length; j += 1) {
            const b = rec.pillBoxes[j]!;
            expect(
              rectsOverlap(a, b),
              `t=${sampleMs}ms pill "${a.text}" [${a.minX.toFixed(1)}..${a.maxX.toFixed(1)}, ${a.minY.toFixed(1)}..${a.maxY.toFixed(1)}] overlapped "${b.text}" [${b.minX.toFixed(1)}..${b.maxX.toFixed(1)}, ${b.minY.toFixed(1)}..${b.maxY.toFixed(1)}]`,
            ).toBe(false);
          }
        }
      }

      // 2. Crowded Phase-3 foe burst forcing sweep lanes around foeBack [J]/[K] pills and creature crowns:
      //    ACTUAL drawn chamfered pill scrim + rim boxes must NOT bleed into core creature crowns or [J]/[K] pills!
      const crowdedDir = new BattleVfxDirector({ calloutClarity: false, reducedStimulus: true, maxParticles: 0 });
      crowdedDir.setBossHudActive(true);
      for (let i = 0; i < 10; i += 1) {
        crowdedDir.trigger(
          makeEvent({
            id: `cd71_crowd_${i}`,
            kind: i % 3 === 0 ? 'bind_success' : i % 3 === 1 ? 'shield_break' : 'hit',
            targetId: `foe_c_${i}`,
            value: i % 3 === 1 ? null : 24 + i * 5,
            effectiveness: i % 2 === 0 ? 'advantage' : 'neutral',
          }),
          {
            sourcePos: BATTLE_STAGE_SLOTS.allyFront,
            targetPos: i < 4 ? BATTLE_STAGE_SLOTS.foeFront : BATTLE_STAGE_SLOTS.foeBackSlots[i % 2]!,
            element: ALL_ELEMENTS[i % ALL_ELEMENTS.length],
          },
        );
      }

      const protectedRects = [
        { name: 'foeFront crown', minX: 728, maxX: 832, minY: 258, maxY: 368 },
        { name: 'foeBack[0] crown', minX: 924, maxX: 1008, minY: 268, maxY: 374 },
        { name: 'foeBack[1] crown', minX: 1114, maxX: 1198, minY: 268, maxY: 374 },
        { name: 'foeBack[0] [J]/[K] pill', minX: 892, maxX: 1040, minY: 256, maxY: 288 },
        { name: 'foeBack[1] [J]/[K] pill', minX: 1082, maxX: 1230, minY: 256, maxY: 288 },
      ] as const;

      const crowdInternals = getInternals(crowdedDir);
      for (const c of crowdInternals.callouts) {
        c.ageMs = 140;
      }
      const crowdRec = createRecorder();
      crowdedDir.draw(crowdRec.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
      assertCleanCanvas(crowdRec, 'crowded Phase-3 pill crown clearance');
      expect(crowdRec.pillBoxes.length).toBeGreaterThanOrEqual(8);
      for (const box of crowdRec.pillBoxes) {
        for (const rect of protectedRects) {
          expect(
            rectsOverlap(box, rect),
            `Phase-3 pill "${box.text}" [${box.minX.toFixed(1)}..${box.maxX.toFixed(1)}, ${box.minY.toFixed(1)}..${box.maxY.toFixed(1)}] bled into ${rect.name}`,
          ).toBe(false);
        }
      }

      // 3. Mid-stage all-CJK 1.12x callouts & 1.48x shield_break (away from viewport edges) with standard measureText units:
      //    drawn chamfered pill scrim + rim boxes must never overlap even at peak 1.12x (t=67ms) & 1.48x (t=55ms) pop
      const midDir = new BattleVfxDirector({ calloutClarity: false, maxParticles: 0 });
      midDir.trigger(
        makeEvent({ id: 'cd71_mid_1', kind: 'bind_success', targetId: 'foe_m1', value: 85 }),
        { targetPos: BATTLE_STAGE_SLOTS.foeFront },
      );
      midDir.trigger(
        makeEvent({ id: 'cd71_mid_2', kind: 'bind_fail_rage', targetId: 'foe_m2', value: 35 }),
        { targetPos: BATTLE_STAGE_SLOTS.foeFront },
      );
      midDir.trigger(
        makeEvent({ id: 'cd71_mid_3', kind: 'shield_break', targetId: 'foe_m3', value: null, label: '破盾' }),
        { targetPos: BATTLE_STAGE_SLOTS.foeFront },
      );
      midDir.trigger(
        makeEvent({ id: 'cd71_mid_4', kind: 'hit', targetId: 'foe_m4', value: null, label: '绝杀暴击' }),
        { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: BATTLE_STAGE_SLOTS.foeFront },
      );
      for (const sampleMs of [55, 67, 140]) {
        const midInt = getInternals(midDir);
        for (const c of midInt.callouts) {
          c.ageMs = sampleMs;
        }
        const midRec = createRecorder();
        midDir.draw(midRec.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
        assertCleanCanvas(midRec, `mid-stage CJK pill overlap t=${sampleMs}ms`);
        expect(midRec.pillBoxes.length).toBe(4);
        for (let i = 0; i < midRec.pillBoxes.length; i += 1) {
          const a = midRec.pillBoxes[i]!;
          for (let j = i + 1; j < midRec.pillBoxes.length; j += 1) {
            const b = midRec.pillBoxes[j]!;
            expect(
              rectsOverlap(a, b),
              `mid-stage t=${sampleMs}ms "${a.text}" overlapped "${b.text}"`,
            ).toBe(false);
          }
        }
      }
    });
  });

  describe('[cd71-3][P1] Flash-rate governor on triggerLevelUp & triggerBindSuccess + zero #FFF6DF under suppressCoreFlare', () => {
    it('enforces <=3Hz flash-rate governor on triggerLevelUp (both incoming throttle and outgoing clock recording) and suppresses ivory on level_up rings & motes', () => {
      // 1. Beat-0 crit at t=0 -> triggerLevelUp at t=200ms (inside (30ms, 334ms) refractory window)
      const dirA = new BattleVfxDirector({ maxParticles: 80 });
      dirA.trigger(
        makeEvent({ id: 'cd71_lu_pre_crit', kind: 'crit', targetId: 'foe_1', value: 76 }),
        { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: BATTLE_STAGE_SLOTS.foeFront, element: 'fire' },
      );
      dirA.update(0.2);
      const intA = getInternals(dirA);
      intA.stageEffects.length = 0;
      for (const p of intA.particles) p.active = false;
      intA.activeParticleCount = 0;

      dirA.triggerLevelUp(4, BATTLE_STAGE_SLOTS.allyFront);
      const luEffectA = intA.stageEffects.find((fx) => fx.kind === 'level_up');
      expect(luEffectA, 'level_up effect spawned').toBeDefined();
      expect(
        luEffectA!.suppressCoreFlare,
        'triggerLevelUp inside (30ms, 334ms) refractory window must stamp suppressCoreFlare=true',
      ).toBe(true);

      const luMotesA = intA.particles.filter((p) => p.active);
      expect(luMotesA.length).toBe(14);
      for (const m of luMotesA) {
        expect(m.suppressCoreFlare, 'throttled level_up mote must set suppressCoreFlare=true').toBe(true);
        expect(isWarmIvory(m.color), 'throttled level_up mote must not use #FFF6DF').toBe(false);
        expect(m.alpha, 'throttled level_up mote alpha <= 0.65').toBeLessThanOrEqual(0.65);
      }

      luEffectA!.ageMs = luEffectA!.durationMs * 0.35;
      const recA = createRecorder();
      dirA.draw(recA.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      assertCleanCanvas(recA, 'throttled triggerLevelUp world draw');
      expect(recA.paints.length).toBeGreaterThan(0);
      expect(
        recA.paints.filter((p) => isWarmIvory(p.style)),
        'throttled triggerLevelUp rings & motes must emit strictly 0 #FFF6DF paints',
      ).toEqual([]);

      // 2. Fresh triggerLevelUp(4) at t=0 records global flash clock -> blocks rapid triggerLevelUp(5) AND crit at t=200ms, allows >=334ms
      const dirB = new BattleVfxDirector({ maxParticles: 80 });
      dirB.triggerLevelUp(4, BATTLE_STAGE_SLOTS.allyFront);
      const intB = getInternals(dirB);
      expect(intB.stageEffects.find((fx) => fx.kind === 'level_up')?.suppressCoreFlare).toBe(false);
      expect(dirB.wouldExceedFlashRateAt(0), 'same-beat 0ms pairing allowed').toBe(false);
      expect(dirB.wouldExceedFlashRateAt(200), '200ms after triggerLevelUp must exceed flash rate').toBe(true);
      expect(dirB.wouldExceedFlashRateAt(350), '>=334ms after triggerLevelUp allowed').toBe(false);

      dirB.update(0.2);
      // Clear Lv.4 particles to isolate Lv.5 spawn
      for (const p of intB.particles) p.active = false;
      intB.activeParticleCount = 0;

      dirB.triggerLevelUp(5, BATTLE_STAGE_SLOTS.allyFront);
      const lv5 = intB.stageEffects.find((fx) => fx.kind === 'level_up')!;
      expect(lv5.suppressCoreFlare, 'rapid back-to-back triggerLevelUp at +200ms must suppress core flare').toBe(true);
      expect(intB.particles.filter((p) => p.active && isWarmIvory(p.color))).toHaveLength(0);

      // Subsequent crit at t=200ms is also blocked by Lv.4's recorded flash clock
      dirB.trigger(
        makeEvent({ id: 'cd71_lu_post_crit', kind: 'crit', targetId: 'foe_1', value: 64 }),
        { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: BATTLE_STAGE_SLOTS.foeFront, element: 'metal' },
      );
      expect(intB.stageEffects.some((fx) => fx.kind === 'impact_flash')).toBe(false);

      // Advance +350ms past Lv.4 (>=334ms total): fresh triggerLevelUp(6) restores full flare
      dirB.update(0.2); // t=400ms
      dirB.triggerLevelUp(6, BATTLE_STAGE_SLOTS.allyFront);
      expect(intB.stageEffects.find((fx) => fx.kind === 'level_up')?.suppressCoreFlare).toBe(false);

      // 3. Delayed triggerLevelUp(4, ..., 200) blocks conflicting t=0ms flash and commits clock upon crossing onset
      const dirC = new BattleVfxDirector({ maxParticles: 0 });
      dirC.triggerLevelUp(4, BATTLE_STAGE_SLOTS.allyFront, '气血+3', 200);
      expect(dirC.wouldExceedFlashRateAt(0), '0ms conflicts with delayed level_up at 200ms').toBe(true);
      expect(dirC.wouldExceedFlashRateAt(200), '200ms same-beat with delayed level_up allowed').toBe(false);
      dirC.update(0.22); // crosses 200ms onset
      expect(dirC.wouldExceedFlashRateAt(150), '150ms after delayed level_up onset must be blocked').toBe(true);
      expect(dirC.wouldExceedFlashRateAt(340), '>=334ms after delayed level_up onset allowed').toBe(false);

      // 4. reducedStimulus: triggerLevelUp sets suppressCoreFlare=true and does NOT advance global flash clock
      const dirRs = new BattleVfxDirector({ reducedMotion: false, reducedStimulus: true, maxParticles: 80 });
      dirRs.triggerLevelUp(4, BATTLE_STAGE_SLOTS.allyFront);
      const intRs = getInternals(dirRs);
      expect(intRs.stageEffects.find((fx) => fx.kind === 'level_up')?.suppressCoreFlare).toBe(true);
      expect(intRs.lastShownGlobalFlashClockMs).toBe(Number.NEGATIVE_INFINITY);
    });

    it('enforces <=3Hz flash-rate governor on triggerBindSuccess (both incoming throttle and outgoing clock recording)', () => {
      // 1. Beat-0 crit at t=0 -> bind_success at t=200ms (inside (30ms, 334ms) refractory window)
      const dirA = new BattleVfxDirector({ maxParticles: 80 });
      dirA.trigger(
        makeEvent({ id: 'cd71_bs_pre_crit', kind: 'crit', targetId: 'foe_1', value: 72 }),
        { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: BATTLE_STAGE_SLOTS.foeFront, element: 'water' },
      );
      dirA.update(0.2);
      const intA = getInternals(dirA);
      intA.stageEffects.length = 0;
      for (const p of intA.particles) p.active = false;
      intA.activeParticleCount = 0;

      dirA.trigger(
        makeEvent({ id: 'cd71_bs_throttled', kind: 'bind_success', targetId: 'foe_1', value: 85 }),
        { targetPos: BATTLE_STAGE_SLOTS.foeFront },
      );
      const bsEffectA = intA.stageEffects.find((fx) => fx.kind === 'bind_success');
      expect(bsEffectA).toBeDefined();
      expect(
        bsEffectA!.suppressCoreFlare,
        'bind_success inside (30ms, 334ms) refractory window must stamp suppressCoreFlare=true',
      ).toBe(true);
      const bsParticles = intA.particles.filter((p) => p.active);
      expect(bsParticles.length).toBe(28);
      for (const p of bsParticles) {
        expect(p.suppressCoreFlare, 'throttled bind_success particle must set suppressCoreFlare=true').toBe(true);
        expect(p.alpha, 'throttled bind_success particle alpha <= 0.65').toBeLessThanOrEqual(0.65);
      }

      bsEffectA!.ageMs = bsEffectA!.durationMs * 0.15;
      const recA = createRecorder();
      dirA.draw(recA.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      assertCleanCanvas(recA, 'throttled bind_success world draw');
      expect(recA.paints.length).toBeGreaterThan(0);
      expect(
        recA.paints.filter((p) => isWarmIvory(p.style)),
        'throttled bind_success must emit strictly 0 #FFF6DF paints',
      ).toEqual([]);

      // 2. Fresh bind_success at t=0 records global flash clock -> blocks rapid bind_success & crit at +200ms
      const dirB = new BattleVfxDirector({ maxParticles: 0 });
      dirB.trigger(
        makeEvent({ id: 'cd71_bs_first', kind: 'bind_success', targetId: 'foe_1', value: 85 }),
        { targetPos: BATTLE_STAGE_SLOTS.foeFront },
      );
      const intB = getInternals(dirB);
      expect(intB.stageEffects.find((fx) => fx.kind === 'bind_success')?.suppressCoreFlare).toBe(false);
      expect(dirB.wouldExceedFlashRateAt(0)).toBe(false);
      expect(dirB.wouldExceedFlashRateAt(200), '200ms after bind_success must exceed flash rate').toBe(true);
      expect(dirB.wouldExceedFlashRateAt(350)).toBe(false);

      dirB.update(0.2);
      dirB.trigger(
        makeEvent({ id: 'cd71_bs_second', kind: 'bind_success', targetId: 'foe_2', value: 85 }),
        { targetPos: BATTLE_STAGE_SLOTS.foeBackSlots[0] },
      );
      const secondBs = intB.stageEffects.find((fx) => fx.kind === 'bind_success' && fx.targetId === 'foe_2')!;
      expect(secondBs.suppressCoreFlare, 'rapid second bind_success at +200ms must suppress core flare').toBe(true);

      // 3. Normal 440ms delayed bind_success after t=0ms Beat-0 hit stays unsuppressed (440 >= 334ms)
      const dirNormal = new BattleVfxDirector({ maxParticles: 0 });
      dirNormal.trigger(
        makeEvent({ id: 'cd71_bs_hit0', kind: 'crit', targetId: 'foe_1', value: 60 }),
        { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: BATTLE_STAGE_SLOTS.foeFront, element: 'wood' },
      );
      dirNormal.trigger(
        makeEvent({ id: 'cd71_bs_440', kind: 'bind_success', targetId: 'foe_1', value: 90 }),
        { targetPos: BATTLE_STAGE_SLOTS.foeFront, delayMs: 440 },
      );
      const normalBs = getInternals(dirNormal).stageEffects.find((fx) => fx.kind === 'bind_success')!;
      expect(normalBs.suppressCoreFlare, 'normal 440ms delayed bind_success (>=334ms) stays unsuppressed').toBe(false);

      // 4. reducedStimulus: bind_success sets suppressCoreFlare=true, emits 0 #FFF6DF, and does not advance global flash clock
      const dirRs = new BattleVfxDirector({ reducedMotion: false, reducedStimulus: true, maxParticles: 0 });
      dirRs.trigger(
        makeEvent({ id: 'cd71_bs_rs', kind: 'bind_success', targetId: 'foe_1', value: 85 }),
        { targetPos: BATTLE_STAGE_SLOTS.foeFront },
      );
      const intRs = getInternals(dirRs);
      expect(intRs.stageEffects.find((fx) => fx.kind === 'bind_success')?.suppressCoreFlare).toBe(true);
      expect(intRs.lastShownGlobalFlashClockMs).toBe(Number.NEGATIVE_INFINITY);
      const recRs = createRecorder();
      dirRs.draw(recRs.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      assertCleanCanvas(recRs, 'reducedStimulus bind_success');
      expect(recRs.paints.filter((p) => isWarmIvory(p.style))).toEqual([]);
    });

    it('strictly eliminates all #FFF6DF paints in drawFrostRing and drawCritImpactOverlay when effect.suppressCoreFlare === true while keeping non-ivory geometry intact', () => {
      // 1. drawFrostRing with suppressCoreFlare === true (Beat 0 crit -> +200ms Beat 1 shield_break)
      const frostDir = new BattleVfxDirector({ maxParticles: 0 });
      frostDir.trigger(
        makeEvent({ id: 'cd71_fr_b0', kind: 'crit', targetId: 'foe_1', value: 78 }),
        { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: BATTLE_STAGE_SLOTS.foeFront, element: 'fire' },
      );
      frostDir.update(0.2);
      frostDir.trigger(
        makeEvent({ id: 'cd71_fr_b1', kind: 'shield_break', targetId: 'foe_2', value: null, label: '破盾' }),
        { targetPos: BATTLE_STAGE_SLOTS.foeBackSlots[0] },
      );
      const frostInt = getInternals(frostDir);
      const frostFx = frostInt.stageEffects.find((fx) => fx.kind === 'frost_ring')!;
      expect(frostFx).toBeDefined();
      expect(frostFx.suppressCoreFlare).toBe(true);
      frostInt.stageEffects = [frostFx];

      for (const frac of [0.05, 0.25, 0.55]) {
        frostFx.ageMs = frostFx.durationMs * frac;
        const rec = createRecorder();
        frostDir.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
        assertCleanCanvas(rec, `suppressed frost_ring t=${frac}`);
        expect(rec.strokes.length, `suppressed frost_ring t=${frac} still renders rings, bolts & hex segments`).toBeGreaterThanOrEqual(14);
        expect(
          rec.paints.filter((p) => isWarmIvory(p.style)),
          `suppressed frost_ring t=${frac} must emit strictly 0 #FFF6DF paints`,
        ).toEqual([]);
      }

      // Non-hollow control: unsuppressed full-mode frost_ring DOES emit #FFF6DF
      const ctrlFrostDir = new BattleVfxDirector({ maxParticles: 0 });
      ctrlFrostDir.trigger(
        makeEvent({ id: 'cd71_fr_ctrl', kind: 'shield_break', targetId: 'foe_1', value: null }),
        { targetPos: BATTLE_STAGE_SLOTS.foeFront },
      );
      const ctrlFrostInt = getInternals(ctrlFrostDir);
      ctrlFrostInt.stageEffects = ctrlFrostInt.stageEffects.filter((fx) => fx.kind === 'frost_ring');
      ctrlFrostInt.stageEffects[0]!.ageMs = 40;
      const ctrlFrostRec = createRecorder();
      ctrlFrostDir.draw(ctrlFrostRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      expect(
        ctrlFrostRec.paints.filter((p) => isWarmIvory(p.style)).length,
        'unsuppressed control frost_ring must emit #FFF6DF highlights',
      ).toBeGreaterThan(0);

      // 2. drawCritImpactOverlay with suppressCoreFlare === true (untyped crit isolates overlay + slash)
      const critDir = new BattleVfxDirector({ maxParticles: 0 });
      critDir.trigger(
        makeEvent({ id: 'cd71_cr_b0', kind: 'crit', targetId: 'foe_1', value: 80 }),
        { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: BATTLE_STAGE_SLOTS.foeFront },
      );
      critDir.update(0.2);
      critDir.trigger(
        makeEvent({ id: 'cd71_cr_b1', kind: 'crit', targetId: 'foe_2', value: 86 }),
        { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: BATTLE_STAGE_SLOTS.foeBackSlots[0] },
      );
      const critInt = getInternals(critDir);
      const critFx = critInt.stageEffects.find((fx) => fx.kind === 'strike_arc' && fx.targetId === 'foe_2')!;
      expect(critFx).toBeDefined();
      expect(critFx.suppressCoreFlare).toBe(true);
      critInt.stageEffects = [critFx];

      for (const frac of [0.05, 0.25, 0.55]) {
        critFx.ageMs = critFx.durationMs * frac;
        const rec = createRecorder();
        critDir.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
        assertCleanCanvas(rec, `suppressed crit overlay t=${frac}`);
        expect(rec.strokes.length, `suppressed crit overlay t=${frac} still renders rings + amber starburst outline`).toBeGreaterThanOrEqual(4);
        expect(
          rec.paints.filter((p) => isWarmIvory(p.style)),
          `suppressed crit overlay t=${frac} must emit strictly 0 #FFF6DF paints`,
        ).toEqual([]);
      }

      // Non-hollow control: unsuppressed full-mode crit overlay DOES emit #FFF6DF
      const ctrlCritDir = new BattleVfxDirector({ maxParticles: 0 });
      ctrlCritDir.trigger(
        makeEvent({ id: 'cd71_cr_ctrl', kind: 'crit', targetId: 'foe_1', value: 80 }),
        { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: BATTLE_STAGE_SLOTS.foeFront },
      );
      const ctrlCritInt = getInternals(ctrlCritDir);
      ctrlCritInt.stageEffects = ctrlCritInt.stageEffects.filter((fx) => fx.kind === 'strike_arc');
      ctrlCritInt.stageEffects[0]!.ageMs = 40;
      const ctrlCritRec = createRecorder();
      ctrlCritDir.draw(ctrlCritRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      expect(
        ctrlCritRec.paints.filter((p) => isWarmIvory(p.style)).length,
        'unsuppressed control crit overlay must emit #FFF6DF highlights',
      ).toBeGreaterThan(0);
    });
  });

  describe('[cd71-4][P2] External flash gating under reducedStimulus & clearPendingExternalFlashes()', () => {
    it('ignores recordExternalFlash and clears pendingExternalFlashClocksMs in update() under reducedStimulus without poisoning <3Hz clock or pruning queued hits', () => {
      // 1. recordExternalFlash under reducedStimulus: true (reducedMotion: false) is a strict no-op
      const rsDir = new BattleVfxDirector({ reducedMotion: false, reducedStimulus: true, maxParticles: 0 });
      const rsInt = getInternals(rsDir);

      rsDir.recordExternalFlash(0);
      rsDir.recordExternalFlash(180);
      expect(rsInt.pendingExternalFlashClocksMs, 'reducedStimulus must enqueue 0 pendingExternalFlashClocksMs').toEqual([]);
      expect(
        rsInt.lastShownGlobalFlashClockMs,
        'reducedStimulus recordExternalFlash(0) must not advance lastShownGlobalFlashClockMs',
      ).toBe(Number.NEGATIVE_INFINITY);
      expect(rsDir.wouldExceedFlashRateAt(200)).toBe(false);

      // Queued delayed Beat-1 crit must NOT be retroactively pruned by unrendered external flash in reducedStimulus
      rsDir.trigger(
        makeEvent({ id: 'cd71_rs_q_crit', kind: 'crit', targetId: 'foe_1', value: 52 }),
        { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: BATTLE_STAGE_SLOTS.foeFront, element: 'fire', delayMs: 200 },
      );
      expect(rsInt.stageEffects.some((fx) => fx.kind === 'impact_flash')).toBe(true);
      rsDir.recordExternalFlash(0);
      expect(
        rsInt.stageEffects.some((fx) => fx.kind === 'impact_flash'),
        'reducedStimulus recordExternalFlash(0) must not retroactively prune queued Beat-1 impact_flash',
      ).toBe(true);

      // 2. update() drops any pendingExternalFlashClocksMs under reducedStimulus without committing them
      const updateDir = new BattleVfxDirector({ reducedMotion: false, reducedStimulus: true, maxParticles: 0 });
      const updateInt = getInternals(updateDir);
      updateInt.pendingExternalFlashClocksMs.push(150);
      updateDir.update(0.2);
      expect(
        updateInt.pendingExternalFlashClocksMs,
        'update() under reducedStimulus must clear pendingExternalFlashClocksMs',
      ).toEqual([]);
      expect(
        updateInt.lastShownGlobalFlashClockMs,
        'update() under reducedStimulus must never commit pendingExternalFlashClocksMs into global flash clock',
      ).toBe(Number.NEGATIVE_INFINITY);
    });

    it('exposes clearPendingExternalFlashes() to cancel queued external flash clocks cleanly without disrupting active VFX', () => {
      const dir = new BattleVfxDirector({ maxParticles: 0 });
      const internals = getInternals(dir);

      // Non-flash active VFX (miss ghost + callout) should survive clearPendingExternalFlashes() untouched
      dir.trigger(
        makeEvent({ id: 'cd71_clr_keep', kind: 'miss', targetId: 'foe_1', value: null }),
        { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: BATTLE_STAGE_SLOTS.foeFront },
      );
      dir.recordExternalFlash(220);
      dir.recordExternalFlash(500);
      expect(internals.pendingExternalFlashClocksMs.length).toBe(2);
      expect(dir.wouldExceedFlashRateAt(300)).toBe(true);
      expect(dir.wouldExceedFlashRateAt(600)).toBe(true);

      const preEffects = dir.getActiveEffectCount();
      expect(preEffects).toBeGreaterThan(0);
      dir.clearPendingExternalFlashes();

      expect(internals.pendingExternalFlashClocksMs).toEqual([]);
      expect(dir.wouldExceedFlashRateAt(300), 'cleared pending external flashes must no longer block 300ms').toBe(false);
      expect(dir.wouldExceedFlashRateAt(600), 'cleared pending external flashes must no longer block 600ms').toBe(false);
      expect(dir.getActiveEffectCount(), 'clearPendingExternalFlashes must not wipe active stage effects/callouts').toBe(preEffects);

      // Advancing past cancelled 220ms and 500ms timestamps must never commit them into lastShownGlobalFlashClockMs
      dir.update(0.55);
      expect(internals.lastShownGlobalFlashClockMs).toBe(Number.NEGATIVE_INFINITY);
      dir.trigger(
        makeEvent({ id: 'cd71_clr_after', kind: 'crit', targetId: 'foe_1', value: 64 }),
        { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: BATTLE_STAGE_SLOTS.foeFront, element: 'fire' },
      );
      expect(internals.stageEffects.some((fx) => fx.kind === 'impact_flash')).toBe(true);
    });
  });

  it('maintains static engineering hygiene across src/render/vfx.ts (0 forbidden constructs)', () => {
    const src = fs.readFileSync(path.resolve(process.cwd(), 'src/render/vfx.ts'), 'utf8');
    const codeOnly = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
    expect(codeOnly).not.toMatch(/:\s*any\b/);
    expect(src).not.toContain('@ts-ignore');
    expect(src).not.toContain('eslint-disable');
    expect(codeOnly).not.toMatch(/#ffffff\b/i);
    expect(codeOnly).not.toContain('Math.random');
    expect(codeOnly).not.toContain('shadowBlur');
    expect(codeOnly).not.toMatch(/constructor\s*\([^)]*\b(?:private|protected|public|readonly)\s+\w+/);
  });
});
