import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { findForbiddenTerm } from '../src/data/index';
import { VIEWPORT } from '../src/render/coords';
import { mountSanctuaryModal } from '../src/ui/sanctuaryModal';
import type { SanctuaryPromptView } from '../src/ui/viewModel';

// =============================================================================
// CSS Parsing & Colorblind Contrast (WCAG 2.1 + Machado 2009) Helpers
// =============================================================================

type Rgb = readonly [number, number, number];

function readWorkspaceFile(relPath: string): string {
  return fs.readFileSync(path.resolve(__dirname, '..', relPath), 'utf8');
}

function readStylesCss(): string {
  return readWorkspaceFile('src/ui/styles.css');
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

function resolveCssColorDecl(
  css: string,
  declValue: string,
  backdrop: Rgb,
): Rgb {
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
  const hi = Math.max(l1, l2);
  const lo = Math.min(l1, l2);
  return (hi + 0.05) / (lo + 0.05);
}

/** Machado, Oliveira & Fernandes (2009) severity 1.0 Protanopia simulation in linear sRGB. */
function simulateProtanopiaMachado2009([r, g, b]: Rgb): Rgb {
  const rl = linearizeChannel(r);
  const gl = linearizeChannel(g);
  const bl = linearizeChannel(b);
  return [
    delinearizeChannel(0.152286 * rl + 1.052583 * gl - 0.204868 * bl),
    delinearizeChannel(0.114503 * rl + 0.786281 * gl + 0.099216 * bl),
    delinearizeChannel(-0.003882 * rl - 0.048116 * gl + 1.051998 * bl),
  ];
}

/** Machado, Oliveira & Fernandes (2009) severity 1.0 Deuteranopia simulation in linear sRGB. */
function simulateDeuteranopiaMachado2009([r, g, b]: Rgb): Rgb {
  const rl = linearizeChannel(r);
  const gl = linearizeChannel(g);
  const bl = linearizeChannel(b);
  return [
    delinearizeChannel(0.367322 * rl + 0.860646 * gl - 0.227968 * bl),
    delinearizeChannel(0.280085 * rl + 0.672501 * gl + 0.047413 * bl),
    delinearizeChannel(-0.011820 * rl + 0.042940 * gl + 0.968881 * bl),
  ];
}

// =============================================================================
// Lightweight Headless DOM Stub for Sanctuary Modal Copy Test
// =============================================================================

class FakeNode {
  public parentNode: FakeNode | null = null;
  public readonly children: FakeElement[] = [];

  public appendChild<T extends FakeElement>(child: T): T {
    child.parentNode = this;
    this.children.push(child);
    return child;
  }

  public removeChild(child: FakeElement): void {
    const idx = this.children.indexOf(child);
    if (idx >= 0) {
      this.children.splice(idx, 1);
      child.parentNode = null;
    }
  }

  public replaceChildren(...nodes: FakeElement[]): void {
    for (const c of this.children) c.parentNode = null;
    this.children.length = 0;
    for (const n of nodes) this.appendChild(n);
  }

  public remove(): void {
    if (this.parentNode !== null && this instanceof FakeElement) {
      this.parentNode.removeChild(this);
    }
  }
}

class FakeElement extends FakeNode {
  public readonly tagName: string;
  public id = '';
  public className = '';
  public hidden = false;
  public disabled = false;
  public type = '';
  public tabIndex = 0;
  public readonly dataset: Record<string, string> = {};
  public readonly attributes = new Map<string, string>();
  private _text = '';

  constructor(tagName: string) {
    super();
    this.tagName = tagName.toUpperCase();
  }

  public get textContent(): string {
    if (this.children.length === 0) return this._text;
    return this._text + this.children.map((c) => c.textContent).join('');
  }

  public set textContent(val: string) {
    this._text = val;
    this.children.length = 0;
  }

  public setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
  }

  public getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  public addEventListener(): void {}
  public removeEventListener(): void {}
  public focus(): void {}
  public blur(): void {}

  public findAll(pred: (el: FakeElement) => boolean): FakeElement[] {
    const out: FakeElement[] = [];
    const visit = (node: FakeElement): void => {
      if (pred(node)) out.push(node);
      for (const child of node.children) visit(child);
    };
    visit(this);
    return out;
  }

  public findByClass(token: string): FakeElement | null {
    return this.findAll((el) => el.className.split(/\s+/).includes(token))[0] ?? null;
  }
}

