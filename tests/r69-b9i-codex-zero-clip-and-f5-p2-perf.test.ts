import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { findForbiddenTerm } from '../src/data/index';
import {
  BOSS_STAGE_PREWARM_SLICE_COUNT,
  BossStageDirector,
  drawBossHudBar,
  prewarmBossStageGraphics,
  prewarmBossStageMetrics,
} from '../src/render/bossStage';
import type { BossStageHudView } from '../src/render/bossStage';
import { BATTLE_STAGE_SLOTS, VIEWPORT } from '../src/render/coords';

const REPO_ROOT = resolve(import.meta.dirname, '..');

function readRepoFile(relPath: string): string {
  return readFileSync(resolve(REPO_ROOT, relPath), 'utf8');
}

function stripCssComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, '');
}

function extractMediaBlocks(css: string, headerPattern: RegExp): Array<{ header: string; body: string }> {
  const blocks: Array<{ header: string; body: string }> = [];
  const re = new RegExp(
    headerPattern.source,
    headerPattern.flags.includes('g') ? headerPattern.flags : `${headerPattern.flags}g`,
  );
  let match: RegExpExecArray | null;
  while ((match = re.exec(css)) !== null) {
    const startIdx = match.index;
    const openBrace = css.indexOf('{', startIdx);
    if (openBrace < 0) continue;
    let depth = 0;
    let endIdx = -1;
    for (let i = openBrace; i < css.length; i += 1) {
      const ch = css[i];
      if (ch === '{') depth += 1;
      else if (ch === '}') {
        depth -= 1;
        if (depth === 0) {
          endIdx = i;
          break;
        }
      }
    }
    if (endIdx > openBrace) {
      blocks.push({
        header: css.slice(startIdx, openBrace).trim(),
        body: css.slice(openBrace + 1, endIdx),
      });
      re.lastIndex = endIdx + 1;
    }
  }
  return blocks;
}

function extractExactRuleBlocks(source: string, exactSelector: string): string[] {
  const results: string[] = [];
  const targetNorm = exactSelector.replace(/\s+/g, ' ').trim();
  let i = 0;
  while (i < source.length) {
    const open = source.indexOf('{', i);
    if (open < 0) break;
    let headerStart = open - 1;
    while (
      headerStart >= 0 &&
      source[headerStart] !== '}' &&
      source[headerStart] !== '{' &&
      source[headerStart] !== ';'
    ) {
      headerStart -= 1;
    }
    const rawHeader = source.slice(headerStart + 1, open).trim();
    let depth = 0;
    let close = -1;
    for (let j = open; j < source.length; j += 1) {
      const ch = source[j];
      if (ch === '{') depth += 1;
      else if (ch === '}') {
        depth -= 1;
        if (depth === 0) {
          close = j;
          break;
        }
      }
    }
    if (close < 0) break;
    if (!rawHeader.startsWith('@')) {
      const selectors = rawHeader.split(',').map((s) => s.replace(/\s+/g, ' ').trim());
      if (selectors.includes(targetNorm)) {
        results.push(source.slice(open + 1, close));
      }
    }
    i = close + 1;
  }
  return results;
}

interface InstrumentedCanvas {
  readonly ctx: CanvasRenderingContext2D;
  measureCalls: number;
  readonly fillTextLog: Array<{ font: string; text: string }>;
  readonly strokeTextLog: Array<{ font: string; text: string }>;
  readonly measureHistory: Array<{ font: string; text: string }>;
  readonly coldGlyphMisses: string[];
  resetFrameTelemetry: () => void;
  beginColdGlyphTracking: () => void;
}

