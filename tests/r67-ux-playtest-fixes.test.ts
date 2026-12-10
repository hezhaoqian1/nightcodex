/**
 * R67-Batch-A Playtest UX Audit Fixes + QA-R13-NitE Regression Suite (RED-FIRST)
 *
 * Covers all 7 items:
 * 1. [P1] Finding #1: 2F `stele_mist` live vision radius + `createLiveViewModelSource` cache invalidation
 * 2. [P2] QA-R13-NitE: Sparse `battle.enemies` Boss & `selectedTargetIndex` parity with `combat.ts:1720`
 * 3. [P1] Finding #2: `.nc-hud--battle .nc-whisper-bar--warn` 1280x720 Boss interrupt anti-clip (3-line + wider budget)
 * 4. [P1] Finding #3: Battle action bar 1280x720 `.nc-skill-name` ellipsis + protected cost/element/✕ spacing
 * 5. [P1] Finding #4: Structured `.nc-downside-ledger-list` rows + unified dark nocturnal thin scrollbars
 * 6. [P1] Finding #5: 1280x720 `.nc-skill-popover--has-impact` relaxed 152px cap & 3-line description clamp
 * 7. [P1] Finding #6: `.nc-affix-chip--more-cursed` colorblind `▼` glyph + WCAG AA/CVD >= 4.5:1 contrast
 */
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import { findForbiddenTerm } from '../src/data/index';
import { createRun } from '../src/sim/index';
import { isBossTargetEnemy } from '../src/sim/battle/combat';
import type { BattleState, CreatureInstance, RunState } from '../src/sim/types';
import { mountHud } from '../src/ui/hud';
import { createLiveViewModelSource, projectRunStateToViewModel } from '../src/ui/liveAdapter';
import { createPreviewViewModelSource } from '../src/ui/previewAdapter';
import type { RelicView, UiViewModel, UnitView } from '../src/ui/viewModel';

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
  closest(selector: string): FakeElement | null {
    const cls = selector.startsWith('.') ? selector.slice(1) : null;
    const tagAttrMatch = /^([a-z]+)?\[([^\]]+)\]$/.exec(selector);
    let cur: FakeElement | null = this;
    while (cur !== null) {
      if (cls !== null && cur.classList.contains(cls)) return cur;
      if (tagAttrMatch !== null) {
        const reqTag = tagAttrMatch[1]?.toUpperCase();
        const attrName = tagAttrMatch[2]!;
        const camel = attrName.startsWith('data-')
          ? attrName.slice(5).replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase())
          : null;
        const tagOk = reqTag === undefined || cur.tagName === reqTag;
        const attrOk = cur.attrs.has(attrName) || (camel !== null && camel in cur.dataset);
        if (tagOk && attrOk) return cur;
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
  };

  const docListeners = new Map<string, Set<(ev: Record<string, unknown>) => void>>();
  const fakeDocument = {
    createElement: (tag: string) => new FakeElement(tag),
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
    body: host,
    activeElement: null as FakeElement | null,
  };

  (globalThis as unknown as Record<string, unknown>).document = fakeDocument;
  (globalThis as unknown as Record<string, unknown>).window = fakeWindow;
  (globalThis as unknown as Record<string, unknown>).Element = FakeElement;
  (globalThis as unknown as Record<string, unknown>).Node = FakeElement;
  (globalThis as unknown as Record<string, unknown>).HTMLElement = FakeElement;
  (globalThis as unknown as Record<string, unknown>).HTMLButtonElement = FakeElement;
  (globalThis as unknown as Record<string, unknown>).requestAnimationFrame =
    fakeWindow.requestAnimationFrame;
  (globalThis as unknown as Record<string, unknown>).cancelAnimationFrame =
    fakeWindow.cancelAnimationFrame;

  return {
    host,
    counters,
    restore() {
      activeCounters = null;
      activeHost = null;
      (globalThis as unknown as Record<string, unknown>).document = prevDoc;
      (globalThis as unknown as Record<string, unknown>).window = prevWin;
      (globalThis as unknown as Record<string, unknown>).Element = prevEl;
      (globalThis as unknown as Record<string, unknown>).Node = prevNode;
      (globalThis as unknown as Record<string, unknown>).HTMLElement = prevHtmlEl;
      (globalThis as unknown as Record<string, unknown>).HTMLButtonElement = prevHtmlBtnEl;
      (globalThis as unknown as Record<string, unknown>).requestAnimationFrame = prevRaf;
      (globalThis as unknown as Record<string, unknown>).cancelAnimationFrame = prevCaf;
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

// =============================================================================
// 1. [P1] Finding #1 — stele_mist live vision radius & VM cache invalidation
// =============================================================================

describe('[R67-A #1][P1] stele_mist live vision radius & createLiveViewModelSource invalidation', () => {
  const defaultStarters = [
    { speciesId: 'echo_eave' },
    { speciesId: 'corrode_moss' },
    { speciesId: 'ember_candle' },
  ] as const;

  it('projects live dungeon.visionRadius on 2F stele_mist (matching Blood Altar modal) while preserving synthetic 1F fixture fallback', () => {
    const baseRun = createRun(67001, {
      starterParty: defaultStarters,
      content: CONTENT_PACK,
      floorThemeMode: true,
      altarMode: true,
    });

    // 1. Real 2F stele_mist at base visionRadius=5 -> `碑雾·视野5`
    const f2Base: RunState = {
      ...baseRun,
      floor: 2,
      dungeon: {
        ...baseRun.dungeon,
        floorIndex: 2,
        visionRadius: 5,
      },
      floorTheme: { ruleId: 'stele_mist', turn: 3 },
    };
    const vmF2Base = projectRunStateToViewModel(f2Base, { content: CONTENT_PACK });
    expect(vmF2Base.dungeon.floorTheme?.chipLabel).toBe('碑雾·视野5');
    expect(vmF2Base.dungeon.floorTheme?.detail).toBe(
      '碑廊薄雾：基础视野缩至 5 格，善用视野遗物与停步侦察',
    );

    // 2. Real 2F stele_mist boosted to visionRadius=7 (sight relic / sight_pact altar) -> `碑雾·视野7`
    const f2Boosted: RunState = {
      ...f2Base,
      dungeon: {
        ...f2Base.dungeon,
        visionRadius: 7,
      },
    };
    const vmF2Boosted = projectRunStateToViewModel(f2Boosted, { content: CONTENT_PACK });
    expect(vmF2Boosted.dungeon.floorTheme?.chipLabel).toBe('碑雾·视野7');
    expect(vmF2Boosted.dungeon.floorTheme?.detail).toContain('当前生效 7 格');

    // 3. Clamps low/fractional/non-finite visionRadius safely
    const f2Low: RunState = {
      ...f2Base,
      dungeon: { ...f2Base.dungeon, visionRadius: 1 },
    };
    expect(projectRunStateToViewModel(f2Low, { content: CONTENT_PACK }).dungeon.floorTheme?.chipLabel).toBe(
      '碑雾·视野3',
    );
    const f2Frac: RunState = {
      ...f2Base,
      dungeon: { ...f2Base.dungeon, visionRadius: 6.8 },
    };
    expect(projectRunStateToViewModel(f2Frac, { content: CONTENT_PACK }).dungeon.floorTheme?.chipLabel).toBe(
      '碑雾·视野6',
    );

    // 4. Synthetic 1F test fixture (floor 1, untouched visionRadius=7, zero used sight altars, zero active relics) -> preserves `碑雾·视野5`
    const syntheticF1: RunState = {
      ...baseRun,
      floor: 1,
      relics: [],
      dungeon: {
        ...baseRun.dungeon,
        floorIndex: 1,
        visionRadius: 7,
        altars: [],
      },
      floorTheme: { ruleId: 'stele_mist', turn: 4 },
    };
    expect(
      projectRunStateToViewModel(syntheticF1, { content: CONTENT_PACK }).dungeon.floorTheme?.chipLabel,
    ).toBe('碑雾·视野5');

    // 5. Real 1F sight_pact used altar + stele_mist -> reflects live visionRadius=7
    const f1UsedAltar: RunState = {
      ...syntheticF1,
      dungeon: {
        ...syntheticF1.dungeon,
        altars: [
          {
            id: 'altar_sight_1',
            pos: { x: 2, y: 2 },
            kind: 'sight_pact',
            hpCostPct: 20,
            used: true,
          },
        ],
      },
    };
    expect(
      projectRunStateToViewModel(f1UsedAltar, { content: CONTENT_PACK }).dungeon.floorTheme?.chipLabel,
    ).toBe('碑雾·视野7');
  });

  it('invalidates cachedDungeonView in createLiveViewModelSource when dungeon.visionRadius changes on a shared dungeon ref', () => {
    const baseRun = createRun(67002, {
      starterParty: defaultStarters,
      content: CONTENT_PACK,
      floorThemeMode: true,
    });
    const mutableDungeon = {
      ...baseRun.dungeon,
      floorIndex: 2,
      visionRadius: 5,
    };
    let currentState: RunState = {
      ...baseRun,
      floor: 2,
      dungeon: mutableDungeon,
      floorTheme: { ruleId: 'stele_mist', turn: 1 },
    };
    const source = createLiveViewModelSource(() => currentState, { content: CONTENT_PACK });
    expect(source.getSnapshot().dungeon.floorTheme?.chipLabel).toBe('碑雾·视野5');

    // Mutate visionRadius on the same dungeon reference + shallow-clone RunState
    mutableDungeon.visionRadius = 7;
    currentState = { ...currentState, tick: currentState.tick + 1 };
    const nextVm = source.getSnapshot();
    expect(nextVm.dungeon.floorTheme?.chipLabel).toBe('碑雾·视野7');
    expect(nextVm.dungeon.floorTheme?.detail).toContain('当前生效 7 格');
  });
});

// =============================================================================
// 2. [QA-R13-NitE][P2] — Sparse enemy array Boss & target index parity
// =============================================================================

describe('[R67-A #2][QA-R13-NitE][P2] Sparse battle.enemies Boss & selectedTargetIndex parity', () => {
  function makeCreature(overrides: Partial<CreatureInstance> & { uid: string; speciesId: string }): CreatureInstance {
    return {
      uid: overrides.uid,
      speciesId: overrides.speciesId,
      clan: overrides.clan ?? 'seal',
      element: overrides.element ?? 'earth',
      row: overrides.row ?? 'front',
      hp: overrides.hp ?? 90,
      maxHp: overrides.maxHp ?? 100,
      atk: overrides.atk ?? 14,
      def: overrides.def ?? 8,
      spd: overrides.spd ?? 10,
      shield: overrides.shield ?? 25,
      weakness: overrides.weakness ?? 0,
      hostility: overrides.hostility ?? 0,
      charge: overrides.charge ?? 0,
      maxCharge: overrides.maxCharge ?? 3,
      skillIds: overrides.skillIds ?? ['basic_strike'],
      statuses: overrides.statuses ?? [],
      affixes: overrides.affixes ?? [],
      level: overrides.level ?? 1,
    };
  }

  it('indexes original sparse battle.enemies by selectedTargetIndex and matches combat.ts isBossTargetEnemy parity', () => {
    const baseRun = createRun(67003, {
      starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }],
      content: CONTENT_PACK,
    });
    // Use species without explicit bondCondition so Boss fallback `{ kind: 'shield_broken' }` cleanly distinguishes Boss vs minion!
    const noCondSpecies = CONTENT_PACK.species.find((s) => s.bondCondition === undefined);
    expect(noCondSpecies).toBeDefined();

    const boss = makeCreature({
      uid: 'foe_boss',
      speciesId: noCondSpecies!.id,
      clan: noCondSpecies!.clan,
      element: noCondSpecies!.element,
      row: 'front',
      hp: 160,
      maxHp: 200,
      shield: 30,
    });
    const minion = makeCreature({
      uid: 'foe_minion',
      speciesId: noCondSpecies!.id,
      clan: noCondSpecies!.clan,
      element: noCondSpecies!.element,
      row: 'back',
      hp: 70,
      maxHp: 80,
      shield: 0,
    });

    const sparseEnemies = [null as unknown as CreatureInstance, boss, minion];
    const battleBase: BattleState = {
      encounterId: 'enc_sparse_boss',
      turn: 2,
      isBoss: true,
      enemies: sparseEnemies,
      pactTargetUid: minion.uid,
      pactAttempts: 0,
      maxPactAttempts: 3,
      enemyEnrageStacks: 0,
      enemyShieldBroken: false,
      brokenEnemyUids: [],
      enemyAdvantageHits: 0,
      enemyAdvantageHitsByUid: {},
      enemyIntents: [],
      pactFactors: {
        weakness: 0,
        sameClanCount: 0,
        hostility: 0,
        chanceBp: 2500,
        breakdown: { baseBp: 2500, weaknessBp: 0, sameClanBp: 0, hostilityPenaltyBp: 0 },
        bondCondition: null,
        conditionMet: true,
      },
      awaitingAction: 'player',
      skillCooldowns: {},
      triggeredOnceKeys: [],
    };
    const state: RunState = {
      ...baseRun,
      phase: 'battle',
      battle: battleBase,
    };

    // Case A: selectedTargetIndex = 1 -> raw index 1 is `boss` (NOT compacted index 1 `minion`!)
    expect(isBossTargetEnemy(true, sparseEnemies, boss)).toBe(true);
    const vmSelectBoss = projectRunStateToViewModel(state, {
      content: CONTENT_PACK,
      selectedTargetIndex: 1,
    });
    expect(vmSelectBoss.battle?.hasExplicitTarget).toBe(true);
    expect(vmSelectBoss.battle?.binding?.targetInstanceId).toBe(boss.uid);
    // Boss fallback bondCondition `{ kind: 'shield_broken' }` MUST apply when targeting boss at sparse index 1
    expect(vmSelectBoss.battle?.binding?.bondConditionLabel).toContain('护盾');
    expect(vmSelectBoss.battle?.binding?.conditionMet).toBe(false);

    // Case B: selectedTargetIndex = 2 -> raw index 2 is `minion` (NOT out-of-bounds of compacted length 2!)
    const stateDefaultBoss: RunState = {
      ...state,
      battle: { ...battleBase, pactTargetUid: boss.uid },
    };
    expect(isBossTargetEnemy(true, sparseEnemies, minion)).toBe(false);
    const vmSelectMinion = projectRunStateToViewModel(stateDefaultBoss, {
      content: CONTENT_PACK,
      selectedTargetIndex: 2,
    });
    expect(vmSelectMinion.battle?.hasExplicitTarget).toBe(true);
    expect(vmSelectMinion.battle?.binding?.targetInstanceId).toBe(minion.uid);
    // Minion is NOT Boss -> no shield_broken fallback condition
    expect(vmSelectMinion.battle?.binding?.bondConditionLabel).toBeNull();
    expect(vmSelectMinion.battle?.binding?.conditionMet).toBe(true);

    // Case C: selectedTargetIndex = 0 -> raw index 0 is `null` -> falls back cleanly to defaultRawPactTarget (`minion`)
    const vmSelectNullHole = projectRunStateToViewModel(state, {
      content: CONTENT_PACK,
      selectedTargetIndex: 0,
    });
    expect(vmSelectNullHole.battle?.hasExplicitTarget).toBeUndefined();
    expect(vmSelectNullHole.battle?.binding?.targetInstanceId).toBe(minion.uid);

    // Foes list preserves isBoss = true on boss and false on minion
    const bossFoe = vmSelectBoss.battle?.foes.find((f) => f.instanceId === boss.uid);
    const minionFoe = vmSelectBoss.battle?.foes.find((f) => f.instanceId === minion.uid);
    expect(bossFoe?.isBoss).toBe(true);
    expect(minionFoe?.isBoss).toBe(false);

    // Case D: Missing/undefined uids in malformed sparse boss array must NOT match undefined === undefined
    // in isBossUnit, isDefaultPactTarget, usingDefaultPactTarget, or isTargetBoss
    const bossNoUid = { ...boss, uid: undefined as unknown as string };
    const minionNoUid = { ...minion, uid: undefined as unknown as string };
    const vmMissingUids = projectRunStateToViewModel(
      {
        ...state,
        battle: {
          ...battleBase,
          enemies: [null as unknown as CreatureInstance, bossNoUid, minionNoUid],
          pactTargetUid: '',
          pactFactors: {
            ...battleBase.pactFactors!,
            bondCondition: { kind: 'shield_broken' },
            conditionMet: false,
          },
        },
      },
      { content: CONTENT_PACK, selectedTargetIndex: 2 },
    );
    expect(vmMissingUids.battle?.foes[0]?.isBoss).toBe(true);
    expect(vmMissingUids.battle?.foes[1]?.isBoss).toBe(false);
    expect(vmMissingUids.battle?.foes[1]?.bondStatusBadge).toBeUndefined();
    expect(vmMissingUids.battle?.binding?.bondConditionLabel).toBeNull();
    expect(vmMissingUids.battle?.binding?.conditionMet).toBe(true);
  });
});

