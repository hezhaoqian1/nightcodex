import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { CONTENT_PACK } from '../src/data/content-pack';
import { findForbiddenTerm } from '../src/data/index';
import { VIEWPORT } from '../src/render/coords';
import { PALETTE, contrastRatio, hexToRgb, type RgbTuple } from '../src/render/palette';
import { mountShrineOfferModal } from '../src/ui/shrineOfferModal';
import type { RelicView, ShrineOfferView } from '../src/ui/viewModel';

// ---------------------------------------------------------------------------
// CSS Extraction Helpers
// ---------------------------------------------------------------------------

const WIDESCREEN_MEDIA_RE =
  /@media\s*\(\s*min-width:\s*1680px\s*\)\s*and\s*\(\s*min-height:\s*940px\s*\)/;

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

// ---------------------------------------------------------------------------
// Colorblind (CVD) Simulation & Alpha Compositing Utilities
// ---------------------------------------------------------------------------

type Matrix3x3 = readonly [
  readonly [number, number, number],
  readonly [number, number, number],
  readonly [number, number, number],
];

// Machado, Oliveira & Fernandes (2009) full-severity (1.0) CVD matrices in linear RGB
const PROTANOPIA_MATRIX: Matrix3x3 = [
  [0.152286, 1.052583, -0.204868],
  [0.114503, 0.786281, 0.099216],
  [-0.003882, -0.048116, 1.051998],
];

const DEUTERANOPIA_MATRIX: Matrix3x3 = [
  [0.367322, 0.860646, -0.227968],
  [0.280085, 0.672501, 0.047413],
  [-0.01182, 0.04294, 0.968881],
];

