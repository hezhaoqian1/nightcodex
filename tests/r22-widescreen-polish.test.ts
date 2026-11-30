import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

import { findForbiddenTerm } from '../src/data/index';
import { VIEWPORT } from '../src/render/coords';

function readStylesCss(): string {
  return fs.readFileSync(path.resolve(__dirname, '../src/ui/styles.css'), 'utf8');
}

function extractMediaBlock(css: string, headerPattern: RegExp): string {
  const match = headerPattern.exec(css);
  if (!match || match.index === undefined) return '';
  const openBrace = css.indexOf('{', match.index);
  if (openBrace < 0) return '';
  let depth = 0;
  for (let i = openBrace; i < css.length; i += 1) {
    const ch = css[i];
    if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) return css.slice(openBrace + 1, i);
    }
  }
  return '';
}

function extractRuleBlock(css: string, selectorPattern: RegExp): string {
  return selectorPattern.exec(css)?.[1] ?? '';
}

/**
 * Extracts all declaration bodies whose selector list includes `targetClass` (exact class token).
 * Handles both standalone `.foo { ... }` and grouped `.foo, .bar { ... }` rules cleanly.
 */
function collectDeclarationsForClass(cssBlock: string, targetClass: string): string {
  const escaped = targetClass.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const tokenRe = new RegExp(`(?:^|[^\\w-])${escaped}(?![\\w-])`);
  const ruleRe = /([^{}]+)\{([^{}]*)\}/g;
  const collected: string[] = [];
  let match: RegExpExecArray | null = null;
  while ((match = ruleRe.exec(cssBlock)) !== null) {
    const selectorList = match[1]!.split(',').map((s) => s.trim());
    if (selectorList.some((sel) => sel === targetClass || (tokenRe.test(sel) && sel.endsWith(targetClass)))) {
      collected.push(match[2]!);
    }
  }
  return collected.join('\n');
}

const WIDESCREEN_MEDIA_RE = /@media\s*\(\s*min-width:\s*1680px\s*\)\s*and\s*\(\s*min-height:\s*940px\s*\)/;