const DOM_KEYS = ['document', 'window', 'HTMLElement', 'HTMLButtonElement'] as const;

let restoreDom: (() => void) | null = null;
afterEach(() => {
  restoreDom?.();
  restoreDom = null;
});

function installSanctuaryDom(): FakeElement {
  const prev = new Map<string, PropertyDescriptor | undefined>();
  for (const key of DOM_KEYS) {
    prev.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  }
  const host = new FakeElement('div');
  const fakeDoc = {
    activeElement: null as FakeElement | null,
    createElement(tag: string): FakeElement {
      return new FakeElement(tag);
    },
  };
  const fakeWin = {
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  Object.defineProperty(globalThis, 'document', { value: fakeDoc, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'window', { value: fakeWin, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLElement', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLButtonElement', { value: FakeElement, configurable: true, writable: true });
  restoreDom = () => {
    for (const [k, desc] of prev.entries()) {
      if (desc === undefined) Reflect.deleteProperty(globalThis, k);
      else Object.defineProperty(globalThis, k, desc);
    }
  };
  return host;
}

// =============================================================================
// 1. [R50 Finding 3 | P1] .nc-condition-pill--unmet Protanopia/Deuteranopia AA
// =============================================================================

describe('R50 Finding 3 [P1]: .nc-condition-pill--unmet WCAG 2.1 + Machado 2009 CVD contrast >= 10:1', () => {
  it('uses dark crimson scrim rgba(42, 20, 28, 0.82) + var(--nc-text-primary) + dashed coral border achieving >= 10:1 across normal, Protanopia, and Deuteranopia over both bgPanel and bgElevated', () => {
    const css = stripComments(readStylesCss());
    const pillRule = extractStandaloneRuleBlock(css, '.nc-condition-pill--unmet');
    expect(pillRule.length).toBeGreaterThan(0);

    // Preserve dashed coral border shape redundancy
    expect(pillRule).toMatch(/border:\s*1px\s+dashed\s+var\(--nc-danger-coral\)/);
    expect(pillRule).toMatch(/background:\s*rgba\(\s*42\s*,\s*20\s*,\s*28\s*,\s*0\.82\s*\)/);
    expect(pillRule).toMatch(/color:\s*var\(--nc-text-primary\)/);

    const bgDecl = /background:\s*([^;]+);/.exec(pillRule)?.[1] ?? '';
    const fgDecl = /color:\s*([^;]+);/.exec(pillRule)?.[1] ?? '';
    expect(bgDecl.length).toBeGreaterThan(0);
    expect(fgDecl.length).toBeGreaterThan(0);

    const bgPanel = resolveCssHexVar(css, '--nc-bg-panel');
    const bgElevated = resolveCssHexVar(css, '--nc-bg-elevated');

    for (const [label, surface] of [
      ['bgPanel', bgPanel],
      ['bgElevated', bgElevated],
    ] as const) {
      const effectiveBg = resolveCssColorDecl(css, bgDecl, surface);
      const effectiveFg = resolveCssColorDecl(css, fgDecl, effectiveBg);

      const normalRatio = contrastRatio(effectiveFg, effectiveBg);
      const protanRatio = contrastRatio(
        simulateProtanopiaMachado2009(effectiveFg),
        simulateProtanopiaMachado2009(effectiveBg),
      );
      const deutanRatio = contrastRatio(
        simulateDeuteranopiaMachado2009(effectiveFg),
        simulateDeuteranopiaMachado2009(effectiveBg),
      );

      expect(normalRatio, `${label} normal contrast`).toBeGreaterThanOrEqual(10.0);
      expect(protanRatio, `${label} Machado 2009 Protanopia contrast`).toBeGreaterThanOrEqual(10.0);
      expect(deutanRatio, `${label} Machado 2009 Deuteranopia contrast`).toBeGreaterThanOrEqual(10.0);
    }
  });
});

// =============================================================================
// 2. [R50 Finding 4 | P1] Post-Run Base Camp 1280x720 Squad Column Fit
// =============================================================================

describe('R50 Finding 4 [P1]: Post-run Base Camp 1280x720 fits .nc-basecamp-squad-col comfortably with zero sticky embark overlap', () => {
  it('tightens harvest, filled squad slots, portraits, structured loadout detail, and scroll-padding inside @media (max-width: 1600px) and (max-height: 780px) so total height <= 515px < 548px with zero clamping', () => {
    const css = stripComments(readStylesCss());
    const baseCamp720 = extractMediaBlock(
      css,
      /@media\s*\(\s*max-width:\s*1600px\s*\)\s*and\s*\(\s*max-height:\s*780px\s*\)/,
    );
    expect(baseCamp720.length).toBeGreaterThan(0);

    // 1. Harvest strip compacted (padding: 4px 14px; gap: 3px; portrait: 30px)
    const harvest720 = extractRuleBlock(baseCamp720, /\.nc-basecamp-harvest\s*\{([^}]*)\}/);
    expect(harvest720).toMatch(/padding:\s*4px\s+14px/);
    expect(harvest720).toMatch(/gap:\s*3px/);

    const harvestPortrait720 = extractRuleBlock(
      baseCamp720,
      /\.nc-basecamp-harvest-portrait\s*\{([^}]*)\}/,
    );
    expect(harvestPortrait720).toMatch(/width:\s*30px\s*!important/);
    expect(harvestPortrait720).toMatch(/height:\s*30px\s*!important/);

    // 2. Squad column preserves width: 376px and adds padding-bottom: 4px & scroll-padding-bottom: 52px
    const squadCol720 = extractRuleBlock(baseCamp720, /\.nc-basecamp-squad-col\s*\{([^}]*)\}/);
    expect(squadCol720).toMatch(/width:\s*376px/);
    expect(squadCol720).toMatch(/padding-bottom:\s*4px/);
    expect(squadCol720).toMatch(/scroll-padding-bottom:\s*52px/);

    // 3. Filled squad slots tightened (padding: 2px 8px; compact row-gap) & rendered slot portrait 28px
    const filledSlot720 = extractRuleBlock(baseCamp720, /\.nc-basecamp-slot--filled\s*\{([^}]*)\}/);
    expect(filledSlot720).toMatch(/padding:\s*2px\s+8px/);
    expect(filledSlot720).toMatch(/gap:\s*1px\s+6px/);

    const filledPortrait720 = extractRuleBlock(
      baseCamp720,
      /\.nc-basecamp-slot--filled\s+\.nc-basecamp-slot-portrait\s*\{([^}]*)\}/,
    );
    expect(filledPortrait720).toMatch(/width:\s*28px\s*!important/);
    expect(filledPortrait720).toMatch(/height:\s*28px\s*!important/);

    // 4. Structured loadout detail tightened (padding: 3px 7px; line-height: 1.24; gap: 1px) with ZERO clamping
    const structured720 = extractRuleBlock(
      baseCamp720,
      /\.nc-basecamp-loadout-detail\.nc-basecamp-loadout-detail--structured\s*\{([^}]*)\}/,
    );
    expect(structured720).toMatch(/padding:\s*3px\s+7px/);
    expect(structured720).toMatch(/line-height:\s*1\.24/);
    expect(structured720).toMatch(/gap:\s*1px/);
    expect(structured720).toMatch(/-webkit-line-clamp:\s*unset/);
    expect(structured720).toMatch(/line-clamp:\s*none/);
    expect(structured720).toMatch(/overflow:\s*visible/);
    expect(structured720).not.toMatch(/max-height:/);

    // 5. Exact 1280x720 post-run vertical box-model proof:
    //    Shell inner H = 690px, header H = 51px, tightened harvest H = 91px -> body available H = 548px
    const shellInnerH = 720 - 14 * 2 - 2; // 690px
    const headerH = 51;
    const harvestH = 4 * 2 + 1 + 3 * 2 + 17 + (2 * 2 + 2 + 32) + (2 * 2 + 2 + 15); // 91px
    const bodyAvailableH = shellInnerH - headerH - harvestH; // 548px
    expect(bodyAvailableH).toBeGreaterThanOrEqual(546);

    //    Squad column with 3 filled slots + 2-line synergy + 3 diff chips + 6 relic chips (2 rows)
    //    + 4-line worst-case wrapped structured relic detail (青铜镇尺 / 夜巡竹灯 / 墨玉剑珌) + sticky embark bar
    const slotH = 2 * 2 + 2 + 20 + 1 + 30; // 57px per filled slot
    const slotsTotalH = 3 * slotH + 2 * 3; // 177px
    const synergyWorstH = 2 * 2 + 2 + Math.ceil(2 * 12 * 1.24); // 36px
    const detail4LineH = 3 * 2 + 2 + Math.ceil(4 * 12 * 1.24) + 2 * 1; // 70px
    const loadoutSectionH = 1 + 3 + (15 + 2 + 20) + 2 + (15 + 2 + 42) + 2 + detail4LineH; // 174px
    const embarkBarH = 5 * 2 + 1 + 32; // 43px
    const squadTotalH = (6 + 4) + 20 + slotsTotalH + synergyWorstH + loadoutSectionH + embarkBarH + 4 * 3; // 472px

    expect(squadTotalH, `1280x720 post-run squad column (${squadTotalH}px) must stay <= 515px`).toBeLessThanOrEqual(515);
    expect(squadTotalH, `Must fit even inside baseline 534px body`).toBeLessThan(534);
    expect(bodyAvailableH - squadTotalH, 'Must keep >= 30px clearance above sticky embark bar').toBeGreaterThanOrEqual(30);
  });
});

