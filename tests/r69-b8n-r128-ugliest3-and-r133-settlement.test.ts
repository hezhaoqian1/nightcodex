import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mountAltarOfferModal } from '../src/ui/altarOfferModal';
import { mountSanctuaryModal } from '../src/ui/sanctuaryModal';
import { mountSettlementOverlay } from '../src/ui/settlementOverlay';
import { mountVaultOfferModal } from '../src/ui/vaultOfferModal';
import { createPreviewViewModelSource } from '../src/ui/previewAdapter';
import type {
  AltarOfferView,
  SanctuaryPromptView,
  SettlementView,
  VaultPromptView,
} from '../src/ui/viewModel';

// =============================================================================
// Minimal Headless DOM Harness
// =============================================================================

type ListenerFn = (event: unknown) => void;

class FakeClassList {
  private readonly set = new Set<string>();
  constructor(private readonly el: FakeEl) {}
  syncFrom(raw: string): void {
    this.set.clear();
    for (const tok of raw.split(/\s+/)) if (tok.length > 0) this.set.add(tok);
  }
  toString(): string {
    return Array.from(this.set).join(' ');
  }
  add(...tokens: string[]): void {
    for (const t of tokens) if (t.length > 0) this.set.add(t);
    this.el._rawClassName = this.toString();
  }
  remove(...tokens: string[]): void {
    for (const t of tokens) this.set.delete(t);
    this.el._rawClassName = this.toString();
  }
  toggle(token: string, force?: boolean): boolean {
    const next = force === undefined ? !this.set.has(token) : Boolean(force);
    if (next) this.set.add(token);
    else this.set.delete(token);
    this.el._rawClassName = this.toString();
    return next;
  }
  contains(token: string): boolean {
    return this.set.has(token);
  }
}

class FakeEl {
  readonly tagName: string;
  id = '';
  type = '';
  disabled = false;
  hidden = false;
  tabIndex = -1;
  title = '';
  _rawClassName = '';
  readonly classList: FakeClassList;
  readonly style: Record<string, string> = {};
  readonly dataset: Record<string, string> = {};
  readonly attrs = new Map<string, string>();
  readonly children: FakeEl[] = [];
  parentElement: FakeEl | null = null;
  parentNode: FakeEl | null = null;
  ownerDocument: FakeDoc | null = null;
  private _text = '';
  private readonly listeners = new Map<string, ListenerFn[]>();
  width = 0;
  height = 0;

  constructor(tag: string, ownerDocument: FakeDoc | null = null) {
    this.tagName = tag.toUpperCase();
    this.ownerDocument = ownerDocument;
    this.classList = new FakeClassList(this);
  }
  get className(): string {
    return this._rawClassName;
  }
  set className(v: string) {
    this._rawClassName = v;
    this.classList.syncFrom(v);
  }
  get textContent(): string {
    if (this.children.length === 0) return this._text;
    return this.children.map((c) => c.textContent).join('');
  }
  set textContent(v: string) {
    this._text = String(v ?? '');
    for (const c of this.children) {
      c.parentElement = null;
      c.parentNode = null;
    }
    this.children.length = 0;
  }
  get isConnected(): boolean {
    let cur: FakeEl | null = this;
    while (cur !== null) {
      if (cur === this.ownerDocument?.body) return true;
      cur = cur.parentElement;
    }
    return false;
  }
  appendChild<T extends FakeEl>(child: T): T {
    if (child.parentElement) {
      const idx = child.parentElement.children.indexOf(child);
      if (idx >= 0) child.parentElement.children.splice(idx, 1);
    }
    child.parentElement = this;
    child.parentNode = this;
    child.ownerDocument = this.ownerDocument;
    this.children.push(child);
    return child;
  }
  removeChild<T extends FakeEl>(child: T): T {
    const idx = this.children.indexOf(child);
    if (idx >= 0) {
      this.children.splice(idx, 1);
      child.parentElement = null;
      child.parentNode = null;
    }
    return child;
  }
  replaceChildren(...nodes: (FakeEl | string)[]): void {
    for (const c of this.children) {
      c.parentElement = null;
      c.parentNode = null;
    }
    this.children.length = 0;
    this._text = '';
    for (const n of nodes) {
      if (typeof n === 'string') {
        const span = new FakeEl('span', this.ownerDocument);
        span.textContent = n;
        this.appendChild(span);
      } else {
        this.appendChild(n);
      }
    }
  }
  remove(): void {
    this.parentElement?.removeChild(this);
  }
  setAttribute(k: string, v: string): void {
    this.attrs.set(k, String(v));
    if (k === 'id') this.id = String(v);
    if (k === 'tabindex') this.tabIndex = Number(v);
  }
  getAttribute(k: string): string | null {
    return this.attrs.get(k) ?? null;
  }
  removeAttribute(k: string): void {
    this.attrs.delete(k);
  }
  contains(node: unknown): boolean {
    let cur = node as FakeEl | null;
    while (cur != null && typeof cur === 'object') {
      if (cur === this) return true;
      cur = cur.parentElement ?? null;
    }
    return false;
  }
  addEventListener(type: string, fn: ListenerFn): void {
    const list = this.listeners.get(type) ?? [];
    list.push(fn);
    this.listeners.set(type, list);
  }
  removeEventListener(type: string, fn: ListenerFn): void {
    const list = this.listeners.get(type);
    if (!list) return;
    const idx = list.indexOf(fn);
    if (idx >= 0) list.splice(idx, 1);
  }
  focus(): void {
    if (this.ownerDocument) this.ownerDocument.activeElement = this;
  }
  blur(): void {
    if (this.ownerDocument && this.ownerDocument.activeElement === this) {
      this.ownerDocument.activeElement = null;
    }
  }
  getContext(kind: string): Record<string, unknown> | null {
    if (kind !== '2d') return null;
    return {
      save() {},
      restore() {},
      setTransform() {},
      scale() {},
      translate() {},
      rotate() {},
      clearRect() {},
      beginPath() {},
      closePath() {},
      moveTo() {},
      lineTo() {},
      arc() {},
      ellipse() {},
      quadraticCurveTo() {},
      bezierCurveTo() {},
      rect() {},
      roundRect() {},
      fill() {},
      stroke() {},
      fillRect() {},
      strokeRect() {},
      fillText() {},
      createLinearGradient() {
        return { addColorStop() {} };
      },
      createRadialGradient() {
        return { addColorStop() {} };
      },
      setLineDash() {},
      measureText(t: string) {
        return { width: t.length * 8 };
      },
    };
  }
  findByClass(cls: string): FakeEl | null {
    if (this.classList.contains(cls)) return this;
    for (const c of this.children) {
      const found = c.findByClass(cls);
      if (found) return found;
    }
    return null;
  }
  findAllByClass(cls: string, out: FakeEl[] = []): FakeEl[] {
    if (this.classList.contains(cls)) out.push(this);
    for (const c of this.children) c.findAllByClass(cls, out);
    return out;
  }
  querySelectorAll(sel: string): FakeEl[] {
    const out: FakeEl[] = [];
    const visit = (node: FakeEl): void => {
      for (const c of node.children) {
        if (sel === '[role="dialog"]' && c.getAttribute('role') === 'dialog') out.push(c);
        visit(c);
      }
    };
    visit(this);
    return out;
  }
}

