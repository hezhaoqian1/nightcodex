/**
 * R69-B7Q Regression Suite (RED-FIRST):
 *
 * Closes:
 * 1. Audit 8c068d0e [P1-1] + Visual V1/V4:
 *    - `.nc-relic-list--overflow` removes 18px bottom mask dimming over zero-peek full visible rows
 *      (1024x640 28px single-row & 1280x720 56px 2-row caps), preserving 100% alpha=1 (WCAG AA >= 7:1)
 *      over all complete visible relic slots while keeping a 2px edge mask + high-contrast amber dashed
 *      bottom cue + amber scrollbar thumb without layout shift.
 *    - Relaxes `.nc-bottom-dock > .nc-relic-panel` up to 640px at >=1600px x >=781px (62px clear of
 *      858px `.nc-party-strip` inside 1560px dock) while preserving R69-B3 >=1440 / >=1680 baselines.
 * 2. Audit 8c068d0e [P1-2]:
 *    - Battle relic toast adds safe lower-bound width clamp (`min-width: min(180px, calc(100vw - ...))`)
 *      and `<=960px` docking so 960x640 / 800x640 never collapse to 72px or <=0px, isolates wide-short
 *      `1440x680` / `1280x680` back to full 316px width, and preserves R69-B7C 316/964/192/844 locks.
 * 3. Audit 8c068d0e [P1-3]:
 *    - Coalesces `relicList` & `synergyStrip` `scroll` events into rAF with 0 synchronous layout reads
 *      during scroll bursts, unbinds exact references + cancels pending rAF in `destroy()`, and guards
 *      `getBoundingClientRect()` on `relicList`, children, `synergyStrip`, and `lastElementChild` with `try/catch`.
 * 4. Audit 8c068d0e [P2-4]:
 *    - Eliminates conflicting dual directional arrows (`▼ 代价 ×N ▸` / `▼ 代价 ×N ▾`) on
 *      `.nc-relic-downside-badge::after` via non-directional ledger/close glyphs (`≡` / `✕`) while
 *      preserving locked `▼ 代价 ×N` textContent (`r63` / `r69-b7e`).
 * 5. Audit 8c068d0e [P2-5]:
 *    - Removes dead `.nc-entrance-skip-hint { bottom: 130px; }` inside early `@media (max-height: 660px)`
 *      and relocates it into the trailing `@media (max-height: 660px)` after `<=1120px / <=680px`.
 *    - Adds non-color CVD redundancy (`border-left-width: 3px`, `border-style: double`, `::before` `'◆ '`)
 *      to `.nc-entrance-skip-hint--boss` with WCAG AA + CVD contrast.
 * 6. @mon-boss [R100-Play-2][P2]:
 *    - Prevents duplicate boss phase suffix (`（当前 1/2 阶）（1/2阶）`) in HUD `.nc-condition-pill`
 *      while retaining live progress suffixes for non-boss conditions (including threshold-matching `%`)
 *      and preserving R45 `formatPactConditionBlockedWhisper` contract.
 */

import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('phaser', () => ({
  default: {
    Scenes: {
      Events: {
        SHUTDOWN: 'shutdown',
        DESTROY: 'destroy',
      },
    },
    Scene: class MockPhaserScene {},
  },
}));

import { findForbiddenTerm } from '../src/data/index';
import { VIEWPORT } from '../src/render/coords';
import { formatPactConditionBlockedWhisper } from '../src/scenes/ExploreScene';
import { mountHud } from '../src/ui/hud';
import { createPreviewViewModelSource } from '../src/ui/previewAdapter';
import type {
  BindingTelemetryView,
  RelicSynergyBadgeView,
  RelicSynergyTag,
  RelicView,
  UiViewModel,
} from '../src/ui/viewModel';

// =============================================================================
// CSS Parsing & WCAG 2.1 / Machado 2009 CVD Contrast Helpers
// =============================================================================

type Rgb = readonly [number, number, number];
type Rgba = readonly [number, number, number, number];

const WORKTREE_ROOT = path.resolve(import.meta.dirname, '..');

function readRepoFile(relPath: string): string {
  return fs.readFileSync(path.join(WORKTREE_ROOT, relPath), 'utf8');
}

function stripCssComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, '');
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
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

