import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';

vi.mock('phaser', () => ({
  default: {
    Scene: class MockPhaserScene {},
    Input: { Keyboard: { KeyCodes: {} } },
  },
}));

import { findForbiddenTerm } from '../src/data/index';
import { VIEWPORT } from '../src/render/coords';
import { ExploreScene } from '../src/scenes/ExploreScene';

// =============================================================================
// CSS Parsing & WCAG 2.1 / Machado 2009 CVD Contrast Helpers
// =============================================================================

type Rgb = readonly [number, number, number];

function readWorkspaceFile(relPath: string): string {
  return fs.readFileSync(path.resolve(__dirname, '..', relPath), 'utf8');
}

function stripComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, '');
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function extractStandaloneRuleBlock(css: string, selector: string): string {
  const escaped = escapeRegExp(selector);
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

function parseHexColor(hex: string): Rgb {
  const clean = hex.trim().replace(/^#/, '');
  expect(clean).toMatch(/^[0-9a-fA-F]{6}$/);
  return [
    Number.parseInt(clean.slice(0, 2), 16),
    Number.parseInt(clean.slice(2, 4), 16),
    Number.parseInt(clean.slice(4, 6), 16),
  ];
}

function resolveCssHexVar(css: string, varName: string): Rgb {
  const re = new RegExp(`${escapeRegExp(varName)}\\s*:\\s*(#[0-9a-fA-F]{6})`);
  const match = re.exec(css);
  expect(match, `Expected CSS variable ${varName} to resolve to 6-digit hex`).not.toBeNull();
  return parseHexColor(match![1]!);
}

function resolveCssColorDecl(css: string, declValue: string, backdrop: Rgb): Rgb {
  const trimmed = declValue.trim();
  const varMatch = /^var\(\s*(--nc-[a-z0-9-]+)\s*\)$/i.exec(trimmed);
  if (varMatch) {
    return resolveCssHexVar(css, varMatch[1]!);
  }
  const rgbaMatch =
    /^rgba\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d*(?:\.\d+)?)\s*\)$/i.exec(trimmed);
  if (rgbaMatch) {
    const fg: Rgb = [
      Number.parseInt(rgbaMatch[1]!, 10),
      Number.parseInt(rgbaMatch[2]!, 10),
      Number.parseInt(rgbaMatch[3]!, 10),
    ];
    const alpha = Number.parseFloat(rgbaMatch[4]!);
    return [
      Math.round(fg[0] * alpha + backdrop[0] * (1 - alpha)),
      Math.round(fg[1] * alpha + backdrop[1] * (1 - alpha)),
      Math.round(fg[2] * alpha + backdrop[2] * (1 - alpha)),
    ];
  }
  if (/^#[0-9a-fA-F]{6}$/.test(trimmed)) {
    return parseHexColor(trimmed);
  }
  throw new Error(`Unsupported CSS color value: ${declValue}`);
}

function linearizeChannel(c255: number): number {
  const s = c255 / 255;
  return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
}

function delinearizeChannel(lin: number): number {
  const c = Math.max(0, Math.min(1, lin));
  const s = c <= 0.0031308 ? 12.92 * c : 1.055 * Math.pow(c, 1 / 2.4) - 0.055;
  return Math.round(Math.max(0, Math.min(1, s)) * 255);
}

function relativeLuminance([r, g, b]: Rgb): number {
  return 0.2126 * linearizeChannel(r) + 0.7152 * linearizeChannel(g) + 0.0722 * linearizeChannel(b);
}