describe('R22 1920x1080 Widescreen Polish', () => {
  it('Task 1: aligns 3-card party strip flush to 858px (~860px binding bar), compacts card min-height to 124px, and aligns battle coach strip at bottom 152px', () => {
    const css = readStylesCss();
    const block1080 = extractMediaBlock(css, WIDESCREEN_MEDIA_RE);
    expect(block1080.length).toBeGreaterThan(0);

    // 1. Party strip gap (12px) + 278px wide × 124px min-height compact cards with 9px 10px 7px padding
    const partyStrip1080 = extractRuleBlock(block1080, /\.nc-party-strip\s*\{([^}]*)\}/);
    const partyGap = Number.parseInt(/gap:\s*(\d+)px/.exec(partyStrip1080)?.[1] ?? '0', 10);
    expect(partyGap).toBe(12);

    const partySlot1080 = extractRuleBlock(block1080, /\.nc-party-slot\s*\{([^}]*)\}/);
    const partySlotW = Number.parseInt(/width:\s*(\d+)px/.exec(partySlot1080)?.[1] ?? '0', 10);
    const partySlotMinH = Number.parseInt(/min-height:\s*(\d+)px/.exec(partySlot1080)?.[1] ?? '0', 10);
    expect(partySlotW).toBe(278);
    expect(partySlotMinH).toBe(124);
    expect(partySlot1080).toMatch(/padding:\s*9px\s+10px\s+7px/);

    // 3 * 278 + 2 * 12 = 858px, flush within 2px of .nc-binding-bar's 860px width
    const binding1080 = extractRuleBlock(block1080, /\.nc-binding-bar\s*\{([^}]*)\}/);
    const bindingW = Number.parseInt(/width:\s*min\(\s*(\d+)px/.exec(binding1080)?.[1] ?? '0', 10);
    expect(bindingW).toBe(860);
    const partyTotalW = partySlotW * 3 + partyGap * 2;
    expect(partyTotalW).toBe(858);
    expect(Math.abs(bindingW - partyTotalW)).toBeLessThanOrEqual(2);

    // 2. Battle coach strip bottom aligned to 12px (bottom-region) + 124px (party slot) + 16px (region gap) = 152px
    const bottomRegionBase = extractRuleBlock(css, /\.nc-bottom-region\s*\{([^}]*)\}/);
    const bottomOffset = Number.parseInt(/bottom:\s*(\d+)px/.exec(bottomRegionBase)?.[1] ?? '0', 10);
    const regionGap = Number.parseInt(/gap:\s*(\d+)px/.exec(bottomRegionBase)?.[1] ?? '0', 10);
    expect(bottomOffset).toBe(12);
    expect(regionGap).toBe(16);

    const battleCoach1080 = extractRuleBlock(block1080, /\.nc-coach-strip--battle\s*\{([^}]*)\}/);
    const coachBottom = Number.parseInt(/bottom:\s*(\d+)px/.exec(battleCoach1080)?.[1] ?? '0', 10);
    expect(coachBottom).toBe(152);
    expect(coachBottom).toBe(bottomOffset + partySlotMinH + regionGap);
    // >= +22px clearance above max relic panel top (~130px from bottom)
    expect(coachBottom - 130).toBeGreaterThanOrEqual(22);

    // 3. Active seal protrusion invariant at 1080p (R44-C): top: 0 (0px overhang) + <= 2px lift -> >= 14px clearance below .nc-binding-bar
    const activeSlotBase = extractRuleBlock(css, /\.nc-party-slot--active\s*\{([^}]*)\}/);
    const activeSealBase = extractRuleBlock(css, /\.nc-active-seal\s*\{([^}]*)\}/);
    const liftPx = Math.abs(Number.parseInt(/translateY\(\s*(-?\d+)px\s*\)/.exec(activeSlotBase)?.[1] ?? '-99', 10));
    const sealTopPx = Number.parseInt(/top:\s*(-?\d+)(?:px)?\s*;/.exec(activeSealBase)?.[1] ?? '-99', 10);
    expect(sealTopPx).toBe(0);
    const protrusionPx = liftPx + Math.max(0, -sealTopPx - 1);
    expect(protrusionPx).toBeLessThanOrEqual(2);
    expect(regionGap - protrusionPx).toBeGreaterThanOrEqual(14);

    // 4. Multi-viewport horizontal geometry invariant across 1680x940, 1920x1080, 2560x1440
    const relicPanel1080 = extractRuleBlock(block1080, /\.nc-relic-panel\s*\{([^}]*)\}/);
    const relicMaxW = Number.parseInt(/max-width:\s*(\d+)px/.exec(relicPanel1080)?.[1] ?? '0', 10);
    expect(relicMaxW).toBe(540);

    const viewports: readonly { readonly name: string; readonly vw: number; readonly safePad: number }[] = [
      { name: '1680x940', vw: 1680, safePad: 48 },
      { name: '1920x1080', vw: 1920, safePad: 48 },
      { name: '2560x1440', vw: 2560, safePad: 160 },
    ];
    for (const vp of viewports) {
      const innerDockW = vp.vw - vp.safePad * 2;
      const requiredDockW = partyTotalW + 12 + relicMaxW;
      expect(requiredDockW, `${vp.name}: party strip + dock gap + relic panel must fit`).toBe(1410);
      expect(requiredDockW, `${vp.name}: must fit inside inner dock width ${innerDockW}px`).toBeLessThanOrEqual(
        innerDockW,
      );

      const bindingRight = vp.safePad + bindingW;
      const coachLeft = vp.safePad + 876;
      const coachMaxW = Math.min(460, innerDockW - 876);
      const safeRight = vp.vw - vp.safePad;
      expect(coachLeft - bindingRight).toBe(16);
      expect(coachLeft + coachMaxW).toBeLessThanOrEqual(safeRight);
    }

    // 5. Cascade safety: @media (min-width: 2160px) stays after @media (min-width: 1680px) and (min-height: 940px)
    const idx1680 = css.search(WIDESCREEN_MEDIA_RE);
    const idx2160 = css.search(/@media\s*\(\s*min-width:\s*2160px\s*\)/);
    expect(idx1680).toBeGreaterThan(-1);
    expect(idx2160).toBeGreaterThan(idx1680);
  });

  it('Task 2: expands Shrine, Sanctuary, and Pact Replace modals cleanly for 1920x1080 with proper cascade order and card rhythm', () => {
    const css = readStylesCss();
    const block1080 = extractMediaBlock(css, WIDESCREEN_MEDIA_RE);
    expect(block1080.length).toBeGreaterThan(0);

    // 1. Verify actual DOM modal class names (including .nc-pact-replace-card, NOT non-existent .nc-pact-modal)
    const pactReplaceSrc = fs.readFileSync(path.resolve(__dirname, '../src/ui/pactReplaceModal.ts'), 'utf8');
    expect(pactReplaceSrc).toContain('nc-pact-replace-card');
    expect(block1080).not.toMatch(/\.nc-pact-modal\b/);
    expect(block1080).not.toMatch(/\.nc-pact-replace-modal\b/);

    // 2. Cascade order invariant: 1680px media block MUST appear AFTER base layout rules for all three modals
    const idx1680 = css.search(WIDESCREEN_MEDIA_RE);
    const shrineBaseRe = /^\.nc-shrine-modal\s*\{([^}]*width:[^}]*)\}/m;
    const sanctuaryBaseRe = /^\.nc-sanctuary-modal\s*\{([^}]*width:[^}]*)\}/m;
    const pactBaseRe = /^\.nc-pact-replace-card\s*\{([^}]*width:[^}]*)\}/m;
    const idxShrineBase = css.search(shrineBaseRe);
    const idxSanctuaryBase = css.search(sanctuaryBaseRe);
    const idxPactBase = css.search(pactBaseRe);
    expect(idxShrineBase).toBeGreaterThan(-1);
    expect(idxSanctuaryBase).toBeGreaterThan(-1);
    expect(idxPactBase).toBeGreaterThan(-1);
    expect(idx1680, '@media 1680px must appear after base .nc-shrine-modal').toBeGreaterThan(idxShrineBase);
    expect(idx1680, '@media 1680px must appear after base .nc-sanctuary-modal').toBeGreaterThan(idxSanctuaryBase);
    expect(idx1680, '@media 1680px must appear after base .nc-pact-replace-card').toBeGreaterThan(idxPactBase);

    // 3. Base vs 1080p modal widths: every modal MUST expand (never shrink!) on 1080p
    const baseShrineW = Number.parseInt(
      /width:\s*min\(\s*(\d+)px/.exec(extractRuleBlock(css, shrineBaseRe))?.[1] ?? '0',
      10,
    );
    const baseSanctuaryW = Number.parseInt(
      /width:\s*min\(\s*(\d+)px/.exec(extractRuleBlock(css, sanctuaryBaseRe))?.[1] ?? '0',
      10,
    );
    const basePactW = Number.parseInt(
      /width:\s*min\(\s*(\d+)px/.exec(extractRuleBlock(css, pactBaseRe))?.[1] ?? '0',
      10,
    );
    expect(baseShrineW).toBe(920);
    expect(baseSanctuaryW).toBe(760);
    expect(basePactW).toBe(760);

    const shrine1080 = collectDeclarationsForClass(block1080, '.nc-shrine-modal');
    const sanctuary1080 = collectDeclarationsForClass(block1080, '.nc-sanctuary-modal');
    const pact1080 = collectDeclarationsForClass(block1080, '.nc-pact-replace-card');

    const shrine1080W = Number.parseInt(/width:\s*min\(\s*(\d+)px\s*,\s*100%\s*\)/.exec(shrine1080)?.[1] ?? '0', 10);
    const sanctuary1080W = Number.parseInt(
      /width:\s*min\(\s*(\d+)px\s*,\s*100%\s*\)/.exec(sanctuary1080)?.[1] ?? '0',
      10,
    );
    const pact1080W = Number.parseInt(/width:\s*min\(\s*(\d+)px\s*,\s*100%\s*\)/.exec(pact1080)?.[1] ?? '0', 10);

    // Shrine base is 920px -> expands +100px to 1020px; Sanctuary & Pact Replace base 760px -> expand +100px to 860px
    expect(shrine1080W).toBeGreaterThan(baseShrineW);
    expect(shrine1080W).toBe(1020);
    expect(sanctuary1080W).toBe(860);
    expect(pact1080W).toBe(860);

    for (const [label, decls] of [
      ['.nc-shrine-modal', shrine1080],
      ['.nc-sanctuary-modal', sanctuary1080],
      ['.nc-pact-replace-card', pact1080],
    ] as const) {
      expect(decls, `${label} must set 24px 28px padding at 1080p`).toMatch(/padding:\s*24px\s+28px/);
      expect(decls, `${label} must set 16px gap at 1080p`).toMatch(/gap:\s*16px/);
    }

    // 4. Card grids & cards expanded for 1080p visual rhythm
    const shrineCards1080 = collectDeclarationsForClass(block1080, '.nc-shrine-cards');
    const sanctuaryCards1080 = collectDeclarationsForClass(block1080, '.nc-sanctuary-cards');
    expect(shrineCards1080).toMatch(/gap:\s*18px/);
    expect(sanctuaryCards1080).toMatch(/gap:\s*18px/);

    const shrineCard1080 = collectDeclarationsForClass(block1080, '.nc-shrine-card');
    const sanctuaryCard1080 = collectDeclarationsForClass(block1080, '.nc-sanctuary-card');
    expect(shrineCard1080).toMatch(/padding:\s*16px\s+18px/);
    expect(shrineCard1080).toMatch(/gap:\s*11px/);
    expect(sanctuaryCard1080).toMatch(/padding:\s*16px\s+18px/);
    expect(sanctuaryCard1080).toMatch(/gap:\s*11px/);

    const pactSlots1080 = collectDeclarationsForClass(block1080, '.nc-pact-replace-slots');
    const pactSlot1080 = collectDeclarationsForClass(block1080, '.nc-pact-replace-slot');
    expect(pactSlots1080).toMatch(/gap:\s*14px/);
    expect(pactSlot1080).toMatch(/padding:\s*12px\s+14px/);
    expect(pactSlot1080).toMatch(/gap:\s*10px/);

    // 5. Inner card/slot text column strictly widens at 1080p vs 720p while leaving generous viewport margins at 1680px+
    const shrineInner720 = (baseShrineW - 2 - 44 - 12 * 2) / 3 - 28 - 2;
    const shrineInner1080 = (shrine1080W - 2 - 56 - 18 * 2) / 3 - 36 - 2;
    expect(shrineInner1080).toBeGreaterThan(shrineInner720);

    const sanctuaryInner720 = (baseSanctuaryW - 2 - 44 - 12) / 2 - 30 - 2;
    const sanctuaryInner1080 = (sanctuary1080W - 2 - 56 - 18) / 2 - 36 - 2;
    expect(sanctuaryInner1080).toBeGreaterThan(sanctuaryInner720);

    const pactInner720 = (basePactW - 2 - 40 - 10 * 2) / 3 - 22 - 2;
    const pactInner1080 = (pact1080W - 2 - 56 - 14 * 2) / 3 - 28 - 2;
    expect(pactInner1080).toBeGreaterThan(pactInner720);

    for (const vw of [1680, 1920, 2560]) {
      const avail = vw - 36; // backdrop padding 18px * 2
      expect(avail - shrine1080W).toBeGreaterThanOrEqual(600);
      expect(avail - sanctuary1080W).toBeGreaterThanOrEqual(760);
      expect(avail - pact1080W).toBeGreaterThanOrEqual(760);
    }
  });

  it('Task 3 Guardrails: enforces >= 12px font floor, zero undefined --nc-* custom properties, and zero forbidden terms', () => {
    const css = readStylesCss();
    const testSrc = fs.readFileSync(path.resolve(__dirname, 'r22-widescreen-polish.test.ts'), 'utf8');

    expect(findForbiddenTerm(css)).toBeNull();
    expect(findForbiddenTerm(testSrc)).toBeNull();

    const stripped = css.replace(/\/\*[\s\S]*?\*\//g, '');
    for (const match of stripped.matchAll(/font-size:\s*(\d+(?:\.\d+)?)px/gi)) {
      expect(Number.parseFloat(match[1] ?? '0')).toBeGreaterThanOrEqual(VIEWPORT.minFontPx);
    }

    const definedVars = new Set(Array.from(stripped.matchAll(/(--nc-[a-z0-9-]+)\s*:/gi), (m) => m[1]));
    for (const match of stripped.matchAll(/var\(\s*(--nc-[a-z0-9-]+)\s*[,)]/gi)) {
      expect(definedVars.has(match[1]!), `Undefined CSS var ${match[1]}`).toBe(true);
    }
  });
});
