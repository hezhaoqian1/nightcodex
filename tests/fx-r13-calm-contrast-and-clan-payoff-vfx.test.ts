import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { BATTLE_STAGE_SLOTS, VIEWPORT } from '../src/render/coords';
import { ELEMENT_COLORS, type ElementId } from '../src/render/palette';
import { BattleVfxDirector, type VfxTriggerContext } from '../src/render/vfx';
import type { BattleEventKind, BattleEventView } from '../src/ui/viewModel';

interface StrokeSegment {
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

interface PaintOpRecord {
  readonly op: 'fill' | 'stroke' | 'fillRect' | 'strokeRect';
  readonly style: string;
  readonly globalAlpha: number;
  readonly effectiveAlpha: number;
  readonly lineWidth: number;
  readonly segments: readonly StrokeSegment[];
  readonly arcs: readonly RecordedArc[];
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

interface AffineMatrix {
  readonly a: number;
  readonly b: number;
  readonly c: number;
  readonly d: number;
  readonly e: number;
  readonly f: number;
}

interface TestRecorder {
  readonly ctx: CanvasRenderingContext2D;
  readonly paints: PaintOpRecord[];
  readonly fills: PaintOpRecord[];
  readonly strokes: PaintOpRecord[];
  readonly shadowBlurViolations: number[];
  readonly nonFiniteCalls: string[];
  readonly saveDepth: () => number;
}

interface InternalStageEffect {
  kind: string;
  ageMs: number;
  durationMs: number;
  x: number;
  y: number;
  scale: number;
}

interface DirectorInternals {
  stageEffects: InternalStageEffect[];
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
    value: overrides.value !== undefined ? overrides.value : 20,
    effectiveness: overrides.effectiveness !== undefined ? overrides.effectiveness : 'neutral',
    label: overrides.label !== undefined ? overrides.label : '',
  };
}

function parseColorAlpha(style: string): number {
  const rgba = style.match(/rgba\(\s*[\d.]+\s*,\s*[\d.]+\s*,\s*[\d.]+\s*,\s*([\d.]+)\s*\)/i);
  if (rgba) {
    return Number(rgba[1]);
  }
  return 1;
}

function matchesHexRgb(style: string, hex: string): boolean {
  const clean = hex.trim().replace(/^#/, '');
  if (clean.length !== 6) return false;
  const hr = parseInt(clean.slice(0, 2), 16);
  const hg = parseInt(clean.slice(2, 4), 16);
  const hb = parseInt(clean.slice(4, 6), 16);
  const s = style.trim().toLowerCase();
  if (s === `#${clean.toLowerCase()}`) return true;
  const rgb = s.match(/rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/);
  if (!rgb) return false;
  return Number(rgb[1]) === hr && Number(rgb[2]) === hg && Number(rgb[3]) === hb;
}

function extractBalancedMethodBody(src: string, signature: string): string | null {
  const start = src.indexOf(signature);
  if (start < 0) return null;
  let i = start + signature.length;
  let parenDepth = 1;
  while (i < src.length && parenDepth > 0) {
    const ch = src[i];
    if (ch === '(') parenDepth += 1;
    else if (ch === ')') parenDepth -= 1;
    i += 1;
  }
  if (parenDepth !== 0) return null;
  // Skip optional return-type annotation (including object types) until body opening '{'
  let openBrace = -1;
  while (i < src.length) {
    if (src[i] === '{') {
      openBrace = i;
      break;
    }
    i += 1;
  }
  if (openBrace < 0) return null;
  let depth = 0;
  for (let j = openBrace; j < src.length; j += 1) {
    const ch = src[j];
    if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) {
        return src.slice(openBrace, j + 1);
      }
    }
  }
  return null;
}

function isForbiddenWhiteOrIvory(style: string): boolean {
  const s = style.trim().toLowerCase();
  if (s === '#ffffff' || s === '#fff' || s === '#fff6df') return true;
  const rgb = s.match(/rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/);
  if (rgb) {
    const r = Number(rgb[1]);
    const g = Number(rgb[2]);
    const b = Number(rgb[3]);
    if (r === 255 && g === 255 && b === 255) return true;
    if (r === 255 && g === 246 && b === 223) return true;
  }
  return false;
}

