import { describe, expect, it, vi } from 'vitest';

import {
  drawBossHudBar,
  resolveBossHudLayout,
  type BossStageHudView,
} from '../src/render/bossStage';
import * as paletteModule from '../src/render/palette';
import { PALETTE } from '../src/render/palette';

interface FillRectRecord {
  readonly seq: number;
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
  readonly fillStyle: string;
  readonly clipped: boolean;
}

interface TextRecord {
  readonly seq: number;
  readonly text: string;
  readonly x: number;
  readonly y: number;
  readonly font: string;
  readonly align: CanvasTextAlign;
  readonly maxWidth: number | undefined;
  readonly fillStyle: string;
}

interface PillBox {
  readonly left: number;
  readonly right: number;
  readonly top: number;
  readonly bottom: number;
  readonly width: number;
  readonly height: number;
}

interface MockCanvas {
  readonly ctx: CanvasRenderingContext2D;
  readonly fillRects: FillRectRecord[];
  readonly texts: TextRecord[];
  readonly pills: PillBox[];
  readonly fonts: string[];
  readonly colors: string[];
  measureCalls: number;
  saveDepth: number;
  minSaveDepth: number;
}

function measureMockWidth(text: string, scale = 1): number {
  let width = 0;
  for (let i = 0; i < text.length; i += 1) {
    width += (text.charCodeAt(i) > 0x2e7f ? 12 : 7.2) * scale;
  }
  return width;
}

function createMockCanvas(fontScale = 1): MockCanvas {
  const fillRects: FillRectRecord[] = [];
  const texts: TextRecord[] = [];
  const pills: PillBox[] = [];
  const fonts: string[] = [];
  const colors: string[] = [];
  const stack: Array<{ font: string; clipped: boolean }> = [];
  let seq = 0;
  let font = '12px sans-serif';
  let fillStyle = '#0E1422';
  let strokeStyle = '#0E1422';
  let textAlign: CanvasTextAlign = 'left';
  let clipped = false;
  let pathMinX = Infinity;
  let pathMaxX = -Infinity;
  let pathMinY = Infinity;
  let pathMaxY = -Infinity;

  const rec: MockCanvas = {
    ctx: null as unknown as CanvasRenderingContext2D,
    fillRects,
    texts,
    pills,
    fonts,
    colors,
    measureCalls: 0,
    saveDepth: 0,
    minSaveDepth: 0,
  };

  const trackPt = (x: number, y: number): void => {
    if (x < pathMinX) pathMinX = x;
    if (x > pathMaxX) pathMaxX = x;
    if (y < pathMinY) pathMinY = y;
    if (y > pathMaxY) pathMaxY = y;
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
      stack.push({ font, clipped });
    },
    restore: () => {
      rec.saveDepth -= 1;
      if (rec.saveDepth < rec.minSaveDepth) rec.minSaveDepth = rec.saveDepth;
      const top = stack.pop();
      if (top) {
        font = top.font;
        clipped = top.clipped;
      }
    },
    translate: noop,
    scale: noop,
    rotate: noop,
    beginPath: () => {
      pathMinX = Infinity;
      pathMaxX = -Infinity;
      pathMinY = Infinity;
      pathMaxY = -Infinity;
    },
    closePath: noop,
    clip: () => {
      clipped = true;
    },
    fill: () => {
      if (
        Number.isFinite(pathMinX) &&
        Number.isFinite(pathMaxX) &&
        Number.isFinite(pathMinY) &&
        Number.isFinite(pathMaxY)
      ) {
        const h = pathMaxY - pathMinY;
        const w = pathMaxX - pathMinX;
        if (Math.abs(h - 18) <= 0.5 && w >= 20) {
          pills.push({ left: pathMinX, right: pathMaxX, top: pathMinY, bottom: pathMaxY, width: w, height: h });
        }
      }
    },
    stroke: noop,
    setLineDash: noop,
    strokeText: noop,
    drawImage: noop,
    clearRect: noop,
    setTransform: noop,
    createLinearGradient: () => grad,
    createRadialGradient: () => grad,
    moveTo: trackPt,
    lineTo: trackPt,
    bezierCurveTo: noop,
    quadraticCurveTo: noop,
    arc: noop,
    ellipse: noop,
    rect: noop,
    strokeRect: noop,
    fillRect: (x: number, y: number, w: number, h: number) => {
      seq += 1;
      fillRects.push({ seq, x, y, w, h, fillStyle, clipped });
    },
    measureText: (text: string) => {
      rec.measureCalls += 1;
      return { width: measureMockWidth(text, fontScale) };
    },
    fillText: (text: string, x: number, y: number, maxWidth?: number) => {
      seq += 1;
      texts.push({ seq, text, x, y, font, align: textAlign, maxWidth, fillStyle });
    },
  };

  (rec as { ctx: CanvasRenderingContext2D }).ctx = raw as unknown as CanvasRenderingContext2D;
  return rec;
}

