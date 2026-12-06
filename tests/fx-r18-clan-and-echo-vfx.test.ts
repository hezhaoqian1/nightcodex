import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { BATTLE_STAGE_SLOTS, HUD_BANDS, VIEWPORT, type Point2D } from '../src/render/coords';
import { PALETTE } from '../src/render/palette';
import { BattleVfxDirector } from '../src/render/vfx';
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

interface RecordedEllipse {
  readonly worldX: number;
  readonly worldY: number;
  readonly worldRx: number;
  readonly worldRy: number;
}

interface PaintOpRecord {
  readonly op: 'fill' | 'stroke' | 'fillRect' | 'strokeRect';
  readonly style: string;
  readonly globalAlpha: number;
  readonly effectiveAlpha: number;
  readonly lineWidth: number;
  readonly lineDash: readonly number[];
  readonly segments: readonly StrokeSegment[];
  readonly arcs: readonly RecordedArc[];
  readonly ellipses: readonly RecordedEllipse[];
}

interface CanvasState {
  fillStyle: string;
  strokeStyle: string;
  globalAlpha: number;
  lineWidth: number;
  lineCap: string;
  lineJoin: string;
  shadowBlur: number;
  lineDash: readonly number[];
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
  readonly curveCalls: number;
  readonly shadowBlurViolations: number[];
  readonly nonFiniteCalls: string[];
  readonly domainViolations: string[];
  readonly finalLineDash: () => readonly number[];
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
  isHeavy: boolean;
  isBackRow?: boolean;
  suppressCoreFlare?: boolean;
}

interface DirectorInternals {
  stageEffects: InternalStageEffect[];
}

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
    value: overrides.value !== undefined ? overrides.value : 16,
    effectiveness: overrides.effectiveness !== undefined ? overrides.effectiveness : 'neutral',
    label: overrides.label !== undefined ? overrides.label : '',
  };
}

function parseColorAlpha(style: string): number {
  const m = style.match(/rgba\(\s*[\d.]+\s*,\s*[\d.]+\s*,\s*[\d.]+\s*,\s*([\d.]+)\s*\)/i);
  return m?.[1] !== undefined ? Number(m[1]) : 1;
}