// =============================================================================
// 3. [P1] Finding #2 — .nc-hud--battle .nc-whisper-bar--warn 1280x720 Boss warning
// =============================================================================

describe('[R67-A #3][P1] .nc-hud--battle .nc-whisper-bar--warn 1280x720 Boss interrupt anti-clip', () => {
  it('widens battle-mode warn whispers and allows 3-line wrap without widening or pushing down explore 2-line whispers', () => {
    const css = stripCssComments(readRepoFile('src/ui/styles.css'));

    const battleWarnRule = extractStandaloneRuleBlock(css, '.nc-hud--battle .nc-whisper-bar--warn');
    expect(
      battleWarnRule.length,
      'Missing .nc-hud--battle .nc-whisper-bar--warn rule in src/ui/styles.css',
    ).toBeGreaterThan(0);
    expect(battleWarnRule).toMatch(/max-width:\s*min\(\s*460px\s*,\s*calc\(\s*50%\s*-\s*210px\s*\)\s*\)/);
    expect(battleWarnRule).toMatch(/-webkit-line-clamp:\s*3/);
    expect(battleWarnRule).toMatch(/(?:^|[;\s])line-clamp:\s*3/);

    // At 1280x720, battle warn width = min(460, 640 - 210) = 430px (wide enough for full 3-line Boss interrupt warning)
    const battleWarnWidthAt1280 = Math.min(460, 1280 * 0.5 - 210);
    expect(battleWarnWidthAt1280).toBe(430);

    // >= 1440px retains generous 540px budget for battle warn too
    const block1440 = extractMediaBlock(css, /@media\s*\(\s*min-width:\s*1440px\s*\)/);
    expect(block1440).toMatch(
      /\.nc-hud--battle\s+\.nc-whisper-bar--warn\s*\{[^}]*max-width:\s*min\(\s*540px\s*,\s*calc\(\s*50%\s*-\s*290px\s*\)\s*\)/,
    );

    // Base explore .nc-whisper-bar still keeps 2-line clamp & <90px bottom
    const baseWhisper = extractStandaloneRuleBlock(css, '.nc-whisper-bar');
    expect(baseWhisper).toMatch(/-webkit-line-clamp:\s*2/);
    expect(baseWhisper).toMatch(/line-height:\s*1\.25/);
  });
});

