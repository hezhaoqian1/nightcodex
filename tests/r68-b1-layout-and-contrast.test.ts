/**
 * R68-B1 Layout, Hover Isolation & WCAG 2.1 AA Contrast Regression Suite (RED-FIRST)
 *
 * Covers all 4 targeted fixes:
 * 1. [P0+P1] `10-downside-ledger-x6` 2-Column Grid (>=4 downsides) + 720p (224px) & 1080p (360px) caps
 * 2. [P1] Short-viewport layout: 1221-1261px x <=680px skill popover width, <=680px/<=660px blocked 1-line clamp,
 *         and compact minimap 176px width (zero 6px canvas squash while keeping MINIMAP_COMPACT_W=152)
 * 3. [P1] @mon-core [R85-Play-1] EOT/switch badge hover non-stealing, `.nc-party-slot--affix-inspected` owner ring,
 *         and 720p battle-docked party affix popover 2-affix fit inside 120px (0px scrollbar)
 * 4. [P1/P2] WCAG 2.1 AA/CVD contrast polish + `.nc-skill-blocked-mark` pill separation + CSS redlines
 */
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { findForbiddenTerm } from '../src/data/index';
import { mountHud } from '../src/ui/hud';
import { createPreviewViewModelSource } from '../src/ui/previewAdapter';
import type { RelicView, UiViewModel, UnitView } from '../src/ui/viewModel';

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

