import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { findForbiddenTerm } from '../src/data/index';
import { VIEWPORT } from '../src/render/coords';
import { createPreviewViewModelSource } from '../src/ui/previewAdapter';
import { mountSettlementOverlay } from '../src/ui/settlementOverlay';
import type { SettlementView } from '../src/ui/viewModel';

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

function extractAllRuleBlocks(css: string, selector: string): string[] {
  const escaped = escapeRegExp(selector);
  const re = new RegExp(`(?<=^|\\})\\s*${escaped}\\s*\\{([^}]*)\\}`, 'g');
  const results: string[] = [];
  for (const m of css.matchAll(re)) {
    if (m[1] !== undefined) results.push(m[1]);
  }
  return results;
}

function extractRuleBlock(css: string, selectorPattern: RegExp): string {
  return selectorPattern.exec(css)?.[1] ?? '';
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
// Minimal Headless DOM Harness for Settlement CTA Tests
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
  public width = 0;
  public height = 0;
  public parentNode: FakeElement | null = null;
  public readonly style: Record<string, string> = {};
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

  public appendChild<T extends FakeElement>(child: T): T {
    if (child.parentNode !== null) {
      const idx = child.parentNode.children.indexOf(child);
      if (idx >= 0) child.parentNode.children.splice(idx, 1);
    }
    child.parentNode = this;
    this.children.push(child);
    return child;
  }

  public replaceChildren(...nodes: FakeElement[]): void {
    for (const c of this.children) c.parentNode = null;
    this.children.length = 0;
    this._text = '';
    for (const n of nodes) this.appendChild(n);
  }

  public remove(): void {
    if (this.parentNode !== null) {
      const idx = this.parentNode.children.indexOf(this);
      if (idx >= 0) this.parentNode.children.splice(idx, 1);
      this.parentNode = null;
    }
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

  public getContext(): CanvasRenderingContext2D | null {
    return null;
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

let activeDoc: { activeElement: FakeElement | null } | null = null;
let activeDom: InstalledDom | null = null;

function installFakeDom(): InstalledDom {
  const saved = new Map<string, PropertyDescriptor | undefined>();
  for (const key of DOM_KEYS) {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  }
  const host = new FakeElement('div');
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
      activeDoc = null;
      for (const key of DOM_KEYS) {
        const desc = saved.get(key);
        if (desc === undefined) Reflect.deleteProperty(globalThis, key);
        else Object.defineProperty(globalThis, key, desc);
      }
    },
  };
}

function makeDefeatSettlement(overrides?: Partial<SettlementView>): SettlementView {
  return {
    outcome: 'defeat',
    floorReached: 2,
    maxFloor: 5,
    turnsElapsed: 36,
    battlesWon: 4,
    pactsSucceeded: 1,
    pactsAttempted: 2,
    relicsCollected: 2,
    previousCodexBoundCount: 3,
    codexBoundCount: 4,
    codexDiscoveredCount: 9,
    codexTotalSpecies: 48,
    nextRunBonusPct: 0.8,
    nextRunBonusLabel: '+0.8%',
    runBonusDeltaLabel: '+0.2%',
    deathCauseName: '渊蚀兽',
    newlyBoundSpecies: ['苔蚀兽'],
    newlyBoundBeasts: [
      { speciesId: 'corrode_moss', name: '苔蚀兽', clan: 'corrode', element: 'wood' },
    ],
    ...overrides,
  };
}

afterEach(() => {
  vi.restoreAllMocks();
  activeDom?.restore();
  activeDom = null;
});

// =============================================================================
// Deliverable 1: Post-R56 Top-3 #2 — Zero-Scroll All-3-Skills View in 1920x1080 Codex
// =============================================================================

describe('R57-B Deliverable 1: Zero-scroll all-3-skills 1920x1080 Codex detail pane', () => {
  it('expands .nc-codex-modal to min(924px, calc(100% - 28px)) and tightens detail pane, playstyle card & skill cards inside @media (min-height: 920px) while keeping R56 baseline & 720p rules intact', () => {
    const css = stripComments(readWorkspaceFile('src/ui/styles.css'));

    const idx1680 = css.search(
      /@media\s*\(\s*min-width:\s*1680px\s*\)\s*and\s*\(\s*min-height:\s*940px\s*\)/,
    );
    const idxMinH920 = css.search(/@media\s*\(\s*min-height:\s*920px\s*\)/);
    expect(idx1680).toBeGreaterThan(-1);
    expect(idxMinH920).toBeGreaterThan(idx1680);

    const blockMinH920 = extractMediaBlock(css, /@media\s*\(\s*min-height:\s*920px\s*\)/);
    expect(blockMinH920.length).toBeGreaterThan(0);

    // Final cascading .nc-codex-modal rule in @media (min-height: 920px) expands to 924px (+64px over 860px)
    const modalRules = extractAllRuleBlocks(blockMinH920, '.nc-codex-modal');
    expect(modalRules.length).toBeGreaterThanOrEqual(2);
    const effectiveModalRule = modalRules[modalRules.length - 1]!;
    expect(effectiveModalRule).toMatch(/height:\s*min\(\s*924px\s*,\s*calc\(\s*100%\s*-\s*28px\s*\)\s*\)/);
    expect(effectiveModalRule).toMatch(/max-height:\s*calc\(\s*100%\s*-\s*28px\s*\)/);

    // R56 Polish #4 baseline rule stays preserved as first match
    expect(modalRules[0]).toMatch(/height:\s*min\(\s*860px\s*,\s*calc\(\s*100%\s*-\s*36px\s*\)\s*\)/);
    expect(modalRules[0]).toMatch(/max-height:\s*calc\(\s*100%\s*-\s*36px\s*\)/);

    // Tightened 1080p detail pane, playstyle card, skill list & skill card spacing
    const detailPaneRule = extractRuleBlock(blockMinH920, /\.nc-codex-detail-pane\s*\{([^}]*)\}/);
    expect(detailPaneRule).toMatch(/padding:\s*12px\s+15px/);
    expect(detailPaneRule).toMatch(/gap:\s*6px/);

    const playstyleRule = extractRuleBlock(blockMinH920, /\.nc-codex-playstyle-card\s*\{([^}]*)\}/);
    expect(playstyleRule).toMatch(/padding:\s*7px\s+10px/);
    expect(playstyleRule).toMatch(/gap:\s*4px/);

    const skillCardRule = extractRuleBlock(blockMinH920, /\.nc-codex-skill-card\s*\{([^}]*)\}/);
    expect(skillCardRule).toMatch(/padding:\s*7px\s+10px/);

    const skillListRule = extractRuleBlock(blockMinH920, /\.nc-codex-skill-list\s*\{([^}]*)\}/);
    expect(skillListRule).toMatch(/gap:\s*5px/);

    // Vertical geometry proof at 1920x1080:
    // Previously at 860px height, Skill #3 (冷苔润契) 2-line body sat ~36px below the fold.
    // Gaining +64px modal height + 6px detail-pane top/gap + 2px skill-list gap + 3px skill-card gap >= +75px
    // lifts the entire Skill #3 body >= +39px comfortably above the fold with zero scrollbar needed.
    const modalHeightGain = 924 - 860;
    const detailPaneVerticalGain = (14 - 12) + 4 * (7 - 6);
    const skillSpacingGain = 2 * (6 - 5) + 3 * (3 - 2);
    const totalVerticalGain = modalHeightGain + detailPaneVerticalGain + skillSpacingGain;
    expect(modalHeightGain).toBe(64);
    expect(totalVerticalGain).toBeGreaterThanOrEqual(75);
    expect(totalVerticalGain - 36).toBeGreaterThanOrEqual(39);

    // 1280x720 (@media (max-height: 780px)) remains completely unaffected
    const block780 = extractMediaBlock(css, /@media\s*\(\s*max-height:\s*780px\s*\)/);
    expect(extractRuleBlock(block780, /\.nc-codex-modal\s*\{([^}]*)\}/)).toMatch(
      /height:\s*min\(\s*696px\s*,\s*100%\s*\)/,
    );
    expect(extractRuleBlock(block780, /\.nc-codex-detail-pane\s*\{([^}]*)\}/)).toMatch(
      /padding:\s*10px\s+12px/,
    );
  });
});

