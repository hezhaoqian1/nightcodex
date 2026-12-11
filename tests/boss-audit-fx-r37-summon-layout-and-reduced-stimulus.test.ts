import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';

import { findForbiddenTerm } from '../src/data/index';
import { BossStageDirector, resolveBossHudLayout } from '../src/render/bossStage';
import { BATTLE_STAGE_SLOTS, VIEWPORT } from '../src/render/coords';
import * as paletteModule from '../src/render/palette';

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
  readonly drawOrder: number;
  readonly box: Box2D | null;
}

interface RecordedShardDraw {
  readonly x: number;
  readonly y: number;
  readonly angle: number;
  readonly alpha: number;
}

interface DetailedBossCanvas {
  readonly ctx: CanvasRenderingContext2D;
  readonly texts: RecordedText[];
  readonly shardDraws: RecordedShardDraw[];
  readonly colors: string[];
  readonly fonts: string[];
  measureCalls: number;
  saveDepth: number;
  minSaveDepth: number;
  getCurrentAlpha: () => number;
}

function boxesOverlap(a: Box2D, b: Box2D): boolean {
  return a.minX < b.maxX && a.maxX > b.minX && a.minY < b.maxY && a.maxY > b.minY;
}

function createDetailedBossCanvas(opts?: {
  readonly fontAwareMeasure?: boolean;
  readonly initialAlpha?: number;
  readonly throwOnAlphaSet?: boolean;
  readonly throwOnAlphaGet?: boolean;
}): DetailedBossCanvas {
  const texts: RecordedText[] = [];
  const shardDraws: RecordedShardDraw[] = [];
  const colors: string[] = [];
  const fonts: string[] = [];

  interface FrameState {
    tx: number;
    ty: number;
    sx: number;
    sy: number;
    angle: number;
    rotated: boolean;
    font: string;
    alpha: number;
    box: Box2D | null;
  }

  const stack: FrameState[] = [];
  let tx = 0;
  let ty = 0;
  let sx = 1;
  let sy = 1;
  let angle = 0;
  let rotated = false;
  let font = '12px sans-serif';
  let fillStyle = '#0E1422';
  let strokeStyle = '#0E1422';
  let globalAlpha = opts?.initialAlpha ?? 1;
  let frameBox: Box2D | null = null;
  let drawSeq = 0;

  let pathMinX = Infinity;
  let pathMaxX = -Infinity;
  let pathMinY = Infinity;
  let pathMaxY = -Infinity;
  let pathHasPts = false;
  let pathPtsCount = 0;

  const rec: DetailedBossCanvas = {
    ctx: null as unknown as CanvasRenderingContext2D,
    texts,
    shardDraws,
    colors,
    fonts,
    measureCalls: 0,
    saveDepth: 0,
    minSaveDepth: 0,
    getCurrentAlpha: () => globalAlpha,
  };

  const trackPt = (x: number, y: number): void => {
    const gx = tx + x * sx;
    const gy = ty + y * sy;
    if (gx < pathMinX) pathMinX = gx;
    if (gx > pathMaxX) pathMaxX = gx;
    if (gy < pathMinY) pathMinY = gy;
    if (gy > pathMaxY) pathMaxY = gy;
    pathHasPts = true;
    pathPtsCount += 1;
  };

  const resetPath = (): void => {
    pathMinX = Infinity;
    pathMaxX = -Infinity;
    pathMinY = Infinity;
    pathMaxY = -Infinity;
    pathHasPts = false;
    pathPtsCount = 0;
  };

  const parseFontPx = (f: string): number => {
    const m = /(?:^|\s)(\d+(?:\.\d+)?)px/i.exec(f);
    return m ? Number(m[1]) : 12;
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
    get globalAlpha() {
      if (opts?.throwOnAlphaGet) throw new Error('blocked globalAlpha get');
      return globalAlpha;
    },
    set globalAlpha(v: number) {
      if (opts?.throwOnAlphaSet) throw new Error('blocked globalAlpha set');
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
      stack.push({ tx, ty, sx, sy, angle, rotated, font, alpha: globalAlpha, box: frameBox });
      frameBox = null;
    },
    restore: () => {
      rec.saveDepth -= 1;
      if (rec.saveDepth < rec.minSaveDepth) rec.minSaveDepth = rec.saveDepth;
      const prev = stack.pop();
      if (prev) {
        tx = prev.tx;
        ty = prev.ty;
        sx = prev.sx;
        sy = prev.sy;
        angle = prev.angle;
        rotated = prev.rotated;
        font = prev.font;
        globalAlpha = prev.alpha;
        frameBox = prev.box;
      }
    },
    translate: (dx: number, dy: number) => {
      tx += dx * sx;
      ty += dy * sy;
    },
    scale: (nsx: number, nsy: number) => {
      sx *= nsx;
      sy *= nsy;
    },
    rotate: (rad: number) => {
      angle += rad;
      rotated = true;
    },
    beginPath: resetPath,
    closePath: noop,
    clip: noop,
    fill: () => {
      if (!pathHasPts) return;
      const box: Box2D = { minX: pathMinX, maxX: pathMaxX, minY: pathMinY, maxY: pathMaxY };
      const w = box.maxX - box.minX;
      const h = box.maxY - box.minY;
      // Record shard diamond fills (rotated small 4-point diamonds drawn by drawShards)
      if (rotated && pathPtsCount === 4 && w <= 30 && h <= 30) {
        shardDraws.push({ x: tx, y: ty, angle, alpha: globalAlpha });
      }
      // Track painted card/badge chamfer polygons (BANNER_BG alpha 0.90)
      if (w >= 96 && h >= 22 && fillStyle.includes('0.9')) {
        frameBox = box;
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
    bezierCurveTo: (_1: number, _2: number, _3: number, _4: number, x: number, y: number) => trackPt(x, y),
    quadraticCurveTo: (_1: number, _2: number, x: number, y: number) => trackPt(x, y),
    arc: (cx: number, cy: number, r: number) => {
      trackPt(cx - r, cy - r);
      trackPt(cx + r, cy + r);
    },
    ellipse: (cx: number, cy: number, rx: number, ry: number) => {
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
      const px = opts?.fontAwareMeasure ? parseFontPx(font) : 12;
      let width = 0;
      for (let i = 0; i < text.length; i += 1) {
        width += text.charCodeAt(i) > 0x2e7f ? px : px * 0.6;
      }
      return { width };
    },
    fillText: (text: string, x: number, y: number) => {
      drawSeq += 1;
      texts.push({
        text,
        x: tx + x * sx,
        y: ty + y * sy,
        drawOrder: drawSeq,
        box: frameBox,
      });
    },
  };

  (rec as { ctx: CanvasRenderingContext2D }).ctx = raw as unknown as CanvasRenderingContext2D;
  return rec;
}

function assertArtCompliance(rec: DetailedBossCanvas): void {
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

describe('[FX-R37-2][P1] BossStageDirector summon badge clearance & drawUnleash ordering', () => {
  it('keeps summon badge clear of back-row [J] pill (y < 262) and sprite crown on same-turn interrupt + summon at 1280x720 and 1024x640', () => {
    const viewports: ReadonlyArray<readonly [number, number]> = [
      [1280, 720],
      [1024, 640],
    ];

    for (const [w, h] of viewports) {
      const hud = resolveBossHudLayout(w);
      const safeTop = hud.chargeStripY + hud.chargeHeight + 6; // 192
      const canonicalBackPillTopY = BATTLE_STAGE_SLOTS.foeBackSlots[0].y - 84 * 0.5 - 20 - 10; // 262

      const scaledBossPos = {
        x: BATTLE_STAGE_SLOTS.foeFront.x * (w / VIEWPORT.width),
        y: BATTLE_STAGE_SLOTS.foeFront.y * (h / VIEWPORT.height),
      };
      const scaledSlot0 = {
        x: BATTLE_STAGE_SLOTS.foeBackSlots[0].x * (w / VIEWPORT.width),
        y: BATTLE_STAGE_SLOTS.foeBackSlots[0].y * (h / VIEWPORT.height),
      };

      const scenarios = [
        {
          label: 'canonical-slot0',
          bossPos: BATTLE_STAGE_SLOTS.foeFront,
          slotPos: BATTLE_STAGE_SLOTS.foeBackSlots[0],
          pillTopY: canonicalBackPillTopY,
        },
        {
          label: 'canonical-slot1',
          bossPos: BATTLE_STAGE_SLOTS.foeFront,
          slotPos: BATTLE_STAGE_SLOTS.foeBackSlots[1],
          pillTopY: canonicalBackPillTopY,
        },
        ...(w === 1024
          ? [
              {
                label: 'scaled-slot0',
                bossPos: scaledBossPos,
                slotPos: scaledSlot0,
                pillTopY: Math.round(scaledSlot0.y - 72),
              },
            ]
          : []),
      ];

      for (const sc of scenarios) {
        for (const fontAwareMeasure of [false, true]) {
          for (const ageMs of [40, 200]) {
            const dir = new BossStageDirector({ reducedMotion: false, reducedStimulus: false });
            dir.beginStep();
            dir.triggerChargeInterrupt({
              ultimateName: '焚渊赤炉',
              selfDamage: 18,
              vulnerableApplied: 2,
              bossPos: sc.bossPos,
              seed: 37,
            });
            dir.triggerSummonArrival({
              speciesName: '淤蚀兽',
              slotPos: sc.slotPos,
            });
            dir.update(ageMs);

            const rec = createDetailedBossCanvas({ fontAwareMeasure });
            dir.drawOverlay(rec.ctx, w, h);

            const intDraw = rec.texts.find((t) => t.text.includes('打断成功'));
            const sumDraw = rec.texts.find((t) => t.text.includes('增援入阵'));
            expect(intDraw?.box, `missing interrupt box (${w}x${h} ${sc.label} age=${ageMs})`).toBeTruthy();
            expect(sumDraw?.box, `missing summon box (${w}x${h} ${sc.label} age=${ageMs})`).toBeTruthy();

            const intBox = intDraw!.box!;
            const sumBox = sumDraw!.box!;

            expect(
              sumBox.minY,
              `summon top ${sumBox.minY} < safeTop ${safeTop} (${w}x${h} ${sc.label} age=${ageMs})`,
            ).toBeGreaterThanOrEqual(safeTop);
            expect(
              sumBox.maxY,
              `summon bottom ${sumBox.maxY} covers [J] pill top ${sc.pillTopY} (${w}x${h} ${sc.label} age=${ageMs} fontAware=${fontAwareMeasure})`,
            ).toBeLessThan(sc.pillTopY);
            expect(sumBox.minX).toBeGreaterThanOrEqual(VIEWPORT.safePadding);
            expect(sumBox.maxX).toBeLessThanOrEqual(w - VIEWPORT.safePadding);
            expect(
              boxesOverlap(intBox, sumBox),
              `summon ${JSON.stringify(sumBox)} overlapped interrupt ${JSON.stringify(intBox)} (${w}x${h} ${sc.label} age=${ageMs})`,
            ).toBe(false);
            assertArtCompliance(rec);
          }
        }
      }
    }
  });

  it('draws drawUnleash before drawSummon and preserves zero overlap + [J] pill clearance on unleash + summon and interrupt + unleash + summon at 1280x720 and 1024x640', () => {
    const withAlphaSpy = vi.spyOn(paletteModule, 'withAlpha');
    try {
      const viewports: ReadonlyArray<readonly [number, number, number]> = [
        [1280, 720, 440],
        [1024, 640, 388],
      ];

      for (const [w, h, maxBottomY] of viewports) {
        const scaledSlot0 = {
          x: BATTLE_STAGE_SLOTS.foeBackSlots[0].x * (w / VIEWPORT.width),
          y: BATTLE_STAGE_SLOTS.foeBackSlots[0].y * (h / VIEWPORT.height),
        };
        const scaledBossPos = {
          x: BATTLE_STAGE_SLOTS.foeFront.x * (w / VIEWPORT.width),
          y: BATTLE_STAGE_SLOTS.foeFront.y * (h / VIEWPORT.height),
        };

        // 1. Same-turn unleash + summon (including 1024x640 scaled slot and mid-stage overlap slot)
        const unleashSlots = [
          { label: 'canonical-slot0', slotPos: BATTLE_STAGE_SLOTS.foeBackSlots[0], pillTopY: 262 },
          { label: 'scaled-slot0', slotPos: scaledSlot0, pillTopY: Math.round(scaledSlot0.y - 72) },
          { label: 'mid-overlap', slotPos: { x: Math.round(w * 0.56), y: 334 }, pillTopY: 262 },
        ];
        for (const us of unleashSlots) {
          const dir = new BossStageDirector({ reducedMotion: false, reducedStimulus: false });
          dir.beginStep();
          dir.triggerUltimateUnleashed({
            archetypeId: 'f5_abyss_fume',
            ultimateId: 'abyss_fume_cataclysm',
            ultimateName: '破晓毒渊',
            element: 'wood',
            totalDamage: 64,
            targetsHit: 3,
          });
          dir.triggerSummonArrival({
            speciesName: '苔蚀兽',
            slotPos: us.slotPos,
          });
          dir.update(180);

          const rec = createDetailedBossCanvas({ fontAwareMeasure: true });
          dir.drawOverlay(rec.ctx, w, h);

          const ultDraw = rec.texts.find((t) => t.text.includes('绝技倾泻'));
          const sumDraw = rec.texts.find((t) => t.text.includes('增援入阵'));
          expect(ultDraw?.box, `missing unleash (${w}x${h} ${us.label})`).toBeTruthy();
          expect(sumDraw?.box, `missing summon (${w}x${h} ${us.label})`).toBeTruthy();

          // drawUnleash MUST paint before drawSummon
          expect(
            ultDraw!.drawOrder,
            `drawUnleash (${ultDraw!.drawOrder}) must run before drawSummon (${sumDraw!.drawOrder}) at ${w}x${h}`,
          ).toBeLessThan(sumDraw!.drawOrder);

          const ultBox = ultDraw!.box!;
          const sumBox = sumDraw!.box!;
          expect(sumBox.minY).toBeGreaterThanOrEqual(192);
          expect(sumBox.maxY).toBeLessThanOrEqual(maxBottomY);
          expect(
            sumBox.maxY,
            `unleash+summon bottom ${sumBox.maxY} covers [J] pill top ${us.pillTopY} (${w}x${h} ${us.label})`,
          ).toBeLessThan(us.pillTopY);
          expect(
            boxesOverlap(ultBox, sumBox),
            `summon ${JSON.stringify(sumBox)} overlapped unleash ${JSON.stringify(ultBox)} (${w}x${h} ${us.label})`,
          ).toBe(false);
          assertArtCompliance(rec);
        }

        // 2. Same-turn interrupt + unleash + summon (both canonical and scaled, normal and reducedStimulus)
        for (const reducedStimulus of [false, true]) {
          for (const useScaled of w === 1024 ? [false, true] : [false]) {
            const bossPos = useScaled ? scaledBossPos : BATTLE_STAGE_SLOTS.foeFront;
            const slotPos = useScaled ? scaledSlot0 : BATTLE_STAGE_SLOTS.foeBackSlots[0];
            const pillTopY = Math.round(slotPos.y - 72);

            const dir = new BossStageDirector({ reducedMotion: false, reducedStimulus });
            dir.beginStep();
            dir.triggerUltimateUnleashed({
              archetypeId: 'f5_warden_brazier',
              ultimateId: 'brazier_cataclysm',
              ultimateName: '焚渊赤炉',
              element: 'fire',
              totalDamage: 58,
              targetsHit: 3,
            });
            dir.triggerChargeInterrupt({
              ultimateName: '焚渊赤炉',
              selfDamage: 18,
              vulnerableApplied: 2,
              bossPos,
              seed: 39,
            });
            dir.triggerSummonArrival({
              speciesName: '淤蚀兽',
              slotPos,
            });
            dir.update(180);

            const rec = createDetailedBossCanvas({ fontAwareMeasure: true });
            dir.drawOverlay(rec.ctx, w, h);

            const ultDraw = rec.texts.find((t) => t.text.includes('绝技倾泻'));
            const intDraw = rec.texts.find((t) => t.text.includes('打断成功'));
            const sumDraw = rec.texts.find((t) => t.text.includes('增援入阵'));
            expect(ultDraw?.box && intDraw?.box && sumDraw?.box).toBeTruthy();

            expect(ultDraw!.drawOrder).toBeLessThan(sumDraw!.drawOrder);

            const ultBox = ultDraw!.box!;
            const intBox = intDraw!.box!;
            const sumBox = sumDraw!.box!;

            expect(sumBox.minY).toBeGreaterThanOrEqual(192);
            expect(sumBox.maxY).toBeLessThan(pillTopY);
            expect(sumBox.maxY).toBeLessThanOrEqual(maxBottomY);
            expect(boxesOverlap(ultBox, sumBox)).toBe(false);
            expect(boxesOverlap(intBox, sumBox)).toBe(false);
            expect(boxesOverlap(ultBox, intBox)).toBe(false);
            assertArtCompliance(rec);

            // R69-B7J steady-state 0 measureText + 0 buffer reallocation
            const callsAfterFrame1 = rec.measureCalls;
            for (let f = 0; f < 4; f += 1) {
              dir.update(16);
              dir.drawOverlay(rec.ctx, w, h);
            }
            expect(rec.measureCalls).toBe(callsAfterFrame1);
          }
        }
      }

      expect(withAlphaSpy).toHaveBeenCalledTimes(0);
    } finally {
      withAlphaSpy.mockRestore();
    }
  });
});

describe('[FX-R37-5][P2] BossStageDirector reducedStimulus shard stillness & 0.65 opacity attenuation', () => {
  it('stops shard rotation in update() under reducedStimulus: true, reducedMotion: false (constructor and runtime toggle)', () => {
    // 1. Constructor reducedStimulus: true -> shard angles remain strictly frozen across updates
    const stim = new BossStageDirector({ reducedMotion: false, reducedStimulus: true });
    stim.triggerChargeInterrupt({
      ultimateName: '渊潮覆坛',
      selfDamage: 14,
      vulnerableApplied: 1,
      bossPos: BATTLE_STAGE_SLOTS.foeFront,
      seed: 77,
    });
    expect(stim.getActiveShardCount()).toBeGreaterThan(0);
    expect(stim.getActiveShardCount()).toBeLessThanOrEqual(6);

    const frame0 = createDetailedBossCanvas();
    stim.drawOverlay(frame0.ctx, 1280, 720);
    expect(frame0.shardDraws.length).toBeGreaterThan(0);
    const initialAngles = frame0.shardDraws.map((s) => s.angle);

    for (const dt of [60, 120, 120]) {
      stim.update(dt);
      const frame = createDetailedBossCanvas();
      stim.drawOverlay(frame.ctx, 1280, 720);
      expect(frame.shardDraws.length).toBeGreaterThan(0);
      for (let i = 0; i < frame.shardDraws.length; i += 1) {
        expect(
          frame.shardDraws[i]!.angle,
          `reducedStimulus shard[${i}] rotated after dt=${dt}ms`,
        ).toBeCloseTo(initialAngles[i]!, 8);
      }
      assertArtCompliance(frame);
    }

    // 2. Control: normal mode (reducedStimulus: false, reducedMotion: false) DOES rotate shards
    const normal = new BossStageDirector({ reducedMotion: false, reducedStimulus: false });
    normal.triggerChargeInterrupt({
      ultimateName: '渊潮覆坛',
      selfDamage: 14,
      vulnerableApplied: 1,
      bossPos: BATTLE_STAGE_SLOTS.foeFront,
      seed: 77,
    });
    const norm0 = createDetailedBossCanvas();
    normal.drawOverlay(norm0.ctx, 1280, 720);
    const normAngles0 = norm0.shardDraws.map((s) => s.angle);
    normal.update(120);
    const norm1 = createDetailedBossCanvas();
    normal.drawOverlay(norm1.ctx, 1280, 720);
    const anyRotated = norm1.shardDraws.some((s, i) => Math.abs(s.angle - normAngles0[i]!) > 0.01);
    expect(anyRotated).toBe(true);

    // 3. Dynamic runtime toggle setReducedStimulus(true) freezes remaining shard angles immediately
    normal.setReducedStimulus(true);
    const afterToggle0 = createDetailedBossCanvas();
    normal.drawOverlay(afterToggle0.ctx, 1280, 720);
    const frozenAngles = afterToggle0.shardDraws.map((s) => s.angle);
    expect(frozenAngles.length).toBeGreaterThan(0);
    expect(frozenAngles.length).toBeLessThanOrEqual(6);

    normal.update(120);
    const afterToggle1 = createDetailedBossCanvas();
    normal.drawOverlay(afterToggle1.ctx, 1280, 720);
    expect(afterToggle1.shardDraws.length).toBeGreaterThan(0);
    for (let i = 0; i < afterToggle1.shardDraws.length; i += 1) {
      expect(afterToggle1.shardDraws[i]!.angle).toBeCloseTo(frozenAngles[i]!, 8);
    }
  });

  it('applies 0.65 opacity attenuation in drawShards() under reducedStimulus: true while preserving readBaseAlpha/writeBaseAlphaSafe and stack safety', () => {
    for (const initialAlpha of [1.0, 0.8]) {
      const normal = new BossStageDirector({ reducedMotion: false, reducedStimulus: false });
      const stim = new BossStageDirector({ reducedMotion: false, reducedStimulus: true });

      const payload = {
        ultimateName: '焚渊赤炉',
        selfDamage: 18,
        vulnerableApplied: 2,
        bossPos: BATTLE_STAGE_SLOTS.foeFront,
        seed: 101,
      };
      normal.triggerChargeInterrupt(payload);
      stim.triggerChargeInterrupt(payload);

      // At ageMs = 0 (t = 0): normal shard alpha = initialAlpha * 1.0, reducedStimulus shard alpha = initialAlpha * 0.65
      const normRec0 = createDetailedBossCanvas({ initialAlpha });
      const stimRec0 = createDetailedBossCanvas({ initialAlpha });
      normal.drawOverlay(normRec0.ctx, 1280, 720);
      stim.drawOverlay(stimRec0.ctx, 1280, 720);

      expect(normRec0.shardDraws.length).toBeGreaterThan(0);
      expect(stimRec0.shardDraws.length).toBeGreaterThan(0);
      for (const s of normRec0.shardDraws) {
        expect(s.alpha).toBeCloseTo(initialAlpha, 5);
      }
      for (const s of stimRec0.shardDraws) {
        expect(s.alpha).toBeCloseTo(initialAlpha * 0.65, 5);
      }
      expect(normRec0.getCurrentAlpha()).toBeCloseTo(initialAlpha, 6);
      expect(stimRec0.getCurrentAlpha()).toBeCloseTo(initialAlpha, 6);
      assertArtCompliance(normRec0);
      assertArtCompliance(stimRec0);

      // Mid-flight (ageMs = 100ms): every reducedStimulus shard stays strictly <= initialAlpha * 0.65
      stim.update(100);
      const stimRecMid = createDetailedBossCanvas({ initialAlpha });
      stim.drawOverlay(stimRecMid.ctx, 1280, 720);
      expect(stimRecMid.shardDraws.length).toBeGreaterThan(0);
      for (const s of stimRecMid.shardDraws) {
        expect(s.alpha).toBeGreaterThan(0.01);
        expect(s.alpha).toBeLessThanOrEqual(initialAlpha * 0.65 + 1e-6);
      }
      expect(stimRecMid.getCurrentAlpha()).toBeCloseTo(initialAlpha, 6);
      assertArtCompliance(stimRecMid);
    }

    // Throwing globalAlpha setter/getter safety (Commit 22 55f0ecae)
    for (const badOpts of [{ throwOnAlphaSet: true }, { throwOnAlphaGet: true }]) {
      const stim = new BossStageDirector({ reducedMotion: false, reducedStimulus: true });
      stim.triggerChargeInterrupt({
        ultimateName: '焚渊赤炉',
        selfDamage: 18,
        bossPos: BATTLE_STAGE_SLOTS.foeFront,
        seed: 105,
      });
      stim.update(40);
      const badRec = createDetailedBossCanvas(badOpts);
      expect(() => stim.drawOverlay(badRec.ctx, 1280, 720)).not.toThrow();
      expect(badRec.saveDepth).toBe(0);
      expect(badRec.minSaveDepth).toBe(0);
    }
  });

  it('[R24-2][P2] avoids back-row [J] pill horizontally on compact viewports (cy < 292 where backPillTopY - badgeH - 2 < minSafeY)', () => {
    const w = 960;
    const h = 540;
    const slotPos = { x: 760, y: 250 }; // backPillTopY = 178, maxAbovePillY = 150 < minSafeY (192)
    const backPillTopY = Math.round(slotPos.y - 72);
    const pillGuardLeft = slotPos.x - 64;
    const pillGuardRight = slotPos.x + 64;

    // Case 1: With concurrent interrupt + summon overlapping preferredY on compact viewport.
    // At w=960, bossPos={x:540,y:260} puts interruptRect at ~[334..746]. Setting blockerSlot.x=720
    // puts the [J] pill guard at [656..784] straddling interruptRect.x2=746:
    // - Pre-fix (L2532 clamped maxAbovePillY=192): Pass 1 (avoidPillZone=false) sidesteps interrupt to x=755,
    //   overlapping [656..784] -> FAILS.
    // - Post-fix (maxAbovePillY=150 < minSafeY=192): Passes 1-3 short-circuit, Pass 4 (avoidPillZone=true)
    //   places summon at x>=792, clearing both interruptRect and [J] pill -> PASSES.
    const blockerSlot = { x: 720, y: 250 }; // backPillTopY = 178
    const blockerPillLeft = blockerSlot.x - 64;
    const blockerPillRight = blockerSlot.x + 64;
    const dirWithBlocker = new BossStageDirector({ reducedMotion: false, reducedStimulus: false });
    dirWithBlocker.beginStep();
    dirWithBlocker.triggerChargeInterrupt({
      ultimateName: '焚渊赤炉',
      selfDamage: 18,
      vulnerableApplied: 2,
      bossPos: { x: 540, y: 260 },
      seed: 242,
    });
    dirWithBlocker.triggerSummonArrival({
      speciesName: '淤蚀兽',
      slotPos: blockerSlot,
    });
    dirWithBlocker.update(120);

    const rec1 = createDetailedBossCanvas({ fontAwareMeasure: true });
    dirWithBlocker.drawOverlay(rec1.ctx, w, h);

    const intDraw = rec1.texts.find((t) => t.text.includes('打断成功'));
    const sumDraw1 = rec1.texts.find((t) => t.text.includes('增援入阵'));
    expect(intDraw?.box).toBeTruthy();
    expect(sumDraw1?.box).toBeTruthy();
    const sumBox1 = sumDraw1!.box!;
    expect(boxesOverlap(intDraw!.box!, sumBox1)).toBe(false);
    expect(sumBox1.minY).toBeGreaterThanOrEqual(192);
    expect(sumBox1.minX).toBeGreaterThanOrEqual(VIEWPORT.safePadding);
    expect(sumBox1.maxX).toBeLessThanOrEqual(w - VIEWPORT.safePadding);
    // Since badge cannot fit vertically above backPillTopY (178 < 192), it MUST clear the [J] pill horizontally!
    const overlapsPill1 =
      sumBox1.maxY > backPillTopY - 2 && sumBox1.maxX > blockerPillLeft && sumBox1.minX < blockerPillRight;
    expect(overlapsPill1, `compact summon+interrupt ${JSON.stringify(sumBox1)} overlaps [J] pill [${blockerPillLeft}..${blockerPillRight}]`).toBe(false);
    assertArtCompliance(rec1);

    // Case 2: Standalone summon on compact viewport (no ceremony blocker, but preferredY=192 overlaps backPillTopY=178)
    const dirSolo = new BossStageDirector({ reducedMotion: false, reducedStimulus: false });
    dirSolo.beginStep();
    dirSolo.triggerSummonArrival({
      speciesName: '苔蚀兽',
      slotPos,
    });
    dirSolo.update(120);

    const rec2 = createDetailedBossCanvas({ fontAwareMeasure: true });
    dirSolo.drawOverlay(rec2.ctx, w, h);

    const sumDraw2 = rec2.texts.find((t) => t.text.includes('增援入阵'));
    expect(sumDraw2?.box).toBeTruthy();
    const sumBox2 = sumDraw2!.box!;
    expect(sumBox2.minY).toBeGreaterThanOrEqual(192);
    expect(sumBox2.minX).toBeGreaterThanOrEqual(VIEWPORT.safePadding);
    expect(sumBox2.maxX).toBeLessThanOrEqual(w - VIEWPORT.safePadding);
    const overlapsPill2 =
      sumBox2.maxY > backPillTopY - 2 && sumBox2.maxX > pillGuardLeft && sumBox2.minX < pillGuardRight;
    expect(overlapsPill2, `compact solo summon ${JSON.stringify(sumBox2)} overlaps [J] pill [${pillGuardLeft}..${pillGuardRight}]`).toBe(false);
    assertArtCompliance(rec2);

    // Case 3: Ultra-tiny viewport (w=180, h=300, blockerCount=0) where all 5 passes return false ->
    // fallback branch degrades cleanly with zero NaN/crash/OOB.
    const dirTiny = new BossStageDirector({ reducedMotion: false, reducedStimulus: false });
    dirTiny.beginStep();
    dirTiny.triggerSummonArrival({
      speciesName: '苔蚀兽',
      slotPos: { x: 90, y: 200 },
    });
    dirTiny.update(120);
    const rec3 = createDetailedBossCanvas({ fontAwareMeasure: true });
    expect(() => dirTiny.drawOverlay(rec3.ctx, 180, 300)).not.toThrow();
    const sumDraw3 = rec3.texts.find((t) => t.text.includes('增援入阵'));
    expect(sumDraw3?.box).toBeTruthy();
    expect(Number.isFinite(sumDraw3!.box!.minX)).toBe(true);
    expect(Number.isFinite(sumDraw3!.box!.minY)).toBe(true);
    assertArtCompliance(rec3);
  });

  it('upholds R69-B7J redlines: zero shadowBlur, zero @ts-ignore, zero forbidden terms in bossStage.ts', () => {
    const src = fs.readFileSync(path.resolve(process.cwd(), 'src/render/bossStage.ts'), 'utf8');
    expect(src).not.toContain('shadowBlur');
    expect(src).not.toContain('@ts-ignore');
    expect(findForbiddenTerm(src)).toBeNull();
  });
});