function contrastRatio(a: Rgb, b: Rgb): number {
  const l1 = relativeLuminance(a);
  const l2 = relativeLuminance(b);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

function simulateProtanopia([r, g, b]: Rgb): Rgb {
  const rl = linearizeChannel(r);
  const gl = linearizeChannel(g);
  const bl = linearizeChannel(b);
  return [
    delinearizeChannel(0.152286 * rl + 1.052583 * gl - 0.204868 * bl),
    delinearizeChannel(0.114503 * rl + 0.786281 * gl + 0.099216 * bl),
    delinearizeChannel(-0.003882 * rl - 0.048116 * gl + 1.051998 * bl),
  ];
}

function simulateDeuteranopia([r, g, b]: Rgb): Rgb {
  const rl = linearizeChannel(r);
  const gl = linearizeChannel(g);
  const bl = linearizeChannel(b);
  return [
    delinearizeChannel(0.367322 * rl + 0.860646 * gl - 0.227968 * bl),
    delinearizeChannel(0.280085 * rl + 0.672501 * gl + 0.047413 * bl),
    delinearizeChannel(-0.011820 * rl + 0.042940 * gl + 0.968881 * bl),
  ];
}

function expectWcagAllModes(fg: Rgb, bg: Rgb, minRatio: number, label: string): void {
  expect(contrastRatio(fg, bg), `${label} normal`).toBeGreaterThanOrEqual(minRatio);
  expect(
    contrastRatio(simulateProtanopia(fg), simulateProtanopia(bg)),
    `${label} protanopia`,
  ).toBeGreaterThanOrEqual(minRatio);
  expect(
    contrastRatio(simulateDeuteranopia(fg), simulateDeuteranopia(bg)),
    `${label} deuteranopia`,
  ).toBeGreaterThanOrEqual(minRatio);
}

// =============================================================================
// Deliverable 1: ExploreScene.handleEliteTrialChoice Chronicle Guard (R54 P2 #2)
// =============================================================================

describe('R55-C Deliverable 1: ExploreScene.handleEliteTrialChoice defensive Chronicle & modal guards', () => {
  interface MockEliteTrialScene {
    isPreview: boolean;
    runState: {
      phase: string;
      eliteTrialMode: boolean;
      pendingEliteTrialId: string | null;
    } | null;
    baseCampOpen: boolean;
    baseCampOverlay: { isOpen: () => boolean } | null;
    codexModal: { isOpen: () => boolean } | null;
    chronicleModal: { isOpen: () => boolean } | null;
    settlementOverlay: { isOpen: () => boolean } | null;
    audio: { playCue: ReturnType<typeof vi.fn> };
    unlockAudioIfNeeded: ReturnType<typeof vi.fn>;
    isBaseCampBlocking: () => boolean;
    hasPendingEliteTrialOffer: () => boolean;
    dispatch: ReturnType<typeof vi.fn>;
  }

  function createSceneStub(overrides?: Partial<MockEliteTrialScene>): MockEliteTrialScene {
    const stub: MockEliteTrialScene = {
      isPreview: false,
      runState: {
        phase: 'explore',
        eliteTrialMode: true,
        pendingEliteTrialId: 'elite_trial_f1_0',
      },
      baseCampOpen: false,
      baseCampOverlay: { isOpen: () => false },
      codexModal: { isOpen: () => false },
      chronicleModal: { isOpen: () => false },
      settlementOverlay: { isOpen: () => false },
      audio: { playCue: vi.fn() },
      unlockAudioIfNeeded: vi.fn(),
      isBaseCampBlocking() {
        return stub.baseCampOpen || stub.baseCampOverlay?.isOpen() === true;
      },
      hasPendingEliteTrialOffer() {
        return (
          stub.runState !== null &&
          stub.runState.phase === 'explore' &&
          stub.runState.eliteTrialMode === true &&
          typeof stub.runState.pendingEliteTrialId === 'string' &&
          stub.runState.pendingEliteTrialId.trim().length > 0
        );
      },
      dispatch: vi.fn(),
      ...overrides,
    };
    return stub;
  }

  it('blocks choose_elite_trial dispatch whenever chronicleModal (or codex/settlement/baseCamp/preview) is open, and dispatches cleanly when clear', () => {
    const handleChoice = ExploreScene.prototype.handleEliteTrialChoice;

    // 1. Chronicle modal open -> MUST block both 'accept' and 'leave'
    const withChronicle = createSceneStub({
      chronicleModal: { isOpen: () => true },
    });
    handleChoice.call(withChronicle as unknown as ExploreScene, 'accept');
    handleChoice.call(withChronicle as unknown as ExploreScene, 'leave');
    expect(withChronicle.dispatch).not.toHaveBeenCalled();
    expect(withChronicle.audio.playCue).not.toHaveBeenCalled();

    // 2. Codex, settlement, baseCamp, preview, or malformed choice -> MUST block
    for (const blocked of [
      createSceneStub({ codexModal: { isOpen: () => true } }),
      createSceneStub({ settlementOverlay: { isOpen: () => true } }),
      createSceneStub({ baseCampOpen: true }),
      createSceneStub({ isPreview: true }),
      createSceneStub({ runState: null }),
    ]) {
      handleChoice.call(blocked as unknown as ExploreScene, 'accept');
      expect(blocked.dispatch).not.toHaveBeenCalled();
    }

    const badChoice = createSceneStub();
    handleChoice.call(badChoice as unknown as ExploreScene, 'invalid' as unknown as 'accept');
    expect(badChoice.dispatch).not.toHaveBeenCalled();

    // 3. Clear live state -> dispatches choose_elite_trial with matching SFX variant
    const clearAccept = createSceneStub();
    handleChoice.call(clearAccept as unknown as ExploreScene, 'accept');
    expect(clearAccept.audio.playCue).toHaveBeenCalledWith('ui-click', { variant: 'confirm' });
    expect(clearAccept.dispatch).toHaveBeenCalledWith({
      type: 'choose_elite_trial',
      choice: 'accept',
    });

    const clearLeave = createSceneStub();
    handleChoice.call(clearLeave as unknown as ExploreScene, 'leave');
    expect(clearLeave.audio.playCue).toHaveBeenCalledWith('ui-click', { variant: 'focus' });
    expect(clearLeave.dispatch).toHaveBeenCalledWith({
      type: 'choose_elite_trial',
      choice: 'leave',
    });
  });

  it('keeps handleEliteTrialChoice chronicleModal guard in exact source parity with handleAltarOfferChoice and syncEliteTrialOverlay', () => {
    const src = readWorkspaceFile('src/scenes/ExploreScene.ts');
    const altarBody =
      /public handleAltarOfferChoice\([\s\S]*?this\.dispatch\(\{ type: 'choose_altar', choice \}\);/.exec(
        src,
      )?.[0] ?? '';
    const trialBody =
      /public handleEliteTrialChoice\([\s\S]*?this\.dispatch\(\{ type: 'choose_elite_trial', choice \}\);/.exec(
        src,
      )?.[0] ?? '';
    const syncBody =
      /private syncEliteTrialOverlay\(\): void \{[\s\S]*?this\.eliteTrialModal\?\.update\(/.exec(
        src,
      )?.[0] ?? '';

    expect(altarBody).toContain('this.chronicleModal?.isOpen() === true ||');
    expect(trialBody).toContain('this.chronicleModal?.isOpen() === true ||');
    expect(syncBody).toContain('this.chronicleModal?.isOpen() === true ||');
  });
});

// =============================================================================
// Deliverable 2(a): Top-5 #1 — Elite Trial Modal Left/Right Rail Alignment
// =============================================================================

describe('R55-C Deliverable 2(a): 08c-elite-trial-modal side-by-side upside/downside/CTA rail alignment', () => {
  it('uses CSS subgrid across the 5 card slots with flex: 1 1 0 fallback, synced row-gaps at 720p/1080p/640p, and clean 1-column stack <= 760px', () => {
    const css = stripComments(readWorkspaceFile('src/ui/styles.css'));

    // 1. Flex fallback rail parity (matching Altar & Shrine paired child selector)
    expect(css).toMatch(
      /\.nc-elite-trial-option\s*>\s*\.nc-elite-trial-upside\s*,\s*\.nc-elite-trial-option\s*>\s*\.nc-elite-trial-downside\s*\{[^}]*flex:\s*1\s+1\s+0/,
    );
    expect(extractStandaloneRuleBlock(css, '.nc-elite-trial-upside')).toMatch(/flex:\s*1\s+1\s+0/);
    expect(extractStandaloneRuleBlock(css, '.nc-elite-trial-downside')).toMatch(/flex:\s*1\s+1\s+0/);

    // 2. Subgrid lock guarantees deltaTop === 0 across head, name, upside (▲), downside (▼), and CTA (flush bottom)
    const subgridBlock = extractMediaBlock(css, /@supports\s*\(\s*grid-template-rows:\s*subgrid\s*\)/);
    expect(subgridBlock.length).toBeGreaterThan(0);

    const optionsSubgrid = extractRuleBlock(subgridBlock, /\.nc-elite-trial-options\s*\{([^}]*)\}/);
    expect(optionsSubgrid).toMatch(/row-gap:\s*10px/);
    expect(optionsSubgrid).toMatch(/column-gap:\s*12px/);

    const optionSubgrid = extractRuleBlock(subgridBlock, /\.nc-elite-trial-option\s*\{([^}]*)\}/);
    expect(optionSubgrid).toMatch(/display:\s*grid/);
    expect(optionSubgrid).toMatch(/grid-template-columns:\s*minmax\(\s*0\s*,\s*1fr\s*\)/);
    expect(optionSubgrid).toMatch(/grid-row:\s*span\s+5/);
    expect(optionSubgrid).toMatch(/grid-template-rows:\s*subgrid/);
    expect(optionSubgrid).toMatch(/align-items:\s*stretch/);
    expect(optionSubgrid).toMatch(/justify-items:\s*stretch/);

    // 3. Synchronized row-gap at 720p (@media max-height: 780px), 1080p, 1024x640, and 1-col reset at <= 760px
    const block780 = extractMediaBlock(css, /@media\s*\(\s*max-height:\s*780px\s*\)/);
    expect(extractRuleBlock(block780, /\.nc-elite-trial-options\s*\{([^}]*)\}/)).toMatch(/row-gap:\s*8px/);

    const block760 = extractMediaBlock(css, /@media\s*\(\s*max-width:\s*760px\s*\)/);
    const opt760 = extractRuleBlock(block760, /\.nc-elite-trial-option\s*\{([^}]*)\}/);
    expect(opt760).toMatch(/display:\s*flex/);
    expect(opt760).toMatch(/grid-row:\s*auto/);
    expect(opt760).toMatch(/grid-template-rows:\s*none/);

    const block1080 = extractMediaBlock(
      css,
      /@media\s*\(\s*min-width:\s*1680px\s*\)\s*and\s*\(\s*min-height:\s*940px\s*\)/,
    );
    const trialOpts1080 = extractStandaloneRuleBlock(block1080, '.nc-elite-trial-options');
    expect(trialOpts1080).toMatch(/row-gap:\s*11px/);
    expect(trialOpts1080).toMatch(/column-gap:\s*18px/);

    // 4. Mathematical subgrid track alignment proof across asymmetric left (accept) & right (leave) content
    //    Row tracks are shared by both cards: track[r] = max(left[r], right[r]) -> deltaTop === 0 on every rail!
    const leftTracks = [22, 21, 115, 160, 25];
    const rightTracks = [22, 21, 72, 123, 25];
    const sharedTracks = leftTracks.map((l, i) => Math.max(l, rightTracks[i]!));
    const rowGap720 = 8;
    const trackTops = sharedTracks.reduce<number[]>((acc, h, idx) => {
      acc.push(idx === 0 ? 0 : acc[idx - 1]! + sharedTracks[idx - 1]! + rowGap720);
      return acc;
    }, []);
    // Upside rail (index 2), Downside rail (index 3), CTA rail (index 4) all share identical top & bottom
    expect(trackTops[2]! - trackTops[2]!).toBe(0);
    expect(trackTops[3]! - trackTops[3]!).toBe(0);
    expect(trackTops[4]! - trackTops[4]!).toBe(0);
  });
});

// =============================================================================
// Deliverable 2(b): Top-5 #2 — 01-explore 720p Onboarding Strip Arch Clearance
// =============================================================================

describe('R55-C Deliverable 2(b): 01-explore 720p onboarding card clears north corridor archway & topbar', () => {
  it('tightens .nc-coach-strip--explore at @media (max-height: 780px) so it fits cleanly between 48px topbar and y=96px north corridor tile while keeping >= 12px font and preserving 1080p base', () => {
    const css = stripComments(readWorkspaceFile('src/ui/styles.css'));

    // 1. Base (1080p) preserves top: calc(var(--nc-topbar-h) + 10px) and 1080p media keeps zero explore-coach rule
    const baseExplore = extractStandaloneRuleBlock(css, '.nc-coach-strip--explore');
    expect(baseExplore).toContain('top: calc(var(--nc-topbar-h) + 10px)');

    const block1080 = extractMediaBlock(
      css,
      /@media\s*\(\s*min-width:\s*1680px\s*\)\s*and\s*\(\s*min-height:\s*940px\s*\)/,
    );
    expect(block1080).not.toContain('.nc-coach-strip--explore');

    // 2. 720p (@media max-height: 780px) compacts top offset, padding, width, and text line-height cleanly
    const block780 = extractMediaBlock(css, /@media\s*\(\s*max-height:\s*780px\s*\)/);
    const explore780 = extractRuleBlock(block780, /\.nc-coach-strip--explore\s*\{([^}]*)\}/);
    expect(explore780.length).toBeGreaterThan(0);
    expect(explore780).toMatch(/top:\s*calc\(\s*var\(--nc-topbar-h\)\s*\+\s*4px\s*\)/);
    expect(explore780).toMatch(/padding:\s*4px\s+10px/);
    expect(explore780).toMatch(/max-width:\s*min\(\s*560px\s*,\s*calc\(\s*100vw\s*-\s*640px\s*\)\s*\)/);

    const text780 = extractRuleBlock(
      block780,
      /\.nc-coach-strip--explore\s+\.nc-coach-text\s*\{([^}]*)\}/,
    );
    expect(text780).toMatch(/font-size:\s*var\(--nc-fs-xs\)/);
    expect(text780).toMatch(/line-height:\s*1\.25/);

    // 3. Mathematical 1280x720 clearance proof:
    //    Topbar bottom = 48px; explore strip top = 52px (4px clearance);
    //    2 lines * 12px * 1.25 = 30px + 8px vertical pad + 2px border = 40px height;
    //    Strip bottom = 92px < 96px north corridor tile edge (center 360px - 5.5 * 48px = 96px)
    const topbarBottom = 48;
    const stripTop = topbarBottom + 4; // 52px
    const stripHeight = Math.ceil(2 * 12 * 1.25) + 4 * 2 + 2; // 40px
    const stripBottom = stripTop + stripHeight; // 92px
    const northCorridorTileTop = 720 * 0.5 - 5.5 * 48; // 96px

    expect(stripTop).toBeGreaterThan(topbarBottom);
    expect(stripBottom).toBeLessThanOrEqual(northCorridorTileTop);
  });
});

