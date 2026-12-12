import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mountAltarOfferModal, type AltarOfferModalView } from '../src/ui/altarOfferModal';
import { mountHud } from '../src/ui/hud';
import { mountPactReplaceModal, type PactReplaceRequest } from '../src/ui/pactReplaceModal';
import { mountSanctuaryModal } from '../src/ui/sanctuaryModal';
import { mountVaultOfferModal } from '../src/ui/vaultOfferModal';
import { createPreviewViewModelSource } from '../src/ui/previewAdapter';
import type { SanctuaryPromptView, VaultPromptView } from '../src/ui/viewModel';

function readRepoFile(relPath: string): string {
  return readFileSync(resolve(process.cwd(), relPath), 'utf8');
}

function stripCssComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, '');
}

function extractMediaBlock(css: string, headerPattern: RegExp): string {
  const m = headerPattern.exec(css);
  if (!m) return '';
  const openIdx = css.indexOf('{', m.index);
  if (openIdx < 0) return '';
  let depth = 0;
  for (let i = openIdx; i < css.length; i += 1) {
    const ch = css[i];
    if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) return css.slice(openIdx + 1, i);
    }
  }
  return '';
}

function extractStandaloneRuleBlock(css: string, selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`(?:^|[}\\n])\\s*${escaped}\\s*\\{([^}]*)\\}`, 'g');
  let last = '';
  let match: RegExpExecArray | null;
  while ((match = re.exec(css)) !== null) {
    last = match[1] ?? '';
  }
  return last;
}

function parseHexColor(hex: string): [number, number, number] {
  const clean = hex.replace('#', '').trim();
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  return [r, g, b];
}

function blendRgbaOverRgb(
  fg: [number, number, number],
  alpha: number,
  bg: [number, number, number],
): [number, number, number] {
  return [
    Math.round(fg[0] * alpha + bg[0] * (1 - alpha)),
    Math.round(fg[1] * alpha + bg[1] * (1 - alpha)),
    Math.round(fg[2] * alpha + bg[2] * (1 - alpha)),
  ];
}

function relativeLuminance([r, g, b]: [number, number, number]): number {
  const toLin = (c: number): number => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * toLin(r) + 0.7152 * toLin(g) + 0.0722 * toLin(b);
}

function contrastRatio(a: [number, number, number], b: [number, number, number]): number {
  const l1 = relativeLuminance(a);
  const l2 = relativeLuminance(b);
  const hi = Math.max(l1, l2);
  const lo = Math.min(l1, l2);
  return (hi + 0.05) / (lo + 0.05);
}

class FakeClassList {
  private readonly tokens = new Set<string>();

  public add(...names: string[]): void {
    for (const n of names) {
      if (n.trim().length > 0) this.tokens.add(n.trim());
    }
  }

  public remove(...names: string[]): void {
    for (const n of names) this.tokens.delete(n.trim());
  }

  public toggle(name: string, force?: boolean): boolean {
    const key = name.trim();
    if (force === true) {
      this.tokens.add(key);
      return true;
    }
    if (force === false) {
      this.tokens.delete(key);
      return false;
    }
    if (this.tokens.has(key)) {
      this.tokens.delete(key);
      return false;
    }
    this.tokens.add(key);
    return true;
  }

  public contains(name: string): boolean {
    return this.tokens.has(name.trim());
  }

  public setFromString(raw: string): void {
    this.tokens.clear();
    for (const part of raw.split(/\s+/)) {
      if (part.length > 0) this.tokens.add(part);
    }
  }

  public toString(): string {
    return Array.from(this.tokens).join(' ');
  }
}

class FakeElement {
  public readonly tagName: string;
  public readonly nodeType = 1;
  public readonly classList = new FakeClassList();
  public readonly style: Record<string, string> = {};
  public readonly dataset: Record<string, string> = {};
  public readonly children: FakeElement[] = [];
  public parentNode: FakeElement | null = null;
  public hidden = false;
  public disabled = false;
  public tabIndex = -1;
  public title = '';
  public type = '';
  public value = '';
  public scrollTop = 0;
  public scrollLeft = 0;
  public scrollWidth = 0;
  public clientWidth = 0;
  public scrollHeight = 0;
  public clientHeight = 0;
  public closestCallCount = 0;
  private ownText = '';
  private readonly attrs = new Map<string, string>();
  private readonly listeners = new Map<string, Set<(ev: unknown) => void>>();
  public readonly ownerDocument: FakeDocument;

  public constructor(tag: string, ownerDocument: FakeDocument) {
    this.tagName = tag.toUpperCase();
    this.ownerDocument = ownerDocument;
  }

  public get parentElement(): FakeElement | null {
    return this.parentNode;
  }

  public get isConnected(): boolean {
    let cur: FakeElement | null = this;
    let hops = 0;
    while (cur && hops < 64) {
      if (cur === this.ownerDocument.body || cur === this.ownerDocument.documentElement) {
        return true;
      }
      cur = cur.parentNode;
      hops += 1;
    }
    return false;
  }

