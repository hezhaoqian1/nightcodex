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

interface RecordedEllipse {
  readonly worldX: number;
  readonly worldY: number;
  readonly worldRx: number;
  readonly worldRy: number;
  readonly rotation: number;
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
  readonly ellipses: readonly RecordedEllipse[];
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
  readonly domainViolations: string[];
  readonly saveDepth: () => number;
  readonly minSaveDepth: () => number;
}

interface InternalStageEffect {
  kind: string;
  ageMs: number;
  durationMs: number;
  x: number;
  y: number;
  scale: number;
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
    targetId: overrides.targetId !== undefined ? overrides.targetId : 'ally_1',
    value: overrides.value !== undefined ? overrides.value : 24,
    effectiveness: overrides.effectiveness !== undefined ? overrides.effectiveness : 'neutral',
    label: overrides.label !== undefined ? overrides.label : '',
  };
}

function parseColorAlpha(style: string): number {
  const rgba = style.match(/rgba\(\s*[\d.]+\s*,\s*[\d.]+\s*,\s*[\d.]+\s*,\s*([\d.]+)\s*\)/i);
  if (rgba?.[1] !== undefined) {
    return Number(rgba[1]);
  }
  return 1;
}

function isForbiddenWhiteOrIvory(style: string): boolean {
  const s = style.trim().toLowerCase().replace(/\s+/g, '');
  if (s === '#ffffff' || s === '#fff' || s === '#fff6df' || s === 'white') return true;
  const rgb = s.match(/^rgba?\((\d+),(\d+),(\d+)/);
  if (rgb?.[1] !== undefined && rgb[2] !== undefined && rgb[3] !== undefined) {
    const r = Number(rgb[1]);
    const g = Number(rgb[2]);
    const b = Number(rgb[3]);
    if (r === 255 && g === 255 && b === 255) return true;
    if (r === 255 && g === 246 && b === 223) return true;
  }
  return false;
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

function createRecorder(): TestRecorder {
  let state: CanvasState = {
    fillStyle: PALETTE.inkDeep,
    strokeStyle: PALETTE.inkDeep,
    globalAlpha: 1,
    lineWidth: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
    shadowBlur: 0,
  };
  let mat: AffineMatrix = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };
  const stateStack: Array<{ state: CanvasState; mat: AffineMatrix }> = [];
  let depth = 0;
  let minDepth = 0;

  const paints: PaintOpRecord[] = [];
  const fills: PaintOpRecord[] = [];
  const strokes: PaintOpRecord[] = [];
  const shadowBlurViolations: number[] = [];
  const nonFiniteCalls: string[] = [];
  const domainViolations: string[] = [];

  let pathSegments: StrokeSegment[] = [];
  let pathEllipses: RecordedEllipse[] = [];
  let pathArcs: RecordedArc[] = [];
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
      segments: pathSegments.slice(),
      ellipses: pathEllipses.slice(),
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
      if (v < 0 || v > 1) {
        domainViolations.push(`globalAlpha out of range: ${v}`);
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
      stateStack.push({ state: { ...state }, mat: { ...mat } });
    },
    restore(): void {
      depth -= 1;
      if (depth < minDepth) minDepth = depth;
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
      pathEllipses = [];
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
      if (r < 0) {
        domainViolations.push(`arc negative radius: ${r}`);
      }
      const p = transformPt(x, y);
      const sx = Math.hypot(mat.a, mat.b);
      const sy = Math.hypot(mat.c, mat.d);
      pathArcs.push({
        worldX: p.x,
        worldY: p.y,
        worldRadius: r * (sx + sy) * 0.5,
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
        rotation: rot,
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
    domainViolations,
    saveDepth: () => depth,
    minSaveDepth: () => minDepth,
  };
}

function isolateHealRipple(dir: BattleVfxDirector): InternalStageEffect {
  const internals = getInternals(dir);
  internals.stageEffects = internals.stageEffects.filter((e) => e.kind === 'heal_ripple');
  expect(internals.stageEffects.length, 'expected heal_ripple stage effect').toBe(1);
  return internals.stageEffects[0]!;
}

function assertCleanCanvas(rec: TestRecorder, label: string): void {
  expect(rec.nonFiniteCalls, `${label}: 0 non-finite Canvas2D args`).toEqual([]);
  expect(rec.domainViolations, `${label}: 0 Canvas2D domain violations`).toEqual([]);
  expect(rec.shadowBlurViolations, `${label}: 0 shadowBlur`).toEqual([]);
  expect(rec.saveDepth(), `${label}: balanced save/restore`).toBe(0);
  expect(rec.minSaveDepth(), `${label}: never underflow save stack`).toBeGreaterThanOrEqual(0);
  for (const p of rec.paints) {
    expect(isForbiddenWhiteOrIvory(p.style), `${label}: 0 #FFFFFF/#FFF6DF (${p.style})`).toBe(false);
  }
}

function collectAllSegments(rec: TestRecorder): StrokeSegment[] {
  const out: StrokeSegment[] = [];
  for (const s of rec.strokes) {
    for (const seg of s.segments) {
      out.push(seg);
    }
  }
  return out;
}

function collectAllEllipses(rec: TestRecorder): RecordedEllipse[] {
  const out: RecordedEllipse[] = [];
  for (const s of rec.strokes) {
    for (const el of s.ellipses) {
      out.push(el);
    }
  }
  return out;
}

function serializeGeometry(rec: TestRecorder): string {
  const parts: string[] = [];
  for (const s of rec.strokes) {
    for (const el of s.ellipses) {
      parts.push(
        `E:${el.worldX.toFixed(2)},${el.worldY.toFixed(2)},rx=${el.worldRx.toFixed(2)},ry=${el.worldRy.toFixed(2)}`,
      );
    }
    for (const seg of s.segments) {
      parts.push(
        `S:${seg.x0.toFixed(2)},${seg.y0.toFixed(2)}->${seg.x1.toFixed(2)},${seg.y1.toFixed(2)}`,
      );
    }
    for (const a of s.arcs) {
      parts.push(`A:${a.worldX.toFixed(2)},${a.worldY.toFixed(2)}:${a.worldRadius.toFixed(2)}`);
    }
  }
  return parts.join('|');
}

describe('R14 Track B — Heal & Vitality Moment VFX Polish', () => {
  it('1. adds a crisp stroke-only ascending vitality canopy (+1 stroke with rising segments, 0 extra fills, 0 ivory/white, 0 shadowBlur, balanced save/restore) in full mode vs calm modes', () => {
    const renderMode = (
      reducedMotion: boolean,
      reducedStimulus: boolean,
      tFrac: number,
    ): TestRecorder => {
      const dir = new BattleVfxDirector({
        reducedMotion,
        reducedStimulus,
        maxParticles: 0,
      });
      dir.trigger(makeEvent({ id: 'r14_heal_full', kind: 'heal', targetId: 'ally_1', value: 28 }), {
        targetPos: BATTLE_STAGE_SLOTS.allyFront,
      });
      const eff = isolateHealRipple(dir);
      eff.ageMs = eff.durationMs * tFrac;
      const rec = createRecorder();
      dir.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      assertCleanCanvas(rec, `heal(rm=${reducedMotion},rs=${reducedStimulus},t=${tFrac})`);
      return rec;
    };

    const fullEarly = renderMode(false, false, 0.2);
    const fullLate = renderMode(false, false, 0.7);
    const rsRec = renderMode(false, true, 0.2);
    const rmRec = renderMode(true, false, 0.2);

    // Strictly +1 stroke vs both reducedStimulus and reducedMotion
    expect(
      fullEarly.strokes.length,
      'full mode must draw strictly +1 ascending vitality canopy stroke vs reducedStimulus',
    ).toBe(rsRec.strokes.length + 1);
    expect(
      fullEarly.strokes.length,
      'full mode must draw strictly +1 ascending vitality canopy stroke vs reducedMotion',
    ).toBe(rmRec.strokes.length + 1);

    // 0 extra fills vs reducedStimulus
    expect(
      fullEarly.fills.length,
      'ascending vitality canopy must be strictly stroke-only (0 extra fills vs reducedStimulus)',
    ).toBe(rsRec.fills.length);

    // Concrete rising canopy segments present in full mode and absent in calm modes
    const earlySegs = collectAllSegments(fullEarly);
    const lateSegs = collectAllSegments(fullLate);
    const rsSegs = collectAllSegments(rsRec);
    const rmSegs = collectAllSegments(rmRec);

    expect(earlySegs.length, 'full mode must emit 6 cross-mote segments (3 motes x 2 bars)').toBeGreaterThanOrEqual(6);
    expect(lateSegs.length, 'full mode late frame must retain cross-mote segments').toBe(earlySegs.length);
    expect(rsSegs.length, 'reducedStimulus must emit 0 ascending canopy segments').toBe(0);
    expect(rmSegs.length, 'reducedMotion must emit 0 ascending canopy segments').toBe(0);

    // Canopy segments genuinely rise upward (-Y) from early (t=0.20) to late (t=0.70)
    const meanY = (segs: readonly StrokeSegment[]): number =>
      segs.reduce((acc, s) => acc + (s.y0 + s.y1) * 0.5, 0) / segs.length;
    const earlyMeanY = meanY(earlySegs);
    const lateMeanY = meanY(lateSegs);
    expect(
      lateMeanY,
      `vitality canopy must ascend upward over time (earlyMeanY=${earlyMeanY.toFixed(2)}, lateMeanY=${lateMeanY.toFixed(2)})`,
    ).toBeLessThan(earlyMeanY - 5);

    // Three distinct horizontal x-bands (center + twin flanking offsets)
    const earlyMinX = Math.min(...earlySegs.map((s) => Math.min(s.x0, s.x1)));
    const earlyMaxX = Math.max(...earlySegs.map((s) => Math.max(s.x0, s.x1)));
    expect(earlyMaxX - earlyMinX, 'twin flanking motes must span cleanly around center').toBeGreaterThan(20);
  });

  it('2. keeps calm modes (reducedMotion: true AND reducedStimulus: true) 100% statically frozen across t=0.15 vs t=0.70 with non-empty geometry and 0 fills under reducedMotion', () => {
    const calmConfigs = [
      { label: 'reducedMotion', reducedMotion: true, reducedStimulus: false },
      { label: 'reducedStimulus', reducedMotion: false, reducedStimulus: true },
    ] as const;

    for (const cfg of calmConfigs) {
      const dir = new BattleVfxDirector({
        reducedMotion: cfg.reducedMotion,
        reducedStimulus: cfg.reducedStimulus,
        maxParticles: 0,
      });
      dir.trigger(makeEvent({ id: `r14_calm_${cfg.label}`, kind: 'heal', targetId: 'ally_1', value: 24 }), {
        targetPos: BATTLE_STAGE_SLOTS.allyFront,
      });
      const eff = isolateHealRipple(dir);

      eff.ageMs = eff.durationMs * 0.15;
      const recEarly = createRecorder();
      dir.draw(recEarly.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      assertCleanCanvas(recEarly, `${cfg.label} t=0.15`);

      eff.ageMs = eff.durationMs * 0.7;
      const recLate = createRecorder();
      dir.draw(recLate.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      assertCleanCanvas(recLate, `${cfg.label} t=0.70`);

      const sigEarly = serializeGeometry(recEarly);
      const sigLate = serializeGeometry(recLate);

      expect(sigEarly.length, `${cfg.label}: must emit non-empty geometry`).toBeGreaterThan(0);
      expect(collectAllEllipses(recEarly).length, `${cfg.label}: must emit ground ellipses`).toBe(2);
      expect(collectAllSegments(recEarly).length, `${cfg.label}: must skip rising canopy`).toBe(0);
      expect(
        sigLate,
        `${cfg.label}: geometry must stay 100% statically frozen between t=0.15 and t=0.70`,
      ).toBe(sigEarly);

      if (cfg.reducedMotion) {
        expect(recEarly.fills.length, 'reducedMotion t=0.15 must emit 0 fills').toBe(0);
        expect(recLate.fills.length, 'reducedMotion t=0.70 must emit 0 fills').toBe(0);
      }

      // Smooth alpha fade down from early (t=0.15 peak) to late (t=0.70)
      const peakAlphaEarly = Math.max(0, ...recEarly.paints.map((p) => p.effectiveAlpha));
      const peakAlphaLate = Math.max(0, ...recLate.paints.map((p) => p.effectiveAlpha));
      expect(
        peakAlphaLate,
        `${cfg.label}: alpha must fade cleanly (${peakAlphaEarly.toFixed(3)} -> ${peakAlphaLate.toFixed(3)})`,
      ).toBeLessThan(peakAlphaEarly - 0.1);
    }
  });

  it('3. enforces back-row scaling and spatial clearance across front (allyFront, foeFront) and back (allyBackSlots[0], foeBackSlots[0]) slots', () => {
    const slots = [
      {
        label: 'allyFront',
        pos: BATTLE_STAGE_SLOTS.allyFront,
        isBackRow: false,
        expectedScale: 1,
        maxRx: 68,
        minY: 219,
        maxY: 382,
      },
      {
        label: 'foeFront',
        pos: BATTLE_STAGE_SLOTS.foeFront,
        isBackRow: false,
        expectedScale: 1,
        maxRx: 68,
        minY: 219,
        maxY: 382,
      },
      {
        label: 'allyBackSlots[0]',
        pos: BATTLE_STAGE_SLOTS.allyBackSlots[0],
        isBackRow: true,
        expectedScale: 0.74,
        maxRx: 44,
        minY: HUD_BANDS.stageRect.y,
        // Clears back-ally [2] switch badge (badgeY=274) and back mini-plate (< 384)
        maxY: 274,
      },
      {
        label: 'allyBackSlots[1]',
        pos: BATTLE_STAGE_SLOTS.allyBackSlots[1],
        isBackRow: true,
        expectedScale: 0.74,
        maxRx: 44,
        // Clears back-ally [2] switch badge bottom (292) and [3] switch badge top (370)
        minY: 292,
        maxY: 370,
      },
      {
        label: 'foeBackSlots[0]',
        pos: BATTLE_STAGE_SLOTS.foeBackSlots[0],
        isBackRow: true,
        expectedScale: 0.74,
        maxRx: 44,
        // Clears [J]/[K] snipe pill (> 288) and back mini-plate (< 384)
        minY: 288,
        maxY: 384,
      },
    ] as const;

    const sampleFracs = [0.18, 0.55, 0.85] as const;

    for (const slot of slots) {
      const dir = new BattleVfxDirector({
        reducedMotion: false,
        reducedStimulus: false,
        maxParticles: 0,
      });
      dir.trigger(
        makeEvent({ id: `r14_spatial_${slot.label}`, kind: 'heal', targetId: `unit_${slot.label}`, value: 22 }),
        { targetPos: slot.pos },
      );
      const eff = isolateHealRipple(dir);
      expect(eff.scale, `${slot.label}: scale must match targetRowScale`).toBeCloseTo(slot.expectedScale, 4);
      expect(eff.isBackRow, `${slot.label}: isBackRow must match isBackRowX`).toBe(slot.isBackRow);

      for (const frac of sampleFracs) {
        eff.ageMs = eff.durationMs * frac;
        const rec = createRecorder();
        dir.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
        assertCleanCanvas(rec, `${slot.label}@t=${frac}`);

        const ellipses = collectAllEllipses(rec);
        const segs = collectAllSegments(rec);
        expect(ellipses.length, `${slot.label}@t=${frac}: expected 2 ground ellipses`).toBe(2);
        expect(segs.length, `${slot.label}@t=${frac}: expected rising vitality segments`).toBeGreaterThanOrEqual(6);

        for (const el of ellipses) {
          expect(el.worldRx, `${slot.label}@t=${frac}: rx clamped <= ${slot.maxRx}`).toBeLessThanOrEqual(
            slot.maxRx + 1e-4,
          );
          expect(el.worldRy, `${slot.label}@t=${frac}: ry clamped <= ${slot.maxRx * 0.36}`).toBeLessThanOrEqual(
            slot.maxRx * 0.36 + 1e-4,
          );
          expect(
            el.worldY - el.worldRy,
            `${slot.label}@t=${frac}: ellipse top clears minY=${slot.minY}`,
          ).toBeGreaterThan(slot.minY);
          expect(
            el.worldY + el.worldRy,
            `${slot.label}@t=${frac}: ellipse bottom clears maxY=${slot.maxY}`,
          ).toBeLessThan(slot.maxY);
        }

        for (const seg of segs) {
          const segTop = Math.min(seg.y0, seg.y1);
          const segBottom = Math.max(seg.y0, seg.y1);
          expect(
            segTop,
            `${slot.label}@t=${frac}: vitality tick top (${segTop.toFixed(1)}) clears minY=${slot.minY}`,
          ).toBeGreaterThan(slot.minY);
          expect(
            segBottom,
            `${slot.label}@t=${frac}: vitality tick bottom (${segBottom.toFixed(1)}) clears maxY=${slot.maxY}`,
          ).toBeLessThan(slot.maxY);

          // Also guarantee no geometry intrudes on foePrimaryPlate box (x: 646..914, y: 104..219)
          const segLeft = Math.min(seg.x0, seg.x1);
          const segRight = Math.max(seg.x0, seg.x1);
          const overlapsFoePlate = segRight > 646 && segLeft < 914 && segBottom > 104 && segTop < 219;
          expect(overlapsFoePlate, `${slot.label}@t=${frac}: must never overlap foePrimaryPlate`).toBe(false);
        }
      }
    }
  });

  it('4. guards drawHealRipple cleanly against degenerate non-finite and non-positive StageEffect inputs', () => {
    const degenerateCases: ReadonlyArray<{
      readonly label: string;
      readonly mutate: (eff: InternalStageEffect) => void;
    }> = [
      { label: 'durationMs === 0', mutate: (e) => { e.durationMs = 0; } },
      { label: 'durationMs < 0', mutate: (e) => { e.durationMs = -120; } },
      { label: 'durationMs === NaN', mutate: (e) => { e.durationMs = Number.NaN; } },
      { label: 'ageMs === NaN', mutate: (e) => { e.ageMs = Number.NaN; } },
      { label: 'ageMs === Infinity', mutate: (e) => { e.ageMs = Number.POSITIVE_INFINITY; } },
      { label: 'scale === 0', mutate: (e) => { e.scale = 0; } },
      { label: 'scale < 0', mutate: (e) => { e.scale = -0.5; } },
      { label: 'scale === NaN', mutate: (e) => { e.scale = Number.NaN; } },
      { label: 'x === NaN', mutate: (e) => { e.x = Number.NaN; } },
      { label: 'y === Infinity', mutate: (e) => { e.y = Number.POSITIVE_INFINITY; } },
    ];

    for (const dc of degenerateCases) {
      const dir = new BattleVfxDirector({
        reducedMotion: false,
        reducedStimulus: false,
        maxParticles: 0,
      });
      dir.trigger(makeEvent({ id: `r14_deg_${dc.label}`, kind: 'heal', targetId: 'ally_1', value: 18 }), {
        targetPos: BATTLE_STAGE_SLOTS.allyFront,
      });
      const eff = isolateHealRipple(dir);
      eff.ageMs = 90;
      dc.mutate(eff);

      const rec = createRecorder();
      dir.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      assertCleanCanvas(rec, `degenerate(${dc.label})`);
      expect(rec.paints.length, `degenerate(${dc.label}): must bail early with 0 paints`).toBe(0);
    }
  });

  it('5. keeps zero inline per-frame closures inside drawHealRipple', () => {
    const src = fs.readFileSync(path.resolve(process.cwd(), 'src/render/vfx.ts'), 'utf8');
    const body = extractBalancedMethodBody(src, 'private drawHealRipple(');
    expect(body, 'expected method body for private drawHealRipple(').not.toBeNull();
    expect(body!.length, 'drawHealRipple body must be non-trivial').toBeGreaterThan(80);
    expect(body!, 'drawHealRipple must contain 0 arrow closures').not.toMatch(/=>/);
    expect(body!, 'drawHealRipple must contain 0 function expressions').not.toMatch(/\bfunction\s*\(/);
  });
});

describe('R14 5-Category Audit VFX Fixes — [Audit-V1/V2/V3]', () => {
  it('[Audit-V1][P1] setReducedMotion(true) stamps suppressCoreFlare=true on surviving stageEffects so false->true->false toggle never resurrects #FFF6DF core flares', () => {
    const setupDelayedCrit = (): BattleVfxDirector => {
      const dir = new BattleVfxDirector({
        reducedMotion: false,
        reducedStimulus: false,
        maxParticles: 0,
      });
      // Queue a delayed crit in full mode (flash allowed initially -> suppressCoreFlare === false)
      dir.trigger(
        makeEvent({ id: 'audit_v1_crit', kind: 'crit', sourceId: 'ally_1', targetId: 'foe_1', value: 48 }),
        {
          sourcePos: BATTLE_STAGE_SLOTS.allyFront,
          targetPos: BATTLE_STAGE_SLOTS.foeFront,
          element: 'fire',
          delayMs: 120,
        },
      );
      return dir;
    };

    const dir = setupDelayedCrit();
    const controlDir = setupDelayedCrit();

    const internals = getInternals(dir);
    const preToggleStrikes = internals.stageEffects.filter((fx) => fx.kind === 'strike_arc');
    expect(preToggleStrikes.length).toBeGreaterThanOrEqual(1);
    expect(preToggleStrikes[0]!.suppressCoreFlare).not.toBe(true);

    // Toggle reducedMotion false -> true -> false before the delayed effect fires
    dir.setReducedMotion(true);
    dir.setReducedMotion(false);

    const postToggleEffects = internals.stageEffects;
    expect(
      postToggleEffects.some((fx) => fx.kind === 'impact_flash'),
      'impact_flash must remain purged',
    ).toBe(false);
    const postToggleStrikes = postToggleEffects.filter((fx) => fx.kind === 'strike_arc');
    expect(postToggleStrikes.length).toBeGreaterThanOrEqual(1);
    for (const fx of postToggleEffects) {
      expect(
        fx.suppressCoreFlare,
        `surviving ${fx.kind} must be stamped suppressCoreFlare=true by setReducedMotion(true)`,
      ).toBe(true);
    }

    // Advance 140ms (0.14s) into active window (20ms into the 120ms-delayed crit) and render BOTH directors
    dir.update(0.14);
    controlDir.update(0.14);

    const toggledRec = createRecorder();
    dir.draw(toggledRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');

    const controlRec = createRecorder();
    controlDir.draw(controlRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');

    // Non-hollow proof: surviving strike_arc genuinely renders paints in toggledRec, while control emits #FFF6DF core-flare fill
    expect(toggledRec.paints.length, 'toggled director must actively render surviving strike_arc at t=140ms').toBeGreaterThan(0);
    expect(toggledRec.nonFiniteCalls, 'toggled render: 0 non-finite Canvas2D args').toEqual([]);
    expect(toggledRec.domainViolations, 'toggled render: 0 Canvas2D domain violations').toEqual([]);
    expect(toggledRec.shadowBlurViolations, 'toggled render: 0 shadowBlur').toEqual([]);
    expect(toggledRec.saveDepth(), 'toggled render: balanced save/restore').toBe(0);
    expect(toggledRec.minSaveDepth(), 'toggled render: never underflow save stack').toBeGreaterThanOrEqual(0);

    const isPureWhite = (style: string): boolean => {
      const s = style.trim().toLowerCase().replace(/\s+/g, '');
      return s === '#ffffff' || s === '#fff' || s === 'white' || /^rgba?\(255,255,255/.test(s);
    };
    const isWarmIvory = (style: string): boolean =>
      isForbiddenWhiteOrIvory(style) && !isPureWhite(style);

    const controlIvoryFills = controlRec.fills.filter((p) => isWarmIvory(p.style));
    expect(
      controlIvoryFills.length,
      'untoggled control director must emit #FFF6DF core-flare fill at t=140ms',
    ).toBeGreaterThan(0);

    const toggledIvoryFills = toggledRec.fills.filter((p) => isWarmIvory(p.style));
    expect(
      toggledIvoryFills,
      'toggled director must emit 0 #FFF6DF core-flare fills after false->true->false toggle',
    ).toEqual([]);

    for (const p of toggledRec.paints) {
      expect(isPureWhite(p.style), `toggled render: 0 #FFFFFF (${p.style})`).toBe(false);
    }
    for (const s of toggledRec.strokes) {
      if (isWarmIvory(s.style)) {
        expect(
          s.effectiveAlpha,
          `toggled attenuated #FFF6DF starburst stroke must stay <= 0.25 (got ${s.effectiveAlpha.toFixed(3)})`,
        ).toBeLessThanOrEqual(0.25);
      }
    }
  });

  it('[Audit-V2][P2] scales and positions seal_stamp and weakness_glyph for back-row slots to clear [J]/[K] (>288), back mini-plate (<384), and [2]/[3] badges', () => {
    const slots = [
      {
        label: 'foeBackSlots[0]',
        pos: BATTLE_STAGE_SLOTS.foeBackSlots[0],
        isBackRow: true,
        expectedScale: 0.74,
        minY: 288,
        maxY: 384,
      },
      {
        label: 'foeBackSlots[1]',
        pos: BATTLE_STAGE_SLOTS.foeBackSlots[1],
        isBackRow: true,
        expectedScale: 0.74,
        minY: 288,
        maxY: 384,
      },
      {
        label: 'allyBackSlots[0]',
        pos: BATTLE_STAGE_SLOTS.allyBackSlots[0],
        isBackRow: true,
        expectedScale: 0.74,
        minY: HUD_BANDS.stageRect.y,
        maxY: 274,
      },
      {
        label: 'allyBackSlots[1]',
        pos: BATTLE_STAGE_SLOTS.allyBackSlots[1],
        isBackRow: true,
        expectedScale: 0.74,
        minY: 292,
        maxY: 370,
      },
      {
        label: 'foeFront',
        pos: BATTLE_STAGE_SLOTS.foeFront,
        isBackRow: false,
        expectedScale: 1,
        minY: 219,
        maxY: 382,
      },
    ] as const;

    const cases = [
      { kind: 'seal_stamp', label: '印 +2', value: 2 },
      { kind: 'weakness_glyph', label: '', value: 1 },
    ] as const;

    for (const c of cases) {
      for (const slot of slots) {
        const dir = new BattleVfxDirector({
          reducedMotion: false,
          reducedStimulus: false,
          maxParticles: 0,
        });
        dir.trigger(
          makeEvent({
            id: `audit_v2_${c.kind}_${slot.label}`,
            kind: 'weakness_add',
            sourceId: null,
            targetId: `u_${slot.label}`,
            value: c.value,
            label: c.label,
          }),
          { targetPos: slot.pos },
        );
        const internals = getInternals(dir);
        internals.stageEffects = internals.stageEffects.filter((fx) => fx.kind === c.kind);
        expect(internals.stageEffects.length, `${c.kind} on ${slot.label}`).toBe(1);
        const eff = internals.stageEffects[0]!;
        expect(eff.scale, `${c.kind} on ${slot.label}: scale`).toBeCloseTo(slot.expectedScale, 4);
        expect(eff.isBackRow, `${c.kind} on ${slot.label}: isBackRow`).toBe(slot.isBackRow);

        for (const ageMs of [0, 90, 180]) {
          eff.ageMs = ageMs;
          const rec = createRecorder();
          dir.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
          assertCleanCanvas(rec, `${c.kind}@${slot.label}@age=${ageMs}`);
          const segs = collectAllSegments(rec);
          expect(segs.length, `${c.kind}@${slot.label}@age=${ageMs}: must emit geometry`).toBeGreaterThan(0);
          for (const seg of segs) {
            const top = Math.min(seg.y0, seg.y1);
            const bottom = Math.max(seg.y0, seg.y1);
            expect(
              top,
              `${c.kind}@${slot.label}@age=${ageMs}: top ${top.toFixed(1)} must clear minY=${slot.minY}`,
            ).toBeGreaterThan(slot.minY);
            expect(
              bottom,
              `${c.kind}@${slot.label}@age=${ageMs}: bottom ${bottom.toFixed(1)} must clear maxY=${slot.maxY}`,
            ).toBeLessThan(slot.maxY);
          }
        }
      }
    }
  });

  it('[Audit-V3][P2] scales and clamps ember_flare (ember_recoil and 烬 weakness) for back-row slots to clear [J]/[K], mini-plate, and [2]/[3] badges', () => {
    const slots = [
      {
        label: 'foeBackSlots[0]',
        pos: BATTLE_STAGE_SLOTS.foeBackSlots[0],
        isBackRow: true,
        maxRx: 42,
        minY: 288,
        maxY: 384,
      },
      {
        label: 'allyBackSlots[0]',
        pos: BATTLE_STAGE_SLOTS.allyBackSlots[0],
        isBackRow: true,
        maxRx: 42,
        minY: HUD_BANDS.stageRect.y,
        maxY: 274,
      },
      {
        label: 'allyBackSlots[1]',
        pos: BATTLE_STAGE_SLOTS.allyBackSlots[1],
        isBackRow: true,
        maxRx: 42,
        minY: 292,
        maxY: 370,
      },
      {
        label: 'allyFront',
        pos: BATTLE_STAGE_SLOTS.allyFront,
        isBackRow: false,
        maxRx: 66,
        minY: 219,
        maxY: 382,
      },
    ] as const;

    const triggers = [
      {
        name: 'ember_recoil',
        ev: makeEvent({ id: 'v3_rec', kind: 'ember_recoil', sourceId: 'u', targetId: 'u', value: 12, label: '燃血 -12' }),
        expectedFrontScale: 1.1,
      },
      {
        name: 'ember_weakness',
        ev: makeEvent({ id: 'v3_wk', kind: 'weakness_add', sourceId: null, targetId: 'u', value: 1, label: '烬 +1' }),
        expectedFrontScale: 0.85,
      },
    ] as const;

    for (const trig of triggers) {
      for (const slot of slots) {
        const dir = new BattleVfxDirector({
          reducedMotion: false,
          reducedStimulus: false,
          maxParticles: 0,
        });
        dir.trigger(trig.ev, { targetPos: slot.pos });
        const internals = getInternals(dir);
        internals.stageEffects = internals.stageEffects.filter((fx) => fx.kind === 'ember_flare');
        expect(internals.stageEffects.length, `${trig.name} on ${slot.label}`).toBe(1);
        const eff = internals.stageEffects[0]!;
        const expectedScale = trig.expectedFrontScale * (slot.isBackRow ? 0.74 : 1);
        expect(eff.scale, `${trig.name} on ${slot.label}: scale`).toBeCloseTo(expectedScale, 4);
        expect(eff.isBackRow, `${trig.name} on ${slot.label}: isBackRow`).toBe(slot.isBackRow);

        for (const frac of [0.2, 0.7, 0.88]) {
          eff.ageMs = eff.durationMs * frac;
          const rec = createRecorder();
          dir.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
          assertCleanCanvas(rec, `${trig.name}@${slot.label}@t=${frac}`);

          const ellipses = collectAllEllipses(rec);
          const segs = collectAllSegments(rec);
          expect(ellipses.length, `${trig.name}@${slot.label}@t=${frac}: ellipse`).toBe(1);
          expect(segs.length, `${trig.name}@${slot.label}@t=${frac}: spire+sparks`).toBeGreaterThan(0);

          for (const el of ellipses) {
            expect(el.worldRx, `${trig.name}@${slot.label}@t=${frac}: rx <= ${slot.maxRx}`).toBeLessThanOrEqual(
              slot.maxRx + 1e-4,
            );
            expect(
              el.worldY - el.worldRy,
              `${trig.name}@${slot.label}@t=${frac}: ellipse top clears minY=${slot.minY}`,
            ).toBeGreaterThan(slot.minY);
            expect(
              el.worldY + el.worldRy,
              `${trig.name}@${slot.label}@t=${frac}: ellipse bottom clears maxY=${slot.maxY}`,
            ).toBeLessThan(slot.maxY);
          }
          for (const seg of segs) {
            const top = Math.min(seg.y0, seg.y1);
            const bottom = Math.max(seg.y0, seg.y1);
            expect(
              top,
              `${trig.name}@${slot.label}@t=${frac}: spire/spark top (${top.toFixed(1)}) clears minY=${slot.minY}`,
            ).toBeGreaterThan(slot.minY);
            expect(
              bottom,
              `${trig.name}@${slot.label}@t=${frac}: spire/spark bottom (${bottom.toFixed(1)}) clears maxY=${slot.maxY}`,
            ).toBeLessThan(slot.maxY);
          }
        }
      }
    }
  });
});
