import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';

import { findForbiddenTerm } from '../src/data/index';
import {
  BossStageDirector,
  drawBossHudBar,
  resolveBossHudLayout,
  type BossStageHudView,
  type BossStageStatusView,
} from '../src/render/bossStage';
import { BATTLE_STAGE_SLOTS, VIEWPORT } from '../src/render/coords';
import * as paletteModule from '../src/render/palette';
import { CLAN_COLORS, PALETTE, contrastRatio } from '../src/render/palette';

interface Box2D {
  readonly minX: number;
  readonly maxX: number;
  readonly minY: number;
  readonly maxY: number;
}

interface RecordedText {
  readonly text: string;
  readonly x: number;
  readonly y: number;
  readonly font: string;
  readonly fillStyle: string;
  readonly cardBox: Box2D | null;
  readonly pillBox: Box2D | null;
  readonly pillStrokeStyle: string | null;
  readonly pillDash: readonly number[] | null;
}

interface RecordedStrokeOp {
  readonly strokeStyle: string;
  readonly dash: readonly number[];
  readonly box: Box2D;
}

interface RecordedStrokeRect {
  readonly strokeStyle: string;
  readonly box: Box2D;
}

interface RecordedMeasureCall {
  readonly text: string;
  readonly font: string;
}

interface DetailedCanvas {
  readonly ctx: CanvasRenderingContext2D;
  readonly texts: RecordedText[];
  readonly strokes: RecordedStrokeOp[];
  readonly strokeRects: RecordedStrokeRect[];
  readonly measureHistory: RecordedMeasureCall[];
  readonly fonts: string[];
  readonly colors: string[];
  readonly nonFinite: string[];
  readonly events: string[];
  measureCalls: number;
  saveDepth: number;
  minSaveDepth: number;
  getLastDash: () => readonly number[];
}

interface DetailedCanvasOptions {
  readonly fontAwareMeasure?: boolean;
  readonly restoreDash?: boolean;
  readonly throwStrokeWhenDashed?: boolean;
  readonly throwOnSetLineDash?: boolean;
}

function parseFontPx(font: string): number {
  const m = /(?:^|\s)(\d+(?:\.\d+)?)px/i.exec(font);
  return m !== null ? Number(m[1]) : 12;
}

function createDetailedCanvas(options: DetailedCanvasOptions = {}): DetailedCanvas {
  const fontAware = options.fontAwareMeasure === true;
  const restoreDash = options.restoreDash ?? true;
  const throwStrokeWhenDashed = options.throwStrokeWhenDashed === true;
  const throwOnSetLineDash = options.throwOnSetLineDash === true;

  const texts: RecordedText[] = [];
  const strokes: RecordedStrokeOp[] = [];
  const strokeRects: RecordedStrokeRect[] = [];
  const measureHistory: RecordedMeasureCall[] = [];
  const fonts: string[] = [];
  const colors: string[] = [];
  const nonFinite: string[] = [];
  const events: string[] = [];

  interface FrameState {
    tx: number;
    ty: number;
    sx: number;
    sy: number;
    font: string;
    fillStyle: string;
    strokeStyle: string;
    dash: number[];
    cardBox: Box2D | null;
  }

  const stack: FrameState[] = [];
  let tx = 0;
  let ty = 0;
  let sx = 1;
  let sy = 1;
  let font = '12px sans-serif';
  let fillStyle: string = PALETTE.inkDeep;
  let strokeStyle: string = PALETTE.inkDeep;
  let lineDash: number[] = [];
  let frameCardBox: Box2D | null = null;
  let lastPillBox: Box2D | null = null;
  let lastPillStrokeStyle: string | null = null;
  let lastPillDash: number[] | null = null;

  let pathMinX = Infinity;
  let pathMaxX = -Infinity;
  let pathMinY = Infinity;
  let pathMaxY = -Infinity;
  let pathHasPts = false;

  const rec: DetailedCanvas = {
    ctx: null as unknown as CanvasRenderingContext2D,
    texts,
    strokes,
    strokeRects,
    measureHistory,
    fonts,
    colors,
    nonFinite,
    events,
    measureCalls: 0,
    saveDepth: 0,
    minSaveDepth: 0,
    getLastDash: () => [...lineDash],
  };

  const checkFinite = (label: string, ...vals: number[]): void => {
    for (const v of vals) {
      if (!Number.isFinite(v)) nonFinite.push(`${label}:${String(v)}`);
    }
  };

  const trackPt = (x: number, y: number): void => {
    checkFinite('pt', x, y);
    const gx = tx + x * sx;
    const gy = ty + y * sy;
    if (gx < pathMinX) pathMinX = gx;
    if (gx > pathMaxX) pathMaxX = gx;
    if (gy < pathMinY) pathMinY = gy;
    if (gy > pathMaxY) pathMaxY = gy;
    pathHasPts = true;
  };

  const resetPath = (): void => {
    pathMinX = Infinity;
    pathMaxX = -Infinity;
    pathMinY = Infinity;
    pathMaxY = -Infinity;
    pathHasPts = false;
  };

  const noop = (): void => {};
  const grad = { addColorStop: noop };

  const raw = {
    get font() {
      return font;
    },
    set font(v: string) {
      font = v;
      fonts.push(v);
    },
    textAlign: 'left',
    textBaseline: 'middle',
    lineWidth: 1,
    lineJoin: 'miter',
    lineCap: 'butt',
    miterLimit: 10,
    globalAlpha: 1,
    get fillStyle() {
      return fillStyle;
    },
    set fillStyle(v: string) {
      fillStyle = v;
      if (typeof v === 'string') colors.push(v);
    },
    get strokeStyle() {
      return strokeStyle;
    },
    set strokeStyle(v: string) {
      strokeStyle = v;
      if (typeof v === 'string') colors.push(v);
    },
    save: () => {
      rec.saveDepth += 1;
      events.push('save');
      stack.push({
        tx,
        ty,
        sx,
        sy,
        font,
        fillStyle,
        strokeStyle,
        dash: [...lineDash],
        cardBox: frameCardBox,
      });
      frameCardBox = null;
    },
    restore: () => {
      rec.saveDepth -= 1;
      if (rec.saveDepth < rec.minSaveDepth) rec.minSaveDepth = rec.saveDepth;
      events.push('restore');
      const prev = stack.pop();
      if (prev !== undefined) {
        tx = prev.tx;
        ty = prev.ty;
        sx = prev.sx;
        sy = prev.sy;
        font = prev.font;
        fillStyle = prev.fillStyle;
        strokeStyle = prev.strokeStyle;
        if (restoreDash) lineDash = prev.dash;
        frameCardBox = prev.cardBox;
      }
    },
    translate: (dx: number, dy: number) => {
      checkFinite('translate', dx, dy);
      tx += dx * sx;
      ty += dy * sy;
    },
    scale: (nsx: number, nsy: number) => {
      checkFinite('scale', nsx, nsy);
      sx *= nsx;
      sy *= nsy;
    },
    rotate: (rad: number) => {
      checkFinite('rotate', rad);
    },
    beginPath: resetPath,
    closePath: noop,
    clip: noop,
    setLineDash: (segs: number[]) => {
      if (throwOnSetLineDash) {
        throw new Error('setLineDash unsupported');
      }
      lineDash = [...segs];
      events.push(`setLineDash:[${lineDash.join(',')}]`);
    },
    fill: () => {
      if (!pathHasPts) return;
      const box: Box2D = { minX: pathMinX, maxX: pathMaxX, minY: pathMinY, maxY: pathMaxY };
      const h = box.maxY - box.minY;
      const w = box.maxX - box.minX;
      if (w >= 100 && h >= 24 && fillStyle.includes('0.9')) {
        frameCardBox = box;
      }
      if (h >= 16 && h <= 22 && w >= 18) {
        lastPillBox = box;
        lastPillStrokeStyle = null;
        lastPillDash = null;
      }
    },
    stroke: () => {
      if (throwStrokeWhenDashed && lineDash.length > 0) {
        throw new Error('stroke failed while dashed');
      }
      if (!pathHasPts) return;
      const box: Box2D = { minX: pathMinX, maxX: pathMaxX, minY: pathMinY, maxY: pathMaxY };
      strokes.push({ strokeStyle, dash: [...lineDash], box });
      const h = box.maxY - box.minY;
      const w = box.maxX - box.minX;
      if (h >= 16 && h <= 22 && w >= 18) {
        lastPillBox = box;
        lastPillStrokeStyle = strokeStyle;
        lastPillDash = [...lineDash];
      }
    },
    strokeText: () => {
      events.push(`strokeText:dash=[${lineDash.join(',')}]`);
    },
    drawImage: noop,
    clearRect: noop,
    setTransform: noop,
    createLinearGradient: () => grad,
    createRadialGradient: () => grad,
    moveTo: trackPt,
    lineTo: trackPt,
    bezierCurveTo: (_1: number, _2: number, _3: number, _4: number, x: number, y: number) => trackPt(x, y),
    quadraticCurveTo: (_1: number, _2: number, x: number, y: number) => trackPt(x, y),
    arc: (cx: number, cy: number, r: number) => {
      checkFinite('arc', cx, cy, r);
      trackPt(cx - r, cy - r);
      trackPt(cx + r, cy + r);
    },
    ellipse: (cx: number, cy: number, rx: number, ry: number) => {
      checkFinite('ellipse', cx, cy, rx, ry);
      trackPt(cx - rx, cy - ry);
      trackPt(cx + rx, cy + ry);
    },
    rect: (x: number, y: number, w: number, h: number) => {
      trackPt(x, y);
      trackPt(x + w, y + h);
    },
    fillRect: (x: number, y: number, w: number, h: number) => {
      trackPt(x, y);
      trackPt(x + w, y + h);
    },
    strokeRect: (x: number, y: number, w: number, h: number) => {
      trackPt(x, y);
      trackPt(x + w, y + h);
      const x1 = tx + x * sx;
      const y1 = ty + y * sy;
      const x2 = tx + (x + w) * sx;
      const y2 = ty + (y + h) * sy;
      strokeRects.push({
        strokeStyle,
        box: {
          minX: Math.min(x1, x2),
          maxX: Math.max(x1, x2),
          minY: Math.min(y1, y2),
          maxY: Math.max(y1, y2),
        },
      });
    },
    measureText: (text: string) => {
      rec.measureCalls += 1;
      measureHistory.push({ text, font });
      const px = fontAware ? parseFontPx(font) : 12;
      let width = 0;
      for (let i = 0; i < text.length; i += 1) {
        width += text.charCodeAt(i) > 0x2e7f ? px : px * 0.6;
      }
      return { width };
    },
    fillText: (text: string, x: number, y: number) => {
      checkFinite('fillText', x, y);
      const gx = tx + x * sx;
      const gy = ty + y * sy;
      const matchedPill =
        lastPillBox !== null &&
        gx >= lastPillBox.minX - 2 &&
        gx <= lastPillBox.maxX + 2 &&
        gy >= lastPillBox.minY - 2 &&
        gy <= lastPillBox.maxY + 2;
      texts.push({
        text,
        x: gx,
        y: gy,
        font,
        fillStyle,
        cardBox: frameCardBox,
        pillBox: matchedPill ? lastPillBox : null,
        pillStrokeStyle: matchedPill ? lastPillStrokeStyle : null,
        pillDash: matchedPill ? lastPillDash : null,
      });
    },
  };

  (rec as { ctx: CanvasRenderingContext2D }).ctx = raw as unknown as CanvasRenderingContext2D;
  return rec;
}