// =============================================================================
// 4. [P1] Finding #3 — Battle action bar .nc-skill-name ellipsis & ✕ spacing
// =============================================================================

describe('[R67-A #4][P1] Battle action bar 1280x720 skill name ellipsis & protected cost/element/✕ spacing', () => {
  it('renders structured .nc-skill-key / .nc-skill-name / .nc-skill-cost / .nc-skill-el-tag / .nc-skill-blocked-mark spans while preserving exact textContent and 0 steady-frame writes', () => {
    activeDom = installFakeDom(1280, 720);
    const hud = mountHud(activeDom.host as unknown as HTMLElement, {
      onUseSkill: vi.fn(),
      onCycleTarget: vi.fn(),
      onAttemptPact: vi.fn(),
      onFlee: vi.fn(),
    });
    try {
      const run = createRun(67004, {
        starterParty: [
          { speciesId: 'echo_eave' },
          { speciesId: 'corrode_moss' },
          { speciesId: 'ember_candle' },
        ],
        content: CONTENT_PACK,
      });
      const baseParty = projectRunStateToViewModel(run, { content: CONTENT_PACK }).party;
      const previewBattle = createPreviewViewModelSource('battle').getSnapshot();
      const vm: UiViewModel = {
        ...previewBattle,
        phase: 'battle',
        party: baseParty,
        battle: {
          ...previewBattle.battle!,
          allies: baseParty,
          livingFoeCount: 2,
          activeSkills: [
            {
              id: 'echo_bell',
              skillIndex: 0,
              keyHint: 'J',
              name: '檐铃惊夜',
              rowTarget: 'back',
              costTag: null,
              castable: true,
              description: '金行越排技',
            },
            {
              id: 'echo_shatter',
              skillIndex: 1,
              keyHint: 'K',
              name: '余音震律',
              costTag: '能2',
              castable: false,
              blockedReason: '需蓄能 2 层',
              description: '土行群攻技',
            },
            {
              id: 'corrode_bite',
              skillIndex: 2,
              keyHint: 'L',
              name: '蚀牙重击',
              costTag: '蚀×2',
              castable: false,
              blockedReason: '需蚀印 2 层',
              description: '消耗蚀印重击',
            },
          ],
        },
      };

      hud.update(vm, { isPreview: false, battleHudAlpha: 1 });

      const skillBtns = activeDom.host.findAll(
        (el) => el.tagName === 'BUTTON' && el.dataset.skillSlot !== undefined,
      );
      expect(skillBtns).toHaveLength(3);

      // Slot 0: [J] 檐铃惊夜·后 (no trailing cost/element/blocked tags -> plain block ellipsis label preserved)
      expect(skillBtns[0]!.classList.contains('nc-battle-action-btn--structured')).toBe(false);
      expect(skillBtns[0]!.findByClass('nc-skill-blocked-mark')).toBeNull();
      expect(skillBtns[0]!.textContent).toBe('[J] 檐铃惊夜·后');

      // Slot 1: [K] 余音震律·能2·土 ✕ (cross-element + cost + blocked -> structured flex spans)
      expect(skillBtns[1]!.classList.contains('nc-battle-action-btn--structured')).toBe(true);
      expect(skillBtns[1]!.findByClass('nc-skill-key')?.textContent).toBe('[K] ');
      expect(skillBtns[1]!.findByClass('nc-skill-name')?.textContent).toBe('余音震律');
      expect(skillBtns[1]!.findByClass('nc-skill-cost')?.textContent).toBe('·能2');
      expect(skillBtns[1]!.findByClass('nc-skill-el-tag')?.textContent).toBe('·土');
      expect(skillBtns[1]!.findByClass('nc-skill-blocked-mark')?.textContent).toBe(' ✕');
      expect(skillBtns[1]!.textContent).toBe('[K] 余音震律·能2·土 ✕');

      // Slot 2: [L] 蚀牙重击·蚀×2 ✕ (non-cross-element blocked ALSO structured so 蚀×2 and ✕ have clean margin!)
      expect(skillBtns[2]!.classList.contains('nc-battle-action-btn--structured')).toBe(true);
      expect(skillBtns[2]!.findByClass('nc-skill-name')?.textContent).toBe('蚀牙重击');
      expect(skillBtns[2]!.findByClass('nc-skill-cost')?.textContent).toBe('·蚀×2');
      expect(skillBtns[2]!.findByClass('nc-skill-blocked-mark')?.textContent).toBe(' ✕');
      expect(skillBtns[2]!.textContent).toBe('[L] 蚀牙重击·蚀×2 ✕');

      // Steady identical frame -> 0 DOM mutations
      activeDom.counters.reset();
      hud.update(vm, { isPreview: false, battleHudAlpha: 1 });
      expect(activeDom.counters.total, activeDom.counters.ops.join(', ')).toBe(0);
    } finally {
      hud.destroy();
    }
  });

  it('styles .nc-skill-slot > .nc-battle-action-btn as inline-flex with ellipsized .nc-skill-name, flex-shrink: 0 tags, and spaced WCAG AA .nc-skill-blocked-mark', () => {
    const css = stripCssComments(readRepoFile('src/ui/styles.css'));

    const skillBtnFlex = extractStandaloneRuleBlock(
      css,
      '.nc-skill-slot > .nc-battle-action-btn--structured',
    );
    expect(
      skillBtnFlex.length,
      'Missing .nc-skill-slot > .nc-battle-action-btn--structured rule',
    ).toBeGreaterThan(0);
    expect(skillBtnFlex).toMatch(/display:\s*inline-flex/);
    expect(skillBtnFlex).toMatch(/align-items:\s*center/);
    expect(skillBtnFlex).toMatch(/gap:\s*2px/);

    const nameRule = extractStandaloneRuleBlock(css, '.nc-skill-name');
    expect(nameRule.length, 'Missing .nc-skill-name rule').toBeGreaterThan(0);
    expect(nameRule).toMatch(/min-width:\s*0/);
    expect(nameRule).toMatch(/overflow:\s*hidden/);
    expect(nameRule).toMatch(/text-overflow:\s*ellipsis/);

    // Protected non-shrinking segments
    expect(css).toMatch(/\.nc-skill-key[\s\S]*?flex-shrink:\s*0/);
    expect(css).toMatch(/\.nc-skill-cost[\s\S]*?flex-shrink:\s*0/);
    expect(css).toMatch(/\.nc-skill-el-tag\s*\{[^}]*flex-shrink:\s*0/);

    const blockedMarkRule = extractStandaloneRuleBlock(css, '.nc-skill-blocked-mark');
    expect(blockedMarkRule.length, 'Missing .nc-skill-blocked-mark rule').toBeGreaterThan(0);
    expect(blockedMarkRule).toMatch(/flex-shrink:\s*0/);
    const marginLeft = Number.parseFloat(/margin-left:\s*(\d+(?:\.\d+)?)px/.exec(blockedMarkRule)?.[1] ?? '0');
    expect(marginLeft).toBeGreaterThanOrEqual(2);

    // WCAG AA contrast check on disabled button dark surface
    const coral = resolveCssHexVar(css, '--nc-danger-coral');
    const panelBg = resolveCssHexVar(css, '--nc-bg-panel');
    const disabledBg = blendRgba([14, 20, 34], 0.9, panelBg);
    expectWcagAllModes(coral, disabledBg, 4.5, '.nc-skill-blocked-mark on disabled button');
  });
});

