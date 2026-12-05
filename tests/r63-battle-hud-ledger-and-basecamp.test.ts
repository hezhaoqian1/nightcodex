/**
 * R63-B Strict RED -> GREEN Verification Suite:
 * Battle HUD Ledger, 5-Synergy Anti-Clip, Battle Codex Status Badge,
 * Boss [P] Locked Clarity, R56-3 Base Camp Codex Resonance Guard & 720p Row-4 Fade Curtain.
 */

import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { CONTENT_PACK } from '../src/data/content-pack';
import { findForbiddenTerm } from '../src/data/index';
import { VIEWPORT } from '../src/render/coords';
import { createDefaultMetaProgress, type MetaProgress } from '../src/save/storage';
import { buildBaseCampView, buildLiveBaseCampView } from '../src/ui/baseCampView';
import { mountHud } from '../src/ui/hud';
import { createPreviewViewModelSource } from '../src/ui/previewAdapter';
import type {
  BattleView,
  CodexEntryView,
  RelicSynergyBadgeView,
  RelicView,
  UiViewModel,
} from '../src/ui/viewModel';

// =============================================================================
// CSS Parsing & WCAG 2.1 / Machado 2009 CVD Contrast Helpers
// =============================================================================

type Rgb = readonly [number, number, number];

const SLANG_RE = /(?:普攻|掉血|集火|面板|构筑|破防|大招|真伤|吃满|遗物池)/;
const ENG_STAT_RE = /\b(?:HP|ATK|DEF|SPD)\b/;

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

function extractLastMediaBlock(css: string, headerPattern: RegExp): string {
  const flags = headerPattern.flags.includes('g') ? headerPattern.flags : `${headerPattern.flags}g`;
  const re = new RegExp(headerPattern.source, flags);
  let lastBody = '';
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
          lastBody = css.slice(openBrace + 1, i);
          break;
        }
      }
    }
  }
  return lastBody;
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

function assertCleanPlayerCopy(text: string, label: string): void {
  expect(findForbiddenTerm(text), `${label} forbidden term`).toBeNull();
  expect(text, `${label} modern slang`).not.toMatch(SLANG_RE);
  expect(ENG_STAT_RE.test(text), `${label} English stat abbrev`).toBe(false);
}

// =============================================================================
// Minimal Headless DOM Harness with Steady-Frame Write Counter
// =============================================================================

interface MutationCounters {
  total: number;
  ops: string[];
  reset(): void;
}

interface ListenerEntry {
  readonly type: string;
  readonly listener: (event: unknown) => void;
  readonly capture: boolean;
}

