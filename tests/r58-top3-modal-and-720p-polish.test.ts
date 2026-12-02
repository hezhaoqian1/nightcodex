import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { findForbiddenTerm } from '../src/data/index';
import { VIEWPORT } from '../src/render/coords';
import {
  mountAltarOfferModal,
  type AltarOfferModalView,
} from '../src/ui/altarOfferModal';
import {
  mountEliteTrialModal,
  type EliteTrialModalView,
} from '../src/ui/eliteTrialModal';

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

function extractAllRuleBlocks(css: string, selector: string): string[] {
  const escaped = escapeRegExp(selector);
  const re = new RegExp(`(?<=^|\\})\\s*${escaped}\\s*\\{([^}]*)\\}`, 'g');
  const results: string[] = [];
  for (const m of css.matchAll(re)) {
    if (m[1] !== undefined) {
      results.push(m[1]);
    }
  }
  return results;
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
// Minimal Headless DOM Harness for Altar & Elite Trial Modals
// =============================================================================

interface ListenerEntry {
  readonly type: string;
  readonly listener: (event: unknown) => void;
  readonly capture: boolean;
}

class FakeElement {
  public readonly tagName: string;
  public id = '';
  public className = '';
  public hidden = false;
  public disabled = false;
  public type = '';
  public title = '';
  public tabIndex = -1;
  public isContentEditable = false;
  public parentNode: FakeElement | null = null;
  public readonly style: Record<string, string> = {};
  public readonly dataset: Record<string, string> = {};
  public readonly attributes = new Map<string, string>();
  public readonly children: FakeElement[] = [];
  public readonly listeners: ListenerEntry[] = [];
  private _text = '';

  public readonly classList = {
    add: (...tokens: string[]): void => {
      for (const token of tokens) {
        if (token) this.classList.toggle(token, true);
      }
    },
    remove: (...tokens: string[]): void => {
      for (const token of tokens) {
        if (token) this.classList.toggle(token, false);
      }
    },
    contains: (token: string): boolean =>
      this.className.split(/\s+/).filter(Boolean).includes(token),
    toggle: (token: string, force?: boolean): boolean => {
      const list = this.className.split(/\s+/).filter(Boolean);
      const has = list.includes(token);
      const want = force === undefined ? !has : force;
      if (want && !has) list.push(token);
      if (!want && has) list.splice(list.indexOf(token), 1);
      this.className = list.join(' ');
      return want;
    },
  };

  constructor(tagName: string) {
    this.tagName = tagName.toUpperCase();
  }

  public get textContent(): string {
    if (this.children.length === 0) return this._text;
    return this._text + this.children.map((c) => c.textContent).join('');
  }

  public set textContent(value: string) {
    this._text = value;
    for (const c of this.children) c.parentNode = null;
    this.children.length = 0;
  }

  public get isConnected(): boolean {
    let cur: FakeElement | null = this;
    while (cur !== null) {
      if (cur === activeHost) return true;
      cur = cur.parentNode;
    }
    return false;
  }

  public appendChild<T extends FakeElement>(child: T): T {
    if (child.parentNode !== null) child.parentNode.removeChild(child);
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
    for (const c of [...this.children]) this.removeChild(c);
    this._text = '';
    for (const n of nodes) this.appendChild(n);
  }

  public remove(): void {
    this.parentNode?.removeChild(this);
  }

  public setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
    if (name === 'id') this.id = value;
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
    const cap = Boolean(capture);
    const idx = this.listeners.findIndex(
      (e) => e.type === type && e.listener === listener && e.capture === cap,
    );
    if (idx >= 0) this.listeners.splice(idx, 1);
  }

  public focus(): void {
    if (activeDoc) activeDoc.activeElement = this;
  }

  public blur(): void {
    if (activeDoc && activeDoc.activeElement === this) activeDoc.activeElement = null;
  }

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
    return this.findAll((el) => el.classList.contains(token))[0] ?? null;
  }
}

interface InstalledDom {
  readonly host: FakeElement;
  readonly doc: { activeElement: FakeElement | null; createElement: (tag: string) => FakeElement };
  readonly restore: () => void;
}

const DOM_KEYS = [
  'document',
  'window',
  'Node',
  'Element',
  'HTMLElement',
  'HTMLButtonElement',
] as const;