function createInstrumentedCanvas(
  skiaFillGlyphs: Set<string>,
  skiaStrokeGlyphs: Set<string>,
): InstrumentedCanvas {
  let font = '14px sans-serif';
  let trackCold = false;
  const fillTextLog: Array<{ font: string; text: string }> = [];
  const strokeTextLog: Array<{ font: string; text: string }> = [];
  const measureHistory: Array<{ font: string; text: string }> = [];
  const coldGlyphMisses: string[] = [];

  const rec: InstrumentedCanvas = {
    ctx: null as unknown as CanvasRenderingContext2D,
    measureCalls: 0,
    fillTextLog,
    strokeTextLog,
    measureHistory,
    coldGlyphMisses,
    resetFrameTelemetry: () => {
      rec.measureCalls = 0;
      fillTextLog.length = 0;
      strokeTextLog.length = 0;
      measureHistory.length = 0;
      coldGlyphMisses.length = 0;
    },
    beginColdGlyphTracking: () => {
      trackCold = true;
    },
  };

  const recordGlyphs = (kind: 'fill' | 'stroke', text: string): void => {
    const cache = kind === 'fill' ? skiaFillGlyphs : skiaStrokeGlyphs;
    for (const ch of text) {
      if (ch.trim().length === 0) continue;
      const key = `${font}|${ch}`;
      if (!cache.has(key)) {
        if (trackCold) {
          coldGlyphMisses.push(`${kind}:${key}`);
        }
        cache.add(key);
      }
    }
  };

  const noop = (): void => {};
  const gradStub = { addColorStop: noop };
  const fontStack: string[] = [];
  const ctxObj = {
    fillStyle: '#111827',
    strokeStyle: '#E7C27D',
    lineWidth: 1,
    globalAlpha: 1,
    textAlign: 'left',
    textBaseline: 'alphabetic',
    lineCap: 'butt',
    lineJoin: 'miter',
    get font(): string {
      return font;
    },
    set font(v: string) {
      font = String(v);
    },
    save: () => {
      fontStack.push(font);
    },
    restore: () => {
      const prev = fontStack.pop();
      if (prev !== undefined) font = prev;
    },
    beginPath: noop,
    closePath: noop,
    moveTo: noop,
    lineTo: noop,
    arc: noop,
    ellipse: noop,
    rect: noop,
    roundRect: noop,
    quadraticCurveTo: noop,
    bezierCurveTo: noop,
    fill: noop,
    stroke: noop,
    clip: noop,
    fillRect: noop,
    strokeRect: noop,
    clearRect: noop,
    translate: noop,
    rotate: noop,
    scale: noop,
    setLineDash: noop,
    drawImage: noop,
    createLinearGradient: () => gradStub,
    createRadialGradient: () => gradStub,
    measureText: (text: string) => {
      rec.measureCalls += 1;
      measureHistory.push({ font, text });
      return { width: text.length * 10 };
    },
    fillText: (text: string) => {
      fillTextLog.push({ font, text });
      recordGlyphs('fill', text);
    },
    strokeText: (text: string) => {
      strokeTextLog.push({ font, text });
      recordGlyphs('stroke', text);
    },
  };

  (rec as { ctx: CanvasRenderingContext2D }).ctx = ctxObj as unknown as CanvasRenderingContext2D;
  return rec;
}

// =============================================================================
// 1. Deliverable 1A: 16781 R145 Top #4 — 06-codex 1280x720 detail pane zero clip
// =============================================================================