function srgbToLinear(channel: number): number {
  const c = channel / 255;
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

function linearToSrgb(linear: number): number {
  const clamped = Math.max(0, Math.min(1, linear));
  const encoded =
    clamped <= 0.0031308 ? 12.92 * clamped : 1.055 * Math.pow(clamped, 1 / 2.4) - 0.055;
  return Math.max(0, Math.min(255, Math.round(encoded * 255)));
}

function rgbToHex(rgb: RgbTuple): string {
  const toByte = (v: number) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0');
  return `#${toByte(rgb.r)}${toByte(rgb.g)}${toByte(rgb.b)}`;
}

function compositeRgbaOverHex(fg: RgbTuple, alpha: number, bgHex: string): string {
  const bg = hexToRgb(bgHex);
  return rgbToHex({
    r: fg.r * alpha + bg.r * (1 - alpha),
    g: fg.g * alpha + bg.g * (1 - alpha),
    b: fg.b * alpha + bg.b * (1 - alpha),
  });
}

function simulateCvdHex(hex: string, matrix: Matrix3x3): string {
  const { r, g, b } = hexToRgb(hex);
  const lr = srgbToLinear(r);
  const lg = srgbToLinear(g);
  const lb = srgbToLinear(b);
  const nr = matrix[0][0] * lr + matrix[0][1] * lg + matrix[0][2] * lb;
  const ng = matrix[1][0] * lr + matrix[1][1] * lg + matrix[1][2] * lb;
  const nb = matrix[2][0] * lr + matrix[2][1] * lg + matrix[2][2] * lb;
  return rgbToHex({
    r: linearToSrgb(nr),
    g: linearToSrgb(ng),
    b: linearToSrgb(nb),
  });
}

// ---------------------------------------------------------------------------
// Headless DOM Stubs (with classList AND minimal without classList)
// ---------------------------------------------------------------------------

interface ListenerEntry {
  readonly type: string;
  readonly listener: (event: unknown) => void;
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
  public readonly dataset: Record<string, string> = {};
  public readonly attributes = new Map<string, string>();
  public readonly listeners: ListenerEntry[] = [];
  public classList?: {
    add: (...tokens: string[]) => void;
    remove: (...tokens: string[]) => void;
    toggle: (token: string, force?: boolean) => boolean;
    contains: (token: string) => boolean;
  };
  private _textContent = '';

  constructor(tagName: string, withClassList: boolean) {
    super();
    this.tagName = tagName.toUpperCase();
    if (withClassList) {
      this.classList = {
        add: (...tokens: string[]) => {
          for (const t of tokens) this.classList?.toggle(t, true);
        },
        remove: (...tokens: string[]) => {
          for (const t of tokens) this.classList?.toggle(t, false);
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
    }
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

  public addEventListener(type: string, listener: (event: unknown) => void): void {
    this.listeners.push({ type, listener });
  }

  public removeEventListener(type: string, listener: (event: unknown) => void): void {
    const idx = this.listeners.findIndex((e) => e.type === type && e.listener === listener);
    if (idx >= 0) this.listeners.splice(idx, 1);
  }

  public focus(): void {}
  public blur(): void {}

  public hasClass(token: string): boolean {
    return this.className.split(/\s+/).filter(Boolean).includes(token);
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
    return this.findAll((el) => el.hasClass(token))[0] ?? null;
  }
}

const GLOBAL_DOM_KEYS = ['document', 'window', 'HTMLElement', 'HTMLButtonElement'] as const;

interface InstalledDom {
  readonly host: FakeElement;
  readonly restore: () => void;
}

function installFakeDom(withClassList: boolean): InstalledDom {
  const prev = new Map<string, PropertyDescriptor | undefined>();
  for (const key of GLOBAL_DOM_KEYS) {
    prev.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  }

  const fakeDocument = {
    activeElement: null as FakeElement | null,
    createElement(tag: string): FakeElement {
      return new FakeElement(tag, withClassList);
    },
  };
  const fakeWindow = {
    addEventListener() {},
    removeEventListener() {},
  };

  Object.defineProperty(globalThis, 'document', { value: fakeDocument, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'window', { value: fakeWindow, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLElement', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLButtonElement', { value: FakeElement, configurable: true, writable: true });

  return {
    host: new FakeElement('div', withClassList),
    restore() {
      for (const key of GLOBAL_DOM_KEYS) {
        const desc = prev.get(key);
        if (desc === undefined) Reflect.deleteProperty(globalThis, key);
        else Object.defineProperty(globalThis, key, desc);
      }
    },
  };
}

function makeRelicOptions(count: number): readonly RelicView[] {
  return CONTENT_PACK.relics.slice(0, count).map((r) => ({
    id: r.id,
    name: r.name,
    category: r.category,
    upside: r.upsideSummary,
    downside: r.downsideSummary,
    charges: null,
    active: true,
  }));
}

let activeDom: InstalledDom | null = null;
afterEach(() => {
  activeDom?.restore();
  activeDom = null;
});

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('R26 3-Screen Visual Polish (Compact 2-Option Shrine, 1080p Telemetry Ribbon, Empty Relic Tray)', () => {
  it.each([
    { label: 'standard classList DOM', withClassList: true },
    { label: 'minimal className-only DOM stub', withClassList: false },
  ])(
    'Polish 1 (DOM - $label): toggles nc-shrine-modal--compact on <= 2 options, removes on 3 options, and clears safely on hide/destroy',
    ({ withClassList }) => {
      activeDom = installFakeDom(withClassList);
      const modal = mountShrineOfferModal(activeDom.host as unknown as HTMLElement, {
        onPick: vi.fn(),
        onSkip: vi.fn(),
      });

      const dialog = activeDom.host.findByClass('nc-shrine-modal');
      expect(dialog).not.toBeNull();
      expect(dialog!.hasClass('nc-panel-frame')).toBe(true);
      expect(dialog!.hasClass('nc-shrine-modal--compact')).toBe(false);

      // 2-option offer -> compact enabled, base classes preserved
      const twoOffer: ShrineOfferView = { shrineId: 'shrine-2', options: makeRelicOptions(2) };
      modal.update(twoOffer);
      expect(modal.isOpen()).toBe(true);
      expect(dialog!.hasClass('nc-shrine-modal')).toBe(true);
      expect(dialog!.hasClass('nc-panel-frame')).toBe(true);
      expect(dialog!.hasClass('nc-shrine-modal--compact')).toBe(true);

      // 1-option offer -> compact stays enabled
      modal.update({ shrineId: 'shrine-1', options: makeRelicOptions(1) });
      expect(dialog!.hasClass('nc-shrine-modal--compact')).toBe(true);
      expect(dialog!.hasClass('nc-shrine-modal')).toBe(true);
      expect(dialog!.hasClass('nc-panel-frame')).toBe(true);

      // 3-option offer -> compact removed cleanly
      modal.update({ shrineId: 'shrine-3', options: makeRelicOptions(3) });
      expect(dialog!.hasClass('nc-shrine-modal--compact')).toBe(false);
      expect(dialog!.hasClass('nc-shrine-modal')).toBe(true);
      expect(dialog!.hasClass('nc-panel-frame')).toBe(true);

      // Back to 2-option -> compact enabled again, then hide via null -> compact cleared
      modal.update(twoOffer);
      expect(dialog!.hasClass('nc-shrine-modal--compact')).toBe(true);
      modal.update(null);
      expect(modal.isOpen()).toBe(false);
      expect(dialog!.hasClass('nc-shrine-modal--compact')).toBe(false);
      expect(dialog!.hasClass('nc-shrine-modal')).toBe(true);
      expect(dialog!.hasClass('nc-panel-frame')).toBe(true);

      // Empty options hide path also clears compact
      modal.update(twoOffer);
      expect(dialog!.hasClass('nc-shrine-modal--compact')).toBe(true);
      modal.update({ shrineId: 'shrine-empty', options: [] });
      expect(modal.isOpen()).toBe(false);
      expect(dialog!.hasClass('nc-shrine-modal--compact')).toBe(false);

      // Destroy while compact is open clears compact cleanly and detaches DOM
      modal.update(twoOffer);
      expect(dialog!.hasClass('nc-shrine-modal--compact')).toBe(true);
      modal.destroy();
      expect(modal.isOpen()).toBe(false);
      expect(dialog!.hasClass('nc-shrine-modal--compact')).toBe(false);
      expect(dialog!.hasClass('nc-shrine-modal')).toBe(true);
      expect(activeDom.host.children).toHaveLength(0);
    },
  );

  it('Polish 1 (CSS): preserves 3-option 1020px widescreen shrine and places 760px --compact rule AFTER it, with 700px desktop balance', () => {
    const css = readStylesCss();

    // Base desktop: .nc-shrine-modal stays 920px and .nc-shrine-modal.nc-shrine-modal--compact sets 700px right after it
    const baseShrineRe = /^\.nc-shrine-modal\s*\{([^}]*)\}/m;
    const baseCompactRe = /^\.nc-shrine-modal\.nc-shrine-modal--compact\s*\{([^}]*)\}/m;
    const idxBaseShrine = css.search(baseShrineRe);
    const idxBaseCompact = css.search(baseCompactRe);
    expect(idxBaseShrine).toBeGreaterThan(-1);
    expect(idxBaseCompact).toBeGreaterThan(idxBaseShrine);

    const baseShrineDecl = extractRuleBlock(css, baseShrineRe);
    const baseCompactDecl = extractRuleBlock(css, baseCompactRe);
    expect(baseShrineDecl).toMatch(/width:\s*min\(\s*920px\s*,\s*calc\(100%\s*-\s*24px\)\s*\)/);
    expect(baseCompactDecl).toMatch(/width:\s*min\(\s*700px\s*,\s*calc\(100%\s*-\s*32px\)\s*\)/);

    // 2-card 720p geometry invariant: 2 * 320px + 12px gap = 652px fits cleanly inside 700px - 44px padding - 2px border = 654px
    expect(2 * 320 + 12).toBeLessThanOrEqual(700 - 44 - 2);

    // Widescreen @media (min-width: 1680px) and (min-height: 940px):
    // 1020px 3-option shrine intact AND 760px --compact rule placed strictly AFTER it
    const block1080 = extractMediaBlock(css, WIDESCREEN_MEDIA_RE);
    expect(block1080.length).toBeGreaterThan(0);

    const wsShrineRe = /\.nc-shrine-modal\s*\{([^}]*)\}/;
    const wsCompactRe = /\.nc-shrine-modal\.nc-shrine-modal--compact\s*\{([^}]*)\}/;
    const idxWsShrine = block1080.search(wsShrineRe);
    const idxWsCompact = block1080.search(wsCompactRe);
    expect(idxWsShrine).toBeGreaterThan(-1);
    expect(idxWsCompact).toBeGreaterThan(idxWsShrine);

    const wsShrineDecl = extractRuleBlock(block1080, wsShrineRe);
    const wsCompactDecl = extractRuleBlock(block1080, wsCompactRe);
    expect(wsShrineDecl).toMatch(/width:\s*min\(\s*1020px\s*,\s*100%\s*\)/);
    expect(wsCompactDecl).toMatch(/width:\s*min\(\s*760px\s*,\s*calc\(100%\s*-\s*40px\)\s*\)/);

    // 2-card 1080p geometry invariant: 2 * 320px + 18px gap = 658px fits harmoniously inside 760px - 56px padding - 2px border = 702px
    const innerCompact1080 = 760 - 56 - 2;
    const twoCards1080 = 2 * 320 + 18;
    expect(twoCards1080).toBeLessThanOrEqual(innerCompact1080);
    expect(innerCompact1080 - twoCards1080).toBeLessThanOrEqual(48);
  });

  it('Polish 2 (CSS): evenly distributes 1080p .nc-floor-telemetry across full minimap width without altering 720p / 660px clearances', () => {
    const css = readStylesCss();
    const block1080 = extractMediaBlock(css, WIDESCREEN_MEDIA_RE);
    expect(block1080.length).toBeGreaterThan(0);

    // Widescreen .nc-floor-telemetry rule
    const telemetry1080 = extractRuleBlock(block1080, /\.nc-floor-telemetry\s*\{([^}]*)\}/);
    expect(telemetry1080).toMatch(/width:\s*100%/);
    expect(telemetry1080).toMatch(/justify-content:\s*space-between/);
    expect(telemetry1080).toMatch(/padding-top:\s*6px/);
    expect(telemetry1080).toMatch(/margin-top:\s*2px/);
    expect(telemetry1080).toMatch(/border-top:\s*1px\s+solid\s+rgba\(\s*90\s*,\s*108\s*,\s*140\s*,\s*0\.38\s*\)/);
    expect(telemetry1080).toMatch(/gap:\s*4px\s+6px/);

    // Preserve 236px widescreen minimap panel rule
    expect(block1080).toMatch(/\.nc-minimap-panel\s*\{\s*width:\s*236px;/);

    // 720p (@media max-height: 780px) & 660px clearances untouched
    const block780 = extractMediaBlock(css, /@media\s*\(\s*max-height:\s*780px\s*\)/);
    const telemetry780 = extractRuleBlock(block780, /\.nc-floor-telemetry\s*\{([^}]*)\}/);
    expect(telemetry780).toMatch(/padding-top:\s*3px/);
    expect(telemetry780).not.toContain('space-between');

    const block660 = extractMediaBlock(css, /@media\s*\(\s*max-height:\s*660px\s*\)/);
    expect(block660).toMatch(/max-height:\s*176px/);

    // Telemetry chips maintain >= 12px font and WCAG AA >= 4.5:1 across Normal, Protanopia & Deuteranopia
    const chipBase = extractRuleBlock(css, /\.nc-floor-chip\s*\{([^}]*)\}/);
    expect(chipBase).toMatch(/font-size:\s*var\(--nc-fs-xs\)/);
    for (const fg of [PALETTE.textSecondary, PALETTE.textMuted, PALETTE.jadeBright, PALETTE.amberBright]) {
      expect(contrastRatio(fg, PALETTE.inkDeep)).toBeGreaterThanOrEqual(4.5);
      expect(
        contrastRatio(simulateCvdHex(fg, PROTANOPIA_MATRIX), simulateCvdHex(PALETTE.inkDeep, PROTANOPIA_MATRIX)),
      ).toBeGreaterThanOrEqual(4.5);
      expect(
        contrastRatio(simulateCvdHex(fg, DEUTERANOPIA_MATRIX), simulateCvdHex(PALETTE.inkDeep, DEUTERANOPIA_MATRIX)),
      ).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('Polish 3 (CSS + CVD Contrast): styles empty relic lacquer-bronze dashed guide chip & 1080p top-bar rhythm with >= 12px font and >= 9.4:1 AAA contrast across Normal/Protanopia/Deuteranopia', () => {
    const css = readStylesCss();
    const hudSrc = fs.readFileSync(path.resolve(__dirname, '../src/ui/hud.ts'), 'utf8');

    // Verify selectors match live DOM classes rendered by src/ui/hud.ts (zero dead selectors)
    expect(hudSrc).toContain('nc-relic-panel--empty');
    expect(hudSrc).toContain('nc-relic-count');
    expect(hudSrc).toContain('nc-topbar');
    expect(hudSrc).toContain('nc-topbar-left');
    expect(hudSrc).toContain('nc-topbar-right');

    // Base empty relic dashed lacquer-bronze guide chip
    const emptyChipBase = extractRuleBlock(
      css,
      /\.nc-relic-panel--empty\s+\.nc-relic-count\s*\{([^}]*)\}/,
    );
    expect(emptyChipBase).toMatch(/padding:\s*2px\s+8px/);
    expect(emptyChipBase).toMatch(/border:\s*1px\s+dashed\s+rgba\(\s*226\s*,\s*164\s*,\s*79\s*,\s*0\.72\s*\)/);
    expect(emptyChipBase).toMatch(/background:\s*rgba\(\s*18\s*,\s*24\s*,\s*40\s*,\s*0\.72\s*\)/);
    expect(emptyChipBase).toMatch(/color:\s*var\(--nc-text-secondary\)/);
    expect(emptyChipBase).toMatch(/font-size:\s*var\(--nc-fs-xs\)/);

    // Widescreen @media (min-width: 1680px) and (min-height: 940px): roomier empty relic chip + crisp topbar rhythm
    const block1080 = extractMediaBlock(css, WIDESCREEN_MEDIA_RE);
    const emptyChip1080 = extractRuleBlock(
      block1080,
      /\.nc-relic-panel--empty\s+\.nc-relic-count\s*\{([^}]*)\}/,
    );
    expect(emptyChip1080).toMatch(/padding:\s*3px\s+10px/);

    const topbar1080 = extractRuleBlock(block1080, /\.nc-topbar\s*\{([^}]*)\}/);
    expect(topbar1080).toMatch(/gap:\s*16px/);
    expect(block1080).toMatch(/\.nc-topbar-left\s*,\s*\.nc-topbar-right\s*\{[^}]*gap:\s*8px/);
    // Topbar height token must remain unchanged at 1280x720 (48px) and 1024x640 (44px)
    expect(block1080).not.toContain('--nc-topbar-h');
    expect(css).toMatch(/--nc-topbar-h:\s*48px/);
    expect(extractMediaBlock(css, /@media\s*\(\s*max-width:\s*1120px\s*\)\s*,\s*\(\s*max-height:\s*680px\s*\)/)).toMatch(
      /--nc-topbar-h:\s*44px/,
    );

    // Mathematical WCAG AAA (>= 9.4:1, far exceeding AA >= 4.5:1) verification for Normal, Protanopia & Deuteranopia
    const fgSecondary = PALETTE.textSecondary; // #B9C4D8 (--nc-text-secondary)
    const chipSolidBg = '#121828'; // rgb(18, 24, 40)
    const chipCompositedOverPanel = compositeRgbaOverHex({ r: 18, g: 24, b: 40 }, 0.72, PALETTE.bgPanel);

    for (const bg of [chipSolidBg, chipCompositedOverPanel]) {
      const normalRatio = contrastRatio(fgSecondary, bg);
      const protanRatio = contrastRatio(
        simulateCvdHex(fgSecondary, PROTANOPIA_MATRIX),
        simulateCvdHex(bg, PROTANOPIA_MATRIX),
      );
      const deutanRatio = contrastRatio(
        simulateCvdHex(fgSecondary, DEUTERANOPIA_MATRIX),
        simulateCvdHex(bg, DEUTERANOPIA_MATRIX),
      );

      expect(normalRatio, `Normal contrast on ${bg}`).toBeGreaterThanOrEqual(9.4);
      expect(protanRatio, `Protanopia contrast on ${bg}`).toBeGreaterThanOrEqual(9.4);
      expect(deutanRatio, `Deuteranopia contrast on ${bg}`).toBeGreaterThanOrEqual(9.4);
    }

    // Mathematical WCAG 1.4.11 (>= 3.0:1) verification for dashed amberPrimary (0.72 alpha) border across Normal/Protanopia/Deuteranopia
    const amberRgb = hexToRgb(PALETTE.amberPrimary); // #E2A44F = rgb(226, 164, 79)
    for (const surface of [chipSolidBg, PALETTE.bgPanel]) {
      const borderHex = compositeRgbaOverHex(amberRgb, 0.72, surface);
      expect(contrastRatio(borderHex, surface), `Normal border on ${surface}`).toBeGreaterThanOrEqual(3.5);
      expect(
        contrastRatio(
          simulateCvdHex(borderHex, PROTANOPIA_MATRIX),
          simulateCvdHex(surface, PROTANOPIA_MATRIX),
        ),
        `Protanopia border on ${surface}`,
      ).toBeGreaterThanOrEqual(3.5);
      expect(
        contrastRatio(
          simulateCvdHex(borderHex, DEUTERANOPIA_MATRIX),
          simulateCvdHex(surface, DEUTERANOPIA_MATRIX),
        ),
        `Deuteranopia border on ${surface}`,
      ).toBeGreaterThanOrEqual(3.5);
    }

    // Global stylesheet & owned-file guardrails: >= 12px font floor, zero undefined --nc-* vars, zero forbidden terms
    const strippedCss = css.replace(/\/\*[\s\S]*?\*\//g, '');
    for (const match of strippedCss.matchAll(/font-size:\s*(\d+(?:\.\d+)?)px/gi)) {
      expect(Number.parseFloat(match[1] ?? '0')).toBeGreaterThanOrEqual(VIEWPORT.minFontPx);
    }
    const definedVars = new Set(Array.from(strippedCss.matchAll(/(--nc-[a-z0-9-]+)\s*:/gi), (m) => m[1]));
    for (const match of strippedCss.matchAll(/var\(\s*(--nc-[a-z0-9-]+)\s*[,)]/gi)) {
      expect(definedVars.has(match[1]!), `Undefined CSS variable ${match[1]}`).toBe(true);
    }
    const shrineSrc = fs.readFileSync(path.resolve(__dirname, '../src/ui/shrineOfferModal.ts'), 'utf8');
    expect(findForbiddenTerm(css)).toBeNull();
    expect(findForbiddenTerm(shrineSrc)).toBeNull();
    expect(shrineSrc).not.toMatch(/#(?:fff|ffffff)\b/i);
  });
});