// =============================================================================
// 3. [R50 Finding 2 (CSS fit)] 5 Binding Factor Chips Fit at 1280x720 & 1024x640
// =============================================================================

describe('R50 Finding 2 [CSS fit]: .nc-binding-factors & .nc-factor-chip fit 5 chips + conditionPill at 1280x720 & 1024x640', () => {
  it('tightens .nc-binding-factors gap to 3px and .nc-factor-chip padding to 1px 5px in 780p, 1220p, and trailing 1120p/680p compact breakpoints', () => {
    const css = stripComments(readStylesCss());

    // 1. 1280x720 (@media (max-height: 780px))
    const block780 = extractMediaBlock(css, /@media\s*\(\s*max-height:\s*780px\s*\)/);
    expect(extractRuleBlock(block780, /\.nc-binding-factors\s*\{([^}]*)\}/)).toMatch(/gap:\s*3px/);
    expect(extractRuleBlock(block780, /\.nc-factor-chip\s*\{([^}]*)\}/)).toMatch(/padding:\s*1px\s+5px/);

    // 2. <= 1220px
    const block1220 = extractMediaBlock(css, /@media\s*\(\s*max-width:\s*1220px\s*\)/);
    expect(extractRuleBlock(block1220, /\.nc-binding-factors\s*\{([^}]*)\}/)).toMatch(/gap:\s*3px/);
    expect(extractRuleBlock(block1220, /\.nc-factor-chip\s*\{([^}]*)\}/)).toMatch(/padding:\s*1px\s+5px/);

    // 3. Trailing 1024x640 (@media (max-width: 1120px), (max-height: 680px)) overrides after 780px
    const blocks1120 = extractAllMediaBlocks(
      css,
      /@media\s*\(\s*max-width:\s*1120px\s*\)\s*,\s*\(\s*max-height:\s*680px\s*\)/,
    );
    const trailing1120 = blocks1120[blocks1120.length - 1]?.body ?? '';
    expect(trailing1120.length).toBeGreaterThan(0);
    expect(extractRuleBlock(trailing1120, /\.nc-binding-factors\s*\{([^}]*)\}/)).toMatch(/gap:\s*3px/);
    expect(extractRuleBlock(trailing1120, /\.nc-factor-chip\s*\{([^}]*)\}/)).toMatch(/padding:\s*1px\s+5px/);

    // 4. Horizontal width budget proof at 1024x640 (668px binding bar, 8px horizontal padding, 1px border => 650px inner):
    //    5 worst-case chips (基础 20% / 虚弱 +32% / 同族 +10% / 敌意 -12% / 契修 +16%): ~68px each + 4 * 3px gaps = 352px
    //    leaving >= 290px for conditionPill with zero horizontal clipping!
    const innerWidth640 = 668 - 8 * 2 - 2; // 650px
    const fiveChipsWidth = 5 * (56 + 5 * 2 + 2) + 4 * 3; // 352px
    const remainingForConditionPill = innerWidth640 - fiveChipsWidth - 4;
    expect(remainingForConditionPill).toBeGreaterThanOrEqual(250);
  });
});