function boxesOverlap(a: Box2D, b: Box2D): boolean {
  return a.minX < b.maxX && a.maxX > b.minX && a.minY < b.maxY && a.maxY > b.minY;
}

function assertArtCompliance(rec: DetailedCanvas): void {
  expect(rec.saveDepth).toBe(0);
  expect(rec.minSaveDepth).toBe(0);
  expect(rec.nonFinite).toEqual([]);
  for (const f of rec.fonts) {
    const m = /(?:^|\s)(\d+(?:\.\d+)?)px/i.exec(f);
    expect(m, `Font missing px size: ${f}`).not.toBeNull();
    expect(Number(m![1])).toBeGreaterThanOrEqual(12);
  }
  for (const c of rec.colors) {
    const norm = c.trim().toLowerCase();
    expect(['#000000', '#ffffff', 'rgb(0, 0, 0)', 'rgb(255, 255, 255)']).not.toContain(norm);
  }
}

function makeHudView(statuses: readonly BossStageStatusView[], overrides: Partial<BossStageHudView> = {}): BossStageHudView {
  return {
    archetypeId: 'f5_abyss_fume',
    bossName: '瘴蚀兽',
    bossTitle: '双瘴渊主',
    clan: 'corrode',
    element: 'wood',
    hp: 110,
    maxHp: 220,
    shield: 40,
    phase: 2,
    maxPhases: 3,
    phaseTitle: '浊潮返噬',
    phaseThresholdsBp: [7000, 4500],
    weakness: 2,
    enrageStacks: 0,
    effectiveHostility: 30,
    statuses,
    isSelectedTarget: true,
    hasLivingAdds: true,
    charge: null,
    intentSummary: null,
    ...overrides,
  };
}