  public get className(): string {
    return this.classList.toString();
  }

  public set className(val: string) {
    this.classList.setFromString(val);
  }

  public get textContent(): string {
    if (this.children.length === 0) return this.ownText;
    return this.ownText + this.children.map((c) => c.textContent).join('');
  }

  public set textContent(val: string) {
    this.ownText = String(val ?? '');
    for (const c of this.children) c.parentNode = null;
    this.children.length = 0;
  }

  public setAttribute(name: string, value: string): void {
    this.attrs.set(name, String(value));
  }

  public getAttribute(name: string): string | null {
    return this.attrs.get(name) ?? null;
  }

  public removeAttribute(name: string): void {
    this.attrs.delete(name);
  }

  public appendChild(child: FakeElement): FakeElement {
    if (child.parentNode) {
      const idx = child.parentNode.children.indexOf(child);
      if (idx >= 0) child.parentNode.children.splice(idx, 1);
    }
    child.parentNode = this;
    this.children.push(child);
    return child;
  }

  public removeChild(child: FakeElement): FakeElement {
    const idx = this.children.indexOf(child);
    if (idx >= 0) {
      this.children.splice(idx, 1);
      child.parentNode = null;
    }
    return child;
  }

  public remove(): void {
    if (this.parentNode) {
      this.parentNode.removeChild(this);
    }
  }

  public replaceChildren(...nodes: FakeElement[]): void {
    for (const c of this.children) c.parentNode = null;
    this.children.length = 0;
    this.ownText = '';
    for (const n of nodes) this.appendChild(n);
  }

  public contains(other: unknown): boolean {
    let cur = other as FakeElement | null;
    let hops = 0;
    while (cur && hops < 64) {
      if (cur === this) return true;
      cur = cur.parentNode;
      hops += 1;
    }
    return false;
  }

  public matches(selector: string): boolean {
    if (selector === '[role="dialog"]') return this.getAttribute('role') === 'dialog';
    if (selector === '[hidden]') return this.hidden || this.getAttribute('hidden') !== null;
    if (selector === '[contenteditable]') return this.getAttribute('contenteditable') !== null;
    if (selector.includes('[contenteditable="false"]')) {
      const attr = this.getAttribute('contenteditable');
      if (attr === null) return false;
      const norm = attr.trim().toLowerCase();
      return norm === '' || norm === 'true' || norm === 'plaintext-only' || norm === 'false';
    }
    if (selector.includes('contenteditable')) {
      const attr = this.getAttribute('contenteditable');
      return attr !== null && attr.toLowerCase() !== 'false';
    }
    return false;
  }

  public closest(selector: string): FakeElement | null {
    this.closestCallCount += 1;
    let cur: FakeElement | null = this;
    let hops = 0;
    while (cur && hops < 64) {
      if (cur.matches(selector)) return cur;
      cur = cur.parentNode;
      hops += 1;
    }
    return null;
  }

  public querySelectorAll(selector: string): FakeElement[] {
    const out: FakeElement[] = [];
    const visit = (node: FakeElement): void => {
      for (const c of node.children) {
        if (c.matches(selector)) out.push(c);
        visit(c);
      }
    };
    visit(this);
    return out;
  }

  public addEventListener(type: string, fn: (ev: unknown) => void): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(fn);
  }

  public removeEventListener(type: string, fn: (ev: unknown) => void): void {
    this.listeners.get(type)?.delete(fn);
  }

  public dispatchEvent(ev: { type: string; target?: unknown; [k: string]: unknown }): boolean {
    const set = this.listeners.get(ev.type);
    if (!set) return true;
    for (const fn of Array.from(set)) fn(ev);
    return true;
  }

  public focus(): void {
    this.ownerDocument.activeElement = this;
  }

  public blur(): void {
    if (this.ownerDocument.activeElement === this) {
      this.ownerDocument.activeElement = this.ownerDocument.body;
    }
  }

  public getContext(): Record<string, unknown> {
    return new Proxy(
      {},
      {
        get: (_target, prop) => {
          if (prop === 'measureText') return () => ({ width: 20 });
          if (prop === 'createLinearGradient' || prop === 'createRadialGradient') {
            return () => ({ addColorStop: () => undefined });
          }
          return () => undefined;
        },
      },
    );
  }

  public getBoundingClientRect(): { left: number; right: number; top: number; bottom: number; width: number; height: number } {
    return { left: 0, right: this.clientWidth, top: 0, bottom: this.clientHeight, width: this.clientWidth, height: this.clientHeight };
  }

  public findByClass(cls: string): FakeElement | null {
    if (this.classList.contains(cls)) return this;
    for (const c of this.children) {
      const hit = c.findByClass(cls);
      if (hit) return hit;
    }
    return null;
  }

  public findAllByClass(cls: string): FakeElement[] {
    const out: FakeElement[] = [];
    const visit = (node: FakeElement): void => {
      if (node.classList.contains(cls)) out.push(node);
      for (const c of node.children) visit(c);
    };
    visit(this);
    return out;
  }
}