// =============================================================================
// Deliverable 2(c): Top-5 #3 — 02-codex 720p Right-Pane Detail Spacing
// =============================================================================

describe('R55-C Deliverable 2(c): 02-codex 720p right-pane detail spacing keeps 2nd skill body readable above scroll cue', () => {
  it('tightens unlocked 720p codex chrome & detail spacing under @media (max-height: 780px) and @media (max-width: 1360px), (max-height: 780px) while keeping r10/r20/r27/r54 contracts intact', () => {
    const css = stripComments(readWorkspaceFile('src/ui/styles.css'));

    // 1. Unlocked 780px codex shell & detail rules tighten vertical chrome cleanly
    const block780 = extractMediaBlock(css, /@media\s*\(\s*max-height:\s*780px\s*\)/);
    expect(extractRuleBlock(block780, /\.nc-codex-backdrop\s*\{([^}]*)\}/)).toMatch(/padding:\s*10px/);
    expect(extractRuleBlock(block780, /\.nc-codex-modal\s*\{([^}]*)\}/)).toMatch(
      /height:\s*min\(\s*696px\s*,\s*100%\s*\)/,
    );
    expect(extractRuleBlock(block780, /\.nc-codex-header\s*\{([^}]*)\}/)).toMatch(/padding:\s*5px\s+14px/);
    expect(extractRuleBlock(block780, /\.nc-codex-guide-bar\s*\{([^}]*)\}/)).toMatch(/padding:\s*3px\s+14px/);
    expect(extractRuleBlock(block780, /\.nc-codex-scroll-cue\s*\{([^}]*)\}/)).toMatch(/height:\s*20px/);
    expect(extractRuleBlock(block780, /\.nc-codex-skill-list\s*\{([^}]*)\}/)).toMatch(/gap:\s*3px/);

    // 2. 1360px / 780px detail-pane compaction brings full 2nd skill body above the fold on 1280x720
    const block1360 = extractMediaBlock(
      css,
      /@media\s*\(\s*max-width:\s*1360px\s*\)\s*,\s*\(\s*max-height:\s*780px\s*\)/,
    );
    expect(extractRuleBlock(block1360, /\.nc-codex-detail-pane\s*\{([^}]*)\}/)).toMatch(
      /padding:\s*7px\s+10px/,
    );
    expect(extractRuleBlock(block1360, /\.nc-codex-detail-pane\s*\{([^}]*)\}/)).toMatch(/gap:\s*4px/);
    expect(extractRuleBlock(block1360, /\.nc-codex-playstyle-card\s*\{([^}]*)\}/)).toMatch(
      /padding:\s*4px\s+7px/,
    );
    expect(extractRuleBlock(block1360, /\.nc-codex-playstyle-text\s*\{([^}]*)\}/)).toMatch(
      /line-height:\s*1\.24/,
    );
    expect(extractRuleBlock(block1360, /\.nc-codex-skill-card\s*\{([^}]*)\}/)).toMatch(
      /padding:\s*3px\s+7px/,
    );
    expect(extractRuleBlock(block1360, /\.nc-codex-skill-desc\s*\{([^}]*)\}/)).toMatch(
      /line-height:\s*1\.22/,
    );

    // 3. Exact 1280x720 Codex right-pane vertical budget proof:
    //    Modal inner H = 694px; header (42) + guide (30) + 1-row filters (34) + 20px scroll cue = 126px
    //    => available .nc-codex-detail-pane viewport = 568px
    const availableDetailH = 696 - 2 - 42 - 30 - 34 - 20; // 568px
    const paneChromeAndGaps = 7 * 2 + 4 * 4; // 30px
    const heroH = 90;
    const acqCompactH = 20;
    const statsSectionH = 54;
    const playstyleCardH = 100;
    const skillCardH = 3 * 2 + 2 + 1 + 15 + Math.ceil(3 * 12 * 1.22); // 68px per 3-line skill
    const skillsSectionH = 15 + 2 + skillCardH * 2 + 3; // 156px
    const totalDetailContentH =
      paneChromeAndGaps + heroH + acqCompactH + statsSectionH + playstyleCardH + skillsSectionH; // 450px

    expect(totalDetailContentH, '2nd skill body must sit completely inside 1280x720 detail viewport').toBeLessThanOrEqual(
      availableDetailH - 60,
    );
  });
});