describe('[R69-B9I #1A] 16781 R145 Top #4: 06-codex 1280x720 detail pane zero half-line clip', () => {
  it('pushes .nc-detail-section--lore cleanly below 711px clipBottom in 720p desktop band without clipping h4 or bleeding into <=680px / >=920px', () => {
    const css = stripCssComments(readRepoFile('src/ui/styles.css'));

    // 1. Preserve ALL legacy locked selectors verbatim (r69-b8e, r69-b8g, r69-b8l, r69-b8m)
    const body780 = extractMediaBlocks(css, /@media\s*\(\s*max-height:\s*780px\s*\)/)
      .map((b) => b.body)
      .join('\n');
    expect(
      extractExactRuleBlocks(
        body780,
        '.nc-codex-modal .nc-detail-section--skills + .nc-detail-section--lore',
      ).at(-1) ?? '',
    ).toMatch(/margin-top:\s*28px/);
    expect(
      extractExactRuleBlocks(
        body780,
        '.nc-codex-detail-pane > .nc-detail-section--skills + .nc-detail-section--lore',
      ).at(-1) ?? '',
    ).toMatch(/margin-top:\s*36px/);

    const body680 = extractMediaBlocks(css, /@media\s*\(\s*max-height:\s*680px\s*\)/)
      .map((b) => b.body)
      .join('\n');
    expect(
      extractExactRuleBlocks(
        body680,
        '.nc-codex-detail-pane > .nc-detail-section--skills + .nc-detail-section--lore',
      ).at(-1) ?? '',
    ).toMatch(/margin-top:\s*0\b/);

    const body920 = extractMediaBlocks(css, /@media\s*\(\s*min-height:\s*920px\s*\)/)
      .map((b) => b.body)
      .join('\n');
    expect(
      extractExactRuleBlocks(
        body920,
        '.nc-codex-detail-pane > .nc-detail-section--skills + .nc-detail-section--lore',
      ).at(-1) ?? '',
    ).toMatch(/margin-top:\s*10px/);

    // 2. Scoped 720p desktop band rule (strictly >=1121px x 681..780px -> zero bleed to 1024x640 or 1920x1080)
    const body720Desktop = extractMediaBlocks(
      css,
      /@media\s*\(\s*min-width:\s*1121px\s*\)\s*and\s*\(\s*min-height:\s*681px\s*\)\s*and\s*\(\s*max-height:\s*780px\s*\)/,
    )
      .map((b) => b.body)
      .join('\n');
    const rule720 =
      extractExactRuleBlocks(
        body720Desktop,
        '.nc-codex-detail-wrap > .nc-codex-detail-pane > .nc-detail-section--skills + .nc-detail-section--lore',
      ).at(-1) ?? '';
    const marginTopMatch = /margin-top:\s*(\d+)px/.exec(rule720);
    expect(
      marginTopMatch,
      'Expected higher-specificity 720p desktop band margin-top on .nc-codex-detail-wrap > .nc-codex-detail-pane > .nc-detail-section--skills + .nc-detail-section--lore',
    ).not.toBeNull();
    const marginTopPx = Number.parseInt(marginTopMatch![1]!, 10);

    // 3. Exact Chromium 1280x720 geometry proof (telemetry-r145 baseline at margin-top: 36px):
    //    clipBottom = 711px, h4 (兽谱纪要) = 686..702.25px, p.nc-detail-lore line1 = 704..724px.
    //    Delta = marginTopPx - 36 must push BOTH h4 AND p.nc-detail-lore strictly below clipBottom (711px)
    //    so clearing .nc-detail-lore NEVER trades into a new h4 half-line clip!
    const delta = marginTopPx - 36;
    const h4Top = 686 + delta;
    const loreLineTop = 704 + delta;
    expect(h4Top, 'h4 兽谱纪要 top must clear 711px clipBottom with >= 3px cushion').toBeGreaterThanOrEqual(714);
    expect(loreLineTop, 'p.nc-detail-lore lineTop must clear 711px clipBottom').toBeGreaterThanOrEqual(732);
    expect(marginTopPx, 'keep lore section spacing bounded and reasonable when scrolled').toBeLessThanOrEqual(72);
  });
});

// =============================================================================
// 2. Deliverable 1B: 16781 R145 Top #4 — 06-codex 1920x1080 left grid zero clip
// =============================================================================