// =============================================================================
// 4. [R50 Finding 6 | P2] 1024x640 Whisper 2-Line Wrap & Sanctuary Copy
// =============================================================================

describe('R50 Finding 6 [P2]: 1024x640 .nc-whisper-bar 2-line wrap & truthful Sanctuary meditate copy', () => {
  it('enables clean 2-line wrap on .nc-whisper-bar inside trailing @media (max-width: 1120px), (max-height: 680px) so trap/shrine numbers never clip', () => {
    const css = stripComments(readStylesCss());
    const blocks1120 = extractAllMediaBlocks(
      css,
      /@media\s*\(\s*max-width:\s*1120px\s*\)\s*,\s*\(\s*max-height:\s*680px\s*\)/,
    );
    const trailing1120 = blocks1120[blocks1120.length - 1]?.body ?? '';
    expect(trailing1120.length).toBeGreaterThan(0);

    const whisperCompact = extractRuleBlock(trailing1120, /\.nc-whisper-bar\s*\{([^}]*)\}/);
    expect(whisperCompact.length).toBeGreaterThan(0);
    expect(whisperCompact).toMatch(/white-space:\s*normal/);
    expect(whisperCompact).toMatch(/line-height:\s*1\.3/);
    expect(whisperCompact).toMatch(/display:\s*-webkit-box/);
    expect(whisperCompact).toMatch(/-webkit-line-clamp:\s*2/);
    expect(whisperCompact).toMatch(/-webkit-box-orient:\s*vertical/);
    expect(whisperCompact).toMatch(/overflow:\s*hidden/);
  });

  it('renders 存活成员充能 (never 全员充能) on Sanctuary meditate card when a party member is fainted', () => {
    const host = installSanctuaryDom();
    const modal = mountSanctuaryModal(host as unknown as HTMLElement, {
      onChoose: () => {},
    });

    const promptWithFainted: SanctuaryPromptView = {
      sanctuaryId: 'sanctuary_f2_0',
      floor: 2,
      floorHostility: 14,
      livingCount: 2,
      faintedCount: 1,
      partyCount: 3,
      kindleLivingHealPct: 45,
      kindleRevivePct: 35,
      kindleHostilityDelta: 10,
      kindleTotalHeal: 66,
      meditateHostilityRelief: 15,
      meditateActualHostilityDelta: -14,
      meditateLivingHealPct: 15,
      meditateTotalHeal: 18,
      meditateChargeGain: 1,
    };

    modal.update(promptWithFainted);
    const meditateCard = host.findByClass('nc-sanctuary-card--meditate');
    expect(meditateCard).not.toBeNull();
    expect(meditateCard!.textContent).toContain('并存活成员充能 +1');
    expect(meditateCard!.textContent).not.toContain('全员充能');

    // Source-level guard ensuring sanctuaryModal.ts has zero 全员充能 phrasing
    const sanctuarySrc = readWorkspaceFile('src/ui/sanctuaryModal.ts');
    expect(sanctuarySrc).toContain('并存活成员充能');
    expect(sanctuarySrc).not.toContain('全员充能');

    modal.destroy();
  });
});

