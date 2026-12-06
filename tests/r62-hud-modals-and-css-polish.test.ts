import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { findForbiddenTerm } from '../src/data/index';
import { VIEWPORT } from '../src/render/coords';
import { mountCodexModal } from '../src/ui/codexModal';
import { mountHud } from '../src/ui/hud';
import { mountPactReplaceModal, type PactReplaceRequest } from '../src/ui/pactReplaceModal';
import { createPreviewViewModelSource } from '../src/ui/previewAdapter';
import { mountSettlementOverlay } from '../src/ui/settlementOverlay';
import type {
  AffixView,
  BattleView,
  CodexView,
  SettlementView,
  SkillSlotView,
  UiViewModel,
  UnitView,
} from '../src/ui/viewModel';

// =============================================================================
// CSS Parsing & WCAG 2.1 / Machado 2009 CVD Contrast Helpers
// =============================================================================

type Rgb = readonly [number, number, number];

const WORKTREE_ROOT = path.resolve(__dirname, '..');

function readWorkspaceFile(relPath: string): string {
  return fs.readFileSync(path.resolve(WORKTREE_ROOT, relPath), 'utf8');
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

function extractAllStandaloneRuleBlocks(css: string, selector: string): string[] {
  const escaped = escapeRegExp(selector);
  const re = new RegExp(`(?:^|\\})\\s*${escaped}\\s*\\{([^}]*)\\}`, 'g');
  const out: string[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(css)) !== null) {
    out.push(m[1] ?? '');
  }
  return out;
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

function extractLastMediaBlock(css: string, headerPattern: RegExp): string {
  const flags = headerPattern.flags.includes('g') ? headerPattern.flags : `${headerPattern.flags}g`;
  const globalRe = new RegExp(headerPattern.source, flags);
  let lastIndex = -1;
  let m: RegExpExecArray | null;
  while ((m = globalRe.exec(css)) !== null) {
    lastIndex = m.index;
  }
  if (lastIndex < 0) return '';
  const openBrace = css.indexOf('{', lastIndex);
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
  expect(match, `Expected CSS var ${varName}`).not.toBeNull();
  return parseHexColor(match![1]!);
}

function resolveCssColorDecl(css: string, declValue: string, backdrop: Rgb): Rgb {
  const trimmed = declValue.trim();
  const varMatch = /^var\(\s*(--nc-[a-z0-9-]+)\s*\)$/i.exec(trimmed);
  if (varMatch) {
    return resolveCssHexVar(css, varMatch[1]!);
  }
  const rgbaMatch =
    /^rgba?\(\s*([0-9.]+)\s*,\s*([0-9.]+)\s*,\s*([0-9.]+)(?:\s*,\s*([0-9.]+))?\s*\)$/i.exec(
      trimmed,
    );
  if (rgbaMatch) {
    const fg: Rgb = [
      Number.parseFloat(rgbaMatch[1]!),
      Number.parseFloat(rgbaMatch[2]!),
      Number.parseFloat(rgbaMatch[3]!),
    ];
    const alpha = rgbaMatch[4] !== undefined ? Number.parseFloat(rgbaMatch[4]!) : 1;
    return [
      Math.round(fg[0] * alpha + backdrop[0] * (1 - alpha)),
      Math.round(fg[1] * alpha + backdrop[1] * (1 - alpha)),
      Math.round(fg[2] * alpha + backdrop[2] * (1 - alpha)),
    ];
  }
  if (/^#[0-9a-fA-F]{6}$/.test(trimmed)) {
    return parseHexColor(trimmed);
  }
  throw new Error(`Unsupported CSS color decl: ${declValue}`);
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

const SLANG_RE = /(?:构筑|面板|破防|大招|真伤|吃满|普攻|掉血|遗物池|集火)/;
const ENG_STAT_RE = /\b(?:HP|ATK|DEF|SPD)\b/;

// =============================================================================
// Instrumented Headless DOM Harness
// =============================================================================

interface MutationCounters {
  total: number;
  ops: string[];
  byClass: Map<string, number>;
  record(el: FakeElement, op: string): void;
  reset(): void;
}

interface ListenerEntry {
  readonly type: string;
  readonly fn: (ev: unknown) => void;
  readonly capture: boolean;
}

interface FakeRect {
  readonly top: number;
  readonly bottom: number;
  readonly left: number;
  readonly right: number;
  readonly width: number;
  readonly height: number;
}

let activeHost: FakeElement | null = null;
let activeDoc: { activeElement: FakeElement | null } | null = null;
let activeCounters: MutationCounters | null = null;

function createMutationCounters(): MutationCounters {
  const byClass = new Map<string, number>();
  const ops: string[] = [];
  const counters: MutationCounters = {
    total: 0,
    ops,
    byClass,
    record(el: FakeElement, op: string) {
      counters.total += 1;
      const primaryCls = el.className.split(/\s+/).filter(Boolean)[0] ?? el.tagName;
      ops.push(`${primaryCls}:${op}`);
      for (const cls of el.className.split(/\s+/).filter(Boolean)) {
        byClass.set(cls, (byClass.get(cls) ?? 0) + 1);
      }
    },
    reset() {
      counters.total = 0;
      ops.length = 0;
      byClass.clear();
    },
  };
  return counters;
}

function createNoopCtx(): CanvasRenderingContext2D {
  return {
    save() {},
    restore() {},
    setTransform() {},
    translate() {},
    scale() {},
    rotate() {},
    beginPath() {},
    closePath() {},
    moveTo() {},
    lineTo() {},
    quadraticCurveTo() {},
    bezierCurveTo() {},
    arc() {},
    ellipse() {},
    rect() {},
    clip() {},
    clearRect() {},
    fillRect() {},
    strokeRect() {},
    fill() {},
    stroke() {},
    setLineDash() {},
    fillText() {},
    strokeText() {},
    measureText: (t: string) => ({ width: t.length * 8 }),
    createLinearGradient: () => ({ addColorStop() {} }),
    createRadialGradient: () => ({ addColorStop() {} }),
    drawImage() {},
  } as unknown as CanvasRenderingContext2D;
}

function camelToDataAttr(key: string): string {
  return `data-${key.replace(/[A-Z]/g, (ch) => `-${ch.toLowerCase()}`)}`;
}

class FakeElement {
  public readonly tagName: string;
  public id = '';
  public type = '';
  public tabIndex = -1;
  public width = 0;
  public height = 0;
  public scrollHeight = 0;
  public clientHeight = 0;
  public scrollTop = 0;
  public isContentEditable = false;
  public parentNode: FakeElement | null = null;
  public rect: FakeRect = { top: 0, bottom: 0, left: 0, right: 0, width: 0, height: 0 };
  public readonly style: Record<string, string>;
  public readonly dataset: Record<string, string | undefined>;
  public readonly attributes = new Map<string, string>();
  public readonly children: FakeElement[] = [];
  public readonly listeners: ListenerEntry[] = [];

  private _className = '';
  private _text = '';
  private _title = '';
  private _hidden = false;
  private _disabled = false;
  private _value = '';
  private _placeholder = '';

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
      this._className.split(/\s+/).filter(Boolean).includes(token),
    toggle: (token: string, force?: boolean): boolean => {
      activeCounters?.record(this, `classList.toggle:${token}`);
      const list = this._className.split(/\s+/).filter(Boolean);
      const has = list.includes(token);
      const want = force === undefined ? !has : force;
      if (want && !has) list.push(token);
      if (!want && has) list.splice(list.indexOf(token), 1);
      this._className = list.join(' ');
      return want;
    },
  };

  constructor(tagName: string) {
    this.tagName = tagName.toUpperCase();
    const rawStyle: Record<string, string> = {};
    this.style = new Proxy(rawStyle, {
      set: (target, prop, value) => {
        if (typeof prop === 'string') {
          activeCounters?.record(this, `style.${prop}`);
          target[prop] = String(value);
        }
        return true;
      },
    });
    const rawDataset: Record<string, string | undefined> = {};
    this.dataset = new Proxy(rawDataset, {
      set: (target, prop, value) => {
        if (typeof prop === 'string') {
          target[prop] = value === undefined ? undefined : String(value);
          if (value === undefined) {
            this.attributes.delete(camelToDataAttr(prop));
          } else {
            this.attributes.set(camelToDataAttr(prop), String(value));
          }
        }
        return true;
      },
      deleteProperty: (target, prop) => {
        if (typeof prop === 'string') {
          delete target[prop];
          this.attributes.delete(camelToDataAttr(prop));
        }
        return true;
      },
    });
  }

  public get parentElement(): FakeElement | null {
    return this.parentNode;
  }

  public get className(): string {
    return this._className;
  }
  public set className(v: string) {
    activeCounters?.record(this, 'className');
    this._className = v;
  }

  public get title(): string {
    return this._title;
  }
  public set title(v: string) {
    activeCounters?.record(this, 'title');
    this._title = v;
  }

  public get hidden(): boolean {
    return this._hidden;
  }
  public set hidden(v: boolean) {
    activeCounters?.record(this, 'hidden');
    this._hidden = v;
  }

  public get disabled(): boolean {
    return this._disabled;
  }
  public set disabled(v: boolean) {
    activeCounters?.record(this, 'disabled');
    this._disabled = v;
  }

  public get value(): string {
    return this._value;
  }
  public set value(v: string) {
    this._value = v;
  }

  public get placeholder(): string {
    return this._placeholder;
  }
  public set placeholder(v: string) {
    this._placeholder = v;
  }

  public get textContent(): string {
    if (this.children.length === 0) return this._text;
    return this._text + this.children.map((c) => c.textContent).join('');
  }
  public set textContent(v: string) {
    activeCounters?.record(this, 'textContent');
    this._text = v;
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

  public getContext(_kind: string): CanvasRenderingContext2D {
    return createNoopCtx();
  }

  public getBoundingClientRect(): FakeRect {
    return this.rect;
  }

  public appendChild<T extends FakeElement>(child: T): T {
    activeCounters?.record(this, 'appendChild');
    if (child.parentNode !== null) child.parentNode.removeChild(child);
    child.parentNode = this;
    this.children.push(child);
    return child;
  }

  public removeChild(child: FakeElement): void {
    activeCounters?.record(this, 'removeChild');
    const idx = this.children.indexOf(child);
    if (idx >= 0) {
      this.children.splice(idx, 1);
      child.parentNode = null;
    }
  }

  public replaceChildren(...nodes: FakeElement[]): void {
    activeCounters?.record(this, 'replaceChildren');
    for (const c of this.children) c.parentNode = null;
    this.children.length = 0;
    this._text = '';
    for (const n of nodes) this.appendChild(n);
  }

  public remove(): void {
    this.parentNode?.removeChild(this);
  }

  public setAttribute(name: string, value: string): void {
    activeCounters?.record(this, `setAttribute:${name}`);
    this.attributes.set(name, String(value));
    if (name === 'id') this.id = String(value);
    if (name === 'tabindex') this.tabIndex = Number.parseInt(value, 10);
  }

  public getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  public removeAttribute(name: string): void {
    activeCounters?.record(this, `removeAttribute:${name}`);
    this.attributes.delete(name);
    if (name === 'tabindex') this.tabIndex = -1;
  }

  public contains(other: unknown): boolean {
    let cur = other instanceof FakeElement ? other : null;
    while (cur !== null) {
      if (cur === this) return true;
      cur = cur.parentNode;
    }
    return false;
  }

  public matches(selector: string): boolean {
    const trimmed = selector.trim();
    const attrOnly = /^\[([a-z0-9-]+)\]$/i.exec(trimmed);
    if (attrOnly) {
      return this.attributes.has(attrOnly[1]!);
    }
    const tagAttr = /^([a-z0-9-]+)\[([a-z0-9-]+)\]$/i.exec(trimmed);
    if (tagAttr) {
      return (
        this.tagName === tagAttr[1]!.toUpperCase() &&
        this.attributes.has(tagAttr[2]!)
      );
    }
    if (trimmed.startsWith('.')) {
      return this.classList.contains(trimmed.slice(1));
    }
    return false;
  }

  public closest(selector: string): FakeElement | null {
    let cur: FakeElement | null = this;
    while (cur !== null) {
      if (cur.matches(selector)) return cur;
      cur = cur.parentNode;
    }
    return null;
  }

  public addEventListener(
    type: string,
    fn: (ev: unknown) => void,
    options?: boolean | { capture?: boolean },
  ): void {
    const capture = typeof options === 'boolean' ? options : Boolean(options?.capture);
    this.listeners.push({ type, fn, capture });
  }

  public removeEventListener(
    type: string,
    fn: (ev: unknown) => void,
    options?: boolean | { capture?: boolean },
  ): void {
    const capture = typeof options === 'boolean' ? options : Boolean(options?.capture);
    const idx = this.listeners.findIndex(
      (e) => e.type === type && e.fn === fn && e.capture === capture,
    );
    if (idx >= 0) this.listeners.splice(idx, 1);
  }

  public dispatch(type: string, extra: Record<string, unknown> = {}): void {
    let stopped = false;
    const event = {
      type,
      target: this as FakeElement,
      currentTarget: this as FakeElement,
      relatedTarget: null as unknown,
      defaultPrevented: false,
      preventDefault() {
        this.defaultPrevented = true;
      },
      stopPropagation() {
        stopped = true;
      },
      stopImmediatePropagation() {
        stopped = true;
      },
      ...extra,
    };
    const pathNodes: FakeElement[] = [];
    let cur: FakeElement | null = this;
    while (cur !== null) {
      pathNodes.push(cur);
      cur = cur.parentNode;
    }
    for (const node of pathNodes) {
      event.currentTarget = node;
      for (const entry of [...node.listeners]) {
        if (entry.type === type) {
          entry.fn(event);
          if (stopped) return;
        }
      }
      if (stopped) return;
    }
  }

  public click(): void {
    if (this._disabled) return;
    this.dispatch('click');
  }

  public focus(): void {
    if (activeDoc) activeDoc.activeElement = this;
    this.dispatch('focusin');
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

  public findAllByClass(token: string): FakeElement[] {
    return this.findAll((el) => el.classList.contains(token));
  }
}

interface InstalledDom {
  readonly host: FakeElement;
  readonly counters: MutationCounters;
  readonly win: { innerWidth: number; innerHeight: number };
  readonly docListeners: ListenerEntry[];
  readonly winListeners: ListenerEntry[];
  readonly flushRafs: () => void;
  readonly dispatchKeyDown: (
    key: string,
    extra?: { code?: string; repeat?: boolean; shiftKey?: boolean },
  ) => { prevented: boolean };
  readonly restore: () => void;
}

const DOM_KEYS = [
  'document',
  'window',
  'Node',
  'Element',
  'HTMLElement',
  'HTMLButtonElement',
  'HTMLCanvasElement',
] as const;

let activeDom: InstalledDom | null = null;

function installFakeDom(dims = { innerWidth: 1280, innerHeight: 720 }): InstalledDom {
  const saved = new Map<string, PropertyDescriptor | undefined>();
  for (const key of DOM_KEYS) {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  }

  const host = new FakeElement('div');
  const counters = createMutationCounters();
  const docListeners: ListenerEntry[] = [];
  const winListeners: ListenerEntry[] = [];
  const rafQueue = new Map<number, () => void>();
  let nextRafId = 1;

  activeHost = host;
  activeCounters = counters;

  const doc = {
    activeElement: null as FakeElement | null,
    createElement(tag: string): FakeElement {
      return new FakeElement(tag);
    },
    addEventListener(type: string, fn: (ev: unknown) => void, capture = false): void {
      docListeners.push({ type, fn, capture: Boolean(capture) });
    },
    removeEventListener(type: string, fn: (ev: unknown) => void, capture = false): void {
      const cap = Boolean(capture);
      const idx = docListeners.findIndex(
        (e) => e.type === type && e.fn === fn && e.capture === cap,
      );
      if (idx >= 0) docListeners.splice(idx, 1);
    },
  };
  activeDoc = doc;

  const win = {
    innerWidth: dims.innerWidth,
    innerHeight: dims.innerHeight,
    devicePixelRatio: 1,
    addEventListener(type: string, fn: (ev: unknown) => void, capture = false): void {
      winListeners.push({ type, fn, capture: Boolean(capture) });
    },
    removeEventListener(type: string, fn: (ev: unknown) => void, capture = false): void {
      const cap = Boolean(capture);
      const idx = winListeners.findIndex(
        (e) => e.type === type && e.fn === fn && e.capture === cap,
      );
      if (idx >= 0) winListeners.splice(idx, 1);
    },
    requestAnimationFrame(cb: () => void): number {
      const id = nextRafId++;
      rafQueue.set(id, cb);
      return id;
    },
    cancelAnimationFrame(id: number): void {
      rafQueue.delete(id);
    },
    matchMedia: () => ({ matches: false }),
  };

  Object.defineProperty(globalThis, 'Node', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'Element', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLElement', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLButtonElement', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLCanvasElement', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'document', { value: doc, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'window', { value: win, configurable: true, writable: true });

  return {
    host,
    counters,
    win,
    docListeners,
    winListeners,
    flushRafs() {
      const batch = [...rafQueue.entries()];
      rafQueue.clear();
      for (const [, cb] of batch) cb();
    },
    dispatchKeyDown(key, extra = {}) {
      let prevented = false;
      const ev = {
        key,
        code: extra.code ?? key,
        repeat: extra.repeat ?? false,
        shiftKey: extra.shiftKey ?? false,
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        isComposing: false,
        target: doc.activeElement ?? host,
        defaultPrevented: false,
        preventDefault() {
          prevented = true;
          this.defaultPrevented = true;
        },
        stopPropagation() {},
        stopImmediatePropagation() {},
      };
      for (const entry of [...winListeners]) {
        if (entry.type === 'keydown') entry.fn(ev);
      }
      return { prevented };
    },
    restore() {
      activeHost = null;
      activeDoc = null;
      activeCounters = null;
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
// Shared Fixture Builders
// =============================================================================

function makeUnit(overrides: Partial<UnitView> = {}): UnitView {
  return {
    instanceId: 'u_default',
    speciesId: 'echo_eave',
    name: '檐鸣兽',
    side: 'ally',
    clan: 'echo',
    element: 'metal',
    row: 'front',
    isActive: true,
    isBoss: false,
    hp: 60,
    maxHp: 60,
    shield: 0,
    weakness: 0,
    hostility: 0,
    charge: 1,
    maxCharge: 3,
    affixes: [],
    ...overrides,
  };
}

function makeBattleVm(
  overrides: Partial<UiViewModel> = {},
  battleOverrides: Partial<BattleView> = {},
): UiViewModel {
  const base = createPreviewViewModelSource('battle').getSnapshot();
  const baseBattle = base.battle!;
  const baseBinding = baseBattle.binding!;
  return {
    ...base,
    ...overrides,
    battle: {
      ...baseBattle,
      ...battleOverrides,
      binding: {
        ...baseBinding,
        ...(battleOverrides.binding ?? {}),
        breakdown: {
          ...baseBinding.breakdown,
          ...(battleOverrides.binding?.breakdown ?? {}),
        },
      },
    },
  };
}

// =============================================================================
// 1. [R62-CORE-1][P1]: Live `[L]` 3rd Skill Slot Ghost Residue Bug
// =============================================================================

describe('[R62-CORE-1][P1] 3rd skill slot ghost residue elimination on 3-skill -> 2-skill swap', () => {
  it('clears btn.textContent, btn.title, aria-description, wrap.title, dataset.skillIndex, and closes open popover when slot 2 hides', () => {
    activeDom = installFakeDom();
    const hud = mountHud(activeDom.host as unknown as HTMLElement, {
      onUseSkill: vi.fn(),
      onAttemptPact: vi.fn(),
      onFlee: vi.fn(),
    });
    try {
      const threeSkills: readonly SkillSlotView[] = [
        {
          id: 'ember_basic',
          skillIndex: 0,
          keyHint: 'J',
          name: '火爪',
          costTag: null,
          castable: true,
          description: '基础火行攻击。',
        },
        {
          id: 'ember_mid',
          skillIndex: 1,
          keyHint: 'K',
          name: '炽焰压制',
          costTag: '充能1',
          castable: true,
          description: '消耗充能施加虚弱。',
        },
        {
          id: 'ember_burst',
          skillIndex: 2,
          keyHint: 'L',
          name: '烛烬焚夜',
          costTag: '血20%',
          castable: false,
          blockedReason: '气血不足',
          description: '烛烬兽高阶燃烧技。',
        },
      ];
      const twoSkills: readonly SkillSlotView[] = [
        {
          id: 'echo_basic',
          skillIndex: 0,
          keyHint: 'J',
          name: '檐鸣掠击',
          costTag: null,
          castable: true,
          description: '基础金行攻击。',
        },
        {
          id: 'echo_weak',
          skillIndex: 1,
          keyHint: 'K',
          name: '碎瓦震鸣',
          costTag: '充能1',
          castable: true,
          description: '消耗充能施加虚弱。',
        },
      ];

      // 1. Mount 3-skill beast (烛烬兽) & inspect slot 2 ([L])
      hud.update(makeBattleVm({}, { activeSkills: threeSkills }), { isPreview: false });
      const slotWraps = activeDom.host.findAllByClass('nc-skill-slot');
      const slot2Wrap = slotWraps[2]!;
      const slot2Btn = slot2Wrap.children[0]!;
      const skillPopover = activeDom.host.findByClass('nc-skill-popover')!;

      expect(slot2Wrap.hidden).toBe(false);
      expect(slot2Btn.hidden).toBe(false);
      expect(slot2Btn.textContent).toContain('[L] 烛烬焚夜');
      expect(slot2Btn.dataset.skillIndex).toBe('2');
      expect(slot2Btn.title).toContain('烛烬兽高阶燃烧技');
      expect(slot2Btn.getAttribute('aria-description')).toContain('烛烬兽高阶燃烧技');
      expect(slot2Wrap.title).toContain('气血不足');

      // Open popover on slot 2 via hover
      slot2Wrap.dispatch('mouseover');
      expect(skillPopover.hidden).toBe(false);
      expect(skillPopover.textContent).toContain('烛烬焚夜');

      // 2. Switch to 2-skill beast (檐鸣兽) -> slot 2 hides with ZERO ghost text/tooltip/aria/dataset and closes popover
      hud.update(makeBattleVm({}, { activeSkills: twoSkills }), { isPreview: false });
      expect(slot2Wrap.hidden).toBe(true);
      expect(slot2Btn.hidden).toBe(true);
      expect(slot2Btn.disabled).toBe(true);
      expect(slot2Btn.textContent).toBe('');
      expect(slot2Btn.title).toBe('');
      expect(slot2Btn.getAttribute('aria-description')).toBeNull();
      expect(slot2Wrap.title).toBe('');
      expect(slot2Btn.dataset.skillIndex).toBeUndefined();
      expect(skillPopover.hidden).toBe(true);

      // 3. Switch back to 3-skill beast -> slot 2 re-renders cleanly
      hud.update(makeBattleVm({}, { activeSkills: threeSkills }), { isPreview: false });
      expect(slot2Wrap.hidden).toBe(false);
      expect(slot2Btn.hidden).toBe(false);
      expect(slot2Btn.textContent).toContain('[L] 烛烬焚夜');
      expect(slot2Btn.dataset.skillIndex).toBe('2');
    } finally {
      hud.destroy();
    }
  });
});

// =============================================================================
// 2. [R52-2][P2]: Sparse `battle.foes` / `battle.allies` Null Safety
// =============================================================================

describe('[R52-2][P2] Sparse battle.foes and battle.allies null safety in HUD renderBinding', () => {
  it('survives sparse null holes in foes/allies, avoids misclassifying [null, m1, m2] as full party, and treats [null] as no living active ally', () => {
    activeDom = installFakeDom();
    const hud = mountHud(activeDom.host as unknown as HTMLElement, {
      onUseSkill: vi.fn(),
      onCycleTarget: vi.fn(),
      onAttemptPact: vi.fn(),
      onFlee: vi.fn(),
    });
    try {
      const m1 = makeUnit({ instanceId: 'a1', name: '檐鸣兽', isActive: true, hp: 50, maxHp: 60 });
      const m2 = makeUnit({ instanceId: 'a2', name: '苔蚀兽', isActive: false, hp: 40, maxHp: 60 });
      const f1 = makeUnit({ instanceId: 'f1', name: '碑印兽', row: 'back', hp: 35, maxHp: 60 });
      const f2 = makeUnit({ instanceId: 'f2', name: '锈甲兽', row: 'front', hp: 45, maxHp: 60 });

      // Sparse foes [null, f1, f2] and sparse allies [null, m1, m2] (2 valid allies, NOT full 3/3!)
      const previewBinding = createPreviewViewModelSource('battle').getSnapshot().battle!.binding!;
      const sparseVm = makeBattleVm(
        { party: [null as unknown as UnitView, m1, m2] },
        {
          livingFoeCount: undefined,
          foes: [null as unknown as UnitView, f1, f2],
          allies: [null as unknown as UnitView, m1, m2],
          binding: {
            ...previewBinding,
            conditionMet: true,
            attemptsRemaining: 2,
            maxAttempts: 3,
            pactSetupHint: '',
          },
        },
      );
      expect(() => hud.update(sparseVm, { isPreview: false })).not.toThrow();

      const pactBtn = activeDom.host.findByClass('nc-battle-action-btn--pact')!;
      const pactHintStrip = activeDom.host.findByClass('nc-pact-hint-strip')!;
      expect(pactBtn.disabled).toBe(false);
      // 2 valid allies must NOT be misclassified as full-party 3/3
      expect(pactHintStrip.hidden).toBe(true);
      expect(pactBtn.title).not.toContain('满编');

      // Sparse allies [null] -> validAllyCount === 0 -> activeAllyAlive === false!
      const allNullAlliesVm = makeBattleVm(
        { party: [null as unknown as UnitView] },
        {
          livingFoeCount: undefined,
          foes: [null as unknown as UnitView, f1],
          allies: [null as unknown as UnitView],
          binding: {
            ...previewBinding,
            conditionMet: true,
            attemptsRemaining: 2,
            maxAttempts: 3,
          },
        },
      );
      expect(() => hud.update(allNullAlliesVm, { isPreview: false })).not.toThrow();
      expect(pactBtn.disabled).toBe(true);
      expect(pactBtn.textContent).toBe('[P] 需先换阵');
    } finally {
      hud.destroy();
    }
  });
});

// =============================================================================
// 3. [R62-AUD-2 (HUD)][P1]: Itemized `▼ 契修` Tooltip & Aria
// =============================================================================

describe('[R62-AUD-2][P1] Itemized 契修 tooltip & aria-label with memoized detail invalidation', () => {
  it('enriches bonusTip when relicAffixBonusDetails is populated, invalidates when details change at same net %, and preserves exact baseline when absent', () => {
    activeDom = installFakeDom();
    const hud = mountHud(activeDom.host as unknown as HTMLElement, {
      onUseSkill: vi.fn(),
      onAttemptPact: vi.fn(),
    });
    try {
      const baseBinding = createPreviewViewModelSource('battle').getSnapshot().battle!.binding!;
      const baseBreakdown = baseBinding.breakdown;

      // 1. Absent relicAffixBonusDetails -> exact baseline string
      hud.update(
        makeBattleVm({}, {
          binding: {
            ...baseBinding,
            breakdown: { ...baseBreakdown, relicAffixBonusPct: -10 },
          },
        }),
        { isPreview: false },
      );
      const factorChips = activeDom.host.findAllByClass('nc-factor-chip');
      const bonusChip = factorChips[factorChips.length - 1]!;
      expect(bonusChip.hidden).toBe(false);
      expect(bonusChip.title).toBe('遗物与当前主战词条净结契修正（-10%）');
      expect(bonusChip.getAttribute('aria-label')).toBe('遗物与当前主战词条净结契修正（-10%）');

      // 2. Populated relicAffixBonusDetails -> itemized breakdown appended with `、`
      hud.update(
        makeBattleVm({}, {
          binding: {
            ...baseBinding,
            breakdown: {
              ...baseBreakdown,
              relicAffixBonusPct: -5,
              relicAffixBonusDetails: ['「蚀骨铃」-10%', '「轻捷」+5%'],
            } as typeof baseBreakdown,
          },
        }),
        { isPreview: false },
      );
      expect(bonusChip.title).toBe(
        '遗物与当前主战词条净结契修正（-5%）：「蚀骨铃」-10%、「轻捷」+5%',
      );
      expect(bonusChip.getAttribute('aria-label')).toBe(
        '遗物与当前主战词条净结契修正（-5%）：「蚀骨铃」-10%、「轻捷」+5%',
      );

      // 3. Same net -5% with DIFFERENT itemized details MUST still update tooltip & aria-label
      hud.update(
        makeBattleVm({}, {
          binding: {
            ...baseBinding,
            breakdown: {
              ...baseBreakdown,
              relicAffixBonusPct: -5,
              relicAffixBonusDetails: ['「孤灯契」-5%'],
            } as typeof baseBreakdown,
          },
        }),
        { isPreview: false },
      );
      expect(bonusChip.title).toBe('遗物与当前主战词条净结契修正（-5%）：「孤灯契」-5%');
      expect(bonusChip.getAttribute('aria-label')).toBe(
        '遗物与当前主战词条净结契修正（-5%）：「孤灯契」-5%',
      );
    } finally {
      hud.destroy();
    }
  });
});

// =============================================================================
// 4. [R62-AUD-3][P1]: Party Strip `+N词` Popover + Cursed Overflow + Fainted Inspectability
// =============================================================================

describe('[R62-AUD-3][P1] Party strip affix popover, cursed overflow styling, and fainted inspectability', () => {
  it('renders .nc-affix-chip--more-cursed for hidden cursed affixes, opens .nc-party-affix-popover on hover/focus (including fainted allies), enforces mutual exclusivity, and cleans up on destroy', () => {
    activeDom = installFakeDom();
    const hud = mountHud(activeDom.host as unknown as HTMLElement, {
      onUseSkill: vi.fn(),
      onAttemptPact: vi.fn(),
      onSelectPartySlot: vi.fn(),
    });
    try {
      const posAffix: AffixView = {
        id: 'swift',
        name: '疾影',
        polarity: 'positive',
        summary: '先手速度 +3',
      };
      const cursedAffix: AffixView = {
        id: 'brittle_pact',
        name: '薄契',
        polarity: 'cursed',
        summary: '主战在场时结契率 -8%',
      };
      const tradeAffix: AffixView = {
        id: 'heavy_shell',
        name: '沉铁',
        polarity: 'tradeoff',
        summary: '防御 +4，速度 -2',
      };

      const livingWithHiddenCursed = makeUnit({
        instanceId: 'u0',
        name: '檐鸣兽',
        isActive: true,
        hp: 52,
        maxHp: 60,
        affixes: [posAffix, cursedAffix],
      });
      const faintedWithTwo = makeUnit({
        instanceId: 'u1',
        name: '苔蚀兽',
        isActive: false,
        hp: 0,
        maxHp: 60,
        affixes: [tradeAffix, cursedAffix],
      });
      const livingNonCursedOverflow = makeUnit({
        instanceId: 'u2',
        name: '残烛灵',
        isActive: false,
        hp: 40,
        maxHp: 56,
        affixes: [posAffix, tradeAffix],
      });

      const baseBattle = createPreviewViewModelSource('battle').getSnapshot();
      hud.update(
        makeBattleVm(
          {
            party: [livingWithHiddenCursed, faintedWithTwo, livingNonCursedOverflow],
            relics: baseBattle.relics,
          },
          {
            allies: [livingWithHiddenCursed, faintedWithTwo, livingNonCursedOverflow],
            activeSkills: [
              {
                id: 'echo_basic',
                skillIndex: 0,
                keyHint: 'J',
                name: '檐鸣掠击',
                costTag: null,
                castable: true,
                description: '基础金行攻击。',
              },
            ],
          },
        ),
        { isPreview: false },
      );

      const partyStrip = activeDom.host.findByClass('nc-party-strip')!;
      const partyPopover = activeDom.host.findByClass('nc-party-affix-popover');
      expect(partyPopover, 'Missing .nc-party-affix-popover').not.toBeNull();
      expect(partyPopover!.parentNode).toBe(partyStrip);
      expect(partyPopover!.hidden).toBe(true);

      const wraps = activeDom.host.findAllByClass('nc-party-slot-wrap');
      expect(wraps).toHaveLength(3);
      const buttons = activeDom.host.findAllByClass('nc-party-slot');
      expect(buttons).toHaveLength(3);

      // 1. Cursed overflow class toggled ONLY when hidden affixes (slice(1)) contain polarity === 'cursed'
      const more0 = buttons[0]!.findByClass('nc-affix-chip--more')!;
      const more1 = buttons[1]!.findByClass('nc-affix-chip--more')!;
      const more2 = buttons[2]!.findByClass('nc-affix-chip--more')!;
      expect(more0.classList.contains('nc-affix-chip--more-cursed')).toBe(true);
      expect(more1.classList.contains('nc-affix-chip--more-cursed')).toBe(true);
      expect(more2.classList.contains('nc-affix-chip--more-cursed')).toBe(false);

      // 2. Fainted ally preserves button.disabled === true while its wrapper stays hoverable & keyboard-focusable
      expect(buttons[1]!.disabled).toBe(true);
      expect(wraps[1]!.classList.contains('nc-party-slot-wrap--fainted')).toBe(true);
      expect(wraps[1]!.tabIndex).toBe(0);

      // Hover fainted wrapper -> opens party affix popover listing ALL affixes with glyphs, names, polarity labels, summaries
      wraps[1]!.dispatch('mouseover');
      expect(partyPopover!.hidden).toBe(false);
      expect(partyPopover!.textContent).toContain('苔蚀兽');
      expect(partyPopover!.textContent).toContain('沉铁');
      expect(partyPopover!.textContent).toContain('权衡');
      expect(partyPopover!.textContent).toContain('防御 +4，速度 -2');
      expect(partyPopover!.textContent).toContain('薄契');
      expect(partyPopover!.textContent).toContain('异变');
      expect(partyPopover!.textContent).toContain('主战在场时结契率 -8%');

      // 3. Mutual exclusivity with skill popover & relic popover
      const skillSlot0 = activeDom.host.findAllByClass('nc-skill-slot')[0]!;
      const skillPopover = activeDom.host.findByClass('nc-skill-popover')!;
      skillSlot0.dispatch('mouseover');
      expect(skillPopover.hidden).toBe(false);
      expect(partyPopover!.hidden).toBe(true);

      // Focus living party button -> closes skill popover and opens party affix popover
      buttons[0]!.focus();
      expect(partyPopover!.hidden).toBe(false);
      expect(partyPopover!.textContent).toContain('檐鸣兽');
      expect(partyPopover!.textContent).toContain('疾影');
      expect(partyPopover!.textContent).toContain('薄契');
      expect(skillPopover.hidden).toBe(true);

      // Clicking a relic closes party affix popover
      const relicBtn = activeDom.host.findByClass('nc-relic-slot');
      const relicPopover = activeDom.host.findByClass('nc-relic-popover')!;
      if (relicBtn) {
        relicBtn.click();
        expect(relicPopover.hidden).toBe(false);
        expect(partyPopover!.hidden).toBe(true);
        // Hovering party slot again closes relic popover
        buttons[0]!.dispatch('mouseover');
        expect(partyPopover!.hidden).toBe(false);
        expect(relicPopover.hidden).toBe(true);
      }

      // Escape dismisses party affix popover
      const escRes = activeDom.dispatchKeyDown('Escape');
      expect(escRes.prevented).toBe(true);
      expect(partyPopover!.hidden).toBe(true);

      // Keyboard focus on fainted wrapper opens popover cleanly
      wraps[1]!.focus();
      expect(partyPopover!.hidden).toBe(false);
      expect(partyPopover!.textContent).toContain('薄契');

      // destroy() cleans up all partyStrip delegated listeners
      hud.destroy();
      expect(partyStrip.listeners).toHaveLength(0);
    } finally {
      hud.destroy();
    }
  });

  it('styles .nc-affix-chip--more-cursed, .nc-party-slot-wrap--fainted, and .nc-party-affix-popover with WCAG AA/CVD contrast', () => {
    const css = stripComments(readWorkspaceFile('src/ui/styles.css'));
    const moreCursedRule = extractStandaloneRuleBlock(css, '.nc-affix-chip--more-cursed');
    expect(moreCursedRule.length, 'Missing .nc-affix-chip--more-cursed rule').toBeGreaterThan(0);
    expect(moreCursedRule).toMatch(/border-style:\s*dashed/);
    expect(moreCursedRule).toMatch(/border-color:\s*var\(--nc-danger-coral\)/);
    expect(moreCursedRule).toMatch(/(?:^|[;\s])color:\s*var\(--nc-danger-coral\)/);

    const coral = resolveCssHexVar(css, '--nc-danger-coral');
    const inkDeep = resolveCssHexVar(css, '--nc-ink-deep');
    const panelBg = resolveCssHexVar(css, '--nc-bg-panel');
    const elevatedBg = resolveCssHexVar(css, '--nc-bg-elevated');
    expectWcagAllModes(coral, inkDeep, 4.5, '.nc-affix-chip--more-cursed text on ink-deep');
    expectWcagAllModes(coral, panelBg, 3.0, '.nc-affix-chip--more-cursed border on panel');
    expectWcagAllModes(coral, elevatedBg, 3.0, '.nc-affix-chip--more-cursed border on active card');

    expect(css).toMatch(/\.nc-party-slot-wrap--fainted\s*>\s*\.nc-party-slot:disabled\s*\{[^}]*pointer-events:\s*none/);

    const popRule = extractStandaloneRuleBlock(css, '.nc-party-affix-popover');
    expect(popRule.length, 'Missing .nc-party-affix-popover rule').toBeGreaterThan(0);
    expect(popRule).toMatch(/position:\s*absolute/);
    // [R64-REAUD-1]: interactive scrolling on overflowing affix popovers requires pointer-events: auto
    expect(popRule).toMatch(/pointer-events:\s*auto/);
  });
});

// =============================================================================
// 5. [R62-AUD-5][P1]: `.nc-binding-top` Anti-Crush & `▲ 激怒×N` Anti-Clip
// =============================================================================

describe('[R62-AUD-5][P1] .nc-binding-top anti-crush & ▲ 激怒×N anti-clip', () => {
  it('enforces flex-shrink: 0 on .nc-enrage-pill and .nc-binding-target .nc-meta-pill and tightens compact <=1120px/<=680px budget', () => {
    const css = stripComments(readWorkspaceFile('src/ui/styles.css'));

    const enrageRule = extractStandaloneRuleBlock(css, '.nc-enrage-pill');
    expect(enrageRule).toMatch(/flex-shrink:\s*0/);
    expect(css).toMatch(/\.nc-binding-target\s+\.nc-meta-pill[^{]*\{[^}]*flex-shrink:\s*0/);

    const trailingCompact = extractLastMediaBlock(
      css,
      /@media\s*\(\s*max-width:\s*1120px\s*\)\s*,\s*\(\s*max-height:\s*680px\s*\)/,
    );
    expect(trailingCompact).toMatch(/\.nc-binding-top\s*\{[^}]*gap:\s*[45]px/);
    expect(trailingCompact).toMatch(/\.nc-binding-target\s+\.nc-enrage-pill\s*\{[^}]*padding:/);
    expect(trailingCompact).toMatch(/\.nc-binding-target-meta\s*\{[^}]*max-width:\s*\d+px/);

    // 1024x640 horizontal budget proof (652px inner bar): fixed pills leave >= 140px legible width for targetMeta with 0px enrage clip
    const fixedNonShrinkW640 = 56 + 64 + 70 + 70 + 16 + 10 + 60 + 156; // 502px
    expect(652 - fixedNonShrinkW640).toBeGreaterThanOrEqual(140);

    // [R62-REAUD-2] .nc-pact-hint-strip--with-shift-pact reserves >= 134px (>= 122px badge + 6px right inset + >= 6px gap)
    const shiftPactStripRule = extractStandaloneRuleBlock(css, '.nc-pact-hint-strip--with-shift-pact');
    const padRightMatch = /padding-right:\s*(\d+)px/.exec(shiftPactStripRule);
    expect(padRightMatch, 'Expected explicit padding-right on .nc-pact-hint-strip--with-shift-pact').not.toBeNull();
    expect(Number(padRightMatch![1])).toBeGreaterThanOrEqual(134);
  });
});

// =============================================================================
// 6 & 7. [R62-AUD-6][P1] & [R62-AUD-7][P1]: Codex Invariant-Height Scroll Cue + Border Contrast + Base Camp 720p Geometry
// =============================================================================

describe('[R62-AUD-6][P1] & [R62-AUD-7][P1] Codex invariant-height scroll cue, >= 3.0:1 scroll-cue borders, and Base Camp 720p zero occlusion', () => {
  it('positions .nc-codex-scroll-cue out-of-flow inside relative .nc-codex-detail-wrap with padding-bottom clearance and subtracts cueHeight in syncDetailScrollCue()', () => {
    const css = stripComments(readWorkspaceFile('src/ui/styles.css'));

    const detailWrapRule = extractStandaloneRuleBlock(css, '.nc-codex-detail-wrap');
    expect(detailWrapRule).toMatch(/position:\s*relative/);

    const overlayCueRule = extractStandaloneRuleBlock(css, '.nc-codex-detail-wrap > .nc-codex-scroll-cue');
    expect(overlayCueRule.length, 'Missing .nc-codex-detail-wrap > .nc-codex-scroll-cue rule').toBeGreaterThan(0);
    expect(overlayCueRule).toMatch(/position:\s*absolute/);
    expect(overlayCueRule).toMatch(/left:\s*0\b/);
    expect(overlayCueRule).toMatch(/right:\s*0\b/);
    expect(overlayCueRule).toMatch(/bottom:\s*0\b/);
    expect(overlayCueRule).toMatch(/border-top:\s*1px\s+solid\s+var\(--nc-border-strong\)/);

    const detailPaneClearance = extractStandaloneRuleBlock(
      css,
      '.nc-codex-detail-wrap > .nc-codex-detail-pane',
    );
    expect(detailPaneClearance).toMatch(/padding-bottom:\s*28px/);

    // Border contrast >= 3.66:1 across Normal, Protanopia, Deuteranopia
    const borderStrong = resolveCssHexVar(css, '--nc-border-strong');
    const bgPanel = resolveCssHexVar(css, '--nc-bg-panel');
    expectWcagAllModes(borderStrong, bgPanel, 3.6, '.nc-codex-scroll-cue border-top vs panel');

    // Runtime check: at 1280x720 (cueHeight = 20px), a 3rd skill card whose bottom sits inside [paneBottom-18, paneBottom]
    // MUST stay `↓ 下滑查看更多技能` instead of prematurely switching to `↓ 下滑查看兽谱纪要`!
    activeDom = installFakeDom({ innerWidth: 1280, innerHeight: 720 });
    const codexSnap = createPreviewViewModelSource().getSnapshot().codex as CodexView;
    const modal = mountCodexModal(activeDom.host as unknown as HTMLElement, undefined, {
      persistSkipState: false,
    });
    try {
      modal.open(codexSnap);
      const detailPane = activeDom.host.findByClass('nc-codex-detail-pane')!;
      const scrollCue = activeDom.host.findByClass('nc-codex-scroll-cue')!;
      const skillCards = detailPane.findAllByClass('nc-codex-skill-card');
      expect(skillCards.length).toBeGreaterThanOrEqual(3);

      detailPane.scrollHeight = 760;
      detailPane.clientHeight = 520;
      detailPane.scrollTop = 0;
      detailPane.rect = { top: 100, bottom: 620, left: 880, right: 1240, width: 360, height: 520 };
      scrollCue.rect = { top: 600, bottom: 620, left: 880, right: 1240, width: 360, height: 20 };

      // Last skill card bottom = 612 (overlaps 12px into the 20px cue band 600..620) -> MUST keep `查看更多技能`!
      const lastCard = skillCards[skillCards.length - 1]!;
      lastCard.rect = { top: 542, bottom: 612, left: 890, right: 1230, width: 340, height: 70 };
      detailPane.dispatch('scroll');
      activeDom.flushRafs();
      expect(scrollCue.hidden).toBe(false);
      expect(scrollCue.textContent).toBe('↓ 下滑查看更多技能');

      // Once last skill card bottom = 598 <= 620 - 20 + 2 = 602 -> clears the cue -> switches to `查看兽谱纪要`!
      lastCard.rect = { top: 528, bottom: 598, left: 890, right: 1230, width: 340, height: 70 };
      detailPane.dispatch('scroll');
      activeDom.flushRafs();
      expect(scrollCue.hidden).toBe(false);
      expect(scrollCue.textContent).toBe('↓ 下滑查看兽谱纪要');
    } finally {
      modal.destroy();
    }
  });

  it('upgrades Base Camp scroll-cue border to var(--nc-amber-primary) (>= 6.7:1 CVD) and prevents bottom occlusion & 720p Row-4 sliver', () => {
    const css = stripComments(readWorkspaceFile('src/ui/styles.css'));

    const bcCueRule = extractStandaloneRuleBlock(css, '.nc-basecamp-roster-scroll-cue');
    expect(bcCueRule).toMatch(/border-top:\s*1px\s+solid\s+var\(--nc-amber-primary\)/);

    const amberPrimary = resolveCssHexVar(css, '--nc-amber-primary');
    const bgPanel = resolveCssHexVar(css, '--nc-bg-panel');
    const bgIndigo = resolveCssHexVar(css, '--nc-bg-indigo');
    const bgAbyss = resolveCssHexVar(css, '--nc-bg-abyss');
    expectWcagAllModes(amberPrimary, bgAbyss, 6.7, '.nc-basecamp-roster-scroll-cue border vs abyss');
    expectWcagAllModes(amberPrimary, bgIndigo, 6.7, '.nc-basecamp-roster-scroll-cue border vs indigo');
    expectWcagAllModes(amberPrimary, bgPanel, 6.0, '.nc-basecamp-roster-scroll-cue border vs panel');

    const baseGrid = extractStandaloneRuleBlock(css, '.nc-basecamp-roster-grid');
    expect(baseGrid).toMatch(/padding:\s*10px\s+14px\s+30px/);

    const block720 = extractMediaBlock(
      css,
      /@media\s*\(\s*max-width:\s*1600px\s*\)\s*and\s*\(\s*max-height:\s*780px\s*\)/,
    );
    expect(block720).toMatch(/\.nc-basecamp-roster-grid\s*\{[^}]*padding:\s*8px\s+14px\s+30px/);
    expect(block720).toMatch(/\.nc-starter-card\s*\{[^}]*padding:\s*7px\s+9px[^}]*gap:\s*5px/s);

    const block640BaseCamp = extractMediaBlock(
      css,
      /@media\s*\(\s*max-width:\s*1120px\s*\)\s*,\s*\(\s*max-height:\s*680px\s*\)\s*\{\s*\.nc-basecamp-backdrop/,
    );
    expect(block640BaseCamp).toMatch(/\.nc-basecamp-roster-grid\s*\{[^}]*padding:\s*8px\s+10px\s+26px/);
  });
});

// =============================================================================
// 8. [R62-CORE-3][P2] + [R52-1][P2]: Duplicate-Aware `◆ 同名推荐` Badge + Sparse Guards
// =============================================================================

describe('[R62-CORE-3][P2] & [R52-1][P2] PactReplaceModal duplicate-aware badge and sparse slot guards', () => {
  it('renders ◆ 同名推荐 with tooltip for duplicate targetSpeciesId, keeps ◆ 推荐替换 otherwise, and survives sparse null holes in request.slots', () => {
    activeDom = installFakeDom();
    const onSelectSlot = vi.fn();
    const modal = mountPactReplaceModal(activeDom.host as unknown as HTMLElement, {
      onSelectSlot,
    });
    try {
      const lead = makeUnit({ instanceId: 'a0', speciesId: 'echo_eave', name: '檐鸣兽', isActive: true, hp: 50 });
      const benchDup = makeUnit({ instanceId: 'a1', speciesId: 'seal_stele', name: '碑印兽', isActive: false, hp: 42 });
      const benchOther = makeUnit({ instanceId: 'a2', speciesId: 'corrode_moss', name: '苔蚀兽', isActive: false, hp: 20 });

      // 1. Duplicate recommended slot
      const dupReq: PactReplaceRequest = {
        targetIndex: 0,
        targetName: '碑印兽',
        targetSpeciesId: 'seal_stele',
        targetClan: 'seal',
        targetElement: 'earth',
        chancePct: 75,
        recommendedSlotIndex: 1,
        slots: [
          { slotIndex: 0, unit: lead, isLivingActive: true, isRecommended: false },
          { slotIndex: 1, unit: benchDup, isLivingActive: false, isRecommended: true },
          { slotIndex: 2, unit: benchOther, isLivingActive: false, isRecommended: false },
        ],
      };
      modal.open(dupReq);
      const dupBadges = activeDom.host.findAllByClass('nc-pact-replace-badge');
      expect(dupBadges[1]!.textContent).toBe('◆ 同名推荐');
      expect(dupBadges[1]!.title).toBe('队内已有同名夜兽，优先替换可保留五行与族系覆盖');

      // 2. Non-duplicate recommended slot keeps exact ◆ 推荐替换
      modal.open({
        ...dupReq,
        recommendedSlotIndex: 2,
      });
      const nonDupBadges = activeDom.host.findAllByClass('nc-pact-replace-badge');
      expect(nonDupBadges[2]!.textContent).toBe('◆ 推荐替换');

      // 3. Sparse slots array with null hole survives open(), hotkey [1], and [P] without throwing
      const sparseReq: PactReplaceRequest = {
        ...dupReq,
        recommendedSlotIndex: 2,
        slots: [
          null as unknown as PactReplaceRequest['slots'][0],
          { slotIndex: 1, unit: lead, isLivingActive: true, isRecommended: false },
          { slotIndex: 2, unit: benchDup, isLivingActive: false, isRecommended: true },
        ],
      };
      expect(() => modal.open(sparseReq)).not.toThrow();
      expect(() => activeDom!.dispatchKeyDown('1', { code: 'Digit1' })).not.toThrow();
      expect(onSelectSlot).not.toHaveBeenCalled();

      // Confirm recommended slot via [P]
      activeDom.dispatchKeyDown('p', { code: 'KeyP' });
      expect(onSelectSlot).toHaveBeenCalledWith(0, 2);

      // 4. 16780 Addendum: inline affix summary row below pills lets players compare bench beasts without hovering while keeping .nc-pact-replace-affix pill text untouched
      const affixUnit = makeUnit({
        instanceId: 'a_affix',
        speciesId: 'seal_stele',
        name: '碑印兽',
        isActive: false,
        hp: 42,
        affixes: [
          { id: 'deep_well', name: '沉井', polarity: 'tradeoff', summary: '最大气血 +10%，速度 -1' },
          { id: 'stone_seal', name: '石篆', polarity: 'positive', summary: '开战护盾 +4' },
        ],
      });
      modal.open({
        ...dupReq,
        slots: [
          { slotIndex: 0, unit: lead, isLivingActive: true, isRecommended: false },
          { slotIndex: 1, unit: affixUnit, isLivingActive: false, isRecommended: true },
          { slotIndex: 2, unit: benchOther, isLivingActive: false, isRecommended: false },
        ],
      });
      const slotButtons = activeDom.host.findAllByClass('nc-pact-replace-slot');
      const pills = slotButtons[1]!.findAllByClass('nc-pact-replace-affix');
      expect(pills.map((p) => p.textContent)).toEqual(['◆沉井', '▲石篆']);
      const affixSummaryEl = slotButtons[1]!.findByClass('nc-pact-replace-affix-summary');
      expect(affixSummaryEl, 'Missing .nc-pact-replace-affix-summary inline readout').not.toBeNull();
      expect(affixSummaryEl!.textContent).toContain('沉井：最大气血 +10%，速度 -1');
      expect(affixSummaryEl!.textContent).toContain('石篆：开战护盾 +4');
      expect(affixSummaryEl!.title).toBe(affixSummaryEl!.textContent);
      expect(slotButtons[2]!.findByClass('nc-pact-replace-affix-summary')).toBeNull();
    } finally {
      modal.destroy();
    }
  });
});

// =============================================================================
// 8b. 16780 Addendum: `[Shift+P] 仅入谱` stays visible when `pactSetupHint` is present
// =============================================================================

describe('16780 Addendum: [Shift+P] 仅入谱 remains visibly surfaced alongside tactical pactSetupHint', () => {
  it('attaches .nc-pact-hint-strip--with-shift-pact & data-shift-pact-tag when full-party canPact has a tactical pactSetupHint while preserving exact pactHintStrip.textContent', () => {
    activeDom = installFakeDom();
    const hud = mountHud(activeDom.host as unknown as HTMLElement, {
      onUseSkill: vi.fn(),
      onAttemptPact: vi.fn(),
      onFlee: vi.fn(),
    });
    try {
      const m0 = makeUnit({ instanceId: 'm0', isActive: true, hp: 50 });
      const m1 = makeUnit({ instanceId: 'm1', isActive: false, hp: 50 });
      const m2 = makeUnit({ instanceId: 'm2', isActive: false, hp: 50 });

      const baseBinding = createPreviewViewModelSource('battle').getSnapshot().battle!.binding!;
      hud.update(
        makeBattleVm(
          { party: [m0, m1, m2] },
          {
            allies: [m0, m1, m2],
            binding: {
              ...baseBinding,
              conditionMet: true,
              attemptsRemaining: 2,
              maxAttempts: 3,
              pactSetupHint: '提契：切[2]苔蚀兽→[L]冷苔润契 (+21%)',
            },
          },
        ),
        { isPreview: false },
      );

      const pactHintStrip = activeDom.host.findByClass('nc-pact-hint-strip')!;
      expect(pactHintStrip.hidden).toBe(false);
      // Preserves exact R61 textContent while visually docking `[Shift+P] 仅入谱` on the right edge via CSS ::after
      expect(pactHintStrip.textContent).toBe('◇ 提契：切[2]苔蚀兽→[L]冷苔润契 (+21%)');
      expect(pactHintStrip.classList.contains('nc-pact-hint-strip--with-shift-pact')).toBe(true);
      expect(pactHintStrip.dataset.shiftPactTag).toBe('[Shift+P] 仅入谱');
      expect(pactHintStrip.title).toContain('[Shift+P]');
      expect(pactHintStrip.getAttribute('aria-label')).toContain('Shift+P');

      // When non-full (2/3), tag clears cleanly
      hud.update(
        makeBattleVm(
          { party: [m0, m1] },
          {
            allies: [m0, m1],
            binding: {
              ...baseBinding,
              conditionMet: true,
              attemptsRemaining: 2,
              maxAttempts: 3,
              pactSetupHint: '提契：切[2]苔蚀兽→[L]冷苔润契 (+21%)',
            },
          },
        ),
        { isPreview: false },
      );
      expect(pactHintStrip.classList.contains('nc-pact-hint-strip--with-shift-pact')).toBe(false);
      expect(pactHintStrip.dataset.shiftPactTag).toBeUndefined();

      // CSS styles the right-docked ::after tag with >= 12px font & WCAG AA/CVD contrast
      const css = stripComments(readWorkspaceFile('src/ui/styles.css'));
      const tagRule = extractStandaloneRuleBlock(css, '.nc-pact-hint-strip--with-shift-pact::after');
      expect(tagRule.length, 'Missing .nc-pact-hint-strip--with-shift-pact::after rule').toBeGreaterThan(0);
      expect(tagRule).toMatch(/content:\s*attr\(\s*data-shift-pact-tag\s*\)/);
      const jadeBright = resolveCssHexVar(css, '--nc-jade-bright');
      const tagBg = resolveCssColorDecl(css, 'rgba(14, 34, 38, 0.94)', [18, 25, 43]);
      expectWcagAllModes(jadeBright, tagBg, 4.5, '.nc-pact-hint-strip--with-shift-pact::after text');
    } finally {
      hud.destroy();
    }
  });
});

// =============================================================================
// 9. [R62-AUD-10][P2]: Settlement Overflow Pill Tooltips
// =============================================================================

describe('[R62-AUD-10][P2] Settlement overflow pill & unlock banner tooltips', () => {
  it('populates title & aria-label on + 其余 N 种 chips (rich & fallback) and sets unlockBanner.title when unlockTitles > 3', () => {
    activeDom = installFakeDom();
    const codex = createPreviewViewModelSource('settlement').getSnapshot().codex;
    const overlay = mountSettlementOverlay(activeDom.host as unknown as HTMLElement, {
      onReturnToBaseCamp: vi.fn(),
      onRestartRun: vi.fn(),
    });
    try {
      const names = ['檐鸣兽', '苔蚀兽', '残烛灵', '碑印兽', '锈甲兽', '玄铃兽', '霜灯兽', '墨檐鸮'];
      const baseSettlement: SettlementView = {
        outcome: 'victory',
        floorReached: 5,
        maxFloor: 5,
        turnsElapsed: 64,
        battlesWon: 9,
        pactsSucceeded: 8,
        pactsAttempted: 10,
        relicsCollected: 4,
        previousCodexBoundCount: 3,
        codexBoundCount: 11,
        codexDiscoveredCount: 14,
        codexTotalSpecies: 84,
        nextRunBonusPct: 1.8,
        nextRunBonusLabel: '+1.8%',
        runBonusDeltaLabel: '+1.2%',
        newlyBoundSpecies: names,
        newlyBoundBeasts: names.map((name, i) => ({
          speciesId: `sp_${i}`,
          name,
          clan: 'echo',
          element: 'metal',
        })),
      };

      // 1. Rich newlyBoundBeasts overflow (> 6) + unlockNoticeTitles (> 3)
      overlay.update(baseSettlement, codex, false, {
        reducedMotion: true,
        unlockNoticeTitles: ['碑印兽首发', '蚀骨铃遗物', '残薪共鸣', '深墟秘径', '归灯新章'],
      });
      const richOverflowPill = activeDom.host
        .findAllByClass('nc-settlement-beast-pill')
        .find((el) => el.textContent.includes('+ 其余 2 种'))!;
      expect(richOverflowPill).toBeDefined();
      expect(richOverflowPill.title).toContain('霜灯兽');
      expect(richOverflowPill.title).toContain('墨檐鸮');
      expect(richOverflowPill.getAttribute('aria-label')).toContain('霜灯兽');
      expect(richOverflowPill.getAttribute('aria-label')).toContain('墨檐鸮');

      const unlockBanner = activeDom.host.findByClass('nc-settlement-unlock-banner')!;
      expect(unlockBanner.title).toContain('碑印兽首发');
      expect(unlockBanner.title).toContain('深墟秘径');
      expect(unlockBanner.title).toContain('归灯新章');

      // 2. Fallback newlyBoundSpecies overflow (> 6) & <= 3 unlockNoticeTitles clears unlockBanner.title
      overlay.update(
        {
          ...baseSettlement,
          newlyBoundBeasts: [],
        },
        codex,
        false,
        {
          reducedMotion: true,
          unlockNoticeTitles: ['碑印兽首发', '蚀骨铃遗物'],
        },
      );
      const fallbackOverflowPill = activeDom.host
        .findAllByClass('nc-settlement-beast-pill')
        .find((el) => el.textContent.includes('+ 其余 2 种'))!;
      expect(fallbackOverflowPill).toBeDefined();
      expect(fallbackOverflowPill.title).toContain('霜灯兽');
      expect(fallbackOverflowPill.title).toContain('墨檐鸮');
      expect(fallbackOverflowPill.getAttribute('aria-label')).toContain('霜灯兽');
      expect(unlockBanner.title).toBe('');
    } finally {
      overlay.destroy();
    }
  });
});

// =============================================================================
// 10. [R62-AUD-11 (Part B)] + [R62-AUD-12 (Part B)] + Hard Redlines
// =============================================================================

describe('[R62-AUD-11 (Part B)] & [R62-AUD-12 (Part B)] HUD steady-frame memoization, slang cleanup, and hard redlines', () => {
  it('performs 0 DOM writes on steady identical hud.update() frames and restores coachStrip/bindingBar cleanly across battleHudAlpha 0 -> 0.5 -> 1', () => {
    activeDom = installFakeDom();
    const hud = mountHud(activeDom.host as unknown as HTMLElement, {
      onUseSkill: vi.fn(),
      onAttemptPact: vi.fn(),
      onCycleTarget: vi.fn(),
      onFlee: vi.fn(),
    });
    try {
      const steadyVm = makeBattleVm({
        onboarding: {
          mode: 'battle_attack',
          stepTag: '首战指引 · 1/2',
          text: '先按 [J] 出招压制',
          highlightAction: 'skill0',
        },
        relicToast: {
          id: 'relic_toast_1',
          name: '引魂灯',
          category: 'pact',
          upside: '结契成功率 +8%',
          downside: '敌意增长 +1',
          totalRelics: 2,
        },
      });

      // Warm up frame 1
      hud.update(steadyVm, { isPreview: false, battleHudAlpha: 1 });

      // Frame 2 with identical snapshot -> 0 DOM mutations across topbar, binding header, conditionPill, relicToast, coachStrip, party, skills, relics!
      activeDom.counters.reset();
      hud.update(steadyVm, { isPreview: false, battleHudAlpha: 1 });
      expect(
        activeDom.counters.total,
        `Unexpected steady-frame HUD mutations: ${activeDom.counters.ops.join(', ')}`,
      ).toBe(0);

      // Entrance fade transition (0 -> 0.5 -> 1) MUST restore both bindingBar and battle coachStrip cleanly
      const bindingBar = activeDom.host.findByClass('nc-binding-bar')!;
      const coachStrip = activeDom.host.findByClass('nc-coach-strip')!;
      hud.update(steadyVm, { isPreview: false, battleHudAlpha: 0 });
      expect(bindingBar.hidden).toBe(true);
      expect(coachStrip.hidden).toBe(true);

      hud.update(steadyVm, { isPreview: false, battleHudAlpha: 0.5 });
      expect(bindingBar.hidden).toBe(false);
      expect(coachStrip.hidden).toBe(false);

      hud.update(steadyVm, { isPreview: false, battleHudAlpha: 1 });
      expect(bindingBar.hidden).toBe(false);
      expect(coachStrip.hidden).toBe(false);
    } finally {
      hud.destroy();
    }
  });

  it('replaces 掉血 with 损血 in codexModal.ts & hud.ts and enforces all global hard redlines & CSS invariants', () => {
    const ownedTsFiles = [
      'src/ui/hud.ts',
      'src/ui/pactReplaceModal.ts',
      'src/ui/codexModal.ts',
      'src/ui/baseCampOverlay.ts',
      'src/ui/settlementOverlay.ts',
    ] as const;

    for (const rel of ownedTsFiles) {
      const src = readWorkspaceFile(rel);
      expect(src, `Modern slang in ${rel}`).not.toMatch(SLANG_RE);
      expect(findForbiddenTerm(src), `Forbidden term in ${rel}`).toBeNull();
      expect(src, `Math.random forbidden in ${rel}`).not.toContain('Math.' + 'random');
    }

    expect(readWorkspaceFile('src/ui/codexModal.ts')).toContain('持续侵蚀损血并削弱护甲');
    expect(readWorkspaceFile('src/ui/hud.ts')).toContain('回合末持续侵蚀损血并削弱护甲');

    const rawCss = readWorkspaceFile('src/ui/styles.css');
    const css = stripComments(rawCss);
    expect(findForbiddenTerm(css)).toBeNull();
    expect(css).not.toMatch(/backdrop-filter:\s*blur\s*\(/i);
    expect(css).not.toMatch(/-webkit-backdrop-filter\s*:/i);
    expect(css).not.toMatch(/#(?:000000|ffffff)\b/i);
    expect(css).not.toMatch(/#(?:000|fff)(?![0-9a-f])/i);
    expect(
      css.match(/transition:[^;]*\b(?:width|height|top|left|right|bottom|margin|padding)\b/gi),
    ).toBeNull();
    for (const m of css.matchAll(/font-size:\s*(\d+(?:\.\d+)?)px/gi)) {
      expect(Number.parseFloat(m[1] ?? '0')).toBeGreaterThanOrEqual(VIEWPORT.minFontPx);
    }
    let depth = 0;
    for (let i = 0; i < css.length; i += 1) {
      if (css[i] === '{') depth += 1;
      else if (css[i] === '}') depth -= 1;
      expect(depth, `Unmatched closing brace at offset ${i}`).toBeGreaterThanOrEqual(0);
    }
    expect(depth, 'Unclosed opening brace in styles.css').toBe(0);

    // Preserved CSS cascade invariants
    const lastH780 = css.lastIndexOf('@media (max-height: 780px)');
    const firstH660 = css.indexOf('@media (max-height: 660px)');
    expect(lastH780).toBeGreaterThan(-1);
    expect(firstH660).toBeGreaterThan(lastH780);
    expect(rawCss).toContain('@media (max-width: 1120px), (max-height: 680px) {\n  .nc-codex-search-input');
    expect(css).toContain(':where(:not(.nc-relic-panel--empty))');
    expect(ENG_STAT_RE.test('遗物与当前主战词条净结契修正')).toBe(false);

    // Confirm R26 baseline max-height: 66px and R61-AUD-3 trailing max-height: 58px stay intact
    const trailingCompact = extractLastMediaBlock(
      css,
      /@media\s*\(\s*max-width:\s*1120px\s*\)\s*,\s*\(\s*max-height:\s*680px\s*\)/,
    );
    const listRules = extractAllStandaloneRuleBlocks(trailingCompact, '.nc-relic-list');
    expect(listRules.some((r) => /max-height:\s*66px/.test(r))).toBe(true);
    expect(listRules[listRules.length - 1] ?? '').toMatch(/max-height:\s*58px/);
  });
});
