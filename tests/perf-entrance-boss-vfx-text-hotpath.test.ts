import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

const withAlphaProbe = vi.hoisted(() => ({ calls: 0 }));

vi.mock('../src/render/palette', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/render/palette')>();
  return {
    ...actual,
    withAlpha: (hex: string, alpha: number): string => {
      withAlphaProbe.calls += 1;
      return actual.withAlpha(hex, alpha);
    },
  };
});

import { findForbiddenTerm } from '../src/data/index';
import { BattleEntranceDirector } from '../src/render/battleEntrance';
import {
  BossStageDirector,
  drawBossEntranceWarning,
  drawBossHudBar,
  resolveBossHudLayout,
  type BossStageHudView,
} from '../src/render/bossStage';
import { BATTLE_STAGE_SLOTS, VIEWPORT } from '../src/render/coords';
import { PALETTE } from '../src/render/palette';
import { BattleVfxDirector } from '../src/render/vfx';
import type { BattleEventKind, BattleEventView } from '../src/ui/viewModel';

interface Matrix2D {
  readonly a: number;
  readonly b: number;
  readonly c: number;
  readonly d: number;
  readonly e: number;
  readonly f: number;
}

interface MockGradient {
  readonly kind: 'linear' | 'radial';
  readonly coords: string;
  readonly stops: string[];
  addColorStop(offset: number, color: string): void;
}

type PaintStyle = string | MockGradient;

interface SavedCanvasState {
  readonly m: Matrix2D;
  readonly fillStyle: PaintStyle;
  readonly strokeStyle: PaintStyle;
  readonly lineWidth: number;
  readonly lineCap: CanvasLineCap;
  readonly lineJoin: CanvasLineJoin;
  readonly miterLimit: number;
  readonly globalAlpha: number;
  readonly font: string;
  readonly textAlign: CanvasTextAlign;
  readonly textBaseline: CanvasTextBaseline;
  readonly lineDash: readonly number[];
}

interface MeasureRecord {
  readonly text: string;
  readonly font: string;
}

type MeasureFailureMode = 'normal' | 'nan' | 'infinity' | 'zero' | 'negative' | 'throw';

interface InstrumentedCanvas {
  readonly ctx: CanvasRenderingContext2D;
  readonly paintOps: string[];
  readonly measureCalls: MeasureRecord[];
  readonly nonFinite: string[];
  fontGetCount: number;
  fontSetCount: number;
  saveCount: number;
  restoreCount: number;
  translateCount: number;
  rotateCount: number;
  setLineDashCount: number;
  setMeasureMode(mode: MeasureFailureMode): void;
  resetCounts(): void;
  getSaveDepth(): number;
  getMinSaveDepth(): number;
  getStateSnapshot(): SavedCanvasState;
  digest(): string;
}

function fmt(n: number, digits = 3): string {
  return Number.isFinite(n) ? (Math.abs(n) < 5e-7 ? 0 : n).toFixed(digits) : String(n);
}

function xformPt(m: Matrix2D, x: number, y: number): string {
  return `${fmt(m.a * x + m.c * y + m.e)},${fmt(m.b * x + m.d * y + m.f)}`;
}

function styleKey(style: PaintStyle): string {
  if (typeof style === 'string') {
    return style;
  }
  return `${style.kind}G(${style.coords}|${style.stops.join(',')})`;
}

