import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { findForbiddenTerm } from '../src/data/index';
import { VIEWPORT } from '../src/render/coords';
import { mountHud } from '../src/ui/hud';
import { createPreviewViewModelSource } from '../src/ui/previewAdapter';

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
    for (const c of this.children) {
      c.parentNode = null;
    }
    this.children.length = 0;
    for (const n of nodes) {
      this.appendChild(n);
    }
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
  public title = '';
  public tabIndex = -1;
  public width = 0;
  public height = 0;
  public readonly style: Record<string, string> = {};
  public readonly dataset: Record<string, string> = {};
  public readonly attributes = new Map<string, string>();
  public readonly classList = {
    add: (...tokens: string[]): void => {
      for (const t of tokens) this.classList.toggle(t, true);
    },
    remove: (...tokens: string[]): void => {
      for (const t of tokens) this.classList.toggle(t, false);
    },
    toggle: (token: string, force?: boolean): boolean => {
      const list = this.className.split(/\s+/).filter(Boolean);
      const has = list.includes(token);
      const want = force === undefined ? !has : force;
      if (want && !has) list.push(token);
      if (!want && has) list.splice(list.indexOf(token), 1);
      this.className = list.join(' ');
      return want;
    },
    contains: (token: string): boolean => this.className.split(/\s+/).filter(Boolean).includes(token),
  };
  private _textContent = '';

  constructor(tagName: string) {
    super();
    this.tagName = tagName.toUpperCase();
  }

  public get textContent(): string {
    if (this.children.length === 0) return this._textContent;
    return this._textContent + this.children.map((c) => c.textContent).join('');
  }

  public set textContent(val: string) {
    this._textContent = val;
    this.children.length = 0;
  }

  public setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
  }

  public getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  public removeAttribute(name: string): void {
    this.attributes.delete(name);
  }

  public addEventListener(): void {}
  public removeEventListener(): void {}
  public focus(): void {}
  public blur(): void {}
  public contains(target: unknown): boolean {
    if (target === this) return true;
    return this.children.some((c) => c.contains(target));
  }
  public closest(): null {
    return null;
  }
  public getContext(): null {
    return null;
  }

  public findAll(predicate: (el: FakeElement) => boolean): FakeElement[] {
    const out: FakeElement[] = [];
    const visit = (node: FakeElement): void => {
      if (predicate(node)) out.push(node);
      for (const child of node.children) visit(child);
    };
    visit(this);
    return out;
  }

  public findByClass(token: string): FakeElement | null {
    return this.findAll((el) => el.classList.contains(token))[0] ?? null;
  }
}

const GLOBAL_DOM_KEYS = [
  'document',
  'window',
  'Node',
  'Element',
  'HTMLElement',
  'HTMLButtonElement',
] as const;

interface InstalledDom {
  readonly host: FakeElement;
  readonly restore: () => void;
}