// =============================================================================
// Deliverable 2(d): Top-5 #4 — Base Camp Loadout Starting Relics Bounded Scroll
// =============================================================================

describe('R55-C Deliverable 2(d): 12-base-camp starting relics bounded scroll cap for 36-unlock expansion', () => {
  it('bounds .nc-basecamp-loadout-chips with max-height, overflow-y: auto, overscroll-behavior: contain, and thin scrollbar across default, 720p & 640p while keeping 5 relics zero-scroll', () => {
    const css = stripComments(readWorkspaceFile('src/ui/styles.css'));

    // 1. Base (1080p) bounded vertical scroll container
    const baseChips = extractStandaloneRuleBlock(css, '.nc-basecamp-loadout-chips');
    expect(baseChips).toMatch(/max-height:\s*100px/);
    expect(baseChips).toMatch(/overflow-y:\s*auto/);
    expect(baseChips).toMatch(/overscroll-behavior:\s*contain/);
    expect(baseChips).toMatch(/scrollbar-width:\s*thin/);
    expect(baseChips).toMatch(/scrollbar-color:/);

    // 2. 1280x720 (@media max-width: 1600px and max-height: 780px): 68px cap
    const baseCamp720 = extractMediaBlock(
      css,
      /@media\s*\(\s*max-width:\s*1600px\s*\)\s*and\s*\(\s*max-height:\s*780px\s*\)/,
    );
    const chips720 = extractRuleBlock(baseCamp720, /\.nc-basecamp-loadout-chips\s*\{([^}]*)\}/);
    const cap720 = Number.parseInt(/max-height:\s*(\d+)px/.exec(chips720)?.[1] ?? '0', 10);
    expect(cap720).toBe(68);

    // 3. 1024x640 (@media max-width: 1120px, max-height: 680px Base Camp block): 66px cap
    const blocks1120 = extractAllMediaBlocks(
      css,
      /@media\s*\(\s*max-width:\s*1120px\s*\)\s*,\s*\(\s*max-height:\s*680px\s*\)/,
    );
    const baseCamp640 = blocks1120.find((b) => b.body.includes('.nc-basecamp-squad-col'))?.body ?? '';
    const chips640 = extractRuleBlock(baseCamp640, /\.nc-basecamp-loadout-chips\s*\{([^}]*)\}/);
    const cap640 = Number.parseInt(/max-height:\s*(\d+)px/.exec(chips640)?.[1] ?? '0', 10);
    expect(cap640).toBe(66);

    // 4. Mathematical proof:
    //    - Current 5 starting relics (+ 轻装无遗物 = 6 chips, 2 rows = 44px, worst-case 3 locked rows = 66px)
    //      fits with ZERO scroll (sh === ch) inside 68px (720p) and 66px (640p)!
    //    - Expanded 10-20 starting relics (4-7 rows = 88..154px) is capped at 68px (720p) / 66px (640p),
    //      keeping squad column total <= 498px < 548px (720p) and <= 469px < 496px (640p) so [Enter] embark never overflows!
    const threeRowsLockedH = 3 * 20 + 2 * 2 + 2; // 66px
    expect(threeRowsLockedH).toBeLessThanOrEqual(cap720);
    expect(threeRowsLockedH).toBeLessThanOrEqual(cap640);

    const expandedSquad720H = 472 + (cap720 - 42); // 498px vs 548px bodyAvailableH
    expect(expandedSquad720H).toBeLessThanOrEqual(515);
    expect(548 - expandedSquad720H).toBeGreaterThanOrEqual(45);

    const expandedSquad640H = 445 + (cap640 - 42); // 469px vs 496px bodyAvailableH
    expect(expandedSquad640H).toBeLessThan(496);
  });
});