function createInstrumentedCanvas(options?: {
  readonly matrix?: Matrix2D;
  readonly omitMeasureText?: boolean;
  readonly omitSetLineDash?: boolean;
  readonly throwOnFontGet?: boolean;
  readonly widthScale?: number;
}): InstrumentedCanvas {
  const paintOps: string[] = [];
  const measureCalls: MeasureRecord[] = [];
  const nonFinite: string[] = [];
  let m: Matrix2D = options?.matrix ?? { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };
  let fillStyle: PaintStyle = PALETTE.inkDeep;
  let strokeStyle: PaintStyle = PALETTE.inkDeep;
  let lineWidth = 1;
  let lineCap: CanvasLineCap = 'butt';
  let lineJoin: CanvasLineJoin = 'miter';
  let miterLimit = 10;
  let globalAlpha = 1;
  let font = '14px sans-serif';
  let textAlign: CanvasTextAlign = 'start';
  let textBaseline: CanvasTextBaseline = 'alphabetic';
  let lineDash: number[] = [];
  let saveDepth = 0;
  let minSaveDepth = 0;
  let pathSegs: string[] = [];
  let measureMode: MeasureFailureMode = 'normal';
  const widthScale = options?.widthScale ?? 1;
  const stack: SavedCanvasState[] = [];

  const checkNums = (op: string, nums: readonly number[]): void => {
    for (let i = 0; i < nums.length; i += 1) {
      if (!Number.isFinite(nums[i])) {
        nonFinite.push(`${op}[${i}]=${String(nums[i])}`);
      }
    }
  };

  const snap = (): SavedCanvasState => ({
    m: { ...m },
    fillStyle,
    strokeStyle,
    lineWidth,
    lineCap,
    lineJoin,
    miterLimit,
    globalAlpha,
    font,
    textAlign,
    textBaseline,
    lineDash: [...lineDash],
  });

  const rec: InstrumentedCanvas = {
    ctx: null as unknown as CanvasRenderingContext2D,
    paintOps,
    measureCalls,
    nonFinite,
    fontGetCount: 0,
    fontSetCount: 0,
    saveCount: 0,
    restoreCount: 0,
    translateCount: 0,
    rotateCount: 0,
    setLineDashCount: 0,
    setMeasureMode(next: MeasureFailureMode): void {
      measureMode = next;
    },
    resetCounts(): void {
      measureCalls.length = 0;
      rec.fontGetCount = 0;
      rec.fontSetCount = 0;
      rec.saveCount = 0;
      rec.restoreCount = 0;
      rec.translateCount = 0;
      rec.rotateCount = 0;
      rec.setLineDashCount = 0;
    },
    getSaveDepth: () => saveDepth,
    getMinSaveDepth: () => minSaveDepth,
    getStateSnapshot: snap,
    digest: () =>
      crypto.createHash('sha256').update(paintOps.join('\n')).digest('hex').slice(0, 24),
  };

  const makeGrad = (kind: 'linear' | 'radial', coords: readonly number[]): MockGradient => {
    checkNums(`${kind}Gradient`, coords);
    const stops: string[] = [];
    return {
      kind,
      coords: coords.map((v) => fmt(v, 2)).join(','),
      stops,
      addColorStop(offset: number, color: string): void {
        checkNums('addColorStop', [offset]);
        stops.push(`${fmt(offset, 2)}:${color}`);
      },
    };
  };

  const ctxObj: Record<string, unknown> = {
    get fillStyle(): PaintStyle {
      return fillStyle;
    },
    set fillStyle(v: PaintStyle) {
      fillStyle = v;
    },
    get strokeStyle(): PaintStyle {
      return strokeStyle;
    },
    set strokeStyle(v: PaintStyle) {
      strokeStyle = v;
    },
    get lineWidth(): number {
      return lineWidth;
    },
    set lineWidth(v: number) {
      checkNums('lineWidth', [v]);
      lineWidth = v;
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
      checkNums('miterLimit', [v]);
      miterLimit = v;
    },
    get globalAlpha(): number {
      return globalAlpha;
    },
    set globalAlpha(v: number) {
      checkNums('globalAlpha', [v]);
      globalAlpha = v;
    },
    get font(): string {
      rec.fontGetCount += 1;
      if (options?.throwOnFontGet) {
        throw new Error('injected ctx.font getter error');
      }
      return font;
    },
    set font(v: string) {
      rec.fontSetCount += 1;
      font = v;
    },
    get textAlign(): CanvasTextAlign {
      return textAlign;
    },
    set textAlign(v: CanvasTextAlign) {
      textAlign = v;
    },
    get textBaseline(): CanvasTextBaseline {
      return textBaseline;
    },
    set textBaseline(v: CanvasTextBaseline) {
      textBaseline = v;
    },
    save(): void {
      saveDepth += 1;
      rec.saveCount += 1;
      stack.push(snap());
    },
    restore(): void {
      saveDepth -= 1;
      rec.restoreCount += 1;
      if (saveDepth < minSaveDepth) {
        minSaveDepth = saveDepth;
      }
      const p = stack.pop();
      if (p !== undefined) {
        ({
          m,
          fillStyle,
          strokeStyle,
          lineWidth,
          lineCap,
          lineJoin,
          miterLimit,
          globalAlpha,
          font,
          textAlign,
          textBaseline,
        } = p);
        lineDash = [...p.lineDash];
      }
    },
    translate(tx: number, ty: number): void {
      checkNums('translate', [tx, ty]);
      rec.translateCount += 1;
      m = {
        a: m.a,
        b: m.b,
        c: m.c,
        d: m.d,
        e: m.a * tx + m.c * ty + m.e,
        f: m.b * tx + m.d * ty + m.f,
      };
    },
    scale(sx: number, sy: number): void {
      checkNums('scale', [sx, sy]);
      m = { a: m.a * sx, b: m.b * sx, c: m.c * sy, d: m.d * sy, e: m.e, f: m.f };
    },
    rotate(rad: number): void {
      checkNums('rotate', [rad]);
      rec.rotateCount += 1;
      const c = Math.cos(rad);
      const s = Math.sin(rad);
      m = {
        a: m.a * c + m.c * s,
        b: m.b * c + m.d * s,
        c: m.c * c - m.a * s,
        d: m.d * c - m.b * s,
        e: m.e,
        f: m.f,
      };
    },
    getTransform(): Matrix2D {
      return { ...m };
    },
    setTransform(a: number, b: number, c: number, d: number, e: number, f: number): void {
      checkNums('setTransform', [a, b, c, d, e, f]);
      m = { a, b, c, d, e, f };
    },
    beginPath(): void {
      pathSegs = [];
    },
    closePath(): void {
      pathSegs.push('Z');
    },
    moveTo(x: number, y: number): void {
      checkNums('moveTo', [x, y]);
      pathSegs.push(`M${xformPt(m, x, y)}`);
    },
    lineTo(x: number, y: number): void {
      checkNums('lineTo', [x, y]);
      pathSegs.push(`L${xformPt(m, x, y)}`);
    },
    quadraticCurveTo(cpx: number, cpy: number, x: number, y: number): void {
      checkNums('quadraticCurveTo', [cpx, cpy, x, y]);
      pathSegs.push(`Q${xformPt(m, cpx, cpy)}:${xformPt(m, x, y)}`);
    },
    bezierCurveTo(
      x1: number,
      y1: number,
      x2: number,
      y2: number,
      x: number,
      y: number,
    ): void {
      checkNums('bezierCurveTo', [x1, y1, x2, y2, x, y]);
      pathSegs.push(`C${xformPt(m, x1, y1)}:${xformPt(m, x2, y2)}:${xformPt(m, x, y)}`);
    },
    arc(x: number, y: number, r: number, sa: number, ea: number): void {
      checkNums('arc', [x, y, r, sa, ea]);
      pathSegs.push(`A${xformPt(m, x, y)}:${fmt(r * Math.hypot(m.a, m.b))}:${fmt(sa)}:${fmt(ea)}`);
    },
    ellipse(
      x: number,
      y: number,
      rx: number,
      ry: number,
      rot: number,
      sa: number,
      ea: number,
    ): void {
      checkNums('ellipse', [x, y, rx, ry, rot, sa, ea]);
      pathSegs.push(`E${xformPt(m, x, y)}:${fmt(rx)}:${fmt(ry)}:${fmt(rot)}:${fmt(sa)}:${fmt(ea)}`);
    },
    rect(x: number, y: number, w: number, h: number): void {
      checkNums('rect', [x, y, w, h]);
      pathSegs.push(`R${xformPt(m, x, y)}:${xformPt(m, x + w, y + h)}`);
    },
    clip(): void {
      paintOps.push(`CL|${pathSegs.join(';')}`);
    },
    fill(): void {
      paintOps.push(`F|${styleKey(fillStyle)}|a=${fmt(globalAlpha, 4)}|${pathSegs.join(';')}`);
    },
    stroke(): void {
      paintOps.push(
        `S|${styleKey(strokeStyle)}|a=${fmt(globalAlpha, 4)}|w=${fmt(lineWidth, 3)}|c=${lineCap}|j=${lineJoin}|ml=${fmt(miterLimit, 2)}|d=${lineDash.join(',')}|${pathSegs.join(';')}`,
      );
    },
    fillRect(x: number, y: number, w: number, h: number): void {
      checkNums('fillRect', [x, y, w, h]);
      paintOps.push(
        `FR|${styleKey(fillStyle)}|a=${fmt(globalAlpha, 4)}|${xformPt(m, x, y)}->${xformPt(m, x + w, y + h)}`,
      );
    },
    strokeRect(x: number, y: number, w: number, h: number): void {
      checkNums('strokeRect', [x, y, w, h]);
      paintOps.push(
        `SR|${styleKey(strokeStyle)}|a=${fmt(globalAlpha, 4)}|w=${fmt(lineWidth, 3)}|${xformPt(m, x, y)}->${xformPt(m, x + w, y + h)}`,
      );
    },
    strokeText(text: string, x: number, y: number, maxW?: number): void {
      checkNums('strokeText', maxW !== undefined ? [x, y, maxW] : [x, y]);
      paintOps.push(
        `ST|${text}|${xformPt(m, x, y)}|sc=${fmt(m.a, 4)},${fmt(m.d, 4)}|mw=${maxW !== undefined ? fmt(maxW, 2) : '-'}|f=${font}|ta=${textAlign}|tb=${textBaseline}|${styleKey(strokeStyle)}|w=${fmt(lineWidth, 3)}|c=${lineCap}|j=${lineJoin}|ml=${fmt(miterLimit, 2)}|a=${fmt(globalAlpha, 4)}`,
      );
    },
    fillText(text: string, x: number, y: number, maxW?: number): void {
      checkNums('fillText', maxW !== undefined ? [x, y, maxW] : [x, y]);
      paintOps.push(
        `FT|${text}|${xformPt(m, x, y)}|sc=${fmt(m.a, 4)},${fmt(m.d, 4)}|mw=${maxW !== undefined ? fmt(maxW, 2) : '-'}|f=${font}|ta=${textAlign}|tb=${textBaseline}|${styleKey(fillStyle)}|a=${fmt(globalAlpha, 4)}`,
      );
    },
    createLinearGradient(x0: number, y0: number, x1: number, y1: number): MockGradient {
      return makeGrad('linear', [x0, y0, x1, y1]);
    },
    createRadialGradient(
      x0: number,
      y0: number,
      r0: number,
      x1: number,
      y1: number,
      r1: number,
    ): MockGradient {
      return makeGrad('radial', [x0, y0, r0, x1, y1, r1]);
    },
    drawImage(): void {},
  };

  if (!options?.omitSetLineDash) {
    ctxObj.setLineDash = (segs: readonly number[]): void => {
      checkNums('setLineDash', segs);
      rec.setLineDashCount += 1;
      lineDash = [...segs];
    };
  }

  if (!options?.omitMeasureText) {
    ctxObj.measureText = (text: string): TextMetrics => {
      measureCalls.push({ text, font });
      if (measureMode === 'throw') {
        throw new Error('injected measureText failure');
      }
      if (measureMode === 'nan') {
        return { width: Number.NaN } as TextMetrics;
      }
      if (measureMode === 'infinity') {
        return { width: Number.POSITIVE_INFINITY } as TextMetrics;
      }
      if (measureMode === 'zero') {
        return { width: 0 } as TextMetrics;
      }
      if (measureMode === 'negative') {
        return { width: -8 } as TextMetrics;
      }
      const pxMatch = /(\d+(?:\.\d+)?)px/.exec(font);
      const px = pxMatch ? Number(pxMatch[1]) : 16;
      let units = 0;
      for (let i = 0; i < text.length; i += 1) {
        units += text.charCodeAt(i) > 0x2e7f ? 1.0 : 0.62;
      }
      return { width: Math.round(units * px * widthScale * 10) / 10 } as TextMetrics;
    };
  }

  Object.defineProperty(rec, 'ctx', { value: ctxObj as unknown as CanvasRenderingContext2D });
  return rec;
}

