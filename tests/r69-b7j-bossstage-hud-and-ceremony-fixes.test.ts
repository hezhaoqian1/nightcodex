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
import { CLAN_COLORS, PALETTE } from '../src/render/palette';

interface Box2D {
  readonly minX: number;
  readonly maxX: number;
  readonly minY: number;
  readonly maxY: number;
}

interface RecordedFillText {
  readonly text: string;
  readonly x: number;
  readonly y: number;
  readonly maxWidth?: number;
  readonly font: string;
  readonly fillStyle: string;
  readonly cardBox: Box2D | null;
  readonly shadowBox: Box2D | null;
  readonly pillBox: Box2D | null;
  readonly pillStrokeStyle: string | null;
  readonly pillDash: readonly number[] | null;
}

interface RecordedStrokeText {
  readonly text: string;
  readonly x: number;
  readonly y: number;
  readonly lineWidth: number;
  readonly strokeStyle: string;
  readonly font: string;
}

interface RecordedStrokePath {
  readonly strokeStyle: string;
  readonly lineWidth: number;
  readonly box: Box2D;
}

interface AuditCanvas {
  readonly ctx: CanvasRenderingContext2D;
  readonly texts: RecordedFillText[];
  readonly strokeTexts: RecordedStrokeText[];
  readonly strokePaths: RecordedStrokePath[];
  readonly measureHistory: Array<{ readonly text: string; readonly font: string }>;
  readonly fonts: string[];
  readonly colors: string[];
  readonly nonFinite: string[];
  measureCalls: number;
  saveDepth: number;
  minSaveDepth: number;
}

interface AuditCanvasOptions {
  readonly fontAwareMeasure?: boolean;
  readonly zeroMeasureWidth?: boolean;
}

function parseFontPx(font: string): number {
  const m = /(?:^|\s)(\d+(?:\.\d+)?)px/i.exec(font);
  return m !== null ? Number(m[1]) : 12;
}

function estimateTextPx(text: string, px: number): number {
  let width = 0;
  for (let i = 0; i < text.length; i += 1) {
    width += text.charCodeAt(i) > 0x2e7f ? px : px * 0.6;
  }
  return Math.ceil(width);
}