function extractMediaBlockAt(css: string, startIdx: number): string {
  if (startIdx < 0) return '';
  const open = css.indexOf('{', startIdx);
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

function extractMediaBlock(css: string, headerRe: RegExp): string {
  const m = headerRe.exec(css);
  if (!m || m.index === undefined) return '';
  return extractMediaBlockAt(css, m.index);
}

function extractLastMediaBlock(css: string, headerRe: RegExp): string {
  const flags = headerRe.flags.includes('g') ? headerRe.flags : `${headerRe.flags}g`;
  const re = new RegExp(headerRe.source, flags);
  let lastIdx = -1;
  let m: RegExpExecArray | null;
  while ((m = re.exec(css)) !== null) {
    lastIdx = m.index;
  }
  return extractMediaBlockAt(css, lastIdx);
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
  expect(match, `Missing CSS custom property ${varName}`).not.toBeNull();
  return parseHexColor(match![1]!);
}

function parseRgba(expr: string): Rgba | null {
  const m =
    /rgba\(\s*(\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)\s*,\s*(\d*(?:\.\d+)?)\s*\)/i.exec(
      expr,
    );
  if (!m) return null;
  return [
    Number.parseFloat(m[1]!),
    Number.parseFloat(m[2]!),
    Number.parseFloat(m[3]!),
    Number.parseFloat(m[4]!),
  ];
}

function compositeOver(fg: Rgb, alpha: number, bg: Rgb): Rgb {
  const a = Math.max(0, Math.min(1, alpha));
  return [
    Math.round(fg[0] * a + bg[0] * (1 - a)),
    Math.round(fg[1] * a + bg[1] * (1 - a)),
    Math.round(fg[2] * a + bg[2] * (1 - a)),
  ];
}

function linearizeChannel(c255: number): number {
  const c = c255 / 255;
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

function relativeLuminance(rgb: Rgb): number {
  return (
    0.2126 * linearizeChannel(rgb[0]) +
    0.7152 * linearizeChannel(rgb[1]) +
    0.0722 * linearizeChannel(rgb[2])
  );
}

function contrastRatio(a: Rgb, b: Rgb): number {
  const la = relativeLuminance(a);
  const lb = relativeLuminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

const PROTAN_MATRIX: readonly (readonly [number, number, number])[] = [
  [0.152286, 1.052583, -0.204868],
  [0.114503, 0.786281, 0.099216],
  [-0.003882, -0.048116, 1.051998],
];

const DEUTAN_MATRIX: readonly (readonly [number, number, number])[] = [
  [0.367322, 0.860646, -0.227968],
  [0.280085, 0.672501, 0.047413],
  [-0.01182, 0.04294, 0.968881],
];

function simulateCvd(rgb: Rgb, m: readonly (readonly [number, number, number])[]): Rgb {
  const r = rgb[0] / 255;
  const g = rgb[1] / 255;
  const b = rgb[2] / 255;
  const clamp = (v: number): number => Math.round(Math.max(0, Math.min(1, v)) * 255);
  return [
    clamp(m[0]![0] * r + m[0]![1] * g + m[0]![2] * b),
    clamp(m[1]![0] * r + m[1]![1] * g + m[1]![2] * b),
    clamp(m[2]![0] * r + m[2]![1] * g + m[2]![2] * b),
  ];
}

function expectWcagAllModes(fg: Rgb, bg: Rgb, minRatio: number, label: string): void {
  expect(contrastRatio(fg, bg), `${label} (Normal)`).toBeGreaterThanOrEqual(minRatio);
  expect(
    contrastRatio(simulateCvd(fg, PROTAN_MATRIX), simulateCvd(bg, PROTAN_MATRIX)),
    `${label} (Protanopia)`,
  ).toBeGreaterThanOrEqual(minRatio);
  expect(
    contrastRatio(simulateCvd(fg, DEUTAN_MATRIX), simulateCvd(bg, DEUTAN_MATRIX)),
    `${label} (Deuteranopia)`,
  ).toBeGreaterThanOrEqual(minRatio);
}

// =============================================================================
// Instrumented Headless Fake DOM (Tracks Layout Reads, rAFs & Throwing Rects)
// =============================================================================

interface TimelineEvent {
  readonly kind: 'read' | 'write';
  readonly op: string;
}

class DomTimeline {
  public readonly events: TimelineEvent[] = [];

  public record(kind: 'read' | 'write', op: string): void {
    this.events.push({ kind, op });
  }

  public reset(): void {
    this.events.length = 0;
  }

  public readCount(): number {
    return this.events.filter((e) => e.kind === 'read').length;
  }
}

class FakeClassList {
  constructor(private readonly el: FakeElement) {}

  private tokens(): string[] {
    return this.el.className.split(/\s+/).filter(Boolean);
  }

  public contains(token: string): boolean {
    return this.tokens().includes(token);
  }

  public add(...tokens: string[]): void {
    const parts = new Set(this.tokens());
    let changed = false;
    for (const t of tokens) {
      if (t && !parts.has(t)) {
        parts.add(t);
        changed = true;
      }
    }
    if (changed) {
      this.el.className = Array.from(parts).join(' ');
    }
  }

  public remove(...tokens: string[]): void {
    const parts = new Set(this.tokens());
    let changed = false;
    for (const t of tokens) {
      if (parts.delete(t)) {
        changed = true;
      }
    }
    if (changed) {
      this.el.className = Array.from(parts).join(' ');
    }
  }

  public toggle(token: string, force?: boolean): boolean {
    const has = this.contains(token);
    const next = force !== undefined ? force : !has;
    if (next && !has) this.add(token);
    else if (!next && has) this.remove(token);
    return next;
  }
}

class FakeStyle {
  private readonly props = new Map<string, string>();
  public setProperty(k: string, v: string): void {
    this.props.set(k, String(v));
  }
  public removeProperty(k: string): string {
    const prev = this.props.get(k) ?? '';
    this.props.delete(k);
    return prev;
  }
  public getPropertyValue(k: string): string {
    return this.props.get(k) ?? '';
  }
}

class FakeElement {
  public readonly tagName: string;
  public id = '';
  public type = '';
  public title = '';
  public width = 0;
  public height = 0;
  public scrollTop = 0;
  public scrollLeft = 0;
  public parentNode: FakeElement | null = null;
  public readonly children: FakeElement[] = [];
  public readonly dataset: Record<string, string> = {};
  public readonly attributes = new Map<string, string>();
  public readonly listeners = new Map<string, Array<(ev: unknown) => void>>();
  public readonly style = new FakeStyle();
  public readonly classList: FakeClassList;
  public throwOnRect = false;
  public customRect: {
    left: number;
    top: number;
    right: number;
    bottom: number;
    width: number;
    height: number;
  } | null = null;

  private _className = '';
  private _hidden = false;
  private _disabled = false;
  private _textContent = '';
  private _clientWidth = 0;
  private _clientHeight = 0;
  private _scrollWidth = 0;
  private _scrollHeight = 0;
  private _offsetWidth = 0;
  private _offsetLeft = 0;

  constructor(
    tag: string,
    private readonly timeline: DomTimeline,
  ) {
    this.tagName = tag.toUpperCase();
    this.classList = new FakeClassList(this);
  }

  public debugTag(): string {
    const first = this._className.split(/\s+/).find(Boolean);
    return first ? `${this.tagName.toLowerCase()}.${first}` : this.tagName.toLowerCase();
  }

  public get parentElement(): FakeElement | null {
    return this.parentNode;
  }

  public get lastElementChild(): FakeElement | null {
    return this.children.length > 0 ? this.children[this.children.length - 1]! : null;
  }

  public get className(): string {
    return this._className;
  }
  public set className(v: string) {
    const next = String(v);
    if (this._className !== next) {
      this._className = next;
      this.timeline.record('write', `${this.debugTag()}.className`);
    }
  }

  public get hidden(): boolean {
    return this._hidden;
  }
  public set hidden(v: boolean) {
    const next = Boolean(v);
    if (this._hidden !== next) {
      this._hidden = next;
      this.timeline.record('write', `${this.debugTag()}.hidden=${next}`);
    }
  }

  public get disabled(): boolean {
    return this._disabled;
  }
  public set disabled(v: boolean) {
    this._disabled = Boolean(v);
  }

  public get textContent(): string {
    if (this.children.length === 0) return this._textContent;
    return this._textContent + this.children.map((c) => c.textContent).join('');
  }
  public set textContent(v: string) {
    const next = String(v);
    if (this._textContent !== next || this.children.length > 0) {
      this._textContent = next;
      for (const c of this.children) c.parentNode = null;
      this.children.length = 0;
      this.timeline.record('write', `${this.debugTag()}.textContent`);
    }
  }

  public set clientWidth(v: number) {
    this._clientWidth = v;
  }
  public get clientWidth(): number {
    this.timeline.record('read', `${this.debugTag()}.clientWidth`);
    return this._clientWidth;
  }

  public set clientHeight(v: number) {
    this._clientHeight = v;
  }
  public get clientHeight(): number {
    this.timeline.record('read', `${this.debugTag()}.clientHeight`);
    return this._clientHeight;
  }

  public set scrollWidth(v: number) {
    this._scrollWidth = v;
  }
  public get scrollWidth(): number {
    this.timeline.record('read', `${this.debugTag()}.scrollWidth`);
    return this._scrollWidth;
  }

  public set scrollHeight(v: number) {
    this._scrollHeight = v;
  }
  public get scrollHeight(): number {
    this.timeline.record('read', `${this.debugTag()}.scrollHeight`);
    return this._scrollHeight;
  }

  public set offsetWidth(v: number) {
    this._offsetWidth = v;
  }
  public get offsetWidth(): number {
    this.timeline.record('read', `${this.debugTag()}.offsetWidth`);
    return this._offsetWidth;
  }

  public set offsetLeft(v: number) {
    this._offsetLeft = v;
  }
  public get offsetLeft(): number {
    this.timeline.record('read', `${this.debugTag()}.offsetLeft`);
    return this._offsetLeft;
  }

  public getBoundingClientRect(): {
    left: number;
    top: number;
    right: number;
    bottom: number;
    width: number;
    height: number;
  } {
    this.timeline.record('read', `${this.debugTag()}.getBoundingClientRect`);
    if (this.throwOnRect) {
      throw new Error(`Restricted DOM getBoundingClientRect on ${this.debugTag()}`);
    }
    if (this.customRect) return this.customRect;
    return {
      left: 0,
      top: 0,
      right: this._clientWidth,
      bottom: this._clientHeight,
      width: this._clientWidth,
      height: this._clientHeight,
    };
  }

  public setAttribute(name: string, value: string): void {
    this.attributes.set(name, String(value));
  }
  public getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }
  public removeAttribute(name: string): void {
    this.attributes.delete(name);
  }

  public appendChild(child: FakeElement): FakeElement {
    if (child.parentNode) child.parentNode.removeChild(child);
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
  public replaceChildren(...nodes: FakeElement[]): void {
    for (const c of this.children) c.parentNode = null;
    this.children.length = 0;
    for (const n of nodes) this.appendChild(n);
  }
  public remove(): void {
    if (this.parentNode) this.parentNode.removeChild(this);
  }
  public contains(other: unknown): boolean {
    if (other === this) return true;
    for (const c of this.children) {
      if (c.contains(other)) return true;
    }
    return false;
  }
  public closest(selector: string): FakeElement | null {
    let cur: FakeElement | null = this;
    while (cur) {
      if (selector === 'button[data-relic-id]' && cur.tagName === 'BUTTON' && cur.dataset.relicId) {
        return cur;
      }
      if (selector === 'button[data-synergy-tag]' && cur.tagName === 'BUTTON' && cur.dataset.synergyTag) {
        return cur;
      }
      cur = cur.parentNode;
    }
    return null;
  }
  public addEventListener(type: string, fn: (ev: unknown) => void): void {
    let list = this.listeners.get(type);
    if (!list) {
      list = [];
      this.listeners.set(type, list);
    }
    list.push(fn);
  }
  public removeEventListener(type: string, fn: (ev: unknown) => void): void {
    const list = this.listeners.get(type);
    if (!list) return;
    const idx = list.indexOf(fn);
    if (idx >= 0) list.splice(idx, 1);
  }
  public dispatchEvent(ev: { readonly type: string; readonly target?: unknown }): void {
    const list = this.listeners.get(ev.type);
    if (list) {
      for (const fn of [...list]) {
        fn({ target: this, preventDefault() {}, stopPropagation() {}, ...ev });
      }
    }
  }
  public click(): void {
    this.dispatchEvent({ type: 'click', target: this });
  }
  public focus(): void {}
  public blur(): void {}
  public getContext(): Record<string, unknown> {
    return {
      save() {},
      restore() {},
      scale() {},
      clearRect() {},
      fillRect() {},
      strokeRect() {},
      beginPath() {},
      closePath() {},
      moveTo() {},
      lineTo() {},
      arc() {},
      ellipse() {},
      rect() {},
      quadraticCurveTo() {},
      bezierCurveTo() {},
      fill() {},
      stroke() {},
      clip() {},
      translate() {},
      rotate() {},
      setTransform() {},
      setLineDash() {},
      drawImage() {},
      fillText() {},
      strokeText() {},
      measureText: () => ({ width: 8 }),
      createLinearGradient: () => ({ addColorStop() {} }),
      createRadialGradient: () => ({ addColorStop() {} }),
    };
  }
  public findByClass(token: string): FakeElement | null {
    if (this.classList.contains(token)) return this;
    for (const c of this.children) {
      const found = c.findByClass(token);
      if (found) return found;
    }
    return null;
  }
}

const DOM_GLOBALS = [
  'window',
  'document',
  'Node',
  'Element',
  'HTMLElement',
  'HTMLButtonElement',
  'HTMLCanvasElement',
] as const;

interface InstalledFakeDom {
  readonly host: FakeElement;
  readonly timeline: DomTimeline;
  readonly pendingRafs: Map<number, FrameRequestCallback>;
  readonly cancelledRafIds: number[];
  dispatchWindowResize(): void;
  flushRafs(): number;
  restore(): void;
}

let activeDom: InstalledFakeDom | null = null;

afterEach(() => {
  activeDom?.restore();
  activeDom = null;
});

function installFakeDom(innerWidth = 1280, innerHeight = 720): InstalledFakeDom {
  const saved = new Map<string, PropertyDescriptor | undefined>();
  for (const key of DOM_GLOBALS) {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  }

  const timeline = new DomTimeline();
  const host = new FakeElement('div', timeline);
  const pendingRafs = new Map<number, FrameRequestCallback>();
  const cancelledRafIds: number[] = [];
  const winListeners = new Map<string, Array<(ev: unknown) => void>>();
  let nextRafId = 1;

  const doc = {
    activeElement: null as FakeElement | null,
    createElement: (tag: string) => new FakeElement(tag, timeline),
    addEventListener() {},
    removeEventListener() {},
  };

  const win = {
    innerWidth,
    innerHeight,
    devicePixelRatio: 1,
    addEventListener(type: string, fn: (ev: unknown) => void) {
      let list = winListeners.get(type);
      if (!list) {
        list = [];
        winListeners.set(type, list);
      }
      list.push(fn);
    },
    removeEventListener(type: string, fn: (ev: unknown) => void) {
      const list = winListeners.get(type);
      if (!list) return;
      const idx = list.indexOf(fn);
      if (idx >= 0) list.splice(idx, 1);
    },
    matchMedia: () => ({ matches: false }),
    requestAnimationFrame(cb: FrameRequestCallback): number {
      const id = nextRafId++;
      pendingRafs.set(id, cb);
      return id;
    },
    cancelAnimationFrame(id: number): void {
      if (pendingRafs.delete(id)) cancelledRafIds.push(id);
    },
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
    timeline,
    pendingRafs,
    cancelledRafIds,
    dispatchWindowResize() {
      const list = winListeners.get('resize');
      if (list) {
        for (const fn of [...list]) fn({});
      }
    },
    flushRafs() {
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
    },
    restore() {
      for (const key of DOM_GLOBALS) {
        const desc = saved.get(key);
        if (desc) Object.defineProperty(globalThis, key, desc);
        else delete (globalThis as Record<string, unknown>)[key];
      }
    },
  };
}

function makeRelics(count: number): RelicView[] {
  const categories = ['combat', 'dungeon', 'pact'] as const;
  return Array.from({ length: count }, (_, idx) => ({
    id: `r69_b7q_relic_${idx}`,
    name: `夜谱遗物${idx + 1}`,
    category: categories[idx % categories.length]!,
    upside: `伤害提升 +${6 + idx}%`,
    downside: idx % 2 === 0 ? `承受伤害提高 +${5 + idx}%` : '无额外代价',
    charges: null,
    active: true,
  }));
}

function makeSynergies(count: number): RelicSynergyBadgeView[] {
  const tags: readonly RelicSynergyTag[] = ['corrode', 'seal', 'echo', 'ember', 'bond', 'sustain'];
  const labels = ['蚀渊', '刻印', '幽鸣', '残薪', '灵契', '续命'];
  return Array.from({ length: count }, (_, idx) => ({
    tag: tags[idx % tags.length]!,
    label: labels[idx % labels.length]!,
    count: 2,
    tier: 1 as const,
    nextThreshold: 3 as const,
    pillLabel: `✦ ${labels[idx % labels.length]!} 2件`,
    activeBonusSummary: '增益 +8%',
    nextBonusSummary: '极鸣 +16%',
    tooltip: '共鸣说明',
  }));
}

// =============================================================================
// 1. Audit 8c068d0e [P1-1] + Visual V1/V4: Relic Overflow Mask & >=1600px Width
// =============================================================================

describe('R69-B7Q Item 1 (8c068d0e [P1-1] + Visual V1/V4): .nc-relic-list--overflow zero full-row dimming & >=1600px relic panel breathing room', () => {
  it('bounds .nc-relic-list--overflow bottom mask to <= 4px edge (alpha=1 over full visible rows at 28px/56px/58px), adds dashed amber bottom indicator + amber thumb without layout shift', () => {
    const css = stripCssComments(readRepoFile('src/ui/styles.css'));
    const bgPanel = resolveCssHexVar(css, '--nc-bg-panel');
    const bgIndigo = resolveCssHexVar(css, '--nc-bg-indigo');
    const inkDeep = resolveCssHexVar(css, '--nc-ink-deep');
    const textPrimary = resolveCssHexVar(css, '--nc-text-primary');
    const textSecondary = resolveCssHexVar(css, '--nc-text-secondary');
    const amberPrimary = resolveCssHexVar(css, '--nc-amber-primary');

    const baseList = extractStandaloneRuleBlock(css, '.nc-relic-list');
    expect(baseList).toMatch(/border-bottom:\s*1px\s+solid\s+transparent/);
    expect(baseList).toMatch(/padding:\s*2px\s+4px\s+1px\s+2px/);

    // [R1-P1-1] Verify <=780px and <=1120px/<=680px keep padding-bottom: 1px so 1px border-bottom preserves exact 28px/56px border-box budgets (0px phantom scrollbar)
    const h780Block = extractMediaBlock(css, /@media\s*\(\s*max-height:\s*780px\s*\)/);
    expect(h780Block).toMatch(/\.nc-relic-list\s*\{[^}]*padding:\s*2px\s+4px\s+1px\s+2px/);
    expect(h780Block).not.toMatch(/\.nc-relic-list\s*\{[^}]*padding:\s*2px\s+4px\s+2px\s+2px/);
    const compact1120Idx = css.lastIndexOf('@media (max-width: 1120px), (max-height: 680px)');
    const compact1120Block = extractMediaBlockAt(css, compact1120Idx);
    expect(compact1120Block).toMatch(/\.nc-relic-list\s*\{[^}]*padding:\s*2px\s+4px\s+1px\s+2px/);
    expect(compact1120Block).not.toMatch(/\.nc-relic-list\s*\{[^}]*padding:\s*2px\s+4px\s+2px\s+2px/);

    const overflowRule = extractStandaloneRuleBlock(css, '.nc-relic-list--overflow');
    expect(overflowRule.length, 'Missing .nc-relic-list--overflow rule').toBeGreaterThan(0);

    // Must keep 180deg mask-image syntax for r69-b7e compatibility, without padding-bottom mutation
    expect(overflowRule).toMatch(/mask-image:\s*linear-gradient\(\s*180deg/i);
    expect(overflowRule).toMatch(/-webkit-mask-image:\s*linear-gradient\(\s*180deg/i);
    expect(overflowRule).not.toMatch(/padding-bottom:/);

    // Mask fade start MUST be within bottom 4px (NEVER 18px cutting into 28px 640p or 56px 720p full visible rows!)
    const maskStopMatch =
      /(?:^|[;\s])mask-image:\s*linear-gradient\(\s*180deg\s*,[^,]+calc\(\s*100%\s*-\s*(\d+(?:\.\d+)?)px\s*\)\s*,\s*rgba\(\s*14\s*,\s*20\s*,\s*34\s*,\s*(\d*(?:\.\d+)?)\s*\)\s*100%\s*\)/i.exec(
        overflowRule,
      );
    expect(maskStopMatch, 'Expected explicit calc(100% - Npx) -> rgba(14,20,34,alpha) mask gradient').not.toBeNull();
    const fadePx = Number.parseFloat(maskStopMatch![1]!);
    const endAlpha = Number.parseFloat(maskStopMatch![2]!);
    expect(fadePx, 'Mask fade must stay inside bottom <= 4px whitespace edge so full rows keep alpha=1').toBeLessThanOrEqual(4);
    expect(endAlpha, 'Mask bottom edge alpha must stay gentle (>= 0.72)').toBeGreaterThanOrEqual(0.72);

    // Geometry proof across 1024x640 (28px, 1 row y=2..26px) & 1280x720 (56px, 2 rows y=30..54px):
    // Every visible relic slot text (ends at height - 7px) and slot bottom border (height - 2px) sits ABOVE (height - fadePx) => alpha = 1.0!
    for (const capH of [28, 56, 58, 76] as const) {
      const fadeStartY = capH - fadePx;
      const lastFullSlotBottomY = capH === 76 ? 64 : capH === 58 ? 54 : capH - 2;
      expect(fadeStartY, `At ${capH}px cap, fade starts at ${fadeStartY}px which must not clip slot bottom ${lastFullSlotBottomY}px`).toBeGreaterThanOrEqual(
        lastFullSlotBottomY,
      );
      // Full-alpha WCAG AA >= 7.0:1 text contrast on slot surface
      expectWcagAllModes(textPrimary, bgIndigo, 7.0, `Relic slot primary text at ${capH}px`);
      expectWcagAllModes(textSecondary, bgIndigo, 7.0, `Relic slot secondary text at ${capH}px`);
    }

    // High-contrast amber dashed bottom border cue (>= 3.0:1 UI contrast even through endAlpha)
    const borderMatch = /border-bottom:\s*1px\s+dashed\s+([^;]+);/i.exec(overflowRule);
    expect(borderMatch, 'Missing dashed amber border-bottom cue on .nc-relic-list--overflow').not.toBeNull();
    const borderRgba = parseRgba(borderMatch![1]!);
    expect(borderRgba, 'Expected rgba(...) dashed amber border color').not.toBeNull();
    const effectiveBorder = compositeOver(
      [borderRgba![0], borderRgba![1], borderRgba![2]],
      borderRgba![3] * endAlpha,
      bgPanel,
    );
    expectWcagAllModes(effectiveBorder, bgPanel, 3.0, '.nc-relic-list--overflow dashed bottom edge');

    // High-contrast amber scrollbar thumb for overflowing relic list
    expect(overflowRule).toMatch(/scrollbar-color:\s*var\(--nc-amber-primary\)\s+var\(--nc-ink-deep\)/);
    const thumbRule = extractStandaloneRuleBlock(css, '.nc-relic-list--overflow::-webkit-scrollbar-thumb');
    expect(thumbRule).toMatch(/background:\s*var\(--nc-amber-primary\)/);
    expectWcagAllModes(amberPrimary, inkDeep, 4.5, '.nc-relic-list--overflow scrollbar thumb');
  });

  it('widens .nc-bottom-dock > .nc-relic-panel to 640px at >=1600px x >=781px with 62px clearance against 858px party strip while keeping R69-B3 baselines intact', () => {
    const css = stripCssComments(readRepoFile('src/ui/styles.css'));
    const wideBlock = extractMediaBlock(
      css,
      /@media\s*\(\s*min-width:\s*1600px\s*\)\s*and\s*\(\s*min-height:\s*781px\s*\)/,
    );
    expect(wideBlock.length, 'Missing @media (min-width: 1600px) and (min-height: 781px) block').toBeGreaterThan(0);

    const panelRule = extractStandaloneRuleBlock(wideBlock, '.nc-bottom-dock > .nc-relic-panel');
    expect(panelRule).toMatch(/min-width:\s*260px/);
    expect(panelRule).toMatch(/max-width:\s*min\(\s*640px\s*,\s*calc\(\s*100%\s*-\s*876px\s*\)\s*\)/);

    const emptyRule = extractStandaloneRuleBlock(
      wideBlock,
      '.nc-bottom-dock > .nc-relic-panel.nc-relic-panel--empty',
    );
    expect(emptyRule).toMatch(/min-width:\s*auto/);

    // Geometry proof inside 1560px centered bottom dock at 1920x1080 & 1680x940:
    // Party strip = 278*3 + 12*2 = 858px; relic panel = min(640, 1560 - 876) = 640px; gap = 1560 - 858 - 640 = 62px!
    const partyW1080 = 278 * 3 + 12 * 2;
    const relicW1080 = Math.min(640, 1560 - 876);
    expect(relicW1080).toBe(640);
    expect(1560 - partyW1080 - relicW1080).toBe(62);
  });
});

// =============================================================================
// 2. Audit 8c068d0e [P1-2]: Battle Relic Toast Min-Width Floor & Wide-Short Isolation
// =============================================================================

describe('R69-B7Q Item 2 (8c068d0e [P1-2]): Battle relic toast lower-bound width clamp & wide-short 1440x680 isolation', () => {
  it('prevents battle relic toast collapse at 960x640 & 800x640, restores 316px at 1440x680, and preserves R69-B7C 316/964/192/844 locks', () => {
    const css = stripCssComments(readRepoFile('src/ui/styles.css'));
    const selector = '.nc-relic-toast-layer--battle:not(.nc-relic-toast-layer--victory) > .nc-relic-toast';

    // 1. Base rule retains 316px/964px AND adds min-width floor
    const baseRule = extractStandaloneRuleBlock(css, selector);
    expect(baseRule).toMatch(/width:\s*min\(\s*316px\s*,\s*calc\(\s*100vw\s*-\s*964px\s*\)\s*\)/);
    expect(baseRule).toMatch(/min-width:\s*min\(\s*180px\s*,\s*calc\(\s*100vw\s*-\s*32px\s*\)\s*\)/);

    // 2. Compact (<=1240px / <=680px) retains 192px/844px AND adds min-width: min(180px, calc(100vw - 24px))
    const compactBlock = extractMediaBlock(
      css,
      /@media\s*\(\s*max-width:\s*1240px\s*\)\s*,\s*\(\s*max-height:\s*680px\s*\)/,
    );
    const compactRule = extractStandaloneRuleBlock(compactBlock, selector);
    expect(compactRule).toMatch(/width:\s*min\(\s*192px\s*,\s*calc\(\s*100vw\s*-\s*844px\s*\)\s*\)/);
    expect(compactRule).toMatch(/min-width:\s*min\(\s*180px\s*,\s*calc\(\s*100vw\s*-\s*24px\s*\)\s*\)/);

    // 3. Wide-short (>=1241px x <=680px) appears AFTER compact block & restores full 316px width (1440x680 / 1280x680)
    const compactIdx = css.search(/@media\s*\(\s*max-width:\s*1240px\s*\)\s*,\s*\(\s*max-height:\s*680px\s*\)/);
    const wideShortRe = /@media\s*\(\s*min-width:\s*1241px\s*\)\s*and\s*\(\s*max-height:\s*680px\s*\)/;
    const wideShortIdx = css.search(wideShortRe);
    expect(wideShortIdx, 'Missing @media (min-width: 1241px) and (max-height: 680px) wide-short restoration').toBeGreaterThan(compactIdx);
    const wideShortBlock = extractMediaBlock(css, wideShortRe);
    const wideShortRule = extractStandaloneRuleBlock(wideShortBlock, selector);
    expect(wideShortRule).toMatch(/width:\s*min\(\s*316px\s*,\s*calc\(\s*100vw\s*-\s*964px\s*\)\s*\)/);

    // 4. Narrow <=960px stays strictly monotonic at min(180px, calc(100vw - 24px)) -> 12px Boss HUD clearance across 800..1024px
    const narrowBlock = extractLastMediaBlock(css, /@media\s*\(\s*max-width:\s*960px\s*\)/);
    const narrowRule = extractStandaloneRuleBlock(narrowBlock, selector);
    expect(narrowRule).toMatch(/width:\s*min\(\s*180px\s*,\s*calc\(\s*100vw\s*-\s*24px\s*\)\s*\)/);

    // Geometry proofs across 800x640, 916x640, 960x640, 1024x640, 1280x680, 1440x680:
    const calcCompactW = (vw: number): number =>
      Math.max(Math.min(180, vw - 24), Math.min(192, vw - 844));
    const calcNarrowW = (vw: number): number => Math.min(180, vw - 24);
    expect(calcNarrowW(800)).toBe(180);
    expect(calcNarrowW(916)).toBe(180);
    expect(calcNarrowW(960)).toBe(180);
    expect(192 - calcNarrowW(960)).toBe(12);
    expect(calcCompactW(1000)).toBe(180);
    expect(calcCompactW(1024)).toBe(180);
    expect(Math.min(316, 1280 - 964)).toBe(316);
    expect(Math.min(316, 1440 - 964)).toBe(316);
  });
});

// =============================================================================
// 3. Audit 8c068d0e [P1-3]: Scroll rAF Coalescing & getBoundingClientRect try/catch
// =============================================================================

describe('R69-B7Q Item 3 (8c068d0e [P1-3]): rAF-coalesced scroll overflow sync & defensive getBoundingClientRect try/catch', () => {
  it('performs 0 synchronous layout reads across burst scroll events on relicList & synergyStrip, coalesces into 1 rAF, cleans up on destroy(), and survives throwing getBoundingClientRect stubs', () => {
    activeDom = installFakeDom(1280, 720);
    const hud = mountHud(activeDom.host as unknown as HTMLElement, {});
    const relicList = activeDom.host.findByClass('nc-relic-list')!;
    const overflowCue = activeDom.host.findByClass('nc-relic-overflow-cue')!;
    const synergyStrip = activeDom.host.findByClass('nc-synergy-strip')!;

    try {
      const baseExplore = createPreviewViewModelSource('dungeon').getSnapshot();
      const vm: UiViewModel = {
        ...baseExplore,
        relics: makeRelics(14),
        relicSynergies: makeSynergies(6),
      };

      // Configure measurable layout for both containers
      relicList.clientHeight = 56;
      relicList.scrollHeight = 168;
      relicList.scrollTop = 0;
      relicList.customRect = { left: 0, top: 0, right: 360, bottom: 56, width: 360, height: 56 };

      synergyStrip.clientWidth = 300;
      synergyStrip.scrollWidth = 440;
      synergyStrip.scrollLeft = 0;
      synergyStrip.customRect = { left: 0, top: 0, right: 300, bottom: 24, width: 300, height: 24 };

      hud.update(vm, { isPreview: false });
      for (let i = 0; i < relicList.children.length; i += 1) {
        const row = Math.floor(i / 4);
        const top = 2 + row * 28;
        relicList.children[i]!.customRect = {
          left: (i % 4) * 85,
          top,
          right: (i % 4) * 85 + 80,
          bottom: top + 24,
          width: 80,
          height: 24,
        };
      }
      const lastPill = synergyStrip.lastElementChild!;
      lastPill.customRect = { left: 380, top: 0, right: 440, bottom: 20, width: 60, height: 20 };

      activeDom.flushRafs();
      expect(relicList.classList.contains('nc-relic-list--overflow')).toBe(true);
      expect(overflowCue.hidden).toBe(false);
      expect(synergyStrip.classList.contains('nc-synergy-strip--overflow')).toBe(true);

      // (a0) [R1-P1-2] Mid-scroll within overflow state MUST NOT overwrite authoritative cue count with ratio estimate (+6 -> +9 flicker)
      expect(overflowCue.textContent).toBe('▾ +6 可滚');
      activeDom.timeline.reset();
      relicList.scrollTop = 8;
      relicList.dispatchEvent({ type: 'scroll', target: relicList });
      expect(overflowCue.textContent, 'Mid-scroll must NOT flicker estimated hidden count before rAF').toBe('▾ +6 可滚');
      expect(activeDom.timeline.readCount()).toBe(0);
      expect(activeDom.pendingRafs.size).toBe(1);

      // (a) Burst of 12 scroll events on relicList:
      //     MUST do 0 synchronous layout reads (no getBoundingClientRect / clientHeight / scrollHeight)
      //     AND coalesce into 1 single pending rAF while updating scroll-bottom state cleanly!
      activeDom.timeline.reset();
      for (let step = 1; step <= 12; step += 1) {
        relicList.scrollTop = step === 12 ? 112 : step * 8;
        relicList.dispatchEvent({ type: 'scroll', target: relicList });
      }
      expect(
        activeDom.timeline.readCount(),
        `relicList scroll burst performed sync layout reads: ${activeDom.timeline.events.map((e) => `${e.kind}:${e.op}`).join(', ')}`,
      ).toBe(0);
      expect(activeDom.pendingRafs.size).toBe(1);
      expect(relicList.classList.contains('nc-relic-list--overflow')).toBe(false);
      expect(overflowCue.hidden).toBe(true);

      // Flush rAF -> runs authoritative measurement once cleanly
      activeDom.flushRafs();
      expect(relicList.classList.contains('nc-relic-list--overflow')).toBe(false);

      // (b) Burst of 12 scroll events on synergyStrip:
      //     MUST do 0 synchronous layout reads and coalesce into 1 single pending rAF!
      activeDom.timeline.reset();
      for (let step = 1; step <= 12; step += 1) {
        synergyStrip.scrollLeft = step === 12 ? 140 : step * 10;
        lastPill.customRect = {
          left: 380 - synergyStrip.scrollLeft,
          top: 0,
          right: 440 - synergyStrip.scrollLeft,
          bottom: 20,
          width: 60,
          height: 20,
        };
        synergyStrip.dispatchEvent({ type: 'scroll', target: synergyStrip });
      }
      expect(
        activeDom.timeline.readCount(),
        `synergyStrip scroll burst performed sync layout reads: ${activeDom.timeline.events.map((e) => `${e.kind}:${e.op}`).join(', ')}`,
      ).toBe(0);
      expect(activeDom.pendingRafs.size).toBe(1);
      expect(synergyStrip.classList.contains('nc-synergy-strip--overflow')).toBe(false);

      activeDom.flushRafs();
      expect(synergyStrip.classList.contains('nc-synergy-strip--overflow')).toBe(false);

      // (c) Throwing getBoundingClientRect on relicList, child, and synergyStrip MUST NOT throw!
      relicList.scrollTop = 0;
      relicList.throwOnRect = true;
      relicList.dispatchEvent({ type: 'scroll', target: relicList });
      expect(() => activeDom!.flushRafs()).not.toThrow();
      expect(relicList.classList.contains('nc-relic-list--overflow')).toBe(true);

      relicList.throwOnRect = false;
      relicList.children[0]!.throwOnRect = true;
      relicList.children[5]!.throwOnRect = true;
      relicList.dispatchEvent({ type: 'scroll', target: relicList });
      expect(() => activeDom!.flushRafs()).not.toThrow();
      expect(relicList.classList.contains('nc-relic-list--overflow')).toBe(true);

      synergyStrip.scrollLeft = 0;
      synergyStrip.throwOnRect = true;
      synergyStrip.dispatchEvent({ type: 'scroll', target: synergyStrip });
      expect(() => activeDom!.flushRafs()).not.toThrow();
      expect(synergyStrip.classList.contains('nc-synergy-strip--overflow')).toBe(true);
      synergyStrip.throwOnRect = false;

      // (d) Pending scroll rAF is cancelled on destroy() and scroll listeners are unbound cleanly
      relicList.dispatchEvent({ type: 'scroll', target: relicList });
      synergyStrip.dispatchEvent({ type: 'scroll', target: synergyStrip });
      expect(activeDom.pendingRafs.size).toBe(1);
    } finally {
      hud.destroy();
    }

    expect(activeDom.pendingRafs.size).toBe(0);
    expect(activeDom.cancelledRafIds.length).toBeGreaterThan(0);

    // Post-destroy scroll events on detached nodes perform 0 reads, 0 writes, and schedule 0 rAFs
    activeDom.timeline.reset();
    relicList.dispatchEvent({ type: 'scroll', target: relicList });
    synergyStrip.dispatchEvent({ type: 'scroll', target: synergyStrip });
    expect(activeDom.pendingRafs.size).toBe(0);
    expect(activeDom.timeline.events).toHaveLength(0);
  });
});

// =============================================================================
// 4. Audit 8c068d0e [P2-4]: .nc-relic-downside-badge Zero Conflicting Arrows
// =============================================================================

describe('R69-B7Q Item 4 (8c068d0e [P2-4]): .nc-relic-downside-badge eliminates conflicting ▼ ... ▸ dual arrows', () => {
  it('replaces directional ▸/▾ triangles in ::after with non-directional ledger/close glyphs while preserving locked ▼ 代价 ×N textContent', () => {
    const css = stripCssComments(readRepoFile('src/ui/styles.css'));
    const collapsedAfter = extractStandaloneRuleBlock(css, '.nc-relic-downside-badge::after');
    const expandedAfter = extractStandaloneRuleBlock(
      css,
      '.nc-relic-downside-badge[aria-expanded="true"]::after',
    );
    expect(collapsedAfter.length, 'Missing .nc-relic-downside-badge::after rule').toBeGreaterThan(0);
    expect(
      expandedAfter.length,
      'Missing .nc-relic-downside-badge[aria-expanded="true"]::after rule',
    ).toBeGreaterThan(0);

    // Must NOT use conflicting directional triangles (▸ / ▾ / ▶ / ▼ / ▲ / ▴)
    expect(collapsedAfter).not.toMatch(/[▸▾▶▼▲▴]/);
    expect(expandedAfter).not.toMatch(/[▸▾▶▼▲▴]/);

    // Collapsed and expanded glyphs must be non-empty and visually distinct for CVD
    const collapsedContent = /content:\s*['"]([^'"]+)['"]/.exec(collapsedAfter)?.[1] ?? '';
    const expandedContent = /content:\s*['"]([^'"]+)['"]/.exec(expandedAfter)?.[1] ?? '';
    expect(collapsedContent.length).toBeGreaterThan(0);
    expect(expandedContent.length).toBeGreaterThan(0);
    expect(collapsedContent).not.toBe(expandedContent);

    // Runtime check: textContent remains locked ▼ 代价 ×N and aria-expanded toggles cleanly
    activeDom = installFakeDom(1280, 720);
    const hud = mountHud(activeDom.host as unknown as HTMLElement, {});
    try {
      const baseVm = createPreviewViewModelSource('dungeon').getSnapshot();
      hud.update({ ...baseVm, relics: makeRelics(4) }, { isPreview: false });
      const badge = activeDom.host.findByClass('nc-relic-downside-badge')!;
      expect(badge.hidden).toBe(false);
      expect(badge.textContent).toBe('▼ 代价 ×2');
      expect(badge.getAttribute('aria-expanded')).toBe('false');

      badge.click();
      expect(badge.getAttribute('aria-expanded')).toBe('true');

      badge.click();
      expect(badge.getAttribute('aria-expanded')).toBe('false');
    } finally {
      hud.destroy();
    }
  });
});

// =============================================================================
// 5. Audit 8c068d0e [P2-5]: .nc-entrance-skip-hint Dead Code Removal & Boss CVD
// =============================================================================

describe('R69-B7Q Item 5 (8c068d0e [P2-5]): .nc-entrance-skip-hint <=660px cascade & --boss non-color CVD redundancy', () => {
  it('moves .nc-entrance-skip-hint { bottom: 130px; } into trailing @media (max-height: 660px) after <=1120px/<=680px and adds double border + ◆ glyph to --boss', () => {
    const css = stripCssComments(readRepoFile('src/ui/styles.css'));
    const bgAbyss = resolveCssHexVar(css, '--nc-bg-abyss');
    const textPrimary = resolveCssHexVar(css, '--nc-text-primary');
    const dangerCoral = resolveCssHexVar(css, '--nc-danger-coral');

    // 1. Early @media (max-height: 660px) must NOT retain dead .nc-entrance-skip-hint rule
    const first660Idx = css.indexOf('@media (max-height: 660px)');
    const last1120Idx = css.lastIndexOf('@media (max-width: 1120px), (max-height: 680px)');
    const last660Idx = css.lastIndexOf('@media (max-height: 660px)');
    const last780Idx = css.lastIndexOf('@media (max-height: 780px)');

    expect(last780Idx).toBeGreaterThan(-1);
    expect(first660Idx).toBeGreaterThan(last780Idx);
    expect(last1120Idx).toBeGreaterThan(first660Idx);
    expect(last660Idx).toBeGreaterThan(last1120Idx);

    const first660Block = extractMediaBlockAt(css, first660Idx);
    expect(
      extractStandaloneRuleBlock(first660Block, '.nc-entrance-skip-hint'),
      'Dead .nc-entrance-skip-hint rule must be removed from early @media (max-height: 660px)',
    ).toBe('');

    const trailing660Block = extractMediaBlockAt(css, last660Idx);
    const trailingSkipRule = extractStandaloneRuleBlock(trailing660Block, '.nc-entrance-skip-hint');
    expect(trailingSkipRule).toMatch(/bottom:\s*130px/);

    // 2. .nc-entrance-skip-hint--boss provides non-color CVD redundancy (border-left-style: double, border-left-width: 3px, ::before ◆) & compact max-width >= 212px
    const bossRule = extractStandaloneRuleBlock(css, '.nc-entrance-skip-hint--boss');
    expect(bossRule).toMatch(/border-left-width:\s*3px/);
    expect(bossRule).toMatch(/border-left-style:\s*double/);

    const compact1120Block = extractMediaBlockAt(css, last1120Idx);
    const compactSkipRule = extractStandaloneRuleBlock(compact1120Block, '.nc-entrance-skip-hint');
    expect(compactSkipRule).toMatch(/max-width:\s*212px/);

    const bossBefore = extractStandaloneRuleBlock(css, '.nc-entrance-skip-hint--boss::before');
    expect(bossBefore.length, 'Missing .nc-entrance-skip-hint--boss::before non-color glyph').toBeGreaterThan(0);
    expect(bossBefore).toMatch(/content:\s*['"]◆\s*['"]/);

    // WCAG AA + CVD contrast on boss skip hint surface rgba(14, 20, 34, 0.94) over abyss
    const bossSurface = compositeOver([14, 20, 34], 0.94, bgAbyss);
    expectWcagAllModes(textPrimary, bossSurface, 4.5, '.nc-entrance-skip-hint--boss text');
    expectWcagAllModes(dangerCoral, bossSurface, 4.5, '.nc-entrance-skip-hint--boss ◆ glyph');
  });
});

// =============================================================================
// 6. @mon-boss [R100-Play-2][P2]: Eliminate Boss Phase Duplicate Suffix in HUD
// =============================================================================

describe('R69-B7Q Item 6 (@mon-boss [R100-Play-2][P2]): HUD .nc-condition-pill eliminates duplicate boss phase suffix', () => {
  it('omits duplicate （1/2阶） when bondConditionLabel already contains （当前 1/2 阶） or (1/2阶), preserves non-boss progress suffixes & R45 whisper contract', () => {
    activeDom = installFakeDom(1280, 720);
    const hud = mountHud(activeDom.host as unknown as HTMLElement, {});

    try {
      const baseBattle = createPreviewViewModelSource('battle').getSnapshot();
      const baseBinding = baseBattle.battle!.binding!;
      const condPill = activeDom.host.findByClass('nc-condition-pill')!;

      const renderBindingCase = (patch: Partial<BindingTelemetryView>): string => {
        hud.update(
          {
            ...baseBattle,
            battle: {
              ...baseBattle.battle!,
              binding: {
                ...baseBinding,
                ...patch,
              },
            },
          },
          { isPreview: false },
        );
        return condPill.textContent;
      };

      // 1. Boss 2-phase lock -> MUST NOT duplicate （1/2阶）
      const boss2Text = renderBindingCase({
        bondConditionLabel: '需先将镇守压入终阶（当前 1/2 阶）',
        bondConditionProgress: '1/2阶',
        conditionMet: false,
      });
      expect(boss2Text).toBe('✕ 未满足：需先将镇守压入终阶（当前 1/2 阶）');
      expect(boss2Text).not.toContain('（1/2阶）');

      // 2. Boss 3-phase lock -> MUST NOT duplicate （2/3阶）
      const boss3Text = renderBindingCase({
        bondConditionLabel: '需先将镇守压入终阶（当前 2/3 阶）',
        bondConditionProgress: '2/3阶',
        conditionMet: false,
      });
      expect(boss3Text).toBe('✕ 未满足：需先将镇守压入终阶（当前 2/3 阶）');
      expect(boss3Text).not.toContain('（2/3阶）');

      // 3. Halfwidth parens variant (1/2阶) -> MUST NOT duplicate
      const halfwidthText = renderBindingCase({
        bondConditionLabel: '需先将镇守压入终阶(1/2阶)',
        bondConditionProgress: '1/2阶',
        conditionMet: false,
      });
      expect(halfwidthText).toBe('✕ 未满足：需先将镇守压入终阶(1/2阶)');
      expect(halfwidthText).not.toContain('（1/2阶）');

      // 4. Non-boss conditions MUST still append live progress suffix cleanly
      expect(
        renderBindingCase({
          bondConditionLabel: '需以五行克制命中 2 次',
          bondConditionProgress: '1/2',
          conditionMet: false,
        }),
      ).toBe('✕ 未满足：需以五行克制命中 2 次（1/2）');

      // Edge case: hp_below_pct where current HP equals threshold (50%) MUST still append （50%）
      expect(
        renderBindingCase({
          bondConditionLabel: '需将目标生命压至 50% 以下',
          bondConditionProgress: '50%',
          conditionMet: false,
        }),
      ).toBe('✕ 未满足：需将目标生命压至 50% 以下（50%）');

      expect(
        renderBindingCase({
          bondConditionLabel: '需先清除场上随从',
          bondConditionProgress: '余 1 随从',
          conditionMet: false,
        }),
      ).toBe('✕ 未满足：需先清除场上随从（余 1 随从）');

      // [R103 #9] Composite label containing phase tag + distinct non-phase progress MUST NOT swallow non-phase progress
      expect(
        renderBindingCase({
          bondConditionLabel: '需先进入二阶（当前 1/2 阶）并施弱',
          bondConditionProgress: '虚弱 1/3',
          conditionMet: false,
        }),
      ).toBe('✕ 未满足：需先进入二阶（当前 1/2 阶）并施弱（虚弱 1/3）');

      // 5. R45 formatPactConditionBlockedWhisper contract stays 100% intact
      const phaseWhisper = formatPactConditionBlockedWhisper('#360 尚未满足稀有结契条件', {
        ...baseBinding,
        targetName: '深渊蚀主',
        bondConditionLabel: '需先将镇守压入终阶（当前 1/2 阶）',
        bondConditionProgress: '1/2阶',
        conditionMet: false,
      });
      expect(phaseWhisper).toBe(
        '#360 尚未满足稀有结契条件 · 深渊蚀主：需先将镇守压入终阶（当前 1/2 阶）',
      );
      expect(phaseWhisper).not.toContain('（1/2阶）');
    } finally {
      hud.destroy();
    }
  });
});

// =============================================================================
// 7. Strict CSS & Source Redlines
// =============================================================================

describe('R69-B7Q Hard Redlines', () => {
  it('enforces balanced CSS braces, >= 12px font floor, zero 100vh / pure black-white / blur / forbidden terms across owned files', () => {
    const rawCss = readRepoFile('src/ui/styles.css');
    const css = stripCssComments(rawCss);

    expect(css).not.toMatch(/\b100vh\b/i);
    expect(css).not.toMatch(/#(?:000000|ffffff)\b/i);
    expect(css).not.toMatch(/#(?:000|fff)(?![0-9a-f])/i);
    expect(css).not.toMatch(/\bblur\s*\(/i);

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

    for (const rel of [
      'src/ui/styles.css',
      'src/ui/hud.ts',
      'tests/r69-b7q-audit-p1-and-hud-polish.test.ts',
    ] as const) {
      expect(findForbiddenTerm(readRepoFile(rel)), `Forbidden term in ${rel}`).toBeNull();
    }
  });
});