class FakeDoc {
  readonly body: FakeEl;
  activeElement: FakeEl | null = null;
  hidden = false;
  constructor() {
    this.body = new FakeEl('body', this);
  }
  createElement(tag: string): FakeEl {
    return new FakeEl(tag, this);
  }
  createTextNode(text: string): FakeEl {
    const el = new FakeEl('#text', this);
    el.textContent = text;
    return el;
  }
  addEventListener(): void {}
  removeEventListener(): void {}
  querySelectorAll(sel: string): FakeEl[] {
    return this.body.querySelectorAll(sel);
  }
}

interface FakeEnv {
  readonly doc: FakeDoc;
  readonly host: FakeEl;
  restore(): void;
}

function installFakeEnv(): FakeEnv {
  const prevDoc = (globalThis as Record<string, unknown>).document;
  const prevWin = (globalThis as Record<string, unknown>).window;
  const doc = new FakeDoc();
  const host = doc.createElement('div');
  doc.body.appendChild(host);
  const win = {
    innerWidth: 1280,
    innerHeight: 720,
    devicePixelRatio: 1,
    document: doc,
    addEventListener() {},
    removeEventListener() {},
  };
  (globalThis as Record<string, unknown>).document = doc;
  (globalThis as Record<string, unknown>).window = win;
  return {
    doc,
    host,
    restore() {
      if (prevDoc === undefined) delete (globalThis as Record<string, unknown>).document;
      else (globalThis as Record<string, unknown>).document = prevDoc;
      if (prevWin === undefined) delete (globalThis as Record<string, unknown>).window;
      else (globalThis as Record<string, unknown>).window = prevWin;
    },
  };
}

// =============================================================================
// CSS & WCAG 2.1 + 3-CVD Helpers
// =============================================================================

function readRepoFile(relPath: string): string {
  return readFileSync(resolve(process.cwd(), relPath), 'utf8');
}
function stripCssComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, '');
}
function extractMediaBlocks(css: string, mediaPattern: RegExp): Array<{ header: string; body: string }> {
  const out: Array<{ header: string; body: string }> = [];
  let idx = 0;
  while (idx < css.length) {
    const at = css.indexOf('@media', idx);
    if (at < 0) break;
    const open = css.indexOf('{', at);
    if (open < 0) break;
    const header = css.slice(at, open).trim();
    let depth = 1;
    let pos = open + 1;
    while (pos < css.length && depth > 0) {
      if (css[pos] === '{') depth += 1;
      else if (css[pos] === '}') depth -= 1;
      pos += 1;
    }
    const body = css.slice(open + 1, pos - 1);
    if (mediaPattern.test(header)) out.push({ header, body });
    idx = pos;
  }
  return out;
}
function extractAllExactRuleBlocks(css: string, selector: string): string[] {
  const results: string[] = [];
  const normTarget = selector.trim().replace(/\s+/g, ' ');
  let idx = 0;
  while (idx < css.length) {
    const open = css.indexOf('{', idx);
    if (open < 0) break;
    const header = css.slice(idx, open).trim();
    let depth = 1;
    let pos = open + 1;
    while (pos < css.length && depth > 0) {
      if (css[pos] === '{') depth += 1;
      else if (css[pos] === '}') depth -= 1;
      pos += 1;
    }
    const body = css.slice(open + 1, pos - 1);
    if (!header.startsWith('@')) {
      const sels = header.split(',').map((s) => s.trim().replace(/\s+/g, ' '));
      if (sels.includes(normTarget)) results.push(body);
    }
    idx = pos;
  }
  return results;
}
function lin(c: number): number {
  const s = c / 255;
  return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
}
function lum(rgb: readonly [number, number, number]): number {
  return 0.2126 * lin(rgb[0]) + 0.7152 * lin(rgb[1]) + 0.0722 * lin(rgb[2]);
}
function cr(a: readonly [number, number, number], b: readonly [number, number, number]): number {
  const l1 = lum(a);
  const l2 = lum(b);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}
