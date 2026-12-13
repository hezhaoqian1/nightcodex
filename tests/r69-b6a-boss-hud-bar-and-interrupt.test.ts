import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { findForbiddenTerm } from '../src/data/index';
import {
  drawBossHudBar,
  resolveBossHudLayout,
  type BossStageHudView,
} from '../src/render/bossStage';
import * as paletteModule from '../src/render/palette';
import { PALETTE } from '../src/render/palette';

interface RecordedRect {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
  readonly fillStyle: string;
  readonly seq: number;
}

interface RecordedStrokeRect {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
  readonly strokeStyle: string;
  readonly lineWidth: number;
  readonly seq: number;
}

interface RecordedStrokeSegment {
  readonly x1: number;
  readonly y1: number;
  readonly x2: number;
  readonly y2: number;
  readonly strokeStyle: string;
  readonly lineWidth: number;
  readonly clipRect: { readonly x: number; readonly y: number; readonly w: number; readonly h: number } | null;
}

interface RecordedText {
  readonly text: string;
  readonly x: number;
  readonly y: number;
  readonly maxWidth?: number;
  readonly font: string;
}

interface RecordingCanvas {
  readonly ctx: CanvasRenderingContext2D;
  readonly fillRects: RecordedRect[];
  readonly strokeRects: RecordedStrokeRect[];
  readonly strokeSegments: RecordedStrokeSegment[];
  readonly texts: RecordedText[];
  readonly fonts: string[];
  readonly colors: string[];
  readonly nonFinite: string[];
  measureCalls: number;
  saveDepth: number;
  minSaveDepth: number;
  measureWidth: (text: string) => number;
}

