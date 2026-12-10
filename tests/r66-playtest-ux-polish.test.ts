import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import { createRun } from '../src/sim/index';
import { findForbiddenTerm } from '../src/data/index';
import { mountHud } from '../src/ui/hud';
import { projectRunStateToViewModel } from '../src/ui/liveAdapter';
import { createPreviewViewModelSource } from '../src/ui/previewAdapter';
import { mountSettlementOverlay } from '../src/ui/settlementOverlay';
import { resolveExploreOnboardingHint } from '../src/scenes/sceneHelpers';
import type { BattleView, SettlementView, UiViewModel, UnitView } from '../src/ui/viewModel';

// =============================================================================
// Shared CSS & WCAG 2.1 AA / CVD Helpers
// =============================================================================

type Rgb = readonly [number, number, number];

const WORKTREE_ROOT = path.resolve(import.meta.dirname, '..');

function readRepoFile(relPath: string): string {
  return fs.readFileSync(path.join(WORKTREE_ROOT, relPath), 'utf8');
}

function stripCssComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, '');
}

function extractStandaloneRuleBlock(css: string, selector: string): string {
  let idx = 0;
  while (idx < css.length) {
    const pos = css.indexOf(selector, idx);
    if (pos < 0) return '';
    const before = pos === 0 ? '\n' : css[pos - 1]!;
    const afterPos = pos + selector.length;
    const after = css[afterPos] ?? '';
    const validBefore = /[\s{};]/.test(before);
    const validAfter = /\s/.test(after) || after === '{';
    if (validBefore && validAfter) {
      let open = afterPos;
      while (open < css.length && /\s/.test(css[open]!)) open += 1;
      if (css[open] === '{') {
        const close = css.indexOf('}', open + 1);
        if (close > open) {
          return css.slice(open + 1, close);
        }
      }
    }
    idx = pos + selector.length;
  }
  return '';
}

function extractMediaBlock(css: string, headerRe: RegExp): string {
  const m = headerRe.exec(css);
  if (!m || m.index === undefined) return '';
  const open = css.indexOf('{', m.index);
  if (open < 0) return '';
  let depth = 0;
  for (let i = open; i < css.length; i += 1) {
    if (css[i] === '{') depth += 1;
    else if (css[i] === '}') {
      depth -= 1;
      if (depth === 0) return css.slice(open + 1, i);
    }
  }
  return '';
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
  const escaped = varName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const m = new RegExp(`${escaped}\\s*:\\s*(#[0-9a-fA-F]{6})`).exec(css);
  expect(m, `Missing CSS variable ${varName}`).not.toBeNull();
  return parseHexColor(m![1]!);
}

function blendRgba(fg: Rgb, alpha: number, bg: Rgb): Rgb {
  return [
    Math.round(fg[0] * alpha + bg[0] * (1 - alpha)),
    Math.round(fg[1] * alpha + bg[1] * (1 - alpha)),
    Math.round(fg[2] * alpha + bg[2] * (1 - alpha)),
  ];
}

function srgbToLinear(c: number): number {
  const s = c / 255;
  return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
}

function linearToSrgb(l: number): number {
  const clamped = Math.max(0, Math.min(1, l));
  const v = clamped <= 0.0031308 ? clamped * 12.92 : 1.055 * Math.pow(clamped, 1 / 2.4) - 0.055;
  return Math.round(v * 255);
}

function relativeLuminance(rgb: Rgb): number {
  return (
    0.2126 * srgbToLinear(rgb[0]) +
    0.7152 * srgbToLinear(rgb[1]) +
    0.0722 * srgbToLinear(rgb[2])
  );
}

function contrastRatio(a: Rgb, b: Rgb): number {
  const la = relativeLuminance(a);
  const lb = relativeLuminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

const VIENOT_PROT: readonly number[] = [
  0.152286, 1.052583, -0.204868, 0.114503, 0.786281, 0.099216, -0.003882, -0.048116, 1.051998,
];

const VIENOT_DEUT: readonly number[] = [
  0.367322, 0.860646, -0.227968, 0.280085, 0.672501, 0.047413, -0.01182, 0.04294, 0.968881,
];

function simulateCvd(rgb: Rgb, matrix: readonly number[]): Rgb {
  const r = srgbToLinear(rgb[0]);
  const g = srgbToLinear(rgb[1]);
  const b = srgbToLinear(rgb[2]);
  return [
    linearToSrgb(matrix[0]! * r + matrix[1]! * g + matrix[2]! * b),
    linearToSrgb(matrix[3]! * r + matrix[4]! * g + matrix[5]! * b),
    linearToSrgb(matrix[6]! * r + matrix[7]! * g + matrix[8]! * b),
  ];
}

function expectWcagAllModes(fg: Rgb, bg: Rgb, minRatio: number, label: string): void {
  expect(contrastRatio(fg, bg), `${label} (Normal)`).toBeGreaterThanOrEqual(minRatio);
  expect(
    contrastRatio(simulateCvd(fg, VIENOT_PROT), simulateCvd(bg, VIENOT_PROT)),
    `${label} (Protanopia)`,
  ).toBeGreaterThanOrEqual(minRatio);
  expect(
    contrastRatio(simulateCvd(fg, VIENOT_DEUT), simulateCvd(bg, VIENOT_DEUT)),
    `${label} (Deuteranopia)`,
  ).toBeGreaterThanOrEqual(minRatio);
}

const SLANG_RE =
  /构筑|面板|破防|大招|真伤|吃满|普攻|掉血|遗物池|集火|血线|爆发输出|速攻收割/;
const ENG_STAT_RE = /\b(?:HP|ATK|DEF|SPD)\b/;

function assertCleanPlayerCopy(text: string, label: string): void {
  expect(findForbiddenTerm(text), `${label} forbidden term in "${text}"`).toBeNull();
  expect(SLANG_RE.test(text), `${label} slang in "${text}"`).toBe(false);
  expect(ENG_STAT_RE.test(text), `${label} English stat abbrev in "${text}"`).toBe(false);
  expect(text.includes('★'), `${label} Western star in "${text}"`).toBe(false);
}

// =============================================================================
// Minimal Instrumented Fake DOM (with style.setProperty/removeProperty + layout metrics)
// =============================================================================

interface MutationCounters {
  total: number;
  ops: string[];
  reset(): void;
  record(el: FakeElement, op: string): void;
}

let activeCounters: MutationCounters | null = null;
let activeHost: FakeElement | null = null;

class FakeClassList {
  constructor(private readonly el: FakeElement) {}
  private tokens(): string[] {
    return this.el._className.split(/\s+/).filter(Boolean);
  }
  contains(token: string): boolean {
    return this.tokens().includes(token);
  }
  add(...tokens: string[]): void {
    const set = new Set(this.tokens());
    let changed = false;
    for (const t of tokens) {
      if (t && !set.has(t)) {
        set.add(t);
        changed = true;
      }
    }
    if (changed) {
      activeCounters?.record(this.el, `classList.add(${tokens.join(',')})`);
      this.el._className = [...set].join(' ');
    }
  }
  remove(...tokens: string[]): void {
    const set = new Set(this.tokens());
    let changed = false;
    for (const t of tokens) {
      if (set.delete(t)) {
        changed = true;
      }
    }
    if (changed) {
      activeCounters?.record(this.el, `classList.remove(${tokens.join(',')})`);
      this.el._className = [...set].join(' ');
    }
  }
  toggle(token: string, force?: boolean): boolean {
    const has = this.contains(token);
    const want = force === undefined ? !has : force;
    if (want && !has) {
      this.add(token);
    } else if (!want && has) {
      this.remove(token);
    }
    return want;
  }
}

class FakeStyle {
  private readonly props = new Map<string, string>();
  public readonly proxy: Record<string, unknown>;

  constructor(private readonly el: FakeElement) {
    const self = this;
    this.proxy = new Proxy(
      {
        setProperty(name: string, value: string): void {
          const prev = self.props.get(name) ?? '';
          if (prev !== value) {
            activeCounters?.record(self.el, `style.setProperty(${name}=${value})`);
            self.props.set(name, value);
          } else {
            activeCounters?.record(self.el, `style.setProperty-same(${name}=${value})`);
          }
        },
        removeProperty(name: string): string {
          const prev = self.props.get(name) ?? '';
          activeCounters?.record(self.el, `style.removeProperty(${name})`);
          self.props.delete(name);
          return prev;
        },
        getPropertyValue(name: string): string {
          return self.props.get(name) ?? '';
        },
      } as Record<string, unknown>,
      {
        get(target, prop): unknown {
          if (typeof prop === 'string' && prop in target) {
            return target[prop];
          }
          if (typeof prop === 'string') {
            return self.props.get(prop) ?? '';
          }
          return undefined;
        },
        set(_target, prop, value): boolean {
          if (typeof prop === 'string') {
            const str = String(value ?? '');
            activeCounters?.record(self.el, `style.${prop}=${str}`);
            if (str === '') self.props.delete(prop);
            else self.props.set(prop, str);
          }
          return true;
        },
        deleteProperty(_target, prop): boolean {
          if (typeof prop === 'string') {
            activeCounters?.record(self.el, `style.delete(${prop})`);
            self.props.delete(prop);
          }
          return true;
        },
      },
    );
  }
}

function createNoopCtx(): Record<string, unknown> {
  return new Proxy(
    {},
    {
      get(_t, prop) {
        if (prop === 'measureText') return () => ({ width: 24 });
        if (prop === 'createLinearGradient' || prop === 'createRadialGradient') {
          return () => ({ addColorStop: () => {} });
        }
        return () => {};
      },
      set() {
        return true;
      },
    },
  );
}

class FakeElement {
  public readonly tagName: string;
  public _className = '';
  private _text = '';
  private _hidden = false;
  private _title = '';
  private _disabled = false;
  public tabIndex = -1;
  public type = '';
  public width = 0;
  public height = 0;
  public offsetLeft = 0;
  public offsetWidth = 0;
  public clientWidth = 0;
  public clientHeight = 0;
  public scrollHeight = 0;
  public scrollTop = 0;
  public parentNode: FakeElement | null = null;
  public readonly children: FakeElement[] = [];
  public readonly attrs = new Map<string, string>();
  public readonly dataset: Record<string, string> = {};
  public readonly classList: FakeClassList;
  public readonly style: Record<string, unknown>;
  public readonly listeners = new Map<string, Set<(ev: Record<string, unknown>) => void>>();

  constructor(tag: string) {
    this.tagName = tag.toUpperCase();
    this.classList = new FakeClassList(this);
    this.style = new FakeStyle(this).proxy;
  }

  get className(): string {
    return this._className;
  }
  set className(v: string) {
    activeCounters?.record(this, `className=${v}`);
    this._className = v;
  }

  get hidden(): boolean {
    return this._hidden;
  }
  set hidden(v: boolean) {
    activeCounters?.record(this, `hidden=${v}`);
    this._hidden = v;
  }

  get title(): string {
    return this._title;
  }
  set title(v: string) {
    activeCounters?.record(this, `title=${v}`);
    this._title = v;
  }

  get disabled(): boolean {
    return this._disabled;
  }
  set disabled(v: boolean) {
    activeCounters?.record(this, `disabled=${v}`);
    this._disabled = v;
  }

  get textContent(): string {
    if (this.children.length === 0) return this._text;
    return this._text + this.children.map((c) => c.textContent).join('');
  }
  set textContent(v: string) {
    activeCounters?.record(this, `textContent=${v}`);
    this._text = v;
    for (const c of this.children) c.parentNode = null;
    this.children.length = 0;
  }

  get isConnected(): boolean {
    let cur: FakeElement | null = this;
    while (cur !== null) {
      if (cur === activeHost) return true;
      cur = cur.parentNode;
    }
    return false;
  }

  setAttribute(name: string, value: string): void {
    activeCounters?.record(this, `setAttribute(${name}=${value})`);
    this.attrs.set(name, value);
    if (name.startsWith('data-')) {
      const camel = name
        .slice(5)
        .replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase());
      this.dataset[camel] = value;
    }
  }
  getAttribute(name: string): string | null {
    return this.attrs.get(name) ?? null;
  }
  removeAttribute(name: string): void {
    activeCounters?.record(this, `removeAttribute(${name})`);
    this.attrs.delete(name);
  }

  appendChild(child: FakeElement): FakeElement {
    activeCounters?.record(this, `appendChild(${child.tagName})`);
    if (child.parentNode) {
      child.parentNode.removeChild(child);
    }
    child.parentNode = this;
    this.children.push(child);
    return child;
  }
  removeChild(child: FakeElement): FakeElement {
    activeCounters?.record(this, `removeChild(${child.tagName})`);
    const idx = this.children.indexOf(child);
    if (idx >= 0) {
      this.children.splice(idx, 1);
      child.parentNode = null;
    }
    return child;
  }
  replaceChildren(...nodes: FakeElement[]): void {
    activeCounters?.record(this, `replaceChildren(${nodes.length})`);
    for (const c of this.children) c.parentNode = null;
    this.children.length = 0;
    this._text = '';
    for (const n of nodes) {
      n.parentNode = this;
      this.children.push(n);
    }
  }
  remove(): void {
    this.parentNode?.removeChild(this);
  }
  contains(node: FakeElement | null): boolean {
    let cur = node;
    while (cur !== null) {
      if (cur === this) return true;
      cur = cur.parentNode;
    }
    return false;
  }
  closest(selector: string): FakeElement | null {
    const cls = selector.startsWith('.') ? selector.slice(1) : null;
    const dataAttr =
      selector.startsWith('[') && selector.endsWith(']') ? selector.slice(1, -1) : null;
    let cur: FakeElement | null = this;
    while (cur !== null) {
      if (cls !== null && cur.classList.contains(cls)) return cur;
      if (dataAttr !== null && (cur.attrs.has(dataAttr) || (dataAttr === 'data-slot-index' && 'slotIndex' in cur.dataset))) {
        return cur;
      }
      cur = cur.parentNode;
    }
    return null;
  }
  addEventListener(type: string, fn: (ev: Record<string, unknown>) => void): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(fn);
  }
  removeEventListener(type: string, fn: (ev: Record<string, unknown>) => void): void {
    this.listeners.get(type)?.delete(fn);
  }
  dispatchEvent(ev: Record<string, unknown>): void {
    const type = String(ev.type ?? '');
    const eventObj: Record<string, unknown> = {
      target: this,
      currentTarget: this,
      preventDefault: () => {},
      stopPropagation: () => {},
      ...ev,
    };
    let cur: FakeElement | null = this;
    while (cur !== null) {
      eventObj.currentTarget = cur;
      const set = cur.listeners.get(type);
      if (set) {
        for (const fn of [...set]) fn(eventObj);
      }
      cur = cur.parentNode;
    }
  }
  focus(): void {
    this.dispatchEvent({ type: 'focusin', target: this });
  }
  blur(): void {
    this.dispatchEvent({ type: 'focusout', target: this, relatedTarget: null });
  }
  getContext(): Record<string, unknown> {
    return createNoopCtx();
  }
  getBoundingClientRect(): { left: number; top: number; width: number; height: number; right: number; bottom: number } {
    return {
      left: this.offsetLeft,
      top: 0,
      width: this.clientWidth || this.offsetWidth,
      height: this.clientHeight,
      right: this.offsetLeft + (this.clientWidth || this.offsetWidth),
      bottom: this.clientHeight,
    };
  }
  findAll(predicate: (el: FakeElement) => boolean): FakeElement[] {
    const out: FakeElement[] = [];
    const walk = (el: FakeElement): void => {
      if (predicate(el)) out.push(el);
      for (const c of el.children) walk(c);
    };
    walk(this);
    return out;
  }
  findByClass(cls: string): FakeElement | null {
    return this.findAll((el) => el.classList.contains(cls))[0] ?? null;
  }
  findAllByClass(cls: string): FakeElement[] {
    return this.findAll((el) => el.classList.contains(cls));
  }
}