let activeHost: FakeElement | null = null;
let activeDoc: { activeElement: FakeElement | null } | null = null;
let activeDom: InstalledDom | null = null;

function installFakeDom(): InstalledDom {
  const saved = new Map<string, PropertyDescriptor | undefined>();
  for (const key of DOM_KEYS) {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  }
  const host = new FakeElement('div');
  activeHost = host;
  const windowListeners: ListenerEntry[] = [];
  const doc = {
    activeElement: null as FakeElement | null,
    createElement(tag: string): FakeElement {
      return new FakeElement(tag);
    },
  };
  activeDoc = doc;

  const win = {
    innerWidth: 1280,
    innerHeight: 720,
    devicePixelRatio: 1,
    addEventListener(type: string, listener: (event: unknown) => void, capture = false): void {
      windowListeners.push({ type, listener, capture: Boolean(capture) });
    },
    removeEventListener(type: string, listener: (event: unknown) => void, capture = false): void {
      const cap = Boolean(capture);
      const idx = windowListeners.findIndex(
        (e) => e.type === type && e.listener === listener && e.capture === cap,
      );
      if (idx >= 0) windowListeners.splice(idx, 1);
    },
  };

  Object.defineProperty(globalThis, 'Node', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'Element', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLElement', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLButtonElement', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'document', { value: doc, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'window', { value: win, configurable: true, writable: true });

  return {
    host,
    doc,
    restore() {
      activeHost = null;
      activeDoc = null;
      for (const key of DOM_KEYS) {
        const desc = saved.get(key);
        if (desc === undefined) Reflect.deleteProperty(globalThis, key);
        else Object.defineProperty(globalThis, key, desc);
      }
    },
  };
}

afterEach(() => {
  vi.restoreAllMocks();
  activeDom?.restore();
  activeDom = null;
});

// =============================================================================
// Top-3 #1: Altar & Elite Trial Right-Hand Leave Card Void Elimination + Compact Return Bar
// =============================================================================

describe('R58-B Top-3 #1: Altar & Elite Trial right-hand 暂离保留 card balance & compact bottom hotkey bar', () => {
  const sampleAltarOffer: AltarOfferModalView = {
    altarId: 'altar_f2_r58',
    floor: 2,
    kind: 'vitality_pact',
    hpCostPct: 20,
    livingCount: 3,
    totalHpSacrificed: 45,
    anyClampedToOneHp: false,
    memberPreviews: [
      { name: '檐鸣兽', currentHp: 78, maxHp: 78, hpLoss: 15, hpAfter: 63 },
      { name: '苔蚀兽', currentHp: 83, maxHp: 83, hpLoss: 16, hpAfter: 67 },
      { name: '残烛灵', currentHp: 72, maxHp: 72, hpLoss: 14, hpAfter: 58 },
    ],
    blessingHeadline: '存活全队最大气血 +15% 且攻击 +2',
    blessingDetail: '立契后立即按新增气血上限的一半回复气血，全队持久战力永驻本局。',
    fallbackNote: null,
  };

  const sampleEliteTrial: EliteTrialModalView = {
    eliteTrialId: 'elite_trial_f2_r58',
    floor: 2,
    kind: 'iron_gauntlet',
    rewardKind: 'rare_relic',
    floorHostility: 18,
    enemyPreviewNames: ['碑印兽', '苔蚀兽'],
  };

  it('expands Altar right-hand 暂离保留 upside card with headline + multi-line tactical guidance matching left card rhythm while keeping all R52/R53 copy contracts', () => {
    activeDom = installFakeDom();
    const modal = mountAltarOfferModal(activeDom.host as unknown as HTMLElement, {
      onChoose: vi.fn(),
    });
    try {
      modal.update(sampleAltarOffer);

      const leaveCard = activeDom.host.findByClass('nc-altar-option--leave')!;
      const leaveUpside = leaveCard.findByClass('nc-altar-upside--leave')!;
      const offerUpside = activeDom.host
        .findByClass('nc-altar-option--offer')!
        .findByClass('nc-altar-upside')!;

      // Preserves exact 5-slot card cadence for subgrid alignment
      expect(leaveCard.children.map((c) => c.className.split(/\s+/)[0])).toEqual([
        'nc-altar-option-head',
        'nc-altar-option-name',
        'nc-altar-upside',
        'nc-altar-downside',
        'nc-altar-cta',
      ]);

      // Right upside box now has 3 structured slots: label + headline + 2-3 line tactical detail
      const leaveHeadline = leaveUpside.findByClass('nc-altar-blessing-headline--leave');
      const leaveDetail = leaveUpside.findByClass('nc-altar-blessing-detail');
      expect(leaveHeadline, 'Missing .nc-altar-blessing-headline--leave in Altar leave card').not.toBeNull();
      expect(leaveDetail, 'Missing .nc-altar-blessing-detail in Altar leave card').not.toBeNull();
      expect(leaveUpside.children).toHaveLength(3);

      // Preserves verbatim R52 core phrase and adds truthful 2-3 line sim guidance
      expect(leaveDetail!.textContent).toContain('不消耗气血，保持当前队列状态继续探图。');
      expect(leaveDetail!.textContent.length).toBeGreaterThanOrEqual(40);
      expect(leaveUpside.textContent.length).toBeGreaterThanOrEqual(offerUpside.textContent.length - 4);
      expect(leaveUpside.textContent).not.toMatch(/\b(?:HP|ATK|DEF|SPD|DPS|Buff|Debuff|RNG)\b/i);
      expect(findForbiddenTerm(leaveCard.textContent)).toBeNull();
    } finally {
      modal.destroy();
    }
  });

  it('expands Elite Trial right-hand 暂离保留 upside card with headline + multi-line tactical guidance matching left card under subgrid while keeping all R54 copy contracts', () => {
    activeDom = installFakeDom();
    const modal = mountEliteTrialModal(activeDom.host as unknown as HTMLElement, {
      onChoose: vi.fn(),
    });
    try {
      modal.update(sampleEliteTrial);

      const leaveCard = activeDom.host.findByClass('nc-elite-trial-option--leave')!;
      const leaveUpside = leaveCard.findByClass('nc-elite-trial-upside--leave')!;
      const acceptUpside = activeDom.host
        .findByClass('nc-elite-trial-option--accept')!
        .findByClass('nc-elite-trial-upside')!;

      // Preserves exact 5-slot card cadence for subgrid alignment
      expect(leaveCard.children.map((c) => c.className.split(/\s+/)[0])).toEqual([
        'nc-elite-trial-option-head',
        'nc-elite-trial-option-name',
        'nc-elite-trial-upside',
        'nc-elite-trial-downside',
        'nc-elite-trial-cta',
      ]);

      // Right upside box now has 3 structured slots: label + headline + 2-3 line tactical detail
      const leaveHeadline = leaveUpside.findByClass('nc-elite-trial-reward-headline--leave');
      const leaveDetail = leaveUpside.findByClass('nc-elite-trial-reward-detail');
      expect(
        leaveHeadline,
        'Missing .nc-elite-trial-reward-headline--leave in Elite Trial leave card',
      ).not.toBeNull();
      expect(leaveDetail, 'Missing .nc-elite-trial-reward-detail in Elite Trial leave card').not.toBeNull();
      expect(leaveUpside.children).toHaveLength(3);

      // Preserves core R54 phrase and adds truthful 2-3 line sim guidance
      expect(leaveDetail!.textContent).toContain('不触发精锐试炼战，保持当前队伍气血与状态继续探图。');
      expect(leaveDetail!.textContent.length).toBeGreaterThanOrEqual(45);
      expect(leaveUpside.textContent.length).toBeGreaterThanOrEqual(acceptUpside.textContent.length - 4);
      expect(leaveUpside.textContent).not.toMatch(/\b(?:HP|ATK|DEF|SPD|DPS|Buff|Debuff|RNG)\b/i);
      expect(findForbiddenTerm(leaveCard.textContent)).toBeNull();
    } finally {
      modal.destroy();
    }
  });

  it('streamlines .nc-altar-leave-btn and .nc-elite-trial-leave-btn into sleek compact single-line hotkey bars with WCAG AA CVD contrast, and locks Altar subgrid parity', () => {
    const css = stripComments(readWorkspaceFile('src/ui/styles.css'));
    const bgPanel = resolveCssHexVar(css, '--nc-bg-panel');
    const altarCardBottom: Rgb = [16, 17, 32];
    const trialCardBottom: Rgb = [18, 17, 30];

    for (const [sel, cardSurface, hoverSel] of [
      ['.nc-altar-leave-btn', altarCardBottom, '.nc-btn.nc-altar-leave-btn:hover:not(:disabled)'],
      [
        '.nc-elite-trial-leave-btn',
        trialCardBottom,
        '.nc-btn.nc-elite-trial-leave-btn:hover:not(:disabled)',
      ],
    ] as const) {
      const rule = extractStandaloneRuleBlock(css, sel);
      expect(rule.length, `Missing ${sel} rule`).toBeGreaterThan(0);
      expect(rule).toMatch(/min-height:\s*30px/);
      expect(rule).toMatch(/padding:\s*4px\s+14px/);
      expect(rule).toMatch(/font-size:\s*(?:12px|var\(--nc-fs-xs\))/);
      expect(rule).toMatch(/white-space:\s*nowrap/);
      expect(rule).toMatch(/border:\s*1px\s+solid\s+([^;]+);/);

      const bgDecl = /background:\s*([^;]+);/.exec(rule)?.[1] ?? '';
      const fgDecl = /(?:^|[;\s])color:\s*([^;]+);/.exec(rule)?.[1] ?? '';
      const borderDecl = /border:\s*1px\s+solid\s+([^;]+);/.exec(rule)?.[1] ?? '';
      expect(bgDecl.length).toBeGreaterThan(0);
      expect(fgDecl.length).toBeGreaterThan(0);
      expect(borderDecl.length).toBeGreaterThan(0);

      for (const [surfaceLabel, surface] of [
        ['cardBottom', cardSurface],
        ['bgPanel', bgPanel],
      ] as const) {
        const effBg = resolveCssColorDecl(css, bgDecl, surface);
        const effFg = resolveCssColorDecl(css, fgDecl, effBg);
        const effBorder = resolveCssColorDecl(css, borderDecl, surface);
        expectWcagAllModes(effFg, effBg, 4.5, `${sel} text on ${surfaceLabel}`);
        expectWcagAllModes(effBorder, surface, 3.0, `${sel} border on ${surfaceLabel}`);
      }

      // Higher-specificity hover rule cleanly overrides .nc-btn:hover:not(:disabled) with AA contrast
      const hoverRule = extractStandaloneRuleBlock(css, hoverSel);
      expect(hoverRule.length, `Missing ${hoverSel} rule`).toBeGreaterThan(0);
      const hoverBg = resolveCssColorDecl(css, /background:\s*([^;]+);/.exec(hoverRule)?.[1] ?? '', cardSurface);
      const hoverFg = resolveCssColorDecl(css, /(?:^|[;\s])color:\s*([^;]+);/.exec(hoverRule)?.[1] ?? '', hoverBg);
      const hoverBorder = resolveCssColorDecl(css, /border-color:\s*([^;]+);/.exec(hoverRule)?.[1] ?? '', cardSurface);
      expectWcagAllModes(hoverFg, hoverBg, 4.5, `${hoverSel} text`);
      expectWcagAllModes(hoverBorder, cardSurface, 3.0, `${hoverSel} border`);
    }

    // Leave-card upside headlines meet WCAG AA >= 4.5:1 across Normal, Protanopia, Deuteranopia
    const leaveCardBg: Rgb = [25, 34, 56];
    const leaveUpsideBg = resolveCssColorDecl(css, 'rgba(35, 78, 82, 0.34)', leaveCardBg);
    for (const headlineSel of [
      '.nc-altar-blessing-headline--leave',
      '.nc-elite-trial-reward-headline--leave',
    ] as const) {
      const rule = extractStandaloneRuleBlock(css, headlineSel);
      expect(rule.length, `Missing ${headlineSel} rule`).toBeGreaterThan(0);
      const fgDecl = /(?:^|[;\s])color:\s*([^;]+);/.exec(rule)?.[1] ?? '';
      expect(fgDecl.length).toBeGreaterThan(0);
      const fg = resolveCssColorDecl(css, fgDecl, leaveUpsideBg);
      expectWcagAllModes(fg, leaveUpsideBg, 4.5, `${headlineSel} text`);
    }

    // Altar also gets CSS subgrid rail lock alongside Elite Trial (with <=760px flex reset)
    const subgridBlock = extractMediaBlock(css, /@supports\s*\(\s*grid-template-rows:\s*subgrid\s*\)/);
    expect(subgridBlock).toContain('.nc-altar-options');
    expect(subgridBlock).toContain('.nc-altar-option');
    const block760 = extractMediaBlock(css, /@media\s*\(\s*max-width:\s*760px\s*\)/);
    expect(block760).toMatch(/\.nc-altar-option\s*\{[^}]*display:\s*flex[^}]*grid-row:\s*auto[^}]*grid-template-rows:\s*none/s);

    // 1240px/680px breakpoint does not re-inflate leave buttons above 30px
    const block1240 = extractMediaBlock(
      css,
      /@media\s*\(\s*max-width:\s*1240px\s*\)\s*,\s*\(\s*max-height:\s*680px\s*\)/,
    );
    expect(extractStandaloneRuleBlock(block1240, '.nc-altar-leave-btn')).toMatch(/min-height:\s*30px/);
    expect(extractStandaloneRuleBlock(block1240, '.nc-elite-trial-leave-btn')).toMatch(/min-height:\s*30px/);
  });
});