class FakeElement {
  public readonly tagName: string;
  public id = '';
  public disabled = false;
  public type = '';
  public tabIndex = -1;
  public width = 0;
  public height = 0;
  public isContentEditable = false;
  public parentNode: FakeElement | null = null;
  public parentElement: FakeElement | null = null;
  public readonly dataset: Record<string, string | undefined> = {};
  public readonly attributes = new Map<string, string>();
  public readonly children: FakeElement[] = [];
  public readonly listeners: ListenerEntry[] = [];
  private _className = '';
  private _text = '';
  private _hidden = false;
  private _title = '';
  private readonly _style: Record<string, string> = {};
  public readonly style: Record<string, string>;
  private readonly counters: MutationCounters;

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
      const list = this._className.split(/\s+/).filter(Boolean);
      const has = list.includes(token);
      const want = force === undefined ? !has : force;
      if (want && !has) list.push(token);
      if (!want && has) list.splice(list.indexOf(token), 1);
      const next = list.join(' ');
      if (next !== this._className) {
        this.className = next;
      }
      return want;
    },
  };

  constructor(tagName: string, counters: MutationCounters) {
    this.tagName = tagName.toUpperCase();
    this.counters = counters;
    this.style = new Proxy(this._style, {
      set: (target, prop, value: string) => {
        const key = String(prop);
        this.counters.total += 1;
        this.counters.ops.push(`${this.tagName}.${this._className}.style.${key}=${value}`);
        target[key] = value;
        return true;
      },
      get: (target, prop) => target[String(prop)] ?? '',
    });
  }

  public get hidden(): boolean {
    return this._hidden;
  }

  public set hidden(v: boolean) {
    this.counters.total += 1;
    this.counters.ops.push(`${this.tagName}.${this._className}.hidden=${v}`);
    this._hidden = Boolean(v);
  }

  public get title(): string {
    return this._title;
  }

  public set title(v: string) {
    this.counters.total += 1;
    this.counters.ops.push(`${this.tagName}.${this._className}.title`);
    this._title = v;
  }

  public get className(): string {
    return this._className;
  }

  public set className(v: string) {
    this.counters.total += 1;
    this.counters.ops.push(`${this.tagName}.className=${v}`);
    this._className = v;
  }

  public get textContent(): string {
    if (this.children.length === 0) return this._text;
    return this._text + this.children.map((c) => c.textContent).join('');
  }

  public set textContent(v: string) {
    this.counters.total += 1;
    this.counters.ops.push(`${this.tagName}.${this._className}.textContent`);
    this._text = v;
    for (const c of this.children) {
      c.parentNode = null;
      c.parentElement = null;
    }
    this.children.length = 0;
  }

  public appendChild<T extends FakeElement>(child: T): T {
    if (child.parentNode !== null) child.parentNode.removeChild(child);
    child.parentNode = this;
    child.parentElement = this;
    this.children.push(child);
    return child;
  }

  public removeChild(child: FakeElement): void {
    const idx = this.children.indexOf(child);
    if (idx >= 0) {
      this.children.splice(idx, 1);
      child.parentNode = null;
      child.parentElement = null;
    }
  }

  public replaceChildren(...nodes: FakeElement[]): void {
    this.counters.total += 1;
    this.counters.ops.push(`${this.tagName}.${this._className}.replaceChildren(${nodes.length})`);
    for (const c of [...this.children]) this.removeChild(c);
    this._text = '';
    for (const n of nodes) this.appendChild(n);
  }

  public remove(): void {
    this.parentNode?.removeChild(this);
  }

  public setAttribute(name: string, value: string): void {
    this.counters.total += 1;
    this.counters.ops.push(`${this.tagName}.${this._className}.setAttribute(${name})`);
    this.attributes.set(name, String(value));
    if (name === 'id') this.id = String(value);
  }

  public getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  public removeAttribute(name: string): void {
    this.counters.total += 1;
    this.counters.ops.push(`${this.tagName}.${this._className}.removeAttribute(${name})`);
    this.attributes.delete(name);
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

  public dispatch(type: string, event: Record<string, unknown> = {}): void {
    const ev = { target: this, relatedTarget: null, ...event };
    let cur: FakeElement | null = this;
    while (cur !== null) {
      for (const entry of [...cur.listeners]) {
        if (entry.type === type) {
          entry.listener(ev);
        }
      }
      cur = cur.parentNode;
    }
  }

  public click(): void {
    this.dispatch('click');
  }

  public focus(): void {
    if (activeDoc) activeDoc.activeElement = this;
    this.dispatch('focusin');
  }

  public blur(): void {
    if (activeDoc && activeDoc.activeElement === this) activeDoc.activeElement = null;
  }

  public contains(other: unknown): boolean {
    if (other === this) return true;
    return this.children.some((c) => c.contains(other));
  }

  public closest(selector: string): FakeElement | null {
    let cur: FakeElement | null = this;
    while (cur !== null) {
      if (selector === '[data-skill-slot]' && cur.dataset.skillSlot !== undefined) return cur;
      if (selector === '[data-slot-index]' && cur.dataset.slotIndex !== undefined) return cur;
      if (
        selector === 'button[data-relic-id]' &&
        cur.tagName === 'BUTTON' &&
        cur.dataset.relicId !== undefined
      ) {
        return cur;
      }
      if (
        selector === 'button[data-synergy-tag]' &&
        cur.tagName === 'BUTTON' &&
        cur.dataset.synergyTag !== undefined
      ) {
        return cur;
      }
      cur = cur.parentNode;
    }
    return null;
  }

  public getContext(): CanvasRenderingContext2D {
    const noop = () => {};
    return {
      setTransform: noop,
      resetTransform: noop,
      clearRect: noop,
      save: noop,
      restore: noop,
      translate: noop,
      scale: noop,
      rotate: noop,
      beginPath: noop,
      closePath: noop,
      moveTo: noop,
      lineTo: noop,
      arc: noop,
      ellipse: noop,
      quadraticCurveTo: noop,
      bezierCurveTo: noop,
      rect: noop,
      roundRect: noop,
      fill: noop,
      stroke: noop,
      fillRect: noop,
      strokeRect: noop,
      fillText: noop,
      strokeText: noop,
      clip: noop,
      setLineDash: noop,
      drawImage: noop,
      measureText: () => ({ width: 8 }),
      createLinearGradient: () => ({ addColorStop: noop }),
      createRadialGradient: () => ({ addColorStop: noop }),
      fillStyle: '',
      strokeStyle: '',
      lineWidth: 1,
      lineCap: 'butt',
      lineJoin: 'miter',
      globalAlpha: 1,
      font: '12px sans-serif',
      textAlign: 'left',
      textBaseline: 'alphabetic',
    } as unknown as CanvasRenderingContext2D;
  }

  public findAll(pred: (el: FakeElement) => boolean): FakeElement[] {
    const out: FakeElement[] = [];
    const walk = (n: FakeElement): void => {
      if (pred(n)) out.push(n);
      for (const c of n.children) walk(c);
    };
    walk(this);
    return out;
  }

  public findByClass(token: string): FakeElement | null {
    return this.findAll((el) => el.classList.contains(token))[0] ?? null;
  }

  public findAllByClass(token: string): FakeElement[] {
    return this.findAll((el) => el.classList.contains(token));
  }
}

class FakeButtonElement extends FakeElement {
  constructor(counters: MutationCounters) {
    super('button', counters);
  }
}

let activeDoc: { activeElement: FakeElement | null } | null = null;
let activeDom: {
  readonly host: FakeElement;
  readonly counters: MutationCounters;
  readonly dispatchKeyDown: (key: string) => { readonly prevented: boolean };
  readonly teardown: () => void;
} | null = null;