interface InstalledFakeDom {
  readonly host: FakeElement;
  readonly counters: MutationCounters;
  readonly win: { innerWidth: number; innerHeight: number; dispatchResize(): void };
  restore(): void;
}

function installFakeDom(innerWidth = 1280, innerHeight = 720): InstalledFakeDom {
  const prevDoc = globalThis.document;
  const prevWin = globalThis.window;
  const prevEl = globalThis.Element;
  const prevNode = globalThis.Node;
  const prevHtmlEl = globalThis.HTMLElement;
  const prevRaf = globalThis.requestAnimationFrame;
  const prevCaf = globalThis.cancelAnimationFrame;

  const counters: MutationCounters = {
    total: 0,
    ops: [],
    reset() {
      this.total = 0;
      this.ops.length = 0;
    },
    record(el: FakeElement, op: string) {
      this.total += 1;
      this.ops.push(`${el.tagName}.${el._className.split(/\s+/)[0] || ''}:${op}`);
    },
  };
  activeCounters = counters;

  const host = new FakeElement('div');
  host.className = 'fake-host';
  activeHost = host;
  counters.reset();

  const winListeners = new Map<string, Set<(ev: Record<string, unknown>) => void>>();
  const fakeWindow = {
    innerWidth,
    innerHeight,
    devicePixelRatio: 1,
    addEventListener(type: string, fn: (ev: Record<string, unknown>) => void) {
      let set = winListeners.get(type);
      if (!set) {
        set = new Set();
        winListeners.set(type, set);
      }
      set.add(fn);
    },
    removeEventListener(type: string, fn: (ev: Record<string, unknown>) => void) {
      winListeners.get(type)?.delete(fn);
    },
    matchMedia: () => ({
      matches: false,
      addEventListener: () => {},
      removeEventListener: () => {},
    }),
    requestAnimationFrame: (cb: (t: number) => void) => {
      cb(0);
      return 1;
    },
    cancelAnimationFrame: () => {},
    dispatchResize() {
      const set = winListeners.get('resize');
      if (set) {
        for (const fn of [...set]) fn({ type: 'resize' });
      }
    },
  };

  const fakeDocument = {
    createElement: (tag: string) => new FakeElement(tag),
    head: new FakeElement('head'),
    body: host,
    activeElement: null,
    addEventListener: fakeWindow.addEventListener,
    removeEventListener: fakeWindow.removeEventListener,
    getElementById: () => null,
  };

  Object.defineProperty(globalThis, 'document', { value: fakeDocument, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'window', { value: fakeWindow, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'Element', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'Node', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLElement', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'requestAnimationFrame', {
    value: fakeWindow.requestAnimationFrame,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, 'cancelAnimationFrame', {
    value: fakeWindow.cancelAnimationFrame,
    configurable: true,
    writable: true,
  });

  return {
    host,
    counters,
    win: fakeWindow,
    restore() {
      activeCounters = null;
      activeHost = null;
      Object.defineProperty(globalThis, 'document', { value: prevDoc, configurable: true, writable: true });
      Object.defineProperty(globalThis, 'window', { value: prevWin, configurable: true, writable: true });
      Object.defineProperty(globalThis, 'Element', { value: prevEl, configurable: true, writable: true });
      Object.defineProperty(globalThis, 'Node', { value: prevNode, configurable: true, writable: true });
      Object.defineProperty(globalThis, 'HTMLElement', { value: prevHtmlEl, configurable: true, writable: true });
      Object.defineProperty(globalThis, 'requestAnimationFrame', { value: prevRaf, configurable: true, writable: true });
      Object.defineProperty(globalThis, 'cancelAnimationFrame', { value: prevCaf, configurable: true, writable: true });
    },
  };
}

let activeDom: InstalledFakeDom | null = null;

afterEach(() => {
  vi.restoreAllMocks();
  activeDom?.restore();
  activeDom = null;
});

function readCssVar(el: FakeElement, name: string): string {
  const getter = el.style.getPropertyValue as ((k: string) => string) | undefined;
  return typeof getter === 'function' ? getter(name) : String(el.style[name] ?? '');
}

// =============================================================================
// [R66-1][P1 UX] Anchor .nc-party-affix-popover to hovered/focused party slot
// =============================================================================

describe('[R66-1][P1 UX] .nc-party-affix-popover anchors to hovered/focused party slot via --nc-party-pop-left', () => {
  it('wires left: var(--nc-party-pop-left, 0px) on base popover + explore hover bridge and keeps battle dock & <=960px resets clean', () => {
    const css = stripCssComments(readRepoFile('src/ui/styles.css'));
    const popRule = extractStandaloneRuleBlock(css, '.nc-party-affix-popover');
    expect(popRule).toMatch(/left:\s*var\(\s*--nc-party-pop-left\s*,\s*0px\s*\)/);

    expect(css).toMatch(
      /\.nc-hud--party-affix-open\s+\.nc-binding-bar\[hidden\]\s*~\s*\.nc-bottom-dock\s+\.nc-party-strip::before\s*\{[^}]*left:\s*var\(\s*--nc-party-pop-left\s*,\s*0px\s*\)/,
    );

    const block1024 = extractMediaBlock(
      css,
      /@media\s*\(\s*min-width:\s*961px\s*\)\s*and\s*\(\s*max-width:\s*1120px\s*\)/,
    );
    expect(block1024).toMatch(
      /\.nc-binding-bar:not\(\[hidden\]\)\s*~\s*\.nc-bottom-dock\s+\.nc-party-affix-popover\s*\{[^}]*left:\s*calc\(\s*668px\s*\+\s*8px\s*\)/,
    );

    const block960 = extractMediaBlock(css, /@media\s*\(\s*max-width:\s*960px\s*\)/);
    expect(block960).toMatch(/\.nc-party-affix-popover\s*\{[^}]*left:\s*0\s*;/);
  });

  it('clamps --nc-party-pop-left to [0, stripWidth - popoverWidth] on slot change, supports 0-dimension fallback, clears in 1024x640 battle & <=960px, and triggers 0 steady-frame writes', () => {
    activeDom = installFakeDom(1280, 720);
    const hud = mountHud(activeDom.host as unknown as HTMLElement, {});
    try {
      const baseExplore = createPreviewViewModelSource('dungeon').getSnapshot();
      const sampleAffix = baseExplore.party[0]!.affixes[0]!;
      const threeAffixParty: readonly UnitView[] = baseExplore.party.map((u, idx) => ({
        ...u,
        affixes: u.affixes.length > 0 ? u.affixes : [{ ...sampleAffix, id: `afx_${idx}` }],
      }));
      const exploreVm: UiViewModel = {
        ...baseExplore,
        phase: 'explore',
        battle: null,
        party: threeAffixParty,
      };
      hud.update(exploreVm, { isPreview: false });

      const partyStrip = activeDom.host.findByClass('nc-party-strip')!;
      const popover = activeDom.host.findByClass('nc-party-affix-popover')!;
      const wraps = activeDom.host.findAllByClass('nc-party-slot-wrap');
      expect(wraps).toHaveLength(3);

      // 1. Headless 0-dimension fallback: slot 0 -> 0px, slot 1 -> shifted %, slot 2 -> clamped %
      wraps[0]!.dispatchEvent({ type: 'mouseover' });
      expect(popover.hidden).toBe(false);
      expect(readCssVar(partyStrip, '--nc-party-pop-left')).toBe('0px');

      wraps[1]!.dispatchEvent({ type: 'mouseover' });
      const fallback1 = readCssVar(partyStrip, '--nc-party-pop-left');
      expect(fallback1).not.toBe('0px');
      expect(fallback1.length).toBeGreaterThan(0);

      wraps[2]!.dispatchEvent({ type: 'mouseover' });
      const fallback2 = readCssVar(partyStrip, '--nc-party-pop-left');
      expect(fallback2).not.toBe('0px');
      expect(fallback2).not.toBe(fallback1);

      // 2. Measured desktop layout geometry (stripWidth=692, slot widths 224 + 10 gap, popover=368)
      partyStrip.clientWidth = 692;
      popover.clientWidth = 368;
      popover.offsetWidth = 368;
      wraps[0]!.offsetLeft = 0;
      wraps[1]!.offsetLeft = 234;
      wraps[2]!.offsetLeft = 468;

      wraps[0]!.dispatchEvent({ type: 'mouseover' });
      expect(readCssVar(partyStrip, '--nc-party-pop-left')).toBe('0px');

      wraps[1]!.dispatchEvent({ type: 'mouseover' });
      expect(readCssVar(partyStrip, '--nc-party-pop-left')).toBe('234px');

      // Slot 2: 468 clamped to max(0, 692 - 368) = 324px
      wraps[2]!.dispatchEvent({ type: 'focusin' });
      expect(readCssVar(partyStrip, '--nc-party-pop-left')).toBe('324px');

      // 3. Steady-frame update while slot 2 stays hovered -> 0 DOM writes!
      activeDom.counters.reset();
      hud.update(exploreVm, { isPreview: false });
      expect(
        activeDom.counters.total,
        `Steady-frame popover mutations: ${activeDom.counters.ops.join(', ')}`,
      ).toBe(0);

      // 4. Explore at 1024x640 still anchors dynamically (no battle bar!)
      activeDom.win.innerWidth = 1024;
      activeDom.win.innerHeight = 640;
      activeDom.win.dispatchResize();
      expect(readCssVar(partyStrip, '--nc-party-pop-left')).toBe('324px');

      // 5. Battle mode at 1024x640 (<=1120px right-bay dock) clears --nc-party-pop-left
      const baseBattle = createPreviewViewModelSource('battle').getSnapshot();
      const battleVm: UiViewModel = {
        ...baseBattle,
        phase: 'battle',
        party: threeAffixParty,
      };
      hud.update(battleVm, { isPreview: false, battleHudAlpha: 1 });
      expect(readCssVar(partyStrip, '--nc-party-pop-left')).toBe('');

      // 6. Battle mode at 1280x720 (>1120px) is right-bay docked via CSS -> keeps --nc-party-pop-left cleared (zero dead forced reflow!)
      activeDom.win.innerWidth = 1280;
      activeDom.win.innerHeight = 720;
      activeDom.win.dispatchResize();
      expect(readCssVar(partyStrip, '--nc-party-pop-left')).toBe('');

      // 7. Narrow mode (<=960px) clears --nc-party-pop-left even in explore mode
      activeDom.win.innerWidth = 920;
      hud.update(exploreVm, { isPreview: false });
      expect(readCssVar(partyStrip, '--nc-party-pop-left')).toBe('');

      // 8. Leaving party strip closes popover and clears inline anchor state cleanly
      activeDom.win.innerWidth = 1920;
      wraps[1]!.dispatchEvent({ type: 'mouseover' });
      expect(readCssVar(partyStrip, '--nc-party-pop-left')).toBe('234px');
      partyStrip.dispatchEvent({ type: 'mouseout', relatedTarget: new FakeElement('div') });
      expect(popover.hidden).toBe(true);
      expect(readCssVar(partyStrip, '--nc-party-pop-left')).toBe('');
    } finally {
      hud.destroy();
    }
  });
});

// =============================================================================
// [R66-2][P1 UX] Active front-row ally slot WuXing matchup badge (克敌 ▲ / 遭克 ▼)
// =============================================================================

describe('[R66-2][P1 UX] Active front-row ally slot displays crisp WuXing matchup badge during battle', () => {
  it('shows 遭克 ▼ / 克敌 ▲ on active ally vs current enemy target, hides on neutral/explore/fainted, reacts to Tab target switch, keeps switchForecast undefined, and triggers 0 steady-frame writes', () => {
    activeDom = installFakeDom(1280, 720);
    const hud = mountHud(activeDom.host as unknown as HTMLElement, {});
    try {
      const baseBattle = createPreviewViewModelSource('battle').getSnapshot();
      const baseFoe = baseBattle.battle!.foes[0]!;
      const metalFoe: UnitView = {
        ...baseFoe,
        instanceId: 'foe_metal',
        name: '檐鸣兽',
        element: 'metal',
        row: 'front',
        hp: 60,
      };
      const earthFoe: UnitView = {
        ...baseFoe,
        instanceId: 'foe_earth',
        name: '简印兽',
        element: 'earth',
        row: 'back',
        hp: 55,
      };
      const woodFoe: UnitView = {
        ...baseFoe,
        instanceId: 'foe_wood',
        name: '苔蚀兽',
        element: 'wood',
        row: 'back',
        hp: 50,
      };

      const woodActive: UnitView = {
        ...baseBattle.party[0]!,
        element: 'wood',
        isActive: true,
        row: 'front',
        hp: 70,
        switchForecast: undefined,
      };
      const makeBattleVm = (target: UnitView, activeUnit: UnitView = woodActive): UiViewModel => ({
        ...baseBattle,
        phase: 'battle',
        party: [activeUnit, baseBattle.party[1]!, baseBattle.party[2]!],
        battle: {
          ...(baseBattle.battle as BattleView),
          allies: [activeUnit, baseBattle.party[1]!, baseBattle.party[2]!],
          foes: [metalFoe, earthFoe, woodFoe],
          binding: {
            ...baseBattle.battle!.binding!,
            targetInstanceId: target.instanceId,
            targetName: target.name,
            targetElement: target.element,
            targetHp: target.hp,
          },
        },
      });

      // 1. Wood active vs Metal target -> 遭克 ▼ (disadvantage)
      const disVm = makeBattleVm(metalFoe);
      expect(disVm.party[0]?.switchForecast).toBeUndefined();
      hud.update(disVm, { isPreview: false, battleHudAlpha: 1 });

      const slots = activeDom.host.findAllByClass('nc-party-slot');
      const activeBadge0 = slots[0]!.findByClass('nc-active-matchup-badge');
      const activeBadge1 = slots[1]!.findByClass('nc-active-matchup-badge');
      const switchBadge0 = slots[0]!.findByClass('nc-switch-badge');
      expect(activeBadge0, 'Missing .nc-active-matchup-badge on slot 0').not.toBeNull();
      expect(activeBadge0!.hidden).toBe(false);
      expect(activeBadge0!.textContent).toBe('遭克 ▼');
      expect(activeBadge0!.classList.contains('nc-active-matchup-badge--disadvantage')).toBe(true);
      expect(activeBadge0!.title).toBe('主战遭目标五行克制（出手 0.75× · 受击 1.35×），可考虑换阵');
      expect(activeBadge0!.getAttribute('aria-label')).toBe(activeBadge0!.title);
      const slotBtn0Dis = activeDom.host.findAllByClass('nc-party-slot')[0]!;
      expect(slotBtn0Dis.getAttribute('aria-label')).toContain(activeBadge0!.title);
      expect(slotBtn0Dis.title).toContain(activeBadge0!.title);
      assertCleanPlayerCopy(activeBadge0!.title, 'active disadvantage tooltip');
      // Bench slot never shows active matchup badge; active slot switchBadge remains hidden
      expect(activeBadge1!.hidden).toBe(true);
      expect(switchBadge0!.hidden).toBe(true);

      // Steady identical frame -> 0 DOM writes!
      activeDom.counters.reset();
      hud.update(disVm, { isPreview: false, battleHudAlpha: 1 });
      expect(
        activeDom.counters.total,
        `Steady-frame active matchup mutations: ${activeDom.counters.ops.join(', ')}`,
      ).toBe(0);

      // 2. [Tab] target switches to back-row Earth foe while Metal front foe lives -> 克敌 ▲ with side-counter warning
      const advVm = makeBattleVm(earthFoe);
      hud.update(advVm, { isPreview: false, battleHudAlpha: 1 });
      expect(activeBadge0!.hidden).toBe(false);
      expect(activeBadge0!.textContent).toBe('克敌 ▲');
      expect(activeBadge0!.classList.contains('nc-active-matchup-badge--advantage')).toBe(true);
      expect(activeBadge0!.title).toBe('主战五行克制目标（1.35×）（另受场上金行克制，受击 1.35×）');
      expect(activeBadge0!.getAttribute('aria-label')).toBe(activeBadge0!.title);
      assertCleanPlayerCopy(activeBadge0!.title, 'active advantage tooltip');

      // 3. [Tab] target switches to Wood foe (same element / neutral) -> hidden
      hud.update(makeBattleVm(woodFoe), { isPreview: false, battleHudAlpha: 1 });
      expect(activeBadge0!.hidden).toBe(true);
      expect(activeBadge0!.textContent).toBe('');

      // 4. Fainted active ally -> hidden even against countering target
      hud.update(makeBattleVm(metalFoe, { ...woodActive, hp: 0 }), {
        isPreview: false,
        battleHudAlpha: 1,
      });
      expect(activeBadge0!.hidden).toBe(true);

      // 5. Explore phase -> hidden cleanly
      hud.update(
        { ...advVm, phase: 'explore', battle: null },
        { isPreview: false },
      );
      expect(activeBadge0!.hidden).toBe(true);
      expect(activeBadge0!.getAttribute('aria-label')).toBeNull();
    } finally {
      hud.destroy();
    }
  });

  it('styles .nc-active-matchup-badge with >=12px font, redundant dashed border for disadvantage, compact height breakpoints, and WCAG 2.1 AA contrast across Normal/Prot/Deut', () => {
    const css = stripCssComments(readRepoFile('src/ui/styles.css'));
    const baseRule = extractStandaloneRuleBlock(css, '.nc-active-matchup-badge');
    const advRule = extractStandaloneRuleBlock(css, '.nc-active-matchup-badge--advantage');
    const disRule = extractStandaloneRuleBlock(css, '.nc-active-matchup-badge--disadvantage');

    expect(baseRule).toMatch(/font-size:\s*var\(--nc-fs-xs\)/);
    expect(baseRule).toMatch(/white-space:\s*nowrap/);
    expect(advRule).toMatch(/color:\s*var\(--nc-jade-bright\)/);
    expect(advRule).toMatch(/border-color:\s*var\(--nc-ally-teal\)/);
    expect(disRule).toMatch(/border-(?:left-)?style:\s*dashed/);
    expect(disRule).toMatch(/color:\s*var\(--nc-danger-coral\)/);
    expect(disRule).toMatch(/border-color:\s*var\(--nc-danger-coral\)/);

    const elev = resolveCssHexVar(css, '--nc-bg-elevated');
    const jadeBright = resolveCssHexVar(css, '--nc-jade-bright');
    const allyTeal = resolveCssHexVar(css, '--nc-ally-teal');
    const coral = resolveCssHexVar(css, '--nc-danger-coral');

    expectWcagAllModes(jadeBright, blendRgba([14, 34, 38], 0.96, elev), 4.5, 'active matchup adv text');
    expectWcagAllModes(allyTeal, elev, 3.0, 'active matchup adv border');
    expectWcagAllModes(coral, blendRgba([42, 20, 28], 0.96, elev), 4.5, 'active matchup dis text');
    expectWcagAllModes(coral, elev, 3.0, 'active matchup dis border');

    const block780 = extractMediaBlock(css, /@media\s*\(\s*max-height:\s*780px\s*\)/);
    expect(block780).toMatch(/\.nc-active-matchup-badge\s*\{[^}]*height:\s*16px/);
  });
});

// =============================================================================
// [R66-3][P2 Readability] Disambiguate `印4↓` glyph collision + `末-5` EOT clarity
// =============================================================================

describe('[R66-3][P2 Readability] Disambiguate seal slow arrow `印4↓` and EOT badge source tooltips', () => {
  it('renders `↓` inside a dedicated spaced .nc-status-decay-arrow child span while preserving exact textContent `印4↓`', () => {
    const css = stripCssComments(readRepoFile('src/ui/styles.css'));
    const arrowRule = extractStandaloneRuleBlock(css, '.nc-status-decay-arrow');
    expect(arrowRule.length, 'Missing .nc-status-decay-arrow rule in styles.css').toBeGreaterThan(0);
    expect(arrowRule).toMatch(/margin-left:\s*[1-9]\d*px/);
    expect(arrowRule).toMatch(/font-size:\s*var\(--nc-fs-xs\)/);

    activeDom = installFakeDom(1280, 720);
    const hud = mountHud(activeDom.host as unknown as HTMLElement, {});
    try {
      const base = createPreviewViewModelSource('battle').getSnapshot();
      const unit0: UnitView = {
        ...base.party[0]!,
        statuses: [{ id: 'seal', shortLabel: '印', stacks: 4, duration: 2, tone: 'seal' }],
        clanTelemetry: {
          corrodeStacks: 0,
          corrodeDefShred: 0,
          corrodeEotDamage: 0,
          sealStacks: 4,
          sealSlow: 2,
          echoStacks: 0,
          pendingEcho: 0,
          emberStacks: 0,
          emberBonusPct: 0,
        },
      };
      hud.update({ ...base, party: [unit0, base.party[1]!, base.party[2]!] }, { isPreview: false });

      const slot0 = activeDom.host.findAllByClass('nc-party-slot')[0]!;
      const sealChip = slot0.findByClass('nc-status-badge--seal')!;
      expect(sealChip).not.toBeNull();
      // Preserves exact textContent for existing tests & screen readers
      expect(sealChip.textContent).toBe('印4↓');
      // Visually separates `↓` from `4` via dedicated child span
      const arrowSpan = sealChip.findByClass('nc-status-decay-arrow');
      expect(arrowSpan, 'Expected .nc-status-decay-arrow child span').not.toBeNull();
      expect(arrowSpan!.textContent).toBe('↓');
      assertCleanPlayerCopy(sealChip.title, 'seal chip title');
    } finally {
      hud.destroy();
    }
  });

  it('builds source-specific plain-Chinese fallback title & aria-label on `末-5` EOT badges and reacts when damage source shifts', () => {
    activeDom = installFakeDom(1280, 720);
    const hud = mountHud(activeDom.host as unknown as HTMLElement, {});
    try {
      const base = createPreviewViewModelSource('battle').getSnapshot();
      const corrodeOnly: UnitView = {
        ...base.party[0]!,
        eotWarning: {
          corrodeDamage: 5,
          echoDamage: 0,
          totalDamage: 5,
          netHpDamage: 3,
          lethalRisk: false,
          badgeLabel: '末-5',
          tooltip: '',
        },
      };
      hud.update({ ...base, party: [corrodeOnly, base.party[1]!, base.party[2]!] }, { isPreview: false });
      const eotBadge = activeDom.host.findAllByClass('nc-party-slot')[0]!.findByClass('nc-eot-badge')!;
      expect(eotBadge.hidden).toBe(false);
      expect(eotBadge.textContent).toBe('末-5');
      expect(eotBadge.title).toContain('侵蚀');
      expect(eotBadge.title).toContain('护盾抵消 2');
      expect(eotBadge.title).toContain('净损 3 气血');
      expect(eotBadge.getAttribute('aria-label')).toBe(eotBadge.title);
      assertCleanPlayerCopy(eotBadge.title, 'corrode fallback eot tooltip');

      // Shifting same totalDamage=5 from corrode to echo MUST invalidate memo signature and update tooltip!
      const echoOnly: UnitView = {
        ...base.party[0]!,
        eotWarning: {
          corrodeDamage: 0,
          echoDamage: 5,
          totalDamage: 5,
          netHpDamage: 5,
          lethalRisk: false,
          badgeLabel: '末-5',
          tooltip: '',
        },
      };
      hud.update({ ...base, party: [echoOnly, base.party[1]!, base.party[2]!] }, { isPreview: false });
      expect(eotBadge.title).toContain('敌方余响');
      expect(eotBadge.title).not.toContain('侵蚀');
      expect(eotBadge.getAttribute('aria-label')).toBe(eotBadge.title);
      assertCleanPlayerCopy(eotBadge.title, 'echo fallback eot tooltip');

      // Combined corrode + echo fallback
      const combined: UnitView = {
        ...base.party[0]!,
        eotWarning: {
          corrodeDamage: 3,
          echoDamage: 2,
          totalDamage: 5,
          netHpDamage: 5,
          lethalRisk: true,
          badgeLabel: '末·致死!',
          tooltip: '',
        },
      };
      hud.update({ ...base, party: [combined, base.party[1]!, base.party[2]!] }, { isPreview: false });
      expect(eotBadge.title).toContain('侵蚀 3');
      expect(eotBadge.title).toContain('敌方余响 2');
      expect(eotBadge.title).toContain('致死风险');
      assertCleanPlayerCopy(eotBadge.title, 'combined fallback eot tooltip');
    } finally {
      hud.destroy();
    }
  });
});

// =============================================================================
// [R66-4][P2 Visual] Settlement card punctuation/wrap + explore coach click-to-move hint
// =============================================================================

describe('[R66-4][P2 Visual] Settlement Card 3 full-width punctuation & clause balance + explore coach click-to-move hint', () => {
  it('groups `（+N，含首发首次入谱 M 种）` inside .nc-settlement-sub-clause (preventing dangling `（+N，`), uses full-width parens in powerVal title/aria-label, and preserves R61 textContent & .nc-nowrap contracts', () => {
    const css = stripCssComments(readRepoFile('src/ui/styles.css'));
    const clauseRule = extractStandaloneRuleBlock(css, '.nc-settlement-sub-clause');
    expect(clauseRule).toMatch(/display:\s*inline-block/);
    expect(clauseRule).toMatch(/max-width:\s*100%/);

    activeDom = installFakeDom(1280, 720);
    const codex = createPreviewViewModelSource('settlement').getSnapshot().codex;
    const overlay = mountSettlementOverlay(activeDom.host as unknown as HTMLElement, {
      onReturnToBaseCamp: vi.fn(),
      onRestartRun: vi.fn(),
      onOpenCodex: vi.fn(),
    });
    try {
      const victory: SettlementView = {
        outcome: 'victory',
        floorReached: 5,
        maxFloor: 5,
        turnsElapsed: 112,
        battlesWon: 14,
        pactsSucceeded: 2,
        pactsAttempted: 3,
        relicsCollected: 5,
        previousCodexBoundCount: 0,
        codexBoundCount: 5,
        codexDiscoveredCount: 12,
        codexTotalSpecies: 72,
        nextRunBonusPct: 0.7,
        nextRunBonusLabel: '+0.7%',
        runBonusDeltaLabel: '+0.7%',
        newlyBoundSpecies: ['简印兽', '锈蚀兽'],
        newlyBoundBeasts: [
          { speciesId: 'seal_slip', name: '简印兽', clan: 'seal', element: 'earth' },
          { speciesId: 'corrode_rust', name: '锈蚀兽', clan: 'corrode', element: 'metal' },
        ],
      };
      overlay.update(victory, codex, false, { reducedMotion: true });

      const powerSub = activeDom.host.findAllByClass('nc-settlement-metric-sub')[2]!;
      expect(powerSub.textContent).toBe(
        '已结契 0/72 → 5/72（+5，含首发首次入谱 3 种）· 已目击 12/72',
      );
      // Zero ASCII mixed parentheses/commas in powerSub
      expect(powerSub.textContent).not.toMatch(/[(),]/);

      // Entire parenthetical clause stays together in .nc-settlement-sub-clause so `（+5，` never dangles
      const clauseEl = powerSub.findByClass('nc-settlement-sub-clause');
      expect(clauseEl, 'Missing .nc-settlement-sub-clause wrapper').not.toBeNull();
      expect(clauseEl!.textContent).toBe('（+5，含首发首次入谱 3 种）');

      // R61-AuditFix-B #6 contract remains intact
      const nowrapSpans = powerSub.findAllByClass('nc-nowrap').map((el) => el.textContent);
      expect(nowrapSpans).toEqual(['含首发首次入谱 3 种）', '已目击 12/72']);

      // Full-width Chinese parentheses on fullPowerLabel title & aria-label (no mixed `(+0.7%，含首发...)`)
      const powerVal = activeDom.host.findAllByClass('nc-settlement-metric-val')[2]!;
      expect(powerVal.title).toBe('共鸣 +0.7%（+0.7%，含首发首次入谱 3 种）');
      expect(powerVal.getAttribute('aria-label')).toBe(powerVal.title);
      assertCleanPlayerCopy(powerSub.textContent, 'settlement powerSub');
      assertCleanPlayerCopy(powerVal.title, 'settlement powerVal title');
    } finally {
      overlay.destroy();
    }
  });

  it('includes crisp `或点击格` hint in Floor-1 explore onboarding banner (`初入夜墟 · 1/2`)', () => {
    const run = createRun(16781, {
      starterParty: [
        { speciesId: 'echo_eave' },
        { speciesId: 'corrode_moss' },
        { speciesId: 'ember_candle' },
      ],
      maxFloors: 5,
      content: CONTENT_PACK,
    });
    const vm = projectRunStateToViewModel(run, { content: CONTENT_PACK });
    const hint = resolveExploreOnboardingHint(run, vm, 0, false, CONTENT_PACK);
    expect(hint).not.toBeNull();
    expect(hint!.mode).toBe('explore');
    expect(hint!.stepTag).toBe('初入夜墟 · 1/2');
    expect(hint!.text).toContain('WASD');
    expect(hint!.text).toContain('或点击格');
    assertCleanPlayerCopy(hint!.text, 'explore onboarding hint');
  });
});

// =============================================================================
// Global CSS Redlines & Media Order Sanity
// =============================================================================

describe('[R66] Hard CSS & source redlines', () => {
  it('keeps balanced CSS braces, @media (max-height: 780px) before (max-height: 660px), and zero forbidden CSS patterns', () => {
    const css = stripCssComments(readRepoFile('src/ui/styles.css'));
    let depth = 0;
    for (let i = 0; i < css.length; i += 1) {
      if (css[i] === '{') depth += 1;
      else if (css[i] === '}') depth -= 1;
      expect(depth, `Unbalanced closing brace at offset ${i}`).toBeGreaterThanOrEqual(0);
    }
    expect(depth).toBe(0);

    const last780 = css.lastIndexOf('@media (max-height: 780px)');
    const first660 = css.indexOf('@media (max-height: 660px)');
    expect(last780).toBeGreaterThan(-1);
    expect(first660).toBeGreaterThan(last780);

    expect(css).not.toMatch(/backdrop-filter:\s*blur\(/i);
    expect(css).not.toMatch(/#(?:ffffff|000000)\b/i);
  });

  it('[R66-AUD-01/02/06/07] multi-foe side-counter parity, dead-target & battle:undefined guards, button aria parity, and EOT Infinity/sum accuracy', () => {
    activeDom = installFakeDom();
    const hud = mountHud(activeDom.host as unknown as HTMLElement);
    try {
      const base = createPreviewViewModelSource('battle').getSnapshot();
      const metalActive: UnitView = {
        ...base.party[0]!,
        speciesId: 'echo_eave',
        name: '檐鸣兽',
        element: 'metal',
        isActive: true,
        hp: 80,
        maxHp: 80,
      };
      const woodFrontFoe: UnitView = {
        ...base.battle!.foes[0]!,
        instanceId: 'foe_front_wood',
        name: '苔蚀兽',
        element: 'wood',
        row: 'front',
        hp: 60,
        maxHp: 60,
      };
      const fireBackFoe: UnitView = {
        ...base.battle!.foes[0]!,
        instanceId: 'foe_back_fire',
        name: '烛烬兽',
        element: 'fire',
        row: 'back',
        hp: 55,
        maxHp: 55,
      };

      // 1. Unlocked multi-foe (front=wood, back=fire) with Metal active -> prioritizes living fire side-counter (遭克 ▼) matching bench forecast!
      const unlockedMultiVm: UiViewModel = {
        ...base,
        phase: 'battle',
        party: [metalActive, ...base.party.slice(1)],
        battle: {
          ...base.battle!,
          allies: [metalActive, ...base.party.slice(1)],
          foes: [woodFrontFoe, fireBackFoe],
          binding: {
            ...base.battle!.binding!,
            targetInstanceId: woodFrontFoe.instanceId,
            targetName: woodFrontFoe.name,
            targetElement: 'wood',
            targetHp: 60,
          },
          hasExplicitTarget: false,
        },
      };
      hud.update(unlockedMultiVm, { isPreview: false, battleHudAlpha: 1 });
      const activeBadge = activeDom.host.findAllByClass('nc-active-matchup-badge')[0]!;
      const slotBtn0 = activeDom.host.findAllByClass('nc-party-slot')[0]!;
      expect(activeBadge.hidden).toBe(false);
      expect(activeBadge.textContent).toBe('遭克 ▼');
      expect(activeBadge.title).toContain('火行');
      expect(activeBadge.title).toContain('出手 0.75× · 受击 1.35×');
      expect(slotBtn0.getAttribute('aria-label')).toContain(activeBadge.title);

      // 2. Explicit [Tab] lock onto front wood foe while back fire foe lives -> shows 克敌 ▲ with side-counter note
      hud.update(
        {
          ...unlockedMultiVm,
          battle: { ...unlockedMultiVm.battle!, hasExplicitTarget: true },
        },
        { isPreview: false, battleHudAlpha: 1 },
      );
      expect(activeBadge.textContent).toBe('克敌 ▲');
      expect(activeBadge.title).toContain('另受场上火行克制，受击 1.35×');

      // 3. Dead matched target in foes with stale binding.targetHp > 0 skips dead target and falls through to living fireBackFoe
      const deadWoodFrontFoe: UnitView = { ...woodFrontFoe, hp: 0 };
      hud.update(
        {
          ...unlockedMultiVm,
          battle: {
            ...unlockedMultiVm.battle!,
            foes: [deadWoodFrontFoe, fireBackFoe],
            hasExplicitTarget: true,
          },
        },
        { isPreview: false, battleHudAlpha: 1 },
      );
      expect(activeBadge.textContent).toBe('遭克 ▼');

      // 4. battle: undefined in battle phase MUST NOT throw TypeError
      expect(() =>
        hud.update(
          { ...unlockedMultiVm, phase: 'battle', battle: undefined as unknown as null },
          { isPreview: false },
        ),
      ).not.toThrow();

      // 5. EOT Infinity totalDamage is ignored (hidden) & partial corrode sum appends 其他
      const infEotAlly: UnitView = {
        ...metalActive,
        eotWarning: {
          totalDamage: Number.POSITIVE_INFINITY,
          netHpDamage: Number.POSITIVE_INFINITY,
          corrodeDamage: 0,
          echoDamage: 0,
          lethalRisk: false,
          badgeLabel: '末-∞',
          tooltip: null as unknown as string,
        },
      };
      hud.update({ ...unlockedMultiVm, party: [infEotAlly] }, { isPreview: false, battleHudAlpha: 1 });
      const eotBadge0 = activeDom.host.findAllByClass('nc-eot-badge')[0]!;
      expect(eotBadge0.hidden).toBe(true);

      const sumMismatchAlly: UnitView = {
        ...metalActive,
        eotWarning: {
          totalDamage: 5,
          netHpDamage: 5,
          corrodeDamage: 3,
          echoDamage: 0,
          lethalRisk: false,
          badgeLabel: '末-5',
          tooltip: '',
        },
      };
      hud.update(
        { ...unlockedMultiVm, party: [sumMismatchAlly] },
        { isPreview: false, battleHudAlpha: 1 },
      );
      expect(eotBadge0.hidden).toBe(false);
      expect(eotBadge0.title).toContain('侵蚀 3');
      expect(eotBadge0.title).toContain('其他 2');
    } finally {
      hud.destroy();
    }
  });

  it('[R66-AUD-03/04/05 + R75-3] battle-entrance anchor survival, single-line 1080p coach, grouped settlement dot, and hysteresis-free synergy strip', () => {
    activeDom = installFakeDom();
    const hud = mountHud(activeDom.host as unknown as HTMLElement);
    try {
      // AUD-04: Floor-1 explore coach fits single-line 760px strip at 1920x1080 (<= 30 CJK chars)
      const run = createRun(16781, {
        starterParty: [
          { speciesId: 'echo_eave' },
          { speciesId: 'corrode_moss' },
          { speciesId: 'ember_candle' },
        ],
        maxFloors: 5,
        content: CONTENT_PACK,
      });
      const vm = projectRunStateToViewModel(run, { content: CONTENT_PACK });
      const hint = resolveExploreOnboardingHint(run, vm, 0, false, CONTENT_PACK)!;
      const cjkCount = (hint.text.match(/[\u4e00-\u9fff]/g) ?? []).length;
      expect(cjkCount).toBeLessThanOrEqual(31);
      expect(hint.text).toContain('或点击格');

      // AUD-03: During battle entrance (battleHudAlpha=0), bindingBar ends hidden -> slot [2] anchor stays preserved!
      const exploreVm = createPreviewViewModelSource('dungeon').getSnapshot();
      const baseBattle = createPreviewViewModelSource('battle').getSnapshot();
      const threeAffixParty = baseBattle.party.map((u, idx) => ({
        ...u,
        affixes: [
          {
            id: `aff_${idx}`,
            name: `词条${idx + 1}`,
            polarity: 'positive' as const,
            summary: '测试词条',
          },
        ],
      }));
      const partyStrip = activeDom.host.findByClass('nc-party-strip')!;
      const wraps = activeDom.host.findAllByClass('nc-party-slot-wrap');
      const popover = activeDom.host.findByClass('nc-party-affix-popover')!;
      partyStrip.clientWidth = 692;
      popover.offsetWidth = 368;
      wraps[0]!.offsetLeft = 0;
      wraps[1]!.offsetLeft = 234;
      wraps[2]!.offsetLeft = 468;
      hud.update({ ...exploreVm, party: threeAffixParty }, { isPreview: false });
      wraps[2]!.dispatchEvent({ type: 'mouseover' });
      expect(readCssVar(partyStrip, '--nc-party-pop-left')).toBe('324px');

      // Battle entrance frame with battleHudAlpha = 0 hides bindingBar -> anchor must remain 324px (not wiped!)
      hud.update(
        { ...baseBattle, phase: 'battle', party: threeAffixParty },
        { isPreview: false, battleHudAlpha: 0 },
      );
      expect(readCssVar(partyStrip, '--nc-party-pop-left')).toBe('324px');

      // R75-3: .nc-synergy-strip--overflow does NOT mutate padding-right (zero self-sustaining hysteresis)
      // and hidden->visible transition re-measures accurately!
      const css = stripCssComments(readRepoFile('src/ui/styles.css'));
      const overflowMatch = /(?:^|\})\s*\.nc-synergy-strip--overflow\s*\{([^}]*)\}/.exec(css);
      expect(overflowMatch).not.toBeNull();
      expect(overflowMatch![1]).not.toMatch(/padding-right:/);

      const fiveSynergies = (['corrode', 'seal', 'echo', 'ember', 'bond'] as const).map((tag, i) => ({
        tag,
        label: ['蚀渊', '刻印', '幽鸣', '残薪', '灵契'][i]!,
        count: 2,
        tier: 1 as const,
        nextThreshold: 3 as const,
        pillLabel: `✦ ${['蚀渊', '刻印', '幽鸣', '残薪', '灵契'][i]!} 2件`,
        activeBonusSummary: '测试 +5%',
        nextBonusSummary: null,
        tooltip: '测试',
      }));
      const strip = activeDom.host.findByClass('nc-synergy-strip')! as unknown as {
        clientWidth: number;
        scrollWidth: number;
        scrollLeft: number;
        classList: { contains(t: string): boolean };
      };
      // First rendered while unmeasured (0x0) -> headless fallback latches overflow=true
      strip.clientWidth = 0;
      strip.scrollWidth = 0;
      hud.update({ ...baseBattle, relicSynergies: fiveSynergies }, { isPreview: false });
      expect(strip.classList.contains('nc-synergy-strip--overflow')).toBe(true);
      // Next identical-signature frame once visible (400px >= 280px) -> MUST re-measure and clear overflow=false!
      strip.clientWidth = 400;
      strip.scrollWidth = 280;
      hud.update({ ...baseBattle, relicSynergies: fiveSynergies }, { isPreview: false });
      expect(strip.classList.contains('nc-synergy-strip--overflow')).toBe(false);
    } finally {
      hud.destroy();
    }

    // AUD-05: Settlement Card 3 groups '· ' + 已目击 inside a second .nc-settlement-sub-clause
    const settlementOverlay = mountSettlementOverlay(activeDom.host as unknown as HTMLElement, {});
    try {
      const baseVm = createPreviewViewModelSource('battle').getSnapshot();
      settlementOverlay.update(
        {
          outcome: 'victory',
          floorReached: 5,
          maxFloor: 5,
          turnsElapsed: 28,
          battlesWon: 9,
          pactsAttempted: 4,
          pactsSucceeded: 2,
          relicsCollected: 4,
          newlyBoundSpecies: ['铭印兽', '鼓鸣兽'],
          previousCodexBoundCount: 0,
          codexBoundCount: 5,
          codexDiscoveredCount: 12,
          codexTotalSpecies: 84,
          nextRunBonusPct: 1,
        } as unknown as SettlementView,
        { ...baseVm.codex, boundSpeciesCount: 5, totalSpecies: 84, discoveredCount: 12 },
        false,
        { reducedMotion: true },
      );
      const clauses = activeDom.host.findAllByClass('nc-settlement-sub-clause');
      expect(clauses).toHaveLength(2);
      expect(clauses[1]!.textContent).toBe('· 已目击 12/84');
    } finally {
      settlementOverlay.destroy();
    }
  });
});

// =============================================================================
// [R66-R2 Audit 853555ef] Verified HUD Fixes (P1 + P2-1/P2-2/P2-3)
// =============================================================================

describe('[R66-R2 Audit 853555ef] HUD synergy overflow stability, hidden-ancestor rAF guard, matchup guard & EOT parity', () => {
  const makeSynergySet = (count: number) => {
    const tags = ['corrode', 'seal', 'echo', 'ember', 'bond', 'sustain'] as const;
    const labels = ['蚀渊', '刻印', '幽鸣', '残薪', '灵契', '续命'] as const;
    return Array.from({ length: count }, (_, i) => ({
      tag: tags[i % tags.length]!,
      label: labels[i % labels.length]!,
      count: 2,
      tier: 1 as const,
      nextThreshold: 3 as const,
      pillLabel: `✦ ${labels[i % labels.length]!} 2件`,
      activeBonusSummary: '测试 +5%',
      nextBonusSummary: null,
      tooltip: '测试共鸣',
    }));
  };

  it('[P1] keeps (2, 22]px synergy strip overflow stably true across scroll/resize/getComputedStyle=null and unmeasured->measured transitions', () => {
    activeDom = installFakeDom(1280, 720);
    const getComputedStyleSpy = vi.fn(() => null as unknown as CSSStyleDeclaration);
    const winWithStyle = globalThis.window as unknown as {
      getComputedStyle?: (el: unknown) => CSSStyleDeclaration | null;
    };
    winWithStyle.getComputedStyle = getComputedStyleSpy;
    const hud = mountHud(activeDom.host as unknown as HTMLElement);
    try {
      const baseBattle = createPreviewViewModelSource('battle').getSnapshot();
      const fiveSynergies = makeSynergySet(5);
      const fourSynergies = makeSynergySet(4);
      const strip = activeDom.host.findByClass('nc-synergy-strip')! as unknown as FakeElement & {
        scrollWidth: number;
        scrollLeft: number;
      };

      // (a) Direct measured (2, 22]px overflow: clientWidth=300, scrollWidth=315, scrollLeft=0
      strip.clientWidth = 300;
      strip.scrollWidth = 315;
      strip.scrollLeft = 0;
      hud.update({ ...baseBattle, relicSynergies: fiveSynergies }, { isPreview: false });
      expect(strip.classList.contains('nc-synergy-strip--overflow')).toBe(true);

      // Repeated scroll & resize syncs MUST stay stably true (no flip-flop from stale 20px discount)
      strip.dispatchEvent({ type: 'scroll' });
      expect(strip.classList.contains('nc-synergy-strip--overflow')).toBe(true);
      strip.dispatchEvent({ type: 'scroll' });
      expect(strip.classList.contains('nc-synergy-strip--overflow')).toBe(true);
      activeDom.win.dispatchResize();
      expect(strip.classList.contains('nc-synergy-strip--overflow')).toBe(true);
      expect(getComputedStyleSpy).not.toHaveBeenCalled();

      // Same stability when window.getComputedStyle is undefined (headless DOM)
      delete winWithStyle.getComputedStyle;
      strip.dispatchEvent({ type: 'scroll' });
      expect(strip.classList.contains('nc-synergy-strip--overflow')).toBe(true);
      activeDom.win.dispatchResize();
      expect(strip.classList.contains('nc-synergy-strip--overflow')).toBe(true);

      // Scrolling to right edge clears to false; backing off by 3px (>2) turns ON and stays ON
      strip.scrollLeft = 15;
      strip.dispatchEvent({ type: 'scroll' });
      expect(strip.classList.contains('nc-synergy-strip--overflow')).toBe(false);
      strip.scrollLeft = 12;
      strip.dispatchEvent({ type: 'scroll' });
      expect(strip.classList.contains('nc-synergy-strip--overflow')).toBe(true);
      strip.dispatchEvent({ type: 'scroll' });
      expect(strip.classList.contains('nc-synergy-strip--overflow')).toBe(true);

      // (b1) Unmeasured (0/0) -> measured (300/315) stays overflow === true
      strip.clientWidth = 0;
      strip.scrollWidth = 0;
      strip.scrollLeft = 0;
      hud.update({ ...baseBattle, relicSynergies: fourSynergies }, { isPreview: false });
      hud.update({ ...baseBattle, relicSynergies: fiveSynergies }, { isPreview: false });
      expect(strip.classList.contains('nc-synergy-strip--overflow')).toBe(true);

      strip.clientWidth = 300;
      strip.scrollWidth = 315;
      strip.scrollLeft = 0;
      hud.update({ ...baseBattle, relicSynergies: fiveSynergies }, { isPreview: false });
      expect(strip.classList.contains('nc-synergy-strip--overflow')).toBe(true);
      strip.dispatchEvent({ type: 'scroll' });
      expect(strip.classList.contains('nc-synergy-strip--overflow')).toBe(true);

      // (b2) Unmeasured (0/0) -> measured (400/280) clears cleanly to false
      strip.clientWidth = 0;
      strip.scrollWidth = 0;
      strip.scrollLeft = 0;
      hud.update({ ...baseBattle, relicSynergies: fourSynergies }, { isPreview: false });
      hud.update({ ...baseBattle, relicSynergies: fiveSynergies }, { isPreview: false });
      expect(strip.classList.contains('nc-synergy-strip--overflow')).toBe(true);

      strip.clientWidth = 400;
      strip.scrollWidth = 280;
      hud.update({ ...baseBattle, relicSynergies: fiveSynergies }, { isPreview: false });
      expect(strip.classList.contains('nc-synergy-strip--overflow')).toBe(false);
    } finally {
      hud.destroy();
    }
  });

  it('[P2-1] schedules 0 rAFs and 0 layout reads while root.hidden or relicPanel.hidden is true, and re-measures once when visible again', () => {
    activeDom = installFakeDom(1280, 720);
    const pendingRafs = new Map<number, FrameRequestCallback>();
    let nextRafId = 1;
    let rafScheduledCount = 0;
    const winRaf = globalThis.window as unknown as {
      requestAnimationFrame: (cb: FrameRequestCallback) => number;
      cancelAnimationFrame: (id: number) => void;
    };
    winRaf.requestAnimationFrame = (cb: FrameRequestCallback): number => {
      rafScheduledCount += 1;
      const id = nextRafId++;
      pendingRafs.set(id, cb);
      return id;
    };
    winRaf.cancelAnimationFrame = (id: number): void => {
      pendingRafs.delete(id);
    };
    const flushRafs = (): number => {
      let ran = 0;
      while (pendingRafs.size > 0 && ran < 20) {
        const entries = [...pendingRafs.entries()];
        pendingRafs.clear();
        for (const [, cb] of entries) {
          cb(16.7 * (ran + 1));
          ran += 1;
        }
      }
      return ran;
    };

    const hud = mountHud(activeDom.host as unknown as HTMLElement);
    try {
      const baseBattle = createPreviewViewModelSource('battle').getSnapshot();
      const fiveSynergies = makeSynergySet(5);
      const sixSynergies = makeSynergySet(6);
      const hudRoot = activeDom.host.findByClass('nc-hud')!;
      const relicPanel = activeDom.host.findByClass('nc-relic-panel')!;
      const strip = activeDom.host.findByClass('nc-synergy-strip')!;

      let simClientW = 0;
      let simScrollW = 0;
      let layoutReadCount = 0;
      Object.defineProperty(strip, 'clientWidth', {
        configurable: true,
        get() {
          layoutReadCount += 1;
          return simClientW;
        },
        set(v: number) {
          simClientW = v;
        },
      });
      Object.defineProperty(strip, 'scrollWidth', {
        configurable: true,
        get() {
          layoutReadCount += 1;
          return simScrollW;
        },
        set(v: number) {
          simScrollW = v;
        },
      });
      const origRect = strip.getBoundingClientRect.bind(strip);
      strip.getBoundingClientRect = () => {
        layoutReadCount += 1;
        return origRect();
      };

      // 1. root.hidden = true: initial render + repeated identical hud.update() schedule 0 rAFs & 0 layout reads
      hudRoot.hidden = true;
      hud.update({ ...baseBattle, relicSynergies: fiveSynergies }, { isPreview: false });
      hud.update({ ...baseBattle, relicSynergies: fiveSynergies }, { isPreview: false });
      hud.update({ ...baseBattle, relicSynergies: fiveSynergies }, { isPreview: false });
      expect(rafScheduledCount).toBe(0);
      expect(layoutReadCount).toBe(0);

      // Unhiding root triggers single re-measure on first visible update, then 0 rAFs/reads on steady frames
      hudRoot.hidden = false;
      simClientW = 300;
      simScrollW = 315;
      hud.update({ ...baseBattle, relicSynergies: fiveSynergies }, { isPreview: false });
      expect(rafScheduledCount).toBe(1);
      expect(flushRafs()).toBe(1);
      expect(layoutReadCount).toBeGreaterThan(0);
      expect(strip.classList.contains('nc-synergy-strip--overflow')).toBe(true);

      rafScheduledCount = 0;
      layoutReadCount = 0;
      hud.update({ ...baseBattle, relicSynergies: fiveSynergies }, { isPreview: false });
      hud.update({ ...baseBattle, relicSynergies: fiveSynergies }, { isPreview: false });
      expect(rafScheduledCount).toBe(0);
      expect(layoutReadCount).toBe(0);

      // 2. Starting from unmeasured 0x0 (lastSynergyStripWasUnmeasured = true), hiding relicPanel halts rAF loop
      simClientW = 0;
      simScrollW = 0;
      hud.update({ ...baseBattle, relicSynergies: sixSynergies }, { isPreview: false });
      expect(flushRafs()).toBe(1);
      expect(strip.classList.contains('nc-synergy-strip--overflow')).toBe(true);

      relicPanel.hidden = true;
      rafScheduledCount = 0;
      layoutReadCount = 0;
      hud.update({ ...baseBattle, relicSynergies: sixSynergies }, { isPreview: false });
      hud.update({ ...baseBattle, relicSynergies: sixSynergies }, { isPreview: false });
      hud.update({ ...baseBattle, relicSynergies: sixSynergies }, { isPreview: false });
      expect(rafScheduledCount).toBe(0);
      expect(layoutReadCount).toBe(0);

      // Unhiding relicPanel re-measures once and clears overflow accurately
      relicPanel.hidden = false;
      simClientW = 400;
      simScrollW = 280;
      hud.update({ ...baseBattle, relicSynergies: sixSynergies }, { isPreview: false });
      expect(rafScheduledCount).toBe(1);
      expect(flushRafs()).toBe(1);
      expect(strip.classList.contains('nc-synergy-strip--overflow')).toBe(false);

      rafScheduledCount = 0;
      layoutReadCount = 0;
      hud.update({ ...baseBattle, relicSynergies: sixSynergies }, { isPreview: false });
      expect(rafScheduledCount).toBe(0);
      expect(layoutReadCount).toBe(0);

      // 3. Pending rAF queued while visible, then root.hidden = true before flush -> 0 layout reads & re-measures once unhidden
      hud.update({ ...baseBattle, relicSynergies: fiveSynergies }, { isPreview: false });
      expect(rafScheduledCount).toBe(1);
      hudRoot.hidden = true;
      layoutReadCount = 0;
      expect(flushRafs()).toBe(1);
      expect(layoutReadCount).toBe(0);

      rafScheduledCount = 0;
      hud.update({ ...baseBattle, relicSynergies: fiveSynergies }, { isPreview: false });
      expect(rafScheduledCount).toBe(0);
      expect(layoutReadCount).toBe(0);

      hudRoot.hidden = false;
      simClientW = 300;
      simScrollW = 315;
      hud.update({ ...baseBattle, relicSynergies: fiveSynergies }, { isPreview: false });
      expect(rafScheduledCount).toBe(1);
      expect(flushRafs()).toBe(1);
      expect(strip.classList.contains('nc-synergy-strip--overflow')).toBe(true);

      // 4. Public mount host (`container.hidden = true`) + outer ancestor hidden + resize while hidden -> 0 rAFs / 0 layout reads, re-measures once unhidden
      const outerWrapper = new FakeElement('div');
      outerWrapper.appendChild(activeDom.host);
      activeDom.host.hidden = true;
      rafScheduledCount = 0;
      layoutReadCount = 0;
      hud.update({ ...baseBattle, relicSynergies: sixSynergies }, { isPreview: false });
      hud.update({ ...baseBattle, relicSynergies: sixSynergies }, { isPreview: false });
      activeDom.win.dispatchResize();
      expect(rafScheduledCount).toBe(0);
      expect(layoutReadCount).toBe(0);

      activeDom.host.hidden = false;
      outerWrapper.hidden = true;
      hud.update({ ...baseBattle, relicSynergies: sixSynergies }, { isPreview: false });
      activeDom.win.dispatchResize();
      expect(rafScheduledCount).toBe(0);
      expect(layoutReadCount).toBe(0);

      outerWrapper.hidden = false;
      simClientW = 420;
      simScrollW = 280;
      hud.update({ ...baseBattle, relicSynergies: sixSynergies }, { isPreview: false });
      expect(rafScheduledCount).toBe(1);
      expect(flushRafs()).toBe(1);
      expect(strip.classList.contains('nc-synergy-strip--overflow')).toBe(false);
    } finally {
      hud.destroy();
    }
  });

  it('[P2-2] resolveBattleMatchupContext does not match undefined===undefined or non-object foes when targetInstanceId is missing', () => {
    activeDom = installFakeDom(1280, 720);
    const hud = mountHud(activeDom.host as unknown as HTMLElement);
    try {
      const baseBattle = createPreviewViewModelSource('battle').getSnapshot();
      const baseFoe = baseBattle.battle!.foes[0]!;
      const woodActive: UnitView = {
        ...baseBattle.party[0]!,
        element: 'wood',
        isActive: true,
        row: 'front',
        hp: 70,
        maxHp: 70,
        switchForecast: undefined,
      };
      const livingWoodFoeMissingId = {
        ...baseFoe,
        instanceId: undefined as unknown as string,
        element: 'wood' as const,
        row: 'front' as const,
        hp: 60,
        maxHp: 60,
      };
      const deadMetalFoeMissingId = {
        ...baseFoe,
        instanceId: undefined as unknown as string,
        element: 'metal' as const,
        row: 'front' as const,
        hp: 0,
        maxHp: 60,
      };

      // Case A: Non-object foe entry + living neutral foe missing instanceId + binding.targetInstanceId: undefined
      // Must fall back to valid binding.targetElement ('earth') instead of matching undefined === undefined -> 'wood'!
      expect(() =>
        hud.update(
          {
            ...baseBattle,
            phase: 'battle',
            party: [woodActive, baseBattle.party[1]!, baseBattle.party[2]!],
            battle: {
              ...(baseBattle.battle as BattleView),
              allies: [woodActive, baseBattle.party[1]!, baseBattle.party[2]!],
              foes: ['non-object-foe' as unknown as UnitView, livingWoodFoeMissingId],
              binding: {
                ...baseBattle.battle!.binding!,
                targetInstanceId: undefined as unknown as string,
                targetElement: 'earth',
                targetHp: 55,
              },
              hasExplicitTarget: true,
            },
          },
          { isPreview: false, battleHudAlpha: 1 },
        ),
      ).not.toThrow();

      const activeBadge0 = activeDom.host.findAllByClass('nc-party-slot')[0]!.findByClass('nc-active-matchup-badge')!;
      expect(activeBadge0.hidden).toBe(false);
      expect(activeBadge0.textContent).toBe('克敌 ▲');

      // Case B: Dead foe missing instanceId + binding.targetInstanceId: undefined + valid binding.targetElement ('earth')
      // Must NOT falsely match the dead foe and drop binding.targetElement!
      hud.update(
        {
          ...baseBattle,
          phase: 'battle',
          party: [woodActive, baseBattle.party[1]!, baseBattle.party[2]!],
          battle: {
            ...(baseBattle.battle as BattleView),
            allies: [woodActive, baseBattle.party[1]!, baseBattle.party[2]!],
            foes: [deadMetalFoeMissingId],
            binding: {
              ...baseBattle.battle!.binding!,
              targetInstanceId: undefined as unknown as string,
              targetElement: 'earth',
              targetHp: 50,
            },
            hasExplicitTarget: true,
          },
        },
        { isPreview: false, battleHudAlpha: 1 },
      );
      expect(activeBadge0.hidden).toBe(false);
      expect(activeBadge0.textContent).toBe('克敌 ▲');

      // Case C: Empty-string targetInstanceId ('') does NOT match foe with instanceId: ''
      hud.update(
        {
          ...baseBattle,
          phase: 'battle',
          party: [woodActive, baseBattle.party[1]!, baseBattle.party[2]!],
          battle: {
            ...(baseBattle.battle as BattleView),
            allies: [woodActive, baseBattle.party[1]!, baseBattle.party[2]!],
            foes: [{ ...livingWoodFoeMissingId, instanceId: '' }],
            binding: {
              ...baseBattle.battle!.binding!,
              targetInstanceId: '',
              targetElement: 'earth',
              targetHp: 50,
            },
            hasExplicitTarget: true,
          },
        },
        { isPreview: false, battleHudAlpha: 1 },
      );
      expect(activeBadge0.hidden).toBe(false);
      expect(activeBadge0.textContent).toBe('克敌 ▲');

      // Case D: Valid targetInstanceId still resolves cleanly even when foes contains non-object entries
      hud.update(
        {
          ...baseBattle,
          phase: 'battle',
          party: [woodActive, baseBattle.party[1]!, baseBattle.party[2]!],
          battle: {
            ...(baseBattle.battle as BattleView),
            allies: [woodActive, baseBattle.party[1]!, baseBattle.party[2]!],
            foes: [
              42 as unknown as UnitView,
              { ...baseFoe, instanceId: 'foe_metal_real', element: 'metal', row: 'front', hp: 50, maxHp: 50 },
            ],
            binding: {
              ...baseBattle.battle!.binding!,
              targetInstanceId: 'foe_metal_real',
              targetElement: 'earth',
              targetHp: 50,
            },
            hasExplicitTarget: true,
          },
        },
        { isPreview: false, battleHudAlpha: 1 },
      );
      expect(activeBadge0.hidden).toBe(false);
      expect(activeBadge0.textContent).toBe('遭克 ▼');
    } finally {
      hud.destroy();
    }
  });

  it('[P2-3] unifies EOT validation & resolved fallback tooltip between slot.button and slot.eotBadge', () => {
    activeDom = installFakeDom(1280, 720);
    const hud = mountHud(activeDom.host as unknown as HTMLElement);
    try {
      const baseBattle = createPreviewViewModelSource('battle').getSnapshot();
      const activeAlly: UnitView = {
        ...baseBattle.party[0]!,
        hp: 50,
        maxHp: 80,
        shield: 1,
        isActive: true,
      };

      // (a) Empty eotWarning.tooltip: '' propagates source breakdown tooltip to BOTH eotBadge AND slot.button title/aria-label
      hud.update(
        {
          ...baseBattle,
          party: [
            {
              ...activeAlly,
              eotWarning: {
                corrodeDamage: 3,
                echoDamage: 2,
                totalDamage: 5,
                netHpDamage: 4,
                lethalRisk: false,
                badgeLabel: '末-5',
                tooltip: '',
              },
            },
            baseBattle.party[1]!,
            baseBattle.party[2]!,
          ],
        },
        { isPreview: false, battleHudAlpha: 1 },
      );
      const slotBtn0 = activeDom.host.findAllByClass('nc-party-slot')[0]!;
      const eotBadge0 = slotBtn0.findByClass('nc-eot-badge')!;
      expect(eotBadge0.hidden).toBe(false);
      expect(eotBadge0.title).toContain('侵蚀 3');
      expect(eotBadge0.title).toContain('敌方余响 2');
      expect(eotBadge0.title).toContain('护盾抵消 1');
      expect(eotBadge0.title).toContain('净损 4 气血');
      expect(slotBtn0.title).toContain(eotBadge0.title);
      expect(slotBtn0.getAttribute('aria-label')).toContain(eotBadge0.title);

      // (b) Invalid totalDamage: Infinity with non-empty tooltip suppresses BOTH eotBadge AND slot.button title/aria-label
      const leakedTip = '非法无限持续伤害提示';
      hud.update(
        {
          ...baseBattle,
          party: [
            {
              ...activeAlly,
              eotWarning: {
                corrodeDamage: 0,
                echoDamage: 0,
                totalDamage: Number.POSITIVE_INFINITY,
                netHpDamage: Number.POSITIVE_INFINITY,
                lethalRisk: true,
                badgeLabel: '末-∞',
                tooltip: leakedTip,
              },
            },
            baseBattle.party[1]!,
            baseBattle.party[2]!,
          ],
        },
        { isPreview: false, battleHudAlpha: 1 },
      );
      expect(eotBadge0.hidden).toBe(true);
      expect(slotBtn0.title).not.toContain(leakedTip);
      expect(slotBtn0.getAttribute('aria-label')).not.toContain(leakedTip);

      // (c) Whitespace-only badgeLabel or zero totalDamage with non-empty tooltip also suppresses BOTH badge & button
      const emptyLabelTip = '空标签残留提示';
      hud.update(
        {
          ...baseBattle,
          party: [
            {
              ...activeAlly,
              eotWarning: {
                corrodeDamage: 4,
                echoDamage: 0,
                totalDamage: 4,
                netHpDamage: 4,
                lethalRisk: false,
                badgeLabel: '   ',
                tooltip: emptyLabelTip,
              },
            },
            baseBattle.party[1]!,
            baseBattle.party[2]!,
          ],
        },
        { isPreview: false, battleHudAlpha: 1 },
      );
      expect(eotBadge0.hidden).toBe(true);
      expect(slotBtn0.title).not.toContain(emptyLabelTip);
      expect(slotBtn0.getAttribute('aria-label')).not.toContain(emptyLabelTip);
    } finally {
      hud.destroy();
    }
  });
});