describe('[R69-B9I #1B] 16781 R145 Top #4: 06-codex 1920x1080 Row-3 .nc-codex-card-name zero half-line clip', () => {
  it('raises 1080p left-grid row-gap +4px (15px -> 19px) while preserving 12px column-gap and R69-B9G 0px horizontal overflow contracts', () => {
    const css = stripCssComments(readRepoFile('src/ui/styles.css'));

    // 1. Preserve R69-B9G 0px horizontal overflow contracts verbatim
    const sectionsRule = extractExactRuleBlocks(css, '.nc-codex-sections').at(-1) ?? '';
    expect(sectionsRule).toMatch(/padding:\s*4px\b/);
    const paneComp =
      extractExactRuleBlocks(
        css,
        '.nc-codex-modal .nc-codex-grid-wrap > .nc-codex-grid-pane:has(> .nc-codex-sections)',
      ).at(-1) ?? '';
    expect(paneComp).toMatch(/padding:\s*8px\s+10px\s+42px/);

    // 2. Preserve R69-B7Z 1080p baseline & add higher-specificity row-gap override strictly inside >=1680x940
    const body1080 = extractMediaBlocks(
      css,
      /@media\s*\(\s*min-width:\s*1680px\s*\)\s*and\s*\(\s*min-height:\s*940px\s*\)/,
    )
      .map((b) => b.body)
      .join('\n');
    expect(extractExactRuleBlocks(body1080, '.nc-codex-modal .nc-codex-grid').at(-1) ?? '').toMatch(
      /gap:\s*15px\s+12px/,
    );

    const gridRowGapRule =
      extractExactRuleBlocks(body1080, '.nc-codex-modal .nc-codex-grid-pane .nc-codex-grid').at(-1) ?? '';
    const rowGapMatch = /row-gap:\s*(\d+)px/.exec(gridRowGapRule);
    expect(
      rowGapMatch,
      'Expected higher-specificity 1080p row-gap on .nc-codex-modal .nc-codex-grid-pane .nc-codex-grid',
    ).not.toBeNull();
    const rowGapPx = Number.parseInt(rowGapMatch![1]!, 10);
    expect(rowGapPx).toBeGreaterThanOrEqual(18);
    expect(rowGapPx).toBeLessThanOrEqual(21);
    // Must NOT override horizontal column-gap (stays 12px from .nc-codex-modal .nc-codex-grid)
    expect(gridRowGapRule).not.toMatch(/column-gap:/);

    // 3. Exact Chromium 1920x1080 geometry proof (telemetry-r145 baseline at row-gap: 15px):
    //    clipBottom = 1001px, Row-3 .nc-codex-card-name (未知之兽) = 998.6..1018.6px.
    //    With 2 undiscovered grid row-gaps above Row-3 (Bound 1 row + Undiscovered Rows 0 & 1):
    const perGapDelta = rowGapPx - 15;
    const row3NameTopTwoGaps = 998.6 + 2 * perGapDelta;
    const row3NameTopOneGap = 998.6 + perGapDelta;
    const row3BadgeBottom = 925.6 + 2 * perGapDelta;
    const row2FooterBottom = 885 + perGapDelta;
    expect(row3NameTopTwoGaps, 'Row-3 未知之兽 lineTop must sit cleanly below 1001px clipBottom (+>=5px)').toBeGreaterThanOrEqual(1006);
    expect(row3NameTopOneGap, 'Even 1-gap layout clears 1001px clipBottom').toBeGreaterThan(1001);
    expect(row3BadgeBottom, 'Row-3 ◇ 未遇 top badge stays far above 1001px clipBottom').toBeLessThan(950);
    expect(row2FooterBottom, 'Row-2 footer stays far above 1001px clipBottom').toBeLessThan(910);
  });
});

// =============================================================================
// 3. Deliverable 2: [QA-Perf-F5WardenBrazierP2-54ms] bossStage.ts P2 Slice-0 + 盾 +40 prewarm
// =============================================================================