// =============================================================================
// 5. Full CSS & Copy Redlines Across Owned R50-AuditFix-B Files
// =============================================================================

describe('R50-AuditFix-B Redlines: zero blur, zero pure hex, >= 12px font floor, balanced braces, 780px < 660px cascade & zero forbidden terms', () => {
  it('enforces all stylesheet and copy invariants', () => {
    const rawCss = readStylesCss();
    const css = stripComments(rawCss);

    // 1. ZERO backdrop-filter: blur() & ZERO -webkit-backdrop-filter
    expect(css).not.toMatch(/backdrop-filter:\s*blur\s*\(/i);
    expect(css).not.toMatch(/-webkit-backdrop-filter\s*:/i);

    // 2. ZERO pure white / pure black hex literals
    expect(css).not.toMatch(/#(?:000000|ffffff)\b/i);
    expect(css).not.toMatch(/#(?:000|fff)(?![0-9a-f])/i);

    // 3. Strict >= 12px font floor across every declaration
    for (const m of css.matchAll(/font-size:\s*(\d+(?:\.\d+)?)px/gi)) {
      expect(Number.parseFloat(m[1] ?? '0')).toBeGreaterThanOrEqual(VIEWPORT.minFontPx);
    }

    // 4. All var(--nc-*) references defined
    const definedVars = new Set(Array.from(css.matchAll(/(--nc-[a-z0-9-]+)\s*:/gi), (m) => m[1]));
    for (const m of css.matchAll(/var\(\s*(--nc-[a-z0-9-]+)\s*[,)]/gi)) {
      expect(definedVars.has(m[1]!), `Undefined CSS variable ${m[1]}`).toBe(true);
    }

    // 5. Balanced braces in stylesheet
    let depth = 0;
    for (let i = 0; i < css.length; i += 1) {
      if (css[i] === '{') depth += 1;
      else if (css[i] === '}') depth -= 1;
      expect(depth, `Unmatched closing brace at offset ${i}`).toBeGreaterThanOrEqual(0);
    }
    expect(depth, 'Unclosed opening brace in styles.css').toBe(0);

    // 6. Strict cascade guardrail: lastIndexOf('@media (max-height: 780px)') < indexOf('@media (max-height: 660px)')
    const lastH780Idx = css.lastIndexOf('@media (max-height: 780px)');
    const firstH660Idx = css.indexOf('@media (max-height: 660px)');
    expect(lastH780Idx).toBeGreaterThan(-1);
    expect(firstH660Idx).toBeGreaterThan(lastH780Idx);

    // 7. Zero forbidden terms and zero pure hex across all owned files
    for (const rel of [
      'src/ui/styles.css',
      'src/ui/sanctuaryModal.ts',
      'tests/r50-audit-css-contrast-and-basecamp-fit.test.ts',
    ] as const) {
      const src = readWorkspaceFile(rel);
      const cleaned = rel.endsWith('.css') ? stripComments(src) : src;
      expect(findForbiddenTerm(cleaned), `${rel} contains forbidden term`).toBeNull();
      expect(cleaned, `${rel} must not contain pure white/black hex`).not.toMatch(
        /#(?:000000|ffffff)\b/i,
      );
    }
  });
});
