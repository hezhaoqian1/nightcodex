import { describe, expect, it } from 'vitest';
import { drawBossHudBar, type BossStageHudView } from '../src/render/bossStage';
import { VIEWPORT } from '../src/render/coords';
import { findForbiddenTerm } from '../src/data/index';

interface RecordedText {
  readonly text: string;
  readonly font: string;
  readonly x: number;
  readonly y: number;
  readonly maxWidth?: number;
  readonly measuredWidth: number;
}

function approxWidth(text: string, font: string): number {
  const m = /(\d+(?:\.\d+)?)px/.exec(font);
  const px = m ? Number(m[1]) : 13;
  let units = 0;
  for (const ch of text) {
    units += ch.charCodeAt(0) > 0x7f ? 1.0 : 0.58;
  }
  return units * px;
}

function createMockCanvas() {
  const texts: RecordedText[] = [];
  let font = '12px sans-serif';
  let globalAlpha = 1;
  let depth = 0;
  const ctx = {
    get font() { return font; },
    set font(v: string) { font = v; },
    get globalAlpha() { return globalAlpha; },
    set globalAlpha(v: number) { globalAlpha = v; },
    fillStyle: '#000',
    strokeStyle: '#000',
    lineWidth: 1,
    lineJoin: 'miter',
    lineCap: 'butt',
    miterLimit: 10,
    textAlign: 'left',
    textBaseline: 'alphabetic',
    save() { depth += 1; },
    restore() { depth -= 1; },
    beginPath() {},
    closePath() {},
    moveTo() {},
    lineTo() {},
    rect() {},
    clip() {},
    arc() {},
    fill() {},
    stroke() {},
    fillRect() {},
    strokeRect() {},
    setLineDash() {},
    measureText(text: string) {
      return { width: approxWidth(text, font) };
    },
    strokeText() {},
    fillText(text: string, x: number, y: number, maxWidth?: number) {
      texts.push({
        text,
        font,
        x,
        y,
        ...(maxWidth !== undefined ? { maxWidth } : {}),
        measuredWidth: approxWidth(text, font),
      });
    },
  } as unknown as CanvasRenderingContext2D;
  return { ctx, texts, saveDepth: () => depth };
}

function makeChargingView(overrides: {
  readonly targetRow: 'front' | 'back' | 'all';
  readonly targetSummary: string;
  readonly ultimateName: string;
  readonly estimatedPower: number;
  readonly remainingTurns?: number;
  readonly pierceShield?: boolean;
  readonly interruptLabel?: string;
}): BossStageHudView {
  return {
    archetypeId: 'f5_warden_brazier',
    bossName: '炉烬兽',
    bossTitle: '镇渊古炉 · 炉烬兽',
    clan: 'ember',
    element: 'earth',
    hp: 38,
    maxHp: 120,
    shield: 48,
    phase: 3,
    maxPhases: 3,
    phaseTitle: '终夜融炉',
    phaseThresholdsBp: [6500, 3000],
    weakness: 2,
    enrageStacks: 0,
    effectiveHostility: 44,
    hasLivingAdds: true,
    charge: {
      ultimateId: 'brazier_cataclysm',
      ultimateName: overrides.ultimateName,
      element: 'earth',
      targetRow: overrides.targetRow,
      remainingTurns: overrides.remainingTurns ?? 2,
      interruptLabel:
        overrides.interruptLabel ?? '任一打断：木行命中 或 击破护盾 或 施加封能',
      targetSummary: overrides.targetSummary,
      estimatedPower: overrides.estimatedPower,
      pierceShield: overrides.pierceShield ?? true,
    },
    intentSummary: null,
  };
}

describe('[R96-Play-3][P2] Boss charge strip labels estimated damage reference subject without 720p/640p overflow', () => {
  it('labels targetRow="all" and "front" estimates with 对主战 and targetRow="back" estimates with 对后排, invalidating strCache when targetRow switches', () => {
    const viewAll = makeChargingView({
      targetRow: 'all',
      targetSummary: '全阵',
      ultimateName: '破晓熔灾',
      estimatedPower: 95,
    });
    const recAll = createMockCanvas();
    drawBossHudBar(recAll.ctx, viewAll, 0.4, false, VIEWPORT.width);
    expect(recAll.saveDepth()).toBe(0);
    const allHeadline = recAll.texts.find((t) => t.text.includes('破晓熔灾'))?.text ?? '';
    expect(allHeadline).toContain('对主战');
    expect(allHeadline).toContain('95');
    expect(findForbiddenTerm(allHeadline)).toBeNull();

    // Immediately switch to targetRow="back" with SAME ultimateName, rem, power -> strCache MUST refresh!
    const viewBack = makeChargingView({
      targetRow: 'back',
      targetSummary: '后排',
      ultimateName: '破晓熔灾',
      estimatedPower: 95,
    });
    const recBack = createMockCanvas();
    drawBossHudBar(recBack.ctx, viewBack, 0.5, false, VIEWPORT.width);
    const backHeadline = recBack.texts.find((t) => t.text.includes('破晓熔灾'))?.text ?? '';
    expect(backHeadline).toContain('后排');
    expect(backHeadline).not.toContain('主战');
    expect(findForbiddenTerm(backHeadline)).toBeNull();

    // Switch to targetRow="front" -> back to 对主战
    const viewFront = makeChargingView({
      targetRow: 'front',
      targetSummary: '前排',
      ultimateName: '破晓熔灾',
      estimatedPower: 95,
    });
    const recFront = createMockCanvas();
    drawBossHudBar(recFront.ctx, viewFront, 0.6, false, VIEWPORT.width);
    const frontHeadline = recFront.texts.find((t) => t.text.includes('破晓熔灾'))?.text ?? '';
    expect(frontHeadline).toContain('对主战');
  });

  it('keeps headline zero-squash (maxWidth >= measuredWidth * 0.92) across 1280x720 and 1024x640 compact mode for pierceShield + multi-route interrupts', () => {
    for (const width of [1280, 1024] as const) {
      for (const rem of [1, 2] as const) {
        for (const targetRow of ['all', 'back'] as const) {
          const rec = createMockCanvas();
          const view = makeChargingView({
            targetRow,
            targetSummary: targetRow === 'all' ? '全阵' : '后排',
            ultimateName: '破晓毒渊',
            estimatedPower: 196,
            remainingTurns: rem,
            pierceShield: true,
            interruptLabel: '任一打断：金行命中 或 击破护盾 或 施加封能',
          });
          drawBossHudBar(rec.ctx, view, 0.4, false, width);
          expect(rec.saveDepth()).toBe(0);
          const headline = rec.texts.find((t) => t.text.includes('破晓毒渊'));
          expect(headline, `Missing headline at ${width}px rem=${rem} row=${targetRow}`).toBeDefined();
          expect(headline!.text).toContain(targetRow === 'back' ? '后排' : '主战');
          if (headline!.maxWidth !== undefined) {
            expect(
              headline!.maxWidth,
              `Headline squashed at ${width}px rem=${rem} row=${targetRow}: "${headline!.text}" (${headline!.measuredWidth.toFixed(1)} > ${headline!.maxWidth.toFixed(1)})`,
            ).toBeGreaterThanOrEqual(headline!.measuredWidth * 0.92);
          }
        }
      }
    }
  });
});