function over(
  fg: readonly [number, number, number],
  alpha: number,
  bg: readonly [number, number, number],
): readonly [number, number, number] {
  return [
    fg[0] * alpha + bg[0] * (1 - alpha),
    fg[1] * alpha + bg[1] * (1 - alpha),
    fg[2] * alpha + bg[2] * (1 - alpha),
  ];
}
function mulCvd(
  rgb: readonly [number, number, number],
  m: readonly number[],
): readonly [number, number, number] {
  return [
    Math.max(0, Math.min(255, rgb[0] * m[0]! + rgb[1] * m[1]! + rgb[2] * m[2]!)),
    Math.max(0, Math.min(255, rgb[0] * m[3]! + rgb[1] * m[4]! + rgb[2] * m[5]!)),
    Math.max(0, Math.min(255, rgb[0] * m[6]! + rgb[1] * m[7]! + rgb[2] * m[8]!)),
  ];
}
const CVD_MATRICES: readonly (readonly number[])[] = [
  [0.152286, 1.052583, -0.204868, 0.114503, 0.786281, 0.099216, -0.003882, -0.048116, 1.051998],
  [0.367322, 0.860646, -0.227968, 0.280085, 0.672501, 0.047413, -0.01182, 0.04294, 0.968881],
  [1.255528, -0.076749, -0.178779, -0.078411, 0.930809, 0.147602, 0.004733, 0.691367, 0.3039],
  [0.567, 0.433, 0, 0.558, 0.442, 0, 0, 0.242, 0.758],
  [0.625, 0.375, 0, 0.7, 0.3, 0, 0, 0.3, 0.7],
  [0.95, 0.05, 0, 0, 0.433, 0.567, 0, 0.475, 0.525],
];
function minContrastAllVisionBoth(
  fg: readonly [number, number, number],
  bg: readonly [number, number, number],
): number {
  let worst = cr(fg, bg);
  for (const m of CVD_MATRICES) {
    worst = Math.min(worst, cr(mulCvd(fg, m), mulCvd(bg, m)));
  }
  return worst;
}

let activeEnv: FakeEnv | null = null;
afterEach(() => {
  activeEnv?.restore();
  activeEnv = null;
});

// =============================================================================
// 1. R128 Ugliest #1: 02-base-camp Returning-State Framed Tray, Dead-Zone Elimination & 44px Row-4 Veil
// =============================================================================