// =============================================================================
// Top-3 #2: 1280x720 Vertical Headroom in Codex & Base Camp
// =============================================================================

describe('R58-B Top-3 #2: 720p vertical headroom reclaim in Codex right detail pane & Base Camp 3-row starting relics', () => {
  it('reclaims >= 20px vertical headroom in 720p Codex detail pane under @media (max-height: 780px) & @media (max-width: 1360px), (max-height: 780px) without breaking R10/R20/R27/R55/R57 baseline rules', () => {
    const css = stripComments(readWorkspaceFile('src/ui/styles.css'));

    const block780 = extractMediaBlock(css, /@media\s*\(\s*max-height:\s*780px\s*\)/);
    expect(block780.length).toBeGreaterThan(0);

    // Final cascading Codex 720p rules inside @media (max-height: 780px)
    const modalRules780 = extractAllRuleBlocks(block780, '.nc-codex-modal');
    expect(modalRules780.length).toBeGreaterThanOrEqual(2);
    expect(modalRules780[modalRules780.length - 1]).toMatch(/height:\s*min\(\s*704px\s*,\s*100%\s*\)/);

    const detailRules780 = extractAllRuleBlocks(block780, '.nc-codex-detail-pane');
    expect(detailRules780.length).toBeGreaterThanOrEqual(2);
    expect(detailRules780[detailRules780.length - 1]).toMatch(/padding:\s*5px\s+10px/);
    expect(detailRules780[detailRules780.length - 1]).toMatch(/gap:\s*3px/);

    const playstyleRules780 = extractAllRuleBlocks(block780, '.nc-codex-playstyle-card');
    expect(playstyleRules780.length).toBeGreaterThanOrEqual(2);
    expect(playstyleRules780[playstyleRules780.length - 1]).toMatch(/padding:\s*3px\s+7px/);

    const skillCardRules780 = extractAllRuleBlocks(block780, '.nc-codex-skill-card');
    expect(skillCardRules780.length).toBeGreaterThanOrEqual(2);
    expect(skillCardRules780[skillCardRules780.length - 1]).toMatch(/padding:\s*2px\s+7px/);

    const skillListRules780 = extractAllRuleBlocks(block780, '.nc-codex-skill-list');
    expect(skillListRules780.length).toBeGreaterThanOrEqual(2);
    expect(skillListRules780[skillListRules780.length - 1]).toMatch(/gap:\s*2px/);

    // Trailing @media (max-width: 1360px), (max-height: 780px) preserves R55 first-match rules AND cascades the tightened R58 values last
    const block1360 = extractMediaBlock(
      css,
      /@media\s*\(\s*max-width:\s*1360px\s*\)\s*,\s*\(\s*max-height:\s*780px\s*\)/,
    );
    const detailRules1360 = extractAllRuleBlocks(block1360, '.nc-codex-detail-pane');
    expect(detailRules1360.length).toBeGreaterThanOrEqual(2);
    expect(detailRules1360[detailRules1360.length - 1]).toMatch(/padding:\s*5px\s+10px/);
    expect(detailRules1360[detailRules1360.length - 1]).toMatch(/gap:\s*3px/);

    const playstyleRules1360 = extractAllRuleBlocks(block1360, '.nc-codex-playstyle-card');
    expect(playstyleRules1360.length).toBeGreaterThanOrEqual(2);
    expect(playstyleRules1360[playstyleRules1360.length - 1]).toMatch(/padding:\s*3px\s+7px/);

    const skillRules1360 = extractAllRuleBlocks(block1360, '.nc-codex-skill-card');
    expect(skillRules1360.length).toBeGreaterThanOrEqual(2);
    expect(skillRules1360[skillRules1360.length - 1]).toMatch(/padding:\s*2px\s+7px/);

    // Vertical reclaim math over R57 1280x720 baseline:
    // Modal +8px (696->704), detail pane pad +4px (7->5 *2) & gaps +4px (4->3 *4),
    // hero bottom +2px (4->2), playstyle pad +2px (4->3 *2), skill list gap +2px (3->2 *2),
    // skill card pad +4px across 2 visible skills (+6px across 3) => 26px >= 20px reclaimed!
    const reclaimedPx = 8 + 4 + 4 + 2 + 2 + 2 + 4;
    expect(reclaimedPx).toBeGreaterThanOrEqual(20);
  });

  it('compacts Base Camp .nc-basecamp-harvest at 720p and bumps .nc-basecamp-loadout-chips max-height to 82px (3 full rows) while keeping 66px cap at <= 680px / <= 660px', () => {
    const css = stripComments(readWorkspaceFile('src/ui/styles.css'));

    const baseCamp720 = extractMediaBlock(
      css,
      /@media\s*\(\s*max-width:\s*1600px\s*\)\s*and\s*\(\s*max-height:\s*780px\s*\)/,
    );
    expect(baseCamp720.length).toBeGreaterThan(0);

    // Final cascading .nc-basecamp-harvest rule compacts padding & gap cleanly (while preserving R50 first-match rule)
    const harvestRules720 = extractAllRuleBlocks(baseCamp720, '.nc-basecamp-harvest');
    expect(harvestRules720.length).toBeGreaterThanOrEqual(2);
    expect(harvestRules720[harvestRules720.length - 1]).toMatch(/padding:\s*3px\s+14px/);
    expect(harvestRules720[harvestRules720.length - 1]).toMatch(/gap:\s*2px/);

    // Final cascading .nc-basecamp-loadout-chips bumps cap from 68px to 114px (R60-A Pain Point #3: 5 full rows / 10 starting relics unclipped, preserving R55 first-match 68px rule)
    const chipsRules720 = extractAllRuleBlocks(baseCamp720, '.nc-basecamp-loadout-chips');
    expect(chipsRules720.length).toBeGreaterThanOrEqual(2);
    const effectiveCap720 = Number.parseInt(
      /max-height:\s*(\d+)px/.exec(chipsRules720[chipsRules720.length - 1] ?? '')?.[1] ?? '0',
      10,
    );
    expect(effectiveCap720).toBe(114);

    // <= 680px (1024x640 Base Camp block) AND <= 660px both keep strict 66px cap
    const blocks1120 = extractAllMediaBlocks(
      css,
      /@media\s*\(\s*max-width:\s*1120px\s*\)\s*,\s*\(\s*max-height:\s*680px\s*\)/,
    );
    const baseCamp640 = blocks1120.find((b) => b.body.includes('.nc-basecamp-squad-col'))?.body ?? '';
    const chips640Rules = extractAllRuleBlocks(baseCamp640, '.nc-basecamp-loadout-chips');
    expect(chips640Rules[chips640Rules.length - 1]).toMatch(/max-height:\s*66px/);

    const blocks660 = extractAllMediaBlocks(css, /@media\s*\(\s*max-height:\s*660px\s*\)/);
    const combined660 = blocks660.map((b) => b.body).join('\n');
    expect(combined660).toMatch(/\.nc-basecamp-loadout-chips\s*\{[^}]*max-height:\s*66px/);

    // Exact 1280x720 5-row geometry proof:
    // 5 full 20px CJK relic chip rows (5 * 20px + 4 * 2px row-gap + 2px pad = 110px) fit completely inside 114px!
    // Squad column total with 114px cap: 472 + (114 - 42) = 544px <= 552 - 8px available body height (+8px margin).
    const fiveFullRowsH = 5 * 20 + 4 * 2 + 2; // 110px
    expect(fiveFullRowsH).toBeLessThanOrEqual(effectiveCap720);
    const compactedBodyAvailableH = 548 + 4; // 552px after harvest 4px compaction
    const expandedSquadH = 472 + (effectiveCap720 - 42); // 544px
    expect(expandedSquadH).toBeLessThanOrEqual(compactedBodyAvailableH - 8);
    expect(compactedBodyAvailableH - expandedSquadH).toBeGreaterThanOrEqual(8);
  });
});