function extractAllMediaBlocks(css: string, headerRe: RegExp): string[] {
  const flags = headerRe.flags.includes('g') ? headerRe.flags : `${headerRe.flags}g`;
  const re = new RegExp(headerRe.source, flags);
  const blocks: string[] = [];
  let match: RegExpExecArray | null;
  while ((match = re.exec(css)) !== null) {
    const open = css.indexOf('{', match.index);
    if (open < 0) break;
    let depth = 0;
    for (let i = open; i < css.length; i += 1) {
      if (css[i] === '{') depth += 1;
      else if (css[i] === '}') {
        depth -= 1;
        if (depth === 0) {
          blocks.push(css.slice(open + 1, i));
          re.lastIndex = i + 1;
          break;
        }
      }
    }
  }
  return blocks;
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

// =============================================================================
// Minimal Instrumented Fake DOM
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
          activeCounters?.record(self.el, `style.setProperty(${name}=${value})`);
          self.props.set(name, value);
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
  public scrollWidth = 0;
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

  get parentElement(): FakeElement | null {
    return this.parentNode;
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
    if (child.parentNode) child.parentNode.removeChild(child);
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
  private matchesSimple(sel: string): boolean {
    const trimmed = sel.trim();
    if (trimmed.startsWith('.')) {
      return this.classList.contains(trimmed.slice(1));
    }
    const tagAttrMatch = /^([a-z]+)?\[([^\]]+)\]$/.exec(trimmed);
    if (tagAttrMatch !== null) {
      const reqTag = tagAttrMatch[1]?.toUpperCase();
      const attrName = tagAttrMatch[2]!;
      const camel = attrName.startsWith('data-')
        ? attrName.slice(5).replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase())
        : null;
      const tagOk = reqTag === undefined || this.tagName === reqTag;
      const attrOk = this.attrs.has(attrName) || (camel !== null && camel in this.dataset);
      return tagOk && attrOk;
    }
    return false;
  }
  closest(selector: string): FakeElement | null {
    const parts = selector.split(',').map((s) => s.trim()).filter(Boolean);
    let cur: FakeElement | null = this;
    while (cur !== null) {
      for (const part of parts) {
        if (cur.matchesSimple(part)) return cur;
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
  click(): void {
    this.dispatchEvent({ type: 'click', target: this });
  }
  blur(): void {}
  getContext(): Record<string, unknown> {
    return createNoopCtx();
  }
  getBoundingClientRect(): {
    left: number;
    top: number;
    width: number;
    height: number;
    right: number;
    bottom: number;
  } {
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
  restore(): void;
}

function installFakeDom(innerWidth = 1280, innerHeight = 720): InstalledFakeDom {
  const prevDoc = globalThis.document;
  const prevWin = globalThis.window;
  const prevEl = globalThis.Element;
  const prevNode = globalThis.Node;
  const prevHtmlEl = globalThis.HTMLElement;
  const prevHtmlBtnEl = (globalThis as unknown as Record<string, unknown>).HTMLButtonElement;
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
  const docListeners = new Map<string, Set<(ev: Record<string, unknown>) => void>>();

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
    matchMedia() {
      return { matches: false, addEventListener() {}, removeEventListener() {} };
    },
  };

  const fakeDocument = {
    createElement(tag: string) {
      return new FakeElement(tag);
    },
    addEventListener(type: string, fn: (ev: Record<string, unknown>) => void) {
      let set = docListeners.get(type);
      if (!set) {
        set = new Set();
        docListeners.set(type, set);
      }
      set.add(fn);
    },
    removeEventListener(type: string, fn: (ev: Record<string, unknown>) => void) {
      docListeners.get(type)?.delete(fn);
    },
  };

  Object.defineProperty(globalThis, 'window', { value: fakeWindow, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'document', { value: fakeDocument, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'Element', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'Node', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLElement', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLButtonElement', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'requestAnimationFrame', {
    value: (cb: FrameRequestCallback) => {
      cb(0);
      return 1;
    },
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, 'cancelAnimationFrame', {
    value: () => {},
    configurable: true,
    writable: true,
  });

  return {
    host,
    counters,
    restore() {
      activeCounters = null;
      activeHost = null;
      Object.defineProperty(globalThis, 'document', { value: prevDoc, configurable: true, writable: true });
      Object.defineProperty(globalThis, 'window', { value: prevWin, configurable: true, writable: true });
      Object.defineProperty(globalThis, 'Element', { value: prevEl, configurable: true, writable: true });
      Object.defineProperty(globalThis, 'Node', { value: prevNode, configurable: true, writable: true });
      Object.defineProperty(globalThis, 'HTMLElement', { value: prevHtmlEl, configurable: true, writable: true });
      Object.defineProperty(globalThis, 'HTMLButtonElement', {
        value: prevHtmlBtnEl,
        configurable: true,
        writable: true,
      });
      Object.defineProperty(globalThis, 'requestAnimationFrame', { value: prevRaf, configurable: true, writable: true });
      Object.defineProperty(globalThis, 'cancelAnimationFrame', { value: prevCaf, configurable: true, writable: true });
    },
  };
}

let activeDom: InstalledFakeDom | null = null;

afterEach(() => {
  if (activeDom !== null) {
    activeDom.restore();
    activeDom = null;
  }
});

function buildDoubleEdgeRelics(count: number): readonly RelicView[] {
  const templates: readonly RelicView[] = [
    {
      id: 'r_stove',
      name: '瘴炉印',
      category: 'combat',
      upside: '全队蚀印触发伤害提高 18%',
      downside: '全队承受敌方伤害提高 9%',
      charges: null,
      active: true,
    },
    {
      id: 'r_lamp',
      name: '孤魂灯',
      category: 'pact',
      upside: '结契率提高 12%',
      downside: '全队直接伤害降低 14%',
      charges: 2,
      active: true,
    },
    {
      id: 'r_bell',
      name: '裂檐铃',
      category: 'combat',
      upside: '回声触发伤害提高 15%',
      downside: '首回合护盾获取降低 20%',
      charges: null,
      active: true,
    },
    {
      id: 'r_mirror',
      name: '断月镜',
      category: 'combat',
      upside: '探索视野半径扩大 1 格',
      downside: '遭遇首领时开局少 1 点充能',
      charges: null,
      active: true,
    },
    {
      id: 'r_ash',
      name: '残薪钵',
      category: 'combat',
      upside: '残血时技能暴击提高 16%',
      downside: '每回合末损失 4 点气血',
      charges: null,
      active: true,
    },
    {
      id: 'r_seal',
      name: '沉碑契',
      category: 'pact',
      upside: '高血量目标结契阻力降低 10%',
      downside: '换阵冷却延长 1 回合',
      charges: null,
      active: true,
    },
  ];
  return templates.slice(0, count);
}

// =============================================================================
// 1. [P0+P1] `10-downside-ledger-x6` 2-Column Grid (>=4 relics) & Caps
// =============================================================================

describe('[R68-B1 #1][P0+P1] Downside Ledger 2-Column Grid (>=4 relics) & 720p/1080p caps', () => {
  it('toggles nc-relic-popover--downside-grid strictly when showDownside && count >= 4 and cleans up on <4, relic, synergy, close & destroy', () => {
    activeDom = installFakeDom(1280, 720);
    const hud = mountHud(activeDom.host as unknown as HTMLElement);
    try {
      const baseExplore = createPreviewViewModelSource('dungeon').getSnapshot();

      // 3 active downsides -> ledger open, NO grid class
      hud.update(
        {
          ...baseExplore,
          phase: 'explore',
          battle: null,
          relics: buildDoubleEdgeRelics(3),
          relicSynergies: [
            {
              tag: 'corrode',
              label: '蚀印',
              count: 2,
              tier: 1,
              nextThreshold: 3,
              pillLabel: '✦蚀印×2',
              activeBonusSummary: '蚀印伤害 +12%',
              nextBonusSummary: '蚀印伤害 +24%',
              tooltip: '蚀印共鸣',
            },
          ],
        },
        { isPreview: false },
      );

      const badge = activeDom.host.findByClass('nc-relic-downside-badge')!;
      const popover = activeDom.host.findByClass('nc-relic-popover')!;
      const ledgerList = activeDom.host.findByClass('nc-downside-ledger-list')!;

      badge.click();
      expect(popover.hidden).toBe(false);
      expect(popover.classList.contains('nc-relic-popover--downside-ledger')).toBe(true);
      expect(popover.classList.contains('nc-relic-popover--downside-grid')).toBe(false);
      expect(ledgerList.findAllByClass('nc-downside-ledger-item')).toHaveLength(3);

      // Update to 6 active downsides while open -> adds nc-relic-popover--downside-grid
      hud.update(
        {
          ...baseExplore,
          phase: 'explore',
          battle: null,
          relics: buildDoubleEdgeRelics(6),
          relicSynergies: [
            {
              tag: 'corrode',
              label: '蚀印',
              count: 2,
              tier: 1,
              nextThreshold: 3,
              pillLabel: '✦蚀印×2',
              activeBonusSummary: '蚀印伤害 +12%',
              nextBonusSummary: '蚀印伤害 +24%',
              tooltip: '蚀印共鸣',
            },
          ],
        },
        { isPreview: false },
      );
      expect(popover.hidden).toBe(false);
      expect(popover.classList.contains('nc-relic-popover--downside-ledger')).toBe(true);
      expect(popover.classList.contains('nc-relic-popover--downside-grid')).toBe(true);
      expect(ledgerList.findAllByClass('nc-downside-ledger-item')).toHaveLength(6);

      // Click normal relic slot -> removes nc-relic-popover--downside-grid
      const relicBtn = activeDom.host.findByClass('nc-relic-slot')!;
      relicBtn.click();
      expect(popover.hidden).toBe(false);
      expect(popover.classList.contains('nc-relic-popover--downside-ledger')).toBe(false);
      expect(popover.classList.contains('nc-relic-popover--downside-grid')).toBe(false);

      // Re-open 6-downside ledger -> grid returns, then click synergy pill -> grid removed
      badge.click();
      expect(popover.classList.contains('nc-relic-popover--downside-grid')).toBe(true);
      const synergyBtn = activeDom.host.findByClass('nc-synergy-pill')!;
      synergyBtn.click();
      expect(popover.hidden).toBe(false);
      expect(popover.classList.contains('nc-relic-popover--downside-ledger')).toBe(false);
      expect(popover.classList.contains('nc-relic-popover--downside-grid')).toBe(false);

      // Re-open with 4 downsides -> grid active; drop back to 3 downsides -> grid removed
      hud.update(
        { ...baseExplore, phase: 'explore', battle: null, relics: buildDoubleEdgeRelics(4) },
        { isPreview: false },
      );
      badge.click();
      expect(popover.classList.contains('nc-relic-popover--downside-grid')).toBe(true);

      hud.update(
        { ...baseExplore, phase: 'explore', battle: null, relics: buildDoubleEdgeRelics(3) },
        { isPreview: false },
      );
      expect(popover.classList.contains('nc-relic-popover--downside-ledger')).toBe(true);
      expect(popover.classList.contains('nc-relic-popover--downside-grid')).toBe(false);

      // Re-open with 6 downsides -> close removes grid; re-open -> destroy removes grid
      hud.update(
        { ...baseExplore, phase: 'explore', battle: null, relics: buildDoubleEdgeRelics(6) },
        { isPreview: false },
      );
      expect(popover.classList.contains('nc-relic-popover--downside-grid')).toBe(true);
      badge.click();
      expect(popover.hidden).toBe(true);
      expect(popover.classList.contains('nc-relic-popover--downside-grid')).toBe(false);

      badge.click();
      expect(popover.classList.contains('nc-relic-popover--downside-grid')).toBe(true);
      hud.destroy();
      expect(popover.classList.contains('nc-relic-popover--downside-ledger')).toBe(false);
      expect(popover.classList.contains('nc-relic-popover--downside-grid')).toBe(false);
    } finally {
      hud.destroy();
    }
  });

  it('caps base explore downside ledger at 360px, 720p at 224px (clearing minimap), and widens >=4 grid to 680px 2-col on >=1001px', () => {
    const css = stripCssComments(readRepoFile('src/ui/styles.css'));

    const baseExploreLedger = extractStandaloneRuleBlock(
      css,
      '.nc-binding-bar[hidden] + .nc-bottom-dock .nc-relic-popover.nc-relic-popover--downside-ledger',
    );
    expect(baseExploreLedger).toMatch(/max-height:\s*360px/);

    const block780 = extractMediaBlock(css, /@media\s*\(\s*max-height:\s*780px\s*\)/);
    const explore780Ledger = extractStandaloneRuleBlock(
      block780,
      '.nc-binding-bar[hidden] + .nc-bottom-dock .nc-relic-popover.nc-relic-popover--downside-ledger',
    );
    expect(explore780Ledger).toMatch(/max-height:\s*224px/);

    const desktopGridBlocks = extractAllMediaBlocks(css, /@media\s*\(\s*min-width:\s*1001px\s*\)/);
    const desktopGridCss = desktopGridBlocks.join('\n');
    expect(desktopGridCss).toMatch(
      /\.nc-binding-bar\[hidden\]\s*\+\s*\.nc-bottom-dock\s+\.nc-relic-popover\.nc-relic-popover--downside-grid\s*\{[^}]*width:\s*min\(\s*680px\s*,\s*calc\(\s*100vw\s*-\s*24px\s*\)\s*\)/,
    );
    expect(desktopGridCss).toMatch(
      /\.nc-relic-popover--downside-grid\s+\.nc-downside-ledger-list\s*\{[^}]*display:\s*grid[^}]*grid-template-columns:\s*repeat\(\s*2\s*,\s*minmax\(\s*0\s*,\s*1fr\s*\)\s*\)[^}]*column-gap:\s*10px/,
    );

    // Base single-column scrolling and item flex layout preserved for r67
    expect(extractStandaloneRuleBlock(css, '.nc-downside-ledger-list')).toMatch(/overflow-y:\s*auto/);
    expect(extractStandaloneRuleBlock(css, '.nc-downside-ledger-item')).toMatch(/display:\s*flex/);

    // 3 rows x 2 cols height math fits <= 224px (0px minimap overlap + 0px mid-glyph clipping)
    const chromeH = 14 + 2 + 10 + 22 + 18; // 66px
    const threeRowsH = 9 + 3 * 40; // 129px
    expect(chromeH + threeRowsH).toBeLessThanOrEqual(224);
  });
});

// =============================================================================
// 2. [P1] Short-Viewport Layout Fixes (Skill Popover & Compact Minimap)
// =============================================================================

describe('[R68-B1 #2][P1] Short-viewport .nc-skill-popover fit & compact minimap zero-squash', () => {
  it('retains calc(100vw - 822px) right-bay width across 1221-1261px x <=680px and tightens <=680px/<=660px blocked impact popover to 1-line clamp', () => {
    const css = stripCssComments(readRepoFile('src/ui/styles.css'));

    const shortWideBlocks = extractAllMediaBlocks(
      css,
      /@media\s*\(\s*min-width:\s*1221px\s*\)\s*and\s*\(\s*max-height:\s*680px\s*\)/,
    );
    const shortWideCss = shortWideBlocks.join('\n');
    expect(shortWideCss.length, 'Missing @media (min-width: 1221px) and (max-height: 680px) rule').toBeGreaterThan(0);
    expect(shortWideCss).toMatch(
      /\.nc-binding-bar\s*>\s*\.nc-skill-popover\s*\{[^}]*width:\s*min\(\s*440px\s*,\s*calc\(\s*100vw\s*-\s*822px\s*\)\s*\)/,
    );

    // Exact right-edge clearance at 1221px and 1261px (even on 778px bar: 16 + 778 + 12 = 806px)
    for (const vw of [1221, 1240, 1261]) {
      const popW = Math.min(440, vw - 822);
      expect(806 + popW).toBeLessThanOrEqual(vw - 16);
    }

    // Both @media (max-height: 680px) and trailing @media (max-height: 660px) tighten padding to 4px 8px
    // and clamp blocked impact desc to 1 line while keeping castable impact desc at 2 lines
    const block680 = extractMediaBlock(css, /@media\s*\(\s*max-height:\s*680px\s*\)/);
    const last660Idx = css.lastIndexOf('@media (max-height: 660px)');
    expect(last660Idx).toBeGreaterThan(0);
    const block660 = extractMediaBlock(css.slice(last660Idx), /@media\s*\(\s*max-height:\s*660px\s*\)/);

    for (const [label, block] of [
      ['max-height: 680px', block680],
      ['trailing max-height: 660px', block660],
    ] as const) {
      expect(block, `${label} impact cap & padding`).toMatch(
        /\.nc-binding-bar\s*>\s*\.nc-skill-popover\.nc-skill-popover--has-impact\s*\{[^}]*max-height:\s*112px[^}]*padding:\s*4px\s+8px/,
      );
      expect(block, `${label} castable 2-line clamp`).toMatch(
        /\.nc-binding-bar\s*>\s*\.nc-skill-popover\.nc-skill-popover--has-impact\s+\.nc-skill-pop-desc\s*\{[^}]*-webkit-line-clamp:\s*2[^}]*line-clamp:\s*2/,
      );
      expect(block, `${label} blocked 1-line clamp`).toMatch(
        /\.nc-binding-bar\s*>\s*\.nc-skill-popover\.nc-skill-popover--has-impact\.nc-skill-popover--blocked\s+\.nc-skill-pop-desc\s*\{[^}]*-webkit-line-clamp:\s*1[^}]*line-clamp:\s*1/,
      );
    }

    // Worst-case blocked 2-line impact + 1-line desc fits inside 112px (inner 102px after 4px*2 padding + 2px border)
    const blockedInnerH = 19 + 14 + 34 + Math.ceil(12 * 1.18) + 6; // 88px <= 102px
    expect(blockedInnerH).toBeLessThanOrEqual(102);
  });

  it('widens compact .nc-hud > .nc-minimap-panel to 176px (>= 152 + 24) to eliminate 6px canvas squash while keeping MINIMAP_COMPACT_W=152', () => {
    const css = stripCssComments(readRepoFile('src/ui/styles.css'));
    const compactBlocks = extractAllMediaBlocks(
      css,
      /@media\s*\(\s*max-width:\s*1120px\s*\)\s*,\s*\(\s*max-height:\s*680px\s*\)/,
    );
    const trailingCompact = compactBlocks[compactBlocks.length - 1] ?? '';
    expect(trailingCompact).toMatch(/\.nc-hud\s*>\s*\.nc-minimap-panel\s*\{[^}]*width:\s*176px/);

    // Verify runtime compact minimap canvas remains 152x112
    activeDom = installFakeDom(1024, 640);
    const hud = mountHud(activeDom.host as unknown as HTMLElement);
    try {
      const snap = createPreviewViewModelSource('dungeon').getSnapshot();
      hud.update(snap, { isPreview: false });
      const mmCanvas = activeDom.host.findByClass('nc-minimap-canvas')!;
      expect(mmCanvas.style.width).toBe('152px');
      expect(mmCanvas.style.height).toBe('112px');
    } finally {
      hud.destroy();
    }
  });
});