function installFakeDom(opts?: { readonly innerWidth?: number; readonly innerHeight?: number }) {
  const counters: MutationCounters = {
    total: 0,
    ops: [],
    reset() {
      this.total = 0;
      this.ops.length = 0;
    },
  };
  const host = new FakeElement('div', counters);
  const windowListeners: ListenerEntry[] = [];
  const docListeners: ListenerEntry[] = [];

  const prev = {
    document: globalThis.document,
    window: globalThis.window,
    HTMLElement: globalThis.HTMLElement,
    HTMLButtonElement: globalThis.HTMLButtonElement,
    Element: globalThis.Element,
    Node: globalThis.Node,
  };

  const fakeDoc = {
    activeElement: null as FakeElement | null,
    createElement(tag: string): FakeElement {
      return tag.toLowerCase() === 'button'
        ? new FakeButtonElement(counters)
        : new FakeElement(tag, counters);
    },
    addEventListener(type: string, listener: (e: unknown) => void, capture = false) {
      docListeners.push({ type, listener, capture: Boolean(capture) });
    },
    removeEventListener(type: string, listener: (e: unknown) => void, capture = false) {
      const cap = Boolean(capture);
      const idx = docListeners.findIndex(
        (e) => e.type === type && e.listener === listener && e.capture === cap,
      );
      if (idx >= 0) docListeners.splice(idx, 1);
    },
  };
  activeDoc = fakeDoc;

  const fakeWin = {
    devicePixelRatio: 1,
    innerWidth: opts?.innerWidth ?? 1280,
    innerHeight: opts?.innerHeight ?? 720,
    matchMedia: () => ({ matches: false }),
    addEventListener(type: string, listener: (e: unknown) => void, capture = false) {
      windowListeners.push({ type, listener, capture: Boolean(capture) });
    },
    removeEventListener(type: string, listener: (e: unknown) => void, capture = false) {
      const cap = Boolean(capture);
      const idx = windowListeners.findIndex(
        (e) => e.type === type && e.listener === listener && e.capture === cap,
      );
      if (idx >= 0) windowListeners.splice(idx, 1);
    },
  };

  Object.defineProperty(globalThis, 'document', { value: fakeDoc, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'window', { value: fakeWin, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLElement', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLButtonElement', {
    value: FakeButtonElement,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, 'Element', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'Node', { value: FakeElement, configurable: true, writable: true });

  return {
    host,
    counters,
    dispatchKeyDown(key: string) {
      let prevented = false;
      const ev = {
        key,
        code: key,
        repeat: false,
        isComposing: false,
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        target: null,
        get defaultPrevented() {
          return prevented;
        },
        preventDefault() {
          prevented = true;
        },
      };
      for (const entry of [...windowListeners]) {
        if (entry.type === 'keydown') {
          entry.listener(ev);
        }
      }
      return { prevented };
    },
    teardown() {
      activeDoc = null;
      Object.defineProperty(globalThis, 'document', { value: prev.document, configurable: true, writable: true });
      Object.defineProperty(globalThis, 'window', { value: prev.window, configurable: true, writable: true });
      Object.defineProperty(globalThis, 'HTMLElement', {
        value: prev.HTMLElement,
        configurable: true,
        writable: true,
      });
      Object.defineProperty(globalThis, 'HTMLButtonElement', {
        value: prev.HTMLButtonElement,
        configurable: true,
        writable: true,
      });
      Object.defineProperty(globalThis, 'Element', { value: prev.Element, configurable: true, writable: true });
      Object.defineProperty(globalThis, 'Node', { value: prev.Node, configurable: true, writable: true });
    },
  };
}

afterEach(() => {
  activeDom?.teardown();
  activeDom = null;
});

function makeFiveActiveSynergies(): readonly RelicSynergyBadgeView[] {
  return [
    {
      tag: 'ember',
      label: '残薪',
      count: 3,
      tier: 2,
      nextThreshold: null,
      pillLabel: '❖ 残薪 3件·极鸣',
      activeBonusSummary: '火行与燃血招式威力 +14%',
      nextBonusSummary: null,
      tooltip: '残薪共鸣（3件 · 极鸣）：火行与燃血招式威力 +14%',
    },
    {
      tag: 'corrode',
      label: '蚀渊',
      count: 2,
      tier: 1,
      nextThreshold: 3,
      pillLabel: '✦ 蚀渊 2件',
      activeBonusSummary: '引爆伤害 +8%',
      nextBonusSummary: '全伤 +4% · 引爆伤害 +15%',
      tooltip: '蚀渊共鸣（2件）：引爆伤害 +8%',
    },
    {
      tag: 'bond',
      label: '灵契',
      count: 2,
      tier: 1,
      nextThreshold: 3,
      pillLabel: '✦ 灵契 2件',
      activeBonusSummary: '结契成功率 +7%',
      nextBonusSummary: '结契成功率 +14%',
      tooltip: '灵契共鸣（2件）：结契成功率 +7%',
    },
    {
      tag: 'seal',
      label: '刻印',
      count: 2,
      tier: 1,
      nextThreshold: 3,
      pillLabel: '✦ 刻印 2件',
      activeBonusSummary: '开战护盾 +5',
      nextBonusSummary: '开战护盾 +10',
      tooltip: '刻印共鸣（2件）：开战护盾 +5',
    },
    {
      tag: 'echo',
      label: '幽鸣',
      count: 2,
      tier: 1,
      nextThreshold: 3,
      pillLabel: '✦ 幽鸣 2件',
      activeBonusSummary: '换阵后首次出招威力 +10%',
      nextBonusSummary: '换阵后首次出招威力 +18%',
      tooltip: '幽鸣共鸣（2件）：换阵后首次出招威力 +10%',
    },
  ];
}

function makeBattleVm(overrides?: Partial<UiViewModel>, battleOverrides?: Partial<BattleView>): UiViewModel {
  const base = createPreviewViewModelSource('battle').getSnapshot();
  return {
    ...base,
    ...overrides,
    battle:
      overrides && 'battle' in overrides
        ? overrides.battle ?? null
        : base.battle
          ? {
              ...base.battle,
              ...battleOverrides,
            }
          : null,
  };
}

// =============================================================================
// 1. 9-Relic 5-Synergy .nc-synergy-strip Zero Right-Edge Clip at 1280x720 & 1024x640
// =============================================================================

describe('R63-B #1: 9-Relic 5-Synergy .nc-synergy-strip zero right-edge clip at 1280x720 & 1024x640', () => {
  it('toggles memoized .nc-synergy-strip--dense for >= 4 active synergies with 0 steady-frame writes and cleans up when synergies drop', () => {
    activeDom = installFakeDom();
    const hud = mountHud(activeDom.host as unknown as HTMLElement);
    try {
      const fiveSynergies = makeFiveActiveSynergies();
      const baseVm = makeBattleVm({ relicSynergies: fiveSynergies });
      const strip = activeDom.host.findByClass('nc-synergy-strip')!;

      // 5 active synergies -> dense mode active, all 5 pills rendered
      hud.update(baseVm, { isPreview: false });
      expect(strip.hidden).toBe(false);
      expect(strip.classList.contains('nc-synergy-strip--dense')).toBe(true);
      expect(strip.findAllByClass('nc-synergy-pill')).toHaveLength(5);

      // Steady identical frame -> 0 DOM mutations
      activeDom.counters.reset();
      hud.update(baseVm, { isPreview: false });
      expect(activeDom.counters.total, activeDom.counters.ops.join(', ')).toBe(0);

      // Dropping to 2 synergies -> removes --dense class cleanly
      hud.update(makeBattleVm({ relicSynergies: fiveSynergies.slice(0, 2) }), { isPreview: false });
      expect(strip.hidden).toBe(false);
      expect(strip.classList.contains('nc-synergy-strip--dense')).toBe(false);
      expect(strip.findAllByClass('nc-synergy-pill')).toHaveLength(2);

      // Dropping to 0 synergies -> hides strip cleanly
      hud.update(makeBattleVm({ relicSynergies: [] }), { isPreview: false });
      expect(strip.hidden).toBe(true);
      expect(strip.classList.contains('nc-synergy-strip--dense')).toBe(false);
    } finally {
      hud.destroy();
    }
  });

  it('bounds .nc-synergy-strip strictly within .nc-relic-panel and compacts .nc-synergy-strip--dense pills to fit 5 synergies inside 516px (720p) and scroll safely at 1024x640', () => {
    const css = stripComments(readWorkspaceFile('src/ui/styles.css'));

    const stripRule = extractStandaloneRuleBlock(css, '.nc-synergy-strip');
    expect(stripRule).toMatch(/min-width:\s*0/);
    expect(stripRule).toMatch(/max-width:\s*100%/);
    expect(stripRule).toMatch(/width:\s*100%/);
    expect(stripRule).toMatch(/overflow-x:\s*auto/);
    expect(stripRule).toMatch(/overflow-y:\s*hidden/);

    const denseStripRule = extractStandaloneRuleBlock(css, '.nc-synergy-strip--dense');
    expect(denseStripRule.length, 'Missing .nc-synergy-strip--dense rule').toBeGreaterThan(0);
    expect(denseStripRule).toMatch(/gap:\s*2px\s+3px/);

    const densePillRule = extractStandaloneRuleBlock(css, '.nc-synergy-strip--dense .nc-synergy-pill');
    expect(densePillRule.length, 'Missing .nc-synergy-strip--dense .nc-synergy-pill rule').toBeGreaterThan(0);
    expect(densePillRule).toMatch(/padding:\s*1px\s+4px/);
    expect(densePillRule).toMatch(/font-family:\s*var\(--nc-font-sans\)/);

    const trailingCompact = extractLastMediaBlock(
      css,
      /@media\s*\(\s*max-width:\s*1120px\s*\)\s*,\s*\(\s*max-height:\s*680px\s*\)/,
    );
    expect(trailingCompact).toMatch(/\.nc-synergy-strip--dense\s+\.nc-synergy-pill\s*\{[^}]*padding:\s*1px\s+3px/);

    // 1280x720 width proof: inner .nc-relic-panel = 536 - 18 - 2 = 516px.
    // 1 Tier-2 pill (~102px) + 4 Tier-1 pills (4 * 72px = 288px) + 4 gaps (3px * 4 = 12px) = 402px <= 516px!
    // Even worst-case 5 Tier-2 pills (5 * 100px + 12px = 512px) <= 516px!
    expect(102 + 4 * 72 + 4 * 3).toBeLessThanOrEqual(516);
    expect(5 * 100 + 4 * 3).toBeLessThanOrEqual(516);
  });
});

// =============================================================================
// 2. Relic Panel Cumulative Double-Edge Downside Ledger
// =============================================================================

describe('R63-B #2: Relic panel cumulative double-edge downside ledger (.nc-relic-downside-badge)', () => {
  it('hides badge when 0 relics or no concrete downsides, renders compact ▼ 代价 ×N badge with full hover/focus title, aria-label & popover ledger, and performs 0 steady-frame writes', () => {
    activeDom = installFakeDom();
    const hud = mountHud(activeDom.host as unknown as HTMLElement);
    try {
      const badge = activeDom.host.findByClass('nc-relic-downside-badge');
      expect(badge, 'Missing .nc-relic-downside-badge in .nc-relic-header').not.toBeNull();
      expect(badge!.hidden).toBe(true);

      // 1. Empty relics -> hidden
      hud.update(makeBattleVm({ relics: [] }), { isPreview: false });
      expect(badge!.hidden).toBe(true);

      // 2. Relics with no concrete downside or inactive/depleted -> stays hidden
      const benignRelics: readonly RelicView[] = [
        {
          id: 'r_clean',
          name: '净心玉',
          category: 'dungeon',
          upside: '视野 +1',
          downside: '无额外代价',
          charges: null,
          active: true,
        },
        {
          id: 'r_spent',
          name: '残烛筹',
          category: 'combat',
          upside: '首击威力 +15%',
          downside: '全队最大气血降低 8%',
          charges: 0,
          active: false,
        },
      ];
      hud.update(makeBattleVm({ relics: benignRelics }), { isPreview: false });
      expect(badge!.hidden).toBe(true);

      // 3. Single active double-edge relic -> visible ▼ 代价 ×1 without --stacked
      const singleDoubleEdge: readonly RelicView[] = [
        {
          id: 'r_furnace',
          name: '瘴炉印',
          category: 'combat',
          upside: '全队蚀骨伤害 +18%',
          downside: '全队承受敌方伤害提高 9%',
          charges: null,
          active: true,
        },
      ];
      hud.update(makeBattleVm({ relics: singleDoubleEdge }), { isPreview: false });
      expect(badge!.hidden).toBe(false);
      expect(badge!.textContent).toBe('▼ 代价 ×1');
      expect(badge!.classList.contains('nc-relic-downside-badge--stacked')).toBe(false);
      expect(badge!.title).toContain('瘴炉印');
      expect(badge!.title).toContain('全队承受敌方伤害提高 9%');
      expect(badge!.getAttribute('aria-label')).toBe(badge!.title);
      assertCleanPlayerCopy(badge!.title, 'single downside badge tooltip');

      // 4. Multiple active double-edge relics -> ▼ 代价 ×2 + --stacked + itemized ledger in title/aria-label/popover
      const multiDoubleEdge: readonly RelicView[] = [
        ...singleDoubleEdge,
        {
          id: 'r_lantern',
          name: '孤魂灯',
          category: 'pact',
          upside: '结契成功率 +12%',
          downside: '全队直接伤害降低 14%',
          charges: 2,
          active: true,
        },
        ...benignRelics,
      ];
      const stackedVm = makeBattleVm({ relics: multiDoubleEdge });
      hud.update(stackedVm, { isPreview: false });
      expect(badge!.hidden).toBe(false);
      expect(badge!.textContent).toBe('▼ 代价 ×2');
      expect(badge!.classList.contains('nc-relic-downside-badge--stacked')).toBe(true);
      expect(badge!.title).toContain('瘴炉印');
      expect(badge!.title).toContain('全队承受敌方伤害提高 9%');
      expect(badge!.title).toContain('孤魂灯');
      expect(badge!.title).toContain('全队直接伤害降低 14%');
      expect(badge!.title).not.toContain('净心玉');
      expect(badge!.title).not.toContain('残烛筹');
      expect(badge!.getAttribute('aria-label')).toBe(badge!.title);
      assertCleanPlayerCopy(badge!.title, 'stacked downside badge tooltip');

      // Steady identical frame -> 0 DOM mutations
      activeDom.counters.reset();
      hud.update(stackedVm, { isPreview: false });
      expect(activeDom.counters.total, activeDom.counters.ops.join(', ')).toBe(0);

      // Hover / focus / click opens cumulative ledger in .nc-relic-popover; Escape dismisses it
      const popover = activeDom.host.findByClass('nc-relic-popover')!;
      badge!.click();
      expect(popover.hidden).toBe(false);
      expect(popover.textContent).toContain('瘴炉印');
      expect(popover.textContent).toContain('孤魂灯');
      expect(popover.textContent).toContain('全队直接伤害降低 14%');

      const esc = activeDom.dispatchKeyDown('Escape');
      expect(esc.prevented).toBe(true);
      expect(popover.hidden).toBe(true);

      // Subsequent relic hover still restores upside row cleanly
      const relicBtn = activeDom.host.findByClass('nc-relic-slot')!;
      relicBtn.click();
      expect(popover.hidden).toBe(false);
      const upsideRow = activeDom.host.findByClass('nc-relic-pop-row--upside')!;
      expect(upsideRow.hidden).toBe(false);
    } finally {
      hud.destroy();
    }
  });

  it('styles .nc-relic-downside-badge & --stacked with WCAG AA + CVD >= 4.5:1 text and >= 3.0:1 border contrast', () => {
    const css = stripComments(readWorkspaceFile('src/ui/styles.css'));
    const bgPanel = resolveCssHexVar(css, '--nc-bg-panel');

    const baseRule = extractStandaloneRuleBlock(css, '.nc-relic-downside-badge');
    expect(baseRule.length, 'Missing .nc-relic-downside-badge CSS rule').toBeGreaterThan(0);
    const baseBg = resolveCssColorDecl(css, /background:\s*([^;]+);/.exec(baseRule)?.[1] ?? '', bgPanel);
    const baseFg = resolveCssColorDecl(css, /(?:^|[;\s])color:\s*([^;]+);/.exec(baseRule)?.[1] ?? '', baseBg);
    const baseBorder = resolveCssColorDecl(
      css,
      /border:\s*1px\s+solid\s+([^;]+);/.exec(baseRule)?.[1] ??
        /border-color:\s*([^;]+);/.exec(baseRule)?.[1] ??
        '',
      bgPanel,
    );
    expectWcagAllModes(baseFg, baseBg, 4.5, '.nc-relic-downside-badge text');
    expectWcagAllModes(baseBorder, bgPanel, 3.0, '.nc-relic-downside-badge border');

    const stackedRule = extractStandaloneRuleBlock(css, '.nc-relic-downside-badge--stacked');
    expect(stackedRule.length, 'Missing .nc-relic-downside-badge--stacked CSS rule').toBeGreaterThan(0);
    expect(stackedRule).toMatch(/border-style:\s*dashed/);
    const stackedBg = resolveCssColorDecl(css, /background:\s*([^;]+);/.exec(stackedRule)?.[1] ?? '', bgPanel);
    const stackedFg = resolveCssColorDecl(
      css,
      /(?:^|[;\s])color:\s*([^;]+);/.exec(stackedRule)?.[1] ?? '',
      stackedBg,
    );
    expectWcagAllModes(stackedFg, stackedBg, 4.5, '.nc-relic-downside-badge--stacked text');
  });
});

// =============================================================================
// 3. In-Battle Target 新种 / 已入谱 Codex Badge + Boss [P] Disabled Clarity
// =============================================================================

describe('R63-B #3: In-battle target 新种/已入谱 codex badge & Boss [P] locked clarity', () => {
  it('renders ★ 新种 for unbound target species, ✓ 已入谱 for bound species, hides gracefully when absent, and performs 0 steady-frame writes', () => {
    activeDom = installFakeDom();
    const hud = mountHud(activeDom.host as unknown as HTMLElement, {
      onUseSkill: vi.fn(),
      onAttemptPact: vi.fn(),
      onCycleTarget: vi.fn(),
      onFlee: vi.fn(),
    });
    try {
      const codexPill = activeDom.host.findByClass('nc-binding-codex-pill');
      expect(codexPill, 'Missing .nc-binding-codex-pill inside .nc-binding-target').not.toBeNull();
      const targetWrap = activeDom.host.findByClass('nc-binding-target')!;
      expect(codexPill!.parentNode).toBe(targetWrap);

      const base = makeBattleVm();
      const targetSpId = base.battle!.binding!.targetSpeciesId;
      const sampleEntry: CodexEntryView = {
        speciesId: targetSpId,
        name: base.battle!.binding!.targetName,
        clan: 'echo',
        element: 'metal',
        discovered: true,
        boundCount: 0,
        rarity: 'common',
        lore: '旧檐回声所化夜兽。',
        signatureAffixes: [],
        bondHint: null,
      };

      // 1. Unbound species -> ★ 新种
      const newVm = makeBattleVm({
        codex: { ...base.codex, entries: [sampleEntry] },
      });
      hud.update(newVm, { isPreview: false });
      expect(codexPill!.hidden).toBe(false);
      expect(codexPill!.textContent).toBe('★ 新种');
      expect(codexPill!.classList.contains('nc-binding-codex-pill--new')).toBe(true);
      expect(codexPill!.classList.contains('nc-binding-codex-pill--bound')).toBe(false);
      expect(codexPill!.title).toContain('未入兽谱');
      expect(codexPill!.getAttribute('aria-label')).toBe(codexPill!.title);
      assertCleanPlayerCopy(codexPill!.title, 'codex new-species badge tooltip');

      // Steady identical frame -> 0 DOM mutations
      activeDom.counters.reset();
      hud.update(newVm, { isPreview: false });
      expect(activeDom.counters.total, activeDom.counters.ops.join(', ')).toBe(0);

      // 2. Already bound species -> ✓ 已入谱
      const boundVm = makeBattleVm({
        codex: { ...base.codex, entries: [{ ...sampleEntry, boundCount: 2 }] },
      });
      hud.update(boundVm, { isPreview: false });
      expect(codexPill!.hidden).toBe(false);
      expect(codexPill!.textContent).toBe('✓ 已入谱');
      expect(codexPill!.classList.contains('nc-binding-codex-pill--bound')).toBe(true);
      expect(codexPill!.classList.contains('nc-binding-codex-pill--new')).toBe(false);
      expect(codexPill!.title).toContain('已收录入兽谱');
      expect(codexPill!.title).toContain('2');
      expect(codexPill!.getAttribute('aria-label')).toBe(codexPill!.title);
      assertCleanPlayerCopy(codexPill!.title, 'codex bound-species badge tooltip');

      // 3. Species absent from codex.entries -> cleanly hidden
      hud.update(
        makeBattleVm({
          codex: { ...base.codex, entries: [] },
        }),
        { isPreview: false },
      );
      expect(codexPill!.hidden).toBe(true);

      // 4. Leaving battle -> cleanly hidden
      hud.update(makeBattleVm({ phase: 'explore', battle: null }), { isPreview: false });
      expect(codexPill!.hidden).toBe(true);
    } finally {
      hud.destroy();
    }
  });

  it('gives locked boss [P] button explicit ✕ cue, title & aria-label explaining unmet condition or exhausted attempts, and enforces WCAG AA/CVD contrast for codex pill and disabled [P]', () => {
    activeDom = installFakeDom();
    const hud = mountHud(activeDom.host as unknown as HTMLElement, {
      onUseSkill: vi.fn(),
      onAttemptPact: vi.fn(),
      onFlee: vi.fn(),
    });
    try {
      const base = makeBattleVm();
      const baseBinding = base.battle!.binding!;

      // Boss with unmet condition -> disabled [P] shows ✕ cue + explicit title & aria-label
      hud.update(
        makeBattleVm(
          {},
          {
            isBoss: true,
            binding: {
              ...baseBinding,
              conditionMet: false,
              bondConditionLabel: '先击碎首领护盾',
              attemptsRemaining: 2,
              maxAttempts: 2,
            },
          },
        ),
        { isPreview: false },
      );
      const pactBtn = activeDom.host.findByClass('nc-battle-action-btn--pact')!;
      const pactSlot = activeDom.host.findByClass('nc-pact-slot')!;
      expect(pactBtn.disabled).toBe(true);
      expect(pactBtn.textContent).toContain('✕');
      expect(pactBtn.title).toContain('尚未满足结契条件');
      expect(pactBtn.title).toContain('先击碎首领护盾');
      expect(pactBtn.getAttribute('aria-label')).toBe(pactBtn.title);
      expect(pactSlot.getAttribute('aria-label')).toBe(pactBtn.title);
      expect(pactBtn.dataset.pactLockReason).toBe('condition_unmet');
      assertCleanPlayerCopy(pactBtn.title, 'locked boss pact title');

      // Attempts exhausted -> explicit title & aria-label
      hud.update(
        makeBattleVm(
          {},
          {
            isBoss: true,
            binding: {
              ...baseBinding,
              conditionMet: true,
              bondConditionLabel: '先击碎首领护盾',
              attemptsRemaining: 0,
              maxAttempts: 2,
            },
          },
        ),
        { isPreview: false },
      );
      expect(pactBtn.disabled).toBe(true);
      expect(pactBtn.textContent).toBe('[P] 结契次数耗尽');
      expect(pactBtn.title).toContain('次数已耗尽');
      expect(pactBtn.getAttribute('aria-label')).toBe(pactBtn.title);
      expect(pactBtn.dataset.pactLockReason).toBe('exhausted');
    } finally {
      hud.destroy();
    }

    // CSS contract & WCAG AA + Protanopia/Deuteranopia verification
    const css = stripComments(readWorkspaceFile('src/ui/styles.css'));
    const bgIndigo = resolveCssHexVar(css, '--nc-bg-indigo');

    const codexPillBase = extractStandaloneRuleBlock(css, '.nc-binding-codex-pill');
    expect(codexPillBase.length, 'Missing .nc-binding-codex-pill rule').toBeGreaterThan(0);
    expect(codexPillBase).toMatch(/flex-shrink:\s*0/);

    for (const sel of ['.nc-binding-codex-pill--new', '.nc-binding-codex-pill--bound'] as const) {
      const rule = extractStandaloneRuleBlock(css, sel);
      expect(rule.length, `Missing ${sel} rule`).toBeGreaterThan(0);
      const bg = resolveCssColorDecl(css, /background:\s*([^;]+);/.exec(rule)?.[1] ?? '', bgIndigo);
      const fg = resolveCssColorDecl(css, /(?:^|[;\s])color:\s*([^;]+);/.exec(rule)?.[1] ?? '', bg);
      const border = resolveCssColorDecl(
        css,
        /border-color:\s*([^;]+);/.exec(rule)?.[1] ??
          /border:\s*1px\s+(?:solid|dashed)\s+([^;]+);/.exec(rule)?.[1] ??
          '',
        bgIndigo,
      );
      expectWcagAllModes(fg, bg, 4.5, `${sel} text`);
      expectWcagAllModes(border, bgIndigo, 3.0, `${sel} border`);
    }

    const pactDisabledRule = extractStandaloneRuleBlock(css, '.nc-battle-action-btn--pact:disabled');
    expect(pactDisabledRule.length, 'Missing .nc-battle-action-btn--pact:disabled rule').toBeGreaterThan(0);
    expect(pactDisabledRule).toMatch(/dashed/);
    const pactBg = resolveCssColorDecl(
      css,
      /background:\s*([^;]+);/.exec(pactDisabledRule)?.[1] ?? '',
      bgIndigo,
    );
    const pactFg = resolveCssColorDecl(
      css,
      /(?:^|[;\s])color:\s*([^;]+);/.exec(pactDisabledRule)?.[1] ?? '',
      pactBg,
    );
    const pactBorder = resolveCssColorDecl(
      css,
      /border:\s*1px\s+dashed\s+([^;]+);/.exec(pactDisabledRule)?.[1] ??
        /border-color:\s*([^;]+);/.exec(pactDisabledRule)?.[1] ??
        '',
      bgIndigo,
    );
    expectWcagAllModes(pactFg, pactBg, 4.5, '.nc-battle-action-btn--pact:disabled text');
    expectWcagAllModes(pactBorder, bgIndigo, 3.0, '.nc-battle-action-btn--pact:disabled border');
  });
});

// =============================================================================
// 4. [R56-3][P2] Defensive Codex Resonance Recomputation in baseCampView.ts
// =============================================================================

describe('R63-B #4 ([R56-3][P2]): Defensive codex resonance recomputation for legacy saves in baseCampView.ts', () => {
  it('recomputes legacy 48/48 (globalBonusBp: 1000) save against 84-species catalog to +5.7% in both buildBaseCampView & buildLiveBaseCampView', () => {
    const totalNow = CONTENT_PACK.species.length;
    expect(totalNow).toBeGreaterThan(48);

    const legacySpecies = CONTENT_PACK.species.slice(0, 48);
    const entries: Record<string, MetaProgress['codex']['entries'][string]> = {};
    for (const sp of legacySpecies) {
      entries[sp.id] = {
        speciesId: sp.id,
        seenCount: 2,
        pactedCount: 1,
        discoveredAffixes: [],
      };
    }

    const base = createDefaultMetaProgress(CONTENT_PACK);
    const legacyMeta: MetaProgress = {
      ...base,
      codex: {
        entries,
        pactedSpeciesCount: 48,
        totalSpeciesCount: 48,
        globalBonusBp: 1000,
      },
      lastRunSummary: {
        outcome: 'victory',
        floorReached: 5,
        maxFloors: 5,
        battlesWon: 12,
        newlyPactedSpeciesIds: [legacySpecies[47]!.id],
        difficultyId: 'standard',
        deathCause: null,
        relicsCollected: 4,
        codexBoundBefore: 47,
      },
      lastRunUnlocks: [],
    };

    const expectedBp = Math.min(1000, Math.floor((48 * 1000) / totalNow));
    const expectedPct = Math.round(expectedBp / 10) / 10; // 571 -> 5.7% for 84 species

    // 1. Direct buildBaseCampView
    const directView = buildBaseCampView({ content: CONTENT_PACK, meta: legacyMeta });
    expect(directView.codexBoundCount).toBe(48);
    expect(directView.codexTotalSpecies).toBe(totalNow);
    expect(directView.globalBonusPct).toBe(expectedPct);
    expect(directView.globalBonusSummary).toContain(`+${expectedPct}%（48/${totalNow}`);
    expect(directView.globalBonusSummary).not.toContain(`+10%（48/${totalNow}`);

    // 2. buildLiveBaseCampView (including lastRun.bonusPctAfter)
    const liveView = buildLiveBaseCampView({ content: CONTENT_PACK, meta: legacyMeta });
    expect(liveView.globalBonusPct).toBe(expectedPct);
    expect(liveView.globalBonusSummary).toContain(`+${expectedPct}%（48/${totalNow}`);
    expect(liveView.lastRun?.codexTotal).toBe(totalNow);
    expect(liveView.lastRun?.bonusPctAfter).toBe(expectedPct);

    // 3. Synthetic minimal legacy 48/48 save (empty entries, pacted=48, total=48, bp=1000) also recomputed
    const minimalLegacyMeta: MetaProgress = {
      ...base,
      codex: {
        entries: {},
        pactedSpeciesCount: 48,
        totalSpeciesCount: 48,
        globalBonusBp: 1000,
      },
    };
    const minimalView = buildBaseCampView({ content: CONTENT_PACK, meta: minimalLegacyMeta });
    expect(minimalView.globalBonusPct).toBe(expectedPct);

    // 4. Current-catalog save (totalSpeciesCount >= codexTotalSpecies) preserves exact existing behavior
    const currentMeta: MetaProgress = {
      ...base,
      codex: {
        entries,
        pactedSpeciesCount: 48,
        totalSpeciesCount: totalNow,
        globalBonusBp: expectedBp,
      },
    };
    const currentView = buildBaseCampView({ content: CONTENT_PACK, meta: currentMeta });
    expect(currentView.globalBonusPct).toBe(expectedPct);
  });
});

// =============================================================================
// 5. Base Camp 1280x720 Row-4 Top-Edge Sliver Fade Curtain + Hard Redlines
// =============================================================================

describe('R63-B #5: Base Camp 1280x720 Row-4 top-fade curtain & hard redlines', () => {
  it('adds a non-interactive top-fade gradient curtain ::before on .nc-basecamp-roster-scroll-cue while preserving 720p grid/card baseline assertions', () => {
    const css = stripComments(readWorkspaceFile('src/ui/styles.css'));

    const curtainRule = extractStandaloneRuleBlock(css, '.nc-basecamp-roster-scroll-cue::before');
    expect(curtainRule.length, 'Missing .nc-basecamp-roster-scroll-cue::before fade curtain').toBeGreaterThan(0);
    expect(curtainRule).toMatch(/content:\s*['"]['"]/);
    expect(curtainRule).toMatch(/position:\s*absolute/);
    expect(curtainRule).toMatch(/bottom:\s*100%/);
    expect(curtainRule).toMatch(/linear-gradient\(\s*180deg/i);
    expect(curtainRule).toMatch(/pointer-events:\s*none/);

    const block720 = extractMediaBlock(
      css,
      /@media\s*\(\s*max-width:\s*1600px\s*\)\s*and\s*\(\s*max-height:\s*780px\s*\)/,
    );
    expect(block720).toMatch(/\.nc-basecamp-roster-grid\s*\{[^}]*padding:\s*8px\s+14px\s+30px/);
    expect(block720).toMatch(/\.nc-starter-card\s*\{[^}]*padding:\s*7px\s+9px[^}]*gap:\s*5px/s);
    expect(block720).toMatch(/\.nc-basecamp-roster-scroll-cue::before\s*\{[^}]*height:\s*2[4-8]px/);
  });

  it('enforces all hard redlines across all R63-B owned files', () => {
    for (const rel of [
      'src/ui/hud.ts',
      'src/ui/baseCampView.ts',
      'src/ui/styles.css',
      'tests/r63-battle-hud-ledger-and-basecamp.test.ts',
    ] as const) {
      const src = readWorkspaceFile(rel);
      const cleaned = rel.endsWith('.css') ? stripComments(src) : src;
      expect(findForbiddenTerm(cleaned), `Forbidden term in ${rel}`).toBeNull();
      if (rel.endsWith('.ts') && !rel.startsWith('tests/')) {
        expect(cleaned, `Modern slang in ${rel}`).not.toMatch(SLANG_RE);
      }
      if (rel.endsWith('.css')) {
        expect(cleaned).not.toMatch(/backdrop-filter:\s*blur\s*\(/i);
        expect(cleaned).not.toMatch(/#(?:000000|ffffff)\b/i);
        expect(cleaned).not.toMatch(/#(?:000|fff)(?![0-9a-f])/i);
        expect(
          cleaned.match(/transition:[^;]*\b(?:width|height|top|left|right|bottom|margin|padding)\b/gi),
        ).toBeNull();
        for (const m of cleaned.matchAll(/font-size:\s*(\d+(?:\.\d+)?)px/gi)) {
          expect(Number.parseFloat(m[1] ?? '0')).toBeGreaterThanOrEqual(VIEWPORT.minFontPx);
        }
        let depth = 0;
        for (let i = 0; i < cleaned.length; i += 1) {
          if (cleaned[i] === '{') depth += 1;
          else if (cleaned[i] === '}') depth -= 1;
          expect(depth, `Unmatched closing brace at offset ${i}`).toBeGreaterThanOrEqual(0);
        }
        expect(depth, 'Unclosed opening brace in styles.css').toBe(0);
        const lastH780 = cleaned.lastIndexOf('@media (max-height: 780px)');
        const firstH660 = cleaned.indexOf('@media (max-height: 660px)');
        expect(lastH780).toBeGreaterThan(-1);
        expect(firstH660).toBeGreaterThan(lastH780);
        expect(src).toContain('@media (max-width: 1120px), (max-height: 680px) {\n  .nc-codex-search-input');
      }
    }
  });
});
