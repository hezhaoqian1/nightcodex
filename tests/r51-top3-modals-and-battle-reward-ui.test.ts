import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import { findForbiddenTerm } from '../src/data/index';
import { VIEWPORT } from '../src/render/coords';
import { mountBaseCampOverlay } from '../src/ui/baseCampOverlay';
import { createPreviewBaseCampView } from '../src/ui/baseCampView';
import { mountShrineOfferModal } from '../src/ui/shrineOfferModal';
import { mountVaultOfferModal } from '../src/ui/vaultOfferModal';
import type { RelicView, ShrineOfferView, VaultPromptView } from '../src/ui/viewModel';

// =============================================================================
// CSS Parsing & WCAG / CVD Contrast Helpers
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
  const hi = Math.max(l1, l2);
  const lo = Math.min(l1, l2);
  return (hi + 0.05) / (lo + 0.05);
}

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

function simulateProtanopiaSrgb([r, g, b]: Rgb): Rgb {
  return [
    Math.min(255, Math.max(0, Math.round(0.56667 * r + 0.43333 * g))),
    Math.min(255, Math.max(0, Math.round(0.55833 * r + 0.44167 * g))),
    Math.min(255, Math.max(0, Math.round(0.24167 * g + 0.75833 * b))),
  ];
}

function simulateDeuteranopiaSrgb([r, g, b]: Rgb): Rgb {
  return [
    Math.min(255, Math.max(0, Math.round(0.625 * r + 0.375 * g))),
    Math.min(255, Math.max(0, Math.round(0.7 * r + 0.3 * g))),
    Math.min(255, Math.max(0, Math.round(0.3 * g + 0.7 * b))),
  ];
}

// =============================================================================
// Minimal Headless DOM Harness (supports scroll metrics, rAF, canvas, events)
// =============================================================================

interface ListenerEntry {
  readonly type: string;
  readonly listener: (event: unknown) => void;
  readonly capture: boolean;
}