function assertArtCompliance(rec: MockCanvas): void {
  expect(rec.saveDepth).toBe(0);
  expect(rec.minSaveDepth).toBe(0);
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

function makeHudView(overrides: Partial<BossStageHudView> = {}): BossStageHudView {
  return {
    archetypeId: 'f3_abyss',
    bossName: '渊蚀兽',
    bossTitle: '渊蚀守坛',
    clan: 'corrode',
    element: 'water',
    hp: 80,
    maxHp: 140,
    shield: 20,
    phase: 1,
    maxPhases: 2,
    phaseTitle: '渊潮凝盾',
    phaseThresholdsBp: [5000],
    weakness: 1,
    enrageStacks: 0,
    effectiveHostility: 15,
    isSelectedTarget: true,
    charge: null,
    intentSummary: '▲ 袭后→前锋 22伤',
    ...overrides,
  };
}

function getHpBarRects(rec: MockCanvas, viewportWidth: number): FillRectRecord[] {
  const layout = resolveBossHudLayout(viewportWidth);
  const barY = layout.y + 33;
  const barH = 14;
  return rec.fillRects.filter((r) => r.y === barY && r.h === barH);
}

function getTextSpan(t: TextRecord, fontScale = 1): { readonly left: number; readonly right: number } {
  const naturalW = Math.ceil(measureMockWidth(t.text, fontScale));
  const effW =
    t.maxWidth !== undefined && Number.isFinite(t.maxWidth) && t.maxWidth > 0
      ? Math.min(naturalW, t.maxWidth)
      : naturalW;
  if (t.align === 'center') {
    return { left: t.x - effW * 0.5, right: t.x + effW * 0.5 };
  }
  if (t.align === 'right') {
    return { left: t.x - effW, right: t.x };
  }
  return { left: t.x, right: t.x + effW };
}

function assertRow1NonOverlappingAndInBounds(rec: MockCanvas, viewportWidth: number, fontScale = 1): void {
  const layout = resolveBossHudLayout(viewportWidth);
  const row1Y = layout.y + 16;
  const row1Texts = rec.texts.filter((t) => Math.abs(t.y - row1Y) <= 4 && t.x >= layout.x + 56);
  const spans = row1Texts
    .map((t) => ({ text: t.text, ...getTextSpan(t, fontScale) }))
    .sort((a, b) => a.left - b.left);

  expect(spans.length).toBeGreaterThanOrEqual(3);
  for (const s of spans) {
    expect(s.left, `"${s.text}" overflows left of HUD bar`).toBeGreaterThanOrEqual(layout.x);
    expect(s.right, `"${s.text}" overflows right of HUD bar`).toBeLessThanOrEqual(
      layout.x + layout.width,
    );
  }
  for (let i = 1; i < spans.length; i += 1) {
    const prev = spans[i - 1]!;
    const curr = spans[i]!;
    expect(
      curr.left,
      `Row 1 text overlap at vw=${viewportWidth}: "${prev.text}" [${prev.left.toFixed(1)}, ${prev.right.toFixed(1)}] overlaps "${curr.text}" [${curr.left.toFixed(1)}, ${curr.right.toFixed(1)}]`,
    ).toBeGreaterThanOrEqual(prev.right - 0.5);
  }

  // Also verify Row 1 pill frames stay within HUD bounds and do not overlap each other
  const row1Pills = rec.pills
    .filter((p) => Math.abs((p.top + p.bottom) * 0.5 - row1Y) <= 2)
    .sort((a, b) => a.left - b.left);
  for (const p of row1Pills) {
    expect(p.left).toBeGreaterThanOrEqual(layout.x + 56);
    expect(p.right).toBeLessThanOrEqual(layout.x + layout.width - 12);
  }
  for (let i = 1; i < row1Pills.length; i += 1) {
    const prev = row1Pills[i - 1]!;
    const curr = row1Pills[i]!;
    expect(curr.left).toBeGreaterThanOrEqual(prev.right);
  }
}

describe('Phase 1 Slice 2A: Boss HUD delayed damage trail bar & narrow-header regular intent', () => {
  it('draws hit delayed damage trail in PALETTE.textPrimary above track and below HP/shield bars with zero withAlpha()', () => {
    const withAlphaSpy = vi.spyOn(paletteModule, 'withAlpha');
    try {
      const view = makeHudView({ hp: 80, maxHp: 140, shield: 20 });

      for (const trail of [{ hp: 120 }, { hp: 120, tone: 'hit' as const }] as const) {
        const rec = createMockCanvas();
        drawBossHudBar(rec.ctx, view, 0.5, false, 1280, trail);
        assertArtCompliance(rec);

        const barRects = getHpBarRects(rec, 1280);
        const trackRect = barRects.find((r) => r.fillStyle === PALETTE.inkDeep && !r.clipped);
        const trailRect = barRects.find((r) => r.fillStyle === PALETTE.textPrimary && !r.clipped);
        const hpRect = barRects.find((r) => r.fillStyle === PALETTE.foeOchre && r.clipped);
        const shieldRect = barRects.find((r) => r.fillStyle === PALETTE.jadeBright && r.clipped);

        expect(trackRect).toBeDefined();
        expect(trailRect).toBeDefined();
        expect(hpRect).toBeDefined();
        expect(shieldRect).toBeDefined();

        expect(trailRect!.seq).toBeGreaterThan(trackRect!.seq);
        expect(trailRect!.seq).toBeLessThan(hpRect!.seq);
        expect(trailRect!.seq).toBeLessThan(shieldRect!.seq);
        expect(trailRect!.w).toBeGreaterThan(0);
        expect(trailRect!.x).toBeGreaterThanOrEqual(trackRect!.x);
        expect(trailRect!.x + trailRect!.w).toBeLessThanOrEqual(trackRect!.x + trackRect!.w);
      }

      // Lethal drop to 0 HP still renders trail cleanly from barX
      const zeroHpRec = createMockCanvas();
      drawBossHudBar(zeroHpRec.ctx, makeHudView({ hp: 0, maxHp: 140, shield: 0 }), 0.5, false, 1024, {
        hp: 42,
      });
      const zeroBarRects = getHpBarRects(zeroHpRec, 1024);
      const zeroTrack = zeroBarRects.find((r) => r.fillStyle === PALETTE.inkDeep && !r.clipped);
      const zeroTrail = zeroBarRects.find((r) => r.fillStyle === PALETTE.textPrimary && !r.clipped);
      expect(zeroTrack).toBeDefined();
      expect(zeroTrail).toBeDefined();
      expect(zeroTrail!.x).toBe(zeroTrack!.x);
      expect(zeroTrail!.w).toBeGreaterThan(0);
      expect(zeroTrail!.x + zeroTrail!.w).toBeLessThanOrEqual(zeroTrack!.x + zeroTrack!.w);

      expect(withAlphaSpy).toHaveBeenCalledTimes(0);
    } finally {
      withAlphaSpy.mockRestore();
    }
  });

  it('draws corrode delayed damage trail in PALETTE.jadeBright above track and below HP/shield bars', () => {
    const rec = createMockCanvas();
    const view = makeHudView({ hp: 70, maxHp: 140, shield: 18 });
    drawBossHudBar(rec.ctx, view, 0.5, false, 1280, { hp: 112, tone: 'corrode' });
    assertArtCompliance(rec);

    const barRects = getHpBarRects(rec, 1280);
    const trackRect = barRects.find((r) => r.fillStyle === PALETTE.inkDeep && !r.clipped);
    const trailRect = barRects.find((r) => r.fillStyle === PALETTE.jadeBright && !r.clipped);
    const hpRect = barRects.find((r) => r.fillStyle === PALETTE.foeOchre && r.clipped);
    const shieldRect = barRects.find((r) => r.fillStyle === PALETTE.jadeBright && r.clipped);
    const textPrimaryTrail = barRects.find((r) => r.fillStyle === PALETTE.textPrimary && !r.clipped);

    expect(trackRect).toBeDefined();
    expect(trailRect).toBeDefined();
    expect(hpRect).toBeDefined();
    expect(shieldRect).toBeDefined();
    expect(textPrimaryTrail).toBeUndefined();

    expect(trailRect!.seq).toBeGreaterThan(trackRect!.seq);
    expect(trailRect!.seq).toBeLessThan(hpRect!.seq);
    expect(trailRect!.seq).toBeLessThan(shieldRect!.seq);
    expect(trailRect!.w).toBeGreaterThan(0);
    expect(trailRect!.x + trailRect!.w).toBeLessThanOrEqual(trackRect!.x + trackRect!.w);
  });

  it('suppresses trail bar under reducedMotion, omitted trail, trail.hp <= hp, non-finite trail.hp, or maxHp <= 0, and clamps extreme finite trail.hp', () => {
    const assertNoTrail = (
      label: string,
      view: BossStageHudView,
      reducedMotion: boolean,
      trail?: { readonly hp: number; readonly tone?: 'hit' | 'corrode' },
    ): void => {
      const rec = createMockCanvas();
      if (trail === undefined) {
        drawBossHudBar(rec.ctx, view, 0.4, reducedMotion, 1280);
      } else {
        drawBossHudBar(rec.ctx, view, 0.4, reducedMotion, 1280, trail);
      }
      assertArtCompliance(rec);
      const barRects = getHpBarRects(rec, 1280);
      const trailRects = barRects.filter(
        (r) =>
          !r.clipped &&
          (r.fillStyle === PALETTE.textPrimary || r.fillStyle === PALETTE.jadeBright),
      );
      expect(trailRects, `Expected no trail rect for case: ${label}`).toHaveLength(0);
    };

    const base = makeHudView({ hp: 80, maxHp: 140, shield: 15 });
    assertNoTrail('5-arg legacy call', base, false);
    assertNoTrail('reducedMotion=true hit', base, true, { hp: 120, tone: 'hit' });
    assertNoTrail('reducedMotion=true corrode', base, true, { hp: 120, tone: 'corrode' });
    assertNoTrail('trail.hp === hp', base, false, { hp: 80 });
    assertNoTrail('trail.hp < hp', base, false, { hp: 50 });
    assertNoTrail('trail.hp negative', base, false, { hp: -10 });
    assertNoTrail('trail.hp NaN', base, false, { hp: Number.NaN });
    assertNoTrail('trail.hp +Infinity', base, false, { hp: Number.POSITIVE_INFINITY });
    assertNoTrail('trail.hp -Infinity', base, false, { hp: Number.NEGATIVE_INFINITY });
    assertNoTrail('maxHp === 0', makeHudView({ hp: 0, maxHp: 0, shield: 0 }), false, { hp: 50 });
    assertNoTrail('maxHp < 0', makeHudView({ hp: 0, maxHp: -20, shield: 0 }), false, { hp: 50 });
    assertNoTrail('maxHp NaN', makeHudView({ hp: 0, maxHp: Number.NaN, shield: 0 }), false, {
      hp: 50,
    });
    assertNoTrail('hp === maxHp with trail > maxHp', makeHudView({ hp: 140, maxHp: 140, shield: 0 }), false, {
      hp: 200,
    });

    // Extreme finite trail.hp > maxHp clamps cleanly to bar right edge
    const extremeRec = createMockCanvas();
    drawBossHudBar(extremeRec.ctx, base, 0.4, false, 1280, { hp: 999999 });
    const barRects = getHpBarRects(extremeRec, 1280);
    const track = barRects.find((r) => r.fillStyle === PALETTE.inkDeep && !r.clipped)!;
    const trail = barRects.find((r) => r.fillStyle === PALETTE.textPrimary && !r.clipped)!;
    expect(trail).toBeDefined();
    expect(trail.x + trail.w).toBe(track.x + track.w);
  });

  it('keeps non-charging regular boss intent reliably rendered with zero overlap or overflow at 1024x640 and 1280x720', () => {
    const scenarios: ReadonlyArray<{
      readonly name: string;
      readonly view: BossStageHudView;
      readonly expectedCounter: string;
      readonly expectedIntent: string;
    }> = [
      {
        name: 'f3_abyss with 2 statuses + long back-snipe intent',
        view: makeHudView({
          statuses: [
            { id: 'vulnerable', label: '易伤', stacks: 1 },
            { id: 'charge_lock', label: '封能', stacks: 1 },
          ],
          intentSummary: '▲ 袭后→前锋 22伤',
        }),
        expectedCounter: '惧土',
        expectedIntent: '▲ 袭后→前锋 22伤',
      },
      {
        name: 'f3_kiln with enrage + 2 statuses + shield intent',
        view: makeHudView({
          archetypeId: 'f3_kiln',
          bossName: '窑烬兽',
          bossTitle: '古窑残主',
          clan: 'ember',
          element: 'earth',
          phaseTitle: '古窑封土',
          enrageStacks: 1,
          statuses: [
            { id: 'vulnerable', label: '易伤', stacks: 2 },
            { id: 'charge_lock', label: '封能', stacks: 1 },
          ],
          intentSummary: '■ 叠盾 · 古窑封土',
        }),
        expectedCounter: '惧木',
        expectedIntent: '■ 叠盾 · 古窑封土',
      },
      {
        name: 'f5_warden_brazier Phase 3 climax with enrage + 3 statuses + long intent',
        view: makeHudView({
          archetypeId: 'f5_warden_brazier',
          bossName: '炉烬兽',
          bossTitle: '镇渊古炉 · 炉烬兽',
          clan: 'ember',
          element: 'earth',
          phase: 3,
          maxPhases: 3,
          phaseTitle: '终夜融炉',
          phaseThresholdsBp: [6500, 3000],
          enrageStacks: 2,
          statuses: [
            { id: 'vulnerable', label: '易伤', stacks: 2 },
            { id: 'charge_lock', label: '封能', stacks: 1 },
            { id: 'corrode', label: '蚀', stacks: 3 },
          ],
          intentSummary: '▲ 穿盾群攻 28伤',
        }),
        expectedCounter: '惧木',
        expectedIntent: '▲ 穿盾群攻 28伤',
      },
      {
        name: 'f5_abyss_fume with 0 statuses + short strike intent',
        view: makeHudView({
          archetypeId: 'f5_abyss_fume',
          bossName: '瘴蚀兽',
          bossTitle: '双瘴渊主 · 瘴蚀兽',
          clan: 'corrode',
          element: 'fire',
          phase: 1,
          maxPhases: 3,
          phaseTitle: '赤瘴狙渊',
          phaseThresholdsBp: [6500, 3500],
          enrageStacks: 0,
          statuses: [],
          intentSummary: '▶ 猛击 19伤',
        }),
        expectedCounter: '惧水',
        expectedIntent: '▶ 猛击 19伤',
      },
    ];

    for (const vw of [1024, 1280] as const) {
      for (const sc of scenarios) {
        const rec = createMockCanvas();
        drawBossHudBar(rec.ctx, sc.view, 0.6, false, vw);
        assertArtCompliance(rec);

        const labels = rec.texts.map((t) => t.text);
        expect(labels, `${sc.name} @ ${vw}px missing regular intent`).toContain(sc.expectedIntent);
        expect(labels, `${sc.name} @ ${vw}px missing counter tag`).toContain(sc.expectedCounter);
        expect(
          labels.some((s) => s.includes(sc.view.bossName)),
          `${sc.name} @ ${vw}px missing boss name`,
        ).toBe(true);

        assertRow1NonOverlappingAndInBounds(rec, vw);

        // Steady-state frames make 0 additional measureText calls
        const afterFrame1 = rec.measureCalls;
        for (let f = 2; f <= 4; f += 1) {
          drawBossHudBar(rec.ctx, sc.view, 0.6 + f * 0.016, false, vw);
        }
        expect(rec.measureCalls).toBe(afterFrame1);
      }
    }
  });

  it('shrinks intent pill first to preserve phase subtitle when moderately tight, and yields phase subtitle under extreme 1024x640 crowding', () => {
    // 1. Moderately tight at 1024x640 with wider real-world font metrics (1.2x): intent pill shrinks while phase subtitle stays visible
    const modRec = createMockCanvas(1.2);
    const modView = makeHudView({
      statuses: [
        { id: 'vulnerable', label: '易伤', stacks: 1 },
        { id: 'charge_lock', label: '封能', stacks: 1 },
      ],
      intentSummary: '■ 叠盾 · 渊潮凝盾蓄势',
    });
    drawBossHudBar(modRec.ctx, modView, 0.4, false, 1024);
    assertArtCompliance(modRec);
    assertRow1NonOverlappingAndInBounds(modRec, 1024, 1.2);
    const modLabels = modRec.texts.map((t) => t.text);
    expect(modLabels).toContain('■ 叠盾 · 渊潮凝盾蓄势');
    expect(modLabels).toContain('渊潮凝盾');
    expect(modLabels).toContain('惧土');
    const modIntentText = modRec.texts.find((t) => t.text === '■ 叠盾 · 渊潮凝盾蓄势')!;
    expect(modIntentText.maxWidth).toBeLessThan(162);

    // 2. Extreme crowding at 1024x640 (enrage + 3 max-width statuses + long intent + 1.25x font): intent still renders cleanly while phase subtitle yields
    const crowdedRec = createMockCanvas(1.25);
    const crowdedView = makeHudView({
      archetypeId: 'f5_warden_brazier',
      bossName: '炉烬兽',
      bossTitle: '镇渊古炉 · 炉烬兽',
      clan: 'ember',
      element: 'earth',
      phase: 3,
      maxPhases: 3,
      phaseTitle: '终夜融炉',
      enrageStacks: 3,
      statuses: [
        { id: 'vulnerable', label: '重度易伤', stacks: 3 },
        { id: 'charge_lock', label: '强效封能', stacks: 2 },
        { id: 'corrode', label: '深渊侵蚀', stacks: 4 },
      ],
      intentSummary: '▲ 穿盾群攻 · 全阵重击 38伤',
    });
    drawBossHudBar(crowdedRec.ctx, crowdedView, 0.4, false, 1024);
    assertArtCompliance(crowdedRec);
    assertRow1NonOverlappingAndInBounds(crowdedRec, 1024, 1.25);
    const crowdedLabels = crowdedRec.texts.map((t) => t.text);
    expect(crowdedLabels).toContain('▲ 穿盾群攻 · 全阵重击 38伤');
    expect(crowdedLabels).toContain('惧木');
    expect(crowdedLabels.some((s) => s.includes('炉烬兽'))).toBe(true);
    expect(crowdedLabels).not.toContain('终夜融炉');
  });

  it('keeps charging turn behavior intact by suppressing Row 1 regular intent when charge is active', () => {
    const rec = createMockCanvas();
    const chargingView = makeHudView({
      intentSummary: '▶ 猛击 19伤',
      charge: {
        ultimateId: 'abyss_deluge',
        ultimateName: '渊潮覆坛',
        element: 'water',
        remainingTurns: 1,
        interruptLabel: '打断：击破护盾',
        targetSummary: '全阵',
        estimatedPower: 26,
      },
    });
    drawBossHudBar(rec.ctx, chargingView, 0.4, false, 1024);
    assertArtCompliance(rec);

    const labels = rec.texts.map((t) => t.text);
    expect(labels).not.toContain('▶ 猛击 19伤');
    expect(labels.some((s) => s.includes('渊潮覆坛'))).toBe(true);
    assertRow1NonOverlappingAndInBounds(rec, 1024);
  });

  it('[M5-C Slice C7] prioritizes tactical Boss statuses (vulnerable/charge_lock) under 4+ stacks, localizes blank labels to Chinese without English/prototype leaks, and applies distinct clan-color tones with 0 steady-frame measureText churn', () => {
    // 1. Tactical priority under 5 simultaneous statuses: vulnerable & charge_lock MUST survive cap-3 ahead of clan stacks
    const prioView = makeHudView({
      statuses: [
        { id: 'corrode', label: '', stacks: 3 },
        { id: 'seal', label: '', stacks: 2 },
        { id: 'echo', label: '', stacks: 4 },
        { id: 'vulnerable', label: '', stacks: 2 },
        { id: 'charge_lock', label: '', stacks: 1 },
      ],
    });
    for (const vw of [1024, 1280] as const) {
      const rec = createMockCanvas();
      drawBossHudBar(rec.ctx, prioView, 0.5, false, vw);
      assertArtCompliance(rec);
      assertRow1NonOverlappingAndInBounds(rec, vw);

      const texts = rec.texts;
      const labels = texts.map((t) => t.text);
      expect(labels).toContain('易伤×2');
      expect(labels).toContain('封能×1');
      expect(labels).toContain('蚀×3');
      // Must never leak raw English status IDs
      expect(labels.some((s) => /corrode|seal|echo|vulnerable|charge_lock/i.test(s))).toBe(false);

      expect(texts.find((t) => t.text === '易伤×2')?.fillStyle).toBe(PALETTE.dangerCoral);
      expect(texts.find((t) => t.text === '封能×1')?.fillStyle).toBe(PALETTE.weaknessViolet);
      expect(texts.find((t) => t.text === '蚀×3')?.fillStyle).toBe(PALETTE.clanCorrode);

      // Steady-state frames make 0 additional measureText calls
      const afterFrame1 = rec.measureCalls;
      for (let f = 2; f <= 4; f += 1) {
        drawBossHudBar(rec.ctx, prioView, 0.5 + f * 0.016, false, vw);
      }
      expect(rec.measureCalls).toBe(afterFrame1);
    }

    // 2. Distinct clan-color encoding + Chinese fallback labels for seal, echo, ember, pending_echo, weakness + prototype-key defense
    const clanRec = createMockCanvas();
    drawBossHudBar(
      clanRec.ctx,
      makeHudView({
        statuses: [
          { id: 'seal', label: '  ', stacks: 2 },
          { id: 'echo', label: '', stacks: 3 },
          { id: 'ember', label: '', stacks: 4 },
        ],
      }),
      0.5,
      false,
      1280,
    );
    assertArtCompliance(clanRec);
    expect(clanRec.texts.find((t) => t.text === '印×2')?.fillStyle).toBe(PALETTE.clanSeal);
    expect(clanRec.texts.find((t) => t.text === '鸣×3')?.fillStyle).toBe(PALETTE.clanEcho);
    expect(clanRec.texts.find((t) => t.text === '烬×4')?.fillStyle).toBe(PALETTE.clanEmber);

    const extraRec = createMockCanvas();
    drawBossHudBar(
      extraRec.ctx,
      makeHudView({
        statuses: [
          { id: 'pending_echo', label: '', stacks: 1 },
          { id: 'weakness', label: '', stacks: 2 },
          { id: 'toString', label: '', stacks: 1 },
        ],
      }),
      0.5,
      false,
      1280,
    );
    assertArtCompliance(extraRec);
    expect(extraRec.texts.find((t) => t.text === '余响×1')?.fillStyle).toBe(PALETTE.clanEcho);
    expect(extraRec.texts.find((t) => t.text === '虚弱×2')?.fillStyle).toBe(PALETTE.weaknessViolet);
    // Prototype-key ID must NOT leak 'function toString()' or crash fillStyle
    expect(extraRec.texts.some((t) => t.text.includes('function'))).toBe(false);
    expect(extraRec.texts.find((t) => t.text === 'toString×1')?.fillStyle).toBe(PALETTE.amberBright);
  });
});