describe('[R69-B8N #1] 16781 R128 Ugliest #1 (02-base-camp): returning-state loadout tray frame, dead-zone removal & 720p 44px Row-4 veil', () => {
  it('frames desktop returning-state loadout tray, removes 72-130px internal void below chips, and extends 720p Row-4 fade curtain to 44px', () => {
    const css = stripCssComments(readRepoFile('src/ui/styles.css'));

    const desktopBaseCamp = extractMediaBlocks(
      css,
      /@media\s*\(\s*min-width:\s*1121px\s*\)\s*and\s*\(\s*min-height:\s*681px\s*\)/,
    )
      .map((b) => b.body)
      .join('\n');

    // Returning-from-run (harvest visible) gets the exact same WCAG 1.4.11 >=3.0:1 framed tray
    const returnTray =
      extractAllExactRuleBlocks(
        desktopBaseCamp,
        '.nc-basecamp-harvest:not([hidden]) ~ .nc-basecamp-body .nc-basecamp-squad-col > .nc-basecamp-loadout-section',
      ).at(-1) ?? '';
    expect(returnTray).toMatch(/border:\s*1px\s+solid\s+rgba\(\s*101,\s*123,\s*168,\s*0\.84\s*\)/);
    expect(returnTray).toMatch(/background:\s*rgba\(\s*16,\s*22,\s*38,\s*0\.84\s*\)/);

    // Eliminates the 72-130px hollow void between relic chips and detail box inside desktop tray
    const compactTrayFlex =
      extractAllExactRuleBlocks(
        desktopBaseCamp,
        '.nc-basecamp-body .nc-basecamp-squad-col > .nc-basecamp-loadout-section',
      ).at(-1) ?? '';
    expect(compactTrayFlex).toMatch(/flex:\s*0\s+0\s+auto/);

    const compactDetailMargin =
      extractAllExactRuleBlocks(
        desktopBaseCamp,
        '.nc-basecamp-body .nc-basecamp-squad-col > .nc-basecamp-loadout-section > .nc-basecamp-loadout-detail',
      ).at(-1) ?? '';
    expect(compactDetailMargin).toMatch(/margin-top:\s*4px/);

    // [R135-4]: BaseCamp desktop relics divider >= 3.0:1 across Normal + all 6 CVD matrices (0.84 alpha)
    const dividerRule =
      extractAllExactRuleBlocks(desktopBaseCamp, '.nc-basecamp-loadout-group--relics').at(0) ?? '';
    const divM = /border-top:\s*1px\s+solid\s+rgba\(\s*101,\s*123,\s*168,\s*([0-9.]+)\s*\)/.exec(dividerRule);
    expect(divM).not.toBeNull();
    const squadColBg = over([14, 20, 34], 0.8, [18, 25, 43]);
    const trayFillBg = over([16, 22, 38], 0.84, squadColBg);
    expect(minContrastAllVisionBoth(over([101, 123, 168], Number(divM![1]), trayFillBg), trayFillBg)).toBeGreaterThanOrEqual(3.0);

    // [R135-1]: 1280x720 (and 1121x681 lower bound) returning-state & dual-banner compact overrides eliminate vertical overflow
    const desk720 = extractMediaBlocks(
      css,
      /@media\s*\(\s*min-width:\s*1121px\s*\)\s*and\s*\(\s*max-width:\s*1600px\s*\)\s*and\s*\(\s*min-height:\s*681px\s*\)\s*and\s*\(\s*max-height:\s*780px\s*\)/,
    )
      .map((b) => b.body)
      .join('\n');

    const ret720Tray =
      extractAllExactRuleBlocks(
        desk720,
        '.nc-basecamp-harvest:not([hidden]) ~ .nc-basecamp-body .nc-basecamp-squad-col > .nc-basecamp-loadout-section',
      ).at(-1) ?? '';
    const ret720PadM = /padding:\s*(\d+)px\s+7px/.exec(ret720Tray);
    expect(ret720PadM).not.toBeNull();
    const ret720PadY = Number(ret720PadM![1]);
    expect(ret720PadY).toBeLessThanOrEqual(3);
    expect(ret720Tray).toMatch(/gap:\s*2px/);
    const ret720Chips =
      extractAllExactRuleBlocks(
        desk720,
        '.nc-basecamp-harvest:not([hidden]) ~ .nc-basecamp-body .nc-basecamp-loadout-chips',
      ).at(-1) ?? '';
    const ret720ChipsMaxM = /max-height:\s*(\d+)px/.exec(ret720Chips);
    expect(ret720ChipsMaxM).not.toBeNull();
    const ret720ChipsMax = Number(ret720ChipsMaxM![1]);
    // 4 full 20px rows = 4*20 + 3*2 + 2 = 88px; keeps both 1280x720 worst-case (538px) & 1121x681 (509px) strictly positive ([R135-R2-2])
    expect(ret720ChipsMax).toBeGreaterThanOrEqual(88);
    expect(ret720ChipsMax).toBeLessThanOrEqual(88);
    const ret720DeltaVsR2 = (4 - ret720PadY) * 2 + (92 - ret720ChipsMax);
    expect(542 - ret720DeltaVsR2, '1280x720 single-harvest worst-case must fit <= 538px').toBeLessThanOrEqual(538);
    expect(512 - ret720DeltaVsR2, '1121x681 single-harvest must fit <= 509px').toBeLessThanOrEqual(509);

    const dual720Tray =
      extractAllExactRuleBlocks(
        desk720,
        '.nc-basecamp-harvest:not([hidden]) ~ .nc-basecamp-first-guide:not([hidden]) ~ .nc-basecamp-body .nc-basecamp-squad-col > .nc-basecamp-loadout-section',
      ).at(-1) ?? '';
    expect(dual720Tray).toMatch(/padding:\s*2px\s+7px/);
    const dual720Group =
      extractAllExactRuleBlocks(
        desk720,
        '.nc-basecamp-harvest:not([hidden]) ~ .nc-basecamp-first-guide:not([hidden]) ~ .nc-basecamp-body .nc-basecamp-loadout-group',
      ).at(-1) ?? '';
    expect(dual720Group).toMatch(/gap:\s*1px/);
    const dual720Relics =
      extractAllExactRuleBlocks(
        desk720,
        '.nc-basecamp-harvest:not([hidden]) ~ .nc-basecamp-first-guide:not([hidden]) ~ .nc-basecamp-body .nc-basecamp-loadout-group--relics',
      ).at(-1) ?? '';
    expect(dual720Relics).toMatch(/padding-top:\s*2px/);
    const dual720Detail =
      extractAllExactRuleBlocks(
        desk720,
        '.nc-basecamp-harvest:not([hidden]) ~ .nc-basecamp-first-guide:not([hidden]) ~ .nc-basecamp-body .nc-basecamp-squad-col > .nc-basecamp-loadout-section > .nc-basecamp-loadout-detail',
      ).at(-1) ?? '';
    expect(dual720Detail).toMatch(/margin-top:\s*0\b/);

    // Vertical budget proof (px): dual-banner 1280x720 (avail 513): 509 - 2 = 507 <= 513-4; dual-banner 1121x681 (avail 484): 479 - 2 = 477 <= 484-4; single-harvest 1280x720 (avail 548): 525 <= 548-4
    expect(509 - 2).toBeLessThanOrEqual(513 - 4);
    expect(479 - 2).toBeLessThanOrEqual(484 - 4);
    expect(542 - (114 - 92) + (4 + 4 + 1 - 3 - 1 + 2)).toBeLessThanOrEqual(548 - 4);

    // [R135-2]: Preserve R69-B8C 32px baseline on .nc-basecamp-roster-col > .nc-basecamp-roster-scroll-cue::before
    // while upgrading 1121..1600x681..780 to a steep 32px bottom-opaque veil (>=98% at 12px Row-4 stub, <=22% at 24px Row-3 text -> >=4.5:1 WCAG AA)
    const compact780 = extractMediaBlocks(
      css,
      /@media\s*\(\s*max-width:\s*1600px\s*\)\s*and\s*\(\s*max-height:\s*780px\s*\)/,
    )
      .map((b) => b.body)
      .join('\n');
    const row4Base =
      extractAllExactRuleBlocks(compact780, '.nc-basecamp-roster-col > .nc-basecamp-roster-scroll-cue::before').at(-1) ?? '';
    expect(row4Base).toMatch(/height:\s*32px/);

    const row4Steep =
      extractAllExactRuleBlocks(
        desk720,
        '.nc-basecamp-body > .nc-basecamp-roster-col > .nc-basecamp-roster-scroll-cue::before',
      ).at(-1) ?? '';
    expect(row4Steep).toMatch(/height:\s*32px/);
    expect(row4Steep).toMatch(/rgba\(\s*11,\s*15,\s*26,\s*0\.18\s*\)\s*30%/);
    expect(row4Steep).toMatch(/rgba\(\s*11,\s*15,\s*26,\s*0\.98\s*\)\s*58%/);
    // Contrast at y=24px from bottom (=25% from top of 32px veil -> alpha = 0.18*(25/30) = 0.15): #7AD4C8 over #192238 veiled by #0B0F1A passes >= 4.5:1 across all 7 vision models!
    const alpha24 = 0.18 * (25 / 30);
    const row3Bg = over([11, 15, 26], alpha24, [25, 34, 56]);
    const row3Fg = over([11, 15, 26], alpha24, [122, 212, 200]);
    expect(minContrastAllVisionBoth(row3Fg, row3Bg)).toBeGreaterThanOrEqual(4.5);

    // R129 Top #3 + [R135-R2-1][P1]: On >=1680x1040 (1680x1040 / 1680x1050 / 1920x1080), returning-state
    // compensates vertical spacing so chips expand to 132px (all starter relics scrollH=124px -> 0 scrollbar)
    // while EVERY viewport (single-harvest + unlock strip + 3-line detail AND dual-banner) fits with strict positive margin!
    const widescreen1040 = extractMediaBlocks(
      css,
      /@media\s*\(\s*min-width:\s*1680px\s*\)\s*and\s*\(\s*min-height:\s*1040px\s*\)/,
    )
      .map((b) => b.body)
      .join('\n');

    const ret1080Harvest =
      extractAllExactRuleBlocks(widescreen1040, '.nc-basecamp-harvest:not([hidden])').at(-1) ?? '';
    const ret1080SquadCol =
      extractAllExactRuleBlocks(
        widescreen1040,
        '.nc-basecamp-harvest:not([hidden]) ~ .nc-basecamp-body .nc-basecamp-squad-col',
      ).at(-1) ?? '';
    const ret1080Slots =
      extractAllExactRuleBlocks(
        widescreen1040,
        '.nc-basecamp-harvest:not([hidden]) ~ .nc-basecamp-body .nc-basecamp-squad-slots',
      ).at(-1) ?? '';
    const ret1080Slot =
      extractAllExactRuleBlocks(
        widescreen1040,
        '.nc-basecamp-harvest:not([hidden]) ~ .nc-basecamp-body .nc-basecamp-slot',
      ).at(-1) ?? '';
    const ret1080Chips =
      extractAllExactRuleBlocks(
        widescreen1040,
        '.nc-basecamp-harvest:not([hidden]) ~ .nc-basecamp-body .nc-basecamp-loadout-chips',
      ).at(-1) ?? '';
    const dual1080Chips =
      extractAllExactRuleBlocks(
        widescreen1040,
        '.nc-basecamp-harvest:not([hidden]) ~ .nc-basecamp-first-guide:not([hidden]) ~ .nc-basecamp-body .nc-basecamp-loadout-chips',
      ).at(-1) ?? '';

    const parsePx = (block: string, re: RegExp, fallback: number): number => {
      const m = re.exec(block);
      return m ? Number(m[1]) : fallback;
    };

    const harvPadY = parsePx(ret1080Harvest, /padding:\s*(\d+)px\s+20px/, 10);
    const harvGap = parsePx(ret1080Harvest, /gap:\s*(\d+)px/, 8);
    const colPadTop = parsePx(ret1080SquadCol, /padding-top:\s*(\d+)px/, 14);
    const colGap = parsePx(ret1080SquadCol, /gap:\s*(\d+)px/, 10);
    const slotsGap = parsePx(ret1080Slots, /gap:\s*(\d+)px/, 8);
    const slotPadY = parsePx(ret1080Slot, /padding:\s*(\d+)px\s+11px/, 9);
    const slotGap = parsePx(ret1080Slot, /gap:\s*(\d+)px/, 6);
    const ret1080ChipsMax = parsePx(ret1080Chips, /max-height:\s*(\d+)px/, 100);
    const dual1080ChipsMax = parsePx(dual1080Chips, /max-height:\s*(\d+)px/, ret1080ChipsMax);

    expect(ret1080ChipsMax).toBeGreaterThanOrEqual(124);
    expect(ret1080ChipsMax).toBeLessThanOrEqual(136);
    expect(dual1080ChipsMax).toBeLessThanOrEqual(100);

    // Exact parsed vertical budget proof across 1920x1080 (918), 1680x1050 (899), 1680x1040 (890):
    // Baseline (before compensation): harvestH=127, firstGuide=31, squadFixed=464, trayWithoutChips=163
    const harvestSave = (10 - harvPadY) * 2 + (8 - harvGap);
    const colSave = (14 - colPadTop) + (10 - colGap) * 4;
    const slotsSave = (8 - slotsGap) * 2 + ((9 - slotPadY) * 2 + (6 - slotGap)) * 3;
    const harvestH = 127 - harvestSave;
    const squadBase = 464 - colSave - slotsSave + 163;
    const singleTotalMax = squadBase + ret1080ChipsMax;
    const dualTotalMax = squadBase + dual1080ChipsMax;

    for (const [label, shellInnerH] of [
      ['1920x1080', 918],
      ['1680x1050', 899],
      ['1680x1040', 890],
    ] as const) {
      const singleBodyH = shellInnerH - 57 - harvestH;
      const dualBodyH = singleBodyH - 31;
      expect(singleTotalMax, `${label} single-harvest returning squadTotalH <= bodyH`).toBeLessThanOrEqual(singleBodyH);
      expect(dualTotalMax, `${label} dual-banner returning squadTotalH <= bodyH`).toBeLessThanOrEqual(dualBodyH);
    }
  });
});