function createNoopCanvasCtx(): CanvasRenderingContext2D {
  const noop = () => {};
  return new Proxy(
    {
      fillStyle: '',
      strokeStyle: '',
      globalAlpha: 1,
      lineWidth: 1,
      lineCap: 'butt',
      lineJoin: 'miter',
      miterLimit: 10,
      font: '12px sans-serif',
      textAlign: 'left',
      textBaseline: 'alphabetic',
    },
    {
      get(target, prop) {
        if (prop in target) return (target as Record<PropertyKey, unknown>)[prop];
        if (prop === 'createLinearGradient' || prop === 'createRadialGradient') {
          return () => ({ addColorStop: noop });
        }
        if (prop === 'measureText') return (text: string) => ({ width: text.length * 7 });
        return noop;
      },
      set(target, prop, value) {
        (target as Record<PropertyKey, unknown>)[prop] = value;
        return true;
      },
    },
  ) as unknown as CanvasRenderingContext2D;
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
  public scrollTop = 0;
  public scrollHeight = 200;
  public clientHeight = 200;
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
    if (this.tagName === 'CANVAS') {
      this.width = 300;
      this.height = 150;
    }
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

  public removeAttribute(name: string): void {
    this.attributes.delete(name);
  }

  public addEventListener(
    type: string,
    listener: (event: unknown) => void,
    options?: boolean | { capture?: boolean; passive?: boolean },
  ): void {
    const cap =
      typeof options === 'object' && options !== null ? Boolean(options.capture) : Boolean(options);
    this.listeners.push({ type, listener, capture: cap });
  }

  public removeEventListener(
    type: string,
    listener: (event: unknown) => void,
    options?: boolean | { capture?: boolean; passive?: boolean },
  ): void {
    const cap =
      typeof options === 'object' && options !== null ? Boolean(options.capture) : Boolean(options);
    const idx = this.listeners.findIndex(
      (e) => e.type === type && e.listener === listener && e.capture === cap,
    );
    if (idx >= 0) this.listeners.splice(idx, 1);
  }

  public dispatch(type: string, payload: Record<string, unknown> = {}): void {
    const ev = { type, target: this, currentTarget: this, ...payload };
    for (const entry of [...this.listeners]) {
      if (entry.type === type) entry.listener(ev);
    }
  }

  public click(): void {
    this.dispatch('click', {
      defaultPrevented: false,
      preventDefault() {},
      stopPropagation() {},
    });
  }

  public focus(): void {
    if (activeDoc) activeDoc.activeElement = this;
  }

  public blur(): void {
    if (activeDoc && activeDoc.activeElement === this) activeDoc.activeElement = null;
  }

  public contains(target: unknown): boolean {
    if (target === this) return true;
    return this.children.some((c) => c.contains(target));
  }

  public matches(selector: string): boolean {
    const sel = selector.trim();
    if (sel === '[role="dialog"]') return this.getAttribute('role') === 'dialog';
    if (sel === '[hidden]') return this.hidden === true;
    if (sel === 'button:not([disabled])') return this.tagName === 'BUTTON' && !this.disabled;
    if (sel === '[tabindex]:not([tabindex="-1"])') return this.tabIndex >= 0;
    if (sel.startsWith('.')) return this.classList.contains(sel.slice(1));
    return this.tagName === sel.toUpperCase();
  }

  public closest(selector: string): FakeElement | null {
    let cur: FakeElement | null = this;
    while (cur !== null) {
      if (cur.matches(selector)) return cur;
      cur = cur.parentNode;
    }
    return null;
  }

  public querySelectorAll(selector: string): FakeElement[] {
    const parts = selector.split(',').map((s) => s.trim());
    const found: FakeElement[] = [];
    const walk = (node: FakeElement): void => {
      for (const child of node.children) {
        if (parts.some((p) => child.matches(p))) found.push(child);
        walk(child);
      }
    };
    walk(this);
    return found;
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

  public findAllByClass(token: string): FakeElement[] {
    return this.findAll((el) => el.classList.contains(token));
  }

  public getContext(kind: string): CanvasRenderingContext2D | null {
    if (this.tagName === 'CANVAS' && kind === '2d') return createNoopCanvasCtx();
    return null;
  }
}

interface InstalledDom {
  readonly host: FakeElement;
  readonly doc: { activeElement: FakeElement | null; createElement: (tag: string) => FakeElement };
  readonly windowListeners: ListenerEntry[];
  readonly dispatchWindowEvent: (type: string, payload?: Record<string, unknown>) => void;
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

  let nextRafId = 1;
  const win = {
    innerWidth: 1280,
    innerHeight: 720,
    devicePixelRatio: 1,
    requestAnimationFrame(cb: FrameRequestCallback): number {
      const id = nextRafId++;
      cb(0);
      return id;
    },
    cancelAnimationFrame(): void {},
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
    windowListeners,
    dispatchWindowEvent(type: string, payload: Record<string, unknown> = {}) {
      const ev = {
        type,
        defaultPrevented: false,
        preventDefault() {
          this.defaultPrevented = true;
        },
        stopPropagation() {},
        stopImmediatePropagation() {},
        ...payload,
      };
      for (const entry of [...windowListeners]) {
        if (entry.type === type) entry.listener(ev);
      }
    },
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

function sampleRelicOptions(): readonly RelicView[] {
  return CONTENT_PACK.relics.slice(0, 3).map((r) => ({
    id: r.id,
    name: r.name,
    category: r.category,
    upside: r.upsideSummary,
    downside: r.downsideSummary,
    charges: null,
    active: true,
  }));
}

// =============================================================================
// Task 1: Battle-Reward Modal Copy Adaptation (src/ui/shrineOfferModal.ts)
// =============================================================================

describe('R51-C Task 1: ShrineOfferModal battle-reward source copy adaptation & flat signature', () => {
  it('adapts badge, title, and subtitle for shrine (default), elite, and boss sources while preserving skip copy and updating on source-only switches with 0 JSON.stringify calls', () => {
    activeDom = installFakeDom();
    const onPick = vi.fn();
    const onSkip = vi.fn();
    const modal = mountShrineOfferModal(activeDom.host as unknown as HTMLElement, {
      onPick,
      onSkip,
    });

    const options = sampleRelicOptions();
    const stringifySpy = vi.spyOn(JSON, 'stringify');

    // 1. Default (omitted source) -> 100% identical existing shrine copy
    const defaultOffer: ShrineOfferView = {
      shrineId: 'offer-1',
      options,
    };
    modal.update(defaultOffer);

    const badgeEl = activeDom.host.findByClass('nc-shrine-badge')!;
    const titleEl = activeDom.host.findByClass('nc-shrine-title')!;
    const subtitleEl = activeDom.host.findByClass('nc-shrine-subtitle')!;
    const skipBtn = activeDom.host.findByClass('nc-shrine-skip-btn')!;
    const cardsRow = activeDom.host.findByClass('nc-shrine-cards')!;

    expect(badgeEl.textContent).toBe('祭坛启封 · 择一留用');
    expect(titleEl.textContent).toBe('古坛择遗');
    expect(subtitleEl.textContent).toBe('每件遗物皆含增益与代价，择一纳入行囊，或直接跳过以保稳妥。');
    expect(skipBtn.textContent).toBe('[0] / [S] / [Esc] 暂不取用（跳过）');

    const shrineCards = [...cardsRow.children];

    // Repeated identical call with explicit source: 'shrine' skips DOM rebuild (same effective source)
    modal.update({ ...defaultOffer, source: 'shrine' } as ShrineOfferView);
    expect(cardsRow.children).toEqual(shrineCards);
    expect(stringifySpy).not.toHaveBeenCalled();

    // 2. Switch to source: 'elite' with SAME shrineId & options -> signature invalidates and updates headers cleanly
    modal.update({ ...defaultOffer, source: 'elite' } as ShrineOfferView);
    expect(badgeEl.textContent).toBe('精锐战利 · 择一留用');
    expect(titleEl.textContent).toBe('精锐战利择遗');
    expect(subtitleEl.textContent).toBe('击败精锐异兽所得遗物，择一纳入行囊或跳过以保稳妥。');
    expect(skipBtn.textContent).toBe('[0] / [S] / [Esc] 暂不取用（跳过）');

    const eliteCards = [...cardsRow.children];
    expect(eliteCards[0]).not.toBe(shrineCards[0]);

    // Repeated identical elite update skips DOM rebuild
    modal.update({ ...defaultOffer, source: 'elite' } as ShrineOfferView);
    expect(cardsRow.children).toEqual(eliteCards);
    expect(stringifySpy).not.toHaveBeenCalled();

    // 3. Switch to source: 'boss' with SAME shrineId & options -> updates to boss headers cleanly
    modal.update({ ...defaultOffer, source: 'boss' } as ShrineOfferView);
    expect(badgeEl.textContent).toBe('镇守战利 · 择一留用');
    expect(titleEl.textContent).toBe('镇守秘藏择遗');
    expect(subtitleEl.textContent).toBe('踏破层中镇守所得秘宝，择一纳入行囊或跳过以保稳妥。');
    expect(skipBtn.textContent).toBe('[0] / [S] / [Esc] 暂不取用（跳过）');

    const bossCards = [...cardsRow.children];
    expect(bossCards[0]).not.toBe(eliteCards[0]);

    // 4. Switch back to default omitted source -> restores exact shrine copy cleanly
    modal.update(defaultOffer);
    expect(badgeEl.textContent).toBe('祭坛启封 · 择一留用');
    expect(titleEl.textContent).toBe('古坛择遗');
    expect(subtitleEl.textContent).toBe('每件遗物皆含增益与代价，择一纳入行囊，或直接跳过以保稳妥。');
    expect(stringifySpy).not.toHaveBeenCalled();

    // Source file strictly avoids JSON.stringify
    expect(readWorkspaceFile('src/ui/shrineOfferModal.ts')).not.toContain('JSON.stringify');

    modal.destroy();
  });
});

// =============================================================================
// Task 2: Screen #1 Visual Polish — Treasure Vault Equal-Height CTA Alignment
// =============================================================================

describe('R51-C Task 2: Treasure Vault equal-height card stretching & bottom CTA pixel alignment', () => {
  it('enforces align-items: stretch on .nc-vault-options, flex column height: 100% on .nc-vault-option, margin-bottom: auto on .nc-vault-downside, and margin-top: auto on .nc-vault-cta while preserving margin: 0 & compositor transitions', () => {
    const css = stripComments(readWorkspaceFile('src/ui/styles.css'));

    const optionsRule = extractStandaloneRuleBlock(css, '.nc-vault-options');
    expect(optionsRule).toMatch(/align-items:\s*stretch/);
    expect(optionsRule).toMatch(/grid-template-columns:\s*repeat\(\s*2\s*,\s*minmax\(\s*0\s*,\s*1fr\s*\)\s*\)/);

    const optionRule = extractStandaloneRuleBlock(css, '.nc-vault-option');
    expect(optionRule).toMatch(/display:\s*flex/);
    expect(optionRule).toMatch(/flex-direction:\s*column/);
    expect(optionRule).toMatch(/align-items:\s*stretch/);
    expect(optionRule).toMatch(/width:\s*100%/);
    expect(optionRule).toMatch(/height:\s*100%/);

    // Compositor-only transition contract preserved
    const optionTransition = /transition:\s*([^;]+);/.exec(optionRule)?.[1] ?? '';
    expect(optionTransition.length).toBeGreaterThan(0);
    expect(optionTransition).not.toMatch(/\b(all|border-color|background-color|box-shadow|color|padding|height|width)\b/i);

    const downsideRule = extractStandaloneRuleBlock(css, '.nc-vault-downside');
    expect(downsideRule).toMatch(/\bmargin:\s*0\b/);
    expect(downsideRule).toMatch(/margin-bottom:\s*auto/);
    expect(downsideRule).toMatch(/flex:\s*1\s+0\s+auto/);
    expect(downsideRule).toMatch(/border:\s*1px\s+dashed\s+var\(--nc-danger-coral\)/);

    const ctaRule = extractStandaloneRuleBlock(css, '.nc-vault-cta');
    expect(ctaRule).toMatch(/margin-top:\s*auto/);
    expect(ctaRule).toMatch(/width:\s*100%/);
    expect(ctaRule).toMatch(/flex-shrink:\s*0/);
  });

  it('renders balanced plunder & skim option structure with aligned child order and truthful common-pool tradeoff copy', () => {
    activeDom = installFakeDom();
    const modal = mountVaultOfferModal(activeDom.host as unknown as HTMLElement, {
      onChoose: vi.fn(),
    });

    const prompt: VaultPromptView = {
      vaultId: 'vault_f2_0',
      floor: 2,
      floorHostility: 12,
      plunderHostilityAfter: 20,
      alertRadius: 9,
      nearbyAlertableCount: 3,
      hasUnownedHighTierRelic: true,
      hasUnownedCommonRelic: true,
      plunderFallbackTotalHeal: 0,
      skimFallbackHeal: 0,
    };

    modal.update(prompt);
    const plunderBtn = activeDom.host.findByClass('nc-vault-option--plunder')!;
    const skimBtn = activeDom.host.findByClass('nc-vault-option--skim')!;

    // Identical 5-slot vertical child cadence on both cards
    const expectedClasses = [
      'nc-vault-option-head',
      'nc-vault-option-name',
      'nc-vault-upside',
      'nc-vault-downside',
      'nc-vault-cta',
    ];
    expect(plunderBtn.children.map((c) => c.className.split(/\s+/)[0])).toEqual(expectedClasses);
    expect(skimBtn.children.map((c) => c.className.split(/\s+/)[0])).toEqual(expectedClasses);

    // Balanced skim tradeoff copy preserves 零敌意 and reflects common-pool tradeoff cleanly
    const skimDownside = skimBtn.findByClass('nc-vault-downside')!;
    expect(skimDownside.textContent).toContain('零敌意');
    expect(skimDownside.textContent).toContain('启封后宝匣即空');
    expect(skimDownside.textContent).toContain('仅取偏匣常品而不启主匣稀珍');

    // When common relics are exhausted, omits common-only restriction truthfully
    modal.update({ ...prompt, hasUnownedCommonRelic: false });
    const skimDownsideFallback = activeDom.host
      .findByClass('nc-vault-option--skim')!
      .findByClass('nc-vault-downside')!;
    expect(skimDownsideFallback.textContent).toBe('▼ 权衡：零敌意增幅、不惊动周边异兽；启封后宝匣即空。');

    modal.destroy();
  });
});

// =============================================================================
// Task 3: Screen #2 Visual Polish — Base Camp 12-Beast Roster Bottom Scroll Cue
// =============================================================================

describe('R51-C Task 3: Base Camp right-column 12-beast roster bottom scroll cue', () => {
  it('mounts .nc-basecamp-roster-scroll-cue right below .nc-basecamp-roster-grid, toggles visibility purely from scroll geometry on update/scroll/filter/resize, and cleans up all listeners on destroy', () => {
    activeDom = installFakeDom();
    const view = createPreviewBaseCampView();
    const ctrl = mountBaseCampOverlay(activeDom.host as unknown as HTMLElement, {
      onToggleStarter: vi.fn(),
      onStartRun: vi.fn(),
    });

    const rosterCol = activeDom.host.findByClass('nc-basecamp-roster-col')!;
    const squadCol = activeDom.host.findByClass('nc-basecamp-squad-col')!;
    const rosterGrid = activeDom.host.findByClass('nc-basecamp-roster-grid')!;
    const scrollCue = activeDom.host.findByClass('nc-basecamp-roster-scroll-cue')!;

    expect(scrollCue).not.toBeNull();
    expect(scrollCue.textContent).toBe('↓ 下滑查看更多夜兽');
    expect(scrollCue.getAttribute('aria-hidden')).toBe('true');
    expect(scrollCue.parentNode).toBe(rosterCol);
    expect(rosterCol.children.indexOf(scrollCue)).toBe(rosterCol.children.indexOf(rosterGrid) + 1);
    // Must stay completely separate from left squad column / embark bar
    expect(squadCol.contains(scrollCue)).toBe(false);

    // 1. Default stub where scrollHeight === clientHeight (1920x1080 fit) -> hidden
    rosterGrid.scrollHeight = 420;
    rosterGrid.clientHeight = 420;
    rosterGrid.scrollTop = 0;
    ctrl.update(view, { reducedMotion: true });
    expect(scrollCue.hidden).toBe(true);

    // 2. Overflow at 1280x720 (scrollHeight > clientHeight + 12, scrollTop = 0) -> visible
    rosterGrid.scrollHeight = 760;
    rosterGrid.clientHeight = 430;
    rosterGrid.scrollTop = 0;
    ctrl.update(null);
    ctrl.update(view, { reducedMotion: true });
    expect(scrollCue.hidden).toBe(false);

    // 3. Scrolled midway (still > 4px below bottom) -> stays visible
    rosterGrid.scrollTop = 200;
    rosterGrid.dispatch('scroll');
    expect(scrollCue.hidden).toBe(false);

    // 4. Scrolled to bottom (scrollTop + clientHeight >= scrollHeight - 4) -> auto-hides!
    rosterGrid.scrollTop = 326; // 326 + 430 = 756 === 760 - 4
    rosterGrid.dispatch('scroll');
    expect(scrollCue.hidden).toBe(true);

    // 5. Scrolled back up -> re-appears!
    rosterGrid.scrollTop = 120;
    rosterGrid.dispatch('scroll');
    expect(scrollCue.hidden).toBe(false);

    // 6. Filter change where filtered cards fit in viewport -> auto-hides!
    const unlockedFilterBtn = activeDom.host.findAll(
      (el) => el.dataset.filterKind === 'availability' && el.dataset.filterValue === 'unlocked',
    )[0]!;
    rosterGrid.scrollHeight = 360;
    rosterGrid.clientHeight = 430;
    unlockedFilterBtn.click();
    expect(rosterGrid.scrollTop).toBe(0);
    expect(scrollCue.hidden).toBe(true);

    // 7. Filter back to 'all' where 12 cards overflow again -> re-shows!
    const allFilterBtn = activeDom.host.findAll(
      (el) => el.dataset.filterKind === 'availability' && el.dataset.filterValue === 'all',
    )[0]!;
    rosterGrid.scrollHeight = 760;
    rosterGrid.clientHeight = 430;
    allFilterBtn.click();
    expect(scrollCue.hidden).toBe(false);

    // 8. Window resize expands viewport to 1080p where all cards fit -> auto-hides!
    rosterGrid.scrollHeight = 760;
    rosterGrid.clientHeight = 760;
    activeDom.dispatchWindowEvent('resize');
    expect(scrollCue.hidden).toBe(true);

    // 9. Update(null) hides cue and detaches scroll listener cleanly
    rosterGrid.scrollHeight = 760;
    rosterGrid.clientHeight = 430;
    activeDom.dispatchWindowEvent('resize');
    expect(scrollCue.hidden).toBe(false);
    ctrl.update(null);
    expect(scrollCue.hidden).toBe(true);
    expect(rosterGrid.listeners.filter((l) => l.type === 'scroll')).toHaveLength(0);

    // 10. Re-opening attaches scroll listener and destroy removes scroll listener + all window listeners cleanly
    ctrl.update(view, { reducedMotion: true });
    expect(rosterGrid.listeners.some((l) => l.type === 'scroll')).toBe(true);
    ctrl.destroy();
    expect(rosterGrid.listeners.filter((l) => l.type === 'scroll')).toHaveLength(0);
    expect(activeDom.windowListeners).toHaveLength(0);
  });

  it('styles .nc-basecamp-roster-scroll-cue as non-interactive >= 12px bar with zero blur and WCAG contrast >= 7:1 across Normal, Protanopia, and Deuteranopia', () => {
    const css = stripComments(readWorkspaceFile('src/ui/styles.css'));
    const cueRule = extractStandaloneRuleBlock(css, '.nc-basecamp-roster-scroll-cue');
    expect(cueRule.length).toBeGreaterThan(0);
    expect(cueRule).toMatch(/position:\s*absolute/);
    expect(cueRule).toMatch(/left:\s*0\b/);
    expect(cueRule).toMatch(/right:\s*0\b/);
    expect(cueRule).toMatch(/bottom:\s*0\b/);
    expect(cueRule).toMatch(/z-index:\s*2\b/);
    expect(cueRule).toMatch(/pointer-events:\s*none/);
    expect(cueRule).toMatch(/user-select:\s*none/);
    expect(cueRule).toMatch(/font-size:\s*var\(--nc-fs-xs\)/);
    expect(cueRule).toMatch(/height:\s*24px/);
    expect(cueRule).not.toMatch(/backdrop-filter/i);

    const bgDecl = /background:\s*([^;]+);/.exec(cueRule)?.[1] ?? '';
    const fgDecl = /color:\s*([^;]+);/.exec(cueRule)?.[1] ?? '';
    expect(bgDecl.length).toBeGreaterThan(0);
    expect(fgDecl.length).toBeGreaterThan(0);

    const bgAbyss = resolveCssHexVar(css, '--nc-bg-abyss');
    const effectiveBg = resolveCssColorDecl(css, bgDecl, bgAbyss);
    const effectiveFg = resolveCssColorDecl(css, fgDecl, effectiveBg);

    expect(contrastRatio(effectiveFg, effectiveBg)).toBeGreaterThanOrEqual(7.0);
    expect(
      contrastRatio(
        simulateProtanopiaMachado2009(effectiveFg),
        simulateProtanopiaMachado2009(effectiveBg),
      ),
    ).toBeGreaterThanOrEqual(7.0);
    expect(
      contrastRatio(
        simulateDeuteranopiaMachado2009(effectiveFg),
        simulateDeuteranopiaMachado2009(effectiveBg),
      ),
    ).toBeGreaterThanOrEqual(7.0);
  });
});

// =============================================================================
// Task 4: Screen #3 CSS Support — Pact Replace `[0] 仅结契入谱` Button Styling
// =============================================================================

describe('R51-C Task 4: Full-Party Pact Replace footer & .nc-pact-replace-codex-btn styling', () => {
  it('styles .nc-pact-replace-footer flex wrap layout and .nc-pact-replace-codex-btn jade/teal CTA with high contrast, >= 12px font, crisp hover/focus ring, and 1024x640 compact support', () => {
    const css = stripComments(readWorkspaceFile('src/ui/styles.css'));

    const footerRule = extractStandaloneRuleBlock(css, '.nc-pact-replace-footer');
    expect(footerRule).toMatch(/display:\s*flex/);
    expect(footerRule).toMatch(/flex-wrap:\s*wrap/);
    expect(footerRule).toMatch(/align-items:\s*center/);
    expect(footerRule).toMatch(/justify-content:\s*space-between/);
    expect(footerRule).toMatch(/gap:\s*10px/);

    const codexBtnRule = extractStandaloneRuleBlock(css, '.nc-pact-replace-codex-btn');
    expect(codexBtnRule.length).toBeGreaterThan(0);
    expect(codexBtnRule).toMatch(/background:\s*rgba\(\s*35\s*,\s*78\s*,\s*82\s*,\s*0?\.56\s*\)/);
    expect(codexBtnRule).toMatch(/border:\s*1px\s+solid\s+var\(--nc-jade-bright\)/);
    expect(codexBtnRule).toMatch(/color:\s*var\(--nc-text-primary\)/);
    expect(codexBtnRule).toMatch(/font-size:\s*var\(--nc-fs-(?:sm|xs|base)\)/);

    // Crisp hover & focus-visible ring
    expect(css).toMatch(/\.nc-pact-replace-codex-btn:hover(?::not\(:disabled\))?\s*\{[^}]*border-color:\s*var\(--nc-amber-bright\)/);
    expect(css).toMatch(/\.nc-pact-replace-codex-btn:focus-visible[\s\S]*?outline:\s*2px\s+solid\s+var\(--nc-amber-bright\)/);

    // High contrast verification (>= 10:1 Normal, sRGB Protanopia/Deuteranopia, Machado Deuteranopia; >= 9.5:1 Machado Protanopia over card indigo, >= 10:1 over ink-deep)
    const bgDecl = /background:\s*([^;]+);/.exec(codexBtnRule)?.[1] ?? '';
    const fgDecl = /color:\s*([^;]+);/.exec(codexBtnRule)?.[1] ?? '';
    const bgIndigo = resolveCssHexVar(css, '--nc-bg-indigo');
    const inkDeep = resolveCssHexVar(css, '--nc-ink-deep');

    const effBgIndigo = resolveCssColorDecl(css, bgDecl, bgIndigo);
    const effFg = resolveCssColorDecl(css, fgDecl, effBgIndigo);
    expect(contrastRatio(effFg, effBgIndigo)).toBeGreaterThanOrEqual(10.0);
    expect(
      contrastRatio(simulateProtanopiaSrgb(effFg), simulateProtanopiaSrgb(effBgIndigo)),
    ).toBeGreaterThanOrEqual(10.0);
    expect(
      contrastRatio(simulateDeuteranopiaSrgb(effFg), simulateDeuteranopiaSrgb(effBgIndigo)),
    ).toBeGreaterThanOrEqual(10.0);
    expect(
      contrastRatio(
        simulateDeuteranopiaMachado2009(effFg),
        simulateDeuteranopiaMachado2009(effBgIndigo),
      ),
    ).toBeGreaterThanOrEqual(10.0);
    expect(
      contrastRatio(
        simulateProtanopiaMachado2009(effFg),
        simulateProtanopiaMachado2009(effBgIndigo),
      ),
    ).toBeGreaterThanOrEqual(9.5);

    const effBgInk = resolveCssColorDecl(css, bgDecl, inkDeep);
    expect(contrastRatio(effFg, effBgInk)).toBeGreaterThanOrEqual(10.0);
    expect(
      contrastRatio(
        simulateProtanopiaMachado2009(effFg),
        simulateProtanopiaMachado2009(effBgInk),
      ),
    ).toBeGreaterThanOrEqual(10.0);
    expect(
      contrastRatio(
        simulateDeuteranopiaMachado2009(effFg),
        simulateDeuteranopiaMachado2009(effBgInk),
      ),
    ).toBeGreaterThanOrEqual(10.0);

    // Compact 1024x640 breakpoint support cascades AFTER @media (max-height: 780px)
    const lastH780 = css.lastIndexOf('@media (max-height: 780px)');
    const blocks1240 = extractAllMediaBlocks(
      css,
      /@media\s*\(\s*max-width:\s*1240px\s*\)\s*,\s*\(\s*max-height:\s*680px\s*\)/,
    );
    const post780Compact = blocks1240
      .filter((b) => b.index > lastH780)
      .map((b) => b.body)
      .join('\n');
    expect(post780Compact).toContain('.nc-pact-replace-codex-btn');
    expect(post780Compact).toContain('.nc-pact-replace-footer');
  });
});

// =============================================================================
// Strict CSS & Source Redlines Across All Owned Files
// =============================================================================

describe('R51-C Redlines: zero blur, zero pure hex, >= 12px font floor, balanced braces, cascade order & zero forbidden terms', () => {
  it('enforces every CSS and originality invariant across all R51-C owned files', () => {
    const rawCss = readWorkspaceFile('src/ui/styles.css');
    const css = stripComments(rawCss);

    // 1. Zero backdrop-filter: blur() and zero -webkit-backdrop-filter
    expect(css).not.toMatch(/backdrop-filter:\s*blur\s*\(/i);
    expect(css).not.toMatch(/-webkit-backdrop-filter\s*:/i);

    // 2. Zero pure white/black hex literals
    expect(css).not.toMatch(/#(?:000000|ffffff)\b/i);
    expect(css).not.toMatch(/#(?:000|fff)(?![0-9a-f])/i);

    // 3. Strict >= 12px font floor
    for (const m of css.matchAll(/font-size:\s*(\d+(?:\.\d+)?)px/gi)) {
      expect(Number.parseFloat(m[1] ?? '0')).toBeGreaterThanOrEqual(VIEWPORT.minFontPx);
    }

    // 4. All CSS custom properties defined
    const definedVars = new Set(Array.from(css.matchAll(/(--nc-[a-z0-9-]+)\s*:/gi), (m) => m[1]));
    for (const m of css.matchAll(/var\(\s*(--nc-[a-z0-9-]+)\s*[,)]/gi)) {
      expect(definedVars.has(m[1]!), `Undefined CSS var ${m[1]}`).toBe(true);
    }

    // 5. Balanced braces
    let depth = 0;
    for (let i = 0; i < css.length; i += 1) {
      if (css[i] === '{') depth += 1;
      else if (css[i] === '}') depth -= 1;
      expect(depth, `Unmatched closing brace at offset ${i}`).toBeGreaterThanOrEqual(0);
    }
    expect(depth, 'Unclosed opening brace in styles.css').toBe(0);

    // 6. Media query cascade invariants
    const lastH780 = css.lastIndexOf('@media (max-height: 780px)');
    const firstH660 = css.indexOf('@media (max-height: 660px)');
    expect(lastH780).toBeGreaterThan(-1);
    expect(firstH660).toBeGreaterThan(lastH780);

    // Preserve exact r19-ui-visual-polish.test.ts:274 selector order
    const idx1440 = rawCss.search(/@media\s*\(\s*max-width:\s*1440px\s*\)\s*,\s*\(\s*max-height:\s*780px\s*\)/);
    const idx1120Search = rawCss.indexOf(
      '@media (max-width: 1120px), (max-height: 680px) {\n  .nc-codex-search-input',
    );
    expect(idx1440).toBeGreaterThan(-1);
    expect(idx1120Search).toBeGreaterThan(idx1440);

    // 7. Zero forbidden terms & zero pure white/black hex across all owned files
    const ownedFiles = [
      'src/ui/shrineOfferModal.ts',
      'src/ui/vaultOfferModal.ts',
      'src/ui/baseCampOverlay.ts',
      'src/ui/styles.css',
      'tests/r51-top3-modals-and-battle-reward-ui.test.ts',
    ] as const;
    for (const rel of ownedFiles) {
      const src = readWorkspaceFile(rel);
      const cleaned = rel.endsWith('.css') ? stripComments(src) : src;
      expect(findForbiddenTerm(cleaned), `Forbidden term in ${rel}`).toBeNull();
      expect(cleaned, `Pure hex in ${rel}`).not.toMatch(/#(?:000000|ffffff)\b/i);
    }
  });
});