function createRecorder(): TestRecorder {
  let state: CanvasState = {
    fillStyle: '#000000',
    strokeStyle: '#000000',
    globalAlpha: 1,
    lineWidth: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
    shadowBlur: 0,
  };
  let mat: AffineMatrix = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };
  const stateStack: Array<{ state: CanvasState; mat: AffineMatrix }> = [];

  const paints: PaintOpRecord[] = [];
  const fills: PaintOpRecord[] = [];
  const strokes: PaintOpRecord[] = [];
  const shadowBlurViolations: number[] = [];
  const nonFiniteCalls: string[] = [];

  let pathSegments: StrokeSegment[] = [];
  let pathArcs: RecordedArc[] = [];
  let curX = 0;
  let curY = 0;
  let subStartX = 0;
  let subStartY = 0;
  let hasCur = false;

  const transformPt = (x: number, y: number): { x: number; y: number } => ({
    x: mat.a * x + mat.c * y + mat.e,
    y: mat.b * x + mat.d * y + mat.f,
  });

  const checkFinite = (label: string, vals: readonly number[]): void => {
    for (const v of vals) {
      if (!Number.isFinite(v)) {
        nonFiniteCalls.push(`${label}:${String(v)}`);
      }
    }
  };

  const recordPaint = (op: PaintOpRecord['op'], style: string): void => {
    const rec: PaintOpRecord = {
      op,
      style,
      globalAlpha: state.globalAlpha,
      effectiveAlpha: state.globalAlpha * parseColorAlpha(style),
      lineWidth: state.lineWidth,
      segments: pathSegments.slice(),
      arcs: pathArcs.slice(),
    };
    paints.push(rec);
    if (op === 'fill' || op === 'fillRect') {
      fills.push(rec);
    } else {
      strokes.push(rec);
    }
  };

  const ctx = {
    get fillStyle(): string {
      return state.fillStyle;
    },
    set fillStyle(v: string) {
      state.fillStyle = String(v);
    },
    get strokeStyle(): string {
      return state.strokeStyle;
    },
    set strokeStyle(v: string) {
      state.strokeStyle = String(v);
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
      if (v > 0) {
        shadowBlurViolations.push(v);
      }
    },
    save(): void {
      stateStack.push({ state: { ...state }, mat: { ...mat } });
    },
    restore(): void {
      const top = stateStack.pop();
      if (top) {
        state = top.state;
        mat = top.mat;
      }
    },
    translate(x: number, y: number): void {
      checkFinite('translate', [x, y]);
      mat = {
        ...mat,
        e: mat.a * x + mat.c * y + mat.e,
        f: mat.b * x + mat.d * y + mat.f,
      };
    },
    rotate(rad: number): void {
      checkFinite('rotate', [rad]);
      const c = Math.cos(rad);
      const s = Math.sin(rad);
      mat = {
        a: mat.a * c + mat.c * s,
        b: mat.b * c + mat.d * s,
        c: mat.c * c - mat.a * s,
        d: mat.d * c - mat.b * s,
        e: mat.e,
        f: mat.f,
      };
    },
    scale(sx: number, sy: number): void {
      checkFinite('scale', [sx, sy]);
      mat = {
        ...mat,
        a: mat.a * sx,
        b: mat.b * sx,
        c: mat.c * sy,
        d: mat.d * sy,
      };
    },
    beginPath(): void {
      pathSegments = [];
      pathArcs = [];
      hasCur = false;
    },
    closePath(): void {
      if (hasCur && (curX !== subStartX || curY !== subStartY)) {
        pathSegments.push({ x0: curX, y0: curY, x1: subStartX, y1: subStartY });
        curX = subStartX;
        curY = subStartY;
      }
    },
    moveTo(x: number, y: number): void {
      checkFinite('moveTo', [x, y]);
      const p = transformPt(x, y);
      curX = p.x;
      curY = p.y;
      subStartX = p.x;
      subStartY = p.y;
      hasCur = true;
    },
    lineTo(x: number, y: number): void {
      checkFinite('lineTo', [x, y]);
      const p = transformPt(x, y);
      if (hasCur) {
        pathSegments.push({ x0: curX, y0: curY, x1: p.x, y1: p.y });
      }
      curX = p.x;
      curY = p.y;
      hasCur = true;
    },
    quadraticCurveTo(cpx: number, cpy: number, x: number, y: number): void {
      checkFinite('quadraticCurveTo', [cpx, cpy, x, y]);
      const p = transformPt(x, y);
      if (hasCur) {
        pathSegments.push({ x0: curX, y0: curY, x1: p.x, y1: p.y });
      }
      curX = p.x;
      curY = p.y;
      hasCur = true;
    },
    arc(x: number, y: number, r: number, startAngle: number, endAngle: number): void {
      checkFinite('arc', [x, y, r, startAngle, endAngle]);
      const p = transformPt(x, y);
      const scale = Math.hypot(mat.a, mat.b);
      pathArcs.push({
        worldX: p.x,
        worldY: p.y,
        worldRadius: r * scale,
        startAngle,
        endAngle,
      });
      const endPt = transformPt(x + Math.cos(endAngle) * r, y + Math.sin(endAngle) * r);
      curX = endPt.x;
      curY = endPt.y;
      hasCur = true;
    },
    ellipse(x: number, y: number, rx: number, ry: number, rot: number): void {
      checkFinite('ellipse', [x, y, rx, ry, rot]);
      const p = transformPt(x, y);
      pathArcs.push({
        worldX: p.x,
        worldY: p.y,
        worldRadius: Math.max(rx, ry),
        startAngle: 0,
        endAngle: Math.PI * 2,
      });
    },
    stroke(): void {
      recordPaint('stroke', state.strokeStyle);
    },
    fill(): void {
      recordPaint('fill', state.fillStyle);
    },
    fillRect(x: number, y: number, w: number, h: number): void {
      checkFinite('fillRect', [x, y, w, h]);
      recordPaint('fillRect', state.fillStyle);
    },
    strokeRect(x: number, y: number, w: number, h: number): void {
      checkFinite('strokeRect', [x, y, w, h]);
      recordPaint('strokeRect', state.strokeStyle);
    },
    setLineDash(): void {},
    fillText(): void {},
    strokeText(): void {},
    measureText(txt: string): { width: number } {
      return { width: txt.length * 10 };
    },
    createLinearGradient(): { addColorStop(): void } {
      return { addColorStop(): void {} };
    },
    createRadialGradient(): { addColorStop(): void } {
      return { addColorStop(): void {} };
    },
  } as unknown as CanvasRenderingContext2D;

  return {
    ctx,
    paints,
    fills,
    strokes,
    shadowBlurViolations,
    nonFiniteCalls,
    saveDepth: () => stateStack.length,
  };
}