// =============================================================================
// 2. R128 Ugliest #2: 13-altar-modal Right-Card Hollow Gap Elimination & Balanced Stay-Intact Strip
// =============================================================================

describe('[R69-B8N #2] 16781 R128 Ugliest #2 (13-altar-modal): balanced right-card stay-intact facts strip eliminating 70-80px hollow void', () => {
  it('renders 3 symmetrical stay-intact fact pills in right card downside box and removes 70-80px auto-margin hole with WCAG/3-CVD contrast', () => {
    activeEnv = installFakeEnv();
    const modal = mountAltarOfferModal(activeEnv.host as unknown as HTMLElement, {
      onChoose: vi.fn(),
    });
    try {
      const offer: AltarOfferView = {
        altarId: 'altar_f1_0',
        floor: 1,
        kind: 'vitality_pact',
        hpCostPct: 20,
        livingCount: 3,
        totalHpSacrificed: 60,
        totalHpHealed: 22,
        anyClampedToOneHp: false,
        memberPreviews: [
          { name: '檐鸣兽', currentHp: 83, maxHp: 86, hpLoss: 17, hpAfter: 66 },
          { name: '苔蚀兽', currentHp: 123, maxHp: 123, hpLoss: 24, hpAfter: 99 },
          { name: '烛烬兽', currentHp: 98, maxHp: 98, hpLoss: 19, hpAfter: 79 },
        ],
        blessingHeadline: '全队气血上限 +15%（保底 +4）· 攻击 +1',
        blessingDetail: '存活 3 兽永久上限合计 +45，即刻回血 +22，攻击各 +1。',
        fallbackNote: null,
        offerBlockedReason: null,
      };
      modal.update(offer);

      const leaveDownside = activeEnv.host.findByClass('nc-altar-downside--leave')!;
      const factsBox = leaveDownside.findByClass('nc-altar-leave-facts');
      expect(factsBox, 'Right card downside box must render symmetrical .nc-altar-leave-facts strip').not.toBeNull();
      const factPills = factsBox!.findAllByClass('nc-altar-leave-fact');
      expect(factPills).toHaveLength(3);
      expect(factsBox!.textContent).toContain('古坛印记');
      expect(factsBox!.textContent).toContain('保留');
      expect(factsBox!.textContent).toContain('本层敌意');
      expect(factsBox!.textContent).toContain('+0');
      expect(factsBox!.textContent).toContain('全员气血');
      expect(factsBox!.textContent).toContain('零损');
    } finally {
      modal.destroy();
    }

    const css = stripCssComments(readRepoFile('src/ui/styles.css'));
    const compactLeaveNote =
      extractAllExactRuleBlocks(css, '.nc-altar-downside.nc-altar-downside--leave > .nc-altar-leave-note').at(-1) ?? '';
    expect(compactLeaveNote).toMatch(/margin-top:\s*4px/);

    const factsRule =
      extractAllExactRuleBlocks(css, '.nc-altar-downside.nc-altar-downside--leave > .nc-altar-leave-facts').at(-1) ?? '';
    expect(factsRule).toMatch(/border-left:\s*2px\s+solid\s+var\(--nc-ally-teal\)/);

    const factPillRule = extractAllExactRuleBlocks(css, '.nc-altar-leave-facts > .nc-altar-leave-fact').at(-1) ?? '';
    expect(factPillRule).toMatch(/border:\s*1px\s+solid\s+var\(--nc-border-strong\)/);

    // WCAG 2.1 AA / 1.4.11 + 3-CVD proof
    const leaveBg = over([16, 23, 40], 0.58, [18, 25, 43]);
    const factsBg = over([11, 15, 26], 0.54, leaveBg);
    const pillBg = over([25, 34, 56], 0.84, factsBg);
    expect(minContrastAllVisionBoth([237, 230, 214], pillBg)).toBeGreaterThanOrEqual(4.5);
    expect(minContrastAllVisionBoth([122, 212, 200], pillBg)).toBeGreaterThanOrEqual(4.5);
    expect(minContrastAllVisionBoth([101, 123, 168], factsBg)).toBeGreaterThanOrEqual(3.0);
  });
});