function makeBossHudView(climax: boolean, overrides: Partial<BossStageHudView> = {}): BossStageHudView {
  return {
    archetypeId: climax ? 'f5_warden_brazier' : 'f3_abyss',
    bossName: climax ? '炉烬兽' : '渊蚀兽',
    bossTitle: climax ? '镇渊古炉' : '渊蚀守坛',
    clan: climax ? 'ember' : 'corrode',
    element: climax ? 'fire' : 'water',
    hp: climax ? 120 : 96,
    maxHp: climax ? 420 : 140,
    shield: 25,
    phase: climax ? 3 : 1,
    maxPhases: climax ? 3 : 2,
    phaseTitle: climax ? '终夜融炉' : '渊潮凝盾',
    phaseThresholdsBp: climax ? [6500, 3000] : [5000],
    weakness: 2,
    enrageStacks: climax ? 2 : 0,
    effectiveHostility: 25,
    statuses: [
      { id: 'vulnerable', label: '易伤', stacks: 1 },
      { id: 'charge_lock', label: '封能', stacks: 1 },
    ],
    isSelectedTarget: true,
    hasLivingAdds: true,
    intentSummary: null,
    charge: {
      ultimateId: climax ? 'brazier_cataclysm' : 'abyss_deluge',
      ultimateName: climax ? '破晓熔灾' : '渊潮覆坛',
      element: climax ? 'fire' : 'water',
      remainingTurns: 1,
      interruptLabel: climax ? '任一打断：水行命中 或 施弱至≥2 或 施加封能' : '打断：击破护盾',
      targetSummary: '全阵',
      targetRow: 'all',
      estimatedPower: 38,
      pierceShield: climax,
    },
    ...overrides,
  };
}