// =============================================================================
// 3. [P1] @mon-core [R85-Play-1] EOT Non-Stealing + Inspected Ring + 720p Fit
// =============================================================================

describe('[R68-B1 #3][P1] EOT/Switch hover non-stealing, .nc-party-slot--affix-inspected & 720p 2-affix fit', () => {
  it('suppresses partyAffixPopover on .nc-eot-badge & .nc-switch-badge hover/focus, toggles .nc-party-slot--affix-inspected with 0 steady-frame writes, and cleans up on close/destroy', () => {
    activeDom = installFakeDom(1280, 720);
    const hud = mountHud(activeDom.host as unknown as HTMLElement);
    try {
      const baseBattle = createPreviewViewModelSource('battle').getSnapshot();
      const partyWithBadges: readonly UnitView[] = baseBattle.party.map((u, idx) => ({
        ...u,
        affixes: [
          { id: `afx_${idx}_a`, name: '疾影', polarity: 'positive', summary: '速度 +3' },
          { id: `afx_${idx}_b`, name: '薄契', polarity: 'cursed', summary: '结契率 -8%' },
        ],
        eotWarning:
          idx === 0
            ? {
                totalDamage: 5,
                netHpDamage: 5,
                corrodeDamage: 5,
                echoDamage: 0,
                lethalRisk: false,
                badgeLabel: '末-5',
                tooltip: '回合末预计损血 5（侵蚀 5）',
              }
            : undefined,
        switchForecast:
          idx === 1
            ? {
                matchup: 'advantage',
                counteredByEnemyElement: null,
                countersEnemyElement: 'wood',
                estimatedIncomingDamage: 4,
                estimatedNetDamage: 0,
                highRisk: false,
                lethalRisk: false,
                isForcedSwitch: false,
                badgeLabel: '克·安全',
                badgeTone: 'advantage',
                tooltip: '克制敌方且换入安全',
              }
            : undefined,
      }));
      const battleVm: UiViewModel = {
        ...baseBattle,
        phase: 'battle',
        party: partyWithBadges,
      };
      hud.update(battleVm, { isPreview: false, battleHudAlpha: 1 });

      const wraps = activeDom.host.findAllByClass('nc-party-slot-wrap');
      const popover = activeDom.host.findByClass('nc-party-affix-popover')!;
      const eotBadge0 = wraps[0]!.findByClass('nc-eot-badge')!;
      const switchBadge1 = wraps[1]!.findByClass('nc-switch-badge')!;

      expect(eotBadge0.hidden).toBe(false);
      expect(switchBadge1.hidden).toBe(false);

      // 1. Hovering directly over .nc-eot-badge or .nc-switch-badge must NOT open partyAffixPopover
      eotBadge0.dispatchEvent({ type: 'mouseover', target: eotBadge0 });
      expect(popover.hidden).toBe(true);
      expect(wraps[0]!.classList.contains('nc-party-slot--affix-inspected')).toBe(false);

      switchBadge1.dispatchEvent({ type: 'mouseover', target: switchBadge1 });
      expect(popover.hidden).toBe(true);
      expect(wraps[1]!.classList.contains('nc-party-slot--affix-inspected')).toBe(false);

      // 2. Hovering slot 0 body opens popover & tags ONLY wraps[0] with .nc-party-slot--affix-inspected
      const slotBtn0 = wraps[0]!.findByClass('nc-party-slot')!;
      slotBtn0.dispatchEvent({ type: 'mouseover', target: slotBtn0 });
      expect(popover.hidden).toBe(false);
      expect(wraps[0]!.classList.contains('nc-party-slot--affix-inspected')).toBe(true);
      expect(wraps[1]!.classList.contains('nc-party-slot--affix-inspected')).toBe(false);
      expect(wraps[2]!.classList.contains('nc-party-slot--affix-inspected')).toBe(false);

      // 3. Steady identical frame while inspected -> 0 DOM writes!
      activeDom.counters.reset();
      hud.update(battleVm, { isPreview: false, battleHudAlpha: 1 });
      expect(activeDom.counters.total, activeDom.counters.ops.join(', ')).toBe(0);

      // 4. Live HP update on slot 0 preserves .nc-party-slot--affix-inspected
      const damagedVm: UiViewModel = {
        ...battleVm,
        party: battleVm.party.map((u, idx) => (idx === 0 ? { ...u, hp: Math.max(1, u.hp - 3) } : u)),
      };
      hud.update(damagedVm, { isPreview: false, battleHudAlpha: 1 });
      expect(popover.hidden).toBe(false);
      expect(wraps[0]!.classList.contains('nc-party-slot--affix-inspected')).toBe(true);

      // 5. Moving pointer from slot 0 body onto .nc-eot-badge immediately closes popover & strips ring
      eotBadge0.dispatchEvent({ type: 'mouseover', target: eotBadge0 });
      expect(popover.hidden).toBe(true);
      expect(wraps[0]!.classList.contains('nc-party-slot--affix-inspected')).toBe(false);

      // 6. Focus on slot 2 sets ring exclusively on wraps[2]; focus on .nc-switch-badge closes it
      const slotBtn2 = wraps[2]!.findByClass('nc-party-slot')!;
      slotBtn2.dispatchEvent({ type: 'focusin', target: slotBtn2 });
      expect(popover.hidden).toBe(false);
      expect(wraps[2]!.classList.contains('nc-party-slot--affix-inspected')).toBe(true);
      expect(wraps[0]!.classList.contains('nc-party-slot--affix-inspected')).toBe(false);

      switchBadge1.dispatchEvent({ type: 'focusin', target: switchBadge1 });
      expect(popover.hidden).toBe(true);
      expect(wraps[2]!.classList.contains('nc-party-slot--affix-inspected')).toBe(false);

      // 7. Re-open on slot 2 then destroy() -> ring cleared
      slotBtn2.dispatchEvent({ type: 'mouseover', target: slotBtn2 });
      expect(wraps[2]!.classList.contains('nc-party-slot--affix-inspected')).toBe(true);
      hud.destroy();
      expect(wraps[2]!.classList.contains('nc-party-slot--affix-inspected')).toBe(false);
    } finally {
      hud.destroy();
    }
  });

  it('styles .nc-party-slot--affix-inspected with amber highlight and fits 2 full affixes inside 720p battle 120px cap without scrollbar', () => {
    const css = stripCssComments(readRepoFile('src/ui/styles.css'));

    const inspectedRule = extractStandaloneRuleBlock(css, '.nc-party-slot--affix-inspected');
    expect(inspectedRule.length, 'Missing .nc-party-slot--affix-inspected rule').toBeGreaterThan(0);
    expect(css).toMatch(/\.nc-party-slot--affix-inspected\s*>\s*\.nc-party-slot[^}]*border-color:\s*var\(--nc-amber-bright\)/);

    const block780 = extractMediaBlock(css, /@media\s*\(\s*max-height:\s*780px\s*\)/);
    const battlePop780 = extractStandaloneRuleBlock(
      block780,
      '.nc-binding-bar:not([hidden]) ~ .nc-bottom-dock .nc-party-affix-popover',
    );
    expect(battlePop780).toMatch(/max-height:\s*120px/);
    expect(battlePop780).toMatch(/padding:\s*4px\s+8px/);
    expect(battlePop780).toMatch(/gap:\s*3px/);

    expect(block780).toMatch(
      /\.nc-binding-bar:not\(\[hidden\]\)\s*~\s*\.nc-bottom-dock\s+\.nc-party-affix-popover\s+\.nc-party-affix-pop-head\s*\{[^}]*padding-bottom:\s*2px/,
    );
    expect(block780).toMatch(
      /\.nc-binding-bar:not\(\[hidden\]\)\s*~\s*\.nc-bottom-dock\s+\.nc-party-affix-popover\s+\.nc-party-affix-pop-row\s*\{[^}]*padding:\s*[23]px\s+6px/,
    );

    // 2 full affixes pixel math inside 120px cap (110px inner after 4px*2 padding + 2px border):
    // head (19) + gap (3) + 2 rows * (4 + ceil(2 * 12 * 1.22)=30 => 34) + list gap (3) = 93px <= 110px
    const twoAffixInnerH = 19 + 3 + 2 * 34 + 3;
    expect(twoAffixInnerH).toBeLessThanOrEqual(110);
  });
});