function createAuditCanvas(options: AuditCanvasOptions = {}): AuditCanvas {
  const fontAware = options.fontAwareMeasure ?? true;
  const zeroMeasureWidth = options.zeroMeasureWidth === true;

  const texts: RecordedFillText[] = [];
  const strokeTexts: RecordedStrokeText[] = [];
  const strokePaths: RecordedStrokePath[] = [];
  const measureHistory: Array<{ readonly text: string; readonly font: string }> = [];
  const fonts: string[] = [];
  const colors: string[] = [];
  const nonFinite: string[] = [];

  interface FrameState {
    tx: number;
    ty: number;
    sx: number;
    sy: number;
    font: string;
    fillStyle: string;
    strokeStyle: string;
    lineWidth: number;
    dash: number[];
    cardBox: Box2D | null;
    shadowBox: Box2D | null;
  }

  const stack: FrameState[] = [];
  let tx = 0;
  let ty = 0;
  let sx = 1;
  let sy = 1;
  let font = '12px sans-serif';
  let fillStyle: string = PALETTE.inkDeep;
  let strokeStyle: string = PALETTE.inkDeep;
  let lineWidth = 1;
  let lineDash: number[] = [];
  let frameCardBox: Box2D | null = null;
  let frameShadowBox: Box2D | null = null;
  let lastPillBox: Box2D | null = null;
  let lastPillStrokeStyle: string | null = null;
  let lastPillDash: number[] | null = null;

  let pathMinX = Infinity;
  let pathMaxX = -Infinity;
  let pathMinY = Infinity;
  let pathMaxY = -Infinity;
  let pathHasPts = false;

  const rec: AuditCanvas = {
    ctx: null as unknown as CanvasRenderingContext2D,
    texts,
    strokeTexts,
    strokePaths,
    measureHistory,
    fonts,
    colors,
    nonFinite,
    measureCalls: 0,
    saveDepth: 0,
    minSaveDepth: 0,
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
    get lineWidth() {
      return lineWidth;
    },
    set lineWidth(v: number) {
      checkFinite('lineWidth', v);
      lineWidth = v;
    },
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
      stack.push({
        tx,
        ty,
        sx,
        sy,
        font,
        fillStyle,
        strokeStyle,
        lineWidth,
        dash: [...lineDash],
        cardBox: frameCardBox,
        shadowBox: frameShadowBox,
      });
      frameCardBox = null;
      frameShadowBox = null;
    },
    restore: () => {
      rec.saveDepth -= 1;
      if (rec.saveDepth < rec.minSaveDepth) rec.minSaveDepth = rec.saveDepth;
      const prev = stack.pop();
      if (prev !== undefined) {
        tx = prev.tx;
        ty = prev.ty;
        sx = prev.sx;
        sy = prev.sy;
        font = prev.font;
        fillStyle = prev.fillStyle;
        strokeStyle = prev.strokeStyle;
        lineWidth = prev.lineWidth;
        lineDash = prev.dash;
        frameCardBox = prev.cardBox;
        frameShadowBox = prev.shadowBox;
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
      lineDash = [...segs];
    },
    fill: () => {
      if (!pathHasPts) return;
      const box: Box2D = { minX: pathMinX, maxX: pathMaxX, minY: pathMinY, maxY: pathMaxY };
      const h = box.maxY - box.minY;
      const w = box.maxX - box.minX;
      if (w >= 100 && h >= 24) {
        if (fillStyle.includes('0.72')) {
          frameShadowBox = box;
        } else if (fillStyle.includes('0.9')) {
          frameCardBox = box;
        }
      }
      if (h >= 16 && h <= 22 && w >= 18) {
        lastPillBox = box;
        lastPillStrokeStyle = null;
        lastPillDash = null;
      }
    },
    stroke: () => {
      if (!pathHasPts) return;
      const box: Box2D = { minX: pathMinX, maxX: pathMaxX, minY: pathMinY, maxY: pathMaxY };
      strokePaths.push({ strokeStyle, lineWidth, box });
      const h = box.maxY - box.minY;
      const w = box.maxX - box.minX;
      if (h >= 16 && h <= 22 && w >= 18) {
        lastPillBox = box;
        lastPillStrokeStyle = strokeStyle;
        lastPillDash = [...lineDash];
      }
    },
    strokeText: (text: string, x: number, y: number, maxWidth?: number) => {
      checkFinite('strokeText', x, y);
      if (maxWidth !== undefined) checkFinite('strokeText.maxWidth', maxWidth);
      strokeTexts.push({ text, x: tx + x * sx, y: ty + y * sy, lineWidth, strokeStyle, font });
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
    },
    measureText: (text: string) => {
      rec.measureCalls += 1;
      measureHistory.push({ text, font });
      if (zeroMeasureWidth) {
        return { width: 0 };
      }
      const px = fontAware ? parseFontPx(font) : 12;
      let width = 0;
      for (let i = 0; i < text.length; i += 1) {
        width += text.charCodeAt(i) > 0x2e7f ? px : px * 0.6;
      }
      return { width };
    },
    fillText: (text: string, x: number, y: number, maxWidth?: number) => {
      checkFinite('fillText', x, y);
      if (maxWidth !== undefined) checkFinite('fillText.maxWidth', maxWidth);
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
        maxWidth,
        font,
        fillStyle,
        cardBox: frameCardBox,
        shadowBox: frameShadowBox,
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

function overlapArea(a: Box2D, b: Box2D): number {
  const ox = Math.min(a.maxX, b.maxX) - Math.max(a.minX, b.minX);
  if (ox <= 0) return 0;
  const oy = Math.min(a.maxY, b.maxY) - Math.max(a.minY, b.minY);
  if (oy <= 0) return 0;
  return ox * oy;
}

function assertArtCompliance(rec: AuditCanvas): void {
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

function makeF5AbyssFumeHudView(overrides: Partial<BossStageHudView> = {}): BossStageHudView {
  return {
    archetypeId: 'f5_abyss_fume',
    bossName: '瘴蚀兽',
    bossTitle: '双瘴渊主 · 瘴蚀兽',
    clan: 'corrode',
    element: 'wood',
    hp: 90,
    maxHp: 220,
    shield: 42,
    phase: 3,
    maxPhases: 3,
    phaseTitle: '终夜归瘴',
    phaseThresholdsBp: [7000, 4500],
    weakness: 2,
    enrageStacks: 2,
    effectiveHostility: 35,
    statuses: [
      { id: 'vulnerable', label: '易伤灼痛', stacks: 2 },
      { id: 'charge_lock', label: '封能锁脉', stacks: 1 },
      { id: 'corrode', label: '蚀骨毒瘴', stacks: 3 },
    ],
    isSelectedTarget: true,
    hasLivingAdds: true,
    charge: null,
    intentSummary: null,
    ...overrides,
  };
}

describe('R69-B7J (bc89bf26 P1-1, P1-2 & AUD-23c8 P2-2): BossStage HUD Top-Row Reserve, Peak-Scale Clamping, Triple Ceremony & Hot-Path GC Fixes', () => {
  it('1. [P1-1] Preserves boss name (>=85% width) and phase title at 1024x640 with 3 statuses + enrage, enforces 5px trailing clearance, and lowers threshold % stroke to 1.2', () => {
    const withAlphaSpy = vi.spyOn(paletteModule, 'withAlpha');
    try {
      // 1a. f5_abyss_fume at 1024x640 with 3 wide statuses + enrageStacks=2
      const rec = createAuditCanvas({ fontAwareMeasure: true });
      const view = makeF5AbyssFumeHudView();
      drawBossHudBar(rec.ctx, view, 0.5, false, 1024);
      assertArtCompliance(rec);

      const bossName = rec.texts.find((t) => t.text === '◎ 双瘴渊主 · 瘴蚀兽');
      const phaseTitle = rec.texts.find((t) => t.text === '终夜归瘴');
      const counterPill = rec.texts.find((t) => t.text === '惧金');
      expect(bossName, 'Boss name must render at 1024x640').toBeDefined();
      expect(phaseTitle, 'Phase title 终夜归瘴 must NOT be swallowed at 1024x640 with 3 statuses + enrage').toBeDefined();
      expect(counterPill?.pillBox, 'Counter pill 惧金 must render cleanly').not.toBeNull();

      const naturalNmW = estimateTextPx('◎ 双瘴渊主 · 瘴蚀兽', 14);
      const naturalPhW = estimateTextPx('终夜归瘴', 12);
      expect(bossName!.maxWidth, 'Boss name maxWidth must remain >= 85% of natural width').toBeGreaterThanOrEqual(
        Math.floor(naturalNmW * 0.85),
      );
      expect(phaseTitle!.maxWidth, 'Phase title 终夜归瘴 must not be squashed').toBeGreaterThanOrEqual(naturalPhW);

      // Left-to-right non-overlap: bossName -> phaseTitle -> counterPill -> leftmost right-side pill (>= 5px gap)
      expect(bossName!.x + bossName!.maxWidth!).toBeLessThanOrEqual(phaseTitle!.x - 5);
      expect(phaseTitle!.x + phaseTitle!.maxWidth!).toBeLessThanOrEqual(counterPill!.pillBox!.minX - 5);

      const rightSidePills = rec.texts.filter(
        (t) =>
          t.pillBox !== null &&
          (t.text.includes('×') || /^\+\d+$/.test(t.text)),
      );
      expect(rightSidePills.length).toBeGreaterThanOrEqual(2);
      const leftmostRightMinX = Math.min(...rightSidePills.map((p) => p.pillBox!.minX));
      expect(
        leftmostRightMinX - counterPill!.pillBox!.maxX,
        'Trailing 5px status clearance must prevent right-side pills from encroaching within 5px of counter pill',
      ).toBeGreaterThanOrEqual(5);

      // 1b. Short phase title does NOT needlessly squash boss name down to 62% of availLeft
      const recShortPh = createAuditCanvas({ fontAwareMeasure: true });
      drawBossHudBar(
        recShortPh.ctx,
        makeF5AbyssFumeHudView({
          phaseTitle: '三阶',
          statuses: [
            { id: 'vulnerable', label: '易伤', stacks: 2 },
            { id: 'charge_lock', label: '封能', stacks: 1 },
            { id: 'corrode', label: '蚀', stacks: 3 },
          ],
        }),
        0.5,
        false,
        1024,
      );
      const shortNm = recShortPh.texts.find((t) => t.text === '◎ 双瘴渊主 · 瘴蚀兽');
      const shortPh = recShortPh.texts.find((t) => t.text === '三阶');
      expect(shortNm).toBeDefined();
      expect(shortPh).toBeDefined();
      expect(shortNm!.maxWidth).toBe(naturalNmW);
      assertArtCompliance(recShortPh);

      // 1b-tight. [R1-P1] Short phase title ('三阶', phW=24 < 36) MUST NOT be swallowed when long bossTitle pins drawW = availLeft - phW - 6
      const recShortPhTight = createAuditCanvas({ fontAwareMeasure: true });
      drawBossHudBar(
        recShortPhTight.ctx,
        makeF5AbyssFumeHudView({
          bossTitle: '双瘴渊主 · 终夜镇渊 · 瘴蚀兽',
          phaseTitle: '三阶',
          enrageStacks: 10,
          statuses: [
            { id: 'vulnerable', label: '易伤灼痛', stacks: 2 },
            { id: 'charge_lock', label: '封能锁脉', stacks: 1 },
            { id: 'corrode', label: '蚀骨毒瘴', stacks: 3 },
          ],
        }),
        0.5,
        false,
        1024,
      );
      const tightShortNm = recShortPhTight.texts.find((t) => t.text === '◎ 双瘴渊主 · 终夜镇渊 · 瘴蚀兽');
      const tightShortPh = recShortPhTight.texts.find((t) => t.text === '三阶');
      expect(tightShortNm, 'Long boss title must render in tight short-phase layout').toBeDefined();
      expect(tightShortPh, 'Short phase title 三阶 (phW < 36) MUST NOT be swallowed when remaining width equals phW').toBeDefined();
      expect(tightShortPh!.maxWidth).toBeGreaterThanOrEqual(estimateTextPx('三阶', 12));
      assertArtCompliance(recShortPhTight);

      // 1c. Exact single measurement of nmL and phT per drawBossHudBar call (no duplicate measurePx)
      const recNoCache = createAuditCanvas({ fontAwareMeasure: true, zeroMeasureWidth: true });
      drawBossHudBar(recNoCache.ctx, view, 0.5, false, 1024);
      const nmMeasures = recNoCache.measureHistory.filter((m) => m.text === '◎ 双瘴渊主 · 瘴蚀兽');
      const phMeasures = recNoCache.measureHistory.filter((m) => m.text === '终夜归瘴');
      expect(nmMeasures, 'nmL must be measured once and reused (never double-measured)').toHaveLength(1);
      expect(phMeasures, 'phT must be measured once and reused (never double-measured)').toHaveLength(1);

      // 1d. [AUD-23c8 P2-2] Threshold % labels use crisp 1.2px stroke (not blurry 2.6px)
      const recThr = createAuditCanvas({ fontAwareMeasure: true });
      drawBossHudBar(
        recThr.ctx,
        makeF5AbyssFumeHudView({
          hp: 200,
          maxHp: 220,
          phase: 1,
          phaseTitle: '赤瘴狙渊',
          phaseThresholdsBp: [7000, 4500],
          enrageStacks: 0,
        }),
        0.5,
        false,
        1280,
      );
      const pctStrokes = recThr.strokeTexts.filter((s) => s.text === '70%' || s.text === '45%');
      expect(pctStrokes.map((s) => s.text)).toEqual(['70%', '45%']);
      for (const s of pctStrokes) {
        expect(s.lineWidth, `Threshold "${s.text}" stroke width must be 1.2`).toBeCloseTo(1.2, 4);
      }
      assertArtCompliance(recThr);

      // 1e. Phase seal lookup & status cache invalidation when stacks/id/label mutate
      const recMut = createAuditCanvas({ fontAwareMeasure: true });
      const stV1: readonly BossStageStatusView[] = [
        { id: 'vulnerable', label: '易伤', stacks: 1 },
        { id: 'corrode', label: '蚀', stacks: 2 },
      ];
      drawBossHudBar(recMut.ctx, makeF5AbyssFumeHudView({ phase: 1, maxPhases: 3, statuses: stV1 }), 0.2, false, 1280);
      expect(recMut.texts.some((t) => t.text === 'Ⅰ/Ⅲ')).toBe(true);
      expect(recMut.texts.some((t) => t.text === '易伤×1')).toBe(true);
      expect(recMut.texts.some((t) => t.text === '蚀×2')).toBe(true);

      recMut.texts.length = 0;
      const stV2: readonly BossStageStatusView[] = [
        { id: 'vulnerable', label: '易伤', stacks: 3 },
        { id: 'echo', label: '鸣', stacks: 2 },
      ];
      drawBossHudBar(recMut.ctx, makeF5AbyssFumeHudView({ phase: 2, maxPhases: 2, statuses: stV2 }), 0.4, false, 1280);
      expect(recMut.texts.some((t) => t.text === 'Ⅱ/Ⅱ')).toBe(true);
      const pVuln3 = recMut.texts.find((t) => t.text === '易伤×3');
      const pEcho2 = recMut.texts.find((t) => t.text === '鸣×2');
      expect(pVuln3).toBeDefined();
      expect(pEcho2).toBeDefined();
      expect(pEcho2!.fillStyle).toBe(CLAN_COLORS.echo);
      expect(pEcho2!.pillDash).toEqual([]);
      assertArtCompliance(recMut);

      // 1e-u32. [R1-P2] Status stacks >= 2^32 (4294967297 -> 1) must NOT alias modulo 2^32 in STATUS_DRAW_STACKS
      recMut.texts.length = 0;
      drawBossHudBar(
        recMut.ctx,
        makeF5AbyssFumeHudView({ statuses: [{ id: 'vulnerable', label: '易伤', stacks: 4294967297 }] }),
        0.5,
        false,
        1280,
      );
      expect(recMut.texts.some((t) => t.text === '易伤×4294967297')).toBe(true);
      recMut.texts.length = 0;
      drawBossHudBar(
        recMut.ctx,
        makeF5AbyssFumeHudView({ statuses: [{ id: 'vulnerable', label: '易伤', stacks: 1 }] }),
        0.6,
        false,
        1280,
      );
      expect(recMut.texts.some((t) => t.text === '易伤×1')).toBe(true);
      expect(recMut.texts.some((t) => t.text === '易伤×4294967297')).toBe(false);
      assertArtCompliance(recMut);

      expect(withAlphaSpy).toHaveBeenCalledTimes(0);
    } finally {
      withAlphaSpy.mockRestore();
    }
  });

  it('2. [P1-2a] Clamps interrupt (1.12x) & phase (1.10x) peak-scale cards+shadows inside [safePadding, w - safePadding] and keeps summon diamond inside [0, w] at 1024x640', () => {
    const withAlphaSpy = vi.spyOn(paletteModule, 'withAlpha');
    try {
      const w = 1024;
      const h = 640;
      const safeMinX = VIEWPORT.safePadding;
      const safeMaxX = w - VIEWPORT.safePadding;

      // 2a. Interrupt card at foeFront (x=780) & near-right anchor (x=940) at peak 1.12x frame (ageMs=10)
      for (const anchorX of [BATTLE_STAGE_SLOTS.foeFront.x, 940] as const) {
        const dInt = new BossStageDirector({ reducedMotion: false, reducedStimulus: false });
        dInt.beginStep();
        dInt.triggerChargeInterrupt({
          ultimateName: '破晓毒渊·超长蓄力绝技名称测试横幅溢出保护',
          selfDamage: 24,
          vulnerableApplied: 2,
          bossPos: { x: anchorX, y: BATTLE_STAGE_SLOTS.foeFront.y },
          seed: 7,
        });
        dInt.update(10); // peak scale ~1.10..1.12x

        const recInt = createAuditCanvas({ fontAwareMeasure: true });
        dInt.drawOverlay(recInt.ctx, w, h);
        const headDraw = recInt.texts.find((t) => t.text.includes('打断成功'));
        expect(headDraw?.cardBox, `interrupt cardBox missing at anchorX=${anchorX}`).toBeTruthy();
        expect(headDraw?.shadowBox, `interrupt shadowBox missing at anchorX=${anchorX}`).toBeTruthy();

        expect(headDraw!.cardBox!.minX, `interrupt card left clipped at anchorX=${anchorX}`).toBeGreaterThanOrEqual(safeMinX);
        expect(headDraw!.cardBox!.maxX, `interrupt card right clipped at anchorX=${anchorX}`).toBeLessThanOrEqual(safeMaxX);
        expect(headDraw!.shadowBox!.minX, `interrupt shadow left clipped at anchorX=${anchorX}`).toBeGreaterThanOrEqual(safeMinX);
        expect(headDraw!.shadowBox!.maxX, `interrupt shadow right clipped at anchorX=${anchorX}`).toBeLessThanOrEqual(safeMaxX);

        // interruptRect must match painted cardBox to 0px
        const internal = dInt as unknown as {
          interruptRect: { active: boolean; x1: number; y1: number; x2: number; y2: number };
        };
        expect(internal.interruptRect.active).toBe(true);
        expect(internal.interruptRect.x1).toBeCloseTo(headDraw!.cardBox!.minX, 3);
        expect(internal.interruptRect.x2).toBeCloseTo(headDraw!.cardBox!.maxX, 3);
        assertArtCompliance(recInt);
      }

      // 2b. Wide phase card at peak 1.10x frame (ageMs=10) at 1024x640 must keep BOTH card & shadow inside [16, 1008]
      const dPhase = new BossStageDirector({ reducedMotion: false, reducedStimulus: false });
      dPhase.beginStep();
      dPhase.triggerPhaseChange({
        fromPhase: 1,
        toPhase: 3,
        phaseTitle: '连破二/三阶 · 终夜归瘴 · 极宽阶段标题溢出边界保护校验',
        detailTag: '护盾 +160 · 速度 +6 · 穿盾毒潮全阵覆盖 · 切金打断窗口开启 · 终夜狂暴增幅校验文案',
        bossPos: BATTLE_STAGE_SLOTS.foeFront,
        viewportWidth: w,
        viewportHeight: h,
        seed: 9,
      });
      dPhase.update(10); // peak scale ~1.09..1.10x

      const recPhase = createAuditCanvas({ fontAwareMeasure: true });
      dPhase.drawOverlay(recPhase.ctx, w, h);
      const phHead = recPhase.texts.find((t) => t.text.includes('终夜归瘴'));
      expect(phHead?.cardBox).toBeTruthy();
      expect(phHead?.shadowBox).toBeTruthy();
      expect(phHead!.cardBox!.minX, 'peak phase card minX must stay >= safePadding').toBeGreaterThanOrEqual(safeMinX);
      expect(phHead!.cardBox!.maxX, 'peak phase card maxX must stay <= w - safePadding').toBeLessThanOrEqual(safeMaxX);
      expect(phHead!.shadowBox!.minX, 'peak phase shadow minX must stay >= safePadding').toBeGreaterThanOrEqual(safeMinX);
      expect(phHead!.shadowBox!.maxX, 'peak phase shadow maxX must stay <= w - safePadding').toBeLessThanOrEqual(safeMaxX);

      const phInternal = dPhase as unknown as {
        phaseRect: { active: boolean; x1: number; y1: number; x2: number; y2: number };
      };
      expect(phInternal.phaseRect.active).toBe(true);
      expect(phInternal.phaseRect.x1).toBeCloseTo(phHead!.cardBox!.minX, 3);
      expect(phInternal.phaseRect.x2).toBeCloseTo(phHead!.cardBox!.maxX, 3);
      assertArtCompliance(recPhase);

      // 2c. drawSummon diamond at foeBackSlots[1] (x=1156) & left edge (x=10) on 1024x640 must NEVER overflow [0, 1024]
      for (const slotX of [BATTLE_STAGE_SLOTS.foeBackSlots[1].x, 10] as const) {
        const dSum = new BossStageDirector({ reducedMotion: false, reducedStimulus: false });
        dSum.beginStep();
        dSum.triggerSummonArrival({
          speciesName: '苔蚀兽',
          slotPos: { x: slotX, y: BATTLE_STAGE_SLOTS.foeBackSlots[1].y },
        });
        dSum.update(280); // grow === 1.0 (peak diamond half-width 44 + stroke 2)

        const recSum = createAuditCanvas({ fontAwareMeasure: true });
        dSum.drawOverlay(recSum.ctx, w, h);
        const outerDiamond = recSum.strokePaths.find(
          (p) => p.strokeStyle === PALETTE.foeOchre && p.lineWidth === 2,
        );
        expect(outerDiamond, `summon outer diamond missing for slotX=${slotX}`).toBeDefined();
        expect(outerDiamond!.box.minX - 1, `summon diamond left overflows 0 at slotX=${slotX}`).toBeGreaterThanOrEqual(0);
        expect(outerDiamond!.box.maxX + 1, `summon diamond right overflows ${w} at slotX=${slotX}`).toBeLessThanOrEqual(w);
        assertArtCompliance(recSum);
      }

      expect(withAlphaSpy).toHaveBeenCalledTimes(0);
    } finally {
      withAlphaSpy.mockRestore();
    }
  });

  it('3. [P1-2b] Prevents elemShift fallback overlap onto interrupt in 1024x640 triple ceremony (narrows to >=120px flank for 0px overlap, or min-overlap near maxSafeY on ultra-narrow viewports)', () => {
    const withAlphaSpy = vi.spyOn(paletteModule, 'withAlpha');
    try {
      // 3a. 1024x640 same-turn triple ceremony at peak entrance frame (ageMs=5):
      // wide interrupt (~570px) + wide coalesced phase (~620px) leave 0 vertical gaps (<28px) and flanks (~185..210px) < full elemShift bw (~260px),
      // so full-bw findElementShiftSidestep fails -> MUST narrow to widest flank (>=120px) for 0px overlap!
      for (const ageMs of [5, 16] as const) {
        const dir = new BossStageDirector({ reducedMotion: false, reducedStimulus: false });
        dir.beginStep();
        dir.triggerChargeInterrupt({
          ultimateName: '破晓毒渊·全阵穿盾蓄力已破·双瘴渊主终夜反噬破盾窗口开启校验',
          selfDamage: 22,
          vulnerableApplied: 2,
          bossPos: { x: 512, y: BATTLE_STAGE_SLOTS.foeFront.y },
          seed: 21,
        });
        dir.triggerPhaseChange({
          fromPhase: 1,
          toPhase: 2,
          phaseTitle: '浊潮返噬',
          detailTag: '护盾 +64 · 速度 +4 · 全阵毒潮增幅测试',
          bossPos: { x: 512, y: BATTLE_STAGE_SLOTS.foeFront.y },
          viewportWidth: 1024,
          viewportHeight: 640,
          seed: 21,
        });
        dir.triggerPhaseChange({
          fromPhase: 2,
          toPhase: 3,
          phaseTitle: '终夜归瘴',
          detailTag: '护盾 +40 · 速度 +2 · 穿盾破晓毒渊增幅测试',
          bossPos: { x: 512, y: BATTLE_STAGE_SLOTS.foeFront.y },
          viewportWidth: 1024,
          viewportHeight: 640,
          seed: 22,
        });
        dir.triggerElementShift({
          fromElement: 'fire',
          toElement: 'water',
          bossPos: { x: 512, y: BATTLE_STAGE_SLOTS.foeFront.y },
          seed: 21,
        });
        dir.triggerElementShift({
          fromElement: 'water',
          toElement: 'wood',
          bossPos: { x: 512, y: BATTLE_STAGE_SLOTS.foeFront.y },
          seed: 22,
        });
        dir.update(ageMs);

        const rec = createAuditCanvas({ fontAwareMeasure: true });
        dir.drawOverlay(rec.ctx, 1024, 640);
        const intBox = rec.texts.find((t) => t.text.includes('打断成功'))?.cardBox;
        const phBox = rec.texts.find((t) => t.text.includes('终夜归瘴'))?.cardBox;
        const shBox = rec.texts.find((t) => t.text.includes('五行转相'))?.cardBox;

        expect(intBox, `interrupt box missing at ageMs=${ageMs}`).toBeTruthy();
        expect(phBox, `phase box missing at ageMs=${ageMs}`).toBeTruthy();
        expect(shBox, `elemShift box missing at ageMs=${ageMs}`).toBeTruthy();

        expect(shBox!.minX).toBeGreaterThanOrEqual(VIEWPORT.safePadding);
        expect(shBox!.maxX).toBeLessThanOrEqual(1024 - VIEWPORT.safePadding);
        expect(shBox!.minY).toBeGreaterThanOrEqual(192);
        expect(shBox!.maxY).toBeLessThanOrEqual(388);
        expect(shBox!.maxX - shBox!.minX, 'narrowed elemShift badge must keep >= 120px width').toBeGreaterThanOrEqual(120);
        expect(boxesOverlap(shBox!, intBox!), `elemShift MUST NOT overlap interrupt at ageMs=${ageMs}`).toBe(false);
        expect(boxesOverlap(shBox!, phBox!), `elemShift MUST NOT overlap phase at ageMs=${ageMs}`).toBe(false);
        assertArtCompliance(rec);
      }

      // 3b. Ultra-narrow viewport (w=640, h=640, ageMs=5) where NO >=120px flank exists on either side of wide interrupt/phase:
      // MUST NOT fall back blindly onto interrupt at preferredY; MUST select minimum-overlap position (preferring near maxSafeY=360)
      const dNarrow = new BossStageDirector({ reducedMotion: false, reducedStimulus: false });
      dNarrow.beginStep();
      dNarrow.triggerChargeInterrupt({
        ultimateName: '破晓毒渊·极窄屏全宽打断测试卡片',
        selfDamage: 22,
        vulnerableApplied: 2,
        bossPos: { x: 320, y: 312 },
        seed: 31,
      });
      dNarrow.triggerPhaseChange({
        fromPhase: 1,
        toPhase: 3,
        phaseTitle: '终夜归瘴·极窄屏全宽阶段牌匾',
        detailTag: '护盾 +104 · 速度 +6 · 全阵穿盾毒渊',
        bossPos: { x: 320, y: 312 },
        viewportWidth: 640,
        viewportHeight: 640,
        seed: 31,
      });
      dNarrow.triggerElementShift({
        fromElement: 'fire',
        toElement: 'water',
        bossPos: { x: 320, y: 312 },
        seed: 31,
      });
      dNarrow.triggerElementShift({
        fromElement: 'water',
        toElement: 'wood',
        bossPos: { x: 320, y: 312 },
        seed: 32,
      });
      dNarrow.update(5);

      const recNarrow = createAuditCanvas({ fontAwareMeasure: true });
      dNarrow.drawOverlay(recNarrow.ctx, 640, 640);
      const nInt = recNarrow.texts.find((t) => t.text.includes('打断成功'))!.cardBox!;
      const nPh = recNarrow.texts.find((t) => t.text.includes('终夜归瘴'))!.cardBox!;
      const nSh = recNarrow.texts.find((t) => t.text.includes('五行转相'))!.cardBox!;

      expect(nSh.minY).toBeGreaterThanOrEqual(192);
      expect(nSh.maxY).toBeLessThanOrEqual(388);
      // Must avoid stacking straight onto interrupt (preferredY ~ 194 overlaps interrupt 100%)
      expect(overlapArea(nSh, nInt), 'ultra-narrow fallback must NOT sit directly on top of interrupt').toBe(0);
      // Total overlap area must be drastically smaller than blind preferredY (~28 * bw)
      const totalOverlap = overlapArea(nSh, nInt) + overlapArea(nSh, nPh);
      const badgeArea = (nSh.maxX - nSh.minX) * (nSh.maxY - nSh.minY);
      expect(totalOverlap).toBeLessThan(badgeArea * 0.35);
      assertArtCompliance(recNarrow);

      expect(withAlphaSpy).toHaveBeenCalledTimes(0);
    } finally {
      withAlphaSpy.mockRestore();
    }
  });

  it('4. [P1-2c] Eliminates drawOverlay double computeCardBoxWidth, removes measurePx string key churn, and passes zero-GC steady-state & hygiene checks', () => {
    const withAlphaSpy = vi.spyOn(paletteModule, 'withAlpha');
    try {
      // 4a. Zero double computeCardBoxWidth in drawOverlay (unleash + interrupt + phase + defeat)
      // Using zeroMeasureWidth bypasses WIDTH_CACHE so every computeCardBoxWidth invocation is directly observable!
      const dAll = new BossStageDirector({ reducedMotion: true });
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
        seed: 41,
      });
      dAll.triggerPhaseChange({
        fromPhase: 1,
        toPhase: 2,
        phaseTitle: '赤炉焚渊',
        detailTag: '护盾 +40 · 速度 +2',
        bossPos: BATTLE_STAGE_SLOTS.foeFront,
        viewportWidth: 1280,
        viewportHeight: 720,
        seed: 41,
      });
      dAll.update(200);

      const recUncached = createAuditCanvas({ fontAwareMeasure: true, zeroMeasureWidth: true });
      dAll.drawOverlay(recUncached.ctx, 1280, 720);
      expect(recUncached.measureHistory.filter((m) => m.text.includes('绝技倾泻'))).toHaveLength(1);
      expect(recUncached.measureHistory.filter((m) => m.text.includes('打断成功'))).toHaveLength(1);
      expect(recUncached.measureHistory.filter((m) => m.text.includes('赤炉焚渊'))).toHaveLength(1);
      expect(recUncached.measureHistory.filter((m) => m.text.includes('护盾 +40'))).toHaveLength(1);

      const dDef = new BossStageDirector({ reducedMotion: true });
      dDef.beginStep();
      dDef.triggerBossDefeated({
        isFinalBoss: true,
        archetypeId: 'f5_abyss_fume',
        maxPhases: 3,
        outcome: 'slain',
        bossName: '双瘴渊主 · 瘴蚀兽',
        rewardSummary: '全队回血 +30 · 获赠遗物',
        viewportWidth: 1280,
        viewportHeight: 720,
      });
      dDef.update(240);
      const recDefUncached = createAuditCanvas({ fontAwareMeasure: true, zeroMeasureWidth: true });
      dDef.drawOverlay(recDefUncached.ctx, 1280, 720);
      expect(recDefUncached.measureHistory.filter((m) => m.text.includes('终夜伏诛'))).toHaveLength(1);
      expect(recDefUncached.measureHistory.filter((m) => m.text === '双瘴渊主 · 瘴蚀兽')).toHaveLength(1);
      expect(recDefUncached.measureHistory.filter((m) => m.text.includes('全队回血'))).toHaveLength(1);

      // 4b. Steady-state HUD + Director renders incur 0 measureText calls across 10 frames and preserve 2-level LRU cap <= 256
      const recSteady = createAuditCanvas({ fontAwareMeasure: true });
      const hudView = makeF5AbyssFumeHudView({
        hp: 200,
        maxHp: 220,
        phase: 1,
        phaseThresholdsBp: [7000, 4500],
      });
      drawBossHudBar(recSteady.ctx, hudView, 0.1, false, 1024);
      const warmHudCalls = recSteady.measureCalls;
      expect(warmHudCalls).toBeGreaterThan(0);
      for (let f = 0; f < 10; f += 1) {
        drawBossHudBar(recSteady.ctx, hudView, 0.1 + (f + 1) * 0.016, false, 1024);
      }
      expect(recSteady.measureCalls).toBe(warmHudCalls);

      // Eviction stress test (>300 unique boss titles) must remain fast & bounded without leaking
      const recEvict = createAuditCanvas({ fontAwareMeasure: true });
      for (let i = 0; i < 300; i += 1) {
        drawBossHudBar(
          recEvict.ctx,
          makeF5AbyssFumeHudView({
            bossTitle: `试炼首领${i}`,
            bossName: `镇守${i}`,
            hp: 100 + (i % 50),
            maxHp: 220,
          }),
          i * 0.016,
          true,
          1024,
        );
      }
      const afterStress = recEvict.measureCalls;
      // Most recent entry (i=299) must remain cached in WIDTH_CACHE (0 new measureText calls)
      drawBossHudBar(
        recEvict.ctx,
        makeF5AbyssFumeHudView({
          bossTitle: '试炼首领299',
          bossName: '镇守299',
          hp: 100 + (299 % 50),
          maxHp: 220,
        }),
        301 * 0.016,
        true,
        1024,
      );
      expect(recEvict.measureCalls, 'Most recent entry i=299 must remain cached in WIDTH_CACHE').toBe(afterStress);
      // Oldest entry (i=0) must have been evicted by <=256 LRU cap (> afterStress measureText calls)
      drawBossHudBar(
        recEvict.ctx,
        makeF5AbyssFumeHudView({
          bossTitle: '试炼首领0',
          bossName: '镇守0',
          hp: 100,
          maxHp: 220,
        }),
        302 * 0.016,
        true,
        1024,
      );
      expect(recEvict.measureCalls, 'Oldest entry i=0 must be evicted after 300 unique titles (cap <= 256)').toBeGreaterThan(afterStress);
      assertArtCompliance(recEvict);

      expect(withAlphaSpy).toHaveBeenCalledTimes(0);
    } finally {
      withAlphaSpy.mockRestore();
    }

    // 4c. Source-level hygiene & hot-path allocation guards on src/render/bossStage.ts
    const src = fs.readFileSync(path.resolve(process.cwd(), 'src/render/bossStage.ts'), 'utf8');
    expect(findForbiddenTerm(src)).toBeNull();
    expect(src).not.toMatch(/:\s*any\b|\bas\s+any\b|<any>|@ts-ignore|eslint-disable|Math\.random|JSON\.stringify/);
    expect(src).not.toContain('`${font}\\0${text}`');
    expect(src).toContain('STATUS_DRAW_LABELS');
    expect(src).toContain('OVERFLOW_PLUS_LABELS');
    expect(src).toContain('PCT_LABELS');
  });
});