// =============================================================================
// 5. [P1] Finding #4 — Structured Downside Ledger list & dark thin scrollbars
// =============================================================================

describe('[R67-A #5][P1] Structured Downside Ledger list & unified dark nocturnal thin scrollbars', () => {
  it('renders structured .nc-downside-ledger-list rows while preserving hidden .nc-relic-pop-desc text and cleaning up on switch/destroy', () => {
    activeDom = installFakeDom(1280, 720);
    const hud = mountHud(activeDom.host as unknown as HTMLElement);
    try {
      const doubleEdgeRelics: readonly RelicView[] = [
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
      ];
      const baseVm = createPreviewViewModelSource('battle').getSnapshot();
      hud.update({ ...baseVm, relics: doubleEdgeRelics }, { isPreview: false });

      const badge = activeDom.host.findByClass('nc-relic-downside-badge')!;
      const popover = activeDom.host.findByClass('nc-relic-popover')!;
      const ledgerList = activeDom.host.findByClass('nc-downside-ledger-list');
      const downsideRow = activeDom.host.findByClass('nc-relic-pop-row--downside')!;
      const popDescs = activeDom.host.findAllByClass('nc-relic-pop-desc');

      expect(ledgerList, 'Missing .nc-downside-ledger-list element').not.toBeNull();
      expect(ledgerList!.tagName).toBe('UL');
      expect(ledgerList!.hidden).toBe(true);

      // Click downside badge -> structured list visible, popover tagged, legacy desc preserved
      badge.click();
      expect(popover.hidden).toBe(false);
      expect(popover.classList.contains('nc-relic-popover--downside-ledger')).toBe(true);
      expect(downsideRow.hidden).toBe(true);
      expect(ledgerList!.hidden).toBe(false);

      const items = ledgerList!.findAllByClass('nc-downside-ledger-item');
      expect(items).toHaveLength(2);
      expect(items[0]!.findByClass('nc-downside-ledger-name')?.textContent).toBe('「瘴炉印」');
      expect(items[0]!.findByClass('nc-downside-ledger-desc')?.textContent).toBe(
        '全队承受敌方伤害提高 9%',
      );
      expect(items[1]!.findByClass('nc-downside-ledger-name')?.textContent).toBe('「孤魂灯」');
      expect(items[1]!.findByClass('nc-downside-ledger-desc')?.textContent).toBe(
        '全队直接伤害降低 14%',
      );
      expect(popDescs[1]!.textContent).toBe(
        '「瘴炉印」全队承受敌方伤害提高 9%；「孤魂灯」全队直接伤害降低 14%',
      );

      // Clicking a relic slot restores normal upside/downside rows and hides ledger list
      const relicBtn = activeDom.host.findByClass('nc-relic-slot')!;
      relicBtn.click();
      expect(popover.hidden).toBe(false);
      expect(popover.classList.contains('nc-relic-popover--downside-ledger')).toBe(false);
      expect(downsideRow.hidden).toBe(false);
      expect(ledgerList!.hidden).toBe(true);

      // Re-open ledger then close/destroy -> cleans up children, hides list, strips class
      badge.click();
      expect(ledgerList!.children.length).toBe(2);
      badge.click();
      expect(popover.hidden).toBe(true);
      expect(ledgerList!.children.length).toBe(0);
      expect(ledgerList!.hidden).toBe(true);
      expect(popover.classList.contains('nc-relic-popover--downside-ledger')).toBe(false);

      badge.click();
      expect(ledgerList!.children.length).toBe(2);
      hud.destroy();
      expect(ledgerList!.children.length).toBe(0);
      expect(ledgerList!.hidden).toBe(true);
      expect(popover.classList.contains('nc-relic-popover--downside-ledger')).toBe(false);
    } finally {
      hud.destroy();
    }
  });

  it('styles structured downside ledger and unified dark nocturnal thin scrollbars across all 16 scrollable containers with zero pure #000/#FFF', () => {
    const css = stripCssComments(readRepoFile('src/ui/styles.css'));

    expect(extractStandaloneRuleBlock(css, '.nc-downside-ledger-list')).toMatch(/overflow-y:\s*auto/);
    expect(extractStandaloneRuleBlock(css, '.nc-downside-ledger-list[hidden]')).toMatch(/display:\s*none/);
    expect(extractStandaloneRuleBlock(css, '.nc-relic-popover.nc-relic-popover--downside-ledger')).toMatch(
      /overflow-y:\s*hidden/,
    );
    expect(extractStandaloneRuleBlock(css, '.nc-downside-ledger-item')).toMatch(/display:\s*flex/);
    expect(extractStandaloneRuleBlock(css, '.nc-downside-ledger-name')).toMatch(/flex-shrink:\s*0/);
    expect(extractStandaloneRuleBlock(css, '.nc-downside-ledger-desc')).toMatch(/min-width:\s*0/);

    const requiredScrollContainers = [
      '.nc-relic-popover',
      '.nc-downside-ledger-list',
      '.nc-skill-popover',
      '.nc-shrine-modal',
      '.nc-sanctuary-modal',
      '.nc-vault-card',
      '.nc-altar-card',
      '.nc-elite-trial-card',
      '.nc-settlement-card',
      '.nc-pact-replace-card',
      '.nc-codex-grid-pane',
      '.nc-codex-detail-pane',
      '.nc-basecamp-roster-grid',
      '.nc-basecamp-squad-col',
      '.nc-chronicle-card',
      '.nc-chronicle-ledger',
    ] as const;

    for (const sel of requiredScrollContainers) {
      const escaped = sel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      expect(
        css,
        `Missing ::-webkit-scrollbar rule for ${sel}`,
      ).toMatch(new RegExp(`${escaped}::-webkit-scrollbar\\b`));
      expect(
        css,
        `Missing ::-webkit-scrollbar-track rule for ${sel}`,
      ).toMatch(new RegExp(`${escaped}::-webkit-scrollbar-track\\b`));
      expect(
        css,
        `Missing ::-webkit-scrollbar-thumb rule for ${sel}`,
      ).toMatch(new RegExp(`${escaped}::-webkit-scrollbar-thumb\\b`));
      expect(
        css,
        `Missing ::-webkit-scrollbar-thumb:hover rule for ${sel}`,
      ).toMatch(new RegExp(`${escaped}::-webkit-scrollbar-thumb:hover\\b`));
    }

    // Standard scrollbar-width/color covered on dark palette (#0E1422 / #3A4A6B / var(--nc-border-strong))
    expect(css).toMatch(/\.nc-shrine-modal[\s\S]*?scrollbar-width:\s*thin/);
    expect(css).toMatch(/::-webkit-scrollbar-track[\s\S]*?background:\s*#0E1422/i);
    expect(css).toMatch(/::-webkit-scrollbar-thumb[\s\S]*?background:\s*#3A4A6B/i);
    expect(css).not.toMatch(/#(?:000|000000|fff|ffffff)\b/i);
  });
});

// =============================================================================
// 6. [P1] Finding #5 — 1280x720 Skill preview popover 152px cap & 3-line clamp
// =============================================================================

describe('[R67-A #6][P1] 1280x720 Skill preview popover 152px max-height & 3-line desc clamp', () => {
  it('relaxes .nc-binding-bar > .nc-skill-popover.nc-skill-popover--has-impact to 152px and 3-line desc clamp inside @media (max-height: 780px)', () => {
    const css = stripCssComments(readRepoFile('src/ui/styles.css'));
    const block780 = extractMediaBlock(css, /@media\s*\(\s*max-height:\s*780px\s*\)/);
    expect(block780.length).toBeGreaterThan(0);

    const relaxedImpact = extractStandaloneRuleBlock(
      block780,
      '.nc-binding-bar > .nc-skill-popover.nc-skill-popover--has-impact',
    );
    expect(
      relaxedImpact.length,
      'Missing .nc-binding-bar > .nc-skill-popover.nc-skill-popover--has-impact override in @media (max-height: 780px)',
    ).toBeGreaterThan(0);
    const relaxedMaxH = Number.parseInt(/max-height:\s*(\d+)px/.exec(relaxedImpact)?.[1] ?? '0', 10);
    expect(relaxedMaxH).toBeGreaterThanOrEqual(148);
    expect(relaxedMaxH).toBeLessThanOrEqual(156);

    // Must cascade AFTER baseline .nc-skill-popover.nc-skill-popover--has-impact
    const idxBaseline = block780.indexOf('.nc-skill-popover.nc-skill-popover--has-impact {');
    const idxRelaxed = block780.indexOf(
      '.nc-binding-bar > .nc-skill-popover.nc-skill-popover--has-impact {',
    );
    expect(idxRelaxed).toBeGreaterThan(idxBaseline);

    // 3-line description clamp for BOTH castable and blocked impact popovers
    expect(block780).toMatch(
      /\.nc-binding-bar\s*>\s*\.nc-skill-popover\.nc-skill-popover--has-impact\s+\.nc-skill-pop-desc[\s\S]*?-webkit-line-clamp:\s*3[\s\S]*?line-clamp:\s*3/,
    );
    expect(block780).toMatch(
      /\.nc-binding-bar\s*>\s*\.nc-skill-popover\.nc-skill-popover--has-impact\.nc-skill-popover--blocked\s+\.nc-skill-pop-desc[\s\S]*?-webkit-line-clamp:\s*3[\s\S]*?line-clamp:\s*3/,
    );

    // Worst-case blocked 2-line wrapped impact + 3-line desc fits comfortably inside 152px
    const worstCaseBlockedH = 2 + 8 + 6 + 17 + 14 + 34 + Math.ceil(3 * 12 * 1.18); // 124px <= 152px
    expect(worstCaseBlockedH).toBeLessThanOrEqual(relaxedMaxH);

    // <= 660px short desktop viewport restores tight caps on matching specificity selectors
    const last660Idx = css.lastIndexOf('@media (max-height: 660px)');
    expect(last660Idx).toBeGreaterThan(0);
    const block660 = extractMediaBlock(css.slice(last660Idx), /@media\s*\(\s*max-height:\s*660px\s*\)/);
    expect(block660).toMatch(
      /\.nc-binding-bar\[hidden\]\s*\+\s*\.nc-bottom-dock\s+\.nc-relic-popover\.nc-relic-popover--downside-ledger\s*\{[^}]*max-height:\s*196px/,
    );
    expect(block660).toMatch(
      /\.nc-binding-bar\s*>\s*\.nc-skill-popover\.nc-skill-popover--has-impact\s*\{[^}]*max-height:\s*112px/,
    );
    expect(block660).toMatch(/-webkit-line-clamp:\s*2[\s\S]*?line-clamp:\s*2/);
  });
});

// =============================================================================
// 7. [P1] Finding #6 — Hidden cursed affix badge colorblind ▼ glyph & hygiene
// =============================================================================

describe('[R67-A #7][P1] Hidden cursed affix badge colorblind ▼ glyph, WCAG AA contrast & hygiene', () => {
  it('sets data-cursed-glyph="▼" ONLY when hidden affixes contain polarity === cursed while preserving +N词 textContent', () => {
    activeDom = installFakeDom(1280, 720);
    const hud = mountHud(activeDom.host as unknown as HTMLElement);
    try {
      const base = createPreviewViewModelSource('battle').getSnapshot();
      const mkUnit = (idx: number, affixes: UnitView['affixes']): UnitView => ({
        ...base.party[idx]!,
        affixes,
      });
      const vm: UiViewModel = {
        ...base,
        party: [
          mkUnit(0, [
            { id: 'a1', name: '疾影', summary: '速度 +3', polarity: 'positive' },
            { id: 'a2', name: '薄契', summary: '结契率 -8%', polarity: 'cursed' },
          ]),
          mkUnit(1, [
            { id: 'b1', name: '沉铁', summary: '防御 +4，速度 -2', polarity: 'tradeoff' },
            { id: 'b2', name: '稳气', summary: '结契率 +5%', polarity: 'positive' },
            { id: 'b3', name: '裂锋', summary: '受击伤害 +10%', polarity: 'cursed' },
          ]),
          mkUnit(2, [
            { id: 'c1', name: '疾影', summary: '速度 +3', polarity: 'positive' },
            { id: 'c2', name: '沉铁', summary: '防御 +4，速度 -2', polarity: 'tradeoff' },
          ]),
        ],
      };

      hud.update(vm, { isPreview: false });
      const slots = activeDom.host.findAllByClass('nc-party-slot');
      expect(slots).toHaveLength(3);

      const more0 = slots[0]!.findByClass('nc-affix-chip--more')!;
      const more1 = slots[1]!.findByClass('nc-affix-chip--more')!;
      const more2 = slots[2]!.findByClass('nc-affix-chip--more')!;

      expect(more0.classList.contains('nc-affix-chip--more-cursed')).toBe(true);
      expect(more0.dataset.cursedGlyph).toBe('▼');
      expect(more0.textContent).toBe('+1词');

      expect(more1.classList.contains('nc-affix-chip--more-cursed')).toBe(true);
      expect(more1.dataset.cursedGlyph).toBe('▼');
      expect(more1.textContent).toBe('+2词');

      expect(more2.classList.contains('nc-affix-chip--more-cursed')).toBe(false);
      expect(more2.dataset.cursedGlyph).toBeUndefined();
      expect(more2.textContent).toBe('+1词');
    } finally {
      hud.destroy();
    }
  });

  it('styles .nc-affix-chip--more-cursed::before with attr(data-cursed-glyph), WCAG AA/CVD >= 4.5:1 contrast, >= 12px fonts, and zero forbidden terms', () => {
    const css = stripCssComments(readRepoFile('src/ui/styles.css'));

    const beforeRule = extractStandaloneRuleBlock(css, '.nc-affix-chip--more-cursed::before');
    expect(beforeRule.length, 'Missing .nc-affix-chip--more-cursed::before rule').toBeGreaterThan(0);
    expect(beforeRule).toMatch(/content:\s*attr\(\s*data-cursed-glyph\s*\)/);

    const coral = resolveCssHexVar(css, '--nc-danger-coral');
    const inkDeep = resolveCssHexVar(css, '--nc-ink-deep');
    expectWcagAllModes(coral, inkDeep, 4.5, '.nc-affix-chip--more-cursed ▼ glyph text');

    // Minimum font size >= 12px across entire stylesheet
    for (const m of css.matchAll(/font-size:\s*(\d+(?:\.\d+)?)px/gi)) {
      expect(Number.parseFloat(m[1] ?? '0')).toBeGreaterThanOrEqual(12);
    }

    // Zero forbidden originality terms across all touched files
    for (const rel of ['src/ui/liveAdapter.ts', 'src/ui/hud.ts', 'src/ui/styles.css']) {
      const content = readRepoFile(rel);
      expect(findForbiddenTerm(content), `Forbidden term in ${rel}`).toBeNull();
    }
  });
});