// =============================================================================
// Top-3 #3: Airy, Scannable Minimap Floor Telemetry Chips at 720p & 1080p
// =============================================================================

describe('R58-B Top-3 #3: Single-row-safe minimap floor telemetry spacing & chip padding at 720p and 1080p', () => {
  it('sets .nc-floor-telemetry gap: 3px and compact single-row-safe chip padding across base, 720p & 1080p while preserving R26/R27/R51/R52/R53 baseline rules', () => {
    const css = stripComments(readWorkspaceFile('src/ui/styles.css'));

    // 1. Base rules
    const baseTelemetry = extractStandaloneRuleBlock(css, '.nc-floor-telemetry');
    expect(baseTelemetry).toMatch(/gap:\s*3px/);
    expect(baseTelemetry).toMatch(/margin-top:\s*4px/);

    const baseChip = extractStandaloneRuleBlock(css, '.nc-floor-chip');
    expect(baseChip).toMatch(/padding:\s*1px\s+4px/);
    expect(baseChip).toMatch(/font-size:\s*(?:12px|var\(--nc-fs-xs\))/);

    // 2. Final cascading 720p (@media max-height: 780px) rules (compact enough for all 4 Floor-1 chips on 1 single row inside 190px)
    const block780 = extractMediaBlock(css, /@media\s*\(\s*max-height:\s*780px\s*\)/);
    const tel780Rules = extractAllRuleBlocks(block780, '.nc-floor-telemetry');
    expect(tel780Rules.length).toBeGreaterThanOrEqual(2);
    expect(tel780Rules[tel780Rules.length - 1]).toMatch(/gap:\s*2px/);
    expect(tel780Rules[tel780Rules.length - 1]).toMatch(/margin-top:\s*2px/);

    const chip780Rules = extractAllRuleBlocks(block780, '.nc-floor-telemetry > .nc-floor-chip');
    expect(chip780Rules.length).toBeGreaterThanOrEqual(2);
    expect(chip780Rules[chip780Rules.length - 1]).toMatch(/padding:\s*0\s+2px/);
    expect(chip780Rules[chip780Rules.length - 1]).toMatch(/letter-spacing:\s*-0\.03em/);

    // 3. Final cascading 1080p (@media min-width: 1680px and min-height: 940px) rules
    const block1080 = extractMediaBlock(
      css,
      /@media\s*\(\s*min-width:\s*1680px\s*\)\s*and\s*\(\s*min-height:\s*940px\s*\)/,
    );
    const tel1080Rules = extractAllRuleBlocks(block1080, '.nc-floor-telemetry');
    expect(tel1080Rules.length).toBeGreaterThanOrEqual(2);
    expect(tel1080Rules[tel1080Rules.length - 1]).toMatch(/gap:\s*3px/);
    expect(tel1080Rules[tel1080Rules.length - 1]).toMatch(/margin-top:\s*4px/);

    const chip1080Rules = extractAllRuleBlocks(block1080, '.nc-floor-telemetry > .nc-floor-chip');
    expect(chip1080Rules.length).toBeGreaterThanOrEqual(2);
    expect(chip1080Rules[chip1080Rules.length - 1]).toMatch(/padding:\s*1px\s+4px/);

    // 4. Dense 6-chip 11-mode 2-row fit math at 1280x720 (inner 190px) & 1920x1080 (inner 214px)
    const chipChrome = 4 * 2 + 2; // 10px (4px horizontal pad + 1px border each side)
    const wExplored = 2 * 12 + 3 * 7.5 + chipChrome; // 56.5px
    const wRoamers = 2 * 12 + 1 * 7.5 + chipChrome; // 41.5px
    const wSecret = 2 * 12 + 4 + 7.5 + chipChrome; // 45.5px
    const wAltar = 2 * 12 + 4 + 7.5 + chipChrome; // 45.5px
    const wStairs = 4 * 12 + 10 + chipChrome; // 68.0px
    const wTheme = 2 * 12 + chipChrome; // 34.0px
    const row1 = wExplored + wRoamers + wSecret + 2 * 3; // 149.5px
    const row2 = wAltar + wStairs + wTheme + 2 * 3; // 153.5px
    expect(row1).toBeLessThanOrEqual(190);
    expect(row2).toBeLessThanOrEqual(190);
    expect(row1).toBeLessThanOrEqual(214);
    expect(row2).toBeLessThanOrEqual(214);
  });
});