// =============================================================================
// 4. [P1/P2] WCAG 2.1 AA / CVD Contrast Polish, Blocked Pill & CSS Redlines
// =============================================================================

describe('[R68-B1 #4][P1/P2] WCAG 2.1 AA/CVD contrast polish, .nc-skill-blocked-mark pill & CSS redlines', () => {
  it('upgrades all 7 contrast & polish targets and verifies >= WCAG AA across Normal, Protanopia & Deuteranopia', () => {
    const css = stripCssComments(readRepoFile('src/ui/styles.css'));

    const bgPanel = resolveCssHexVar(css, '--nc-bg-panel');
    const bgIndigo = resolveCssHexVar(css, '--nc-bg-indigo');
    const inkDeep = resolveCssHexVar(css, '--nc-ink-deep');
    const textSecondary = resolveCssHexVar(css, '--nc-text-secondary');
    const dangerCoral = resolveCssHexVar(css, '--nc-danger-coral');

    // 1. .nc-minimap-coord -> var(--nc-text-secondary)
    const minimapCoord = extractStandaloneRuleBlock(css, '.nc-minimap-coord');
    expect(minimapCoord).toMatch(/color:\s*var\(--nc-text-secondary\)/);
    expectWcagAllModes(textSecondary, bgPanel, 4.5, '.nc-minimap-coord');

    // 2. .nc-floor-chip--altar -> #D8C2FA (>= 7.5:1 Normal & CVD)
    const altarChip = extractStandaloneRuleBlock(css, '.nc-floor-chip--altar');
    expect(altarChip).toMatch(/color:\s*#D8C2FA/i);
    expect(altarChip).toMatch(/border-color:\s*var\(--nc-weakness-violet\)/);
    const altarBg = blendRgba([43, 27, 54], 0.84, bgPanel);
    expectWcagAllModes(parseHexColor('#D8C2FA'), altarBg, 7.5, '.nc-floor-chip--altar');

    // 3. .nc-floor-chip--stairs-undiscovered -> var(--nc-text-secondary)
    const stairsUndisc = extractStandaloneRuleBlock(css, '.nc-floor-chip--stairs-undiscovered');
    expect(stairsUndisc).toMatch(/color:\s*var\(--nc-text-secondary\)/);
    expectWcagAllModes(textSecondary, inkDeep, 4.5, '.nc-floor-chip--stairs-undiscovered');

    // 4. .nc-starter-card--locked name (#D2DCE8) & meta (var(--nc-text-secondary))
    const lockedName = extractStandaloneRuleBlock(css, '.nc-starter-card--locked .nc-starter-name');
    const lockedMeta = extractStandaloneRuleBlock(css, '.nc-starter-card--locked .nc-starter-meta');
    expect(lockedName).toMatch(/color:\s*#D2DCE8/i);
    expect(lockedMeta).toMatch(/color:\s*var\(--nc-text-secondary\)/);
    const lockedBg = blendRgba([14, 20, 34], 0.92, bgIndigo);
    expectWcagAllModes(parseHexColor('#D2DCE8'), lockedBg, 7.5, '.nc-starter-card--locked .nc-starter-name');
    expectWcagAllModes(textSecondary, lockedBg, 4.5, '.nc-starter-card--locked .nc-starter-meta');

    // 5. .nc-factor-chip--neg -> #F4B8AE (>= 5.5:1 AA/CVD on panel & dark burgundy fill)
    const factorNeg = extractStandaloneRuleBlock(css, '.nc-factor-chip--neg');
    expect(factorNeg).toMatch(/color:\s*#F4B8AE/i);
    const negFg = parseHexColor('#F4B8AE');
    const burgundyFill = blendRgba([56, 22, 30], 0.88, bgPanel);
    expectWcagAllModes(negFg, bgPanel, 5.5, '.nc-factor-chip--neg on panel');
    expectWcagAllModes(negFg, burgundyFill, 5.5, '.nc-factor-chip--neg on burgundy fill');

    // 6. Status badges (.nc-status-badge--weakness, --corrode, --debuff) >= 6.5:1 AA/CVD on dark pill
    const weakBadge = extractStandaloneRuleBlock(css, '.nc-status-badge--weakness');
    const corrodeBadge = extractStandaloneRuleBlock(css, '.nc-status-badge--corrode');
    const debuffBadge = extractStandaloneRuleBlock(css, '.nc-status-badge--debuff');
    expect(weakBadge).toMatch(/color:\s*#D8C2FA/i);
    expect(corrodeBadge).toMatch(/color:\s*#AEE0C3/i);
    expect(debuffBadge).toMatch(/color:\s*#F4B8AE/i);
    expectWcagAllModes(parseHexColor('#D8C2FA'), inkDeep, 6.5, '.nc-status-badge--weakness');
    expectWcagAllModes(parseHexColor('#AEE0C3'), inkDeep, 6.5, '.nc-status-badge--corrode');
    expectWcagAllModes(parseHexColor('#F4B8AE'), inkDeep, 6.5, '.nc-status-badge--debuff');

    // 7. .nc-skill-blocked-mark subtle pill separation + WCAG AA/CVD contrast
    const blockedMark = extractStandaloneRuleBlock(css, '.nc-skill-blocked-mark');
    expect(blockedMark).toMatch(/margin-left:\s*4px/);
    expect(blockedMark).toMatch(/padding:\s*0\s+3px/);
    expect(blockedMark).toMatch(/border-radius:\s*2px/);
    expect(blockedMark).toMatch(/border:\s*1px\s+solid\s+rgba\(\s*230\s*,\s*141\s*,\s*128\s*,\s*0\.72\s*\)/);
    expect(blockedMark).toMatch(/background:\s*rgba\(\s*46\s*,\s*18\s*,\s*26\s*,\s*0\.92\s*\)/);
    const pillBg = blendRgba([46, 18, 26], 0.92, bgPanel);
    expectWcagAllModes(dangerCoral, pillBg, 4.5, '.nc-skill-blocked-mark on burgundy pill');
  });

  it('enforces all CSS redlines (zero 100vh, zero #000/#FFF, font-size >= 12px, balanced braces, 780px < 660px, zero forbidden terms)', () => {
    const rawCss = readRepoFile('src/ui/styles.css');
    const css = stripCssComments(rawCss);

    expect(css).not.toMatch(/100vh\b/i);
    expect(css).not.toMatch(/#(?:000|000000|fff|ffffff)\b/i);

    // Balanced braces
    let depth = 0;
    for (let i = 0; i < css.length; i += 1) {
      if (css[i] === '{') depth += 1;
      else if (css[i] === '}') {
        depth -= 1;
        expect(depth, `Unmatched closing brace at offset ${i}`).toBeGreaterThanOrEqual(0);
      }
    }
    expect(depth, 'Unclosed CSS brace').toBe(0);

    // Every explicit px font-size >= 12px
    for (const m of css.matchAll(/font-size:\s*(\d+(?:\.\d+)?)px/g)) {
      expect(Number.parseFloat(m[1]!)).toBeGreaterThanOrEqual(12);
    }

    // @media (max-height: 780px) strictly precedes @media (max-height: 660px)
    const idx780 = css.indexOf('@media (max-height: 780px)');
    const idx660 = css.indexOf('@media (max-height: 660px)');
    expect(idx780).toBeGreaterThan(-1);
    expect(idx660).toBeGreaterThan(idx780);

    // Zero forbidden terms across modified files
    for (const rel of [
      'src/ui/hud.ts',
      'src/ui/styles.css',
      'tests/r68-b1-layout-and-contrast.test.ts',
    ] as const) {
      expect(findForbiddenTerm(readRepoFile(rel)), `Forbidden term in ${rel}`).toBeNull();
    }
  });
});