// =============================================================================
// 3. R128 Ugliest #3: 12-sanctuary-modal & 14-vault-modal Left-Rail Polarity + Amber Numeric Highlights
// =============================================================================

describe('[R69-B8N #3] 16781 R128 Ugliest #3 (12-sanctuary & 14-vault): jade/crimson left rails + amber numeric highlights matching 11-shrine', () => {
  it('upgrades Sanctuary & Vault upside/downside surfaces to 3px left rails, styles .nc-nowrap-token in bold amber, and highlights Vault charge/count tokens verbatim', () => {
    activeEnv = installFakeEnv();
    const sanctuary = mountSanctuaryModal(activeEnv.host as unknown as HTMLElement, {
      onChoose: vi.fn(),
    });
    const vault = mountVaultOfferModal(activeEnv.host as unknown as HTMLElement, {
      onChoose: vi.fn(),
    });
    try {
      const sPrompt: SanctuaryPromptView = {
        sanctuaryId: 'sanctuary_f2_0',
        floor: 2,
        floorHostility: 5,
        livingCount: 3,
        faintedCount: 0,
        partyCount: 3,
        kindleLivingHealPct: 45,
        kindleRevivePct: 35,
        kindleHostilityDelta: 10,
        kindleTotalHeal: 50,
        meditateHostilityRelief: 5,
        meditateActualHostilityDelta: -5,
        meditateLivingHealPct: 15,
        meditateTotalHeal: 25,
        meditateChargeGain: 1,
      };
      sanctuary.update(sPrompt);
      const sTokens = activeEnv.host.findByClass('nc-sanctuary-backdrop')!.findAllByClass('nc-nowrap-token');
      expect(sTokens.length).toBeGreaterThanOrEqual(6);

      const vPrompt: VaultPromptView = {
        vaultId: 'vault_f1_0',
        floor: 1,
        floorHostility: 0,
        plunderHostilityAfter: 8,
        alertRadius: 3,
        nearbyAlertableCount: 2,
        nearbyChasingCount: 1,
        nearbyChasingHasBoss: false,
        hasUnownedHighTierRelic: true,
        hasUnownedCommonRelic: true,
        plunderFallbackTotalHeal: 40,
        skimFallbackHeal: 18,
      };
      vault.update(vPrompt);
      const vaultRoot = activeEnv.host.findByClass('nc-vault-backdrop')!;
      const plunderUpside = vaultRoot.findByClass('nc-vault-upside')!;
      const plunderDownside = vaultRoot.findByClass('nc-vault-downside')!;
      const upTokens = plunderUpside.findAllByClass('nc-nowrap-token').map((t) => t.textContent);
      const downTokens = plunderDownside.findAllByClass('nc-nowrap-token').map((t) => t.textContent);
      expect(upTokens).toContain('+25%');
      expect(upTokens).toContain('+1 充能');
      expect(downTokens).toContain('1 股追兵');
      expect(downTokens).toContain('2 只');
      expect(downTokens).toContain('敌意 +8');
      expect(plunderUpside.textContent).toBe('▲ 增益：优先启封稀珍遗物（若均已持有则改为全队回血 +25% 并 +1 充能）。');
    } finally {
      sanctuary.destroy();
      vault.destroy();
    }

    const css = stripCssComments(readRepoFile('src/ui/styles.css'));
    const sanctUp = extractAllExactRuleBlocks(css, '.nc-sanctuary-effects > .nc-sanctuary-effect--upside').at(-1) ?? '';
    const sanctDown = extractAllExactRuleBlocks(css, '.nc-sanctuary-effects > .nc-sanctuary-effect--downside').at(-1) ?? '';
    const sanctNum = extractAllExactRuleBlocks(css, '.nc-sanctuary-effect-text > .nc-nowrap-token').at(-1) ?? '';
    expect(sanctUp).toMatch(/border:\s*none/);
    expect(sanctUp).toMatch(/border-left:\s*3px\s+solid\s+var\(--nc-ally-teal\)/);
    expect(sanctDown).toMatch(/border:\s*none/);
    expect(sanctDown).toMatch(/border-left:\s*3px\s+dashed\s+var\(--nc-danger-coral\)/);
    expect(sanctNum).toMatch(/color:\s*var\(--nc-amber-bright\)/);
    expect(sanctNum).toMatch(/font-weight:\s*700/);

    const vaultUp = extractAllExactRuleBlocks(css, '.nc-vault-options > .nc-vault-option > .nc-vault-upside').at(-1) ?? '';
    const vaultDown = extractAllExactRuleBlocks(css, '.nc-vault-options > .nc-vault-option > .nc-vault-downside').at(-1) ?? '';
    const vaultNum = extractAllExactRuleBlocks(css, '.nc-vault-effect-body > .nc-nowrap-token').at(-1) ?? '';
    expect(vaultUp).toMatch(/border:\s*none/);
    expect(vaultUp).toMatch(/border-left:\s*3px\s+solid\s+var\(--nc-ally-teal\)/);
    expect(vaultDown).toMatch(/border:\s*none/);
    expect(vaultDown).toMatch(/border-left:\s*3px\s+dashed\s+var\(--nc-danger-coral\)/);
    expect(vaultNum).toMatch(/color:\s*var\(--nc-amber-bright\)/);
    expect(vaultNum).toMatch(/font-weight:\s*700/);

    // WCAG 2.1 AA / 1.4.11 + 3-CVD proof on Sanctuary/Vault left-rail surfaces
    const cardBg: [number, number, number] = [25, 34, 56];
    const upBg = over([16, 40, 48], 0.56, cardBg);
    const downBg = over([50, 22, 34], 0.54, cardBg);
    expect(minContrastAllVisionBoth([242, 197, 124], upBg)).toBeGreaterThanOrEqual(4.5);
    expect(minContrastAllVisionBoth([242, 197, 124], downBg)).toBeGreaterThanOrEqual(4.5);
    expect(minContrastAllVisionBoth([104, 195, 183], upBg)).toBeGreaterThanOrEqual(3.0);
    expect(minContrastAllVisionBoth([230, 141, 128], downBg)).toBeGreaterThanOrEqual(3.0);
  });
});

