import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { findForbiddenTerm } from '../src/data/index';
import { VIEWPORT } from '../src/render/coords';
import { createPreviewViewModelSource } from '../src/ui/previewAdapter';
import { mountSettlementOverlay } from '../src/ui/settlementOverlay';
import type { SettlementView } from '../src/ui/viewModel';

interface ListenerEntry {
  readonly type: string;
  readonly listener: (event: unknown) => void;
  readonly capture: boolean;
}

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
    for (const child of this.children) {
      child.parentNode = null;
    }
    this.children.length = 0;
    for (const node of nodes) {
      this.appendChild(node);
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
  public tabIndex = -1;
  public width = 0;
  public height = 0;
  public readonly style: Record<string, string> = {};
  public readonly dataset: Record<string, string> = {};
  public readonly attributes = new Map<string, string>();
  public readonly listeners: ListenerEntry[] = [];
  private _textContent = '';

  constructor(tagName: string) {
    super();
    this.tagName = tagName.toUpperCase();
  }

  public get ownTextContent(): string {
    return this._textContent;
  }

  public get textContent(): string {
    if (this.children.length === 0) {
      return this._textContent;
    }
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

  public addEventListener(
    type: string,
    listener: (event: unknown) => void,
    capture = false,
  ): void {
    this.listeners.push({ type, listener, capture: Boolean(capture) });
  }

  public removeEventListener(
    type: string,
    listener: (event: unknown) => void,
    capture = false,
  ): void {
    const idx = this.listeners.findIndex(
      (e) => e.type === type && e.listener === listener && e.capture === Boolean(capture),
    );
    if (idx >= 0) {
      this.listeners.splice(idx, 1);
    }
  }

  public focus(): void {}
  public blur(): void {}
  public getContext(): null {
    return null;
  }
  public closest(): null {
    return null;
  }
  public querySelectorAll(): FakeElement[] {
    return [];
  }

  public findAll(predicate: (el: FakeElement) => boolean): FakeElement[] {
    const out: FakeElement[] = [];
    const visit = (node: FakeElement): void => {
      if (predicate(node)) {
        out.push(node);
      }
      for (const child of node.children) {
        visit(child);
      }
    };
    visit(this);
    return out;
  }

  public findByClass(token: string): FakeElement | null {
    return this.findAll((el) => el.className.split(/\s+/).includes(token))[0] ?? null;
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
  readonly windowListeners: ListenerEntry[];
  readonly restore: () => void;
}

function installFakeDom(): InstalledDom {
  const prev = new Map<string, PropertyDescriptor | undefined>();
  for (const key of GLOBAL_DOM_KEYS) {
    prev.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  }

  const windowListeners: ListenerEntry[] = [];
  const fakeDocument = {
    activeElement: null as FakeElement | null,
    createElement(tag: string): FakeElement {
      return new FakeElement(tag);
    },
  };
  const fakeWindow = {
    innerWidth: 1280,
    innerHeight: 720,
    devicePixelRatio: 1,
    addEventListener(type: string, listener: (event: unknown) => void, capture = false): void {
      windowListeners.push({ type, listener, capture: Boolean(capture) });
    },
    removeEventListener(type: string, listener: (event: unknown) => void, capture = false): void {
      const idx = windowListeners.findIndex(
        (e) => e.type === type && e.listener === listener && e.capture === Boolean(capture),
      );
      if (idx >= 0) {
        windowListeners.splice(idx, 1);
      }
    },
  };

  Object.defineProperty(globalThis, 'Node', { value: FakeNode, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'Element', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLElement', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLButtonElement', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'document', { value: fakeDocument, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'window', { value: fakeWindow, configurable: true, writable: true });

  const host = new FakeElement('div');
  return {
    host,
    windowListeners,
    restore() {
      for (const key of GLOBAL_DOM_KEYS) {
        const desc = prev.get(key);
        if (desc === undefined) {
          Reflect.deleteProperty(globalThis, key);
        } else {
          Object.defineProperty(globalThis, key, desc);
        }
      }
    },
  };
}

function readStylesCss(): string {
  return fs.readFileSync(path.resolve(__dirname, '../src/ui/styles.css'), 'utf8');
}

function extractMediaBlock(css: string, headerPattern: RegExp): string {
  const match = headerPattern.exec(css);
  if (!match || match.index === undefined) {
    return '';
  }
  const openBrace = css.indexOf('{', match.index);
  if (openBrace < 0) {
    return '';
  }
  let depth = 0;
  for (let i = openBrace; i < css.length; i += 1) {
    const ch = css[i];
    if (ch === '{') {
      depth += 1;
    } else if (ch === '}') {
      depth -= 1;
      if (depth === 0) {
        return css.slice(openBrace + 1, i);
      }
    }
  }
  return '';
}

function extractRuleBlock(css: string, selectorPattern: RegExp): string {
  const match = selectorPattern.exec(css);
  return match?.[1] ?? '';
}

let activeDom: InstalledDom | null = null;
afterEach(() => {
  activeDom?.restore();
  activeDom = null;
});

describe('R19 UI Visual Polish (720p/1080p dual-res screenshot audit)', () => {
  it('Item 1: left-aligns wrapped .nc-codex-search-group on <=1440px / <=780px while preserving wide-screen right alignment and compact 1120px width', () => {
    const css = readStylesCss();

    // Base desktop (> 1440px) preserves right-aligned search group on Row 1
    const baseSearchGroup = extractRuleBlock(css, /\.nc-codex-search-group\s*\{([^}]*)\}/);
    expect(baseSearchGroup).toMatch(/margin-left:\s*auto/);

    // 720p / <=1440px responsive media query left-aligns Row 2 under 层数: and widens search input cleanly
    const media1440Regex = /@media\s*\(\s*max-width:\s*1440px\s*\)\s*,\s*\(\s*max-height:\s*780px\s*\)/;
    const block1440 = extractMediaBlock(css, media1440Regex);
    expect(block1440.length).toBeGreaterThan(0);
    expect(block1440).toMatch(/\.nc-codex-search-group\s*\{[^}]*margin-left:\s*0/);
    expect(block1440).toMatch(/\.nc-codex-search-input\s*\{[^}]*width:\s*(?:min\(\s*2(?:20|40)px\s*,\s*100%\s*\)|2(?:20|40)px)/);

    // Cascade order: <=1440px/780px block MUST precede the <=1120px/680px compact search input block
    const idx1440 = css.search(media1440Regex);
    const idx1120Search = css.indexOf('@media (max-width: 1120px), (max-height: 680px) {\n  .nc-codex-search-input');
    expect(idx1440).toBeGreaterThan(-1);
    expect(idx1120Search).toBeGreaterThan(idx1440);
  });

  it('Item 2: adds pure-CSS sticky bottom scroll-fade cue on .nc-codex-detail-pane::after without blocking clicks or overlapping short panes', () => {
    const css = readStylesCss();

    const basePane = extractRuleBlock(css, /\.nc-codex-detail-pane\s*\{([^}]*)\}/);
    expect(basePane).toMatch(/overflow-y:\s*auto/);
    expect(basePane).toMatch(/overflow-x:\s*hidden/);

    const afterRule = extractRuleBlock(css, /\.nc-codex-detail-pane::after\s*\{([^}]*)\}/);
    expect(afterRule.length).toBeGreaterThan(0);
    expect(afterRule).toMatch(/content:\s*['"]['"]/);
    expect(afterRule).toMatch(/flex-shrink:\s*0/);
    expect(afterRule).toMatch(/position:\s*sticky/);
    expect(afterRule).toMatch(/bottom:\s*0/);
    expect(afterRule).toMatch(/pointer-events:\s*none/);
    // Auto top margin keeps ::after cleanly below the last card on short/scrolled-to-bottom panes (zero overlap)
    expect(afterRule).toMatch(/margin(?:-top)?:\s*auto/);
    expect(afterRule).toMatch(/height:\s*(?:2[0-6])px/);
    expect(afterRule).toMatch(/linear-gradient\(\s*to\s+bottom[\s\S]*rgba\(\s*25\s*,\s*34\s*,\s*56\s*,\s*0\s*\)[\s\S]*rgba\(\s*25\s*,\s*34\s*,\s*56\s*,\s*0\.9[0-9]?\s*\)/);

    // Responsive bottom/inline negative margins stay aligned with tightened padding at 720p & 1080p
    const block780 = extractMediaBlock(css, /@media\s*\(\s*max-height:\s*780px\s*\)/);
    expect(block780).toMatch(/\.nc-codex-detail-pane::after\s*\{[^}]*margin:\s*auto\s+-12px\s+-10px/);
    const block1080 = extractMediaBlock(css, /@media\s*\(\s*min-width:\s*1680px\s*\)\s*and\s*\(\s*min-height:\s*940px\s*\)/);
    expect(block1080).toMatch(/\.nc-codex-detail-pane::after\s*\{[^}]*margin:\s*auto\s+-18px\s+-18px/);
  });

  it('Item 3: renders settlement Card #3 resonance delta as a dedicated inline nowrap gilded chip while preserving exact accessible text', () => {
    const css = readStylesCss();

    // CSS contract for flex-wrap baseline value row + WCAG AA gilded delta chip (>= 12px)
    const amberValBlock = extractRuleBlock(css, /\.nc-settlement-metric-val--amber\s*\{([^}]*)\}/);
    expect(amberValBlock).toMatch(/display:\s*flex/);
    expect(amberValBlock).toMatch(/flex-wrap:\s*wrap/);
    expect(amberValBlock).toMatch(/align-items:\s*baseline/);
    expect(amberValBlock).toMatch(/gap:\s*4px\s+6px/);

    const deltaChipBlock = extractRuleBlock(css, /\.nc-settlement-delta-chip\s*\{([^}]*)\}/);
    expect(deltaChipBlock.length).toBeGreaterThan(0);
    expect(deltaChipBlock).toMatch(/white-space:\s*nowrap/);
    expect(deltaChipBlock).toMatch(/color:\s*var\(--nc-amber-bright\)/);
    expect(deltaChipBlock).toMatch(/background:\s*var\(--nc-ink-deep\)/);
    expect(deltaChipBlock).toMatch(/border:\s*1px\s+solid\s+var\(--nc-amber-primary\)/);
    expect(deltaChipBlock).toMatch(/font-size:\s*var\(--nc-fs-xs\)/);

    // Runtime DOM contract
    activeDom = installFakeDom();
    const overlay = mountSettlementOverlay(activeDom.host as unknown as HTMLElement);
    const snap = createPreviewViewModelSource('settlement').getSnapshot();

    const withDelta: SettlementView = {
      outcome: 'defeat',
      floorReached: 3,
      maxFloor: 5,
      turnsElapsed: 64,
      newlyBoundSpecies: ['苔蚀兽'],
      relicsCollected: 2,
      codexBoundCount: 6,
      previousCodexBoundCount: 5,
      codexTotalSpecies: 48,
      nextRunBonusPct: 12,
      nextRunBonusLabel: '下局全员气血 +12%',
      runBonusDeltaLabel: '+2%',
    };

    overlay.update(withDelta, snap.codex, false);

    const powerVal = activeDom.host.findByClass('nc-settlement-metric-val--amber');
    expect(powerVal).not.toBeNull();
    // Exact accessible text preserved verbatim AND ownTextContent retains main bonus label for shallow stubs
    expect(powerVal?.textContent).toBe('共鸣 下局全员气血 +12% (+2%)');
    expect(powerVal?.ownTextContent).toContain('下局全员气血 +12%');

    const deltaChips = activeDom.host.findAll((el) =>
      el.className.split(/\s+/).includes('nc-settlement-delta-chip'),
    );
    expect(deltaChips).toHaveLength(1);
    expect(deltaChips[0]?.parentNode).toBe(powerVal);
    expect(deltaChips[0]?.className).toContain('nc-num');
    expect(deltaChips[0]?.textContent).toBe('(+2%)');

    // Updating to zero/empty delta cleanly detaches the chip and preserves exact plain text
    overlay.update(
      { ...withDelta, runBonusDeltaLabel: null },
      snap.codex,
      false,
    );
    expect(powerVal?.textContent).toBe('共鸣 下局全员气血 +12%');
    expect(
      activeDom.host.findAll((el) => el.className.split(/\s+/).includes('nc-settlement-delta-chip')),
    ).toHaveLength(0);

    // Updating back with a new delta attaches exactly 1 chip (no duplicate DOM children)
    overlay.update(
      { ...withDelta, nextRunBonusLabel: '+1.7%', runBonusDeltaLabel: '+0.4%' },
      snap.codex,
      false,
    );
    expect(powerVal?.textContent).toBe('共鸣 +1.7% (+0.4%)');
    const refreshedChips = activeDom.host.findAll((el) =>
      el.className.split(/\s+/).includes('nc-settlement-delta-chip'),
    );
    expect(refreshedChips).toHaveLength(1);
    expect(refreshedChips[0]?.textContent).toBe('(+0.4%)');

    overlay.destroy();
    expect(activeDom.host.children).toHaveLength(0);
    expect(activeDom.windowListeners).toHaveLength(0);
  });

  it('keeps stylesheet and settlementOverlay free of forbidden terms and enforces >= 12px font floor', () => {
    const css = readStylesCss();
    const settlementSrc = fs.readFileSync(
      path.resolve(__dirname, '../src/ui/settlementOverlay.ts'),
      'utf8',
    );
    expect(findForbiddenTerm(css)).toBeNull();
    expect(findForbiddenTerm(settlementSrc)).toBeNull();

    const stripped = css.replace(/\/\*[\s\S]*?\*\//g, '');
    for (const match of stripped.matchAll(/font-size:\s*(\d+(?:\.\d+)?)px/gi)) {
      expect(Number.parseFloat(match[1] ?? '0')).toBeGreaterThanOrEqual(VIEWPORT.minFontPx);
    }
  });
});
