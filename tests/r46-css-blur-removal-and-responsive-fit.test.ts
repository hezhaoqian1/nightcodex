import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

import { findForbiddenTerm } from '../src/data/index';
import { VIEWPORT } from '../src/render/coords';

// =============================================================================
// CSS Parsing Helpers
// =============================================================================

function readStylesCss(): string {
  return fs.readFileSync(path.resolve(__dirname, '../src/ui/styles.css'), 'utf8');
}

function stripComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, '');
}

function extractStandaloneRuleBlock(css: string, selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`(?:^|\\})\\s*${escaped}\\s*\\{([^}]*)\\}`);
  return re.exec(css)?.[1] ?? '';
}

function extractRuleBlock(css: string, selectorPattern: RegExp): string {
  return selectorPattern.exec(css)?.[1] ?? '';
}

function extractMediaBlock(css: string, headerPattern: RegExp): string {
  const match = headerPattern.exec(css);
  if (!match || match.index === undefined) return '';
  const openBrace = css.indexOf('{', match.index);
  if (openBrace < 0) return '';
  let depth = 0;
  for (let i = openBrace; i < css.length; i += 1) {
    if (css[i] === '{') depth += 1;
    else if (css[i] === '}') {
      depth -= 1;
      if (depth === 0) return css.slice(openBrace + 1, i);
    }
  }
  return '';
}

function extractAllMediaBlocks(
  css: string,
  headerPattern: RegExp,
): Array<{ readonly index: number; readonly body: string }> {
  const flags = headerPattern.flags.includes('g') ? headerPattern.flags : `${headerPattern.flags}g`;
  const re = new RegExp(headerPattern.source, flags);
  const out: Array<{ readonly index: number; readonly body: string }> = [];
  let match: RegExpExecArray | null;
  while ((match = re.exec(css)) !== null) {
    const openBrace = css.indexOf('{', match.index);
    if (openBrace < 0) continue;
    let depth = 0;
    for (let i = openBrace; i < css.length; i += 1) {
      if (css[i] === '{') depth += 1;
      else if (css[i] === '}') {
        depth -= 1;
        if (depth === 0) {
          out.push({ index: match.index, body: css.slice(openBrace + 1, i) });
          break;
        }
      }
    }
  }
  return out;
}

// =============================================================================
// R46-C1: CSS Perf (Blur Removal) & Responsive Fit (720p/640p)
// =============================================================================