function isolateKind(dir: BattleVfxDirector, kind: string): InternalStageEffect {
  const internals = getInternals(dir);
  internals.stageEffects = internals.stageEffects.filter((e) => e.kind === kind);
  expect(internals.stageEffects.length, `expected stage effect kind=${kind}`).toBeGreaterThan(0);
  return internals.stageEffects[0]!;
}

function serializeGeometry(rec: TestRecorder): string {
  const parts: string[] = [];
  for (const s of rec.strokes) {
    for (const seg of s.segments) {
      parts.push(
        `S:${seg.x0.toFixed(1)},${seg.y0.toFixed(1)}->${seg.x1.toFixed(1)},${seg.y1.toFixed(1)}`,
      );
    }
    for (const a of s.arcs) {
      parts.push(`A:${a.worldX.toFixed(1)},${a.worldY.toFixed(1)}:${a.worldRadius.toFixed(1)}`);
    }
  }
  return parts.join('|');
}

function totalStrokeSegments(rec: TestRecorder): number {
  let count = 0;
  for (const s of rec.strokes) {
    count += s.segments.length;
  }
  return count;
}

describe('R13 Track A — Reduced-motion calm hit-tick contrast & full-mode four-clan payoff sharpness', () => {
  it('boosts drawCalmElementalHitTick lineWidth (>= 2.0), plateau (t <= 0.60), and tail window (t <= 0.76) while strictly expiring by ageMs=220 and staying 1 stroke / 0 fills / 0 ivory', () => {
    for (const element of ALL_ELEMENTS) {
      const dir = new BattleVfxDirector({
        reducedMotion: true,
        reducedStimulus: false,
        maxParticles: 0,
      });
      const triggerCtx: VfxTriggerContext = {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element,
        skillTier: 'light',
      };
      dir.trigger(
        makeEvent({ id: `r13_calm_${element}`, kind: 'hit', value: 16, effectiveness: 'neutral' }),
        triggerCtx,
      );

      const strike = isolateKind(dir, 'strike_arc');
      expect(strike.durationMs).toBe(280);

      const drawAt = (ageMs: number): TestRecorder => {
        strike.ageMs = ageMs;
        const rec = createRecorder();
        dir.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
        expect(rec.nonFiniteCalls, `${element}@${ageMs}ms finite`).toEqual([]);
        expect(rec.shadowBlurViolations, `${element}@${ageMs}ms 0 shadowBlur`).toEqual([]);
        expect(rec.saveDepth(), `${element}@${ageMs}ms balanced save/restore`).toBe(0);
        return rec;
      };

      const recEarly = drawAt(60); // t = 0.2143
      const recPlateauEnd = drawAt(168); // t = 0.6000 (must still be at full tickFade plateau)
      const recTail = drawAt(207); // t = 0.7393 (<= 0.76, must still render +1 calm tick)
      const recExpired = drawAt(220); // t = 0.7857 (> 0.76, locked R11 expired baseline)

      // Strictly +1 stroke during active window, 0 extra fills
      expect(recEarly.strokes.length, `${element}: early adds strictly +1 calm hit-tick stroke`).toBe(
        recExpired.strokes.length + 1,
      );
      expect(recPlateauEnd.strokes.length, `${element}: t=0.60 keeps +1 calm hit-tick stroke`).toBe(
        recExpired.strokes.length + 1,
      );
      expect(recTail.strokes.length, `${element}: t=0.739 keeps +1 calm hit-tick stroke`).toBe(
        recExpired.strokes.length + 1,
      );
      expect(recEarly.fills.length, `${element}: calm hit-tick adds 0 fills`).toBe(recExpired.fills.length);

      const tickIdx = recExpired.strokes.length;
      const tickEarly = recEarly.strokes[tickIdx]!;
      const tickPlateau = recPlateauEnd.strokes[tickIdx]!;
      const tickTail = recTail.strokes[tickIdx]!;

      // Contrast upgrade over bright silhouettes: lineWidth >= 2.0 (2.15), alpha <= 0.42
      expect(tickEarly.lineWidth, `${element}: lineWidth upgraded >= 2.0`).toBeGreaterThanOrEqual(2.0);
      expect(tickEarly.effectiveAlpha, `${element}: early alpha <= 0.42`).toBeLessThanOrEqual(0.42 + 1e-4);
      expect(tickEarly.effectiveAlpha, `${element}: early alpha boosted > 0.28`).toBeGreaterThan(0.28);
      expect(tickPlateau.effectiveAlpha, `${element}: plateau at t=0.60 stays clearly visible`).toBeGreaterThan(0.14);
      expect(tickTail.effectiveAlpha, `${element}: tail at t=0.739 fades gently > 0.01`).toBeGreaterThan(0.01);
      expect(isForbiddenWhiteOrIvory(tickEarly.style), `${element}: 0 #FFFFFF/#FFF6DF`).toBe(false);

      // Verify element color RGB channels match ELEMENT_COLORS[element] and metal keeps 0 arcs
      expect(
        matchesHexRgb(tickEarly.style, ELEMENT_COLORS[element]),
        `${element}: stroke style ${tickEarly.style} must match ELEMENT_COLORS.${element} (${ELEMENT_COLORS[element]})`,
      ).toBe(true);
      if (element === 'metal') {
        expect(tickEarly.arcs.length, 'metal calm hit-tick emits 0 arcs').toBe(0);
      }

      // Verify spatial clearance on foeFront (foePrimaryPlate <= 219, target-lock >= 382)
      for (const seg of tickEarly.segments) {
        expect(Math.min(seg.y0, seg.y1), `${element}: clears foePrimaryPlate`).toBeGreaterThan(219);
        expect(Math.max(seg.y0, seg.y1), `${element}: clears target-lock`).toBeLessThan(382);
      }
      for (const arc of tickEarly.arcs) {
        expect(arc.worldY - arc.worldRadius, `${element}: arc clears foePrimaryPlate`).toBeGreaterThan(219);
        expect(arc.worldY + arc.worldRadius, `${element}: arc clears target-lock`).toBeLessThan(382);
      }
    }
  });

  it('adds stroke-only full-mode sharpness to all four clan payoffs (corrode_burst, seal_stamp, echo_wave, ember_flare) with ZERO extra fills, ZERO ivory/white, and ZERO change under reducedMotion or reducedStimulus', () => {
    const clanCases: ReadonlyArray<{
      readonly name: string;
      readonly effectKind: string;
      readonly ageMs: number;
      readonly lateAgeMs: number;
      readonly trigger: (dir: BattleVfxDirector) => void;
    }> = [
      {
        name: 'corrode_burst',
        effectKind: 'corrode_burst',
        ageMs: 90,
        lateAgeMs: 220,
        trigger: (dir) =>
          dir.trigger(
            makeEvent({ id: 'r13_corrode', kind: 'corrode_tick', sourceId: null, targetId: 'foe_1', value: 12, label: '蚀 -12' }),
            { targetPos: BATTLE_STAGE_SLOTS.foeFront },
          ),
      },
      {
        name: 'seal_stamp',
        effectKind: 'seal_stamp',
        ageMs: 120,
        lateAgeMs: 220,
        trigger: (dir) =>
          dir.trigger(
            makeEvent({ id: 'r13_seal', kind: 'weakness_add', sourceId: null, targetId: 'foe_1', value: 2, label: '印 +2' }),
            { targetPos: BATTLE_STAGE_SLOTS.foeFront },
          ),
      },
      {
        name: 'echo_wave',
        effectKind: 'echo_wave',
        ageMs: 95,
        lateAgeMs: 210,
        trigger: (dir) =>
          dir.trigger(
            makeEvent({ id: 'r13_echo', kind: 'echo_discharge', sourceId: 'ally_1', targetId: 'foe_1', value: 16, label: '回声 16' }),
            { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: BATTLE_STAGE_SLOTS.foeFront },
          ),
      },
      {
        name: 'ember_flare',
        effectKind: 'ember_flare',
        ageMs: 90,
        lateAgeMs: 210,
        trigger: (dir) =>
          dir.trigger(
            makeEvent({ id: 'r13_ember', kind: 'ember_recoil', sourceId: 'ally_1', targetId: 'ally_1', value: 9, label: '燃血 -9' }),
            { targetPos: BATTLE_STAGE_SLOTS.allyFront },
          ),
      },
    ];

    for (const sc of clanCases) {
      const renderMode = (
        reducedMotion: boolean,
        reducedStimulus: boolean,
        ageMs: number,
      ): TestRecorder => {
        const dir = new BattleVfxDirector({ reducedMotion, reducedStimulus, maxParticles: 0 });
        sc.trigger(dir);
        const eff = isolateKind(dir, sc.effectKind);
        eff.ageMs = ageMs;
        const rec = createRecorder();
        dir.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
        expect(rec.nonFiniteCalls, `${sc.name}(rm=${reducedMotion},rs=${reducedStimulus}) finite`).toEqual([]);
        expect(rec.shadowBlurViolations, `${sc.name} 0 shadowBlur`).toEqual([]);
        expect(rec.saveDepth(), `${sc.name} save/restore`).toBe(0);
        for (const p of rec.paints) {
          expect(isForbiddenWhiteOrIvory(p.style), `${sc.name} 0 #FFFFFF/#FFF6DF`).toBe(false);
        }
        return rec;
      };

      const fullRec = renderMode(false, false, sc.ageMs);
      const rsEarly = renderMode(false, true, sc.ageMs);
      const rsLate = renderMode(false, true, sc.lateAgeMs);
      const rmEarly = renderMode(true, false, sc.ageMs);
      const rmLate = renderMode(true, false, sc.lateAgeMs);

      // Full mode adds crisp stroke-only accent over both reducedStimulus and reducedMotion
      expect(
        fullRec.strokes.length,
        `${sc.name}: full mode draws strictly +1 extra accent stroke vs reducedStimulus`,
      ).toBe(rsEarly.strokes.length + 1);
      expect(
        fullRec.strokes.length,
        `${sc.name}: full mode draws strictly +1 extra accent stroke vs reducedMotion`,
      ).toBe(rmEarly.strokes.length + 1);
      expect(
        totalStrokeSegments(fullRec),
        `${sc.name}: full mode adds concrete geometric segments vs reducedStimulus`,
      ).toBeGreaterThan(totalStrokeSegments(rsEarly));

      // ZERO extra fills in full mode compared to reducedStimulus (stroke-only enhancement)
      expect(
        fullRec.fills.length,
        `${sc.name}: full-mode sharpness must add 0 new fills vs reducedStimulus`,
      ).toBe(rsEarly.fills.length);

      // Both reducedStimulus and reducedMotion render non-empty geometry and remain 100% statically frozen
      const rsEarlySig = serializeGeometry(rsEarly);
      const rmEarlySig = serializeGeometry(rmEarly);
      expect(rsEarlySig.length, `${sc.name}: reducedStimulus emits non-empty geometry`).toBeGreaterThan(0);
      expect(rmEarlySig.length, `${sc.name}: reducedMotion emits non-empty geometry`).toBeGreaterThan(0);
      expect(
        serializeGeometry(rsLate),
        `${sc.name}: reducedStimulus geometry must stay statically frozen`,
      ).toBe(rsEarlySig);
      expect(
        serializeGeometry(rmLate),
        `${sc.name}: reducedMotion geometry must stay statically frozen`,
      ).toBe(rmEarlySig);
    }
  });

  it('guards all four clan drawers cleanly against non-finite and non-positive StageEffect inputs', () => {
    const clanKinds = ['corrode_burst', 'seal_stamp', 'echo_wave', 'ember_flare'] as const;
    const degenerateCases: ReadonlyArray<{
      readonly label: string;
      readonly mutate: (eff: Record<string, unknown>) => void;
    }> = [
      { label: 'zero durationMs', mutate: (e) => { e.durationMs = 0; } },
      { label: 'NaN ageMs', mutate: (e) => { e.ageMs = Number.NaN; } },
      { label: 'non-positive scale', mutate: (e) => { e.scale = 0; } },
      { label: 'NaN coords', mutate: (e) => { e.x = Number.NaN; e.y = Number.POSITIVE_INFINITY; } },
      { label: 'NaN angle & infinite tether', mutate: (e) => { e.angle = Number.NaN; e.sourceX = Number.POSITIVE_INFINITY; e.sourceY = Number.NaN; e.auxY = Number.NaN; } },
    ];

    for (const kind of clanKinds) {
      for (const dc of degenerateCases) {
        const dir = new BattleVfxDirector({ reducedMotion: false, reducedStimulus: false, maxParticles: 0 });
        const ev =
          kind === 'corrode_burst'
            ? makeEvent({ id: 'deg_c', kind: 'corrode_tick', targetId: 'foe_1', value: 10, label: '蚀 -10' })
            : kind === 'seal_stamp'
              ? makeEvent({ id: 'deg_s', kind: 'weakness_add', targetId: 'foe_1', value: 2, label: '印 +2' })
              : kind === 'echo_wave'
                ? makeEvent({ id: 'deg_e', kind: 'echo_discharge', sourceId: 'ally_1', targetId: 'foe_1', value: 14, label: '回声 14' })
                : makeEvent({ id: 'deg_m', kind: 'ember_recoil', sourceId: 'ally_1', targetId: 'ally_1', value: 8, label: '燃血 -8' });
        dir.trigger(ev, { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: BATTLE_STAGE_SLOTS.foeFront });
        const eff = isolateKind(dir, kind);
        eff.ageMs = 90;
        dc.mutate(eff as unknown as Record<string, unknown>);

        const rec = createRecorder();
        dir.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
        expect(rec.nonFiniteCalls, `${kind} (${dc.label}): 0 non-finite canvas calls`).toEqual([]);
        expect(rec.saveDepth(), `${kind} (${dc.label}): balanced save/restore`).toBe(0);
      }
    }
  });

  it('keeps zero inline per-frame closures across drawCalmElementalHitTick and all 4 clan drawers', () => {
    const src = fs.readFileSync(path.resolve(process.cwd(), 'src/render/vfx.ts'), 'utf8');
    expect(src).not.toMatch(/const\s+traceStamp\s*=/);
    const methods = [
      'private drawCalmElementalHitTick(',
      'private drawCorrodeBurst(',
      'private drawSealStamp(',
      'private drawEchoWave(',
      'private drawEmberFlare(',
    ] as const;
    for (const sig of methods) {
      const body = extractBalancedMethodBody(src, sig);
      expect(body, `expected method body for ${sig}`).not.toBeNull();
      expect(body!.length, `non-trivial body for ${sig}`).toBeGreaterThan(80);
      expect(body!, `${sig} must contain 0 arrow closures`).not.toMatch(/=>/);
      expect(body!, `${sig} must contain 0 function expressions`).not.toMatch(/\bfunction\s*\(/);
    }
  });

  it('[5-Cat P1-1 & P1-2] blocks core-flare stamping and zombie shake queuing while reducedMotion is true across true->false toggles', () => {
    const dir = new BattleVfxDirector({ reducedMotion: true, maxParticles: 0 });
    dir.trigger(
      makeEvent({ id: 'p11_c0', kind: 'crit', sourceId: 'ally_1', targetId: 'foe_1', value: 42 }),
      { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: BATTLE_STAGE_SLOTS.foeFront, element: 'fire', delayMs: 0 },
    );
    dir.trigger(
      makeEvent({ id: 'p11_b1', kind: 'shield_break', sourceId: 'ally_1', targetId: 'foe_1', value: 18 }),
      { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: BATTLE_STAGE_SLOTS.foeFront, element: 'metal', delayMs: 120 },
    );

    const internals = dir as unknown as {
      stageEffects: Array<{ kind: string; suppressCoreFlare?: boolean }>;
      shakes: unknown[];
    };
    const strikes = internals.stageEffects.filter(
      (e) => e.kind === 'strike_arc' || e.kind === 'frost_ring',
    );
    expect(strikes.length).toBeGreaterThanOrEqual(2);
    for (const st of strikes) {
      expect(st.suppressCoreFlare, `${st.kind} queued under reducedMotion must suppress core flare`).toBe(true);
    }
    // Zero zombie shakes queued while reducedMotion === true
    expect(internals.shakes.length).toBe(0);
    dir.setReducedMotion(false);
    const off = dir.getCameraOffset();
    expect(Math.hypot(off.x, off.y)).toBe(0);
  });

  it('[5-Cat P1-4] freezes drawImpactFlash radius under OS reducedStimulus and freezes drawBindAttempt sweep arc under both reducedMotion and reducedStimulus', () => {
    // 1. drawImpactFlash radius stays statically frozen under reducedStimulus across active window
    const flDir = new BattleVfxDirector({ reducedMotion: false, reducedStimulus: true, maxParticles: 0 });
    flDir.trigger(
      makeEvent({ id: 'p14_fl', kind: 'crit', sourceId: 'ally_1', targetId: 'foe_1', value: 50 }),
      { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: BATTLE_STAGE_SLOTS.foeFront, element: 'fire' },
    );
    const fl = isolateKind(flDir, 'impact_flash');
    fl.ageMs = 15;
    const flEarly = createRecorder();
    flDir.draw(flEarly.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    fl.ageMs = 95;
    const flLate = createRecorder();
    flDir.draw(flLate.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    expect(serializeGeometry(flEarly).length).toBeGreaterThan(0);
    expect(serializeGeometry(flLate)).toBe(serializeGeometry(flEarly));

    // 2. drawBindAttempt progress arc stays statically frozen during hold phase under both rm & rs
    for (const [rm, rs] of [
      [true, false],
      [false, true],
    ] as const) {
      const bindDir = new BattleVfxDirector({ reducedMotion: rm, reducedStimulus: rs, maxParticles: 0 });
      bindDir.trigger(
        makeEvent({ id: `p14_bind_${rm}_${rs}`, kind: 'bind_attempt', sourceId: 'ally_1', targetId: 'foe_1', value: 65 }),
        { targetPos: BATTLE_STAGE_SLOTS.foeFront, bindChancePct: 65 },
      );
      const bEff = isolateKind(bindDir, 'bind_attempt');
      bEff.ageMs = 260;
      const bEarly = createRecorder();
      bindDir.draw(bEarly.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      bEff.ageMs = 560;
      const bLate = createRecorder();
      bindDir.draw(bLate.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      expect(serializeGeometry(bEarly).length).toBeGreaterThan(0);
      expect(serializeGeometry(bLate), `bind_attempt (rm=${rm},rs=${rs}) frozen across hold phase`).toBe(
        serializeGeometry(bEarly),
      );
    }
  });

  it('[5-Cat P2-1] clamps echo_wave & corrode_burst radii cleanly across front target-lock (< 382) and back-row [J]/[K] (> 288) & mini-plate (< 384)', () => {
    const targets = [
      { label: 'foeFront', pos: BATTLE_STAGE_SLOTS.foeFront, minY: 219, maxY: 382 },
      { label: 'foeBack0', pos: BATTLE_STAGE_SLOTS.foeBackSlots[0]!, minY: 288, maxY: 384 },
    ] as const;

    for (const tgt of targets) {
      for (const kind of ['echo_discharge', 'corrode_tick'] as const) {
        const dir = new BattleVfxDirector({ reducedMotion: false, reducedStimulus: false, maxParticles: 0 });
        dir.trigger(
          makeEvent({
            id: `p21_${tgt.label}_${kind}`,
            kind,
            sourceId: 'ally_1',
            targetId: 'foe_t',
            value: 16,
            label: kind === 'echo_discharge' ? '回声 16' : '蚀 -16',
          }),
          { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: tgt.pos },
        );
        const effKind = kind === 'echo_discharge' ? 'echo_wave' : 'corrode_burst';
        const eff = isolateKind(dir, effKind);
        eff.ageMs = Math.round(eff.durationMs * 0.72);
        const rec = createRecorder();
        dir.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
        expect(rec.nonFiniteCalls).toEqual([]);
        for (const s of rec.strokes) {
          for (const a of s.arcs) {
            expect(a.worldY - a.worldRadius, `${effKind}@${tgt.label} arc clears top band`).toBeGreaterThan(tgt.minY);
            expect(a.worldY + a.worldRadius, `${effKind}@${tgt.label} arc clears bottom band`).toBeLessThan(tgt.maxY);
          }
          for (const seg of s.segments) {
            // Skip cross-stage tether line connecting allyFront -> target
            if (Math.hypot(seg.x1 - seg.x0, seg.y1 - seg.y0) > 120) continue;
            expect(Math.min(seg.y0, seg.y1), `${effKind}@${tgt.label} accent clears top band`).toBeGreaterThan(tgt.minY);
            expect(Math.max(seg.y0, seg.y1), `${effKind}@${tgt.label} accent clears bottom band`).toBeLessThan(tgt.maxY);
          }
        }
      }
    }
  });
});