describe('R69-B7A (c5e4505f [P1-4] & [P2-1]): BossStage Banner Binding-Bar Clearance, Card Width/Font Parity, Summon Collision & Status Pill Redundancy', () => {
  it('1. [P1-4a / R2 P1-2,P1-3,P2-1] Battle bottom safe line aligns with styles.css breakpoints (<=680: -252, <=780: -280, >780: -356), clears .nc-binding-bar/synergy panel, suppresses unleash on defeat, sidesteps elemShift, & protects peak-scaled phase + reducedMotion unleash frame', () => {
    const withAlphaSpy = vi.spyOn(paletteModule, 'withAlpha');
    try {
      const limits: ReadonlyArray<readonly [number, number, number]> = [
        [1280, 720, 440],
        [1024, 640, 388],
        [1024, 680, 428],
        [1280, 781, 425],
        [1920, 1080, 724],
      ];

      for (const [w, h, maxBottomY] of limits) {
        // 1a. Multi-ceremony: unleash + interrupt + defeat -> defeat suppresses unleash so interrupt & defeat NEVER collide at any resolution
        const dDef = new BossStageDirector();
        dDef.beginStep();
        dDef.triggerUltimateUnleashed({
          archetypeId: 'f5_abyss_fume',
          ultimateId: 'abyss_fume_cataclysm',
          ultimateName: '破晓毒渊',
          element: 'wood',
          totalDamage: 68,
          targetsHit: 3,
        });
        dDef.triggerChargeInterrupt({
          ultimateName: '破晓毒渊',
          selfDamage: 16,
          vulnerableApplied: 2,
          bossPos: BATTLE_STAGE_SLOTS.foeFront,
          seed: 11,
        });
        dDef.triggerBossDefeated({
          isFinalBoss: true,
          archetypeId: 'f5_abyss_fume',
          maxPhases: 3,
          outcome: 'slain',
          bossName: '双瘴渊主 · 瘴蚀兽',
          rewardSummary: '全队回血 +30 · 获赠遗物',
          viewportWidth: w,
          viewportHeight: h,
        });
        dDef.update(240);
        const recDef = createDetailedCanvas();
        dDef.drawOverlay(recDef.ctx, w, h);
        const ultBox = recDef.texts.find((t) => t.text.includes('绝技倾泻'))?.cardBox;
        const intBox = recDef.texts.find((t) => t.text.includes('打断成功'))?.cardBox;
        const defBox = recDef.texts.find((t) => t.text.includes('终夜伏诛'))?.cardBox;
        expect(ultBox, `unleash must be suppressed when boss defeated at ${w}x${h}`).toBeUndefined();
        expect(intBox, `interrupt box missing at ${w}x${h}`).toBeTruthy();
        expect(defBox, `defeat box missing at ${w}x${h}`).toBeTruthy();
        expect(intBox!.minY).toBeGreaterThanOrEqual(192);
        expect(defBox!.minY).toBeGreaterThanOrEqual(192);
        expect(intBox!.maxY, `interrupt bottom exceeds .nc-binding-bar ceiling ${maxBottomY} at ${w}x${h}`).toBeLessThanOrEqual(maxBottomY);
        expect(defBox!.maxY, `defeat bottom ${defBox!.maxY} exceeds .nc-binding-bar ceiling ${maxBottomY} at ${w}x${h}`).toBeLessThanOrEqual(maxBottomY);
        expect(boxesOverlap(intBox!, defBox!), `interrupt & defeat must NEVER overlap at ${w}x${h}`).toBe(false);
        assertArtCompliance(recDef);

        // Reverse order (defeat then unleash on same turn) short-circuits completely:
        // zero immediate shake, zero delayed shake, and zero zombie unleash after DEFEAT_MS (1250ms)
        const dRevDef = new BossStageDirector();
        dRevDef.beginStep();
        dRevDef.triggerBossDefeated({
          isFinalBoss: true,
          archetypeId: 'f5_abyss_fume',
          maxPhases: 3,
          outcome: 'slain',
          bossName: '双瘴渊主 · 瘴蚀兽',
          rewardSummary: '全队回血 +30',
          viewportWidth: w,
          viewportHeight: h,
        });
        dRevDef.triggerUltimateUnleashed({
          archetypeId: 'f5_abyss_fume',
          ultimateId: 'abyss_fume_cataclysm',
          ultimateName: '破晓毒渊',
          element: 'wood',
          totalDamage: 68,
          targetsHit: 3,
          delayMs: 600,
        });
        dRevDef.update(240);
        const recRevDef = createDetailedCanvas();
        dRevDef.drawOverlay(recRevDef.ctx, w, h);
        expect(recRevDef.texts.some((t) => t.text.includes('绝技倾泻'))).toBe(false);
        expect(recRevDef.texts.some((t) => t.text.includes('终夜伏诛'))).toBe(true);
        assertArtCompliance(recRevDef);
        dRevDef.update(360); // t = 600ms (former delayed unleash onset)
        expect(dRevDef.getShakeOffset()).toEqual({ x: 0, y: 0 });
        dRevDef.update(680); // t = 1280ms > DEFEAT_MS (1250ms)
        const recPostDef = createDetailedCanvas();
        dRevDef.drawOverlay(recPostDef.ctx, w, h);
        expect(recPostDef.texts.some((t) => t.text.includes('绝技倾泻'))).toBe(false);
        assertArtCompliance(recPostDef);

        // Low-anchor bossPos.y (400) interrupt + defeat yields upward so interrupt & defeat NEVER overlap
        const dLowDef = new BossStageDirector();
        dLowDef.beginStep();
        dLowDef.triggerChargeInterrupt({
          ultimateName: '破晓毒渊',
          selfDamage: 16,
          vulnerableApplied: 2,
          bossPos: { x: Math.round(w * 0.5), y: 400 },
          seed: 11,
        });
        dLowDef.triggerBossDefeated({
          isFinalBoss: true,
          archetypeId: 'f5_abyss_fume',
          maxPhases: 3,
          outcome: 'slain',
          bossName: '双瘴渊主 · 瘴蚀兽',
          rewardSummary: '全队回血 +30',
          viewportWidth: w,
          viewportHeight: h,
        });
        dLowDef.update(240);
        const recLowDef = createDetailedCanvas();
        dLowDef.drawOverlay(recLowDef.ctx, w, h);
        const lowDefInt = recLowDef.texts.find((t) => t.text.includes('打断成功'))?.cardBox;
        const lowDefCard = recLowDef.texts.find((t) => t.text.includes('终夜伏诛'))?.cardBox;
        expect(lowDefInt, `low-anchor interrupt missing at ${w}x${h}`).toBeTruthy();
        expect(lowDefCard, `low-anchor defeat missing at ${w}x${h}`).toBeTruthy();
        expect(lowDefInt!.minY).toBeGreaterThanOrEqual(192);
        expect(lowDefCard!.maxY).toBeLessThanOrEqual(maxBottomY);
        expect(boxesOverlap(lowDefInt!, lowDefCard!), `low-anchor interrupt & defeat overlapped at ${w}x${h}`).toBe(false);
        assertArtCompliance(recLowDef);

        // 1b. Multi-ceremony: unleash + interrupt + phase + elemShift -> elemShift sidesteps horizontally when no vertical gap exists
        const dAll = new BossStageDirector();
        dAll.beginStep();
        dAll.triggerUltimateUnleashed({
          archetypeId: 'f5_warden_brazier',
          ultimateId: 'brazier_cataclysm',
          ultimateName: '焚渊赤炉',
          element: 'fire',
          totalDamage: 58,
          targetsHit: 3,
        });
        dAll.triggerChargeInterrupt({
          ultimateName: '焚渊赤炉',
          selfDamage: 18,
          vulnerableApplied: 1,
          bossPos: BATTLE_STAGE_SLOTS.foeFront,
          seed: 12,
        });
        dAll.triggerPhaseChange({
          fromPhase: 1,
          toPhase: 2,
          phaseTitle: '赤炉焚渊',
          detailTag: '护盾 +40 · 速度 +2',
          bossPos: BATTLE_STAGE_SLOTS.foeFront,
          viewportWidth: w,
          viewportHeight: h,
          seed: 12,
        });
        dAll.triggerElementShift({
          fromElement: 'metal',
          toElement: 'fire',
          bossPos: BATTLE_STAGE_SLOTS.foeFront,
          seed: 12,
        });
        dAll.update(220);
        const recAll = createDetailedCanvas();
        dAll.drawOverlay(recAll.ctx, w, h);
        const allUltBox = recAll.texts.find((t) => t.text.includes('绝技倾泻'))?.cardBox;
        const allIntBox = recAll.texts.find((t) => t.text.includes('打断成功'))?.cardBox;
        const allPhaseBox = recAll.texts.find((t) => t.text.includes('赤炉焚渊'))?.cardBox;
        const allShiftBox = recAll.texts.find((t) => t.text.includes('五行转相'))?.cardBox;
        expect(allUltBox, `unleash box missing at ${w}x${h}`).toBeTruthy();
        expect(allIntBox, `interrupt box missing at ${w}x${h}`).toBeTruthy();
        expect(allPhaseBox, `phase box missing at ${w}x${h}`).toBeTruthy();
        expect(allShiftBox, `elemShift box missing at ${w}x${h}`).toBeTruthy();
        expect(allUltBox!.minY).toBeGreaterThanOrEqual(192);
        expect(allIntBox!.minY).toBeGreaterThanOrEqual(192);
        expect(allPhaseBox!.minY).toBeGreaterThanOrEqual(192);
        expect(allShiftBox!.minY).toBeGreaterThanOrEqual(192);
        expect(allUltBox!.maxY, `unleash bottom ${allUltBox!.maxY} exceeds ${maxBottomY} at ${w}x${h}`).toBeLessThanOrEqual(maxBottomY);
        expect(allIntBox!.maxY, `interrupt bottom ${allIntBox!.maxY} exceeds ${maxBottomY} at ${w}x${h}`).toBeLessThanOrEqual(maxBottomY);
        expect(allPhaseBox!.maxY, `phase bottom ${allPhaseBox!.maxY} exceeds ${maxBottomY} at ${w}x${h}`).toBeLessThanOrEqual(maxBottomY);
        expect(allShiftBox!.maxY, `elemShift bottom ${allShiftBox!.maxY} exceeds ${maxBottomY} at ${w}x${h}`).toBeLessThanOrEqual(maxBottomY);
        expect(allShiftBox!.minX, `elemShift left out of safe padding at ${w}x${h}`).toBeGreaterThanOrEqual(VIEWPORT.safePadding);
        expect(allShiftBox!.maxX, `elemShift right out of safe padding at ${w}x${h}`).toBeLessThanOrEqual(w - VIEWPORT.safePadding);
        expect(boxesOverlap(allShiftBox!, allPhaseBox!), `elemShift overlapped phase at ${w}x${h}`).toBe(false);
        expect(boxesOverlap(allShiftBox!, allIntBox!), `elemShift overlapped interrupt at ${w}x${h}`).toBe(false);
        expect(boxesOverlap(allShiftBox!, allUltBox!), `elemShift overlapped unleash at ${w}x${h}`).toBe(false);

        // Steady-state frames incur 0 measureText and reuse pre-allocated sidestep buffers
        const allInternal = dAll as unknown as {
          shiftBlockerLeft: Float64Array;
          shiftBlockerRight: Float64Array;
          shiftYFallbackCandidates: Float64Array;
          shiftXCandidates: Float64Array;
        };
        const refLeft = allInternal.shiftBlockerLeft;
        const refRight = allInternal.shiftBlockerRight;
        const refYCand = allInternal.shiftYFallbackCandidates;
        const refXCand = allInternal.shiftXCandidates;
        const allMeasuresAfterFrame1 = recAll.measureCalls;
        for (let f = 0; f < 3; f += 1) {
          dAll.update(16);
          dAll.drawOverlay(recAll.ctx, w, h);
        }
        expect(recAll.measureCalls).toBe(allMeasuresAfterFrame1);
        expect(allInternal.shiftBlockerLeft).toBe(refLeft);
        expect(allInternal.shiftBlockerRight).toBe(refRight);
        expect(allInternal.shiftYFallbackCandidates).toBe(refYCand);
        expect(allInternal.shiftXCandidates).toBe(refXCand);
        assertArtCompliance(recAll);

        // 1b-centered. Centered bossPos forces genuine horizontal sidestep even at 1024x640 (no vertical gap + default bx overlaps unleash)
        const dAllCentered = new BossStageDirector();
        dAllCentered.beginStep();
        const centeredBossPos = { x: Math.round(w * 0.5), y: BATTLE_STAGE_SLOTS.foeFront.y };
        dAllCentered.triggerUltimateUnleashed({
          archetypeId: 'f5_warden_brazier',
          ultimateId: 'brazier_cataclysm',
          ultimateName: '焚渊赤炉',
          element: 'fire',
          totalDamage: 58,
          targetsHit: 3,
        });
        dAllCentered.triggerChargeInterrupt({
          ultimateName: '焚渊赤炉',
          selfDamage: 18,
          vulnerableApplied: 1,
          bossPos: centeredBossPos,
          seed: 15,
        });
        dAllCentered.triggerPhaseChange({
          fromPhase: 1,
          toPhase: 2,
          phaseTitle: '赤炉焚渊',
          detailTag: '护盾 +40 · 速度 +2',
          bossPos: centeredBossPos,
          viewportWidth: w,
          viewportHeight: h,
          seed: 15,
        });
        dAllCentered.triggerElementShift({
          fromElement: 'metal',
          toElement: 'fire',
          bossPos: centeredBossPos,
          seed: 15,
        });
        dAllCentered.update(220);
        const recCentered = createDetailedCanvas();
        dAllCentered.drawOverlay(recCentered.ctx, w, h);
        const cUltBox = recCentered.texts.find((t) => t.text.includes('绝技倾泻'))?.cardBox;
        const cIntBox = recCentered.texts.find((t) => t.text.includes('打断成功'))?.cardBox;
        const cPhaseBox = recCentered.texts.find((t) => t.text.includes('赤炉焚渊'))?.cardBox;
        const cShiftBox = recCentered.texts.find((t) => t.text.includes('五行转相'))?.cardBox;
        expect(cUltBox && cIntBox && cPhaseBox && cShiftBox).toBeTruthy();
        expect(cShiftBox!.minY).toBeGreaterThanOrEqual(192);
        expect(cShiftBox!.maxY).toBeLessThanOrEqual(maxBottomY);
        expect(cShiftBox!.minX).toBeGreaterThanOrEqual(VIEWPORT.safePadding);
        expect(cShiftBox!.maxX).toBeLessThanOrEqual(w - VIEWPORT.safePadding);
        expect(boxesOverlap(cShiftBox!, cUltBox!), `centered elemShift overlapped unleash at ${w}x${h}`).toBe(false);
        expect(boxesOverlap(cShiftBox!, cIntBox!), `centered elemShift overlapped interrupt at ${w}x${h}`).toBe(false);
        expect(boxesOverlap(cShiftBox!, cPhaseBox!), `centered elemShift overlapped phase at ${w}x${h}`).toBe(false);
        assertArtCompliance(recCentered);

        // 1c. Low-anchor summon & low-anchor interrupt must clamp strictly above .nc-binding-bar
        const dLow = new BossStageDirector({ reducedMotion: true });
        dLow.beginStep();
        dLow.triggerSummonArrival({
          speciesName: '淤蚀兽',
          slotPos: { x: Math.round(w * 0.78), y: h - 140 },
        });
        dLow.triggerChargeInterrupt({
          ultimateName: '渊潮覆坛',
          selfDamage: 14,
          bossPos: { x: Math.round(w * 0.45), y: h - 140 },
          seed: 13,
        });
        dLow.update(180);
        const recLow = createDetailedCanvas();
        dLow.drawOverlay(recLow.ctx, w, h);
        const lowSumBox = recLow.texts.find((t) => t.text.includes('增援入阵'))?.cardBox;
        const lowIntBox = recLow.texts.find((t) => t.text.includes('打断成功'))?.cardBox;
        expect(lowSumBox, `low summon missing at ${w}x${h}`).toBeTruthy();
        expect(lowIntBox, `low interrupt missing at ${w}x${h}`).toBeTruthy();
        expect(lowSumBox!.maxY, `low summon bottom ${lowSumBox!.maxY} exceeds ${maxBottomY} at ${w}x${h}`).toBeLessThanOrEqual(maxBottomY);
        expect(lowIntBox!.maxY, `low interrupt bottom ${lowIntBox!.maxY} exceeds ${maxBottomY} at ${w}x${h}`).toBeLessThanOrEqual(maxBottomY);
        assertArtCompliance(recLow);

        // 1f. [P2-1] Phase card at early pop-in peak scale (ageMs=40ms < 180ms, 1.10x peak protection) stays strictly inside [192, maxBottomY]
        const dPeak = new BossStageDirector({ reducedMotion: false, reducedStimulus: false });
        dPeak.beginStep();
        dPeak.triggerUltimateUnleashed({
          archetypeId: 'f5_warden_brazier',
          ultimateId: 'brazier_cataclysm',
          ultimateName: '焚渊赤炉',
          element: 'fire',
          totalDamage: 58,
          targetsHit: 3,
        });
        dPeak.triggerChargeInterrupt({
          ultimateName: '焚渊赤炉',
          selfDamage: 18,
          vulnerableApplied: 1,
          bossPos: BATTLE_STAGE_SLOTS.foeFront,
          seed: 14,
        });
        dPeak.triggerPhaseChange({
          fromPhase: 1,
          toPhase: 2,
          phaseTitle: '赤炉焚渊',
          detailTag: '护盾 +40 · 速度 +2',
          bossPos: BATTLE_STAGE_SLOTS.foeFront,
          viewportWidth: w,
          viewportHeight: h,
          seed: 14,
        });
        dPeak.update(40);
        const recPeak = createDetailedCanvas();
        dPeak.drawOverlay(recPeak.ctx, w, h);
        const peakPhaseBox = recPeak.texts.find((t) => t.text.includes('赤炉焚渊'))?.cardBox;
        expect(peakPhaseBox, `peak-scaled phase box missing at ${w}x${h}`).toBeTruthy();
        expect(peakPhaseBox!.minY, `peak phase minY ${peakPhaseBox!.minY} < 192 at ${w}x${h}`).toBeGreaterThanOrEqual(192);
        expect(peakPhaseBox!.maxY, `peak phase maxY ${peakPhaseBox!.maxY} > ${maxBottomY} at ${w}x${h}`).toBeLessThanOrEqual(maxBottomY);
        assertArtCompliance(recPeak);

        // 1g. [P2-1] drawUnleash reducedMotion frame bottom aligns strictly with resolveBattleBannerBottomY(h)
        const dRmUlt = new BossStageDirector({ reducedMotion: true });
        dRmUlt.beginStep();
        dRmUlt.triggerUltimateUnleashed({
          archetypeId: 'f5_abyss_fume',
          ultimateId: 'abyss_fume_cataclysm',
          ultimateName: '破晓毒渊',
          element: 'wood',
          totalDamage: 50,
          targetsHit: 3,
        });
        dRmUlt.update(180);
        const recRmUlt = createDetailedCanvas();
        dRmUlt.drawOverlay(recRmUlt.ctx, w, h);
        const rmFrame = recRmUlt.strokeRects.find((r) => r.strokeStyle === PALETTE.foeOchre);
        expect(rmFrame, `reducedMotion unleash frame strokeRect missing at ${w}x${h}`).toBeDefined();
        expect(rmFrame!.box.maxY, `reducedMotion unleash frame bottom ${rmFrame!.box.maxY} must equal ${maxBottomY} at ${w}x${h}`).toBe(maxBottomY);
        assertArtCompliance(recRmUlt);
      }

      // 1d. Compact 1024x640 unleash + phase + elemShift: elemShift clears both phase AND <= 388 binding bar
      const dCompact = new BossStageDirector();
      dCompact.beginStep();
      dCompact.triggerUltimateUnleashed({
        archetypeId: 'f5_warden_brazier',
        ultimateId: 'brazier_cataclysm',
        element: 'fire',
        totalDamage: 54,
        targetsHit: 3,
      });
      dCompact.triggerPhaseChange({
        fromPhase: 1,
        toPhase: 2,
        phaseTitle: '赤炉焚渊',
        detailTag: '护盾 +24',
        bossPos: BATTLE_STAGE_SLOTS.foeFront,
        viewportWidth: 1024,
        viewportHeight: 640,
      });
      dCompact.triggerElementShift({
        fromElement: 'metal',
        toElement: 'fire',
        bossPos: BATTLE_STAGE_SLOTS.foeFront,
      });
      dCompact.update(200);
      const recCompact = createDetailedCanvas();
      dCompact.drawOverlay(recCompact.ctx, 1024, 640);
      const cUlt = recCompact.texts.find((t) => t.text.includes('绝技倾泻'))!.cardBox!;
      const cPh = recCompact.texts.find((t) => t.text.includes('赤炉焚渊'))!.cardBox!;
      const cSh = recCompact.texts.find((t) => t.text.includes('五行转相'))!.cardBox!;
      expect(cSh.minY).toBeGreaterThanOrEqual(192);
      expect(cSh.maxY).toBeLessThanOrEqual(388);
      expect(boxesOverlap(cSh, cUlt)).toBe(false);
      expect(boxesOverlap(cSh, cPh)).toBe(false);

      // 1e. Extreme tiny viewport height (h=300): zero inversion and zero NaN
      const dTiny = new BossStageDirector({ reducedMotion: true });
      dTiny.beginStep();
      dTiny.triggerBossDefeated({
        outcome: 'slain',
        bossName: '渊蚀兽',
        rewardSummary: '全队回血 +24',
        viewportWidth: 640,
        viewportHeight: 300,
      });
      dTiny.triggerSummonArrival({ speciesName: '淤蚀兽', slotPos: { x: 480, y: 260 } });
      dTiny.update(240);
      const recTiny = createDetailedCanvas();
      dTiny.drawOverlay(recTiny.ctx, 640, 300);
      const tinyDef = recTiny.texts.find((t) => t.text.includes('镇守伏诛'))!.cardBox!;
      expect(tinyDef.minY).toBeGreaterThanOrEqual(192);
      expect(tinyDef.maxY).toBeGreaterThan(tinyDef.minY);
      assertArtCompliance(recTiny);

      expect(withAlphaSpy).toHaveBeenCalledTimes(0);
    } finally {
      withAlphaSpy.mockRestore();
    }
  });

  it('2. [P1-4b] Eliminates 44px phaseRect vs drawCard width mismatch and aligns sealed sub measurement font to 14px (FONT_SANS_14_B)', () => {
    const dir = new BossStageDirector({ reducedMotion: true });
    dir.beginStep();
    const longDetail = '护盾 +136 · 速度 +4 · 全阵灼蚀 · 蓄力穿盾增幅';
    dir.triggerPhaseChange({
      fromPhase: 1,
      toPhase: 2,
      phaseTitle: '焚渊',
      detailTag: longDetail,
      bossPos: BATTLE_STAGE_SLOTS.foeFront,
      viewportWidth: VIEWPORT.width,
      viewportHeight: VIEWPORT.height,
    });
    dir.update(220);

    const rec = createDetailedCanvas({ fontAwareMeasure: true });
    dir.drawOverlay(rec.ctx, VIEWPORT.width, VIEWPORT.height);

    // 2a. Sealed phase sub text MUST be measured with 14px font (FONT_SANS_14_B), matching its 14px fillText font
    const detailMeasures = rec.measureHistory.filter((m) => m.text === longDetail);
    expect(detailMeasures.length).toBeGreaterThanOrEqual(1);
    for (const m of detailMeasures) {
      expect(parseFontPx(m.font), `phase detail measured with ${m.font} instead of 14px`).toBe(14);
    }
    const detailDraw = rec.texts.find((t) => t.text === longDetail);
    expect(detailDraw).toBeDefined();
    expect(parseFontPx(detailDraw!.font)).toBe(14);

    // 2b. phaseRect matches painted drawCard bounds to 0px error (eliminating the 44px narrower phaseRect defect)
    const paintedPhaseBox = detailDraw!.cardBox!;
    const internal = dir as unknown as {
      phaseRect: { active: boolean; x1: number; y1: number; x2: number; y2: number };
    };
    expect(internal.phaseRect.active).toBe(true);
    const phaseRectW = internal.phaseRect.x2 - internal.phaseRect.x1;
    const paintedPhaseW = paintedPhaseBox.maxX - paintedPhaseBox.minX;
    expect(phaseRectW).toBeCloseTo(paintedPhaseW, 4);
    expect(internal.phaseRect.x1).toBeCloseTo(paintedPhaseBox.minX, 4);
    expect(internal.phaseRect.x2).toBeCloseTo(paintedPhaseBox.maxX, 4);
    expect(internal.phaseRect.y1).toBeCloseTo(paintedPhaseBox.minY, 4);
    expect(internal.phaseRect.y2).toBeCloseTo(paintedPhaseBox.maxY, 4);

    // 2c. A summon badge placed right inside the old 22px right-edge blind zone of phase card MUST NOT overlap phase!
    const blindZoneCenterX = paintedPhaseBox.maxX - 10 + 70; // summon left edge falls ~10px inside paintedPhaseBox.maxX (which was outside old phaseRect.x2 by 12px!)
    const blindZoneAnchorY = Math.round((paintedPhaseBox.minY + paintedPhaseBox.maxY) * 0.5 + 102);
    dir.triggerSummonArrival({
      speciesName: '淤蚀兽',
      slotPos: { x: blindZoneCenterX, y: blindZoneAnchorY },
    });
    dir.update(120);
    const recOverlap = createDetailedCanvas({ fontAwareMeasure: true });
    dir.drawOverlay(recOverlap.ctx, VIEWPORT.width, VIEWPORT.height);
    const phaseBox2 = recOverlap.texts.find((t) => t.text === longDetail)!.cardBox!;
    const sumBox2 = recOverlap.texts.find((t) => t.text.includes('增援入阵'))!.cardBox!;
    expect(
      boxesOverlap(phaseBox2, sumBox2),
      `summon ${JSON.stringify(sumBox2)} overlapped right edge of wide phase card ${JSON.stringify(phaseBox2)}`,
    ).toBe(false);
    assertArtCompliance(recOverlap);
  });

  it('3. [P1-4c] drawSummon avoids unleashRect & defeatRect (0px overlap at 1280x720 & 1024x640) using pre-allocated zero-GC rects/buffers', () => {
    const withAlphaSpy = vi.spyOn(paletteModule, 'withAlpha');
    try {
      for (const [w, h, maxBottomY] of [
        [1280, 720, 440],
        [1024, 640, 388],
      ] as const) {
        // 3a. Simultaneous unleash + summon overlapping in X & preferredY
        const dUlt = new BossStageDirector();
        dUlt.beginStep();
        dUlt.triggerUltimateUnleashed({
          archetypeId: 'f5_abyss_fume',
          ultimateId: 'abyss_fume_cataclysm',
          ultimateName: '破晓毒渊',
          element: 'wood',
          totalDamage: 64,
          targetsHit: 3,
        });
        dUlt.triggerSummonArrival({
          speciesName: '苔蚀兽',
          slotPos: { x: Math.round(w * 0.56), y: 318 },
        });
        dUlt.update(180);

        const recUlt = createDetailedCanvas();
        dUlt.drawOverlay(recUlt.ctx, w, h);
        const ultBox = recUlt.texts.find((t) => t.text.includes('绝技倾泻'))?.cardBox;
        const sumBox = recUlt.texts.find((t) => t.text.includes('增援入阵'))?.cardBox;
        expect(ultBox, `unleash missing at ${w}x${h}`).toBeTruthy();
        expect(sumBox, `summon missing at ${w}x${h}`).toBeTruthy();
        expect(sumBox!.minY).toBeGreaterThanOrEqual(192);
        expect(sumBox!.maxY).toBeLessThanOrEqual(maxBottomY);
        expect(
          boxesOverlap(ultBox!, sumBox!),
          `summon ${JSON.stringify(sumBox)} overlapped unleash ${JSON.stringify(ultBox)} at ${w}x${h}`,
        ).toBe(false);

        // Verify unleashRect matches painted unleash card and is pre-allocated
        const ultInternal = dUlt as unknown as {
          unleashRect: { active: boolean; x1: number; y1: number; x2: number; y2: number };
          summonBlockerTop: Float64Array;
          summonBlockerBot: Float64Array;
          summonCandidates: Float64Array;
        };
        expect(ultInternal.unleashRect.active).toBe(true);
        expect(ultInternal.unleashRect.x1).toBeCloseTo(ultBox!.minX, 4);
        expect(ultInternal.unleashRect.x2).toBeCloseTo(ultBox!.maxX, 4);
        expect(ultInternal.unleashRect.y1).toBeCloseTo(ultBox!.minY, 4);
        expect(ultInternal.unleashRect.y2).toBeCloseTo(ultBox!.maxY, 4);
        expect(ultInternal.summonBlockerTop.length).toBe(5);
        expect(ultInternal.summonBlockerBot.length).toBe(5);
        expect(ultInternal.summonCandidates.length).toBe(10);

        // Steady-state frames incur 0 measureText and preserve exact buffer/rect object identity
        const refUnleashRect = ultInternal.unleashRect;
        const refTop = ultInternal.summonBlockerTop;
        const refCand = ultInternal.summonCandidates;
        const callsAfterFrame1 = recUlt.measureCalls;
        for (let f = 0; f < 4; f += 1) {
          dUlt.update(16);
          dUlt.drawOverlay(recUlt.ctx, w, h);
        }
        expect(recUlt.measureCalls).toBe(callsAfterFrame1);
        expect(ultInternal.unleashRect).toBe(refUnleashRect);
        expect(ultInternal.summonBlockerTop).toBe(refTop);
        expect(ultInternal.summonCandidates).toBe(refCand);
        assertArtCompliance(recUlt);

        // 3b. Simultaneous defeat + summon overlapping in X & preferredY
        const dDef = new BossStageDirector();
        dDef.beginStep();
        dDef.triggerBossDefeated({
          isFinalBoss: true,
          archetypeId: 'f5_abyss_fume',
          maxPhases: 3,
          outcome: 'slain',
          bossName: '双瘴渊主 · 瘴蚀兽',
          rewardSummary: '全队回血 +30',
          viewportWidth: w,
          viewportHeight: h,
        });
        dDef.triggerSummonArrival({
          speciesName: '淤蚀兽',
          slotPos: { x: Math.round(w * 0.56), y: h === 720 ? 396 : 366 },
        });
        dDef.update(240);

        const recDef = createDetailedCanvas();
        dDef.drawOverlay(recDef.ctx, w, h);
        const defBox = recDef.texts.find((t) => t.text.includes('终夜伏诛'))?.cardBox;
        const defSumBox = recDef.texts.find((t) => t.text.includes('增援入阵'))?.cardBox;
        expect(defBox, `defeat missing at ${w}x${h}`).toBeTruthy();
        expect(defSumBox, `summon missing alongside defeat at ${w}x${h}`).toBeTruthy();
        expect(defSumBox!.minY).toBeGreaterThanOrEqual(192);
        expect(defSumBox!.maxY).toBeLessThanOrEqual(maxBottomY);
        expect(
          boxesOverlap(defBox!, defSumBox!),
          `summon ${JSON.stringify(defSumBox)} overlapped defeat ${JSON.stringify(defBox)} at ${w}x${h}`,
        ).toBe(false);

        const defInternal = dDef as unknown as {
          defeatRect: { active: boolean; x1: number; y1: number; x2: number; y2: number };
        };
        expect(defInternal.defeatRect.active).toBe(true);
        expect(defInternal.defeatRect.x1).toBeCloseTo(defBox!.minX, 4);
        expect(defInternal.defeatRect.x2).toBeCloseTo(defBox!.maxX, 4);
        expect(defInternal.defeatRect.y1).toBeCloseTo(defBox!.minY, 4);
        expect(defInternal.defeatRect.y2).toBeCloseTo(defBox!.maxY, 4);

        dDef.reset();
        expect(defInternal.defeatRect.active).toBe(false);
        assertArtCompliance(recDef);
      }

      expect(withAlphaSpy).toHaveBeenCalledTimes(0);
    } finally {
      withAlphaSpy.mockRestore();
    }
  });

  it('4. [P2-1] Boss HUD status pills encode distinct WCAG AA colors + dashed debuffs vs solid buffs and render compact +N overflow badge with 0 steady-state measureText', () => {
    const withAlphaSpy = vi.spyOn(paletteModule, 'withAlpha');
    try {
      // 4a. Distinct colors & dashed vs solid border across all 4 debuffs (vulnerable/charge_lock/corrode/seal) & 3 buffs (echo/pending_echo/ember)
      const debuffBatchA: readonly BossStageStatusView[] = [
        { id: 'vulnerable', label: '易伤', stacks: 2 },
        { id: 'charge_lock', label: '封能', stacks: 1 },
        { id: 'corrode', label: '蚀', stacks: 3 },
      ];
      const debuffBatchB: readonly BossStageStatusView[] = [
        { id: 'seal', label: '印', stacks: 2 },
      ];
      const buffBatch: readonly BossStageStatusView[] = [
        { id: 'echo', label: '鸣', stacks: 1 },
        { id: 'pending_echo', label: '', stacks: 2 },
        { id: 'ember', label: '烬', stacks: 4 },
      ];

      const recDebuffA = createDetailedCanvas();
      drawBossHudBar(recDebuffA.ctx, makeHudView(debuffBatchA), 0.5, false, VIEWPORT.width);
      assertArtCompliance(recDebuffA);
      expect(recDebuffA.getLastDash()).toEqual([]);

      const recDebuffB = createDetailedCanvas();
      drawBossHudBar(recDebuffB.ctx, makeHudView(debuffBatchB), 0.5, false, VIEWPORT.width);
      assertArtCompliance(recDebuffB);
      expect(recDebuffB.getLastDash()).toEqual([]);

      const recBuff = createDetailedCanvas();
      drawBossHudBar(recBuff.ctx, makeHudView(buffBatch), 0.5, false, VIEWPORT.width);
      assertArtCompliance(recBuff);
      expect(recBuff.getLastDash()).toEqual([]);

      const pillByText = (rec: DetailedCanvas, label: string): RecordedText => {
        const hit = rec.texts.find((t) => t.text === label);
        expect(hit, `missing status pill "${label}"`).toBeDefined();
        expect(hit!.pillBox, `missing pill geometry for "${label}"`).not.toBeNull();
        return hit!;
      };

      const pVuln = pillByText(recDebuffA, '易伤×2');
      const pLock = pillByText(recDebuffA, '封能×1');
      const pCorr = pillByText(recDebuffA, '蚀×3');
      const pSeal = pillByText(recDebuffB, '印×2');
      const pEcho = pillByText(recBuff, '鸣×1');
      const pPendingEcho = pillByText(recBuff, '余响×2');
      const pEmber = pillByText(recBuff, '烬×4');

      // Exact palette mapping (both fillStyle AND pillStrokeStyle) & all 4 clan statuses distinct (NOT collapsed to PALETTE.amberBright)
      const expectedTones: ReadonlyArray<readonly [RecordedText, string]> = [
        [pVuln, PALETTE.dangerCoral],
        [pLock, PALETTE.weaknessViolet],
        [pCorr, CLAN_COLORS.corrode],
        [pSeal, CLAN_COLORS.seal],
        [pEcho, CLAN_COLORS.echo],
        [pPendingEcho, CLAN_COLORS.echo],
        [pEmber, CLAN_COLORS.ember],
      ];
      for (const [pill, expectedTone] of expectedTones) {
        expect(pill.fillStyle, `status "${pill.text}" fillStyle`).toBe(expectedTone);
        expect(pill.pillStrokeStyle, `status "${pill.text}" pillStrokeStyle`).toBe(expectedTone);
      }

      const clanColors = new Set([pCorr.fillStyle, pSeal.fillStyle, pEcho.fillStyle, pEmber.fillStyle]);
      expect(clanColors.size, 'corrode/seal/echo/ember must map to 4 distinct colors').toBe(4);
      const allSixColors = new Set([
        pVuln.fillStyle,
        pLock.fillStyle,
        pCorr.fillStyle,
        pSeal.fillStyle,
        pEcho.fillStyle,
        pEmber.fillStyle,
      ]);
      expect(allSixColors.size, 'all 6 distinct status families must have distinct colors').toBe(6);

      // Every status foreground satisfies WCAG AA >= 4.5:1 against CHIP_BG base (PALETTE.bgIndigo)
      for (const [pill] of expectedTones) {
        expect(
          contrastRatio(pill.fillStyle, PALETTE.bgIndigo),
          `status "${pill.text}" color ${pill.fillStyle} must pass WCAG AA (>=4.5:1) against bgIndigo`,
        ).toBeGreaterThanOrEqual(4.5);
      }

      // Colorblind redundancy aligned with .nc-status-badge--*: all 4 debuffs (including seal) use dashed [5,4], buffs (echo/pending_echo/ember) use solid []
      for (const debuff of [pVuln, pLock, pCorr, pSeal]) {
        expect(debuff.pillDash, `debuff "${debuff.text}" must use dashed border`).toEqual([5, 4]);
      }
      for (const buff of [pEcho, pPendingEcho, pEmber]) {
        expect(buff.pillDash, `buff "${buff.text}" must use solid border`).toEqual([]);
      }
      // Text halo strokeText must NEVER execute while lineDash is non-empty!
      expect(
        recDebuffA.events.some((e) => e.startsWith('strokeText:dash=[') && e !== 'strokeText:dash=[]'),
        'setLineDash must be reset to [] before strokeText halo draws',
      ).toBe(false);
      expect(
        recDebuffB.events.some((e) => e.startsWith('strokeText:dash=[') && e !== 'strokeText:dash=[]'),
        'setLineDash must be reset to [] before strokeText halo draws for seal',
      ).toBe(false);
      // Exactly 3 statuses drawn when validCount === 3 -> NO +N pill
      expect(recDebuffA.texts.some((t) => /^\+\d+$/.test(t.text))).toBe(false);
      expect(recDebuffB.texts.some((t) => /^\+\d+$/.test(t.text))).toBe(false);
      expect(recBuff.texts.some((t) => /^\+\d+$/.test(t.text))).toBe(false);

      // 4b. Exception safety: throwing stroke while dashed resets setLineDash([]) in finally BEFORE restore
      const throwRec = createDetailedCanvas({ restoreDash: false, throwStrokeWhenDashed: true });
      expect(() =>
        drawBossHudBar(throwRec.ctx, makeHudView(debuffBatchA), 0.5, false, VIEWPORT.width),
      ).toThrow('stroke failed while dashed');
      expect(throwRec.saveDepth).toBe(0);
      expect(throwRec.getLastDash()).toEqual([]);

      // Throwing setLineDash degrades cleanly without crashing
      const dashErrRec = createDetailedCanvas({ throwOnSetLineDash: true });
      expect(() =>
        drawBossHudBar(dashErrRec.ctx, makeHudView(debuffBatchA), 0.5, false, VIEWPORT.width),
      ).not.toThrow();
      expect(dashErrRec.saveDepth).toBe(0);

      // 4c. Overflow +N indicator when > 3 valid statuses (6 statuses -> +3, ignores 0/NaN stacks)
      const sixStatuses: readonly BossStageStatusView[] = [
        ...debuffBatchA,
        ...debuffBatchB,
        { id: 'echo', label: '鸣', stacks: 1 },
        { id: 'ember', label: '烬', stacks: 4 },
      ];
      for (const vw of [1280, 1024] as const) {
        const rec6 = createDetailedCanvas();
        const view6 = makeHudView(sixStatuses);
        drawBossHudBar(rec6.ctx, view6, 0.5, false, vw);
        assertArtCompliance(rec6);

        const ovPill = rec6.texts.find((t) => /^\+\d+$/.test(t.text));
        expect(ovPill, `expected +N overflow pill for 6 statuses at vw=${vw}`).toBeDefined();
        expect(ovPill!.pillStrokeStyle, '+N overflow pill must use PALETTE.borderStrong stroke').toBe(PALETTE.borderStrong);
        expect(ovPill!.pillDash, '+N overflow pill must use solid border []').toEqual([]);
        const drawnStatuses = rec6.texts.filter((t) => t.text.includes('×'));
        const ovNum = Number(ovPill!.text.slice(1));
        expect(drawnStatuses.length).toBeGreaterThanOrEqual(1);
        expect(drawnStatuses.length).toBeLessThanOrEqual(3);
        expect(drawnStatuses.length + ovNum).toBe(6);

        // Overflow pill + status pills stay strictly within HUD right edge and clear left counter pill
        const layout = resolveBossHudLayout(vw);
        const counterPill = rec6.texts.find((t) => t.text === '惧金');
        expect(counterPill?.pillBox).not.toBeNull();
        expect(ovPill!.pillBox).not.toBeNull();
        expect(ovPill!.pillBox!.maxX).toBeLessThanOrEqual(layout.x + layout.width - 12 + 1);
        for (const sp of drawnStatuses) {
          expect(sp.pillBox).not.toBeNull();
          expect(sp.pillStrokeStyle, `status "${sp.text}" stroke must match tone`).toBe(sp.fillStyle);
          expect(boxesOverlap(sp.pillBox!, ovPill!.pillBox!), `status "${sp.text}" overlaps +N`).toBe(false);
          expect(boxesOverlap(sp.pillBox!, counterPill!.pillBox!), `status "${sp.text}" overlaps counter`).toBe(false);
        }
        expect(boxesOverlap(ovPill!.pillBox!, counterPill!.pillBox!)).toBe(false);

        // Steady-state frames incur ZERO additional measureText calls
        const afterFrame1 = rec6.measureCalls;
        for (let f = 0; f < 4; f += 1) {
          drawBossHudBar(rec6.ctx, view6, 0.5 + (f + 1) * 0.016, false, vw);
        }
        expect(rec6.measureCalls).toBe(afterFrame1);
      }

      // 4d. Mixed invalid statuses (stacks=0, -2, NaN) are excluded from validCount -> 4 valid yields +1
      const mixedStatuses: readonly BossStageStatusView[] = [
        { id: 'vulnerable', label: '易伤', stacks: 1 },
        { id: 'corrode', label: '蚀', stacks: 0 },
        { id: 'charge_lock', label: '封能', stacks: 1 },
        { id: 'seal', label: '印', stacks: Number.NaN },
        { id: 'echo', label: '鸣', stacks: 2 },
        { id: 'ember', label: '烬', stacks: -1 },
        { id: 'corrode', label: '蚀', stacks: 3 },
      ];
      const recMixed = createDetailedCanvas();
      drawBossHudBar(recMixed.ctx, makeHudView(mixedStatuses), 0.5, false, 1280);
      expect(recMixed.texts.some((t) => t.text === '+1')).toBe(true);
      expect(recMixed.texts.filter((t) => t.text.includes('×'))).toHaveLength(3);

      // 4e. [P2-3] Deterministic narrow-width retreat when validCount === candCount (3 statuses at vw=828 forces startK=candCount-1=2 -> +1)
      const recRetreat = createDetailedCanvas();
      drawBossHudBar(recRetreat.ctx, makeHudView(debuffBatchA), 0.5, true, 828);
      assertArtCompliance(recRetreat);
      const retreatCounter = recRetreat.texts.find((t) => t.text === '惧金');
      const retreatOv = recRetreat.texts.find((t) => /^\+\d+$/.test(t.text));
      const retreatDrawn = recRetreat.texts.filter((t) => t.text.includes('×') && !t.text.startsWith('激怒'));
      expect(retreatCounter?.pillBox, 'counter pill missing at vw=828').not.toBeNull();
      expect(retreatOv, 'narrow vw=828 must deterministically emit +N retreat badge when 3 pills do not fit').toBeDefined();
      expect(retreatOv!.pillBox).not.toBeNull();
      expect(retreatOv!.pillStrokeStyle).toBe(PALETTE.borderStrong);
      expect(retreatOv!.pillDash).toEqual([]);
      const retreatOvNum = Number(retreatOv!.text.slice(1));
      expect(retreatDrawn.length).toBeLessThan(3);
      expect(retreatDrawn.length).toBeGreaterThanOrEqual(1);
      expect(retreatDrawn.length + retreatOvNum).toBe(3);
      expect(boxesOverlap(retreatOv!.pillBox!, retreatCounter!.pillBox!)).toBe(false);
      for (const sp of retreatDrawn) {
        expect(sp.pillBox).not.toBeNull();
        expect(boxesOverlap(sp.pillBox!, retreatOv!.pillBox!)).toBe(false);
        expect(boxesOverlap(sp.pillBox!, retreatCounter!.pillBox!)).toBe(false);
      }

      // 4f. [P2-2 / P2-3] Edge cases: padded id whitespace, pending_echo, prototype keys, sparse/null/undefined/empty-id+empty-label, and Infinity stacks
      const protoStatuses: readonly BossStageStatusView[] = [
        { id: '__proto__', label: '', stacks: 1 },
        { id: 'constructor', label: '', stacks: 2 },
        { id: 'toString', label: '', stacks: 3 },
      ];
      const recProto = createDetailedCanvas();
      expect(() =>
        drawBossHudBar(recProto.ctx, makeHudView(protoStatuses), 0.5, false, VIEWPORT.width),
      ).not.toThrow();
      assertArtCompliance(recProto);
      for (const key of ['__proto__×1', 'constructor×2', 'toString×3']) {
        const p = pillByText(recProto, key);
        expect(p.fillStyle).toBe(PALETTE.amberBright);
        expect(p.pillStrokeStyle).toBe(PALETTE.amberBright);
        expect(p.pillDash).toEqual([]);
      }

      const sparseArr = new Array<BossStageStatusView>(9);
      sparseArr[0] = null as unknown as BossStageStatusView;
      sparseArr[1] = undefined as unknown as BossStageStatusView;
      // index 2 intentionally sparse hole
      sparseArr[3] = { id: '', label: '', stacks: 2 };
      sparseArr[4] = { id: '   ', label: '  ', stacks: 3 };
      sparseArr[5] = { id: 'vulnerable', label: '易伤', stacks: Number.POSITIVE_INFINITY };
      sparseArr[6] = { id: 'corrode', label: '蚀', stacks: Number.NEGATIVE_INFINITY };
      sparseArr[7] = { id: '  seal  ', label: '', stacks: 2 };
      sparseArr[8] = { id: ' pending_echo ', label: '', stacks: 1 };
      const recSparse = createDetailedCanvas();
      expect(() =>
        drawBossHudBar(recSparse.ctx, makeHudView(sparseArr), 0.5, false, VIEWPORT.width),
      ).not.toThrow();
      assertArtCompliance(recSparse);
      const sparseDrawn = recSparse.texts.filter((t) => t.text.includes('×'));
      expect(sparseDrawn.map((t) => t.text)).toEqual(['印×2', '余响×1']);
      expect(recSparse.texts.some((t) => /^\+\d+$/.test(t.text))).toBe(false);
      const paddedSeal = pillByText(recSparse, '印×2');
      expect(paddedSeal.fillStyle).toBe(CLAN_COLORS.seal);
      expect(paddedSeal.pillStrokeStyle).toBe(CLAN_COLORS.seal);
      expect(paddedSeal.pillDash).toEqual([5, 4]);
      const paddedPendingEcho = pillByText(recSparse, '余响×1');
      expect(paddedPendingEcho.fillStyle).toBe(CLAN_COLORS.echo);
      expect(paddedPendingEcho.pillStrokeStyle).toBe(CLAN_COLORS.echo);
      expect(paddedPendingEcho.pillDash).toEqual([]);

      expect(withAlphaSpy).toHaveBeenCalledTimes(0);
    } finally {
      withAlphaSpy.mockRestore();
    }
    expect(findForbiddenTerm(fs.readFileSync(path.resolve(process.cwd(), 'src/render/bossStage.ts'), 'utf8'))).toBeNull();
  });
});
