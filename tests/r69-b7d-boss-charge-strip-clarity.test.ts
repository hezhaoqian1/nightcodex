import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { findForbiddenTerm } from '../src/data/index';
import {
  drawBossHudBar,
  formatInterruptInstruction,
  getBossPresentationMeta,
  resolveBossHudLayout,
  type BossStageChargeView,
  type BossStageHudView,
} from '../src/render/bossStage';
import * as paletteModule from '../src/render/palette';
import { PALETTE } from '../src/render/palette';

interface RecordedText {
  readonly text: string;
  readonly x: number;
  readonly y: number;
  readonly maxWidth?: number;
  readonly font: string;
  readonly align: CanvasTextAlign;
}

interface RecordedShape {
  readonly minX: number;
  readonly maxX: number;
  readonly minY: number;
  readonly maxY: number;
  readonly fillStyle: string;
}

interface RecordingCanvas {
  readonly ctx: CanvasRenderingContext2D;
  readonly texts: RecordedText[];
  readonly shapes: RecordedShape[];
  readonly fonts: string[];
  readonly colors: string[];
  readonly nonFinite: string[];
  measureCalls: number;
  saveDepth: number;
  minSaveDepth: number;
  measureWidth: (text: string) => number;
}

function createRecordingCanvas(cjkPx = 12, asciiPx = 7.2): RecordingCanvas {
  const texts: RecordedText[] = [];
  const shapes: RecordedShape[] = [];
  const fonts: string[] = [];
  const colors: string[] = [];
  const nonFinite: string[] = [];

  const stack: Array<{
    tx: number;
    ty: number;
    font: string;
    fillStyle: string;
    strokeStyle: string;
    globalAlpha: number;
  }> = [];

  let tx = 0;
  let ty = 0;
  let font = '12px sans-serif';
  let textAlign: CanvasTextAlign = 'left';
  let fillStyle: string = PALETTE.inkDeep;
  let strokeStyle: string = PALETTE.inkDeep;
  let globalAlpha = 1;
  let pathMinX = Infinity;
  let pathMaxX = -Infinity;
  let pathMinY = Infinity;
  let pathMaxY = -Infinity;

  const checkFinite = (label: string, ...vals: number[]): void => {
    for (const v of vals) {
      if (!Number.isFinite(v)) nonFinite.push(`${label}:${String(v)}`);
    }
  };

  const trackPt = (x: number, y: number): void => {
    checkFinite('pt', x, y);
    const gx = x + tx;
    const gy = y + ty;
    if (gx < pathMinX) pathMinX = gx;
    if (gx > pathMaxX) pathMaxX = gx;
    if (gy < pathMinY) pathMinY = gy;
    if (gy > pathMaxY) pathMaxY = gy;
  };

  const measureWidth = (text: string): number => {
    let width = 0;
    for (let i = 0; i < text.length; i += 1) {
      width += text.charCodeAt(i) > 0x2e7f ? cjkPx : asciiPx;
    }
    return Math.ceil(width);
  };

  const rec: RecordingCanvas = {
    ctx: null as unknown as CanvasRenderingContext2D,
    texts,
    shapes,
    fonts,
    colors,
    nonFinite,
    measureCalls: 0,
    saveDepth: 0,
    minSaveDepth: 0,
    measureWidth,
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
    get textAlign() {
      return textAlign;
    },
    set textAlign(v: CanvasTextAlign) {
      textAlign = v;
    },
    textBaseline: 'middle',
    lineWidth: 1,
    lineJoin: 'miter',
    lineCap: 'butt',
    miterLimit: 10,
    get globalAlpha() {
      return globalAlpha;
    },
    set globalAlpha(v: number) {
      checkFinite('globalAlpha', v);
      globalAlpha = v;
    },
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
      stack.push({ tx, ty, font, fillStyle, strokeStyle, globalAlpha });
    },
    restore: () => {
      rec.saveDepth -= 1;
      if (rec.saveDepth < rec.minSaveDepth) rec.minSaveDepth = rec.saveDepth;
      const prev = stack.pop();
      if (prev) {
        tx = prev.tx;
        ty = prev.ty;
        font = prev.font;
        fillStyle = prev.fillStyle;
        strokeStyle = prev.strokeStyle;
        globalAlpha = prev.globalAlpha;
      }
    },
    translate: (dx: number, dy: number) => {
      checkFinite('translate', dx, dy);
      tx += dx;
      ty += dy;
    },
    scale: (sx: number, sy: number) => {
      checkFinite('scale', sx, sy);
    },
    rotate: (a: number) => {
      checkFinite('rotate', a);
    },
    beginPath: () => {
      pathMinX = Infinity;
      pathMaxX = -Infinity;
      pathMinY = Infinity;
      pathMaxY = -Infinity;
    },
    closePath: noop,
    clip: noop,
    fill: () => {
      if (Number.isFinite(pathMinX) && Number.isFinite(pathMaxX)) {
        shapes.push({
          minX: pathMinX,
          maxX: pathMaxX,
          minY: pathMinY,
          maxY: pathMaxY,
          fillStyle,
        });
      }
    },
    stroke: noop,
    setLineDash: noop,
    strokeText: (_text: string, x: number, y: number, maxWidth?: number) => {
      checkFinite('strokeText', x, y, ...(maxWidth !== undefined ? [maxWidth] : []));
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
      checkFinite('fillRect', x, y, w, h);
    },
    strokeRect: (x: number, y: number, w: number, h: number) => {
      checkFinite('strokeRect', x, y, w, h);
    },
    measureText: (text: string) => {
      rec.measureCalls += 1;
      let width = 0;
      for (let i = 0; i < text.length; i += 1) {
        width += text.charCodeAt(i) > 0x2e7f ? cjkPx : asciiPx;
      }
      return { width };
    },
    fillText: (text: string, x: number, y: number, maxWidth?: number) => {
      checkFinite('fillText', x, y, ...(maxWidth !== undefined ? [maxWidth] : []));
      texts.push({ text, x: x + tx, y: y + ty, maxWidth, font, align: textAlign });
    },
  };

  (rec as { ctx: CanvasRenderingContext2D }).ctx = raw as unknown as CanvasRenderingContext2D;
  return rec;
}