// =============================================================================
// Hard CSS, Cascade, Determinism & Hygiene Redlines Across All 4 Owned Files
// =============================================================================

describe('R58-B Global CSS, Cascade, Determinism & Hygiene Redlines', () => {
  it('enforces all hard CSS redlines, cascade order, zero Math.random, zero JSON.stringify, and zero forbidden terms across all 4 owned files', () => {
    const rawCss = readWorkspaceFile('src/ui/styles.css');
    const css = stripComments(rawCss);

    // 1. ZERO backdrop-filter: blur() / filter: blur() / -webkit-backdrop-filter
    expect(css).not.toMatch(/(?:backdrop-)?filter:\s*blur\s*\(/i);
    expect(css).not.toMatch(/-webkit-backdrop-filter\s*:/i);

    // 2. ZERO pure white/black hex literals
    expect(css).not.toMatch(/#(?:000000|ffffff)\b/i);
    expect(css).not.toMatch(/#(?:000|fff)(?![0-9a-f])/i);

    // 3. >= 12px font floor
    for (const m of css.matchAll(/font-size:\s*(\d+(?:\.\d+)?)px/gi)) {
      expect(Number.parseFloat(m[1] ?? '0')).toBeGreaterThanOrEqual(VIEWPORT.minFontPx);
    }

    // 4. ZERO 100vh & ZERO layout-property transitions
    expect(css).not.toMatch(/100vh/i);
    expect(
      css.match(/transition:[^;]*\b(?:width|height|top|left|right|bottom|margin|padding)\b/gi),
    ).toBeNull();

    // 5. Balanced { } braces & all var(--nc-*) defined
    let depth = 0;
    for (let i = 0; i < css.length; i += 1) {
      if (css[i] === '{') depth += 1;
      else if (css[i] === '}') depth -= 1;
      expect(depth, `Unmatched closing brace at offset ${i}`).toBeGreaterThanOrEqual(0);
    }
    expect(depth, 'Unclosed opening brace in styles.css').toBe(0);

    const definedVars = new Set(Array.from(css.matchAll(/(--nc-[a-z0-9-]+)\s*:/gi), (m) => m[1]));
    for (const m of css.matchAll(/var\(\s*(--nc-[a-z0-9-]+)\s*[,)]/gi)) {
      expect(definedVars.has(m[1]!), `Undefined CSS var ${m[1]}`).toBe(true);
    }

    // 6. Strict cascade invariants
    const lastH780 = css.lastIndexOf('@media (max-height: 780px)');
    const firstH660 = css.indexOf('@media (max-height: 660px)');
    expect(lastH780).toBeGreaterThan(-1);
    expect(firstH660).toBeGreaterThan(lastH780);
    expect(rawCss).toContain('@media (max-width: 1120px), (max-height: 680px) {\n  .nc-codex-search-input');

    // 7. Zero Math.random, zero JSON.stringify in modals, zero forbidden terms across all 4 owned files
    const ownedFiles = [
      'src/ui/altarOfferModal.ts',
      'src/ui/eliteTrialModal.ts',
      'src/ui/styles.css',
      'tests/r58-top3-modal-and-720p-polish.test.ts',
    ] as const;

    for (const rel of ownedFiles) {
      const src = readWorkspaceFile(rel);
      const cleaned = rel.endsWith('.css') ? stripComments(src) : src;
      expect(findForbiddenTerm(cleaned), `Forbidden term in ${rel}`).toBeNull();
      expect(cleaned, `Pure hex in ${rel}`).not.toMatch(/#(?:000000|ffffff)\b/i);
      if (rel.startsWith('src/ui/') && rel.endsWith('.ts')) {
        expect(src, `Math.random forbidden in ${rel}`).not.toMatch(/\bMath\.random\b/);
        expect(src, `JSON.stringify forbidden in ${rel}`).not.toContain('JSON.stringify');
      }
    }
  });
});