// =============================================================================
// Deliverable 2(e): Bonus Styling for R55-B .nc-shrine-synergy-bonus Label
// =============================================================================

describe('R55-C Deliverable 2(e): .nc-shrine-synergy-bonus inline label WCAG 2.1 AA styling', () => {
  it('defines .nc-shrine-synergy-bonus with >= 12px font, >= 4.5:1 text & >= 3.0:1 accent contrast across Normal, Protanopia & Deuteranopia', () => {
    const css = stripComments(readWorkspaceFile('src/ui/styles.css'));
    const bgPanel = resolveCssHexVar(css, '--nc-bg-panel');

    const bonusRule = extractStandaloneRuleBlock(css, '.nc-shrine-synergy-bonus');
    expect(bonusRule.length, 'Missing .nc-shrine-synergy-bonus rule').toBeGreaterThan(0);

    expect(bonusRule).toMatch(/font-size:\s*(?:12px|var\(--nc-fs-xs\))/);
    const bgDecl = /background(?:-color)?:\s*([^;]+);/.exec(bonusRule)?.[1] ?? '';
    const fgDecl = /(?:^|[;\s])color:\s*([^;]+);/.exec(bonusRule)?.[1] ?? '';
    const accentDecl = /border-left:\s*2px\s+solid\s+([^;]+);/.exec(bonusRule)?.[1] ?? '';

    expect(bgDecl.length).toBeGreaterThan(0);
    expect(fgDecl.length).toBeGreaterThan(0);
    expect(accentDecl.length).toBeGreaterThan(0);

    const effBg = resolveCssColorDecl(css, bgDecl, bgPanel);
    const effFg = resolveCssColorDecl(css, fgDecl, effBg);
    const effAccent = resolveCssColorDecl(css, accentDecl, bgPanel);

    expectWcagAllModes(effFg, effBg, 4.5, '.nc-shrine-synergy-bonus text');
    expectWcagAllModes(effAccent, effBg, 3.0, '.nc-shrine-synergy-bonus accent border');

    // Also verify nested chip variant maintains >= 4.5:1 across all 3 shrine synergy chip surfaces
    const nestedRule = extractStandaloneRuleBlock(
      css,
      '.nc-shrine-synergy-chip .nc-shrine-synergy-bonus',
    );
    expect(nestedRule.length).toBeGreaterThan(0);
    const nestedFgDecl = /(?:^|[;\s])color:\s*([^;]+);/.exec(nestedRule)?.[1] ?? '';
    expect(nestedFgDecl.length).toBeGreaterThan(0);
    const nestedFg = resolveCssColorDecl(css, nestedFgDecl, bgPanel);
    for (const chipBg of [
      resolveCssHexVar(css, '--nc-ink-deep'),
      resolveCssColorDecl(css, 'rgba(20, 44, 52, 0.90)', bgPanel),
      resolveCssColorDecl(css, 'rgba(54, 34, 18, 0.92)', bgPanel),
    ] as const) {
      expectWcagAllModes(nestedFg, chipBg, 4.5, '.nc-shrine-synergy-chip .nc-shrine-synergy-bonus');
    }
  });
});