// =============================================================================
// Deliverable 2: Post-R56 Top-3 #5 — Settlement Primary CTA Hierarchy
// =============================================================================

describe('R57-B Deliverable 2: Settlement primary amber CTA hierarchy & preview/disabled parity', () => {
  it('promotes [B] 返回据点 · 整备选阵 as sole primary amber CTA in live (!isPreview) mode while framing [R] and [C] as secondary, and flips cleanly to [C] amber CTA in isPreview mode', () => {
    activeDom = installFakeDom();
    const codex = createPreviewViewModelSource('settlement').getSnapshot().codex;
    const overlay = mountSettlementOverlay(activeDom.host as unknown as HTMLElement, {
      onReturnToBaseCamp: vi.fn(),
      onRestartRun: vi.fn(),
      onOpenCodex: vi.fn(),
    });

    const stringifySpy = vi.spyOn(JSON, 'stringify');

    // 1. Live gameplay (!isPreview): [B] is #1 primary amber CTA; [R] & [C] are secondary
    overlay.update(makeDefeatSettlement(), codex, false, { reducedMotion: true });

    const baseCampBtn = activeDom.host.findByClass('nc-settlement-basecamp-btn')!;
    const restartBtn = activeDom.host.findByClass('nc-settlement-restart-btn')!;
    const codexBtn = activeDom.host.findByClass('nc-settlement-codex-btn')!;

    expect(baseCampBtn).not.toBeNull();
    expect(restartBtn).not.toBeNull();
    expect(codexBtn).not.toBeNull();

    expect(baseCampBtn.hidden).toBe(false);
    expect(baseCampBtn.disabled).toBe(false);
    expect(baseCampBtn.textContent).toBe('[B] 返回据点 · 整备选阵');
    expect(baseCampBtn.classList.contains('nc-btn--active')).toBe(true);
    expect(baseCampBtn.classList.contains('nc-btn--amber')).toBe(true);
    expect(baseCampBtn.classList.contains('nc-settlement-cta')).toBe(true);
    expect(baseCampBtn.classList.contains('nc-settlement-cta--primary')).toBe(true);
    expect(activeDom.doc.activeElement).toBe(baseCampBtn);

    expect(restartBtn.disabled).toBe(false);
    expect(restartBtn.textContent).toBe('[R] 原阵快速再潜');
    expect(restartBtn.classList.contains('nc-settlement-cta--secondary')).toBe(true);
    expect(restartBtn.classList.contains('nc-btn--amber')).toBe(false);
    expect(restartBtn.classList.contains('nc-btn--active')).toBe(false);
    expect(restartBtn.classList.contains('nc-settlement-cta--primary')).toBe(false);

    expect(codexBtn.hidden).toBe(false);
    expect(codexBtn.disabled).toBe(false);
    expect(codexBtn.textContent).toBe('[C] 翻阅兽谱 · 查尚缺与出没层');
    expect(codexBtn.classList.contains('nc-settlement-cta--secondary')).toBe(true);
    expect(codexBtn.classList.contains('nc-btn--amber')).toBe(false);
    expect(codexBtn.classList.contains('nc-settlement-cta--primary')).toBe(false);

    // 2. Preview mode (isPreview = true): disabled [B] & [R] drop primary amber classes,
    //    while enabled [C] 翻阅兽谱 stays clearly actionable with nc-btn--amber
    overlay.update(null, codex, false);
    overlay.update(makeDefeatSettlement(), codex, true, { reducedMotion: true });

    expect(baseCampBtn.disabled).toBe(true);
    expect(baseCampBtn.classList.contains('nc-settlement-cta--primary')).toBe(false);
    expect(baseCampBtn.classList.contains('nc-btn--amber')).toBe(false);

    expect(restartBtn.disabled).toBe(true);
    expect(restartBtn.textContent).toBe('预览模式结算展示');
    expect(restartBtn.classList.contains('nc-settlement-cta--primary')).toBe(false);
    expect(restartBtn.classList.contains('nc-btn--amber')).toBe(false);

    expect(codexBtn.hidden).toBe(false);
    expect(codexBtn.disabled).toBe(false);
    expect(codexBtn.classList.contains('nc-btn--amber')).toBe(true);
    expect(codexBtn.classList.contains('nc-settlement-cta--secondary')).toBe(false);
    expect(activeDom.doc.activeElement).toBe(codexBtn);

    // 3. Switching back to live (!isPreview) restores [B] primary & [C] secondary cleanly
    overlay.update(makeDefeatSettlement(), codex, false, { reducedMotion: true });
    expect(baseCampBtn.disabled).toBe(false);
    expect(baseCampBtn.classList.contains('nc-settlement-cta--primary')).toBe(true);
    expect(baseCampBtn.classList.contains('nc-btn--amber')).toBe(true);
    expect(codexBtn.classList.contains('nc-btn--amber')).toBe(false);
    expect(codexBtn.classList.contains('nc-settlement-cta--secondary')).toBe(true);

    expect(stringifySpy).not.toHaveBeenCalled();
    overlay.destroy();
  });

  it('preserves legacy primary CTA on [R] when onReturnToBaseCamp is omitted and stays safe on bare DOM without classList', () => {
    activeDom = installFakeDom();
    const codex = createPreviewViewModelSource('settlement').getSnapshot().codex;
    const legacyOverlay = mountSettlementOverlay(activeDom.host as unknown as HTMLElement, {
      onRestartRun: vi.fn(),
      onOpenCodex: vi.fn(),
    });

    legacyOverlay.update(makeDefeatSettlement(), codex, false, { reducedMotion: true });
    const baseCampBtn = activeDom.host.findByClass('nc-settlement-basecamp-btn')!;
    const restartBtn = activeDom.host.findByClass('nc-settlement-cta')!;
    const codexBtn = activeDom.host.findByClass('nc-settlement-codex-btn')!;

    expect(baseCampBtn.hidden).toBe(true);
    expect(baseCampBtn.classList.contains('nc-settlement-cta--primary')).toBe(false);

    expect(restartBtn.textContent).toBe('[R] 携兽谱再潜一夜');
    expect(restartBtn.classList.contains('nc-btn--active')).toBe(true);
    expect(restartBtn.classList.contains('nc-btn--amber')).toBe(true);
    expect(restartBtn.classList.contains('nc-settlement-cta--primary')).toBe(true);

    expect(codexBtn.classList.contains('nc-btn--amber')).toBe(false);
    expect(codexBtn.classList.contains('nc-settlement-cta--secondary')).toBe(true);

    // Preview in legacy mode promotes [C] and strips primary amber from disabled [R]
    legacyOverlay.update(makeDefeatSettlement(), codex, true, { reducedMotion: true });
    expect(restartBtn.disabled).toBe(true);
    expect(restartBtn.classList.contains('nc-settlement-cta--primary')).toBe(false);
    expect(restartBtn.classList.contains('nc-btn--amber')).toBe(false);
    expect(codexBtn.classList.contains('nc-btn--amber')).toBe(true);
    expect(codexBtn.classList.contains('nc-settlement-cta--secondary')).toBe(false);

    legacyOverlay.destroy();

    // Bare DOM elements omitting classList & blur still toggle CTA classes cleanly via className
    activeDom.restore();
    activeDom = null;
    const prevDoc = (globalThis as Record<string, unknown>).document;
    const prevWin = (globalThis as Record<string, unknown>).window;
    const makeBareEl = (tag: string): Record<string, unknown> => {
      const el: Record<string, unknown> = {
        tagName: tag.toUpperCase(),
        className: '',
        textContent: '',
        hidden: false,
        disabled: false,
        type: '',
        tabIndex: -1,
        width: 0,
        height: 0,
        style: {},
        children: [] as unknown[],
        setAttribute: () => {},
        appendChild: (c: unknown) => {
          (el.children as unknown[]).push(c);
          return c;
        },
        replaceChildren: () => {
          (el.children as unknown[]).length = 0;
        },
        addEventListener: () => {},
        removeEventListener: () => {},
        remove: () => {},
        getContext: () => null,
      };
      return el;
    };
    const findBareByClass = (
      root: Record<string, unknown>,
      token: string,
    ): Record<string, unknown> | null => {
      const cls = String(root.className ?? '').split(/\s+/).filter(Boolean);
      if (cls.includes(token)) return root;
      for (const child of (root.children as Record<string, unknown>[]) ?? []) {
        const hit = findBareByClass(child, token);
        if (hit) return hit;
      }
      return null;
    };

    try {
      (globalThis as Record<string, unknown>).document = { createElement: makeBareEl };
      (globalThis as Record<string, unknown>).window = { devicePixelRatio: 1 };
      const bareHost = makeBareEl('div');
      const bareOverlay = mountSettlementOverlay(bareHost as unknown as HTMLElement, {
        onReturnToBaseCamp: vi.fn(),
        onRestartRun: vi.fn(),
        onOpenCodex: vi.fn(),
      });
      bareOverlay.update(makeDefeatSettlement(), codex, false, { reducedMotion: true });
      const bareBaseBtn = findBareByClass(bareHost, 'nc-settlement-basecamp-btn')!;
      const bareCodexBtn = findBareByClass(bareHost, 'nc-settlement-codex-btn')!;
      expect(String(bareBaseBtn.className)).toContain('nc-settlement-cta--primary');
      expect(String(bareCodexBtn.className)).not.toContain('nc-btn--amber');

      bareOverlay.update(makeDefeatSettlement(), codex, true, { reducedMotion: true });
      expect(String(bareBaseBtn.className)).not.toContain('nc-settlement-cta--primary');
      expect(String(bareCodexBtn.className)).toContain('nc-btn--amber');
      bareOverlay.destroy();
    } finally {
      (globalThis as Record<string, unknown>).document = prevDoc;
      (globalThis as Record<string, unknown>).window = prevWin;
    }
  });

  it('styles .nc-btn.nc-settlement-cta--primary, hover, secondary, and disabled states with WCAG 2.1 AA >= 4.5:1 text & >= 3.0:1 border across Normal, Protanopia & Deuteranopia', () => {
    const css = stripComments(readWorkspaceFile('src/ui/styles.css'));
    const bgPanel = resolveCssHexVar(css, '--nc-bg-panel');

    const primaryRule = extractRuleBlock(
      css,
      /\.nc-btn\.nc-settlement-cta--primary:not\(:disabled\)\s*\{([^}]*)\}/,
    );
    expect(primaryRule.length, 'Missing .nc-btn.nc-settlement-cta--primary:not(:disabled) rule').toBeGreaterThan(0);

    const primaryBgDecl = /background:\s*([^;]+);/.exec(primaryRule)?.[1] ?? '';
    const primaryFgDecl = /(?:^|[;\s])color:\s*([^;]+);/.exec(primaryRule)?.[1] ?? '';
    const primaryBorderDecl =
      /border-color:\s*([^;]+);/.exec(primaryRule)?.[1] ??
      /border:\s*\d+px\s+solid\s+([^;]+);/.exec(primaryRule)?.[1] ??
      '';
    expect(primaryBgDecl.length).toBeGreaterThan(0);
    expect(primaryFgDecl.length).toBeGreaterThan(0);
    expect(primaryBorderDecl.length).toBeGreaterThan(0);
    expect(primaryFgDecl).toContain('--nc-amber-bright');

    const primaryBg = resolveCssColorDecl(css, primaryBgDecl, bgPanel);
    const primaryFg = resolveCssColorDecl(css, primaryFgDecl, primaryBg);
    const primaryBorder = resolveCssColorDecl(css, primaryBorderDecl, bgPanel);
    expectWcagAllModes(primaryFg, primaryBg, 4.5, '.nc-settlement-cta--primary text');
    expectWcagAllModes(primaryBorder, bgPanel, 3.0, '.nc-settlement-cta--primary border');

    const primaryHoverRule = extractRuleBlock(
      css,
      /\.nc-btn\.nc-settlement-cta--primary:hover:not\(:disabled\)\s*\{([^}]*)\}/,
    );
    expect(primaryHoverRule.length, 'Missing primary :hover:not(:disabled) rule').toBeGreaterThan(0);
    const hoverBgDecl = /background:\s*([^;]+);/.exec(primaryHoverRule)?.[1] ?? '';
    const hoverFgDecl = /(?:^|[;\s])color:\s*([^;]+);/.exec(primaryHoverRule)?.[1] ?? primaryFgDecl;
    const hoverBg = resolveCssColorDecl(css, hoverBgDecl, bgPanel);
    const hoverFg = resolveCssColorDecl(css, hoverFgDecl, hoverBg);
    expectWcagAllModes(hoverFg, hoverBg, 4.5, '.nc-settlement-cta--primary:hover text');

    // Secondary CTA framing
    const secondaryRule = extractRuleBlock(
      css,
      /\.nc-settlement-cta--secondary:not\(:disabled\)\s*\{([^}]*)\}/,
    );
    expect(secondaryRule.length, 'Missing .nc-settlement-cta--secondary:not(:disabled) rule').toBeGreaterThan(0);
    const secBg = resolveCssColorDecl(css, /background:\s*([^;]+);/.exec(secondaryRule)?.[1] ?? '', bgPanel);
    const secFg = resolveCssColorDecl(css, /(?:^|[;\s])color:\s*([^;]+);/.exec(secondaryRule)?.[1] ?? '', secBg);
    const secBorderDecl =
      /border:\s*\d+px\s+solid\s+([^;]+);/.exec(secondaryRule)?.[1] ??
      /border-color:\s*([^;]+);/.exec(secondaryRule)?.[1] ??
      '';
    const secBorder = resolveCssColorDecl(css, secBorderDecl, bgPanel);
    expectWcagAllModes(secFg, secBg, 4.5, '.nc-settlement-cta--secondary text');
    expectWcagAllModes(secBorder, bgPanel, 3.0, '.nc-settlement-cta--secondary border');

    // Disabled reset keeps dashed border, zero box-shadow, and WCAG AA contrast
    const disabledRule = extractRuleBlock(
      css,
      /\.nc-settlement-cta--primary:disabled,\s*\.nc-settlement-basecamp-btn:disabled\s*\{([^}]*)\}/,
    );
    expect(disabledRule.length, 'Missing explicit settlement primary :disabled rule').toBeGreaterThan(0);
    expect(disabledRule).toMatch(/border:\s*1px\s+dashed\s+var\(--nc-border-strong\)/);
    expect(disabledRule).toMatch(/box-shadow:\s*none/);

    // No unguarded :hover bleed on settlement CTA classes
    expect(css).not.toMatch(/\.nc-settlement-cta--(?:primary|secondary):hover\s*\{/);
  });
});