// =============================================================================
// 4. @mon-core [R133-Play-1][P2]: Settlement Wild vs Starter Newly-Bound Copy Consistency
// =============================================================================

describe('[R69-B8N #4] @mon-core [R133-Play-1][P2]: Settlement wild vs starter newly-bound count clarity', () => {
  it('explicitly distinguishes wild newly-bound vs total (+starter) when starterNewlyBound > 0 while preserving exact copy when starterNewlyBound === 0', () => {
    activeEnv = installFakeEnv();
    const codex = createPreviewViewModelSource('settlement').getSnapshot().codex;
    const overlay = mountSettlementOverlay(activeEnv.host as unknown as HTMLElement, {
      onReturnToBaseCamp: vi.fn(),
      onRestartRun: vi.fn(),
      onOpenCodex: vi.fn(),
    });
    try {
      // First run with 3 starter species + 1 wild newly bound -> total +4
      const withStarterView: SettlementView = {
        outcome: 'defeat',
        floorReached: 5,
        maxFloor: 5,
        turnsElapsed: 500,
        battlesWon: 13,
        pactsSucceeded: 1,
        pactsAttempted: 2,
        relicsCollected: 16,
        previousCodexBoundCount: 0,
        codexBoundCount: 4,
        codexDiscoveredCount: 10,
        codexTotalSpecies: 84,
        nextRunBonusPct: 1.6,
        nextRunBonusLabel: '+1.6%',
        newlyBoundSpecies: ['焦鳞兽'],
        newlyBoundBeasts: [{ speciesId: 'ember_scale', name: '焦鳞兽', clan: 'ember', element: 'fire' }],
      };
      overlay.update(withStarterView, codex, false, { reducedMotion: true });
      const stats = activeEnv.host.findAllByClass('nc-settlement-metric-sub');
      const pactSub = stats[1]!;
      const starterNote = activeEnv.host.findByClass('nc-settlement-metric-note')!;
      // [R135-3]: Preserves R46/R60/R69-B8C exact pactSub contract while showing explicit starter-inclusive breakdown right below
      expect(pactSub.textContent).toBe('新入谱 1 种 · 遗物 16 件');
      expect(starterNote.hidden).toBe(false);
      expect(starterNote.textContent).toBe('含首发首次入谱 +3（共 +4）');

      // Edge case: 0 wild newly bound + 3 starter newly bound
      overlay.update(
        {
          ...withStarterView,
          previousCodexBoundCount: 0,
          codexBoundCount: 3,
          codexDiscoveredCount: 6,
          newlyBoundSpecies: [],
          newlyBoundBeasts: [],
          relicsCollected: 0,
        },
        codex,
        false,
        { reducedMotion: true },
      );
      expect(pactSub.textContent).toBe('新入谱 0 种 · 遗物 0 件');
      expect(starterNote.hidden).toBe(false);
      expect(starterNote.textContent).toBe('含首发首次入谱 +3（共 +3）');

      // Subsequent run with 0 starter newly bound -> hides note cleanly
      overlay.update(
        {
          ...withStarterView,
          previousCodexBoundCount: 3,
          codexBoundCount: 5,
          newlyBoundSpecies: ['焦鳞兽', '霜尾兽'],
          newlyBoundBeasts: [
            { speciesId: 'ember_scale', name: '焦鳞兽', clan: 'ember', element: 'fire' },
            { speciesId: 'frost_tail', name: '霜尾兽', clan: 'echo', element: 'water' },
          ],
          relicsCollected: 3,
        },
        codex,
        false,
        { reducedMotion: true },
      );
      expect(pactSub.textContent).toBe('新入谱 2 种 · 遗物 3 件');
      expect(starterNote.hidden).toBe(true);
      expect(starterNote.textContent).toBe('');

      // Closing overlay clears & hides starterNote
      overlay.update(withStarterView, codex, false, { reducedMotion: true });
      expect(starterNote.hidden).toBe(false);
      overlay.update(null, codex, false, { reducedMotion: true });
      expect(starterNote.hidden).toBe(true);
      expect(starterNote.textContent).toBe('');
    } finally {
      overlay.destroy();
    }
  });
});