function createRecordingCanvas(): RecordingCanvas {
  const fillRects: RecordedRect[] = [];
  const strokeRects: RecordedStrokeRect[] = [];
  const strokeSegments: RecordedStrokeSegment[] = [];
  const texts: RecordedText[] = [];
  const fonts: string[] = [];
  const colors: string[] = [];
  const nonFinite: string[] = [];
  let opSeq = 0;

  type ClipBox = { readonly x: number; readonly y: number; readonly w: number; readonly h: number } | null;
  const stateStack: Array<{
    tx: number;
    ty: number;
    font: string;
    fillStyle: string;
    strokeStyle: string;
    lineWidth: number;
    clipRect: ClipBox;
  }> = [];

  let tx = 0;
  let ty = 0;
  let font = '12px sans-serif';
  let fillStyle: string = PALETTE.inkDeep;
  let strokeStyle: string = PALETTE.inkDeep;
  let lineWidth = 1;
  let clipRect: ClipBox = null;
  let pendingRect: ClipBox = null;
  let curX = 0;
  let curY = 0;
  let pendingSegments: Array<{ x1: number; y1: number; x2: number; y2: number }> = [];

  const checkFinite = (label: string, ...vals: number[]): void => {
    for (const v of vals) {
      if (!Number.isFinite(v)) nonFinite.push(`${label}:${String(v)}`);
    }
  };

  const measureWidth = (text: string): number => {
    let width = 0;
    for (let i = 0; i < text.length; i += 1) {
      width += text.charCodeAt(i) > 0x2e7f ? 12 : 7.2;
    }
    return Math.ceil(width);
  };

  const rec: RecordingCanvas = {
    ctx: null as unknown as CanvasRenderingContext2D,
    fillRects,
    strokeRects,
    strokeSegments,
    texts,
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
    textAlign: 'left',
    textBaseline: 'middle',
    get lineWidth() {
      return lineWidth;
    },
    set lineWidth(v: number) {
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
      stateStack.push({ tx, ty, font, fillStyle, strokeStyle, lineWidth, clipRect });
    },
    restore: () => {
      rec.saveDepth -= 1;
      if (rec.saveDepth < rec.minSaveDepth) rec.minSaveDepth = rec.saveDepth;
      const prev = stateStack.pop();
      if (prev) {
        tx = prev.tx;
        ty = prev.ty;
        font = prev.font;
        fillStyle = prev.fillStyle;
        strokeStyle = prev.strokeStyle;
        lineWidth = prev.lineWidth;
        clipRect = prev.clipRect;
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
    rotate: (rad: number) => {
      checkFinite('rotate', rad);
    },
    beginPath: () => {
      pendingRect = null;
      pendingSegments = [];
    },
    closePath: noop,
    rect: (x: number, y: number, w: number, h: number) => {
      checkFinite('rect', x, y, w, h);
      pendingRect = { x: x + tx, y: y + ty, w, h };
    },
    clip: () => {
      if (pendingRect !== null) {
        clipRect = pendingRect;
      }
    },
    moveTo: (x: number, y: number) => {
      checkFinite('moveTo', x, y);
      curX = x + tx;
      curY = y + ty;
    },
    lineTo: (x: number, y: number) => {
      checkFinite('lineTo', x, y);
      const nx = x + tx;
      const ny = y + ty;
      pendingSegments.push({ x1: curX, y1: curY, x2: nx, y2: ny });
      curX = nx;
      curY = ny;
    },
    fill: noop,
    stroke: () => {
      for (const seg of pendingSegments) {
        strokeSegments.push({
          ...seg,
          strokeStyle,
          lineWidth,
          clipRect,
        });
      }
    },
    fillRect: (x: number, y: number, w: number, h: number) => {
      checkFinite('fillRect', x, y, w, h);
      fillRects.push({ x: x + tx, y: y + ty, w, h, fillStyle, seq: ++opSeq });
    },
    strokeRect: (x: number, y: number, w: number, h: number) => {
      checkFinite('strokeRect', x, y, w, h);
      strokeRects.push({ x: x + tx, y: y + ty, w, h, strokeStyle, lineWidth, seq: ++opSeq });
    },
    setLineDash: noop,
    strokeText: noop,
    drawImage: noop,
    clearRect: noop,
    setTransform: noop,
    createLinearGradient: () => grad,
    createRadialGradient: () => grad,
    bezierCurveTo: noop,
    quadraticCurveTo: noop,
    arc: noop,
    ellipse: noop,
    measureText: (text: string) => {
      rec.measureCalls += 1;
      return { width: measureWidth(text) };
    },
    fillText: (text: string, x: number, y: number, maxWidth?: number) => {
      checkFinite('fillText', x, y);
      if (maxWidth !== undefined) checkFinite('fillText.maxWidth', maxWidth);
      texts.push({ text, x: x + tx, y: y + ty, maxWidth, font });
    },
  };

  (rec as { ctx: CanvasRenderingContext2D }).ctx = raw as unknown as CanvasRenderingContext2D;
  return rec;
}

function makeHudView(overrides: Partial<BossStageHudView> = {}): BossStageHudView {
  return {
    archetypeId: 'f3_abyss',
    bossName: '渊蚀兽',
    bossTitle: '渊蚀守坛',
    clan: 'corrode',
    element: 'water',
    hp: 29,
    maxHp: 58,
    shield: 58,
    phase: 2,
    maxPhases: 2,
    phaseTitle: '浊渊唤潮',
    phaseThresholdsBp: [5000],
    weakness: 0,
    enrageStacks: 0,
    effectiveHostility: 20,
    isSelectedTarget: true,
    hasLivingAdds: true,
    intentSummary: null,
    charge: null,
    ...overrides,
  };
}

function extractBarRects(rec: RecordingCanvas, vw: number): {
  readonly barX: number;
  readonly barY: number;
  readonly barH: number;
  readonly trackRect: RecordedRect;
  readonly hpRect: RecordedRect | undefined;
  readonly shieldRect: RecordedRect | undefined;
  readonly dividerRect: RecordedRect | undefined;
  readonly topJadeTrim: RecordedRect | undefined;
  readonly bottomJadeTrim: RecordedRect | undefined;
} {
  const layout = resolveBossHudLayout(vw);
  const barX = layout.x + 56;
  const barY = layout.y + 33;
  const barH = 14;

  const trackRect = rec.fillRects.find(
    (r) => r.x === barX && r.y === barY && r.h === barH && r.fillStyle === PALETTE.inkDeep && r.w > 20,
  );
  expect(trackRect, `Expected inkDeep bar track at (${barX}, ${barY})`).toBeDefined();

  const hpRect = rec.fillRects.find(
    (r) =>
      r.x === barX &&
      r.y === barY &&
      r.h === barH &&
      (r.fillStyle === PALETTE.foeOchre || r.fillStyle === PALETTE.dangerCoral),
  );

  const shieldRect = rec.fillRects.find(
    (r) => r.y === barY && r.h === barH && r.fillStyle === PALETTE.jadeBright,
  );

  const dividerRect =
    shieldRect !== undefined
      ? rec.fillRects.find(
          (r) =>
            r.x === shieldRect.x &&
            r.y === barY &&
            r.h === barH &&
            r.fillStyle === PALETTE.inkDeep &&
            r.w <= 4,
        )
      : undefined;

  const topJadeTrim =
    shieldRect !== undefined
      ? rec.fillRects.find(
          (r) =>
            r.y === barY + 1 &&
            r.h === 1 &&
            r.fillStyle === PALETTE.jadeBright &&
            r.x >= shieldRect.x &&
            r.x + r.w <= shieldRect.x + shieldRect.w,
        )
      : undefined;

  const bottomJadeTrim =
    shieldRect !== undefined
      ? rec.fillRects.find(
          (r) =>
            r.y === barY + barH - 2 &&
            r.h === 1 &&
            r.fillStyle === PALETTE.jadeBright &&
            r.x >= shieldRect.x &&
            r.x + r.w <= shieldRect.x + shieldRect.w,
        )
      : undefined;

  return {
    barX,
    barY,
    barH,
    trackRect: trackRect!,
    hpRect,
    shieldRect,
    dividerRect,
    topJadeTrim,
    bottomJadeTrim,
  };
}

function assertArtCompliance(rec: RecordingCanvas): void {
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

describe('R69-B6A: Boss HUD HP/Shield Bar Geometry, Colorblind Distinction & Single-Route Interrupt Compaction', () => {
  it('1. Eliminates the 15% mid-bar black hole at hp=29/58 (50%) + shield=58 (100%) and guarantees shX <= barX + hpPx across all hp/shield ratios', () => {
    for (const vw of [1280, 1024] as const) {
      const rec = createRecordingCanvas();
      drawBossHudBar(rec.ctx, makeHudView({ hp: 29, maxHp: 58, shield: 58 }), 0.4, false, vw);
      const { barX, trackRect, hpRect, shieldRect } = extractBarRects(rec, vw);
      const barW = trackRect.w;

      expect(hpRect).toBeDefined();
      expect(shieldRect).toBeDefined();

      const expectedHpW = Math.round(barW * 0.5);
      expect(hpRect!.w).toBe(expectedHpW);
      // Zero mid-bar gap: shield starts flush at HP right edge and spans the full remaining 50%..100%
      expect(shieldRect!.x).toBe(barX + hpRect!.w);
      expect(shieldRect!.x + shieldRect!.w).toBe(barX + barW);
      expect(shieldRect!.w).toBe(barW - hpRect!.w);
      assertArtCompliance(rec);
    }

    // Exhaustive sweep over hpPct x shieldPct x viewport widths
    const maxHp = 200;
    const hpPcts = [5, 10, 25, 35, 50, 60, 65, 70, 85, 95, 100];
    const shieldPcts = [1, 5, 20, 35, 50, 65, 80, 100, 150];
    for (const vw of [1280, 1024, 640] as const) {
      for (const hpPct of hpPcts) {
        for (const shPct of shieldPcts) {
          const hp = Math.max(1, Math.round((maxHp * hpPct) / 100));
          const shield = Math.max(1, Math.round((maxHp * shPct) / 100));
          const rec = createRecordingCanvas();
          drawBossHudBar(rec.ctx, makeHudView({ hp, maxHp, shield }), 0.25, true, vw);
          const { barX, trackRect, hpRect, shieldRect } = extractBarRects(rec, vw);
          const barW = trackRect.w;
          const label = `vw=${vw} hp=${hp}/${maxHp} shield=${shield}`;

          expect(hpRect, `${label}: missing HP rect`).toBeDefined();
          expect(shieldRect, `${label}: missing Shield rect`).toBeDefined();

          // Invariant 1: NEVER leave a mid-bar black hole between HP right edge and Shield left edge
          expect(shieldRect!.x, `${label}: mid-bar gap detected`).toBeLessThanOrEqual(
            barX + hpRect!.w,
          );
          // Invariant 2: Strictly within bar bounds
          expect(shieldRect!.x, `${label}: shield left out of bounds`).toBeGreaterThanOrEqual(barX);
          expect(
            shieldRect!.x + shieldRect!.w,
            `${label}: shield right out of bounds`,
          ).toBeLessThanOrEqual(barX + barW);
          expect(shieldRect!.w, `${label}: shield too narrow`).toBeGreaterThanOrEqual(2);

          // Invariant 3: When HP + Shield reaches or overflows track right edge, shield anchors right with >=6px visibility floor
          const natW = Math.max(2, Math.round(barW * Math.min(1, shield / maxHp)));
          if (hpRect!.w + natW >= barW) {
            expect(shieldRect!.x + shieldRect!.w, `${label}: overflow/flush shield must anchor to right edge`).toBe(
              barX + barW,
            );
            const overlayCap = Math.max(6, Math.floor(barW * 0.35));
            expect(shieldRect!.w, `${label}: right-pinned shield must meet 6px min visibility floor`).toBeGreaterThanOrEqual(
              6,
            );
            if (barW - hpRect!.w >= overlayCap) {
              expect(shieldRect!.x, `${label}: hp<=65% must join flush without overlapping HP`).toBe(
                barX + hpRect!.w,
              );
            } else {
              expect(shieldRect!.w, `${label}: hp>65% overlay stays <= 35% cap`).toBeLessThanOrEqual(
                overlayCap,
              );
            }
          } else {
            expect(shieldRect!.x, `${label}: fitting shield joins flush at HP edge`).toBe(
              barX + hpRect!.w,
            );
            expect(shieldRect!.w, `${label}: fitting shield keeps natural width`).toBe(natW);
          }
        }
      }
    }
  });

  it('2. Separates solid HP bar from reverse-diagonal (\\) hatched Shield bar with 2px inkDeep divider and 1px jadeBright top/bottom highlight edges', () => {
    // 2a. HP-only bar (shield=0) in Phase 2 (foeOchre) & Phase 3 Climax (dangerCoral): ZERO diagonal hatch strokes on HP!
    for (const cfg of [
      { phase: 2 as const, maxPhases: 2 as const, expectedColor: PALETTE.foeOchre },
      { phase: 3 as const, maxPhases: 3 as const, expectedColor: PALETTE.dangerCoral },
    ]) {
      const recNoShield = createRecordingCanvas();
      drawBossHudBar(
        recNoShield.ctx,
        makeHudView({
          archetypeId: cfg.phase === 3 ? 'f5_abyss_fume' : 'f3_abyss',
          hp: 40,
          maxHp: 58,
          shield: 0,
          phase: cfg.phase,
          maxPhases: cfg.maxPhases,
        }),
        0.5,
        false,
        1280,
      );
      const { barX, barY, barH, trackRect, hpRect, shieldRect } = extractBarRects(recNoShield, 1280);
      expect(hpRect).toBeDefined();
      expect(hpRect!.fillStyle).toBe(cfg.expectedColor);
      expect(shieldRect).toBeUndefined();

      const barHatches = recNoShield.strokeSegments.filter(
        (s) =>
          Math.max(s.x1, s.x2) > barX &&
          Math.min(s.x1, s.x2) < barX + trackRect.w &&
          Math.min(s.y1, s.y2) >= barY - 1 &&
          Math.max(s.y1, s.y2) <= barY + barH + 1 &&
          s.x1 !== s.x2 &&
          s.y1 !== s.y2,
      );
      expect(barHatches, `Phase ${cfg.phase} solid HP bar must not draw diagonal hatch lines`).toHaveLength(0);
      assertArtCompliance(recNoShield);
    }

    // 2b. HP + Shield bar: Shield uses reverse-diagonal (\) top-left -> bottom-right hatch, 2px inkDeep divider, and 1px jadeBright top/bottom trim
    const rec = createRecordingCanvas();
    drawBossHudBar(rec.ctx, makeHudView({ hp: 29, maxHp: 58, shield: 58 }), 0.5, false, 1280);
    const { barX, barY, barH, trackRect, hpRect, shieldRect, dividerRect, topJadeTrim, bottomJadeTrim } =
      extractBarRects(rec, 1280);

    expect(hpRect).toBeDefined();
    expect(shieldRect).toBeDefined();

    // No hatch strokes clipped to HP segment
    const hpHatches = rec.strokeSegments.filter(
      (s) =>
        s.clipRect !== null &&
        s.clipRect.x === barX &&
        s.clipRect.y === barY &&
        s.clipRect.w === hpRect!.w &&
        s.clipRect.h === barH,
    );
    expect(hpHatches).toHaveLength(0);

    // Shield hatch strokes exist and EVERY stroke goes top-left -> bottom-right (\): dx > 0 and dy > 0
    const shieldHatches = rec.strokeSegments.filter(
      (s) =>
        s.clipRect !== null &&
        s.clipRect.x === shieldRect!.x &&
        s.clipRect.y === barY &&
        s.clipRect.w === shieldRect!.w &&
        s.clipRect.h === barH,
    );
    expect(shieldHatches.length).toBeGreaterThanOrEqual(4);
    for (const seg of shieldHatches) {
      expect(seg.x2 - seg.x1, 'Shield hatch must slope top-left to bottom-right (dx = +barH)').toBe(barH);
      expect(seg.y2 - seg.y1, 'Shield hatch must slope top-left to bottom-right (dy = +barH, reverse \\)').toBe(
        barH,
      );
      expect(seg.lineWidth).toBe(2);
    }

    // 2px solid PALETTE.inkDeep divider at HP|Shield boundary
    expect(dividerRect, 'Expected 2px PALETTE.inkDeep left divider on shield bar').toBeDefined();
    expect(dividerRect!.w).toBe(2);
    expect(dividerRect!.x).toBe(shieldRect!.x);

    // 1px PALETTE.jadeBright top & bottom highlight edges strictly within shield & bar bounds
    expect(topJadeTrim, 'Expected 1px PALETTE.jadeBright top highlight edge on shield segment').toBeDefined();
    expect(bottomJadeTrim, 'Expected 1px PALETTE.jadeBright bottom highlight edge on shield segment').toBeDefined();
    expect(topJadeTrim!.w).toBeGreaterThan(0);
    expect(bottomJadeTrim!.w).toBe(topJadeTrim!.w);
    expect(topJadeTrim!.x).toBeGreaterThanOrEqual(barX);
    expect(topJadeTrim!.x + topJadeTrim!.w).toBeLessThanOrEqual(barX + trackRect.w);
    assertArtCompliance(rec);

    // 2c. Ultra-thin fitting shield (shPx === 2) never gets completely overwritten by the inkDeep divider
    const recTiny = createRecordingCanvas();
    drawBossHudBar(recTiny.ctx, makeHudView({ hp: 100, maxHp: 300, shield: 1 }), 0.5, false, 1280);
    const tiny = extractBarRects(recTiny, 1280);
    expect(tiny.shieldRect).toBeDefined();
    expect(tiny.shieldRect!.w).toBe(2);
    expect(tiny.dividerRect).toBeDefined();
    expect(tiny.dividerRect!.w).toBeLessThan(tiny.shieldRect!.w);
    expect(tiny.topJadeTrim).toBeDefined();
    expect(tiny.bottomJadeTrim).toBeDefined();
    assertArtCompliance(recTiny);

    // 2c-bis. Full-HP micro-shield (hp=maxHp, shield=1) preserves >=6px width (2px divider + >=3px visible jade interior before 1px outer border)
    const recFullMicro = createRecordingCanvas();
    drawBossHudBar(recFullMicro.ctx, makeHudView({ hp: 200, maxHp: 200, shield: 1 }), 0.5, false, 1280);
    const fullMicro = extractBarRects(recFullMicro, 1280);
    expect(fullMicro.shieldRect).toBeDefined();
    expect(fullMicro.shieldRect!.w).toBe(6);
    expect(fullMicro.shieldRect!.x + fullMicro.shieldRect!.w).toBe(
      fullMicro.barX + fullMicro.trackRect.w,
    );
    expect(fullMicro.dividerRect).toBeDefined();
    expect(fullMicro.dividerRect!.w).toBe(2);
    expect(fullMicro.shieldRect!.w - fullMicro.dividerRect!.w - 1).toBeGreaterThanOrEqual(3);
    assertArtCompliance(recFullMicro);

    // 2c-ter. Phase-3 climax shielded bar keeps 1.5px amberBright outer frame intact (drawn AFTER inner jade highlight rails; 0 outer-edge trim clash)
    const recP3 = createRecordingCanvas();
    drawBossHudBar(
      recP3.ctx,
      makeHudView({
        archetypeId: 'f5_abyss_fume',
        hp: 26,
        maxHp: 59,
        shield: 68,
        phase: 3,
        maxPhases: 3,
      }),
      0.5,
      false,
      1280,
    );
    const p3 = extractBarRects(recP3, 1280);
    const p3Border = recP3.strokeRects.find(
      (s) =>
        s.x === p3.barX + 0.5 &&
        s.y === p3.barY + 0.5 &&
        s.strokeStyle === PALETTE.amberBright &&
        s.lineWidth === 1.5,
    );
    expect(p3Border, 'Phase 3 climax bar must stroke intact 1.5px amberBright outer border').toBeDefined();
    expect(p3.topJadeTrim).toBeDefined();
    expect(p3.bottomJadeTrim).toBeDefined();
    expect(p3.topJadeTrim!.seq).toBeLessThan(p3Border!.seq);
    expect(p3.bottomJadeTrim!.seq).toBeLessThan(p3Border!.seq);
    // No 1px jade fill painted directly on top of the outer amberBright frame rows (barY / barY+barH-1)
    const outerJadeClashes = recP3.fillRects.filter(
      (r) =>
        r.fillStyle === PALETTE.jadeBright &&
        r.h === 1 &&
        (r.y === p3.barY || r.y === p3.barY + p3.barH - 1),
    );
    expect(outerJadeClashes).toHaveLength(0);
    assertArtCompliance(recP3);

    // 2d. Dead constant INK_HATCH removed & source compliance
    const src = fs.readFileSync(path.resolve(process.cwd(), 'src/render/bossStage.ts'), 'utf8');
    expect(src).not.toContain('INK_HATCH');
    expect(findForbiddenTerm(src)).toBeNull();
  });

  it('3. Unlocks intUltraCompactT (再施弱) for single-route interrupt pills on narrow viewports or left-headline collision while preserving full copy on wide desktop', () => {
    const withAlphaSpy = vi.spyOn(paletteModule, 'withAlpha');
    try {
      for (const rawLabel of ['打断：蓄力期再施弱即破（已有2层）', '打断：蓄力期再施弱即破(已有2层)'] as const) {
        const singleRouteView = makeHudView({
          archetypeId: 'f3_fume',
          bossName: '瘴蚀兽',
          bossTitle: '赤瘴荆坛',
          element: 'fire',
          hp: 150,
          maxHp: 300,
          shield: 20,
          weakness: 2,
          charge: {
            ultimateId: 'fume_blight',
            ultimateName: '焦瘴覆阵',
            element: 'fire',
            remainingTurns: 2,
            interruptLabel: rawLabel,
            targetSummary: '全阵',
            targetRow: 'all',
            estimatedPower: 30,
            pierceShield: false,
          },
        });

        // 3a. Desktop 1280px with ample width: preserves full 蓄力期再施弱即破(已有2层) / （已有2层）
        const recWide = createRecordingCanvas();
        drawBossHudBar(recWide.ctx, singleRouteView, 0.5, false, 1280);
        const widePill = recWide.texts.find((t) => t.text.startsWith('打断：'));
        expect(widePill, `Missing wide interrupt pill for ${rawLabel}`).toBeDefined();
        expect(widePill!.text).toBe(rawLabel);
        expect(recWide.measureWidth(widePill!.text)).toBeLessThanOrEqual(widePill!.maxWidth!);
        assertArtCompliance(recWide);

        // 3b. Narrow 640px viewport (sw=280, maxPillW=126): single-route MUST step down to 打断：再施弱!
        const recNarrow = createRecordingCanvas();
        drawBossHudBar(recNarrow.ctx, singleRouteView, 0.5, false, 640);
        const narrowPill = recNarrow.texts.find((t) => t.text.startsWith('打断：'));
        expect(narrowPill, `Missing narrow interrupt pill for ${rawLabel}`).toBeDefined();
        expect(narrowPill!.text).toBe('打断：再施弱');
        expect(recNarrow.measureWidth(narrowPill!.text)).toBeLessThanOrEqual(narrowPill!.maxWidth!);
        assertArtCompliance(recNarrow);

        // Steady-state frames incur ZERO measureText calls
        const warmCalls = recNarrow.measureCalls;
        for (let f = 2; f <= 5; f += 1) {
          drawBossHudBar(recNarrow.ctx, singleRouteView, 0.5 + f * 0.016, false, 640);
        }
        expect(recNarrow.measureCalls).toBe(warmCalls);

        // 3c. Laptop 1024px where heavy left charge tags (穿盾 + 后排狙击 + long headline) collide with full single-route pill:
        // MUST step down to 打断：再施弱 so it stops crowding the charge headline!
        const crowdedSingleView = makeHudView({
          archetypeId: 'f5_abyss_fume',
          bossName: '瘴蚀兽',
          bossTitle: '双瘴渊主 · 瘴蚀兽',
          element: 'wood',
          hp: 100,
          maxHp: 220,
          shield: 40,
          phase: 3,
          maxPhases: 3,
          weakness: 2,
          charge: {
            ultimateId: 'abyss_fume_cataclysm',
            ultimateName: '破晓毒渊',
            element: 'wood',
            remainingTurns: 2,
            interruptLabel: rawLabel,
            targetSummary: '后排',
            targetRow: 'back',
            estimatedPower: 92,
            pierceShield: true,
          },
        });
        const recCrowded = createRecordingCanvas();
        drawBossHudBar(recCrowded.ctx, crowdedSingleView, 0.5, false, 1024);
        const crowdedPill = recCrowded.texts.find((t) => t.text.startsWith('打断：'));
        expect(crowdedPill, `Missing crowded 1024px interrupt pill for ${rawLabel}`).toBeDefined();
        expect(crowdedPill!.text).toBe('打断：再施弱');
        expect(recCrowded.measureWidth(crowdedPill!.text)).toBeLessThanOrEqual(crowdedPill!.maxWidth!);
        assertArtCompliance(recCrowded);
      }

      // 3d. Multi-route pill at 1024px with heavy left charge tags colliding against Stage-1 compact also steps down to 再施弱
      const crowdedMultiView = makeHudView({
        archetypeId: 'f5_abyss_fume',
        bossName: '瘴蚀兽',
        bossTitle: '双瘴渊主 · 瘴蚀兽',
        element: 'fire',
        hp: 110,
        maxHp: 220,
        shield: 36,
        phase: 2,
        maxPhases: 3,
        weakness: 2,
        charge: {
          ultimateId: 'abyss_fume_cataclysm',
          ultimateName: '冥渊覆潮',
          element: 'fire',
          remainingTurns: 2,
          interruptLabel: '任一打断：水行命中 或 蓄力期再施弱即破(已有2层) 或 施加封能',
          targetSummary: '后排',
          targetRow: 'back',
          estimatedPower: 92,
          pierceShield: true,
        },
      });
      const recMulti1024 = createRecordingCanvas();
      drawBossHudBar(recMulti1024.ctx, crowdedMultiView, 0.5, false, 1024);
      const multiPill1024 = recMulti1024.texts.find((t) => t.text.startsWith('任一断：'));
      expect(multiPill1024).toBeDefined();
      expect(multiPill1024!.text).toBe('任一断：水克/再施弱/封能');
      expect(recMulti1024.measureWidth(multiPill1024!.text)).toBeLessThanOrEqual(
        multiPill1024!.maxWidth!,
      );
      assertArtCompliance(recMulti1024);

      // 3e. Spacious 1280px multi-route without left-tag overcrowding retains Stage-1 compact 再施弱即破(已有2层) without over-compressing to 再施弱
      const spaciousMultiView = makeHudView({
        archetypeId: 'f5_abyss_fume',
        bossName: '瘴蚀兽',
        bossTitle: '双瘴渊主 · 瘴蚀兽',
        element: 'fire',
        hp: 110,
        maxHp: 220,
        shield: 36,
        phase: 2,
        maxPhases: 3,
        weakness: 2,
        charge: {
          ultimateId: 'abyss_fume_cataclysm',
          ultimateName: '冥渊覆潮',
          element: 'fire',
          remainingTurns: 2,
          interruptLabel: '任一打断：水行命中 或 蓄力期再施弱即破(已有2层) 或 施加封能',
          targetSummary: '全阵',
          targetRow: 'all',
          estimatedPower: 52,
          pierceShield: false,
        },
      });
      const recMulti1280 = createRecordingCanvas();
      drawBossHudBar(recMulti1280.ctx, spaciousMultiView, 0.5, false, 1280);
      const multiPill1280 = recMulti1280.texts.find((t) => t.text.startsWith('任一断：'));
      expect(multiPill1280).toBeDefined();
      expect(multiPill1280!.text).toBe('任一断：水克/再施弱即破(已有2层)/封能');
      expect(recMulti1280.measureWidth(multiPill1280!.text)).toBeLessThanOrEqual(
        multiPill1280!.maxWidth!,
      );
      assertArtCompliance(recMulti1280);

      // Zero animated withAlpha() calls across all draws
      expect(withAlphaSpy).toHaveBeenCalledTimes(0);
    } finally {
      withAlphaSpy.mockRestore();
    }
  });
});