function makeVfxEvent(
  id: string,
  kind: BattleEventKind,
  opts?: Partial<Omit<BattleEventView, 'id' | 'kind'>>,
): BattleEventView {
  return {
    id,
    kind,
    sourceId: opts?.sourceId !== undefined ? opts.sourceId : 'a1',
    targetId: opts?.targetId !== undefined ? opts.targetId : 'f1',
    value: opts?.value !== undefined ? opts.value : 42,
    effectiveness: opts?.effectiveness !== undefined ? opts.effectiveness : null,
    label: opts?.label ?? '',
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('Entrance, BossStage, & VFX Text-Measure and Hot-Path Optimizations', () => {
  it('1. battleEntrance.ts: drops measureText to 1 per unique (font, text) across 60+ frames and repeated entrances (>=95% reduction), 0 ctx.font getter reads, 0 Map mutation on hit, and cuts wipe save/restore by >85%', () => {
    const rec = createInstrumentedCanvas({ throwOnFontGet: true });
    const director = new BattleEntranceDirector();

    // 60 arrive frames across multiple battle entrances sharing the same title + subtitle
    let totalArriveDraws = 0;
    for (let run = 0; run < 6; run += 1) {
      director.start({
        isBoss: false,
        reducedMotion: false,
        enemyWorldPos: { x: 10, y: 6 },
        playerWorldPos: { x: 6, y: 4 },
        enemyName: '苔蚀幼傀',
        roundLabel: '第 1 回合',
        seed: 4201 + run,
      });
      director.update(0.62); // arrive phase with bannerAlpha > 0.5
      for (let f = 0; f < 10; f += 1) {
        director.drawOverlay(rec.ctx, VIEWPORT.width, VIEWPORT.height);
        totalArriveDraws += 1;
        director.update(0.012);
      }
    }

    // 60 arrive banner frames x 2 text measurements = 120 uncached calls -> 2 cached calls (98.3% reduction!)
    expect(totalArriveDraws).toBe(60);
    expect(rec.measureCalls).toHaveLength(2);
    expect(rec.measureCalls.length / (totalArriveDraws * 2)).toBeLessThanOrEqual(0.05);
    expect(rec.fontGetCount).toBe(0);
    expect(rec.getSaveDepth()).toBe(0);
    expect(rec.nonFinite).toEqual([]);

    // Warm re-entrance: 0 measureText, 0 Map.delete, 0 Map.set, 0 withAlpha during arrive banner!
    const mapDeleteSpy = vi.spyOn(Map.prototype, 'delete');
    const mapSetSpy = vi.spyOn(Map.prototype, 'set');
    rec.resetCounts();
    withAlphaProbe.calls = 0;
    director.start({
      isBoss: false,
      reducedMotion: false,
      enemyWorldPos: { x: 10, y: 6 },
      playerWorldPos: { x: 6, y: 4 },
      enemyName: '苔蚀幼傀',
      roundLabel: '第 1 回合',
      seed: 4299,
    });
    director.update(0.64);
    for (let f = 0; f < 10; f += 1) {
      director.drawOverlay(rec.ctx, VIEWPORT.width, VIEWPORT.height);
      director.update(0.01);
    }
    expect(rec.measureCalls).toHaveLength(0);
    expect(rec.fontGetCount).toBe(0);
    expect(rec.fontSetCount).toBe(20); // strictly 2 per frame (title + subtitle draw), down from 4!
    expect(mapDeleteSpy).not.toHaveBeenCalled();
    expect(mapSetSpy).not.toHaveBeenCalled();
    expect(withAlphaProbe.calls).toBe(0);

    // prewarm() warms boss entrance banner cache -> subsequent boss entrance performs 0 measureText calls!
    const prewarmRec = createInstrumentedCanvas({ throwOnFontGet: true });
    const prewarmDir = new BattleEntranceDirector();
    prewarmDir.prewarm(prewarmRec.ctx, VIEWPORT.width, VIEWPORT.height);
    prewarmRec.resetCounts();

    prewarmDir.start({
      isBoss: true,
      reducedMotion: false,
      enemyWorldPos: { x: 10, y: 6 },
      playerWorldPos: { x: 6, y: 4 },
      enemyName: '镇碑兽尊',
      seed: 9001,
    });
    for (let i = 0; i < 120 && prewarmDir.isActive(); i += 1) {
      prewarmDir.drawExploreAlert(prewarmRec.ctx, 760, 310, 48, VIEWPORT.width, VIEWPORT.height);
      prewarmDir.drawOverlay(prewarmRec.ctx, VIEWPORT.width, VIEWPORT.height);
      prewarmDir.update(0.016);
    }
    expect(prewarmRec.measureCalls).toHaveLength(0);
    expect(prewarmRec.fontGetCount).toBe(0);
    // Unmodified HEAD=9521a203 boss entrance used save=791, rotate=678; now save<=120 and rotate=0!
    expect(prewarmRec.saveCount).toBeLessThanOrEqual(120);
    expect(prewarmRec.restoreCount).toBe(prewarmRec.saveCount);
    expect(prewarmRec.rotateCount).toBe(0);
    expect(prewarmRec.getSaveDepth()).toBe(0);
  });

  it('2. bossStage.ts & vfx.ts: execute 0 measureText calls, 0 ctx.font getter reads, and 0 Map.delete/Map.set LRU mutations on warm frames', () => {
    // --- Part A: bossStage.ts ---
    const bossRec = createInstrumentedCanvas({ throwOnFontGet: true });
    const climaxHud = makeBossHudView(true);
    const bossDir = new BossStageDirector();
    bossDir.triggerPhaseChange({
      fromPhase: 1,
      toPhase: 2,
      phaseTitle: '赤炉焚渊',
      detailTag: '护盾 +24 · 速度 +2',
      seed: 19,
    });
    bossDir.triggerElementShift({
      fromElement: 'metal',
      toElement: 'fire',
      bossPos: BATTLE_STAGE_SLOTS.foeFront,
      seed: 23,
    });
    bossDir.update(60);

    // Cold frame 1 warms cache
    drawBossHudBar(bossRec.ctx, climaxHud, 0.1, false, 1280);
    drawBossEntranceWarning(bossRec.ctx, 'f5_warden_brazier', 0.1, false, 1280, 720, 0.9);
    bossDir.drawOverlay(bossRec.ctx, 1280, 720);
    expect(bossRec.measureCalls.length).toBeGreaterThan(0);
    expect(bossRec.fontGetCount).toBe(0);

    // Warm frames: 0 measureText, 0 ctx.font getter, 0 Map.delete, 0 Map.set, 0 withAlpha, 0 rotate
    const mapDeleteSpy = vi.spyOn(Map.prototype, 'delete');
    const mapSetSpy = vi.spyOn(Map.prototype, 'set');
    bossRec.resetCounts();
    withAlphaProbe.calls = 0;

    for (let f = 1; f <= 60; f += 1) {
      drawBossHudBar(bossRec.ctx, climaxHud, 0.1 + f * 0.016, false, 1280);
      drawBossEntranceWarning(bossRec.ctx, 'f5_warden_brazier', 0.1 + f * 0.016, false, 1280, 720, 0.9);
      bossDir.drawOverlay(bossRec.ctx, 1280, 720);
    }

    expect(bossRec.measureCalls).toHaveLength(0);
    expect(bossRec.fontGetCount).toBe(0);
    expect(mapDeleteSpy).not.toHaveBeenCalled();
    expect(mapSetSpy).not.toHaveBeenCalled();
    expect(withAlphaProbe.calls).toBe(0);
    expect(bossRec.rotateCount).toBe(0);
    expect(bossRec.getSaveDepth()).toBe(0);

    // --- Part B: vfx.ts ---
    mapDeleteSpy.mockClear();
    mapSetSpy.mockClear();
    const vfxRec = createInstrumentedCanvas({ throwOnFontGet: true });
    const vfxDir = new BattleVfxDirector({ maxVisibleCallouts: 24 });

    // Warm callout + boss_intro text measurements on frame 1
    vfxDir.trigger(makeVfxEvent('warm-hit', 'hit', { value: 42 }), {
      targetPos: BATTLE_STAGE_SLOTS.foeFront,
      element: 'fire',
    });
    vfxDir.trigger(makeVfxEvent('warm-boss', 'boss_intro', { sourceId: null, targetId: null, value: null, label: '渊蚀守坛' }));
    vfxDir.update(0.42);
    vfxDir.draw(vfxRec.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
    expect(vfxRec.measureCalls.length).toBeGreaterThanOrEqual(2);
    expect(vfxRec.fontGetCount).toBe(0);

    // Respawn identical callouts + boss_intro 60 times (forcing drawCallout & drawBossIntro into measureTextWidthSafe cache!)
    vfxRec.resetCounts();
    for (let i = 0; i < 60; i += 1) {
      vfxDir.clear();
      vfxDir.trigger(makeVfxEvent(`hit-${i}`, 'hit', { value: 42 }), {
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'fire',
      });
      vfxDir.trigger(
        makeVfxEvent(`boss-${i}`, 'boss_intro', {
          sourceId: null,
          targetId: null,
          value: null,
          label: '渊蚀守坛',
        }),
      );
      vfxDir.update(0.42);

      // Spy ONLY across draw() so trigger()'s hit-flash Maps are excluded
      mapDeleteSpy.mockClear();
      mapSetSpy.mockClear();
      vfxDir.draw(vfxRec.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
      expect(mapDeleteSpy).not.toHaveBeenCalled();
      expect(mapSetSpy).not.toHaveBeenCalled();
    }

    expect(vfxRec.measureCalls).toHaveLength(0);
    expect(vfxRec.fontGetCount).toBe(0);
    expect(vfxRec.getSaveDepth()).toBe(0);
  });

  it('[Audit-K2 & K4] matches resolveBossHudLayout for fractional 0 < vw < 1 and skips ctx.save/restore in drawShards when all active shards are culled', () => {
    // [K2] Fractional 0 < viewportWidth < 1 must match resolveBossHudLayout(0.5) (compact width=280), NOT desktop width=700
    const expectedLayout = resolveBossHudLayout(0.5);
    expect(expectedLayout.width).toBe(280);
    const hudRec = createInstrumentedCanvas({ throwOnFontGet: true });
    const climaxHud = makeBossHudView(false);
    drawBossHudBar(hudRec.ctx, climaxHud, 0.25, false, 0.5);
    const panelFillOp = hudRec.paintOps.find((op) => op.startsWith('F|'));
    expect(panelFillOp).toBeDefined();
    expect(
      panelFillOp,
      '[K2] drawBossHudBar(vw=0.5) must use compact width=280 matching resolveBossHudLayout(0.5)',
    ).not.toContain('L940.000');
    expect(panelFillOp).toContain(`L${expectedLayout.x + expectedLayout.width}.000`);

    // [K4] Tail frame where activeShards > 0 but every shard has alpha <= 0.02 -> 0 ctx.save() / ctx.restore() in drawShards
    const shardDir = new BossStageDirector();
    shardDir.triggerElementShift({
      fromElement: 'metal',
      toElement: 'fire',
      bossPos: BATTLE_STAGE_SLOTS.foeFront,
      seed: 77,
    });
    const dirAccess = shardDir as unknown as {
      shards: Array<{ active: boolean; ageMs: number; durMs: number; size: number }>;
      activeShards: number;
      drawShards(ctx: CanvasRenderingContext2D): void;
    };
    expect(dirAccess.activeShards).toBeGreaterThan(0);
    for (const sh of dirAccess.shards) {
      if (sh.active) {
        sh.durMs = 1000;
        sh.ageMs = 990;
      }
    }
    const shardRec = createInstrumentedCanvas({ throwOnFontGet: true });
    dirAccess.drawShards(shardRec.ctx);
    expect(
      shardRec.saveCount,
      '[K4] drawShards must emit 0 ctx.save() when all active shards are culled',
    ).toBe(0);
    expect(shardRec.restoreCount).toBe(0);
  });

  it('[Audit-N3] cold drawBossEntranceWarning with empty archetypeId renders FALLBACK_ENTRY copy instead of blank strings', async () => {
    vi.resetModules();
    const freshBossStage = await import('../src/render/bossStage');
    const rec = createInstrumentedCanvas({ throwOnFontGet: true });
    freshBossStage.drawBossEntranceWarning(rec.ctx, '', 0, false, VIEWPORT.width, VIEWPORT.height, 1);
    const hasFallbackTag = rec.paintOps.some((op) => op.includes('镇守首领'));
    const hasFallbackWarn = rec.paintOps.some((op) => op.includes('蓄力蓄势'));
    expect(
      hasFallbackTag,
      '[N3] cold strCache.entArch sentinel must not match empty archetypeId ""',
    ).toBe(true);
    expect(hasFallbackWarn).toBe(true);
  });

  it('3. enforces bounded eviction at cap (256), distinct-font isolation, distinct-ctx WeakMap isolation, and throwing/non-finite/missing measureText fallback across all 3 modules', () => {
    // --- Part A: battleEntrance.ts ---
    const entDir = new BattleEntranceDirector();
    const entC1 = createInstrumentedCanvas({ throwOnFontGet: true, widthScale: 1 });
    const entC2 = createInstrumentedCanvas({ throwOnFontGet: true, widthScale: 1.5 });

    // Distinct-font isolation: exact same string as normal 24px title vs boss 26px title vs 14px subtitle
    entDir.start({
      isBoss: false,
      reducedMotion: false,
      enemyWorldPos: { x: 8, y: 5 },
      playerWorldPos: { x: 5, y: 5 },
      roundLabel: '测试同文',
      enemyName: '测试同文',
      seed: 1,
    });
    entDir.update(0.65);
    entDir.drawOverlay(entC1.ctx, VIEWPORT.width, VIEWPORT.height);
    expect(entC1.measureCalls).toHaveLength(2);
    expect(entC1.measureCalls[0]!.font).not.toBe(entC1.measureCalls[1]!.font);

    entDir.start({
      isBoss: true,
      reducedMotion: false,
      enemyWorldPos: { x: 8, y: 5 },
      playerWorldPos: { x: 5, y: 5 },
      roundLabel: '测试同文',
      enemyName: '测试同文',
      seed: 2,
    });
    entDir.update(1.0);
    entDir.drawOverlay(entC1.ctx, VIEWPORT.width, VIEWPORT.height);
    // Boss 26px title is a 3rd distinct font (+1), while 14px subtitle hits cache (+0)!
    expect(entC1.measureCalls).toHaveLength(3);
    expect(new Set(entC1.measureCalls.map((c) => c.font)).size).toBe(3);

    // Distinct-ctx WeakMap isolation
    entDir.drawOverlay(entC2.ctx, VIEWPORT.width, VIEWPORT.height);
    expect(entC2.measureCalls).toHaveLength(2);
    expect(entC1.measureCalls).toHaveLength(3);

    // Eviction at cap MAX_TEXT_WIDTH_CACHE = 256 on fresh ctx
    const entCapRec = createInstrumentedCanvas({ throwOnFontGet: true });
    for (let i = 1; i <= 256; i += 1) {
      entDir.start({
        isBoss: false,
        reducedMotion: false,
        enemyWorldPos: { x: 8, y: 5 },
        playerWorldPos: { x: 5, y: 5 },
        roundLabel: `回合-${i}`,
        seed: i,
      });
      entDir.update(0.65);
      entDir.drawOverlay(entCapRec.ctx, VIEWPORT.width, VIEWPORT.height);
    }
    expect(entCapRec.measureCalls).toHaveLength(256);

    // Entry #1 still cached at exact capacity 256
    entDir.start({
      isBoss: false,
      reducedMotion: false,
      enemyWorldPos: { x: 8, y: 5 },
      playerWorldPos: { x: 5, y: 5 },
      roundLabel: '回合-1',
      seed: 999,
    });
    entDir.update(0.65);
    entDir.drawOverlay(entCapRec.ctx, VIEWPORT.width, VIEWPORT.height);
    expect(entCapRec.measureCalls).toHaveLength(256);

    // Entry #257 triggers clean eviction, so subsequent lookup of Entry #1 re-measures
    entDir.start({
      isBoss: false,
      reducedMotion: false,
      enemyWorldPos: { x: 8, y: 5 },
      playerWorldPos: { x: 5, y: 5 },
      roundLabel: '回合-257',
      seed: 1000,
    });
    entDir.update(0.65);
    entDir.drawOverlay(entCapRec.ctx, VIEWPORT.width, VIEWPORT.height);
    expect(entCapRec.measureCalls).toHaveLength(257);

    entDir.start({
      isBoss: false,
      reducedMotion: false,
      enemyWorldPos: { x: 8, y: 5 },
      playerWorldPos: { x: 5, y: 5 },
      roundLabel: '回合-1',
      seed: 1001,
    });
    entDir.update(0.65);
    entDir.drawOverlay(entCapRec.ctx, VIEWPORT.width, VIEWPORT.height);
    expect(entCapRec.measureCalls).toHaveLength(258);

    // Missing measureText / missing setLineDash / throwing & non-finite measureText fallbacks
    const entNoMt = createInstrumentedCanvas({ omitMeasureText: true, omitSetLineDash: true });
    expect(() => entDir.drawOverlay(entNoMt.ctx, VIEWPORT.width, VIEWPORT.height)).not.toThrow();
    expect(entNoMt.getSaveDepth()).toBe(0);

    const entFlaky = createInstrumentedCanvas({ throwOnFontGet: true });
    for (const mode of ['nan', 'infinity', 'zero', 'negative', 'throw'] as const) {
      entFlaky.setMeasureMode(mode);
      expect(() => entDir.drawOverlay(entFlaky.ctx, VIEWPORT.width, VIEWPORT.height)).not.toThrow();
    }
    expect(entFlaky.measureCalls).toHaveLength(5);
    // Recovers cleanly once measureText returns finite positive width, then hits cache on next frame
    entFlaky.setMeasureMode('normal');
    entDir.drawOverlay(entFlaky.ctx, VIEWPORT.width, VIEWPORT.height);
    expect(entFlaky.measureCalls).toHaveLength(6);
    entDir.drawOverlay(entFlaky.ctx, VIEWPORT.width, VIEWPORT.height);
    expect(entFlaky.measureCalls).toHaveLength(6);

    // --- Part B: bossStage.ts (true LRU eviction, font isolation, ctx isolation, flaky fallback) ---
    const bossC1 = createInstrumentedCanvas({ throwOnFontGet: true });
    const bossC2 = createInstrumentedCanvas({ throwOnFontGet: true });
    const baseHud = makeBossHudView(false, {
      maxHp: 500,
      shield: 0,
      weakness: 0,
      statuses: [],
      charge: null,
      phaseTitle: '同文隔离',
    });

    for (let hp = 1; hp <= 270; hp += 1) {
      drawBossHudBar(bossC1.ctx, { ...baseHud, hp }, 0.1, true, 1280);
    }
    // Hot static title stays resident across 270 HP churns (true LRU!)
    expect(bossC1.measureCalls.filter((c) => c.text === '同文隔离')).toHaveLength(1);
    // Cold HP #1 evicted -> re-measured (+1); recent HP #270 stays cached (+0)
    const hp1Before = bossC1.measureCalls.filter((c) => c.text === '气血 1/500').length;
    drawBossHudBar(bossC1.ctx, { ...baseHud, hp: 1 }, 0.1, true, 1280);
    expect(bossC1.measureCalls.filter((c) => c.text === '气血 1/500').length).toBe(hp1Before + 1);
    const hp270Before = bossC1.measureCalls.filter((c) => c.text === '气血 270/500').length;
    drawBossHudBar(bossC1.ctx, { ...baseHud, hp: 270 }, 0.1, true, 1280);
    expect(bossC1.measureCalls.filter((c) => c.text === '气血 270/500').length).toBe(hp270Before);

    // Same text under distinct font (phase detail uses FONT_SANS_13_B vs HUD phaseTitle FONT_SANS_12_M)
    const bossDir = new BossStageDirector();
    bossDir.triggerPhaseChange({
      fromPhase: 1,
      toPhase: 2,
      phaseTitle: 'Ⅱ · 测试',
      detailTag: '同文隔离',
    });
    bossDir.update(100);
    bossDir.drawOverlay(bossC1.ctx, 1280, 720);
    const sameTextBoss = bossC1.measureCalls.filter((c) => c.text === '同文隔离');
    expect(sameTextBoss).toHaveLength(2);
    expect(sameTextBoss[0]!.font).not.toBe(sameTextBoss[1]!.font);

    // Distinct ctx isolation
    drawBossHudBar(bossC2.ctx, { ...baseHud, hp: 270 }, 0.1, true, 1280);
    expect(bossC2.measureCalls.filter((c) => c.text === '同文隔离')).toHaveLength(1);

    // Flaky measureText recovery
    const bossFlaky = createInstrumentedCanvas({ throwOnFontGet: true });
    for (const mode of ['nan', 'infinity', 'negative', 'throw'] as const) {
      bossFlaky.setMeasureMode(mode);
      expect(() => drawBossHudBar(bossFlaky.ctx, baseHud, 0.1, true, 1280)).not.toThrow();
    }
    const bossBadCalls = bossFlaky.measureCalls.length;
    bossFlaky.setMeasureMode('normal');
    drawBossHudBar(bossFlaky.ctx, baseHud, 0.1, true, 1280);
    const bossRecoveredCalls = bossFlaky.measureCalls.length;
    expect(bossRecoveredCalls).toBeGreaterThan(bossBadCalls);
    drawBossHudBar(bossFlaky.ctx, baseHud, 0.2, true, 1280);
    expect(bossFlaky.measureCalls.length).toBe(bossRecoveredCalls);

    // --- Part C: vfx.ts (true LRU eviction at 256, font isolation, ctx isolation, flaky fallback) ---
    const vfxDir = new BattleVfxDirector();
    const vfxCap = createInstrumentedCanvas({ throwOnFontGet: true });
    for (let i = 1; i <= 256; i += 1) {
      vfxDir.clear();
      vfxDir.trigger(makeVfxEvent(`c-${i}`, 'hit', { value: i }));
      vfxDir.update(0.05);
      vfxDir.draw(vfxCap.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
    }
    expect(vfxCap.measureCalls).toHaveLength(256);

    // Touch #1 -> stays MRU; insert #257 -> evicts #2 while preserving #1
    vfxDir.clear();
    vfxDir.trigger(makeVfxEvent('touch-1', 'hit', { value: 1 }));
    vfxDir.update(0.05);
    vfxDir.draw(vfxCap.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
    expect(vfxCap.measureCalls).toHaveLength(256);

    vfxDir.clear();
    vfxDir.trigger(makeVfxEvent('c-257', 'hit', { value: 257 }));
    vfxDir.update(0.05);
    vfxDir.draw(vfxCap.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
    expect(vfxCap.measureCalls).toHaveLength(257);

    vfxDir.clear();
    vfxDir.trigger(makeVfxEvent('check-1', 'hit', { value: 1 }));
    vfxDir.update(0.05);
    vfxDir.draw(vfxCap.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
    expect(vfxCap.measureCalls).toHaveLength(257);

    vfxDir.clear();
    vfxDir.trigger(makeVfxEvent('check-2', 'hit', { value: 2 }));
    vfxDir.update(0.05);
    vfxDir.draw(vfxCap.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
    expect(vfxCap.measureCalls).toHaveLength(258);

    // Distinct-font & distinct-ctx isolation in vfx.ts
    const vfxC1 = createInstrumentedCanvas({ throwOnFontGet: true });
    const vfxC2 = createInstrumentedCanvas({ throwOnFontGet: true });
    vfxDir.clear();
    vfxDir.trigger(makeVfxEvent('f-hit', 'hit', { value: null, label: '暴击' }));
    vfxDir.update(0.05);
    vfxDir.draw(vfxC1.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
    vfxDir.clear();
    vfxDir.trigger(makeVfxEvent('f-crit', 'crit', { value: null, label: '' }));
    vfxDir.update(0.05);
    vfxDir.draw(vfxC1.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
    expect(vfxC1.measureCalls).toHaveLength(2);
    expect(vfxC1.measureCalls[0]!.font).not.toBe(vfxC1.measureCalls[1]!.font);

    vfxDir.draw(vfxC2.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
    expect(vfxC2.measureCalls).toHaveLength(1);

    // Flaky fallback in vfx.ts
    const vfxFlaky = createInstrumentedCanvas({ throwOnFontGet: true });
    for (const mode of ['nan', 'infinity', 'negative', 'throw'] as const) {
      vfxFlaky.setMeasureMode(mode);
      vfxDir.clear();
      vfxDir.trigger(makeVfxEvent(`flaky-${mode}`, 'hit', { value: 77 }));
      vfxDir.update(0.05);
      expect(() => vfxDir.draw(vfxFlaky.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay')).not.toThrow();
    }
    expect(vfxFlaky.measureCalls).toHaveLength(4);
    vfxFlaky.setMeasureMode('normal');
    vfxDir.clear();
    vfxDir.trigger(makeVfxEvent('flaky-ok-1', 'hit', { value: 77 }));
    vfxDir.update(0.05);
    vfxDir.draw(vfxFlaky.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
    expect(vfxFlaky.measureCalls).toHaveLength(5);
    vfxDir.clear();
    vfxDir.trigger(makeVfxEvent('flaky-ok-2', 'hit', { value: 77 }));
    vfxDir.update(0.05);
    vfxDir.draw(vfxFlaky.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
    expect(vfxFlaky.measureCalls).toHaveLength(5);
  });

  it('4. locks 100% bit-exact Canvas2D draw-call SHA-256 parity against unmodified HEAD=9521a203 across battle entrance phases, boss stage overlays, and VFX callouts/ceremonies', () => {
    const runEntrance = (isBoss: boolean, reducedMotion: boolean, matrix?: Matrix2D): string => {
      const dir = new BattleEntranceDirector();
      dir.start({
        isBoss,
        reducedMotion,
        enemyWorldPos: { x: 10, y: 6 },
        playerWorldPos: { x: 6, y: 4 },
        enemyName: isBoss ? '镇碑兽尊' : '苔蚀幼傀',
        seed: isBoss ? 9001 : 4201,
      });
      const rec = createInstrumentedCanvas({ matrix, throwOnFontGet: true });
      const initialSnap = rec.getStateSnapshot();
      for (let i = 0; i < 120 && dir.isActive(); i += 1) {
        dir.drawExploreAlert(rec.ctx, 760, 310, 48, VIEWPORT.width, VIEWPORT.height);
        dir.drawOverlay(rec.ctx, VIEWPORT.width, VIEWPORT.height);
        expect(rec.getSaveDepth()).toBe(0);
        expect(rec.getMinSaveDepth()).toBe(0);
        expect(rec.getStateSnapshot()).toEqual(initialSnap);
        dir.update(0.016);
      }
      expect(rec.nonFinite).toEqual([]);
      expect(rec.fontGetCount).toBe(0);
      return rec.digest();
    };

    const runBossStage = (matrix?: Matrix2D): string => {
      const rec = createInstrumentedCanvas({ matrix, throwOnFontGet: true });
      const initialSnap = rec.getStateSnapshot();
      drawBossHudBar(rec.ctx, makeBossHudView(false), 0.25, false, 1280);
      drawBossHudBar(rec.ctx, makeBossHudView(true), 0.45, false, 1024);
      drawBossEntranceWarning(rec.ctx, 'f3_abyss', 0.3, false, 1280, 720, 0.9);
      drawBossEntranceWarning(rec.ctx, 'f5_warden_brazier', 0.5, false, 1024, 640, 0.85);
      const dir = new BossStageDirector();
      dir.triggerPhaseChange({
        fromPhase: 1,
        toPhase: 2,
        phaseTitle: '赤炉焚渊',
        detailTag: '护盾 +24 · 速度 +2',
        seed: 19,
      });
      dir.triggerElementShift({
        fromElement: 'metal',
        toElement: 'fire',
        bossPos: BATTLE_STAGE_SLOTS.foeFront,
        seed: 23,
      });
      dir.triggerSummonArrival({
        speciesName: '淤蚀兽',
        slotPos: BATTLE_STAGE_SLOTS.foeBackSlots[0],
      });
      dir.triggerChargeInterrupt({
        ultimateName: '渊潮覆坛',
        selfDamage: 12,
        vulnerableApplied: 1,
        bossPos: BATTLE_STAGE_SLOTS.foeFront,
        seed: 31,
      });
      dir.triggerUltimateUnleashed({
        archetypeId: 'f3_abyss',
        ultimateId: 'abyss_deluge',
        element: 'water',
        totalDamage: 38,
        targetsHit: 2,
      });
      dir.triggerBossDefeated({
        isFinalBoss: true,
        outcome: 'slain',
        bossName: '镇渊古炉 · 炉烬兽',
        rewardSummary: '全队回血 +24',
      });
      for (const dt of [40, 80, 140, 220]) {
        dir.update(dt);
        dir.drawOverlay(rec.ctx, 1280, 720);
        expect(rec.getSaveDepth()).toBe(0);
        expect(rec.getMinSaveDepth()).toBe(0);
        expect(rec.getStateSnapshot()).toEqual(initialSnap);
      }
      expect(rec.nonFinite).toEqual([]);
      expect(rec.fontGetCount).toBe(0);
      return rec.digest();
    };

    const runVfx = (): string => {
      const dir = new BattleVfxDirector({ maxVisibleCallouts: 24 });
      const rec = createInstrumentedCanvas({ throwOnFontGet: true });
      const initialSnap = rec.getStateSnapshot();
      dir.trigger(makeVfxEvent('v1', 'hit', { value: 44, effectiveness: 'advantage' }), {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'fire',
      });
      dir.trigger(makeVfxEvent('v2', 'crit', { value: 112 }), {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'wood',
      });
      dir.trigger(makeVfxEvent('v3', 'weakness_add', { targetId: 'f2', value: 1, label: '印+1' }), {
        targetPos: BATTLE_STAGE_SLOTS.foeBackSlots[0],
      });
      dir.trigger(makeVfxEvent('v4', 'bind_success', { value: null }), {
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
      });
      dir.trigger(
        makeVfxEvent('v5', 'boss_intro', {
          sourceId: null,
          targetId: null,
          value: null,
          label: '渊蚀守坛',
        }),
      );
      for (const dt of [0.04, 0.12, 0.28, 0.42]) {
        dir.update(dt);
        dir.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height, 'all');
        expect(rec.getSaveDepth()).toBe(0);
        expect(rec.getMinSaveDepth()).toBe(0);
        expect(rec.getStateSnapshot()).toEqual(initialSnap);
      }
      expect(rec.nonFinite).toEqual([]);
      expect(rec.fontGetCount).toBe(0);
      return rec.digest();
    };

    // Golden SHA-256 digests captured on unmodified HEAD=9521a203 before optimization edits
    expect({
      entNormal: runEntrance(false, false),
      entBoss: runEntrance(true, false),
      entReduced: runEntrance(false, true),
      entBossHiDpi: runEntrance(true, false, { a: 2, b: 0, c: 0, d: 2, e: 12, f: -6 }),
      bossNormal: runBossStage(),
      bossHiDpi: runBossStage({ a: 2, b: 0, c: 0, d: 2, e: 8, f: -4 }),
      vfxFull: runVfx(),
    }).toEqual({
      entNormal: 'c3115ed427b52d6b420ee1b6',
      entBoss: '134f1d88e2412b14ee7208ea',
      entReduced: '4f9bdc462968f579508ded74',
      entBossHiDpi: 'fffbd745c48c52f0551a46d5',
      bossNormal: '7f4c15bf393261d15b6bb234',
      bossHiDpi: '19e2ecc8a2d4f475f079a6d9',
      vfxFull: 'f84ad75691f8d758c6ec3d5a',
    });
  });

  it('5. enforces static engineering & performance redlines across all owned files', () => {
    const ownedFiles = [
      'src/render/battleEntrance.ts',
      'src/render/bossStage.ts',
      'src/render/vfx.ts',
      'tests/perf-entrance-boss-vfx-text-hotpath.test.ts',
    ] as const;

    const explicitAnyRegex = new RegExp([':\\s*an', 'y\\b|\\bas\\s+an', 'y\\b|<an', 'y>'].join(''));
    const suppressionsRegex = new RegExp(
      [
        ['@ts', '-ignore'].join(''),
        ['@ts', '-expect-error'].join(''),
        ['eslint', '-disable'].join(''),
      ].join('|'),
    );
    const blurToken = ['shadow', 'Blur'].join('');
    const pureHexRegex = new RegExp(['#(?:f', 'ff(?:f', 'ff)?|0', '00(?:0', '00)?)\\b'].join(''), 'i');
    const mathRandomToken = ['Math', '.random'].join('');
    const nullConcatKeyRegex = /\$\{(?:font|fontKey)\}\\0\$\{text\}/;

    for (const relPath of ownedFiles) {
      const src = fs.readFileSync(path.resolve(process.cwd(), relPath), 'utf8');
      const codeOnly = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
      expect(src, `${relPath}: zero explicit any`).not.toMatch(explicitAnyRegex);
      expect(src, `${relPath}: zero ts/eslint suppressions`).not.toMatch(suppressionsRegex);
      expect(src, `${relPath}: zero shadow blur`).not.toContain(blurToken);
      expect(codeOnly, `${relPath}: zero pure white/black hex`).not.toMatch(pureHexRegex);
      expect(src, `${relPath}: zero non-deterministic rng`).not.toContain(mathRandomToken);
      expect(findForbiddenTerm(src), `${relPath}: zero forbidden terms`).toBeNull();
    }

    for (const renderRel of [
      'src/render/battleEntrance.ts',
      'src/render/bossStage.ts',
      'src/render/vfx.ts',
    ] as const) {
      const src = fs.readFileSync(path.resolve(process.cwd(), renderRel), 'utf8');
      const codeOnly = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
      expect(codeOnly, `${renderRel}: zero inline setLineDash([)`).not.toMatch(/setLineDash\s*\(\s*\[/);
      expect(codeOnly, `${renderRel}: zero template-concat cache key`).not.toMatch(nullConcatKeyRegex);
    }
  });
});