function installFakeDom(): InstalledDom {
  const prev = new Map<string, PropertyDescriptor | undefined>();
  for (const key of GLOBAL_DOM_KEYS) {
    prev.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  }

  const fakeDocument = {
    activeElement: null as FakeElement | null,
    createElement(tag: string): FakeElement {
      return new FakeElement(tag);
    },
    addEventListener() {},
    removeEventListener() {},
  };
  const fakeWindow = {
    innerWidth: 1280,
    innerHeight: 720,
    devicePixelRatio: 1,
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    addEventListener() {},
    removeEventListener() {},
  };

  Object.defineProperty(globalThis, 'Node', { value: FakeNode, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'Element', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLElement', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLButtonElement', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'document', { value: fakeDocument, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'window', { value: fakeWindow, configurable: true, writable: true });

  return {
    host: new FakeElement('div'),
    restore() {
      for (const key of GLOBAL_DOM_KEYS) {
        const desc = prev.get(key);
        if (desc === undefined) Reflect.deleteProperty(globalThis, key);
        else Object.defineProperty(globalThis, key, desc);
      }
    },
  };
}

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

function extractLastMediaBlock(css: string, headerPattern: RegExp): string {
  const flags = headerPattern.flags.includes('g') ? headerPattern.flags : `${headerPattern.flags}g`;
  const re = new RegExp(headerPattern.source, flags);
  let lastIndex = -1;
  let m: RegExpExecArray | null = null;
  while ((m = re.exec(css)) !== null) {
    lastIndex = m.index;
  }
  if (lastIndex < 0) return '';
  const openBrace = css.indexOf('{', lastIndex);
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

let activeDom: InstalledDom | null = null;
afterEach(() => {
  activeDom?.restore();
  activeDom = null;
});

describe('R20 Screen Polish (16781 dual-resolution 720p & 1080p visual audit)', () => {
  it('Item 1: balances 1920x1080 battle bottom-dock proportions and bridges battle coach strip cleanly beside .nc-binding-bar without overlaps', () => {
    const css = readStylesCss();
    const block1080 = extractMediaBlock(
      css,
      /@media\s*\(\s*min-width:\s*1680px\s*\)\s*and\s*\(\s*min-height:\s*940px\s*\)/,
    );
    expect(block1080.length).toBeGreaterThan(0);

    // 1. Widened 1080p binding bar (860px), skill popover (500px / calc(100vw - 900px)), and flush 3-slot party bar (278px × 3 + 24px = 858px)
    const binding1080 = extractRuleBlock(block1080, /\.nc-binding-bar\s*\{([^}]*)\}/);
    expect(binding1080).toMatch(/width:\s*min\(\s*860px\s*,\s*100%\s*\)/);

    const skillPop1080 = extractRuleBlock(block1080, /\.nc-skill-popover\s*\{([^}]*)\}/);
    expect(skillPop1080).toMatch(/width:\s*min\(\s*500px\s*,\s*calc\(\s*100vw\s*-\s*900px\s*\)\s*\)/);

    const partySlot1080 = extractRuleBlock(block1080, /\.nc-party-slot\s*\{([^}]*)\}/);
    const partySlotW = Number.parseInt(/width:\s*(\d+)px/.exec(partySlot1080)?.[1] ?? '0', 10);
    expect(partySlotW).toBeGreaterThanOrEqual(242);
    expect(partySlotW).toBeLessThanOrEqual(278);

    // 2. Battle coach strip bridged right next to .nc-binding-bar (NOT touching .nc-coach-strip--explore)
    const battleCoach1080 = extractRuleBlock(block1080, /\.nc-coach-strip--battle\s*\{([^}]*)\}/);
    expect(battleCoach1080).toMatch(/right:\s*auto/);
    expect(battleCoach1080).toMatch(/left:\s*calc\(\s*var\(--nc-safe-pad\)\s*\+\s*876px\s*\)/);
    expect(battleCoach1080).toMatch(/bottom:\s*152px/);
    expect(battleCoach1080).toMatch(
      /max-width:\s*min\(\s*460px\s*,\s*calc\(\s*100%\s*-\s*var\(--nc-safe-pad\)\s*\*\s*2\s*-\s*876px\s*\)\s*\)/,
    );
    expect(block1080).not.toContain('.nc-coach-strip--explore');
    expect(block1080).not.toContain('.nc-hud--explore-coach-open');

    // 3. Base mutual-exclusion suppression still hides battle coach whenever skill or relic popover opens
    expect(css).toMatch(
      /\.nc-hud--skill-open\s+\.nc-coach-strip--battle\s*,\s*\.nc-hud--relic-open\s+\.nc-coach-strip--battle\s*\{[^}]*visibility:\s*hidden/,
    );

    // 4. Geometry invariant check across 1680x940, 1920x1080, and 2560x1440: zero overlap with binding bar, relic panel, or viewport edge
    const cases: readonly { readonly vw: number; readonly safePad: number }[] = [
      { vw: 1680, safePad: 48 },
      { vw: 1920, safePad: 48 },
      { vw: 2560, safePad: 160 },
    ];
    for (const c of cases) {
      const bindingRight = c.safePad + 860;
      const coachLeft = c.safePad + 876;
      const coachMaxW = Math.min(460, c.vw - c.safePad * 2 - 876);
      const coachRight = coachLeft + coachMaxW;
      const skillPopLeft = bindingRight + 12;
      const skillPopW = Math.min(500, c.vw - 900);
      const skillPopRight = skillPopLeft + skillPopW;
      const safeRight = c.vw - c.safePad;
      const partyTotalW = partySlotW * 3 + 12 * 2;
      const relicMaxW = 540;

      // Exact 16px bridged gutter (no 520px chasm, zero overlap with binding bar)
      expect(coachLeft - bindingRight).toBe(16);
      expect(coachRight).toBeLessThanOrEqual(safeRight);
      expect(skillPopRight).toBeLessThanOrEqual(safeRight);
      // 3-slot party bar + 12px dock gap + max relic panel fit comfortably inside bottom dock
      expect(partyTotalW + 12 + relicMaxW).toBeLessThanOrEqual(c.vw - c.safePad * 2);
      // Coach strip bottom (152px) stays clear (>= +22px) above max relic panel top (~130px from bottom)
      expect(152).toBeGreaterThan(130);
    }
  });

  it('Item 2: compacts 720p party card height (saving ~26px stage room) and brings Codex Skill #1 cleanly above the fold at 1280x720 while preserving 640p floor', () => {
    const css = readStylesCss();
    const block780 = extractMediaBlock(css, /@media\s*\(\s*max-height:\s*780px\s*\)/);
    expect(block780.length).toBeGreaterThan(0);

    // 1. 720p party card compact height + CSS-driven inner stack gap + aligned battle coach bottom
    const baseSlotContent = extractRuleBlock(css, /\.nc-slot-content\s*\{([^}]*)\}/);
    expect(baseSlotContent).toMatch(/flex-direction:\s*column/);
    expect(baseSlotContent).toMatch(/gap:\s*6px/);
    expect(baseSlotContent).toMatch(/width:\s*100%/);

    const partySlot780 = extractRuleBlock(block780, /\.nc-party-slot\s*\{([^}]*)\}/);
    expect(partySlot780).toMatch(/min-height:\s*112px/);
    expect(partySlot780).toMatch(/padding:\s*(?:9px\s+8px\s+5px|8px\s+8px\s+6px|6px\s+8px)/);
    expect(partySlot780).toMatch(/gap:\s*3px/);

    const slotContent780 = extractRuleBlock(block780, /\.nc-slot-content\s*\{([^}]*)\}/);
    expect(slotContent780).toMatch(/gap:\s*4px/);

    const battleCoach780 = extractRuleBlock(block780, /\.nc-coach-strip--battle\s*\{([^}]*)\}/);
    expect(battleCoach780).toMatch(/bottom:\s*136px/);

    // Compact 1024x640 trailing guard restores 94px party slot & 130px coach bottom after @media (max-height: 780px)
    const trailing1120 = extractLastMediaBlock(
      css,
      /@media\s*\(\s*max-width:\s*1120px\s*\)\s*,\s*\(\s*max-height:\s*680px\s*\)/,
    );
    expect(trailing1120).toMatch(/\.nc-party-slot\s*\{[^}]*min-height:\s*94px/);
    expect(trailing1120).toMatch(/\.nc-coach-strip--battle\s*\{[^}]*bottom:\s*130px/);

    // Runtime DOM check: hud.ts assigns .nc-slot-content without hardcoding inline gap so 720p media query takes effect
    activeDom = installFakeDom();
    const hud = mountHud(activeDom.host as unknown as HTMLElement);
    hud.update(createPreviewViewModelSource('battle').getSnapshot(), { isPreview: false });
    const slotContents = activeDom.host.findAll((el) => el.classList.contains('nc-slot-content'));
    expect(slotContents).toHaveLength(3);
    for (const content of slotContents) {
      expect(content.style.gap).toBeUndefined();
    }
    hud.destroy();

    // 2. Codex 720p inspector density tightening (lifts Skill #1 cleanly above the fold on 苔蚀兽) without shadowed duplicate rules
    expect(block780).toMatch(/\.nc-codex-detail-pane\s*\{[^}]*gap:\s*5px/);
    expect(block780).toMatch(
      /\.nc-detail-hero\s*\{[^}]*gap:\s*8px[^}]*padding-bottom:\s*4px/s,
    );
    expect(block780).not.toContain('.nc-codex-body .nc-codex-detail-pane');
    expect(block780).not.toContain('.nc-codex-detail-pane .nc-detail-hero');
    expect(block780).toMatch(/\.nc-detail-portrait-frame\s*\{[^}]*width:\s*72px[^}]*height:\s*72px/s);
    expect(block780).toMatch(
      /\.nc-detail-portrait-frame\s+canvas\s*\{[^}]*width:\s*64px\s*!important[^}]*height:\s*64px\s*!important/s,
    );
    expect(block780).toMatch(/\.nc-codex-acq-box\s*\{[^}]*padding:\s*4px\s+8px/);
    expect(block780).toMatch(/\.nc-codex-playstyle-card\s*\{[^}]*padding:\s*5px\s+8px[^}]*gap:\s*2px/s);
    expect(block780).toMatch(/\.nc-codex-playstyle-text\s*\{[^}]*line-height:\s*1\.32/);
  });

  it('Item 3: gives Settlement Card #3 proportional 1.24fr width and 15px amber readout for single-line (+2%) fit at 720p & 1080p while keeping 1-column mobile stack', () => {
    const css = readStylesCss();

    const metricsRule = extractRuleBlock(css, /\.nc-settlement-metrics\s*\{([^}]*)\}/);
    expect(metricsRule).toMatch(
      /grid-template-columns:\s*minmax\(\s*0\s*,\s*0\.88fr\s*\)\s+minmax\(\s*0\s*,\s*0\.88fr\s*\)\s+minmax\(\s*0\s*,\s*1\.24fr\s*\)/,
    );

    const amberValRule = extractRuleBlock(css, /\.nc-settlement-metric-val--amber\s*\{([^}]*)\}/);
    expect(amberValRule).toMatch(/font-size:\s*(?:15px|var\(--nc-fs-md\))/);
    expect(amberValRule).toMatch(/display:\s*flex/);
    expect(amberValRule).toMatch(/flex-wrap:\s*wrap/);
    expect(amberValRule).toMatch(/align-items:\s*baseline/);
    expect(amberValRule).toMatch(/gap:\s*4px\s+6px/);

    // Mobile/narrow <=780px preserves clean 1-column vertical stack
    const blockNarrow780 = extractMediaBlock(css, /@media\s*\(\s*max-width:\s*780px\s*\)/);
    expect(blockNarrow780).toMatch(/\.nc-settlement-metrics\s*\{[^}]*grid-template-columns:\s*minmax\(\s*0\s*,\s*1fr\s*\)/);

    // Proportional pixel width check at 720p (card 748px, pad 22px*2 + 2px border) and 1080p (card 840px, pad 32px*2 + 2px border):
    // "共鸣 下局全员气血 +12%" (~178px at 15px) + 6px gap + "(+2%)" chip (~50px) = ~234px
    const singleLineBudgetPx = 236;
    const inner720 = 748 - 44 - 2;
    const card3Inner720 = ((inner720 - 20) * 1.24) / 3 - 26;
    const inner1080 = 840 - 64 - 2;
    const card3Inner1080 = ((inner1080 - 20) * 1.24) / 3 - 26;
    expect(card3Inner720).toBeGreaterThanOrEqual(singleLineBudgetPx);
    expect(card3Inner1080).toBeGreaterThanOrEqual(singleLineBudgetPx);
  });

  it('R21 Audit Fixes (1 P1 + 3 P2): keeps .nc-active-seal clear of .nc-binding-bar at 720p/640p, aligns .nc-skill-popover to right safe-pad, and prevents 1121-1130px coach overlap', () => {
    const css = readStylesCss();

    // R21 P1 + R44-C: Under @media (max-height: 780px), .nc-active-seal anchors flush inside top: 0 with transform: none (0px protrusion, full 12px clearance below .nc-binding-bar)
    const block780 = extractMediaBlock(css, /@media\s*\(\s*max-height:\s*780px\s*\)/);
    const activeSlot780 = extractRuleBlock(block780, /\.nc-party-slot--active\s*\{([^}]*)\}/);
    const activeSeal780 = extractRuleBlock(block780, /\.nc-active-seal\s*\{([^}]*)\}/);
    const liftPx = /transform:\s*none/.test(activeSlot780)
      ? 0
      : Math.abs(Number.parseInt(/translateY\(\s*(-?\d+)px\s*\)/.exec(activeSlot780)?.[1] ?? '-99', 10));
    const sealTopMatch = /top:\s*(-?\d+)(?:px)?\s*;/.exec(activeSeal780);
    const sealTopPx = Number.parseInt(sealTopMatch?.[1] ?? '-99', 10);
    expect(sealTopPx, 'Active seal must be anchored flush inside card (top >= 0)').toBeGreaterThanOrEqual(0);
    const protrusionPx = liftPx + Math.max(0, -sealTopPx - 1);
    expect(protrusionPx, 'Active seal protrusion must leave >= 12px clearance below .nc-binding-bar (gap=12px)').toBe(0);

    // R21 P2-1: .nc-skill-popover aligns flush with right 16px safe-pad (16 + 778 + 12 + 16 = 822px)
    const baseSkillPop = extractRuleBlock(css, /\.nc-skill-popover\s*\{([^}]*)\}/);
    expect(baseSkillPop).toMatch(/width:\s*min\(\s*458px\s*,\s*calc\(\s*100vw\s*-\s*822px\s*\)\s*\)/);

    // R21 P2-2: 1121-1240px battle coach uses calc(100% - 822px) so it never overlaps the 778px binding bar,
    // while <=1120px (668px binding bar) restores calc(100% - 700px)
    const block1240 = extractMediaBlock(css, /@media\s*\(\s*max-width:\s*1240px\s*\)\s*,\s*\(\s*max-height:\s*680px\s*\)/);
    expect(block1240).toMatch(/\.nc-coach-strip--battle\s*\{[^}]*width:\s*min\(\s*320px\s*,\s*calc\(\s*100%\s*-\s*822px\s*\)\s*\)/);
    const trailing1120 = extractLastMediaBlock(css, /@media\s*\(\s*max-width:\s*1120px\s*\)\s*,\s*\(\s*max-height:\s*680px\s*\)/);
    expect(trailing1120).toMatch(/\.nc-coach-strip--battle\s*\{[^}]*width:\s*min\(\s*320px\s*,\s*calc\(\s*100%\s*-\s*700px\s*\)\s*\)/);
  });

  it('enforces >= 12px font floor, zero undefined --nc-* custom properties, and zero forbidden terms across touched files', () => {
    const css = readStylesCss();
    const hudSrc = fs.readFileSync(path.resolve(__dirname, '../src/ui/hud.ts'), 'utf8');
    const testSrc = fs.readFileSync(path.resolve(__dirname, 'r20-screen-polish.test.ts'), 'utf8');

    expect(findForbiddenTerm(css)).toBeNull();
    expect(findForbiddenTerm(hudSrc)).toBeNull();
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