describe('R46-C1: Modal backdrop-filter blur removal & 720p/640p responsive fit', () => {
  it('LIVE-1 [P1]: removes all full-viewport backdrop-filter blur() from Codex, Shrine, Sanctuary & Pact modals while preserving opaque scrims and defensive reduced-motion none guards', () => {
    const css = stripComments(readStylesCss());

    // 1. Zero backdrop-filter: blur(...) or -webkit-backdrop-filter anywhere in the entire stylesheet
    expect(css).not.toMatch(/backdrop-filter:\s*blur\s*\(/i);
    expect(css).not.toMatch(/-webkit-backdrop-filter\s*:/i);

    // 2. Codex, Shrine, and Sanctuary backdrops use opaque indigo scrim rgba(8, 12, 22, 0.90) with zero backdrop-filter
    for (const sel of ['.nc-codex-backdrop', '.nc-shrine-backdrop', '.nc-sanctuary-backdrop'] as const) {
      const rule = extractStandaloneRuleBlock(css, sel);
      expect(rule.length, `${sel} rule must exist`).toBeGreaterThan(0);
      expect(rule, `${sel} must not declare backdrop-filter`).not.toMatch(/backdrop-filter/i);
      expect(rule, `${sel} must use opaque rgba(8, 12, 22, 0.90) scrim`).toMatch(
        /background:\s*rgba\(\s*8\s*,\s*12\s*,\s*22\s*,\s*0?\.90?\s*\)/,
      );
    }

    // 3. Pact replace backdrop removes blur while preserving background: rgba(5, 8, 16, 0.88) (r12 contract)
    const pactRule = extractStandaloneRuleBlock(css, '.nc-pact-replace-backdrop');
    expect(pactRule.length).toBeGreaterThan(0);
    expect(pactRule).not.toMatch(/backdrop-filter/i);
    expect(pactRule).toMatch(/background:\s*rgba\(\s*5\s*,\s*8\s*,\s*16\s*,\s*0\.88\s*\)/);

    // 4. Settlement, Base Camp, and Vault backdrops remain blur-free
    for (const sel of ['.nc-settlement-backdrop', '.nc-basecamp-backdrop', '.nc-vault-backdrop'] as const) {
      const rule = extractStandaloneRuleBlock(css, sel);
      expect(rule.length, `${sel} rule must exist`).toBeGreaterThan(0);
      expect(rule, `${sel} must remain blur-free`).not.toMatch(/backdrop-filter/i);
    }

    // 5. Defensive reduced-motion backdrop-filter: none rules remain intact (r39-quality-audit-fixes:705)
    expect(css).toMatch(/\[data-nc-motion="reduced"\][\s\S]*?backdrop-filter:\s*none/);
    expect(css).toMatch(/@media\s*\(\s*prefers-reduced-motion:\s*reduce\s*\)[\s\S]*?backdrop-filter:\s*none/);
  });

  it('LIVE-4a [P2]: cascades compact 1024x640 .nc-settlement-card overrides strictly AFTER @media (max-height: 780px) while preserving 780px < 660px ordering', () => {
    const css = stripComments(readStylesCss());

    // CRITICAL guardrail (explore-floor-telemetry.test.ts:1053)
    const lastH780Idx = css.lastIndexOf('@media (max-height: 780px)');
    const firstH660Idx = css.indexOf('@media (max-height: 660px)');
    expect(lastH780Idx).toBeGreaterThan(-1);
    expect(firstH660Idx).toBeGreaterThan(lastH780Idx);

    // Every @media (max-width: 1240px), (max-height: 680px) block checked against lastH780Idx
    const blocks1240 = extractAllMediaBlocks(
      css,
      /@media\s*\(\s*max-width:\s*1240px\s*\)\s*,\s*\(\s*max-height:\s*680px\s*\)/,
    );
    expect(blocks1240.length).toBeGreaterThanOrEqual(1);

    const pre780 = blocks1240.filter((b) => b.index < lastH780Idx);
    const post780 = blocks1240.filter((b) => b.index > lastH780Idx);
    expect(post780.length).toBeGreaterThanOrEqual(1);

    // Zero pre-780 .nc-settlement-card or .nc-settlement-metric overrides (prevents cascade inversion!)
    for (const block of pre780) {
      expect(block.body).not.toContain('.nc-settlement-card');
      expect(block.body).not.toContain('.nc-settlement-metric');
    }

    // Post-780 1240/680 block owns the tighter 1024x640 settlement rules beside .nc-pact-replace-* & .nc-vault-*
    const postCombined = post780.map((b) => b.body).join('\n');
    const compactCard = extractRuleBlock(postCombined, /\.nc-settlement-card\s*\{([^}]*)\}/);
    expect(compactCard).toMatch(/width:\s*min\(\s*680px\s*,\s*100%\s*\)/);
    expect(compactCard).toMatch(/max-height:\s*100%/);
    expect(compactCard).toMatch(/padding:\s*12px\s+16px/);
    expect(compactCard).toMatch(/gap:\s*7px/);

    const compactMetric = extractRuleBlock(
      postCombined,
      /\.nc-settlement-metric\s*,\s*\.nc-settlement-growth-box\s*,\s*\.nc-settlement-bound-box\s*\{([^}]*)\}/,
    );
    expect(compactMetric).toMatch(/padding:\s*7px\s+10px/);
    expect(postCombined).toContain('.nc-pact-replace-card');
    expect(postCombined).toContain('.nc-vault-card');

    // 1280x720 @media (max-height: 780px) retains its 12px 18px settlement compaction
    const block780 = extractMediaBlock(css, /@media\s*\(\s*max-height:\s*780px\s*\)/);
    const card780 = extractRuleBlock(block780, /\.nc-settlement-card\s*\{([^}]*)\}/);
    expect(card780).toMatch(/padding:\s*12px\s+18px/);
  });

  it('LIVE-4b [P2]: tightens 1280x720 blocked skill popover vertical rhythm inside 122px cap with zero silent description clipping while preserving R44 clearance & >= 12px fonts', () => {
    const css = stripComments(readStylesCss());
    const block780 = extractMediaBlock(css, /@media\s*\(\s*max-height:\s*780px\s*\)/);
    expect(block780.length).toBeGreaterThan(0);

    // Preserve 122px cap and NO dead overflow-y: auto on pointer-events: none
    const impactBase780 = extractRuleBlock(
      block780,
      /\.nc-skill-popover\.nc-skill-popover--has-impact\s*\{([^}]*)\}/,
    );
    expect(impactBase780).toMatch(/max-height:\s*122px/);
    expect(impactBase780).not.toMatch(/overflow-y:\s*auto/);

    // Tightened blocked container padding (4px 8px) and gap (2px)
    const blockedWrap780 = extractRuleBlock(
      block780,
      /\.nc-skill-popover\.nc-skill-popover--has-impact\.nc-skill-popover--blocked\s*\{([^}]*)\}/,
    );
    expect(blockedWrap780.length).toBeGreaterThan(0);
    expect(blockedWrap780).toMatch(/padding:\s*4px\s+8px/);
    expect(blockedWrap780).toMatch(/gap:\s*2px/);

    // Tightened blocked status line-height (<= 1.15)
    const blockedStatus780 = extractRuleBlock(
      block780,
      /\.nc-skill-popover--has-impact\.nc-skill-popover--blocked\s+\.nc-skill-pop-status\s*\{([^}]*)\}/,
    );
    const statusLh = Number.parseFloat(/line-height:\s*(\d+(?:\.\d+)?)/.exec(blockedStatus780)?.[1] ?? '99');
    expect(statusLh).toBeLessThanOrEqual(1.15);
    expect(statusLh).toBeGreaterThanOrEqual(1.08);

    // Tightened blocked impact box padding (1px 5px) & line-height (<= 1.18) while keeping wrap + overflow: visible
    const blockedImpact780 = extractRuleBlock(
      block780,
      /\.nc-skill-popover--has-impact\.nc-skill-popover--blocked\s+\.nc-skill-popover-impact\s*\{([^}]*)\}/,
    );
    expect(blockedImpact780).toMatch(/flex-wrap:\s*wrap/);
    expect(blockedImpact780).toMatch(/overflow:\s*visible/);
    expect(blockedImpact780).toMatch(/padding:\s*1px\s+5px/);
    const impactLh = Number.parseFloat(/line-height:\s*(\d+(?:\.\d+)?)/.exec(blockedImpact780)?.[1] ?? '99');
    expect(impactLh).toBeLessThanOrEqual(1.18);
    expect(impactLh).toBeGreaterThanOrEqual(1.1);

    // Tightened blocked desc line-height (<= 1.22) with 2-line clamp preserved
    const blockedDesc780 = extractRuleBlock(
      block780,
      /\.nc-skill-popover--has-impact\.nc-skill-popover--blocked\s+\.nc-skill-pop-desc\s*\{([^}]*)\}/,
    );
    const descLh = Number.parseFloat(/line-height:\s*(\d+(?:\.\d+)?)/.exec(blockedDesc780)?.[1] ?? '99');
    expect(descLh).toBeLessThanOrEqual(1.22);
    expect(descLh).toBeGreaterThanOrEqual(1.15);
    expect(blockedDesc780).toMatch(/-webkit-line-clamp:\s*2/);
    expect(blockedDesc780).toMatch(/line-clamp:\s*2/);

    // Exact box-model vertical budget check inside max-height: 122px:
    // border (2px) + padding (8px) + 3 flex gaps (6px) + head (17px) + status (ceil(12*statusLh))
    // + 2-line wrapped impact (2 border + 2 pad + ceil(12*impactLh + 2) + 1 gap + ceil(12*impactLh))
    // + 2-line desc (ceil(2 * 12 * descLh))
    const padBorder = 2 + 4 * 2; // 10px
    const gaps = 3 * 2; // 6px
    const headH = 17;
    const statusH = Math.ceil(12 * statusLh);
    const impact2LineH = 2 + 2 + Math.ceil(12 * impactLh + 2) + 1 + Math.ceil(12 * impactLh);
    const desc2LineH = Math.ceil(2 * 12 * descLh);
    const totalWrappedBlockedH = padBorder + gaps + headH + statusH + impact2LineH + desc2LineH;
    expect(totalWrappedBlockedH, `Wrapped blocked popover (${totalWrappedBlockedH}px) must fit <= 122px`).toBeLessThanOrEqual(116);

    // Also verify 1-line compact blocked impact + 3-line desc fits <= 122px
    const impact1LineH = 2 + 2 + Math.ceil(12 * impactLh + 2);
    const desc3LineH = Math.ceil(3 * 12 * descLh);
    const totalCompactBlockedH = padBorder + gaps + headH + statusH + impact1LineH + desc3LineH;
    expect(totalCompactBlockedH, `Compact blocked popover (${totalCompactBlockedH}px) must fit <= 122px`).toBeLessThanOrEqual(116);
  });

  it('LIVE-4c [P2]: fits 1024x640 Base Camp left column (>= 340px squad col) without hiding loadout detail behind sticky embark bar while keeping 1280x720 intact', () => {
    const css = stripComments(readStylesCss());

    // Locate the Base Camp compact 1024x640 @media (max-width: 1120px), (max-height: 680px) block
    const blocks1120 = extractAllMediaBlocks(
      css,
      /@media\s*\(\s*max-width:\s*1120px\s*\)\s*,\s*\(\s*max-height:\s*680px\s*\)/,
    );
    const baseCampCompact = blocks1120.find((b) => b.body.includes('.nc-basecamp-squad-col'))?.body ?? '';
    expect(baseCampCompact.length).toBeGreaterThan(0);

    // 1. Squad column widened >= 340px (matches compact 720p proportion without cramping 2-column 1024px roster)
    const squadColCompact = extractRuleBlock(baseCampCompact, /\.nc-basecamp-squad-col\s*\{([^}]*)\}/);
    const squadWidthPx = Number.parseInt(/width:\s*(\d+)px/.exec(squadColCompact)?.[1] ?? '0', 10);
    const squadFlexPx = Number.parseInt(/flex:\s*0\s+0\s+(\d+)px/.exec(squadColCompact)?.[1] ?? '0', 10);
    expect(squadWidthPx).toBeGreaterThanOrEqual(340);
    expect(squadWidthPx).toBeLessThanOrEqual(376);
    expect(squadFlexPx).toBe(squadWidthPx);

    // At 1024px width, remaining roster grid width still fits 2 starter cards (2*236 + 7 = 479px) comfortably
    const backdropPad640 = Number.parseInt(
      /padding:\s*(\d+)px/.exec(extractRuleBlock(baseCampCompact, /\.nc-basecamp-backdrop\s*\{([^}]*)\}/))?.[1] ?? '8',
      10,
    );
    const rosterInnerW = 1024 - backdropPad640 * 2 - 2 - squadWidthPx - 28;
    expect(rosterInnerW).toBeGreaterThanOrEqual(479 + 140);

    // 2. Squad column tight vertical gap (<= 3px) + zero bottom peek + scroll-padding-bottom clearing embark bar
    const squadGapPx = Number.parseInt(/gap:\s*(\d+)px/.exec(squadColCompact)?.[1] ?? '99', 10);
    expect(squadGapPx).toBeLessThanOrEqual(3);
    expect(squadColCompact).toMatch(/padding:\s*6px\s+8px\s+0/);
    expect(squadColCompact).toMatch(/scroll-padding-bottom:\s*(?:4[0-9]|5[0-9])px/);

    // 3. Filled slot, portrait, synergy, loadout section/chips/detail, and embark bar all compacted cleanly
    const filledSlotCompact = extractRuleBlock(baseCampCompact, /\.nc-basecamp-slot--filled\s*\{([^}]*)\}/);
    expect(filledSlotCompact).toMatch(/padding:\s*[23]px\s+[678]px/);

    const portraitCompact = extractRuleBlock(baseCampCompact, /\.nc-basecamp-slot-portrait\s*\{([^}]*)\}/);
    const portraitPx = Number.parseInt(/width:\s*(\d+)px\s*!important/.exec(portraitCompact)?.[1] ?? '99', 10);
    expect(portraitPx).toBeLessThanOrEqual(32);

    const loadoutSectionCompact = extractRuleBlock(baseCampCompact, /\.nc-basecamp-loadout-section\s*\{([^}]*)\}/);
    expect(loadoutSectionCompact).toMatch(/padding-bottom:\s*[4-9]px/);

    const embarkBarCompact = extractRuleBlock(baseCampCompact, /\.nc-basecamp-embark-bar\s*\{([^}]*)\}/);
    expect(embarkBarCompact.length).toBeGreaterThan(0);

    // 4. Exact 1024x640 vertical budget check WITH full harvest + unlock strip + 3 filled slots + 2-line synergy
    //    + 3 difficulty chips + 6 relic chips (2 rows) + 2-line loadout detail + sticky embark bar
    const shellInnerH = 640 - backdropPad640 * 2 - 2; // 626px
    const headerH = 43;
    const harvestH = 87;
    const bodyAvailableH = shellInnerH - headerH - harvestH; // 496px
    const squadTotalH =
      6 + // squad-col top padding
      19 + // col-head
      (3 * 60 + 2 * 2) + // 3 filled compact slots + 2 slots gaps
      36 + // 2-line synergy worst case
      140 + // loadout section (diff 1 row + relic 2 rows + 2-line detail + bottom pad)
      40 + // compact embark bar
      4 * squadGapPx; // 4 flex gaps
    expect(squadTotalH, `1024x640 squad column (${squadTotalH}px) must fit inside body (${bodyAvailableH}px) with zero hidden detail`).toBeLessThanOrEqual(bodyAvailableH);

    // 5. 1280x720 Base Camp zero-scroll rules remain 100% intact
    const baseCamp720 = extractMediaBlock(
      css,
      /@media\s*\(\s*max-width:\s*1600px\s*\)\s*and\s*\(\s*max-height:\s*780px\s*\)/,
    );
    expect(baseCamp720).toMatch(/\.nc-basecamp-squad-col\s*\{[^}]*width:\s*376px/);
    expect(baseCamp720).toMatch(/\.nc-basecamp-slot-portrait\s*\{[^}]*width:\s*32px\s*!important/);
    expect(baseCamp720).toMatch(/\.nc-basecamp-loadout-detail\s*\{[^}]*-webkit-line-clamp:\s*2/);
  });

  it('enforces >= 12px font floor, valid --nc-* custom properties, zero pure white/black hex, and zero forbidden terms', () => {
    const rawCss = readStylesCss();
    const css = stripComments(rawCss);

    for (const m of css.matchAll(/font-size:\s*(\d+(?:\.\d+)?)px/gi)) {
      expect(Number.parseFloat(m[1] ?? '0')).toBeGreaterThanOrEqual(VIEWPORT.minFontPx);
    }

    const definedVars = new Set(Array.from(css.matchAll(/(--nc-[a-z0-9-]+)\s*:/gi), (m) => m[1]));
    for (const m of css.matchAll(/var\(\s*(--nc-[a-z0-9-]+)\s*[,)]/gi)) {
      expect(definedVars.has(m[1]!), `Undefined CSS variable ${m[1]}`).toBe(true);
    }

    const testSrc = fs.readFileSync(path.resolve(__dirname, 'r46-css-blur-removal-and-responsive-fit.test.ts'), 'utf8');
    for (const [name, src] of [
      ['src/ui/styles.css', rawCss],
      ['tests/r46-css-blur-removal-and-responsive-fit.test.ts', testSrc],
    ] as const) {
      expect(src, `${name} must not contain pure white/black hex`).not.toMatch(/#(?:fff|ffffff|000|000000)\b/i);
      expect(findForbiddenTerm(src), `${name} must not contain forbidden terms`).toBeNull();
    }
  });
});