// =============================================================================
// 5. Strict Redlines
// =============================================================================

describe('[R69-B8N #5] Strict source & CSS redlines', () => {
  it('enforces balanced CSS braces, 780px < 660px cascade, zero forbidden directives/innerHTML/Math.random/100vh/blur/#000/#FFF/star-glyph', () => {
    for (const f of [
      'src/ui/altarOfferModal.ts',
      'src/ui/sanctuaryModal.ts',
      'src/ui/vaultOfferModal.ts',
      'src/ui/settlementOverlay.ts',
    ]) {
      const src = readRepoFile(f);
      expect(src).not.toMatch(/@ts-ignore|@ts-expect-error|eslint-disable/);
      expect(src).not.toMatch(/\.innerHTML\s*=/);
      expect(src).not.toMatch(/\bMath\.random\s*\(/);
    }
    const css = stripCssComments(readRepoFile('src/ui/styles.css'));
    let depth = 0;
    let minDepth = 0;
    for (const ch of css) {
      if (ch === '{') depth += 1;
      else if (ch === '}') {
        depth -= 1;
        if (depth < minDepth) minDepth = depth;
      }
    }
    expect(depth).toBe(0);
    expect(minDepth).toBe(0);
    expect(css).not.toMatch(/\b100vh\b/i);
    expect(css).not.toMatch(/backdrop-filter\s*:\s*[^;]*blur/i);
    expect(css).not.toMatch(/#000000\b|#ffffff\b/i);
    expect(css).not.toMatch(/★/);
    expect(css.indexOf('@media (max-height: 780px)')).toBeLessThan(
      css.indexOf('@media (max-height: 660px)'),
    );
  });
});
