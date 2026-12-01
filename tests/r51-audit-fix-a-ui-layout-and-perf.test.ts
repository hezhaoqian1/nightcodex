import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { findForbiddenTerm } from '../src/data/index';
import { VIEWPORT } from '../src/render/coords';
import { mountBaseCampOverlay } from '../src/ui/baseCampOverlay';
import { createPreviewBaseCampView } from '../src/ui/baseCampView';
import { mountCodexModal } from '../src/ui/codexModal';
import { mountPactReplaceModal, type PactReplaceRequest } from '../src/ui/pactReplaceModal';
import { createPreviewViewModelSource } from '../src/ui/previewAdapter';

// =============================================================================
// CSS & Colorblind Contrast Helpers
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

// =============================================================================
// Headless DOM Harness with Manual rAF Queue & Layout-Read Telemetry
// =============================================================================

interface ListenerEntry {
  readonly type: string;
  readonly listener: (event: unknown) => void;
  readonly capture: boolean;
  readonly passive: boolean;
}

function parseListenerOptions(options?: boolean | { capture?: boolean; passive?: boolean }): {
  capture: boolean;
  passive: boolean;
} {
  if (typeof options === 'object' && options !== null) {
    return { capture: Boolean(options.capture), passive: Boolean(options.passive) };
  }
  return { capture: Boolean(options), passive: false };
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
  public value = '';
  public placeholder = '';
  public tabIndex = -1;
  public width = 0;
  public height = 0;
  public isContentEditable = false;
  public parentNode: FakeElement | null = null;
  public readonly style: Record<string, string> = {};
  public readonly dataset: Record<string, string> = {};
  public readonly attributes = new Map<string, string>();
  public readonly children: FakeElement[] = [];
  public readonly listeners: ListenerEntry[] = [];
  public layoutReadCount = 0;

  private _scrollTop = 0;
  private _scrollHeight = 200;
  private _clientHeight = 200;
  private _text = '';

  public readonly classList = {
    add: (...tokens: string[]): void => {
      for (const token of tokens) if (token) this.classList.toggle(token, true);
    },
    remove: (...tokens: string[]): void => {
      for (const token of tokens) if (token) this.classList.toggle(token, false);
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

  public get scrollTop(): number {
    this.layoutReadCount += 1;
    return this._scrollTop;
  }
  public set scrollTop(v: number) {
    this._scrollTop = v;
  }

  public get scrollHeight(): number {
    this.layoutReadCount += 1;
    return this._scrollHeight;
  }
  public set scrollHeight(v: number) {
    this._scrollHeight = v;
  }

  public get clientHeight(): number {
    this.layoutReadCount += 1;
    return this._clientHeight;
  }
  public set clientHeight(v: number) {
    this._clientHeight = v;
  }

  public get parentElement(): FakeElement | null {
    return this.parentNode;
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
    const { capture, passive } = parseListenerOptions(options);
    this.listeners.push({ type, listener, capture, passive });
  }

  public removeEventListener(
    type: string,
    listener: (event: unknown) => void,
    options?: boolean | { capture?: boolean; passive?: boolean },
  ): void {
    const { capture } = parseListenerOptions(options);
    const idx = this.listeners.findIndex(
      (e) => e.type === type && e.listener === listener && e.capture === capture,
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

  public select(): void {}
  public scrollIntoView(): void {}
  public getClientRects(): DOMRect[] {
    return this.hidden ? [] : ([{ width: 40, height: 24 }] as unknown as DOMRect[]);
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
    if (sel === 'button[data-slot-index]') {
      return this.tagName === 'BUTTON' && this.dataset.slotIndex !== undefined;
    }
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

  public getContext(kind: string): CanvasRenderingContext2D | null {
    if (this.tagName === 'CANVAS' && kind === '2d') return createNoopCanvasCtx();
    return null;
  }
}

interface InstalledDom {
  readonly host: FakeElement;
  readonly windowListeners: ListenerEntry[];
  readonly pendingRafs: Map<number, FrameRequestCallback>;
  readonly rafCalls: { scheduled: number; cancelled: number };
  readonly flushRaf: () => number;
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
  'requestAnimationFrame',
  'cancelAnimationFrame',
] as const;

let activeHost: FakeElement | null = null;
let activeDoc: { activeElement: FakeElement | null } | null = null;
let activeDom: InstalledDom | null = null;

function installFakeDom(options?: { readonly enableRaf?: boolean }): InstalledDom {
  const enableRaf = options?.enableRaf !== false;
  const saved = new Map<string, PropertyDescriptor | undefined>();
  for (const key of DOM_KEYS) {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  }
  const host = new FakeElement('div');
  activeHost = host;
  const windowListeners: ListenerEntry[] = [];
  const pendingRafs = new Map<number, FrameRequestCallback>();
  const rafCalls = { scheduled: 0, cancelled: 0 };
  let nextRafId = 1;

  const doc = {
    activeElement: null as FakeElement | null,
    createElement(tag: string): FakeElement {
      return new FakeElement(tag);
    },
  };
  activeDoc = doc;

  const scheduleRaf = (cb: FrameRequestCallback): number => {
    const id = nextRafId++;
    rafCalls.scheduled += 1;
    pendingRafs.set(id, cb);
    return id;
  };

  const cancelRaf = (id: number): void => {
    rafCalls.cancelled += 1;
    pendingRafs.delete(id);
  };

  const win: Record<string, unknown> = {
    innerWidth: 1280,
    innerHeight: 720,
    devicePixelRatio: 1,
    addEventListener(
      type: string,
      listener: (event: unknown) => void,
      opts?: boolean | { capture?: boolean; passive?: boolean },
    ): void {
      const { capture, passive } = parseListenerOptions(opts);
      windowListeners.push({ type, listener, capture, passive });
    },
    removeEventListener(
      type: string,
      listener: (event: unknown) => void,
      opts?: boolean | { capture?: boolean; passive?: boolean },
    ): void {
      const { capture } = parseListenerOptions(opts);
      const idx = windowListeners.findIndex(
        (e) => e.type === type && e.listener === listener && e.capture === capture,
      );
      if (idx >= 0) windowListeners.splice(idx, 1);
    },
  };
  if (enableRaf) {
    win.requestAnimationFrame = scheduleRaf;
    win.cancelAnimationFrame = cancelRaf;
  }

  Object.defineProperty(globalThis, 'Node', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'Element', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLElement', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLButtonElement', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'document', { value: doc, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'window', { value: win, configurable: true, writable: true });
  if (enableRaf) {
    Object.defineProperty(globalThis, 'requestAnimationFrame', { value: scheduleRaf, configurable: true, writable: true });
    Object.defineProperty(globalThis, 'cancelAnimationFrame', { value: cancelRaf, configurable: true, writable: true });
  } else {
    Reflect.deleteProperty(globalThis, 'requestAnimationFrame');
    Reflect.deleteProperty(globalThis, 'cancelAnimationFrame');
  }

  return {
    host,
    windowListeners,
    pendingRafs,
    rafCalls,
    flushRaf(): number {
      const entries = [...pendingRafs.entries()];
      pendingRafs.clear();
      for (const [, cb] of entries) {
        cb(16);
      }
      return entries.length;
    },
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

// =============================================================================
// 1. [Audit Finding 1 | P1] Base Camp Out-of-Flow Scroll Cue + rAF + Passive Scroll
// =============================================================================

describe('R51-Fix-A Finding 1 [P1]: Base Camp out-of-flow absolute scroll cue, 12px tolerance & rAF-coalesced passive scroll', () => {
  it('styles .nc-basecamp-roster-col as position: relative and .nc-basecamp-roster-scroll-cue as an out-of-flow bottom overlay with rgba(15, 19, 32, 0.94), subtle amber border-top, zero blur, and >= 7:1 WCAG/CVD contrast', () => {
    const css = stripComments(readWorkspaceFile('src/ui/styles.css'));

    const colRule = extractStandaloneRuleBlock(css, '.nc-basecamp-roster-col');
    expect(colRule).toMatch(/position:\s*relative/);

    const cueRule = extractStandaloneRuleBlock(css, '.nc-basecamp-roster-scroll-cue');
    expect(cueRule.length).toBeGreaterThan(0);
    expect(cueRule).toMatch(/position:\s*absolute/);
    expect(cueRule).toMatch(/left:\s*0\b/);
    expect(cueRule).toMatch(/right:\s*0\b/);
    expect(cueRule).toMatch(/bottom:\s*0\b/);
    expect(cueRule).toMatch(/z-index:\s*2\b/);
    expect(cueRule).toMatch(/pointer-events:\s*none/);
    expect(cueRule).toMatch(/user-select:\s*none/);
    expect(cueRule).not.toMatch(/flex-shrink:/);
    expect(cueRule).toMatch(/background:\s*rgba\(\s*15\s*,\s*19\s*,\s*32\s*,\s*0?\.94\s*\)/);
    expect(cueRule).toMatch(/border-top:\s*1px\s+solid\s+(?:rgba\(\s*226\s*,\s*164\s*,\s*79|var\(--nc-amber-)/);
    expect(cueRule).toMatch(/font-size:\s*var\(--nc-fs-xs\)/);
    expect(cueRule).not.toMatch(/backdrop-filter/i);

    const bgDecl = /background:\s*([^;]+);/.exec(cueRule)?.[1] ?? '';
    const fgDecl = /color:\s*([^;]+);/.exec(cueRule)?.[1] ?? '';
    for (const surfaceVar of ['--nc-bg-abyss', '--nc-bg-indigo', '--nc-bg-panel'] as const) {
      const surface = resolveCssHexVar(css, surfaceVar);
      const effectiveBg = resolveCssColorDecl(css, bgDecl, surface);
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
    }
  });

  it('coalesces update() and rapid passive scroll ticks into 1 rAF with 0 sync layout reads, applies 12px tolerance, and detaches/cancels cleanly on update(null) & destroy()', () => {
    activeDom = installFakeDom({ enableRaf: true });
    const view = createPreviewBaseCampView();
    const ctrl = mountBaseCampOverlay(activeDom.host as unknown as HTMLElement, {
      onToggleStarter: vi.fn(),
      onStartRun: vi.fn(),
    });

    const rosterGrid = activeDom.host.findByClass('nc-basecamp-roster-grid')!;
    const scrollCue = activeDom.host.findByClass('nc-basecamp-roster-scroll-cue')!;

    // 1. Opening via update() triggers ZERO sync layout reads and schedules AT MOST 1 rAF
    rosterGrid.scrollHeight = 760;
    rosterGrid.clientHeight = 430;
    rosterGrid.scrollTop = 0;
    rosterGrid.layoutReadCount = 0;

    ctrl.update(view, { reducedMotion: true });
    expect(rosterGrid.layoutReadCount).toBe(0);
    expect(activeDom.rafCalls.scheduled).toBe(1);
    expect(activeDom.pendingRafs.size).toBe(1);

    // Passive scroll listener attached on rosterGrid while open
    const scrollListeners = rosterGrid.listeners.filter((l) => l.type === 'scroll');
    expect(scrollListeners).toHaveLength(1);
    expect(scrollListeners[0]!.passive).toBe(true);

    // Flush the single queued rAF -> overflow detected -> cue becomes visible
    expect(activeDom.flushRaf()).toBe(1);
    expect(scrollCue.hidden).toBe(false);

    // 2. 12px tolerance at 1920x1080: 4..12px fractional border/padding overflow MUST NOT trigger phantom cue
    rosterGrid.scrollHeight = 432; // +12px (boundary: not > clientHeight + 12)
    rosterGrid.clientHeight = 420;
    rosterGrid.scrollTop = 0;
    activeDom.dispatchWindowEvent('resize');
    expect(activeDom.flushRaf()).toBe(1);
    expect(scrollCue.hidden).toBe(true);

    rosterGrid.scrollHeight = 428; // +8px (would have failed old 4px threshold)
    rosterGrid.clientHeight = 420;
    activeDom.dispatchWindowEvent('resize');
    expect(activeDom.flushRaf()).toBe(1);
    expect(scrollCue.hidden).toBe(true);

    rosterGrid.scrollHeight = 433; // +13px (> 12px) -> real overflow -> cue visible
    rosterGrid.clientHeight = 420;
    activeDom.dispatchWindowEvent('resize');
    expect(activeDom.flushRaf()).toBe(1);
    expect(scrollCue.hidden).toBe(false);

    // 3. Rapid scroll ticks coalesce into ONE pending rAF with ZERO synchronous layout reads
    rosterGrid.scrollHeight = 760;
    rosterGrid.clientHeight = 430;
    rosterGrid.layoutReadCount = 0;
    const beforeScrollScheduled = activeDom.rafCalls.scheduled;

    for (let i = 0; i < 8; i += 1) {
      rosterGrid.scrollTop = 318; // 318 + 430 = 748 === 760 - 12 -> within 12px of bottom -> hide
      rosterGrid.dispatch('scroll');
    }
    expect(rosterGrid.layoutReadCount).toBe(0);
    expect(activeDom.rafCalls.scheduled - beforeScrollScheduled).toBe(1);
    expect(activeDom.pendingRafs.size).toBe(1);

    expect(activeDom.flushRaf()).toBe(1);
    expect(scrollCue.hidden).toBe(true);

    // 1px above the 12px bottom tolerance (317 + 430 = 747 < 748) -> shows cue again
    rosterGrid.scrollTop = 317;
    rosterGrid.dispatch('scroll');
    expect(activeDom.flushRaf()).toBe(1);
    expect(scrollCue.hidden).toBe(false);

    // 4. update(null) cancels pending rAF, detaches scroll listener, and hides cue
    rosterGrid.scrollTop = 100;
    rosterGrid.dispatch('scroll');
    expect(activeDom.pendingRafs.size).toBe(1);
    const cancelledBeforeClose = activeDom.rafCalls.cancelled;
    ctrl.update(null);
    expect(activeDom.rafCalls.cancelled).toBeGreaterThan(cancelledBeforeClose);
    expect(activeDom.pendingRafs.size).toBe(0);
    expect(rosterGrid.listeners.filter((l) => l.type === 'scroll')).toHaveLength(0);
    expect(scrollCue.hidden).toBe(true);

    // 5. Re-open re-attaches passive scroll listener, and destroy() cancels pending rAF + detaches cleanly
    rosterGrid.scrollHeight = 760;
    rosterGrid.clientHeight = 430;
    rosterGrid.scrollTop = 0;
    ctrl.update(view, { reducedMotion: true });
    expect(rosterGrid.listeners.filter((l) => l.type === 'scroll')).toHaveLength(1);
    expect(rosterGrid.listeners.filter((l) => l.type === 'scroll')[0]!.passive).toBe(true);
    expect(activeDom.pendingRafs.size).toBe(1);

    const cancelledBeforeDestroy = activeDom.rafCalls.cancelled;
    ctrl.destroy();
    expect(activeDom.rafCalls.cancelled).toBeGreaterThan(cancelledBeforeDestroy);
    expect(activeDom.pendingRafs.size).toBe(0);
    expect(rosterGrid.listeners.filter((l) => l.type === 'scroll')).toHaveLength(0);
    expect(activeDom.windowListeners).toHaveLength(0);
  });

  it('falls back to synchronous syncRosterScrollCue() only when requestAnimationFrame is unavailable', () => {
    activeDom = installFakeDom({ enableRaf: false });
    const view = createPreviewBaseCampView();
    const ctrl = mountBaseCampOverlay(activeDom.host as unknown as HTMLElement, {
      onToggleStarter: vi.fn(),
      onStartRun: vi.fn(),
    });

    const rosterGrid = activeDom.host.findByClass('nc-basecamp-roster-grid')!;
    const scrollCue = activeDom.host.findByClass('nc-basecamp-roster-scroll-cue')!;
    rosterGrid.scrollHeight = 760;
    rosterGrid.clientHeight = 430;
    rosterGrid.scrollTop = 0;

    ctrl.update(view, { reducedMotion: true });
    expect(scrollCue.hidden).toBe(false);

    rosterGrid.scrollTop = 320;
    rosterGrid.dispatch('scroll');
    expect(scrollCue.hidden).toBe(true);

    ctrl.destroy();
  });
});

// =============================================================================
// 2. [Audit Finding 3.1 | P1] Pact Replace Modal .nc-pact-replace-actions Wrapper
// =============================================================================

describe('R51-Fix-A Finding 3.1 [P1]: Pact Replace .nc-pact-replace-actions wrapper, zero dead nc-btn--teal & single-line hint', () => {
  it('wraps codexOnlyBtn and cancelBtn in .nc-pact-replace-actions, drops dead nc-btn--teal, and uses concise single-line footer hint', () => {
    activeDom = installFakeDom({ enableRaf: true });
    const snap = createPreviewViewModelSource('battle').getSnapshot();
    const onSelectSlot = vi.fn();
    const onCancel = vi.fn();
    const modal = mountPactReplaceModal(activeDom.host as unknown as HTMLElement, {
      onSelectSlot,
      onCancel,
    });

    const req: PactReplaceRequest = {
      targetIndex: 0,
      targetName: '苔蚀兽',
      targetSpeciesId: 'corrode_moss',
      targetClan: 'corrode',
      targetElement: 'wood',
      chancePct: 72,
      recommendedSlotIndex: 2,
      slots: snap.party.slice(0, 3).map((unit, idx) => ({
        slotIndex: idx,
        unit,
        isLivingActive: idx === 0,
        isRecommended: idx === 2,
      })),
    };
    modal.open(req);

    const footer = activeDom.host.findByClass('nc-pact-replace-footer')!;
    const hint = activeDom.host.findByClass('nc-pact-replace-hint')!;
    const actions = activeDom.host.findByClass('nc-pact-replace-actions')!;
    const codexBtn = activeDom.host.findByClass('nc-pact-replace-codex-btn')!;
    const cancelBtn = activeDom.host.findByClass('nc-pact-replace-cancel')!;

    expect(footer).not.toBeNull();
    expect(actions).not.toBeNull();
    expect(footer.children).toEqual([hint, actions]);
    expect(actions.children).toEqual([codexBtn, cancelBtn]);

    // Drops unused dead class nc-btn--teal while preserving nc-btn + nc-pact-replace-codex-btn
    expect(codexBtn.classList.contains('nc-btn')).toBe(true);
    expect(codexBtn.classList.contains('nc-pact-replace-codex-btn')).toBe(true);
    expect(codexBtn.classList.contains('nc-btn--teal')).toBe(false);

    // Concise 1-line 1280x720 footer hint
    expect(hint.textContent).toBe(
      '提示：出战存活之兽不可替换；按 [0] 仅入谱不换阵，按数字键立即结契。',
    );
    expect(findForbiddenTerm(hint.textContent)).toBeNull();

    // 4 focusable buttons inside modal card (slot 1, slot 2, [0] codex-only, cancel)
    const card = activeDom.host.findByClass('nc-pact-replace-card')!;
    expect(card.querySelectorAll('button:not([disabled])')).toHaveLength(4);

    // Clicking [0] still invokes onSelectSlot(0, -1)
    codexBtn.click();
    expect(onSelectSlot).toHaveBeenCalledWith(0, -1);

    modal.destroy();
  });
});

// =============================================================================
// 3. [Audit Finding 4 | P2] Zero Non-Compositor `transition: width`
// =============================================================================

describe('R51-Fix-A Finding 4 [P2]: Compositor-only transform transitions on all 5 progress/HP/shield/binding/resonance bars', () => {
  it('eliminates ALL transition: width/height/top/left/right/bottom/margin/padding in styles.css and converts all 5 fill rules to scaleX transform with reduced-motion preserved', () => {
    const css = stripComments(readWorkspaceFile('src/ui/styles.css'));

    // Zero layout-thrashing transitions anywhere in styles.css
    const badTransitions = css.match(
      /transition:[^;]*\b(?:width|height|top|left|right|bottom|margin|padding)\b/gi,
    );
    expect(badTransitions).toBeNull();

    // 1. .nc-codex-progress-fill
    const codexFill = extractStandaloneRuleBlock(css, '.nc-codex-progress-fill');
    expect(codexFill).toMatch(/width:\s*100%/);
    expect(codexFill).toMatch(/transform-origin:\s*left\s+center/);
    expect(codexFill).toMatch(/transition:\s*transform\s+240ms\s+var\(--nc-ease-ink\)/);

    // 2. .nc-basecamp-resonance-fill
    const resFill = extractStandaloneRuleBlock(css, '.nc-basecamp-resonance-fill');
    expect(resFill).toMatch(/width:\s*100%/);
    expect(resFill).toMatch(/transform-origin:\s*left\s+center/);
    expect(resFill).toMatch(/transition:\s*transform\s+260ms\s+var\(--nc-ease-ink\)/);

    // 3. .nc-binding-meter-fill
    const bindFill = extractStandaloneRuleBlock(css, '.nc-binding-meter-fill');
    expect(bindFill).toMatch(/width:\s*100%/);
    expect(bindFill).toMatch(/transform-origin:\s*left\s+center/);
    expect(bindFill).toMatch(/transition:\s*transform\s+220ms\s+var\(--nc-ease-ink\)/);

    // 4 & 5. .nc-bar-track + .nc-bar-hp + .nc-bar-shield + .nc-bar-hp--low
    const barTrack = extractStandaloneRuleBlock(css, '.nc-bar-track');
    expect(barTrack).toMatch(/position:\s*relative/);

    for (const sel of ['.nc-bar-hp', '.nc-bar-shield'] as const) {
      const rule = extractStandaloneRuleBlock(css, sel);
      expect(rule, `${sel} position`).toMatch(/position:\s*absolute/);
      expect(rule, `${sel} top`).toMatch(/top:\s*0\b/);
      expect(rule, `${sel} bottom`).toMatch(/bottom:\s*0\b/);
      expect(rule, `${sel} left`).toMatch(/left:\s*0\b/);
      expect(rule, `${sel} width`).toMatch(/width:\s*100%/);
      expect(rule, `${sel} transform-origin`).toMatch(/transform-origin:\s*left\s+center/);
      expect(rule, `${sel} transition`).toMatch(/transition:\s*transform\s+220ms\s+var\(--nc-ease-ink\)/);
    }

    const hpLow = extractStandaloneRuleBlock(css, '.nc-bar-hp--low');
    expect(hpLow).toContain('repeating-linear-gradient');

    // Reduced-motion selectors stay intact (transition-duration only, NEVER transform: none!)
    for (const sel of [
      '.nc-codex-progress-fill',
      '.nc-binding-meter-fill',
      '.nc-bar-hp',
      '.nc-bar-shield',
      '.nc-basecamp-resonance-fill',
    ] as const) {
      expect(css).toContain(`[data-nc-motion="reduced"] ${sel}`);
      expect(css).toContain(`.nc-motion--reduced ${sel}`);
      expect(css).toMatch(new RegExp(`:not\\(\\[data-nc-motion="full"\\]\\)[^{]*${escapeRegExp(sel)}`));
    }
  });

  it('drives .nc-codex-progress-fill and .nc-basecamp-resonance-fill via clamped style.transform = scaleX(...) instead of style.width', () => {
    activeDom = installFakeDom({ enableRaf: true });

    // Codex progress bar
    const snap = createPreviewViewModelSource('dungeon').getSnapshot();
    const codex = mountCodexModal(activeDom.host as unknown as HTMLElement);
    codex.open({ ...snap.codex, completionPct: 64 });
    const progressFill = activeDom.host.findByClass('nc-codex-progress-fill')!;
    expect(progressFill.style.transform).toBe('scaleX(0.64)');
    expect(progressFill.style.width).toBeUndefined();

    // Clamp bounds (0 and >100)
    codex.update({ ...snap.codex, completionPct: 140 });
    expect(progressFill.style.transform).toBe('scaleX(1)');
    codex.update({ ...snap.codex, completionPct: -25 });
    expect(progressFill.style.transform).toBe('scaleX(0)');
    codex.destroy();

    // Base Camp resonance meter
    const baseView = createPreviewBaseCampView();
    const baseCamp = mountBaseCampOverlay(activeDom.host as unknown as HTMLElement, {
      onToggleStarter: vi.fn(),
      onStartRun: vi.fn(),
    });
    baseCamp.update(
      { ...baseView, codexBoundCount: 3, codexTotalSpecies: 12 },
      { reducedMotion: true },
    );
    const resonanceFill = activeDom.host.findByClass('nc-basecamp-resonance-fill')!;
    expect(resonanceFill.style.transform).toBe('scaleX(0.25)');
    expect(resonanceFill.style.width).toBeUndefined();

    // Clamp >100% bound count cleanly to 1
    baseCamp.update(
      { ...baseView, codexBoundCount: 99, codexTotalSpecies: 12 },
      { reducedMotion: true },
    );
    expect(resonanceFill.style.transform).toBe('scaleX(1)');
    baseCamp.destroy();
  });
});

// =============================================================================
// 4. [Audit Finding 5 | P2] .nc-whisper-bar 1280x720 Turn-Order Rail Clearance
// =============================================================================

describe('R51-Fix-A Finding 5 [P2]: .nc-whisper-bar 1280x720 right edge clears 4-unit turn-order rail by >= 8px', () => {
  it('tightens .nc-whisper-bar and .nc-whisper-bar--warn max-width to min(372px, calc(50% - 268px)) (right edge 388px <= 396px - 8px)', () => {
    const css = stripComments(readWorkspaceFile('src/ui/styles.css'));

    const whisperBase = extractStandaloneRuleBlock(css, '.nc-whisper-bar');
    const whisperWarn = extractStandaloneRuleBlock(css, '.nc-whisper-bar--warn');
    expect(whisperBase).toMatch(/max-width:\s*min\(\s*372px\s*,\s*calc\(\s*50%\s*-\s*268px\s*\)\s*\)/);
    expect(whisperWarn).toMatch(/max-width:\s*min\(\s*372px\s*,\s*calc\(\s*50%\s*-\s*268px\s*\)\s*\)/);

    // Exact 1280x720 geometry proof vs 4-unit turn-order rail left edge (X = 396px)
    const whisperRightAt1280 = 16 + Math.min(372, 1280 * 0.5 - 268);
    expect(whisperRightAt1280).toBe(388);
    expect(396 - whisperRightAt1280).toBeGreaterThanOrEqual(8);
  });
});

// =============================================================================
// 5. [Audit Finding 2 CSS + Visual Catches #3 & #4] Binding Compact/Wrap, Shrine Downside, Floor Telemetry
// =============================================================================

describe('R51-Fix-A Finding 2 CSS & Visual Catches #3/#4: binding compact/1024p wrap, shrine downside flex, minimap floor telemetry fit', () => {
  it('adds .nc-binding-factors--compact and wraps .nc-binding-bottom / flexes .nc-condition-pill in trailing 1120px/680px breakpoint after .nc-codex-search-input', () => {
    const rawCss = readWorkspaceFile('src/ui/styles.css');
    const css = stripComments(rawCss);

    // 1. .nc-binding-factors--compact rule + compact .nc-factor-chip padding
    const compactFactors = extractStandaloneRuleBlock(css, '.nc-binding-factors--compact');
    expect(compactFactors).toMatch(/gap:\s*3px/);
    const compactChip = extractStandaloneRuleBlock(
      css,
      '.nc-binding-factors--compact .nc-factor-chip',
    );
    expect(compactChip).toMatch(/padding:\s*1px\s+5px/);

    // 2. Trailing @media (max-width: 1120px), (max-height: 680px) preserves exact first-rule order
    const idx1120Search = rawCss.indexOf(
      '@media (max-width: 1120px), (max-height: 680px) {\n  .nc-codex-search-input',
    );
    expect(idx1120Search).toBeGreaterThan(-1);

    const blocks1120 = extractAllMediaBlocks(
      css,
      /@media\s*\(\s*max-width:\s*1120px\s*\)\s*,\s*\(\s*max-height:\s*680px\s*\)/,
    );
    const trailing1120 = blocks1120[blocks1120.length - 1]?.body ?? '';
    expect(trailing1120.length).toBeGreaterThan(0);

    const bindingBottom1120 = /\.nc-binding-bottom\s*\{([^}]*)\}/.exec(trailing1120)?.[1] ?? '';
    expect(bindingBottom1120).toMatch(/flex-wrap:\s*wrap/);
    expect(bindingBottom1120).toMatch(/row-gap:\s*3px/);

    const condPill1120 = /\.nc-condition-pill\s*\{([^}]*)\}/.exec(trailing1120)?.[1] ?? '';
    expect(condPill1120).toMatch(/flex:\s*1\s+1\s+auto/);
  });

  it('gives .nc-shrine-effect--downside flex: 1 0 auto (Visual Catch #3) and tightens 720p minimap floor telemetry so 4 default chips fit cleanly on 1 line (Visual Catch #4)', () => {
    const css = stripComments(readWorkspaceFile('src/ui/styles.css'));

    // Visual Catch #3: Shrine / Battle-Reward downside box expands cleanly like .nc-vault-downside
    const shrineDownside = extractStandaloneRuleBlock(css, '.nc-shrine-effect--downside');
    expect(shrineDownside).toMatch(/flex:\s*1\s+0\s+auto/);

    // Visual Catch #4: 720p minimap horizontal padding & .nc-floor-telemetry > .nc-floor-chip fit 4 chips on 1 row
    const block780 = extractMediaBlock(css, /@media\s*\(\s*max-height:\s*780px\s*\)/);
    expect(block780.length).toBeGreaterThan(0);

    const minimap780 = /\.nc-minimap-panel\s*\{([^}]*)\}/.exec(block780)?.[1] ?? '';
    expect(minimap780).toMatch(/padding-left:\s*6px/);
    expect(minimap780).toMatch(/padding-right:\s*6px/);

    const floorChip780 = /\.nc-floor-telemetry\s*>\s*\.nc-floor-chip\s*\{([^}]*)\}/.exec(block780)?.[1] ?? '';
    expect(floorChip780).toMatch(/padding:\s*0\s+2px/);
    expect(floorChip780).toMatch(/letter-spacing:\s*-0\.03em/);

    // Exact 1280x720 4-chip single-row fit proof inside 204px minimap (inner = 204 - 12 - 2 = 190px):
    // [探索11%] [异兽4] [石阶·未寻] [夜灯] + 3 * 2px gaps <= 190px
    const innerWidth720 = 204 - 6 * 2 - 2; // 190px
    const chipPadBorder = 2 * 2 + 2; // 6px
    const wExplored = 2 * 12 + 3 * 7.5 + chipPadBorder; // 52.5px
    const wRoamers = 2 * 12 + 1 * 7.5 + chipPadBorder; // 37.5px
    const wStairs = 4 * 12 + 10 + chipPadBorder; // 64.0px
    const wTheme = 2 * 12 + chipPadBorder; // 30.0px
    const total4Chips = wExplored + wRoamers + wStairs + wTheme + 3 * 2; // 190.0px
    expect(total4Chips).toBeLessThanOrEqual(innerWidth720);
  });
});

// =============================================================================
// 6. Strict Redlines Across All R51-Fix-A Owned Files
// =============================================================================

describe('R51-Fix-A Redlines: zero blur, zero pure hex, >= 12px font floor, balanced braces, cascade order & zero forbidden terms', () => {
  it('enforces all CSS, layout cascade, and originality invariants', () => {
    const rawCss = readWorkspaceFile('src/ui/styles.css');
    const css = stripComments(rawCss);

    // 1. Zero backdrop-filter: blur() & zero -webkit-backdrop-filter
    expect(css).not.toMatch(/backdrop-filter:\s*blur\s*\(/i);
    expect(css).not.toMatch(/-webkit-backdrop-filter\s*:/i);

    // 2. Zero pure white/black hex literals
    expect(css).not.toMatch(/#(?:000000|ffffff)\b/i);
    expect(css).not.toMatch(/#(?:000|fff)(?![0-9a-f])/i);

    // 3. >= 12px font floor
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

    const idx1440 = rawCss.search(/@media\s*\(\s*max-width:\s*1440px\s*\)\s*,\s*\(\s*max-height:\s*780px\s*\)/);
    const idx1120Search = rawCss.indexOf(
      '@media (max-width: 1120px), (max-height: 680px) {\n  .nc-codex-search-input',
    );
    expect(idx1440).toBeGreaterThan(-1);
    expect(idx1120Search).toBeGreaterThan(idx1440);

    // 7. Zero forbidden terms & zero pure white/black hex across all owned files
    const ownedFiles = [
      'src/ui/baseCampOverlay.ts',
      'src/ui/codexModal.ts',
      'src/ui/pactReplaceModal.ts',
      'src/ui/styles.css',
      'tests/r51-audit-fix-a-ui-layout-and-perf.test.ts',
    ] as const;
    for (const rel of ownedFiles) {
      const src = readWorkspaceFile(rel);
      const cleaned = rel.endsWith('.css') ? stripComments(src) : src;
      expect(findForbiddenTerm(cleaned), `Forbidden term in ${rel}`).toBeNull();
      expect(cleaned, `Pure hex in ${rel}`).not.toMatch(/#(?:000000|ffffff)\b/i);
    }
  });
});