describe('[R69-B9I #2] [QA-Perf-F5WardenBrazierP2-54ms] bossStage.ts P2 盾 +40 prewarm & lightweight Slice-0', () => {
  it('keeps Slice 0 lightweight (<= 60 fillText, <= 45 measureText, covering 镇渊古炉 & 穿盾) and incurs 0 cold measureText/glyph misses on live f5_warden_brazier P2 (shield=40) HUD + ceremony within <= 200 budget', () => {
    const skiaFill = new Set<string>();
    const skiaStroke = new Set<string>();

    // Slice 0 stays lightweight (<= 60 fillText & <= 45 measureText) while covering f5_warden_brazier & 穿盾
    const slice0Rec = createInstrumentedCanvas(skiaFill, skiaStroke);
    prewarmBossStageGraphics(slice0Rec.ctx, VIEWPORT.width, VIEWPORT.height, 0);
    const slice0Texts = slice0Rec.fillTextLog.map((e) => e.text);
    expect(slice0Texts.length).toBeLessThanOrEqual(60);
    expect(slice0Rec.measureCalls).toBeLessThanOrEqual(45);
    expect(
      slice0Texts.some((t) => t.includes('镇渊古炉')),
      'Slice 0 GPU warmup must render f5_warden_brazier (镇渊古炉) HUD bar',
    ).toBe(true);
    expect(
      slice0Texts.some((t) => t.includes('穿盾')),
      'Slice 0 GPU warmup must render pierceShield (穿盾) hazard pill path',
    ).toBe(true);

    // Run remaining slices 1..5 cleanly
    for (let s = 1; s < BOSS_STAGE_PREWARM_SLICE_COUNT; s += 1) {
      const warmRec = createInstrumentedCanvas(skiaFill, skiaStroke);
      prewarmBossStageGraphics(warmRec.ctx, VIEWPORT.width, VIEWPORT.height, s);
    }

    // Warm live stageCtx metrics within existing <= 200 measureText budget
    const stageRec = createInstrumentedCanvas(skiaFill, skiaStroke);
    prewarmBossStageMetrics(stageRec.ctx);
    expect(stageRec.measureCalls).toBeLessThanOrEqual(200);

    stageRec.resetFrameTelemetry();
    stageRec.beginColdGlyphTracking();

    // Render live f5_warden_brazier P2 HUD bar with exact P1->P2 shieldGained=40 & 赤炉焚渊 + 焚渊赤炉
    const liveP2View: BossStageHudView = {
      archetypeId: 'f5_warden_brazier',
      bossName: '炉烬兽',
      bossTitle: '镇渊古炉 · 炉烬兽',
      clan: 'ember',
      element: 'fire',
      hp: 50,
      maxHp: 100,
      shield: 40,
      phase: 2,
      maxPhases: 3,
      phaseTitle: '赤炉焚渊',
      phaseThresholdsBp: [6500, 3000],
      weakness: 1,
      enrageStacks: 0,
      effectiveHostility: 15,
      statuses: [{ id: 'vulnerable', label: '易伤', stacks: 1 }],
      isSelectedTarget: true,
      hasLivingAdds: true,
      charge: {
        ultimateId: 'brazier_cataclysm',
        ultimateName: '焚渊赤炉',
        element: 'fire',
        remainingTurns: 2,
        interruptLabel: '任一打断：水行命中 或 施弱至≥2 或 施加封能',
        targetSummary: '全阵',
        targetRow: 'all',
        pierceShield: true,
      },
      intentSummary: null,
    };
    drawBossHudBar(stageRec.ctx, liveP2View, 0.25, false, VIEWPORT.width);

    // Render simultaneous P1->P2 ceremony (赤炉焚渊 + 护盾 +40 + 烛烬兽 + 金→火)
    const dir = new BossStageDirector({ reducedMotion: false });
    dir.beginStep();
    dir.triggerPhaseChange({
      fromPhase: 1,
      toPhase: 2,
      phaseTitle: '赤炉焚渊',
      detailTag: '护盾 +40 · 速度 +7 · 净异留虚弱',
      bossPos: BATTLE_STAGE_SLOTS.foeFront,
      viewportWidth: VIEWPORT.width,
      viewportHeight: VIEWPORT.height,
      seed: 55,
    });
    dir.triggerSummonArrival({
      speciesName: '烛烬兽',
      slotPos: BATTLE_STAGE_SLOTS.foeBackSlots[0],
    });
    dir.triggerElementShift({
      fromElement: 'metal',
      toElement: 'fire',
      bossPos: BATTLE_STAGE_SLOTS.foeFront,
      seed: 55,
    });
    dir.update(120);
    dir.drawOverlay(stageRec.ctx, VIEWPORT.width, VIEWPORT.height);

    expect(stageRec.coldGlyphMisses).toEqual([]);
    expect(
      stageRec.measureHistory,
      `Expected 0 cold measureText misses on live f5_warden_brazier P2 (shield=40) HUD + ceremony, got: ${stageRec.measureHistory.map((m) => m.text).join(' | ')}`,
    ).toEqual([]);
  });
});

// =============================================================================
// 4. Static Hygiene & Redline Guardrails
// =============================================================================

describe('[R69-B9I #3] Redline hygiene guardrails on touched UI/render files', () => {
  it('contains zero forbidden terms, pure #000/#FFF, 100vh, stars, any/@ts-ignore, innerHTML, Math.random, or shadowBlur/filter blur', () => {
    const bossSrc = readRepoFile('src/render/bossStage.ts');
    const bossCodeOnly = bossSrc.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
    expect(findForbiddenTerm(bossSrc)).toBeNull();
    expect(bossCodeOnly).not.toMatch(/:\s*any\b|\bas\s+any\b|<any>|@ts-ignore|innerHTML|Math\.random|shadowBlur/);
    expect(bossCodeOnly).not.toMatch(/#000000\b|#FFFFFF\b|#000\b|#FFF\b|★/i);

    const css = readRepoFile('src/ui/styles.css');
    expect(findForbiddenTerm(css)).toBeNull();
    expect(css).not.toMatch(/100vh|★/);
    // Verify R69-B9I added rules introduce zero active backdrop-filter/blur or pure black/white
    const r69b9iIdx = css.indexOf('R69-B9I');
    expect(r69b9iIdx).toBeGreaterThan(-1);
    const addedSnippets = css.match(/\/\* R69-B9I[\s\S]*?\}/g) ?? [];
    expect(addedSnippets.length).toBeGreaterThanOrEqual(2);
    for (const snippet of addedSnippets) {
      expect(snippet).not.toMatch(/backdrop-filter|blur\(|100vh|#000\b|#FFF\b|#000000|#FFFFFF/i);
    }
  });
});