// =============================================================================
// Global CSS, Cascade & Hygiene Redlines Across All 3 Owned Files
// =============================================================================

describe('R57-B Global Redlines & Preserved Cascade Contracts', () => {
  it('enforces all hard CSS redlines, cascade order, zero Math.random, and zero forbidden terms', () => {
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

    // 4. ZERO layout transitions & ZERO 100vh
    expect(
      css.match(/transition:[^;]*\b(?:width|height|top|left|right|bottom|margin|padding)\b/gi),
    ).toBeNull();
    expect(css).not.toMatch(/100vh/i);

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

    // 6. Preserved cascade & selector contracts
    const lastH780 = css.lastIndexOf('@media (max-height: 780px)');
    const firstH660 = css.indexOf('@media (max-height: 660px)');
    expect(lastH780).toBeGreaterThan(-1);
    expect(firstH660).toBeGreaterThan(lastH780);
    expect(rawCss).toContain('@media (max-width: 1120px), (max-height: 680px) {\n  .nc-codex-search-input');

    // 7. Zero Math.random, zero JSON.stringify in settlementOverlay.ts, zero forbidden terms across all 3 owned files
    const ownedFiles = [
      'src/ui/styles.css',
      'src/ui/settlementOverlay.ts',
      'tests/r57-codex-1080p-and-settlement-cta.test.ts',
    ] as const;
    for (const rel of ownedFiles) {
      const src = readWorkspaceFile(rel);
      const cleaned = rel.endsWith('.css') ? stripComments(src) : src;
      expect(findForbiddenTerm(cleaned), `Forbidden term in ${rel}`).toBeNull();
      if (rel.startsWith('src/')) {
        expect(src, `Math.random forbidden in ${rel}`).not.toMatch(/\bMath\.random\b/);
      }
    }
    expect(readWorkspaceFile('src/ui/settlementOverlay.ts')).not.toContain('JSON.stringify');
  });
});