function assertArtCompliance(rec: RecordingCanvas): void {
  expect(rec.saveDepth).toBe(0);
  expect(rec.minSaveDepth).toBeGreaterThanOrEqual(0);
  expect(rec.nonFinite).toEqual([]);
  for (const font of rec.fonts) {
    const match = font.match(/(\d+(?:\.\d+)?)px/);
    expect(match, `Invalid font "${font}"`).not.toBeNull();
    expect(Number(match![1]), `Font below 12px: "${font}"`).toBeGreaterThanOrEqual(12);
  }
  for (const color of rec.colors) {
    const upper = color.trim().toUpperCase();
    expect(upper).not.toBe('#000');
    expect(upper).not.toBe('#000000');
    expect(upper).not.toBe('#FFF');
    expect(upper).not.toBe('#FFFFFF');
  }
}

function makeChargeHudView(
  chargeOverrides: Partial<BossStageChargeView> = {},
  hudOverrides: Partial<BossStageHudView> = {},
): BossStageHudView {
  const charge: BossStageChargeView = {
    ultimateId: 'abyss_fume_cataclysm',
    ultimateName: '破晓毒渊',
    element: 'wood',
    remainingTurns: 2,
    interruptLabel: '打断：击破护盾',
    targetSummary: '全阵',
    targetRow: 'all',
    estimatedPower: 52,
    pierceShield: false,
    ...chargeOverrides,
  };
  return {
    archetypeId: 'f5_abyss_fume',
    bossName: '瘴蚀兽',
    bossTitle: '双瘴渊主 · 瘴蚀兽',
    clan: 'corrode',
    element: 'wood',
    hp: 140,
    maxHp: 220,
    shield: 40,
    phase: 3,
    maxPhases: 3,
    phaseTitle: '终夜归瘴',
    phaseThresholdsBp: [7000, 4500],
    weakness: 1,
    enrageStacks: 0,
    effectiveHostility: 35,
    isSelectedTarget: true,
    hasLivingAdds: true,
    intentSummary: null,
    charge,
    ...hudOverrides,
  };
}