class FakeDocument {
  public readonly documentElement: FakeElement;
  public readonly body: FakeElement;
  public activeElement: FakeElement | null;
  private readonly listeners = new Map<string, Set<(ev: unknown) => void>>();

  public constructor() {
    this.documentElement = new FakeElement('html', this);
    this.body = new FakeElement('body', this);
    this.documentElement.appendChild(this.body);
    this.activeElement = this.body;
  }

  public createElement(tag: string): FakeElement {
    return new FakeElement(tag, this);
  }

  public querySelectorAll(selector: string): FakeElement[] {
    return this.body.querySelectorAll(selector);
  }

  public addEventListener(type: string, fn: (ev: unknown) => void): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(fn);
  }

  public removeEventListener(type: string, fn: (ev: unknown) => void): void {
    this.listeners.get(type)?.delete(fn);
  }
}

interface FakeDomHandle {
  readonly doc: FakeDocument;
  readonly host: FakeElement;
  readonly dispatchWindowKey: (key: string, target?: unknown) => { defaultPrevented: boolean };
  readonly restore: () => void;
}

function installFakeDom(): FakeDomHandle {
  const prevDoc = globalThis.document;
  const prevWin = globalThis.window;
  const doc = new FakeDocument();
  const host = doc.createElement('div');
  doc.body.appendChild(host);

  const winListeners = new Map<string, Set<(ev: unknown) => void>>();
  const fakeWin = {
    document: doc,
    innerWidth: 1280,
    innerHeight: 720,
    devicePixelRatio: 1,
    addEventListener: (type: string, fn: (ev: unknown) => void) => {
      let set = winListeners.get(type);
      if (!set) {
        set = new Set();
        winListeners.set(type, set);
      }
      set.add(fn);
    },
    removeEventListener: (type: string, fn: (ev: unknown) => void) => {
      winListeners.get(type)?.delete(fn);
    },
    requestAnimationFrame: (cb: (ts: number) => void) => {
      cb(16);
      return 1;
    },
    cancelAnimationFrame: () => undefined,
    getComputedStyle: () => ({
      display: 'block',
      visibility: 'visible',
      zIndex: 'auto',
      position: 'static',
      opacity: '1',
    }),
  };

  Object.defineProperty(globalThis, 'document', { value: doc, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'window', { value: fakeWin, configurable: true, writable: true });

  return {
    doc,
    host,
    dispatchWindowKey: (key: string, target?: unknown) => {
      let defaultPrevented = false;
      const ev = {
        type: 'keydown',
        key,
        target: target ?? doc.body,
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        repeat: false,
        get defaultPrevented() {
          return defaultPrevented;
        },
        preventDefault: () => {
          defaultPrevented = true;
        },
        stopPropagation: () => undefined,
        stopImmediatePropagation: () => undefined,
      };
      for (const fn of Array.from(winListeners.get('keydown') ?? [])) {
        fn(ev);
      }
      return { defaultPrevented };
    },
    restore: () => {
      Object.defineProperty(globalThis, 'document', { value: prevDoc, configurable: true, writable: true });
      Object.defineProperty(globalThis, 'window', { value: prevWin, configurable: true, writable: true });
    },
  };
}

let activeDom: FakeDomHandle | null = null;

afterEach(() => {
  activeDom?.restore();
  activeDom = null;
});

describe('R69-B7Y: Top-3 16781 Visual UX Fixes, [R111-Play-2] Polish & R109 P2 Micro-Fixes', () => {
  it('1. [V6-R112-A Top #1 + R112 P1-2/P1-3] offsets 720p explore 2-col downside ledger clear of minimap, adds amber scrollbar thumb, and measures real scrollability for scroll hint', () => {
    const css = stripCssComments(readRepoFile('src/ui/styles.css'));

    // 720p 2-col explore downside ledger offset clear of minimap (>=1121px: right:212px; 1001..1120px: right:184px)
    const block1121 = extractMediaBlock(
      css,
      /@media\s*\(\s*min-width:\s*1121px\s*\)\s*and\s*\(\s*min-height:\s*681px\s*\)\s*and\s*\(\s*max-height:\s*780px\s*\)/,
    );
    expect(block1121.length, 'Missing >=1121px 720p explore downside ledger minimap-clearance media block').toBeGreaterThan(0);
    const grid1121 = extractStandaloneRuleBlock(
      block1121,
      '.nc-binding-bar[hidden] + .nc-bottom-dock .nc-relic-popover.nc-relic-popover--downside-ledger.nc-relic-popover--downside-grid',
    );
    expect(grid1121).toMatch(/right:\s*212px/);
    expect(grid1121).toMatch(/width:\s*min\(\s*680px\s*,\s*calc\(\s*100vw\s*-\s*244px\s*\)\s*\)/);
    expect(grid1121).toMatch(/max-height:\s*294px/);

    const block1440Short = extractMediaBlock(
      css,
      /@media\s*\(\s*min-width:\s*1440px\s*\)\s*and\s*\(\s*min-height:\s*681px\s*\)\s*and\s*\(\s*max-height:\s*780px\s*\)/,
    );
    expect(block1440Short.length, 'Missing >=1440px short-wide explore downside ledger minimap-clearance media block').toBeGreaterThan(0);
    const grid1440Short = extractStandaloneRuleBlock(
      block1440Short,
      '.nc-binding-bar[hidden] + .nc-bottom-dock .nc-relic-popover.nc-relic-popover--downside-ledger.nc-relic-popover--downside-grid',
    );
    expect(grid1440Short).toMatch(/right:\s*238px/);
    expect(grid1440Short).toMatch(/width:\s*min\(\s*680px\s*,\s*calc\(\s*100vw\s*-\s*270px\s*\)\s*\)/);
    expect(grid1440Short).toMatch(/max-height:\s*294px/);

    const block1001 = extractMediaBlock(
      css,
      /@media\s*\(\s*min-width:\s*1001px\s*\)\s*and\s*\(\s*max-width:\s*1120px\s*\)\s*and\s*\(\s*min-height:\s*681px\s*\)\s*and\s*\(\s*max-height:\s*780px\s*\)/,
    );
    expect(block1001.length, 'Missing 1001..1120px 720p explore downside ledger minimap-clearance media block').toBeGreaterThan(0);
    const grid1001 = extractStandaloneRuleBlock(
      block1001,
      '.nc-binding-bar[hidden] + .nc-bottom-dock .nc-relic-popover.nc-relic-popover--downside-ledger.nc-relic-popover--downside-grid',
    );
    expect(grid1001).toMatch(/right:\s*184px/);
    expect(grid1001).toMatch(/max-height:\s*294px/);

    // Amber scrollbar thumb placed AFTER shared #3A4A6B scrollbar block for downside ledger & codex panes
    const sharedThumbIdx = css.indexOf('background: #3A4A6B;');
    expect(sharedThumbIdx).toBeGreaterThan(0);
    const afterShared = css.slice(sharedThumbIdx);
    expect(afterShared).toMatch(
      /\.nc-downside-ledger-list::-webkit-scrollbar-thumb[\s\S]*?\{[^}]*background:\s*var\(--nc-amber-primary\)/,
    );
    expect(afterShared).toMatch(
      /\.nc-downside-ledger-list::-webkit-scrollbar-thumb:hover[\s\S]*?\{[^}]*background:\s*var\(--nc-amber-bright\)/,
    );
    expect(afterShared).toMatch(
      /\.nc-downside-ledger-list\s*\{[^}]*scrollbar-color:\s*var\(--nc-amber-primary\)\s+var\(--nc-ink-deep\)/,
    );

    // HUD runtime: unmeasured fallback uses count>=7, measured DOM truthfully reflects scrollHeight > clientHeight across battle (4 items overflow) & 1080p (7 items fit)
    activeDom = installFakeDom();
    const hud = mountHud(activeDom.host as unknown as HTMLElement);
    try {
      const baseSnap = createPreviewViewModelSource().getSnapshot();
      const makeRelics = (n: number) =>
        Array.from({ length: n }, (_, i) => ({
          id: `r-${i}`,
          name: `双刃器${i + 1}`,
          category: 'combat' as const,
          charges: null,
          active: true,
          upside: '增益测试',
          downside: `每回合开始损失 ${i + 2} 点气血并降低闪避`,
          synergyTags: [],
        }));

      hud.update({ ...baseSnap, phase: 'explore', relics: makeRelics(6) });
      const pill = activeDom.host.findByClass('nc-relic-downside-badge')!;
      pill.dispatchEvent({ type: 'click', target: pill });
      const popFoot = activeDom.host.findByClass('nc-relic-pop-foot')!;
      const chargeInfo = popFoot.children[0]!;
      const ledgerList = activeDom.host.findByClass('nc-downside-ledger-list')!;
      expect(chargeInfo.textContent).toBe('已生效双刃遗物：6 件');

      // Unmeasured 7 items -> fallback shows · 可上下滚
      hud.update({ ...baseSnap, phase: 'explore', relics: makeRelics(7) });
      expect(chargeInfo.textContent).toBe('已生效双刃遗物：7 件 · 可上下滚');

      // Measured 1080p: 7 items fit without overflow (scrollHeight === clientHeight === 240) -> NO false 可上下滚
      ledgerList.scrollHeight = 240;
      ledgerList.clientHeight = 240;
      hud.update({ ...baseSnap, phase: 'explore', relics: makeRelics(8) });
      expect(chargeInfo.textContent).toBe('已生效双刃遗物：8 件');

      // Measured battle mode transition WITH UNCHANGED RELICS: bindingBar flips hidden -> visible after renderRelics() -> setBindingBarHidden re-schedules overflow sync truthfully!
      const battleSnap = createPreviewViewModelSource('battle').getSnapshot();
      const unchangedRelics = makeRelics(4);
      ledgerList.scrollHeight = 140;
      ledgerList.clientHeight = 140;
      hud.update({ ...baseSnap, phase: 'explore', battle: null, relics: unchangedRelics });
      expect(chargeInfo.textContent).toBe('已生效双刃遗物：4 件');

      // Enter battle with the EXACT same 4-relic array reference; 145px battle cap overflows (210 > 79)
      ledgerList.scrollHeight = 210;
      ledgerList.clientHeight = 79;
      hud.update({ ...battleSnap, phase: 'battle', relics: unchangedRelics });
      expect(chargeInfo.textContent).toBe('已生效双刃遗物：4 件 · 可上下滚');

      // Return to explore with the EXACT same 4-relic array reference; 294px explore cap fits (140 <= 140)
      ledgerList.scrollHeight = 140;
      ledgerList.clientHeight = 140;
      hud.update({ ...baseSnap, phase: 'explore', battle: null, relics: unchangedRelics });
      expect(chargeInfo.textContent).toBe('已生效双刃遗物：4 件');
    } finally {
      hud.destroy();
    }
  });

  it('2. [V5-R108-B High] renders standalone colored ▲/▼ semantic headings inside Vault modal while preserving exact .textContent & AAA contrast', () => {
    activeDom = installFakeDom();
    const modal = mountVaultOfferModal(activeDom.host as unknown as HTMLElement, {
      onChoose: () => undefined,
    });
    try {
      const prompt: VaultPromptView = {
        vaultId: 'v-1',
        floor: 2,
        floorHostility: 1,
        plunderHostilityAfter: 3,
        alertRadius: 6,
        nearbyAlertableCount: 2,
        hasUnownedHighTierRelic: true,
        hasUnownedCommonRelic: true,
        hasUnownedUncommonRelic: true,
        plunderFallbackTotalHeal: 45,
        skimFallbackHeal: 18,
      };
      modal.update(prompt);

      const options = activeDom.host.findAllByClass('nc-vault-option');
      expect(options.length).toBe(2);

      for (const opt of options) {
        const upsideP = opt.findByClass('nc-vault-upside')!;
        const upsideTag = upsideP.findByClass('nc-vault-effect-tag--upside');
        const upsideBody = upsideP.findByClass('nc-vault-effect-body');
        expect(upsideTag, 'Missing .nc-vault-effect-tag--upside').not.toBeNull();
        expect(upsideBody, 'Missing .nc-vault-effect-body in upside').not.toBeNull();
        expect(upsideTag!.textContent).toBe('▲ 增益：');
        expect(upsideP.textContent).toBe(`${upsideTag!.textContent}${upsideBody!.textContent}`);

        const downsideP = opt.findByClass('nc-vault-downside')!;
        const downsideTag = downsideP.findByClass('nc-vault-effect-tag--downside');
        const downsideBody = downsideP.findByClass('nc-vault-effect-body');
        expect(downsideTag, 'Missing .nc-vault-effect-tag--downside').not.toBeNull();
        expect(downsideBody, 'Missing .nc-vault-effect-body in downside').not.toBeNull();
        expect(['▼ 风险：', '▼ 权衡：']).toContain(downsideTag!.textContent);
        expect(downsideP.textContent).toBe(`${downsideTag!.textContent}${downsideBody!.textContent}`);
      }
      // Verify Vault plunder downside keeps hostility delta (1 → 3) unbroken inside .nc-nowrap-token
      const plunderNowrap = options[0]!
        .findByClass('nc-vault-downside')!
        .findAllByClass('nc-nowrap-token')
        .map((n) => n.textContent);
      expect(plunderNowrap).toContain('（1 → 3）');
      expect(plunderNowrap).toContain('敌意 +2');
    } finally {
      modal.destroy();
    }

    const css = stripCssComments(readRepoFile('src/ui/styles.css'));
    const tagBase = extractStandaloneRuleBlock(css, '.nc-vault-effect-tag');
    expect(tagBase).toMatch(/display:\s*block/);
    expect(tagBase).toMatch(/font-weight:\s*700/);
    const upsideRule = extractStandaloneRuleBlock(css, '.nc-vault-effect-tag--upside');
    expect(upsideRule).toMatch(/color:\s*var\(--nc-jade-bright\)/);
    const downsideRule = extractStandaloneRuleBlock(css, '.nc-vault-effect-tag--downside');
    const coralMatch = /color:\s*(#[0-9a-fA-F]{6})/.exec(downsideRule);
    expect(coralMatch, 'Expected AAA coral hex on .nc-vault-effect-tag--downside').not.toBeNull();

    // Read real CSS root tokens (--nc-bg-panel & --nc-jade-bright) instead of hardcoded stale hexes
    const panelHexMatch = /--nc-bg-panel:\s*(#[0-9a-fA-F]{6})/.exec(css);
    const jadeHexMatch = /--nc-jade-bright:\s*(#[0-9a-fA-F]{6})/.exec(css);
    expect(panelHexMatch).not.toBeNull();
    expect(jadeHexMatch).not.toBeNull();
    const panelBg = parseHexColor(panelHexMatch![1]!);
    const upsideBg = blendRgbaOverRgb([35, 78, 82], 0.34, panelBg);
    const downsideBg = blendRgbaOverRgb([42, 20, 28], 0.42, panelBg);
    expect(contrastRatio(parseHexColor(jadeHexMatch![1]!), upsideBg)).toBeGreaterThanOrEqual(7.0);
    expect(contrastRatio(parseHexColor(coralMatch![1]!), downsideBg)).toBeGreaterThanOrEqual(7.0);
  });

  it('3. [V5-R108-B Med] prevents mid-token HP wraps on Altar member strip and Sanctuary effect text while preserving exact .textContent', () => {
    activeDom = installFakeDom();
    const altar = mountAltarOfferModal(activeDom.host as unknown as HTMLElement, {
      onChoose: () => undefined,
    });
    try {
      const altarView: AltarOfferModalView = {
        altarId: 'a-1',
        floor: 2,
        kind: 'vitality_pact',
        hpCostPct: 20,
        livingCount: 2,
        totalHpSacrificed: 35,
        totalHpHealed: 40,
        anyClampedToOneHp: false,
        blessingHeadline: '古血滋润',
        blessingDetail: '全队最大气血提升并回复气血',
        memberPreviews: [
          { name: '烛烬兽', currentHp: 98, maxHp: 100, hpLoss: 19, hpAfter: 79 },
          { name: '冷苔龟', currentHp: 80, maxHp: 80, hpLoss: 16, hpAfter: 64 },
        ],
      };
      altar.update(altarView);

      const strip = activeDom.host.findByClass('nc-altar-member-strip')!;
      expect(strip.textContent).toBe('烛烬兽 98→79 · 冷苔龟 80→64');
      const tokens = strip.findAllByClass('nc-altar-member-token');
      expect(tokens.map((t) => t.textContent)).toEqual(['烛烬兽 98→79', '冷苔龟 80→64']);
      // Each member token isolates numeric HP delta inside .nc-nowrap-token so <=780px can wrap cleanly between long name and delta
      expect(tokens.map((t) => t.findByClass('nc-nowrap-token')?.textContent)).toEqual([
        '98→79',
        '80→64',
      ]);
      const costSummary = activeDom.host.findByClass('nc-altar-cost-summary')!;
      const costNowraps = costSummary.findAllByClass('nc-nowrap-token').map((n) => n.textContent);
      expect(costNowraps).toContain('1 气血');
      expect(costNowraps).toContain('共损 35 气血');
    } finally {
      altar.destroy();
    }

    const sanctuary = mountSanctuaryModal(activeDom.host as unknown as HTMLElement, {
      onChoose: () => undefined,
    });
    try {
      const sanctuaryView: SanctuaryPromptView = {
        sanctuaryId: 's-1',
        floor: 2,
        floorHostility: 1,
        livingCount: 2,
        faintedCount: 1,
        partyCount: 3,
        kindleLivingHealPct: 35,
        kindleRevivePct: 25,
        kindleHostilityDelta: 1,
        kindleTotalHeal: 52,
        meditateHostilityRelief: 1,
        meditateActualHostilityDelta: -1,
        meditateLivingHealPct: 15,
        meditateTotalHeal: 24,
        meditateChargeGain: 1,
      };
      sanctuary.update(sanctuaryView);

      const effectTexts = activeDom.host.findAllByClass('nc-sanctuary-effect-text');
      expect(effectTexts.length).toBe(4);
      const kindleUpside = effectTexts[0]!;
      expect(kindleUpside.textContent).toContain('存活全队回复 35% 最大气血，倒地夜兽复苏至 25% 气血');
      const nowrapValues = kindleUpside.findAllByClass('nc-nowrap-token').map((n) => n.textContent);
      expect(nowrapValues).toContain('35% 最大气血');
      expect(nowrapValues).toContain('25% 气血');
      expect(nowrapValues).toContain('+52 气血');

      const meditateUpside = effectTexts[2]!;
      const meditateTokens = meditateUpside.findAllByClass('nc-nowrap-token').map((n) => n.textContent);
      expect(meditateTokens).toContain('15% 气血');
      expect(meditateTokens).toContain('+24 气血');
      expect(meditateTokens).toContain('充能 +1');
    } finally {
      sanctuary.destroy();
    }
  });

  it('4. [V6-R112-A Top #2/#3 + R112 P0-1/P2-4] fixes Codex amber scrollbar-color, 720p upper headroom w/ 34px/48px cue parity, toast/mixer-safe explore whisper & skill badge spacing', () => {
    const css = stripCssComments(readRepoFile('src/ui/styles.css'));
    const codexSrc = readRepoFile('src/ui/codexModal.ts');

    // Codex undiscovered card name contrast -> var(--nc-text-secondary)
    const undiscName = extractStandaloneRuleBlock(css, '.nc-codex-card--undiscovered .nc-codex-card-name');
    expect(undiscName).toMatch(/color:\s*var\(--nc-text-secondary\)/);

    // Effective standard scrollbar-color on .nc-codex-grid-pane & .nc-codex-detail-pane is amber (NOT overwritten later by --nc-border-strong)
    const extractLastScrollbarColor = (selector: string): string => {
      const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const re = new RegExp(`(?:^|[}\\n])\\s*${escaped}\\s*\\{([^}]*)\\}`, 'g');
      let lastVal = '';
      let m: RegExpExecArray | null;
      while ((m = re.exec(css)) !== null) {
        const sc = /scrollbar-color:\s*([^;]+);/.exec(m[1] ?? '');
        if (sc) lastVal = sc[1]!.trim();
      }
      return lastVal;
    };
    expect(extractLastScrollbarColor('.nc-codex-grid-pane')).toBe(
      'var(--nc-amber-primary) var(--nc-ink-deep)',
    );
    expect(extractLastScrollbarColor('.nc-codex-detail-pane')).toBe(
      'var(--nc-amber-primary) var(--nc-ink-deep)',
    );

    // 720p codex upper headroom compaction keeps 34px scroll cue aligned with codexModal.ts DETAIL_ACTIVE_CUE_HEIGHT_PX=34 & DETAIL_ACTIVE_BOTTOM_PAD_PX=48
    const block780 = extractMediaBlock(css, /@media\s*\(\s*max-height:\s*780px\s*\)/);
    expect(extractStandaloneRuleBlock(block780, '.nc-codex-modal .nc-detail-portrait-frame')).toMatch(
      /height:\s*64px/,
    );
    expect(codexSrc).toMatch(/DETAIL_ACTIVE_CUE_HEIGHT_PX\s*=\s*34\b/);
    expect(codexSrc).toMatch(/DETAIL_ACTIVE_BOTTOM_PAD_PX\s*=\s*48\b/);

    // Explore-only whisper excludes battle, coach, relic-toast, and mixer, uses calc(100% - 292px), height-guards 1440px, and restores compact 1240/680 caps
    const exploreSel =
      '.nc-hud:not(.nc-hud--battle):not(.nc-hud--explore-coach-open):not(.nc-hud--relic-toast-open):not(.nc-hud--mixer-open) > .nc-whisper-bar';
    const before1440 = css.slice(0, css.indexOf('@media (min-width: 1440px)'));
    const exploreWhisper = extractStandaloneRuleBlock(before1440, exploreSel);
    expect(exploreWhisper).toMatch(/max-width:\s*min\(\s*520px\s*,\s*calc\(\s*100%\s*-\s*292px\s*\)\s*\)/);
    expect(exploreWhisper).toMatch(/line-clamp:\s*3/);

    const block1440Tall = extractMediaBlock(
      css,
      /@media\s*\(\s*min-width:\s*1440px\s*\)\s*and\s*\(\s*min-height:\s*681px\s*\)/,
    );
    expect(extractStandaloneRuleBlock(block1440Tall, exploreSel)).toMatch(/max-width:\s*min\(\s*600px/);

    const block1240 = extractMediaBlock(
      css,
      /@media\s*\(\s*max-width:\s*1240px\s*\)\s*,\s*\(\s*max-height:\s*680px\s*\)/,
    );
    const compactExploreWhisper = extractStandaloneRuleBlock(block1240, exploreSel);
    expect(compactExploreWhisper).toMatch(/max-width:\s*min\(\s*300px\s*,\s*calc\(\s*50%\s*-\s*208px\s*\)\s*\)/);
    expect(compactExploreWhisper).toMatch(/line-clamp:\s*2/);

    const block1680All: string[] = [];
    const re1680 = /@media\s*\(\s*min-width:\s*1680px\s*\)\s*and\s*\(\s*min-height:\s*940px\s*\)/g;
    let m1680: RegExpExecArray | null;
    while ((m1680 = re1680.exec(css)) !== null) {
      block1680All.push(extractMediaBlock(css.slice(m1680.index), /@media\s*\(\s*min-width:\s*1680px\s*\)\s*and\s*\(\s*min-height:\s*940px\s*\)/));
    }
    expect(extractStandaloneRuleBlock(block1680All.join('\n'), exploreSel)).toMatch(/max-width:\s*min\(\s*640px/);

    // Narrow <=780px altar member token allows wrapping before unbroken HP delta
    const blockNarrow780 = extractMediaBlock(css, /@media\s*\(\s*max-width:\s*780px\s*\)/);
    expect(extractStandaloneRuleBlock(blockNarrow780, '.nc-altar-member-token')).toMatch(
      /white-space:\s*normal/,
    );

    // Disabled skill button WuXing tag + blocked ✕ pill spacing
    const elPlusBlocked = extractStandaloneRuleBlock(css, '.nc-skill-el-tag + .nc-skill-blocked-mark');
    expect(elPlusBlocked).toMatch(/margin-left:\s*6px/);
    expect(elPlusBlocked).toMatch(/padding:\s*0\s+5px/);
  });

  it('5. [R109 B7X-P2-1] pactReplaceModal honors nested contenteditable="false" islands inside contenteditable="true" and avoids O(depth^2) closest() calls', () => {
    activeDom = installFakeDom();
    const onCancel = vi.fn();
    const modal = mountPactReplaceModal(activeDom.host as unknown as HTMLElement, {
      onSelectSlot: () => undefined,
      onCancel,
    });
    try {
      const unitView = createPreviewViewModelSource().getSnapshot().party[0]!;
      const request: PactReplaceRequest = {
        targetIndex: 0,
        targetName: '烛烬兽',
        targetSpeciesId: unitView.speciesId,
        targetClan: unitView.clan,
        targetElement: unitView.element,
        chancePct: 68,
        recommendedSlotIndex: 1,
        slots: [
          {
            slotIndex: 0,
            unit: unitView,
            isLivingActive: true,
            isRecommended: false,
          },
          {
            slotIndex: 1,
            unit: { ...unitView, name: '冷苔龟' },
            isLivingActive: false,
            isRecommended: true,
          },
        ],
      };
      modal.open(request);

      // Nested contenteditable="false" island inside contenteditable="true"
      const outerEditable = activeDom.doc.createElement('div');
      outerEditable.setAttribute('contenteditable', 'true');
      const innerIsland = activeDom.doc.createElement('div');
      innerIsland.setAttribute('contenteditable', 'false');
      const islandBtn = activeDom.doc.createElement('button');
      outerEditable.appendChild(innerIsland);
      innerIsland.appendChild(islandBtn);
      activeDom.doc.body.appendChild(outerEditable);

      const ev1 = activeDom.dispatchWindowKey('Escape', islandBtn);
      expect(ev1.defaultPrevented).toBe(true);
      expect(onCancel).toHaveBeenCalledTimes(1);
      expect(islandBtn.closestCallCount).toBe(0);

      // Reopen & verify non-editable 6-level deep chain calls closest() at most once (not O(depth^2))
      modal.close();
      modal.open(request);
      let chainParent = activeDom.doc.createElement('div');
      activeDom.doc.body.appendChild(chainParent);
      const nodes: FakeElement[] = [chainParent];
      for (let i = 0; i < 6; i += 1) {
        const child = activeDom.doc.createElement('div');
        chainParent.appendChild(child);
        nodes.push(child);
        chainParent = child;
      }
      const deepLeaf = nodes[nodes.length - 1]!;
      activeDom.dispatchWindowKey('Escape', deepLeaf);
      const totalClosestCalls = nodes.reduce((sum, n) => sum + n.closestCallCount, 0);
      expect(totalClosestCalls).toBeLessThanOrEqual(1);

      // Deep >16-hop chain under contenteditable="true" with intermediate contenteditable="inherit" MUST still be detected as editable (not hijacked!)
      modal.close();
      modal.open(request);
      onCancel.mockClear();
      const deepRoot = activeDom.doc.createElement('div');
      deepRoot.setAttribute('contenteditable', 'true');
      activeDom.doc.body.appendChild(deepRoot);
      let deepCur = deepRoot;
      for (let i = 0; i < 18; i += 1) {
        const wrapper = activeDom.doc.createElement('div');
        if (i === 16) wrapper.setAttribute('contenteditable', 'inherit');
        deepCur.appendChild(wrapper);
        deepCur = wrapper;
      }
      const evInherit = activeDom.dispatchWindowKey('Escape', deepCur);
      expect(evInherit.defaultPrevented).toBe(false);
      expect(onCancel).not.toHaveBeenCalled();

      // Hostile/stub closest() returning a node whose getAttribute returns null & isContentEditable !== true MUST NOT hijack Escape
      const hostileLeaf = {
        tagName: 'SPAN',
        nodeType: 1,
        parentNode: null,
        getAttribute: () => null,
        closest: () => ({ getAttribute: () => null, isContentEditable: false }),
      };
      const evHostile = activeDom.dispatchWindowKey('Escape', hostileLeaf);
      expect(evHostile.defaultPrevented).toBe(true);
      expect(onCancel).toHaveBeenCalledTimes(1);
    } finally {
      modal.destroy();
    }
  });

  it('6. [R109 B7W-P2-1] hud synergyOverflowCue guards setAttribute/removeAttribute with optional chaining', () => {
    const hudSource = readRepoFile('src/ui/hud.ts');
    expect(hudSource).toMatch(/synergyOverflowCue\.setAttribute\?\.\('aria-label',\s*tip\)/);
    expect(hudSource).toMatch(/synergyOverflowCue\.removeAttribute\?\.\('aria-label'\)/);
  });
});