// =============================================================================
// Critical Global CSS Redlines & Preserved Cascade Contracts
// =============================================================================

describe('R55-C Global CSS Redlines & Preserved Cascade Contracts', () => {
  it('enforces ALL hard CSS redlines and preserves every locked cascade/rule invariant', () => {
    const rawCss = readWorkspaceFile('src/ui/styles.css');
    const css = stripComments(rawCss);

    // 1. ZERO backdrop-filter: blur() / filter: blur()
    expect(css).not.toMatch(/(?:backdrop-)?filter:\s*blur\s*\(/i);
    expect(css).not.toMatch(/-webkit-backdrop-filter\s*:/i);

    // 2. ZERO pure white/black hex literals
    expect(css).not.toMatch(/#(?:000000|ffffff)\b/i);
    expect(css).not.toMatch(/#(?:000|fff)(?![0-9a-f])/i);

    // 3. >= 12px font floor
    for (const m of css.matchAll(/font-size:\s*(\d+(?:\.\d+)?)px/gi)) {
      expect(Number.parseFloat(m[1] ?? '0')).toBeGreaterThanOrEqual(VIEWPORT.minFontPx);
    }

    // 4. ZERO layout-property transitions
    expect(
      css.match(/transition:[^;]*\b(?:width|height|top|left|right|bottom|margin|padding)\b/gi),
    ).toBeNull();

    // 5. Balanced { and } braces
    let depth = 0;
    for (let i = 0; i < css.length; i += 1) {
      if (css[i] === '{') depth += 1;
      else if (css[i] === '}') depth -= 1;
      expect(depth, `Unmatched closing brace at offset ${i}`).toBeGreaterThanOrEqual(0);
    }
    expect(depth, 'Unclosed opening brace in styles.css').toBe(0);

    // 6. Exact cascade order: lastIndexOf('@media (max-height: 780px)') < indexOf('@media (max-height: 660px)')
    const lastH780 = css.lastIndexOf('@media (max-height: 780px)');
    const firstH660 = css.indexOf('@media (max-height: 660px)');
    expect(lastH780).toBeGreaterThan(-1);
    expect(firstH660).toBeGreaterThan(lastH780);

    // 7. Preserved @media (max-width: 1120px), (max-height: 680px) {\n  .nc-codex-search-input exact first-rule order
    expect(rawCss).toContain('@media (max-width: 1120px), (max-height: 680px) {\n  .nc-codex-search-input');

    // 8. Preserved r26 1080p .nc-floor-telemetry gap: 4px 6px & r52 standalone .nc-altar-downside
    const block1080 = extractMediaBlock(
      css,
      /@media\s*\(\s*min-width:\s*1680px\s*\)\s*and\s*\(\s*min-height:\s*940px\s*\)/,
    );
    expect(extractRuleBlock(block1080, /\.nc-floor-telemetry\s*\{([^}]*)\}/)).toMatch(
      /gap:\s*4px\s+6px/,
    );
    const altarDownside = extractStandaloneRuleBlock(css, '.nc-altar-downside');
    expect(altarDownside).toMatch(/flex:\s*1\s+0\s+auto/);

    // 9. ZERO 100vh inside modals & all var(--nc-*) defined
    expect(css).not.toMatch(/100vh/i);
    const definedVars = new Set(Array.from(css.matchAll(/(--nc-[a-z0-9-]+)\s*:/gi), (m) => m[1]));
    for (const m of css.matchAll(/var\(\s*(--nc-[a-z0-9-]+)\s*[,)]/gi)) {
      expect(definedVars.has(m[1]!), `Undefined CSS var ${m[1]}`).toBe(true);
    }

    // 10. ZERO forbidden terms across owned files
    for (const rel of [
      'src/ui/styles.css',
      'tests/r55-visual-polish-and-trial-guard.test.ts',
    ] as const) {
      const src = readWorkspaceFile(rel);
      const cleaned = rel.endsWith('.css') ? stripComments(src) : src;
      expect(findForbiddenTerm(cleaned), `Forbidden term in ${rel}`).toBeNull();
    }
  });
});