function matchesHexRgb(style: string, hex: string): boolean {
  const clean = hex.trim().replace(/^#/, '');
  if (clean.length !== 6) return false;
  const hr = parseInt(clean.slice(0, 2), 16);
  const hg = parseInt(clean.slice(2, 4), 16);
  const hb = parseInt(clean.slice(4, 6), 16);
  const norm = style.trim().toLowerCase().replace(/\s+/g, '');
  if (norm === `#${clean.toLowerCase()}`) return true;
  const rgb = norm.match(/^rgba?\((\d+),(\d+),(\d+)/);
  if (rgb?.[1] !== undefined && rgb[2] !== undefined && rgb[3] !== undefined) {
    return Number(rgb[1]) === hr && Number(rgb[2]) === hg && Number(rgb[3]) === hb;
  }
  return false;
}

function isForbiddenWhiteOrIvory(style: string): boolean {
  const norm = style.trim().toLowerCase().replace(/\s+/g, '');
  if (norm === '#fff' || norm === '#ffffff' || norm === '#fff6df' || norm === 'white') {
    return true;
  }
  return matchesHexRgb(style, '#FFFFFF') || matchesHexRgb(style, '#FFF6DF');
}

function createRecorder(): TestRecorder {
  let state: CanvasState = {
    fillStyle: PALETTE.inkDeep,
    strokeStyle: PALETTE.inkDeep,
    globalAlpha: 1,
    lineWidth: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
    shadowBlur: 0,
    lineDash: [],
  };
  let mat: AffineMatrix = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };
  const stack: Array<{ state: CanvasState; mat: AffineMatrix }> = [];
  let depth = 0;
  let minDepth = 0;

  const paints: PaintOpRecord[] = [];
  const fills: PaintOpRecord[] = [];
  const strokes: PaintOpRecord[] = [];
  const shadowBlurViolations: number[] = [];
  const nonFiniteCalls: string[] = [];
  const domainViolations: string[] = [];
  let curveCalls = 0;

  let pathSegments: StrokeSegment[] = [];
  let pathArcs: RecordedArc[] = [];
  let pathEllipses: RecordedEllipse[] = [];
  let curX = 0;
  let curY = 0;
  let subStartX = 0;
  let subStartY = 0;
  let hasCur = false;

  const transformPt = (x: number, y: number): Point2D => ({
    x: mat.a * x + mat.c * y + mat.e,
    y: mat.b * x + mat.d * y + mat.f,
  });

  const checkFinite = (label: string, vals: readonly number[]): void => {
    for (let i = 0; i < vals.length; i += 1) {
      const v = vals[i];
      if (v === undefined || !Number.isFinite(v)) {
        nonFiniteCalls.push(`${label}[${i}]=${String(v)}`);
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
      lineDash: state.lineDash.slice(),
      segments: pathSegments.slice(),
      arcs: pathArcs.slice(),
      ellipses: pathEllipses.slice(),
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
      if (v < 0 || v > 1) {
        domainViolations.push(`globalAlpha out of [0,1]: ${v}`);
      }
      state.globalAlpha = v;
    },
    get lineWidth(): number {
      return state.lineWidth;
    },
    set lineWidth(v: number) {
      checkFinite('lineWidth', [v]);
      if (v <= 0) {
        domainViolations.push(`lineWidth non-positive: ${v}`);
      }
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
      checkFinite('shadowBlur', [v]);
      state.shadowBlur = v;
      if (v > 0) {
        shadowBlurViolations.push(v);
      }
    },
    save(): void {
      depth += 1;
      stack.push({ state: { ...state, lineDash: state.lineDash.slice() }, mat: { ...mat } });
    },
    restore(): void {
      depth -= 1;
      if (depth < minDepth) minDepth = depth;
      const top = stack.pop();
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
      pathEllipses = [];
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
      curveCalls += 1;
      checkFinite('quadraticCurveTo', [cpx, cpy, x, y]);
      const p = transformPt(x, y);
      if (hasCur) {
        pathSegments.push({ x0: curX, y0: curY, x1: p.x, y1: p.y });
      }
      curX = p.x;
      curY = p.y;
      hasCur = true;
    },
    bezierCurveTo(
      cp1x: number,
      cp1y: number,
      cp2x: number,
      cp2y: number,
      x: number,
      y: number,
    ): void {
      curveCalls += 1;
      checkFinite('bezierCurveTo', [cp1x, cp1y, cp2x, cp2y, x, y]);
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
      if (r < 0) {
        domainViolations.push(`arc negative radius: ${r}`);
      }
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
      if (rx < 0 || ry < 0) {
        domainViolations.push(`ellipse negative radius: ${rx},${ry}`);
      }
      const p = transformPt(x, y);
      const sx = Math.hypot(mat.a, mat.b);
      const sy = Math.hypot(mat.c, mat.d);
      pathEllipses.push({
        worldX: p.x,
        worldY: p.y,
        worldRx: rx * sx,
        worldRy: ry * sy,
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
    setLineDash(segs: readonly number[]): void {
      checkFinite('setLineDash', segs);
      state.lineDash = segs.slice();
    },
    fillText(): void {},
    strokeText(): void {},
    measureText(txt: string): { readonly width: number } {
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
    get curveCalls(): number {
      return curveCalls;
    },
    shadowBlurViolations,
    nonFiniteCalls,
    domainViolations,
    finalLineDash: () => state.lineDash.slice(),
    saveDepth: () => depth,
    minSaveDepth: () => minDepth,
  };
}

function isolateKind(dir: BattleVfxDirector, kind: string): InternalStageEffect {
  const internals = getInternals(dir);
  internals.stageEffects = internals.stageEffects.filter((e) => e.kind === kind);
  expect(internals.stageEffects.length, `expected stage effect kind=${kind}`).toBe(1);
  return internals.stageEffects[0]!;
}

function assertCleanCanvas(rec: TestRecorder, label: string): void {
  expect(rec.nonFiniteCalls, `${label}: 0 non-finite Canvas2D args`).toEqual([]);
  expect(rec.domainViolations, `${label}: 0 domain violations`).toEqual([]);
  expect(rec.shadowBlurViolations, `${label}: 0 shadowBlur`).toEqual([]);
  expect(rec.saveDepth(), `${label}: balanced save/restore`).toBe(0);
  expect(rec.minSaveDepth(), `${label}: save stack never underflows`).toBeGreaterThanOrEqual(0);
  expect(rec.finalLineDash(), `${label}: lineDash cleanly reset`).toEqual([]);
  for (const p of rec.paints) {
    expect(isForbiddenWhiteOrIvory(p.style), `${label}: 0 #FFFFFF/#FFF6DF (${p.style})`).toBe(false);
  }
}

function serializeGeometry(rec: TestRecorder): string {
  const parts: string[] = [];
  for (const s of rec.strokes) {
    for (const seg of s.segments) {
      parts.push(
        `S:${seg.x0.toFixed(2)},${seg.y0.toFixed(2)}->${seg.x1.toFixed(2)},${seg.y1.toFixed(2)}`,
      );
    }
    for (const a of s.arcs) {
      parts.push(
        `A:${a.worldX.toFixed(2)},${a.worldY.toFixed(2)}:${a.worldRadius.toFixed(2)}[${a.startAngle.toFixed(3)}..${a.endAngle.toFixed(3)}]`,
      );
    }
    for (const e of s.ellipses) {
      parts.push(
        `E:${e.worldX.toFixed(2)},${e.worldY.toFixed(2)}:${e.worldRx.toFixed(2)}x${e.worldRy.toFixed(2)}`,
      );
    }
  }
  return parts.join('|');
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

describe('R18 Track A — Echo Discharge Clarity & Corrode/Weakness/Clan VFX Polish', () => {
  it('1. renders non-heavy echo_discharge (回声 2 / 回声 8) with subtle dashed acoustic tether (alpha <= 0.36, lw=1.3, fades by t=0.55), midpoint tuning-node tick, and twin opposing resonance arc-brackets bounded within row limits', () => {
    const routineCases = [
      { label: '回声 2', value: 2, slotLabel: 'foeFront', targetPos: BATTLE_STAGE_SLOTS.foeFront, maxR: 58, minY: 219, maxY: 382 },
      { label: '回声 8', value: 8, slotLabel: 'foeBack0', targetPos: BATTLE_STAGE_SLOTS.foeBackSlots[0], maxR: 38, minY: 288, maxY: 384 },
    ] as const;

    for (const rc of routineCases) {
      const dir = new BattleVfxDirector({
        reducedMotion: false,
        reducedStimulus: false,
        maxParticles: 0,
      });
      dir.trigger(
        makeEvent({
          id: `r18_echo_routine_${rc.value}_${rc.slotLabel}`,
          kind: 'echo_discharge',
          sourceId: 'ally_1',
          targetId: 'foe_1',
          value: rc.value,
          label: rc.label,
        }),
        { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: rc.targetPos },
      );

      const eff = isolateKind(dir, 'echo_wave');
      expect(eff.isHeavy, `${rc.label} must route to non-heavy echo_wave tier`).toBe(false);

      // Early active window (t = 0.20 < 0.55): tether + midpoint node + twin opposing resonance arc-brackets
      eff.ageMs = eff.durationMs * 0.2;
      const earlyRec = createRecorder();
      dir.draw(earlyRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      assertCleanCanvas(earlyRec, `${rc.label}@${rc.slotLabel} early`);
      expect(earlyRec.fills.length, `${rc.label}: 0 fills`).toBe(0);
      expect(earlyRec.curveCalls, `${rc.label}: 0 curves`).toBe(0);

      // Dashed acoustic directional tether connecting allyFront -> targetPos
      const tetherStroke = earlyRec.strokes.find(
        (s) => s.lineDash.length === 2 && s.segments.length === 1,
      );
      expect(tetherStroke, `${rc.label}@${rc.slotLabel}: must emit dashed acoustic tether`).toBeDefined();
      expect(tetherStroke!.lineDash).toEqual([8, 5]);
      expect(tetherStroke!.lineWidth).toBeCloseTo(1.3, 3);
      expect(tetherStroke!.effectiveAlpha).toBeLessThanOrEqual(0.36 + 1e-4);
      expect(tetherStroke!.effectiveAlpha).toBeGreaterThan(0.12);
      expect(matchesHexRgb(tetherStroke!.style, PALETTE.clanEcho)).toBe(true);

      const tetherSeg = tetherStroke!.segments[0]!;
      expect(Math.hypot(tetherSeg.x0 - BATTLE_STAGE_SLOTS.allyFront.x, tetherSeg.y0 - BATTLE_STAGE_SLOTS.allyFront.y)).toBeLessThan(1);
      expect(Math.hypot(tetherSeg.x1 - rc.targetPos.x, tetherSeg.y1 - rc.targetPos.y)).toBeLessThan(1);

      // Full-mode accent stroke contains: 4 cardinal diamonds (16 segs) + midpoint tuning-node diamond (4 segs) + 2 opposing resonance arc-brackets
      const fullAccent = earlyRec.strokes[earlyRec.strokes.length - 1]!;
      expect(fullAccent.segments.length, `${rc.label}: 4 cardinal diamonds + 1 midpoint tuning-node diamond = 20 segments`).toBe(20);
      expect(fullAccent.arcs.length, `${rc.label}: twin opposing resonance arc-brackets = 2 arcs`).toBe(2);

      // Verify midpoint tuning-node diamond sits right at midpoint of tether
      const expectedMidX = (BATTLE_STAGE_SLOTS.allyFront.x + rc.targetPos.x) * 0.5;
      const expectedMidY = (BATTLE_STAGE_SLOTS.allyFront.y + rc.targetPos.y) * 0.5;
      const hasMidpointNode = fullAccent.segments.some(
        (seg) => Math.hypot((seg.x0 + seg.x1) * 0.5 - expectedMidX, (seg.y0 + seg.y1) * 0.5 - expectedMidY) < 8,
      );
      expect(hasMidpointNode, `${rc.label}: midpoint tuning-node tick must sit on tether midpoint`).toBe(true);

      // Verify concentric rings and twin opposing arc-brackets stay strictly bounded within row limit
      const fullRingArcs = earlyRec.strokes
        .filter((s) => s !== fullAccent)
        .flatMap((s) => s.arcs);
      expect(fullRingArcs.length, `${rc.label}: rOuter + rInner concentric rings`).toBe(2);
      const rOuter = Math.max(fullRingArcs[0]!.worldRadius, fullRingArcs[1]!.worldRadius);
      const rInner = Math.min(fullRingArcs[0]!.worldRadius, fullRingArcs[1]!.worldRadius);
      expect(rOuter, `${rc.label}@${rc.slotLabel}: rOuter <= ${rc.maxR}`).toBeLessThanOrEqual(rc.maxR + 1e-4);

      const [b0, b1] = fullAccent.arcs as [RecordedArc, RecordedArc];
      expect(b0.worldRadius, `${rc.label}: arc-bracket 0 strictly outside rInner`).toBeGreaterThan(rInner + 0.5);
      expect(b0.worldRadius, `${rc.label}: arc-bracket 0 <= ${rc.maxR}`).toBeLessThanOrEqual(rc.maxR + 1e-4);
      expect(b1.worldRadius, `${rc.label}: arc-bracket 1 matches arc-bracket 0`).toBeCloseTo(b0.worldRadius, 4);
      // Opposing ~PI radians apart, partial crescent span (< PI)
      expect(b0.endAngle - b0.startAngle).toBeGreaterThan(0.4);
      expect(b0.endAngle - b0.startAngle).toBeLessThan(Math.PI * 0.6);
      const mid0 = (b0.startAngle + b0.endAngle) * 0.5;
      const mid1 = (b1.startAngle + b1.endAngle) * 0.5;
      expect(Math.abs((mid1 - mid0) - Math.PI)).toBeLessThan(1e-3);

      // Verify HUD band clearance for all arcs and local segments
      for (const s of earlyRec.strokes) {
        for (const a of s.arcs) {
          expect(a.worldY - a.worldRadius, `${rc.label}@${rc.slotLabel}: arc top > ${rc.minY}`).toBeGreaterThan(rc.minY);
          expect(a.worldY + a.worldRadius, `${rc.label}@${rc.slotLabel}: arc bottom < ${rc.maxY}`).toBeLessThan(rc.maxY);
        }
        for (const seg of s.segments) {
          if (Math.hypot(seg.x1 - seg.x0, seg.y1 - seg.y0) > 120) continue;
          expect(Math.min(seg.y0, seg.y1), `${rc.label}@${rc.slotLabel}: seg top > ${rc.minY}`).toBeGreaterThan(rc.minY);
          expect(Math.max(seg.y0, seg.y1), `${rc.label}@${rc.slotLabel}: seg bottom < ${rc.maxY}`).toBeLessThan(rc.maxY);
        }
      }

      // Past t = 0.55 (t = 0.62): non-heavy tether & midpoint tick fade cleanly away, rings + resonance brackets persist
      eff.ageMs = eff.durationMs * 0.62;
      const lateRec = createRecorder();
      dir.draw(lateRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      assertCleanCanvas(lateRec, `${rc.label}@${rc.slotLabel} late`);
      expect(lateRec.strokes.some((s) => s.lineDash.length > 0), `${rc.label}: tether fades out by t=0.55`).toBe(false);
      const lateAccent = lateRec.strokes[lateRec.strokes.length - 1]!;
      expect(lateAccent.segments.length, `${rc.label}: midpoint tick gone after t=0.55 (only 16 cardinal segs)`).toBe(16);
      expect(lateAccent.arcs.length, `${rc.label}: twin opposing resonance arc-brackets remain active`).toBe(2);
      for (const a of lateRec.strokes.flatMap((s) => s.arcs)) {
        expect(a.worldRadius, `${rc.label}@${rc.slotLabel} late: radius <= ${rc.maxR}`).toBeLessThanOrEqual(rc.maxR + 1e-4);
        expect(a.worldY - a.worldRadius).toBeGreaterThan(rc.minY);
        expect(a.worldY + a.worldRadius).toBeLessThan(rc.maxY);
      }

      // Honors suppressCoreFlare === true: attenuates non-heavy tether & full-mode accent <= 0.45, 0 #FFF6DF/#FFFFFF
      eff.ageMs = eff.durationMs * 0.2;
      eff.suppressCoreFlare = true;
      const supRec = createRecorder();
      dir.draw(supRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      assertCleanCanvas(supRec, `${rc.label}@${rc.slotLabel} suppressCoreFlare`);
      const supTether = supRec.strokes.find((s) => s.lineDash.length === 2);
      expect(supTether).toBeDefined();
      expect(supTether!.effectiveAlpha).toBeLessThan(tetherStroke!.effectiveAlpha - 0.04);
      const supAccent = supRec.strokes[supRec.strokes.length - 1]!;
      expect(supAccent.effectiveAlpha).toBeLessThanOrEqual(0.45 + 1e-4);
      expect(supAccent.effectiveAlpha).toBeLessThan(fullAccent.effectiveAlpha - 0.15);
    }
  });

  it('2. keeps non-heavy echo_discharge 100% calm, fill-free, and statically coordinate-frozen in reducedMotion & reducedStimulus while preserving heavy echo_wave R13 +1 stroke invariant', () => {
    // 2a. Non-heavy echo_discharge calm freeze across early (t=0.15) and late (t=0.72)
    for (const cfg of [
      { label: 'reducedMotion', reducedMotion: true, reducedStimulus: false },
      { label: 'reducedStimulus', reducedMotion: false, reducedStimulus: true },
    ] as const) {
      const dir = new BattleVfxDirector({
        reducedMotion: cfg.reducedMotion,
        reducedStimulus: cfg.reducedStimulus,
        maxParticles: 0,
      });
      dir.trigger(
        makeEvent({
          id: `r18_echo_calm_${cfg.label}`,
          kind: 'echo_discharge',
          sourceId: 'ally_1',
          targetId: 'foe_1',
          value: 2,
          label: '回声 2',
        }),
        { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: BATTLE_STAGE_SLOTS.foeBackSlots[0] },
      );
      const eff = isolateKind(dir, 'echo_wave');
      expect(eff.isHeavy).toBe(false);

      eff.ageMs = eff.durationMs * 0.15;
      const earlyRec = createRecorder();
      dir.draw(earlyRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      assertCleanCanvas(earlyRec, `non-heavy echo ${cfg.label} early`);

      eff.ageMs = eff.durationMs * 0.72;
      const lateRec = createRecorder();
      dir.draw(lateRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      assertCleanCanvas(lateRec, `non-heavy echo ${cfg.label} late`);

      expect(earlyRec.fills.length, `${cfg.label}: 0 fills`).toBe(0);
      expect(lateRec.fills.length, `${cfg.label}: 0 fills late`).toBe(0);
      expect(earlyRec.strokes.length, `${cfg.label}: skips non-heavy tether and full accents (only 2 concentric rings)`).toBe(2);
      const earlySig = serializeGeometry(earlyRec);
      expect(earlySig.length).toBeGreaterThan(0);
      expect(serializeGeometry(lateRec), `${cfg.label}: 100% statically frozen coordinates`).toBe(earlySig);

      const earlyMaxAlpha = Math.max(...earlyRec.paints.map((p) => p.effectiveAlpha));
      const lateMaxAlpha = Math.max(...lateRec.paints.map((p) => p.effectiveAlpha));
      expect(lateMaxAlpha).toBeLessThan(earlyMaxAlpha - 0.15);
    }

    // 2b. Heavy echo_discharge (回声 16): preserves strictly +1 stroke over rs & rm, adds twin resonance arc-brackets
    const renderHeavy = (rm: boolean, rs: boolean): TestRecorder => {
      const d = new BattleVfxDirector({ reducedMotion: rm, reducedStimulus: rs, maxParticles: 0 });
      d.trigger(
        makeEvent({ id: `r18_heavy_${rm}_${rs}`, kind: 'echo_discharge', value: 16, label: '回声 16' }),
        { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: BATTLE_STAGE_SLOTS.foeFront },
      );
      const eff = isolateKind(d, 'echo_wave');
      expect(eff.isHeavy).toBe(true);
      eff.ageMs = 95;
      const rec = createRecorder();
      d.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      assertCleanCanvas(rec, `heavy echo rm=${rm} rs=${rs}`);
      return rec;
    };
    const heavyFull = renderHeavy(false, false);
    const heavyRs = renderHeavy(false, true);
    const heavyRm = renderHeavy(true, false);
    expect(heavyFull.strokes.length).toBe(heavyRs.strokes.length + 1);
    expect(heavyFull.strokes.length).toBe(heavyRm.strokes.length + 1);
    expect(heavyFull.fills.length).toBe(0);
    expect(heavyFull.strokes[heavyFull.strokes.length - 1]!.arcs.length).toBe(2);
  });

  it('3. renders crisp flanking chevron registration brackets on drawWeaknessGlyph in full mode (+1 stroke, 0 fills, 0 curves), routes corrode labels to corrode_burst cleanly via public trigger(), clears all back-row bands, honors suppressCoreFlare (including reducedStimulus toggle-back), and stays calm-frozen', () => {
    const slots = [
      { label: 'foeBack0', pos: BATTLE_STAGE_SLOTS.foeBackSlots[0], minY: 288, maxY: 384, maxExtentX: 38 },
      { label: 'foeBack1', pos: BATTLE_STAGE_SLOTS.foeBackSlots[1], minY: 288, maxY: 384, maxExtentX: 38 },
      { label: 'allyBack0', pos: BATTLE_STAGE_SLOTS.allyBackSlots[0], minY: HUD_BANDS.stageRect.y, maxY: 274, maxExtentX: 38 },
      { label: 'allyBack1', pos: BATTLE_STAGE_SLOTS.allyBackSlots[1], minY: 292, maxY: 370, maxExtentX: 38 },
      { label: 'foeFront', pos: BATTLE_STAGE_SLOTS.foeFront, minY: 219, maxY: 382, maxExtentX: 44 },
    ] as const;

    const renderWeakness = (
      slot: (typeof slots)[number],
      rm: boolean,
      rs: boolean,
      ageMs: number,
      toggleBackFromRs = false,
    ): TestRecorder => {
      const dir = new BattleVfxDirector({ reducedMotion: rm, reducedStimulus: rs, maxParticles: 0 });
      dir.trigger(
        makeEvent({ id: `r18_wk_${slot.label}_${rm}_${rs}`, kind: 'weakness_add', value: 1, label: '' }),
        { targetPos: slot.pos },
      );
      if (toggleBackFromRs) {
        dir.setReducedStimulus(false);
      }
      const eff = isolateKind(dir, 'weakness_glyph');
      eff.ageMs = ageMs;
      const rec = createRecorder();
      dir.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      assertCleanCanvas(rec, `weakness@${slot.label}@${ageMs}`);
      expect(rec.fills.length, 'drawWeaknessGlyph must emit 0 fills').toBe(0);
      expect(rec.curveCalls, 'drawWeaknessGlyph must emit 0 curves').toBe(0);
      return rec;
    };

    for (const slot of slots) {
      for (const ageMs of [0, 90, 180]) {
        const violetFull = renderWeakness(slot, false, false, ageMs);
        const rsRec = renderWeakness(slot, false, true, ageMs);
        const rmRec = renderWeakness(slot, true, false, ageMs);

        // Strictly +1 ctx.stroke() in full mode over both rs and rm
        expect(violetFull.strokes.length).toBe(rsRec.strokes.length + 1);
        expect(violetFull.strokes.length).toBe(rmRec.strokes.length + 1);

        // Symmetric 4-segment flanking chevron brackets in weaknessViolet
        const violetAccent = violetFull.strokes[violetFull.strokes.length - 1]!;
        expect(violetAccent.segments.length, 'standard weakness outer chevron brackets = 4 segments').toBe(4);
        expect(matchesHexRgb(violetAccent.style, PALETTE.weaknessViolet)).toBe(true);

        // Strict HUD-band and horizontal extent clearance
        for (const s of violetFull.strokes) {
          for (const seg of s.segments) {
            expect(Math.min(seg.y0, seg.y1), `${slot.label}@${ageMs} clears minY=${slot.minY}`).toBeGreaterThan(slot.minY);
            expect(Math.max(seg.y0, seg.y1), `${slot.label}@${ageMs} clears maxY=${slot.maxY}`).toBeLessThan(slot.maxY);
            expect(Math.abs(seg.x0 - slot.pos.x), `${slot.label}@${ageMs} x0 bounded`).toBeLessThanOrEqual(slot.maxExtentX);
            expect(Math.abs(seg.x1 - slot.pos.x), `${slot.label}@${ageMs} x1 bounded`).toBeLessThanOrEqual(slot.maxExtentX);
          }
        }
      }
    }

    // Public corrode weakness_add ('蚀 +1') cleanly spawns corrode_burst (clanCorrode) with distinct geometry
    const corrodeDir = new BattleVfxDirector({ reducedMotion: false, reducedStimulus: false, maxParticles: 0 });
    corrodeDir.trigger(
      makeEvent({ id: 'r18_corrode_status_add', kind: 'weakness_add', value: 1, label: '蚀 +1' }),
      { targetPos: slots[0].pos },
    );
    const corrodeEff = isolateKind(corrodeDir, 'corrode_burst');
    corrodeEff.ageMs = 90;
    const corrodeRec = createRecorder();
    corrodeDir.draw(corrodeRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    assertCleanCanvas(corrodeRec, 'corrode status add@foeBack0');
    expect(corrodeRec.strokes.some((s) => matchesHexRgb(s.style, PALETTE.clanCorrode))).toBe(true);

    // Honors suppressCoreFlare === true stamped at spawn under reducedStimulus even after toggling back to full
    const normalWk = renderWeakness(slots[0], false, false, 90, false);
    const supWk = renderWeakness(slots[0], false, true, 90, true);
    const normalAccent = normalWk.strokes[normalWk.strokes.length - 1]!;
    const supAccent = supWk.strokes[supWk.strokes.length - 1]!;
    expect(supAccent.effectiveAlpha).toBeLessThanOrEqual(0.45 + 1e-4);
    expect(supAccent.effectiveAlpha).toBeLessThan(normalAccent.effectiveAlpha - 0.2);

    // Calm freeze check for BOTH reducedMotion & reducedStimulus across ageMs=60 vs ageMs=260
    for (const [rm, rs] of [
      [true, false],
      [false, true],
    ] as const) {
      const early = renderWeakness(slots[0], rm, rs, 60);
      const late = renderWeakness(slots[0], rm, rs, 260);
      const earlySig = serializeGeometry(early);
      expect(earlySig.length).toBeGreaterThan(0);
      expect(serializeGeometry(late), `weakness calm(rm=${rm},rs=${rs}) statically frozen`).toBe(earlySig);
      const earlyAlpha = Math.max(...early.paints.map((p) => p.effectiveAlpha));
      const lateAlpha = Math.max(...late.paints.map((p) => p.effectiveAlpha));
      expect(lateAlpha).toBeLessThan(earlyAlpha - 0.1);
    }
  });

  it('4. keeps drawSealStamp, drawEmberFlare, and drawCorrodeBurst strictly within back-row HUD-clear bounds (<= 44px), 0 fills in reducedMotion, calm-frozen, and suppressCoreFlare-safe', () => {
    const clanSpecs = [
      {
        name: 'seal_stamp',
        kind: 'seal_stamp',
        ev: makeEvent({ id: 'r18_seal', kind: 'weakness_add', targetId: 'foe_b0', value: 2, label: '印 +2' }),
        earlyAge: 90,
        lateAge: 210,
      },
      {
        name: 'ember_flare',
        kind: 'ember_flare',
        ev: makeEvent({ id: 'r18_ember', kind: 'ember_recoil', sourceId: 'foe_b0', targetId: 'foe_b0', value: 9, label: '燃血 -9' }),
        earlyAge: 90,
        lateAge: 210,
      },
      {
        name: 'corrode_burst',
        kind: 'corrode_burst',
        ev: makeEvent({ id: 'r18_corrode', kind: 'corrode_tick', sourceId: null, targetId: 'foe_b0', value: 12, label: '蚀 -12' }),
        earlyAge: 90,
        lateAge: 220,
      },
    ] as const;

    const backPos = BATTLE_STAGE_SLOTS.foeBackSlots[0];
    for (const spec of clanSpecs) {
      // Full mode + back-row bounds <= 44px & clears y in (288, 384)
      const fullDir = new BattleVfxDirector({ maxParticles: 0 });
      fullDir.trigger(spec.ev, { targetPos: backPos });
      const eff = isolateKind(fullDir, spec.kind);
      eff.ageMs = spec.earlyAge;
      const fullRec = createRecorder();
      fullDir.draw(fullRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      assertCleanCanvas(fullRec, `${spec.name}@foeBack0 full`);

      for (const s of fullRec.strokes) {
        for (const a of s.arcs) {
          expect(a.worldRadius, `${spec.name}: back-row arc radius <= 44`).toBeLessThanOrEqual(44);
          expect(a.worldY - a.worldRadius).toBeGreaterThan(288);
          expect(a.worldY + a.worldRadius).toBeLessThan(384);
        }
        for (const e of s.ellipses) {
          expect(e.worldRx, `${spec.name}: back-row ellipse rx <= 44`).toBeLessThanOrEqual(44);
          expect(e.worldY - e.worldRy).toBeGreaterThan(288);
          expect(e.worldY + e.worldRy).toBeLessThan(384);
        }
        for (const seg of s.segments) {
          expect(Math.abs(seg.x0 - backPos.x), `${spec.name}: seg x0 extent <= 44`).toBeLessThanOrEqual(44);
          expect(Math.abs(seg.x1 - backPos.x), `${spec.name}: seg x1 extent <= 44`).toBeLessThanOrEqual(44);
          expect(Math.min(seg.y0, seg.y1)).toBeGreaterThan(288);
          expect(Math.max(seg.y0, seg.y1)).toBeLessThan(384);
        }
      }

      // suppressCoreFlare attenuates final full-mode accent stroke <= 0.45
      eff.suppressCoreFlare = true;
      const supRec = createRecorder();
      fullDir.draw(supRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      assertCleanCanvas(supRec, `${spec.name}@foeBack0 suppressCoreFlare`);
      const supAccent = supRec.strokes[supRec.strokes.length - 1]!;
      expect(supAccent.effectiveAlpha, `${spec.name}: suppressCoreFlare accent alpha <= 0.45`).toBeLessThanOrEqual(0.45 + 1e-4);

      // reducedMotion: 0 fills & statically frozen; reducedStimulus: statically frozen
      for (const [rm, rs] of [
        [true, false],
        [false, true],
      ] as const) {
        const calmDir = new BattleVfxDirector({ reducedMotion: rm, reducedStimulus: rs, maxParticles: 0 });
        calmDir.trigger(spec.ev, { targetPos: backPos });
        const calmEff = isolateKind(calmDir, spec.kind);

        calmEff.ageMs = spec.earlyAge;
        const earlyRec = createRecorder();
        calmDir.draw(earlyRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
        assertCleanCanvas(earlyRec, `${spec.name} rm=${rm} rs=${rs} early`);

        calmEff.ageMs = spec.lateAge;
        const lateRec = createRecorder();
        calmDir.draw(lateRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
        assertCleanCanvas(lateRec, `${spec.name} rm=${rm} rs=${rs} late`);

        if (rm) {
          expect(earlyRec.fills.length, `${spec.name}: 0 fills in reducedMotion early`).toBe(0);
          expect(lateRec.fills.length, `${spec.name}: 0 fills in reducedMotion late`).toBe(0);
        }
        const sigEarly = serializeGeometry(earlyRec);
        expect(sigEarly.length).toBeGreaterThan(0);
        expect(serializeGeometry(lateRec), `${spec.name} rm=${rm} rs=${rs}: statically frozen`).toBe(sigEarly);
      }
    }
  });

  it('5. guards drawEchoWave, drawWeaknessGlyph, drawSealStamp, drawEmberFlare, and drawCorrodeBurst cleanly against degenerate non-finite/non-positive inputs and extreme scales', () => {
    const effects = [
      {
        kind: 'echo_wave',
        trigger: (d: BattleVfxDirector) =>
          d.trigger(makeEvent({ id: 'deg_e', kind: 'echo_discharge', value: 4, label: '回声 4' }), {
            sourcePos: BATTLE_STAGE_SLOTS.allyFront,
            targetPos: BATTLE_STAGE_SLOTS.foeBackSlots[0],
          }),
      },
      {
        kind: 'weakness_glyph',
        trigger: (d: BattleVfxDirector) =>
          d.trigger(makeEvent({ id: 'deg_w', kind: 'weakness_add', value: 1, label: '' }), {
            targetPos: BATTLE_STAGE_SLOTS.foeBackSlots[0],
          }),
      },
      {
        kind: 'seal_stamp',
        trigger: (d: BattleVfxDirector) =>
          d.trigger(makeEvent({ id: 'deg_s', kind: 'weakness_add', value: 2, label: '印 +2' }), {
            targetPos: BATTLE_STAGE_SLOTS.foeBackSlots[0],
          }),
      },
      {
        kind: 'ember_flare',
        trigger: (d: BattleVfxDirector) =>
          d.trigger(makeEvent({ id: 'deg_m', kind: 'ember_recoil', value: 8, label: '燃血 -8' }), {
            targetPos: BATTLE_STAGE_SLOTS.foeBackSlots[0],
          }),
      },
      {
        kind: 'corrode_burst',
        trigger: (d: BattleVfxDirector) =>
          d.trigger(makeEvent({ id: 'deg_c', kind: 'corrode_tick', value: 10, label: '蚀 -10' }), {
            targetPos: BATTLE_STAGE_SLOTS.foeBackSlots[0],
          }),
      },
    ] as const;

    const mutators: ReadonlyArray<{
      readonly label: string;
      readonly expectZeroPaints: boolean;
      readonly mutate: (e: InternalStageEffect) => void;
    }> = [
      { label: 'durationMs=0', expectZeroPaints: true, mutate: (e) => { e.durationMs = 0; } },
      { label: 'durationMs=-50', expectZeroPaints: true, mutate: (e) => { e.durationMs = -50; } },
      { label: 'ageMs=NaN', expectZeroPaints: true, mutate: (e) => { e.ageMs = Number.NaN; } },
      { label: 'ageMs=Infinity', expectZeroPaints: true, mutate: (e) => { e.ageMs = Number.POSITIVE_INFINITY; } },
      { label: 'scale=0', expectZeroPaints: true, mutate: (e) => { e.scale = 0; } },
      { label: 'scale=-1', expectZeroPaints: true, mutate: (e) => { e.scale = -1; } },
      { label: 'scale=NaN', expectZeroPaints: true, mutate: (e) => { e.scale = Number.NaN; } },
      { label: 'x=NaN,y=Infinity', expectZeroPaints: true, mutate: (e) => { e.x = Number.NaN; e.y = Number.POSITIVE_INFINITY; } },
      {
        label: 'NaN angle/source/aux',
        expectZeroPaints: false,
        mutate: (e) => {
          e.angle = Number.NaN;
          e.sourceX = Number.POSITIVE_INFINITY;
          e.sourceY = Number.NaN;
          e.auxX = Number.NaN;
          e.auxY = Number.NEGATIVE_INFINITY;
        },
      },
      {
        label: 'extreme scale=50 back-row bounded',
        expectZeroPaints: false,
        mutate: (e) => {
          e.scale = 50;
        },
      },
    ];

    for (const fxSpec of effects) {
      for (const m of mutators) {
        const dir = new BattleVfxDirector({ maxParticles: 0 });
        fxSpec.trigger(dir);
        const eff = isolateKind(dir, fxSpec.kind);
        eff.ageMs = 90;
        m.mutate(eff);

        const rec = createRecorder();
        dir.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
        assertCleanCanvas(rec, `${fxSpec.kind} (${m.label})`);
        if (m.expectZeroPaints) {
          expect(rec.paints.length, `${fxSpec.kind} (${m.label}) must bail early`).toBe(0);
        }
        if (m.label === 'extreme scale=50 back-row bounded') {
          const backPos = BATTLE_STAGE_SLOTS.foeBackSlots[0];
          for (const s of rec.strokes) {
            for (const a of s.arcs) {
              expect(a.worldRadius, `${fxSpec.kind} scale=50 arc bounded <= 44`).toBeLessThanOrEqual(44);
            }
            for (const el of s.ellipses) {
              expect(el.worldRx, `${fxSpec.kind} scale=50 ellipse bounded <= 44`).toBeLessThanOrEqual(44);
            }
            for (const seg of s.segments) {
              if (Math.hypot(seg.x1 - seg.x0, seg.y1 - seg.y0) > 120) continue;
              // Skip cross-stage midpoint tuning node anchored halfway to allyFront
              const midX = (BATTLE_STAGE_SLOTS.allyFront.x + backPos.x) * 0.5;
              const midY = (BATTLE_STAGE_SLOTS.allyFront.y + backPos.y) * 0.5;
              if (fxSpec.kind === 'echo_wave' && Math.hypot((seg.x0 + seg.x1) * 0.5 - midX, (seg.y0 + seg.y1) * 0.5 - midY) < 12) {
                expect(Math.hypot(seg.x1 - seg.x0, seg.y1 - seg.y0), 'echo midpoint diamond bounded').toBeLessThanOrEqual(12);
                continue;
              }
              expect(Math.abs(seg.x0 - backPos.x), `${fxSpec.kind} scale=50 seg x0 bounded <= 44`).toBeLessThanOrEqual(44);
              expect(Math.abs(seg.x1 - backPos.x), `${fxSpec.kind} scale=50 seg x1 bounded <= 44`).toBeLessThanOrEqual(44);
              expect(Math.min(seg.y0, seg.y1), `${fxSpec.kind} scale=50 seg clears top band > 288`).toBeGreaterThan(288);
              expect(Math.max(seg.y0, seg.y1), `${fxSpec.kind} scale=50 seg clears bottom band < 384`).toBeLessThan(384);
            }
          }
        }
      }
    }
  });

  it('6. enforces zero per-frame closures/allocations and strict static hygiene across all modified R18 methods and this test file', () => {
    const vfxSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/render/vfx.ts'), 'utf8');
    const drawerMethods = [
      'private drawEchoWave(',
      'private drawWeaknessGlyph(',
      'private drawSealStamp(',
      'private drawEmberFlare(',
      'private drawCorrodeBurst(',
    ] as const;

    for (const sig of drawerMethods) {
      const body = extractBalancedMethodBody(vfxSrc, sig);
      expect(body, `expected method body for ${sig}`).not.toBeNull();
      expect(body!.length, `non-trivial body for ${sig}`).toBeGreaterThan(80);
      expect(body!, `${sig}: 0 arrow closures`).not.toMatch(/=>/);
      expect(body!, `${sig}: 0 function expressions`).not.toMatch(/\bfunction\s*\(/);
      expect(body!, `${sig}: 0 new Array/Map/Set allocations`).not.toMatch(/\bnew\s+(?:Array|Map|Set)\b/);
      expect(body!, `${sig}: 0 Math.random`).not.toContain('Math.random');
      expect(body!, `${sig}: 0 shadowBlur`).not.toContain('shadowBlur');
      expect(body!, `${sig}: 0 #FFFFFF`).not.toMatch(/#ffffff\b/i);
      expect(body!, `${sig}: 0 #FFF6DF`).not.toMatch(/#fff6df\b/i);
      expect(body!, `${sig}: 0 any type annotations`).not.toMatch(/:\s*any\b|\bas\s+any\b/);
      expect(body!, `${sig}: 0 @ts-ignore`).not.toContain('@ts-ignore');
      expect(body!, `${sig}: 0 eslint-disable`).not.toContain('eslint-disable');
    }

    const triggerEchoBody = extractBalancedMethodBody(vfxSrc, 'private triggerEchoDischarge(');
    expect(triggerEchoBody).not.toBeNull();
    expect(triggerEchoBody!).not.toContain('Math.random');
    expect(triggerEchoBody!).not.toContain('shadowBlur');
    expect(triggerEchoBody!).not.toMatch(/:\s*any\b|\bas\s+any\b/);
    expect(triggerEchoBody!).not.toContain('@ts-ignore');
    expect(triggerEchoBody!).not.toContain('eslint-disable');
    expect(triggerEchoBody!).not.toMatch(/#ffffff\b/i);

    const testSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'tests/fx-r18-clan-and-echo-vfx.test.ts'),
      'utf8',
    );
    expect(testSrc).not.toMatch(/:\s*any\b|\bas\s+any\b/);
    expect(testSrc).not.toMatch(/constructor\s*\([^)]*\b(?:public|private|protected|readonly)\b/);
    expect(testSrc).not.toMatch(/\/\/\s*@ts-ignore/);
    expect(testSrc).not.toMatch(/\/\*\s*eslint-disable|\/\/\s*eslint-disable/);
    expect(testSrc).not.toMatch(/\bMath\.random\s*\(/);
  });
});