function findInterruptPillBox(rec: RecordingCanvas, viewportWidth: number): RecordedShape {
  const layout = resolveBossHudLayout(viewportWidth);
  const chargeTop = layout.chargeStripY;
  const chargeBottom = chargeTop + layout.chargeHeight;
  const pill = rec.shapes.find(
    (s) =>
      s.fillStyle === PALETTE.amberBright &&
      s.minY >= chargeTop &&
      s.maxY <= chargeBottom &&
      s.maxX >= layout.x + layout.width - 12,
  );
  expect(pill, `Expected right-hand amber interrupt pill in charge strip at vw=${viewportWidth}`).toBeDefined();
  return pill!;
}

function findChargeHeadline(rec: RecordingCanvas, viewportWidth: number): RecordedText {
  const layout = resolveBossHudLayout(viewportWidth);
  const chargeTop = layout.chargeStripY;
  const chargeBottom = chargeTop + layout.chargeHeight;
  const head = rec.texts.find(
    (t) => t.y >= chargeTop && t.y <= chargeBottom && t.text.startsWith('⚠'),
  );
  expect(head, `Expected charge headline starting with ⚠ at vw=${viewportWidth}`).toBeDefined();
  return head!;
}

describe('R69-B7D: Boss Charge Strip De-squashing, Anti-Overlap, Target Badge Preservation & Main-Active Reference Copy', () => {
  it('1. [AUD-8b0e P1-5b/c] prevents overlap with right interrupt pill (x + maxWidth <= pillX - 4) and horizontal squash (< 0.78) at 1024x640 with pierceShield + back snipe + long interrupt, enforces >= 120px badge reserve, and uses ellipsis fallback on extreme narrow viewports', () => {
    for (const [cjkPx, asciiPx] of [
      [12, 7.2],
      [13, 7.8],
    ] as const) {
      for (const rem of [2, 1] as const) {
        const crowdedView = makeChargeHudView({
          ultimateId: 'abyss_fume_cataclysm',
          ultimateName: '终夜双瘴破晓毒渊',
          element: 'wood',
          remainingTurns: rem,
          interruptLabel: '打断：持续施加金行克制击破护盾并封能反制绝技',
          targetSummary: '后排',
          targetRow: 'back',
          estimatedPower: 92,
          pierceShield: true,
        });

        const rec = createRecordingCanvas(cjkPx, asciiPx);
        drawBossHudBar(rec.ctx, crowdedView, 0.5, false, 1024);

        const pillBox = findInterruptPillBox(rec, 1024);
        const head = findChargeHeadline(rec, 1024);
        expect(head.maxWidth).toBeDefined();

        const drawW = head.maxWidth!;
        const naturalW = rec.measureWidth(head.text);
        const squashRatio = Math.min(1, drawW / Math.max(1, naturalW));

        expect(
          head.x + drawW,
          `Headline "${head.text}" overlapped interrupt pill (x=${head.x}, drawW=${drawW}, pillX=${pillBox.minX})`,
        ).toBeLessThanOrEqual(pillBox.minX - 4);
        expect(
          squashRatio,
          `Headline "${head.text}" squashed below 0.78 (drawW=${drawW}, naturalW=${naturalW}, ratio=${squashRatio.toFixed(3)})`,
        ).toBeGreaterThanOrEqual(0.78);
        expect(head.text).toContain('92');
        assertArtCompliance(rec);
      }
    }

    // Mid-narrow viewport (vw=760): old 64px reserve drew both 穿盾+后排狙击 leaving ~66px (~28% squash);
    // new >=120px reserve keeps headline legible (>=0.78) and strictly <= pillX - 4
    const midNarrowView = makeChargeHudView({
      ultimateName: '破晓毒渊',
      remainingTurns: 1,
      interruptLabel: '打断：持续施加金行克制击破护盾并封能反制绝技',
      targetSummary: '后排',
      targetRow: 'back',
      estimatedPower: 92,
      pierceShield: true,
    });
    const recMid = createRecordingCanvas();
    drawBossHudBar(recMid.ctx, midNarrowView, 0.5, false, 760);
    const midPillBox = findInterruptPillBox(recMid, 760);
    const midHead = findChargeHeadline(recMid, 760);
    expect(midHead.maxWidth).toBeDefined();
    expect(midHead.x + midHead.maxWidth!).toBeLessThanOrEqual(midPillBox.minX - 4);
    expect(Math.min(1, midHead.maxWidth! / Math.max(1, recMid.measureWidth(midHead.text)))).toBeGreaterThanOrEqual(
      0.78,
    );
    assertArtCompliance(recMid);

    // Extreme narrow viewport (vw=520, sw=280): NEVER overflow pillX - 4, NEVER squash below 0.78, and degrade via ellipsis '…'
    const ultraNarrowView = makeChargeHudView({
      ultimateName: '终夜双瘴破晓毒渊',
      remainingTurns: 1,
      interruptLabel: '打断：持续施加金行克制击破护盾并封能反制绝技',
      targetSummary: '全阵',
      targetRow: 'all',
      estimatedPower: 92,
      pierceShield: true,
    });
    const recTiny = createRecordingCanvas();
    drawBossHudBar(recTiny.ctx, ultraNarrowView, 0.5, false, 520);
    const tinyPillBox = findInterruptPillBox(recTiny, 520);
    const tinyHead = findChargeHeadline(recTiny, 520);
    expect(tinyHead.maxWidth).toBeDefined();
    expect(tinyHead.x + tinyHead.maxWidth!).toBeLessThanOrEqual(tinyPillBox.minX - 4);
    expect(Math.min(1, tinyHead.maxWidth! / Math.max(1, recTiny.measureWidth(tinyHead.text)))).toBeGreaterThanOrEqual(
      0.78,
    );
    expect(tinyHead.text).toContain('…');
    assertArtCompliance(recTiny);
  });

  it('2. [AUD-8b0e P1-5c] preserves 全体 target pill on 1024x640 f5_warden_brazier with pierceShield=true + targetRow=all even under long interrupt labels without squashing below 0.78 or overlapping pillX', () => {
    const meta = getBossPresentationMeta('f5_warden_brazier', 3, 'brazier_cataclysm', 'earth');
    const interruptCases = [
      formatInterruptInstruction(['counter_element', 'shield_break', 'charge_lock'], 'earth'),
      '打断：持续施加木行克制击破古炉护盾并施加封能反制',
    ] as const;

    for (const [cjkPx, asciiPx] of [
      [12, 7.2],
      [13, 7.8],
    ] as const) {
      for (const rem of [1, 2] as const) {
        for (const interruptLabel of interruptCases) {
          const brazierView: BossStageHudView = {
            archetypeId: 'f5_warden_brazier',
            bossName: meta.bossName,
            bossTitle: meta.bossTitle,
            clan: 'ember',
            element: 'earth',
            hp: 62,
            maxHp: 210,
            shield: 48,
            phase: 3,
            maxPhases: 3,
            phaseTitle: meta.phaseTitle,
            phaseThresholdsBp: [6500, 3000],
            weakness: 1,
            enrageStacks: 0,
            effectiveHostility: 45,
            isSelectedTarget: true,
            hasLivingAdds: false,
            intentSummary: null,
            charge: {
              ultimateId: 'brazier_cataclysm',
              ultimateName: meta.ultimateName,
              element: 'earth',
              remainingTurns: rem,
              interruptLabel,
              targetSummary: '全体',
              targetRow: 'all',
              estimatedPower: 58,
              pierceShield: true,
            },
          };

          const rec = createRecordingCanvas(cjkPx, asciiPx);
          drawBossHudBar(rec.ctx, brazierView, 0.5, false, 1024);

          const pillBox = findInterruptPillBox(rec, 1024);
          const head = findChargeHeadline(rec, 1024);
          const targetText = rec.texts.find((t) => t.text === '全体');

          expect(rec.texts.some((t) => t.text === '穿盾')).toBe(true);
          expect(
            targetText,
            `全体 target badge was silently dropped (cjk=${cjkPx}, rem=${rem}, interrupt="${interruptLabel}")`,
          ).toBeDefined();
          expect(head.maxWidth).toBeDefined();

          const drawW = head.maxWidth!;
          const naturalW = rec.measureWidth(head.text);
          expect(Math.min(1, drawW / Math.max(1, naturalW))).toBeGreaterThanOrEqual(0.78);

          const layout = resolveBossHudLayout(1024);
          const targetBox = rec.shapes.find(
            (s) =>
              s.minY >= layout.chargeStripY &&
              s.maxY <= layout.chargeStripY + layout.chargeHeight &&
              s.minX <= targetText!.x &&
              s.maxX >= targetText!.x &&
              s.maxX < pillBox.minX,
          );
          expect(targetBox, 'Expected bounding pill box for 全体 target badge').toBeDefined();
          expect(targetBox!.minX).toBeGreaterThanOrEqual(head.x + drawW + 4);
          expect(targetBox!.maxX).toBeLessThanOrEqual(pillBox.minX - 4);
          assertArtCompliance(rec);
        }
      }
    }
  });

  it('3. [R96-Play-3][P2] clarifies active-front reference subject (主战) in charge damage warning across full, compact, and short tiers while preserving 预计 N 伤 compatibility', () => {
    // Full tier at 1280x720: contains 主战 AND preserves 预计 46 伤 substring
    const desktopView = makeChargeHudView({
      ultimateName: '渊潮覆坛',
      remainingTurns: 1,
      interruptLabel: '打断：击破护盾',
      targetSummary: '全阵',
      targetRow: 'all',
      estimatedPower: 46,
      pierceShield: false,
    });
    const rec1280 = createRecordingCanvas();
    drawBossHudBar(rec1280.ctx, desktopView, 0.4, false, 1280);
    const head1280 = findChargeHeadline(rec1280, 1280);
    expect(head1280.text).toContain('主战');
    expect(head1280.text).toContain('预计 46 伤');
    assertArtCompliance(rec1280);

    // Compact tier at 1024x640 (pierceShield + 全阵 + 3-route): still contains 主战 and 46伤
    const compactView = makeChargeHudView({
      ultimateName: '破晓毒渊',
      remainingTurns: 1,
      interruptLabel: formatInterruptInstruction(['counter_element', 'shield_break', 'charge_lock'], 'wood'),
      targetSummary: '全阵',
      targetRow: 'all',
      estimatedPower: 46,
      pierceShield: true,
    });
    const rec1024 = createRecordingCanvas();
    drawBossHudBar(rec1024.ctx, compactView, 0.4, false, 1024);
    const head1024 = findChargeHeadline(rec1024, 1024);
    expect(head1024.text).toContain('主战');
    expect(head1024.text).toContain('46');
    assertArtCompliance(rec1024);

    // Tier-2 short fallback at crowded 1024x640: respects row-aware subject (后排 for back, 主战 for all/front)
    const shortBackView = makeChargeHudView({
      ultimateName: '终夜双瘴破晓毒渊',
      remainingTurns: 2,
      interruptLabel: '打断：持续施加金行克制击破护盾并封能反制绝技',
      targetSummary: '后排',
      targetRow: 'back',
      estimatedPower: 84,
      pierceShield: true,
    });
    const recShortBack = createRecordingCanvas();
    drawBossHudBar(recShortBack.ctx, shortBackView, 0.4, false, 1024);
    const headShortBack = findChargeHeadline(recShortBack, 1024);
    expect(headShortBack.text).toContain('后排');
    expect(headShortBack.text).toContain('84');
    assertArtCompliance(recShortBack);

    const shortAllView = makeChargeHudView({
      ultimateName: '终夜双瘴破晓毒渊',
      remainingTurns: 2,
      interruptLabel: '打断：持续施加金行克制击破护盾并封能反制绝技',
      targetSummary: '全体',
      targetRow: 'all',
      estimatedPower: 84,
      pierceShield: true,
    });
    const recShortAll = createRecordingCanvas();
    drawBossHudBar(recShortAll.ctx, shortAllView, 0.4, false, 1024);
    const headShortAll = findChargeHeadline(recShortAll, 1024);
    expect(headShortAll.text).toContain('主战');
    expect(headShortAll.text).toContain('84');
    assertArtCompliance(recShortAll);

    // Zero power never claims 预计 0 伤 or 主战0伤
    const zeroPowerView = makeChargeHudView({ estimatedPower: 0 });
    const recZero = createRecordingCanvas();
    drawBossHudBar(recZero.ctx, zeroPowerView, 0.4, false, 1280);
    const headZero = findChargeHeadline(recZero, 1280);
    expect(headZero.text).not.toContain('0 伤');
    expect(headZero.text).not.toContain('0伤');
  });

  it('4. [AUD-8b0e P1-5a] never appends duplicate （余 N） when interruptLabel already carries 击破护盾（余40） or 击破护盾(余 40)', () => {
    for (const label of [
      '打断：击破护盾（余40）',
      '打断：击破护盾(余 40)',
      '打断：击破护盾 (余40)',
    ] as const) {
      const view = makeChargeHudView({ interruptLabel: label }, { shield: 40 });
      const rec = createRecordingCanvas();
      drawBossHudBar(rec.ctx, view, 0.5, false, 1280);
      const pillText = rec.texts.find((t) => t.text.includes('击破护盾'));
      expect(pillText, `Expected interrupt pill for "${label}"`).toBeDefined();
      expect(pillText!.text).toBe(label);
      expect(pillText!.text.match(/[（(]余/g)?.length ?? 0).toBe(1);
      assertArtCompliance(rec);
    }

    // Multi-route label with half-width (余 40) also avoids duplication and compacts cleanly to 破盾(40)
    const multiHalfWidth = makeChargeHudView(
      { interruptLabel: '任一打断：击破护盾(余 40) 或 施加封能 或 金行命中' },
      { shield: 40 },
    );
    const recMulti = createRecordingCanvas();
    drawBossHudBar(recMulti.ctx, multiHalfWidth, 0.5, false, 1024);
    const multiPill = recMulti.texts.find((t) => t.text.includes('破盾') || t.text.includes('护盾'));
    expect(multiPill).toBeDefined();
    expect(multiPill!.text).not.toContain('（余');
    expect(multiPill!.text).toContain('破盾(40)');
    assertArtCompliance(recMulti);

    // Plain '打断：击破护盾' still gets live shield count appended once
    const plainShield = makeChargeHudView({ interruptLabel: '打断：击破护盾' }, { shield: 40 });
    const recPlain = createRecordingCanvas();
    drawBossHudBar(recPlain.ctx, plainShield, 0.5, false, 1280);
    expect(recPlain.texts.some((t) => t.text === '打断：击破护盾（余 40）')).toBe(true);
  });

  it('5. Steady-state frames incur 0 measureText and 0 withAlpha() across desktop/compact/truncated modes, and source meets zero-any/palette/forbidden-term gates', () => {
    const withAlphaSpy = vi.spyOn(paletteModule, 'withAlpha');
    try {
      const scenarios: ReadonlyArray<{ readonly vw: number; readonly view: BossStageHudView }> = [
        { vw: 1280, view: makeChargeHudView({ estimatedPower: 46 }) },
        {
          vw: 1024,
          view: makeChargeHudView({
            ultimateName: '破晓熔灾',
            interruptLabel: '打断：持续施加木行克制击破古炉护盾并施加封能反制',
            targetSummary: '全体',
            targetRow: 'all',
            estimatedPower: 58,
            pierceShield: true,
          }),
        },
        {
          vw: 520,
          view: makeChargeHudView({
            ultimateName: '终夜双瘴破晓毒渊',
            remainingTurns: 1,
            interruptLabel: '打断：持续施加金行克制击破护盾并封能反制绝技',
            targetSummary: '全阵',
            targetRow: 'all',
            estimatedPower: 92,
            pierceShield: true,
          }),
        },
      ];

      for (const { vw, view } of scenarios) {
        const rec = createRecordingCanvas();
        drawBossHudBar(rec.ctx, view, 0.35, false, vw);
        expect(rec.measureCalls).toBeGreaterThan(0);

        const afterWarm = rec.measureCalls;
        for (let f = 2; f <= 6; f += 1) {
          drawBossHudBar(rec.ctx, view, 0.35 + f * 0.016, false, vw);
        }
        expect(rec.measureCalls, `Steady-state measureText churn at vw=${vw}`).toBe(afterWarm);
        assertArtCompliance(rec);
      }

      expect(withAlphaSpy).toHaveBeenCalledTimes(0);
    } finally {
      withAlphaSpy.mockRestore();
    }

    const bossStageSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/render/bossStage.ts'), 'utf8');
    expect(findForbiddenTerm(bossStageSrc)).toBeNull();
    expect(bossStageSrc).not.toMatch(/:\s*any\b|\bas\s+any\b|@ts-ignore|eslint-disable/);
    expect(bossStageSrc).not.toMatch(/['"]#(?:000000|000|FFFFFF|FFF)['"]/i);
  });
});
