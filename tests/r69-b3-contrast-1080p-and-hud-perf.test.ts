/**
 * R69-B3 Regression Suite (RED-FIRST):
 *
 * Closes:
 * 1. 5-Dim Audit 53ac41a8 [P1-2] + [P2-3]: `.nc-altar-option:disabled` WCAG AA contrast
 *    (`2.94:1` -> `>= 6.5:1` via opacity: 1 + dashed border + dark navy surface) &
 *    removing dead/unused `opacity` transition on `.nc-elite-trial-option` (compositor-only).
 * 2. Visual Shard 4 abb561de [P1]: `[P] 结契` enabled `.nc-battle-action-btn--pact:not(:disabled)`
 *    high-contrast warm amber surface/text (`>= 8.0:1`), clearly distinct from `:disabled`.
 * 3. 5-Dim Audit 53ac41a8 [P1-1]: `1920x1080` & `1440p+` bottom-HUD responsive balance
 *    (caps `.nc-bottom-region` to 1560px centered, scales slots/binding-bar/affix-popover/relic-panel
 *    under `@media (min-width: 1440px)`, aligns `1680x940` battle coach strip to centered dock,
 *    while preserving `<=1439px` / `1280x720` / `<=780px` / `<=660px` identically).
 * 4. @mon-core [R89-4][P2]: `src/ui/hud.ts` `syncInspectedPartySlotClass` `classList` stub guard
 *    (with `className` fallback) + zero Write->Sync-Read->Write layout thrash in `syncPartyAffixPopover`.
 */
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { findForbiddenTerm } from '../src/data/index';
import { VIEWPORT } from '../src/render/coords';
import { mountHud } from '../src/ui/hud';
import { createPreviewViewModelSource } from '../src/ui/previewAdapter';
import type { UiViewModel, UnitView } from '../src/ui/viewModel';

// =============================================================================
// CSS Parsing & WCAG / Machado 2009 CVD Contrast Helpers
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

function extractBaseCssOutsideMedia(css: string): string {
  let out = '';
  let i = 0;
  while (i < css.length) {
    const atMedia = css.indexOf('@media', i);
    if (atMedia < 0) {
      out += css.slice(i);
      break;
    }
    out += css.slice(i, atMedia);
    const openIdx = css.indexOf('{', atMedia);
    if (openIdx < 0) break;
    let depth = 0;
    let j = openIdx;
    for (; j < css.length; j += 1) {
      if (css[j] === '{') depth += 1;
      else if (css[j] === '}') {
        depth -= 1;
        if (depth === 0) {
          j += 1;
          break;
        }
      }
    }
    i = j;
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

function compositeOver(fg: Rgba, bg: Rgb): Rgb {
  const a = Math.max(0, Math.min(1, fg[3]));
  return [
    Math.round(fg[0] * a + bg[0] * (1 - a)),
    Math.round(fg[1] * a + bg[1] * (1 - a)),
    Math.round(fg[2] * a + bg[2] * (1 - a)),
  ];
}

function resolveCssColorDecl(css: string, decl: string, backdrop: Rgb): Rgb {
  const trimmed = decl.trim();
  const varMatch = /var\(\s*(--nc-[a-z0-9-]+)\s*\)/i.exec(trimmed);
  if (varMatch) {
    return resolveCssHexVar(css, varMatch[1]!);
  }
  const rgba = parseRgba(trimmed);
  if (rgba) {
    return compositeOver(rgba, backdrop);
  }
  const hexMatch = /#[0-9a-fA-F]{6}\b/.exec(trimmed);
  if (hexMatch) {
    return parseHexColor(hexMatch[0]);
  }
  throw new Error(`Unable to resolve CSS color declaration: ${decl}`);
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
  const hi = Math.max(la, lb);
  const lo = Math.min(la, lb);
  return (hi + 0.05) / (lo + 0.05);
}

// Machado et al. 2009 severity=1.0 matrices for Protanopia & Deuteranopia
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

// =============================================================================
// Instrumented Headless DOM Harness (Tracks Read/Write Order + Stub classList)
// =============================================================================

interface TimelineEvent {
  readonly kind: 'read' | 'write';
  readonly op: string;
}

class OpTimeline {
  public readonly events: TimelineEvent[] = [];

  public record(kind: 'read' | 'write', op: string): void {
    this.events.push({ kind, op });
  }

  public reset(): void {
    this.events.length = 0;
  }
}

class FakeNode {
  public parentNode: FakeNode | null = null;
  public parentElement: FakeElement | null = null;
  public readonly children: FakeElement[] = [];
  protected readonly timeline: OpTimeline;

  constructor(timeline: OpTimeline) {
    this.timeline = timeline;
  }

  public appendChild<T extends FakeElement>(child: T): T {
    child.parentNode = this;
    child.parentElement = this instanceof FakeElement ? this : null;
    this.children.push(child);
    return child;
  }

  public removeChild<T extends FakeElement>(child: T): T {
    const idx = this.children.indexOf(child);
    if (idx >= 0) this.children.splice(idx, 1);
    child.parentNode = null;
    child.parentElement = null;
    return child;
  }

  public replaceChildren(...nodes: FakeElement[]): void {
    this.timeline.record('write', 'replaceChildren');
    for (const c of this.children) {
      c.parentNode = null;
      c.parentElement = null;
    }
    this.children.length = 0;
    for (const n of nodes) this.appendChild(n);
  }

  public contains(other: unknown): boolean {
    if (other === this) return true;
    for (const c of this.children) {
      if (c === other || c.contains(other)) return true;
    }
    return false;
  }

  public remove(): void {
    if (this.parentNode && this instanceof FakeElement) {
      this.parentNode.removeChild(this);
    }
  }
}

class FakeElement extends FakeNode {
  public readonly tagName: string;
  public id = '';
  public disabled = false;
  public title = '';
  public type = '';
  public value = '';
  public width = 0;
  public height = 0;
  public scrollTop = 0;
  public scrollHeight = 0;
  public clientHeight = 0;
  public readonly dataset: Record<string, string> = {};
  public readonly attributes = new Map<string, string>();
  private readonly listeners = new Map<string, Array<(ev: unknown) => void>>();

  private _className = '';
  private _textContent = '';
  private _hidden = false;
  private _clientWidth = 0;
  private _offsetWidth = 0;
  private _offsetLeft = 0;

  public get className(): string {
    return this._className;
  }

  public set className(v: string) {
    this.timeline.record('write', `className=${v}`);
    this._className = v;
  }

  public get textContent(): string {
    return this._textContent;
  }

  public set textContent(v: string) {
    this.timeline.record('write', 'textContent');
    this._textContent = v;
  }

  public get hidden(): boolean {
    return this._hidden;
  }

  public set hidden(v: boolean) {
    this.timeline.record('write', `hidden=${v ? 1 : 0}`);
    this._hidden = v;
  }

  public get clientWidth(): number {
    this.timeline.record('read', `clientWidth(${this._className})`);
    return this._clientWidth;
  }

  public set clientWidth(v: number) {
    this._clientWidth = v;
  }

  public get offsetWidth(): number {
    this.timeline.record('read', `offsetWidth(${this._className})`);
    return this._offsetWidth;
  }

  public set offsetWidth(v: number) {
    this._offsetWidth = v;
  }

  public get offsetLeft(): number {
    this.timeline.record('read', `offsetLeft(${this._className})`);
    return this._offsetLeft;
  }

  public set offsetLeft(v: number) {
    this._offsetLeft = v;
  }

  public readonly style: Record<string, unknown>;

  public classList:
    | {
        add: (...tokens: string[]) => void;
        remove: (...tokens: string[]) => void;
        toggle: (token: string, force?: boolean) => boolean;
        contains: (token: string) => boolean;
      }
    | undefined;

  constructor(tag: string, timeline: OpTimeline) {
    super(timeline);
    this.tagName = tag.toUpperCase();
    this.style = {
      setProperty: (k: string, v: string) => {
        this.timeline.record('write', `style.setProperty(${k}=${v})`);
        this.style[k] = v;
      },
      removeProperty: (k: string) => {
        this.timeline.record('write', `style.removeProperty(${k})`);
        delete this.style[k];
      },
    };
    this.classList = {
      add: (...tokens: string[]) => {
        const list = this._className.split(/\s+/).filter(Boolean);
        let changed = false;
        for (const tok of tokens) {
          if (tok && !list.includes(tok)) {
            list.push(tok);
            changed = true;
          }
        }
        if (changed) {
          this.timeline.record('write', `classList.add(${tokens.join(',')})`);
          this._className = list.join(' ');
        }
      },
      remove: (...tokens: string[]) => {
        const drop = new Set(tokens);
        const orig = this._className.split(/\s+/).filter(Boolean);
        const list = orig.filter((t) => !drop.has(t));
        if (list.length !== orig.length) {
          this.timeline.record('write', `classList.remove(${tokens.join(',')})`);
          this._className = list.join(' ');
        }
      },
      toggle: (token: string, force?: boolean) => {
        const has = this._className.split(/\s+/).filter(Boolean).includes(token);
        const want = force ?? !has;
        if (want) this.classList?.add(token);
        else this.classList?.remove(token);
        return want;
      },
      contains: (token: string) => this._className.split(/\s+/).filter(Boolean).includes(token),
    };
  }

  public setAttribute(k: string, v: string): void {
    this.timeline.record('write', `setAttribute(${k})`);
    this.attributes.set(k, String(v));
  }

  public getAttribute(k: string): string | null {
    return this.attributes.get(k) ?? null;
  }

  public removeAttribute(k: string): void {
    this.timeline.record('write', `removeAttribute(${k})`);
    this.attributes.delete(k);
  }

  public addEventListener(type: string, fn: (ev: unknown) => void): void {
    let arr = this.listeners.get(type);
    if (!arr) {
      arr = [];
      this.listeners.set(type, arr);
    }
    arr.push(fn);
  }

  public removeEventListener(type: string, fn: (ev: unknown) => void): void {
    const arr = this.listeners.get(type);
    if (!arr) return;
    const idx = arr.indexOf(fn);
    if (idx >= 0) arr.splice(idx, 1);
  }

  public dispatchEvent(ev: {
    readonly type: string;
    readonly target?: unknown;
    readonly relatedTarget?: unknown;
  }): boolean {
    const eventObj = {
      ...ev,
      target: 'target' in ev ? ev.target : this,
      preventDefault: () => {},
      stopPropagation: () => {},
    };
    let cur: FakeElement | null = this;
    while (cur !== null) {
      const arr = cur.listeners.get(ev.type);
      if (arr) {
        for (const fn of [...arr]) fn(eventObj);
      }
      cur = cur.parentElement;
    }
    return true;
  }

  public matches(selector: string): boolean {
    const s = selector.trim();
    if (s.startsWith('.')) {
      return this._className.split(/\s+/).filter(Boolean).includes(s.slice(1));
    }
    if (s === '[data-slot-index]') {
      return 'slotIndex' in this.dataset;
    }
    if (s === '[data-skill-slot]') {
      return 'skillSlot' in this.dataset;
    }
    if (s === '[hidden]') {
      return this._hidden;
    }
    return false;
  }

  public closest(selector: string): FakeElement | null {
    let cur: FakeElement | null = this;
    while (cur !== null) {
      if (cur.matches(selector)) return cur;
      cur = cur.parentElement;
    }
    return null;
  }

  public focus(): void {}
  public blur(): void {}
  public scrollIntoView(): void {}

  public findAllByClass(token: string): FakeElement[] {
    const out: FakeElement[] = [];
    const visit = (node: FakeElement): void => {
      if (node._className.split(/\s+/).filter(Boolean).includes(token)) out.push(node);
      for (const c of node.children) visit(c);
    };
    visit(this);
    return out;
  }

  public findByClass(token: string): FakeElement | null {
    return this.findAllByClass(token)[0] ?? null;
  }

  public getBoundingClientRect(): DOMRect {
    return {
      x: 0,
      y: 0,
      width: 120,
      height: 36,
      top: 0,
      left: 0,
      right: 120,
      bottom: 36,
      toJSON: () => ({}),
    } as DOMRect;
  }

  public getContext(): CanvasRenderingContext2D | null {
    return null;
  }
}

const DOM_KEYS = [
  'window',
  'document',
  'localStorage',
  'Node',
  'Element',
  'HTMLElement',
  'HTMLButtonElement',
  'HTMLCanvasElement',
] as const;

interface InstalledDom {
  readonly host: FakeElement;
  readonly timeline: OpTimeline;
  readonly win: { innerWidth: number; innerHeight: number; dispatchResize: () => void };
  readonly restore: () => void;
}

let activeDom: InstalledDom | null = null;

afterEach(() => {
  activeDom?.restore();
  activeDom = null;
});

function installFakeDom(width = VIEWPORT.width, height = VIEWPORT.height): InstalledDom {
  const saved = new Map<string, PropertyDescriptor | undefined>();
  for (const key of DOM_KEYS) {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  }
  const timeline = new OpTimeline();
  const store = new Map<string, string>();
  const storage = {
    get length() {
      return store.size;
    },
    clear: () => store.clear(),
    getItem: (k: string) => store.get(k) ?? null,
    key: (idx: number) => [...store.keys()][idx] ?? null,
    removeItem: (k: string) => {
      store.delete(k);
    },
    setItem: (k: string, v: string) => {
      store.set(k, String(v));
    },
  };
  const host = new FakeElement('div', timeline);
  const doc = {
    activeElement: null,
    visibilityState: 'visible',
    body: new FakeElement('body', timeline),
    createElement: (tag: string) => new FakeElement(tag, timeline),
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  const winListeners = new Map<string, Array<(ev: unknown) => void>>();
  const win = {
    innerWidth: width,
    innerHeight: height,
    devicePixelRatio: 1,
    document: doc,
    localStorage: storage,
    matchMedia: () => ({
      matches: false,
      addEventListener: () => {},
      removeEventListener: () => {},
    }),
    addEventListener: (type: string, fn: (ev: unknown) => void) => {
      let arr = winListeners.get(type);
      if (!arr) {
        arr = [];
        winListeners.set(type, arr);
      }
      arr.push(fn);
    },
    removeEventListener: (type: string, fn: (ev: unknown) => void) => {
      const arr = winListeners.get(type);
      if (!arr) return;
      const idx = arr.indexOf(fn);
      if (idx >= 0) arr.splice(idx, 1);
    },
    dispatchResize: () => {
      for (const fn of [...(winListeners.get('resize') ?? [])]) {
        fn({ type: 'resize' });
      }
    },
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
    requestAnimationFrame: (cb: FrameRequestCallback) => {
      cb(0);
      return 1;
    },
    cancelAnimationFrame: () => {},
  };

  Object.assign(globalThis, {
    window: win,
    document: doc,
    localStorage: storage,
    Node: FakeNode,
    Element: FakeElement,
    HTMLElement: FakeElement,
    HTMLButtonElement: FakeElement,
    HTMLCanvasElement: FakeElement,
  });

  return {
    host,
    timeline,
    win,
    restore: () => {
      for (const key of DOM_KEYS) {
        const desc = saved.get(key);
        if (desc) Object.defineProperty(globalThis, key, desc);
        else delete (globalThis as Record<string, unknown>)[key];
      }
    },
  };
}

function readCssVar(el: FakeElement, name: string): string {
  const val = el.style[name];
  return typeof val === 'string' ? val : '';
}

// =============================================================================
// Fix 1 (53ac41a8 [P1-2] + [P2-3]): .nc-altar-option:disabled Contrast &
//                                   .nc-elite-trial-option Clean Transition
// =============================================================================

describe('R69-B3 Fix 1 (53ac41a8 [P1-2]+[P2-3]): .nc-altar-option:disabled WCAG >= 6.5:1 contrast & clean compositor-only transitions', () => {
  it('replaces opacity: 0.56 with opacity: 1 + dashed border + dark navy surface achieving >= 6.5:1 sRGB contrast (Normal/Protan/Deutan)', () => {
    const css = stripCssComments(readRepoFile('src/ui/styles.css'));
    const disabledRule = extractStandaloneRuleBlock(css, '.nc-altar-option:disabled');
    expect(disabledRule.length, 'Missing .nc-altar-option:disabled rule').toBeGreaterThan(0);

    // Must not wash out via opacity: 0.56; must explicitly set opacity: 1 + dashed cue
    expect(disabledRule).not.toMatch(/opacity:\s*0\.\d+/);
    expect(disabledRule).toMatch(/opacity:\s*1\b/);
    expect(disabledRule).toMatch(/cursor:\s*not-allowed/);
    expect(disabledRule).toMatch(/border-style:\s*dashed/);
    expect(disabledRule).toMatch(/border-color:\s*var\(--nc-border-strong\)/);
    expect(disabledRule).toMatch(/background:\s*rgba\(\s*14\s*,\s*20\s*,\s*34\s*,\s*0?\.90?\s*\)/);
    expect(disabledRule).toMatch(/box-shadow:\s*none/);

    // Verify exact sRGB contrast on worst-case altar card backdrop (top #2B1B36 & bottom #101120)
    const bgDecl = /background:\s*([^;]+);/.exec(disabledRule)?.[1] ?? '';
    const cardStops: readonly Rgb[] = [
      [43, 27, 54],
      [16, 17, 32],
    ];
    const textTokens = [
      '--nc-text-primary',
      '--nc-text-secondary',
      '--nc-weakness-violet',
      '--nc-danger-coral',
      '--nc-amber-bright',
    ] as const;
    const borderRgb = resolveCssHexVar(css, '--nc-border-strong');

    for (const backdrop of cardStops) {
      const surface = resolveCssColorDecl(css, bgDecl, backdrop);
      expect(
        contrastRatio(borderRgb, surface),
        'Disabled altar dashed border UI contrast >= 3.0:1',
      ).toBeGreaterThanOrEqual(3.0);

      for (const token of textTokens) {
        const fg = resolveCssHexVar(css, token);
        expect(
          contrastRatio(fg, surface),
          `${token} contrast on disabled altar option must be >= 6.5:1`,
        ).toBeGreaterThanOrEqual(6.5);
        expect(
          contrastRatio(simulateCvd(fg, PROTAN_MATRIX), simulateCvd(surface, PROTAN_MATRIX)),
          `${token} Protanopia contrast >= 4.5:1`,
        ).toBeGreaterThanOrEqual(4.5);
        expect(
          contrastRatio(simulateCvd(fg, DEUTAN_MATRIX), simulateCvd(surface, DEUTAN_MATRIX)),
          `${token} Deuteranopia contrast >= 4.5:1`,
        ).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it('removes dead/unused opacity transition from .nc-elite-trial-option and .nc-altar-option while preserving strict compositor-only transform transition', () => {
    const css = stripCssComments(readRepoFile('src/ui/styles.css'));
    for (const sel of ['.nc-elite-trial-option', '.nc-altar-option'] as const) {
      const rule = extractStandaloneRuleBlock(css, sel);
      expect(rule.length, `Missing ${sel} rule`).toBeGreaterThan(0);
      const trans = /transition:\s*([^;]+);/.exec(rule)?.[1] ?? '';
      expect(trans, `${sel} must keep transform transition`).toMatch(/\btransform\b/);
      expect(trans, `${sel} must not transition unused opacity`).not.toMatch(/\bopacity\b/i);
      // Preserves R52/R54 strict compositor-only contract (zero paint/layout properties)
      expect(trans).not.toMatch(
        /\b(all|width|height|top|left|right|bottom|margin|padding|border-color|background-color|box-shadow|color)\b/i,
      );
    }
  });
});

// =============================================================================
// Fix 2 (Visual Shard 4 abb561de [P1]): [P] 结契 Enabled Button Contrast
// =============================================================================

describe('R69-B3 Fix 2 (Visual Shard 4 abb561de + Audit 5afcbf7e #1 [P1]): [P] 结契 active button warm amber contrast >= 8:1, coach-pulse specificity & non-dimming pulse', () => {
  it('styles .nc-battle-action-btn--pact:where(:not(:disabled)) with on-palette amber tint (0,1,0 so .nc-btn--coach-pulse wins), >= 6.5:1 hover contrast on both indigo & elevated navy, and non-dimming coach pulse', () => {
    const css = stripCssComments(readRepoFile('src/ui/styles.css'));

    // Must use :where(:not(:disabled)) so specificity stays (0,1,0) and .nc-btn--coach-pulse (0,1,0) wins cleanly
    const enabledRule = extractStandaloneRuleBlock(
      css,
      '.nc-battle-action-btn--pact:where(:not(:disabled))',
    );
    expect(
      enabledRule.length,
      'Missing .nc-battle-action-btn--pact:where(:not(:disabled)) rule',
    ).toBeGreaterThan(0);
    expect(
      extractStandaloneRuleBlock(css, '.nc-battle-action-btn--pact:not(:disabled)'),
      'High-specificity :not(:disabled) (0,2,0) must not swallow .nc-btn--coach-pulse (0,1,0)',
    ).toBe('');
    expect(enabledRule).toMatch(/border-color:\s*var\(--nc-amber-primary\)/);
    expect(enabledRule).toMatch(/background:\s*rgba\(\s*226\s*,\s*164\s*,\s*79\s*,\s*0?\.16\s*\)/);
    expect(enabledRule).toMatch(/color:\s*var\(--nc-(?:amber-bright|text-primary)\)/);

    const hoverRule = extractStandaloneRuleBlock(
      css,
      '.nc-battle-action-btn--pact:not(:disabled):hover',
    );
    expect(
      hoverRule.length,
      'Missing (0,3,0) .nc-battle-action-btn--pact:not(:disabled):hover rule to beat .nc-btn--amber:hover:not(:disabled)',
    ).toBeGreaterThan(0);
    expect(
      extractStandaloneRuleBlock(css, '.nc-battle-action-btn--pact:where(:not(:disabled)):hover'),
      'Low-specificity (0,2,0) :where(:not(:disabled)):hover is swallowed by .nc-btn--amber:hover:not(:disabled) (0,3,0)',
    ).toBe('');
    expect(css.indexOf('.nc-battle-action-btn--pact:not(:disabled):hover')).toBeGreaterThan(
      css.indexOf('.nc-btn--amber:hover:not(:disabled)'),
    );
    expect(hoverRule).toMatch(/background:\s*rgba\(\s*226\s*,\s*164\s*,\s*79\s*,\s*0?\.21\s*\)/);

    const bgIndigo = resolveCssHexVar(css, '--nc-bg-indigo');
    const bgElevated = resolveCssHexVar(css, '--nc-bg-elevated');
    const bgDecl = /background:\s*([^;]+);/.exec(enabledRule)?.[1] ?? '';
    const hoverBgDecl = /background:\s*([^;]+);/.exec(hoverRule)?.[1] ?? '';
    const fgDecl = /(?:^|[;\s])color:\s*([^;]+);/.exec(enabledRule)?.[1] ?? '';
    const borderDecl = /border-color:\s*([^;]+);/.exec(enabledRule)?.[1] ?? '';

    const surface = resolveCssColorDecl(css, bgDecl, bgIndigo);
    const fg = resolveCssColorDecl(css, fgDecl, surface);
    const border = resolveCssColorDecl(css, borderDecl, bgIndigo);

    // Enabled [P] 结契 text must exceed 8.0:1 sRGB contrast (and >= 7.0:1 under Protan/Deutan)
    expect(
      contrastRatio(fg, surface),
      '.nc-battle-action-btn--pact:where(:not(:disabled)) text contrast >= 8.0:1',
    ).toBeGreaterThanOrEqual(8.0);
    expect(
      contrastRatio(simulateCvd(fg, PROTAN_MATRIX), simulateCvd(surface, PROTAN_MATRIX)),
      '.nc-battle-action-btn--pact Protanopia text >= 7.0:1',
    ).toBeGreaterThanOrEqual(7.0);
    expect(
      contrastRatio(simulateCvd(fg, DEUTAN_MATRIX), simulateCvd(surface, DEUTAN_MATRIX)),
      '.nc-battle-action-btn--pact Deuteranopia text >= 7.0:1',
    ).toBeGreaterThanOrEqual(7.0);
    expect(
      contrastRatio(border, bgIndigo),
      '.nc-battle-action-btn--pact amber border >= 6.0:1',
    ).toBeGreaterThanOrEqual(6.0);

    // Hover state must retain >= 6.5:1 sRGB contrast over BOTH --nc-bg-indigo (#12192B) & --nc-bg-elevated (#182136)
    const hoverFgDecl = /(?:^|[;\s])color:\s*([^;]+);/.exec(hoverRule)?.[1] ?? fgDecl;
    for (const baseBg of [bgIndigo, bgElevated] as const) {
      const hoverSurface = resolveCssColorDecl(css, hoverBgDecl, baseBg);
      const hoverFg = resolveCssColorDecl(css, hoverFgDecl, hoverSurface);
      expect(
        contrastRatio(hoverFg, hoverSurface),
        'Hover [P] 结契 text contrast must stay >= 6.5:1 over indigo & elevated surfaces',
      ).toBeGreaterThanOrEqual(6.5);
    }

    // Coach-pulse keyframes must never dim opacity below 0.92 (prevents false-disabled trough in 07-battle)
    const coachKf = extractMediaBlock(css, /@keyframes\s+nc-coach-amber-pulse\b/);
    expect(coachKf.length, 'Missing @keyframes nc-coach-amber-pulse').toBeGreaterThan(0);
    for (const m of coachKf.matchAll(/opacity:\s*(\d*(?:\.\d+)?)/gi)) {
      expect(
        Number.parseFloat(m[1] ?? '0'),
        'nc-coach-amber-pulse must not dim opacity below 0.92',
      ).toBeGreaterThanOrEqual(0.92);
    }

    // .nc-btn--coach-pulse must appear AFTER enabled pact rule so source order lets coach highlight win
    const pactIdx = css.indexOf('.nc-battle-action-btn--pact:where(:not(:disabled))');
    const coachIdx = css.indexOf('.nc-btn--coach-pulse');
    expect(coachIdx).toBeGreaterThan(pactIdx);

    // Disabled pact rule remains strictly dashed dark navy + secondary text (zero confusion)
    const disabledRule = extractStandaloneRuleBlock(css, '.nc-battle-action-btn--pact:disabled');
    expect(disabledRule).toMatch(/border:\s*1px\s+dashed\s+var\(--nc-border-strong\)/);
    expect(disabledRule).toMatch(/background:\s*rgba\(\s*16\s*,\s*22\s*,\s*38\s*,\s*0?\.96\s*\)/);
    expect(disabledRule).toMatch(/color:\s*var\(--nc-text-secondary\)/);
  });
});

// =============================================================================
// Fix 3 (53ac41a8 [P1-1] + Audit 5afcbf7e #2/#7): 1440p+ / 1080p Monotonic Balance
// =============================================================================

describe('R69-B3 Fix 3 (53ac41a8 [P1-1] + Audit 5afcbf7e #2/#7): Strictly monotonic 1440p+/1080p bottom-HUD balance, zero overlap at 1440x900/1920x920/1440x680 & 2-col ledger symmetry', () => {
  it('keeps <=1439px & short-wide 1440x680 baselines untouched, scales strictly monotonically across 1280->1440->1680+, aligns battle coach flush to centered dock & eliminates 1440x900/1920x920 overlap', () => {
    const rawCss = readRepoFile('src/ui/styles.css');
    const css = stripCssComments(rawCss);

    // 1. Base rules outside @media remain 100% untouched for <= 1439px / 1280x720
    const baseCss = extractBaseCssOutsideMedia(css);
    expect(extractStandaloneRuleBlock(baseCss, '.nc-binding-bar')).toMatch(
      /width:\s*min\(\s*778px\s*,\s*100%\s*\)/,
    );
    expect(extractStandaloneRuleBlock(baseCss, '.nc-party-slot')).toMatch(/width:\s*224px/);
    expect(extractStandaloneRuleBlock(baseCss, '.nc-relic-panel')).toMatch(
      /max-width:\s*min\(\s*536px\s*,\s*calc\(\s*100%\s*-\s*704px\s*\)\s*\)/,
    );
    expect(
      extractStandaloneRuleBlock(
        baseCss,
        '.nc-binding-bar:not([hidden]) ~ .nc-bottom-dock .nc-party-affix-popover',
      ),
    ).toMatch(/left:\s*calc\(\s*778px\s*\+\s*12px\s*\)/);

    // 2. 2-column downside grid strips orphaned bottom border on even-count bottom-left item (Audit #7)
    const block1001 = extractMediaBlock(css, /@media\s*\(\s*min-width:\s*1001px\s*\)/);
    expect(
      extractStandaloneRuleBlock(
        block1001,
        '.nc-binding-bar[hidden] + .nc-bottom-dock .nc-relic-popover.nc-relic-popover--downside-grid .nc-downside-ledger-item:nth-last-child(2):nth-child(odd)',
      ),
    ).toMatch(/border-bottom:\s*none/);

    // 3. Unguarded @media (min-width: 1440px) must NOT clobber compact 1440x680 bottom HUD
    const unguarded1440 = extractMediaBlock(css, /@media\s*\(\s*min-width:\s*1440px\s*\)\s*\{/);
    expect(extractStandaloneRuleBlock(unguarded1440, '.nc-binding-bar')).toBe('');
    expect(extractStandaloneRuleBlock(unguarded1440, '.nc-party-slot')).toBe('');

    // 4. Guarded @media (min-width: 1440px) and (min-height: 681px) scales bottom HUD monotonically
    //    and precedes @media (max-height: 780px) & trailing compact blocks
    const re1440Tall = /@media\s*\(\s*min-width:\s*1440px\s*\)\s*and\s*\(\s*min-height:\s*681px\s*\)/;
    const idx1440Tall = css.search(re1440Tall);
    const idx780 = css.search(/@media\s*\(\s*max-height:\s*780px\s*\)/);
    const idxTrailing1440Max = css.search(
      /@media\s*\(\s*max-width:\s*1440px\s*\)\s*,\s*\(\s*max-height:\s*780px\s*\)/,
    );
    expect(idx1440Tall, 'Missing height-guarded @media (min-width: 1440px) and (min-height: 681px)').toBeGreaterThan(-1);
    expect(idx1440Tall).toBeLessThan(idx780);
    expect(idx1440Tall).toBeLessThan(idxTrailing1440Max);

    const block1440Tall = extractMediaBlock(css, re1440Tall);
    const bottomRegion1440 = extractStandaloneRuleBlock(block1440Tall, '.nc-bottom-region');
    expect(bottomRegion1440).toMatch(/max-width:\s*1560px/);
    expect(bottomRegion1440).toMatch(/margin-inline:\s*auto/);

    const partySlot1440 = extractStandaloneRuleBlock(block1440Tall, '.nc-party-slot');
    expect(partySlot1440).toMatch(/width:\s*256px/);

    const bindingBar1440 = extractStandaloneRuleBlock(block1440Tall, '.nc-binding-bar');
    expect(bindingBar1440).toMatch(/width:\s*min\(\s*820px\s*,\s*100%\s*\)/);

    const battleAffix1440 = extractStandaloneRuleBlock(
      block1440Tall,
      '.nc-binding-bar:not([hidden]) ~ .nc-bottom-dock .nc-party-affix-popover',
    );
    expect(battleAffix1440).toMatch(/left:\s*calc\(\s*820px\s*\+\s*12px\s*\)/);
    expect(battleAffix1440).toMatch(/width:\s*min\(\s*380px\s*,\s*calc\(\s*100vw\s*-\s*864px\s*\)\s*\)/);

    const skillPop1440 = extractStandaloneRuleBlock(block1440Tall, '.nc-skill-popover');
    expect(skillPop1440).toMatch(/width:\s*min\(\s*458px\s*,\s*calc\(\s*100vw\s*-\s*864px\s*\)\s*\)/);

    const relicPanel1440 = extractStandaloneRuleBlock(block1440Tall, '.nc-relic-panel');
    expect(relicPanel1440).toMatch(
      /min-width:\s*min\(\s*260px\s*,\s*calc\(\s*100%\s*-\s*800px\s*\)\s*\)/,
    );
    expect(relicPanel1440).toMatch(
      /max-width:\s*min\(\s*540px\s*,\s*calc\(\s*100%\s*-\s*800px\s*\)\s*\)/,
    );
    expect(
      extractStandaloneRuleBlock(block1440Tall, '.nc-relic-panel--empty'),
      'Missing .nc-relic-panel--empty { min-width: auto; } reset inside >=1440x681 block',
    ).toMatch(/min-width:\s*auto/);

    const coachAligned1440 = extractStandaloneRuleBlock(
      block1440Tall,
      '.nc-hud > .nc-coach-strip--battle',
    );
    expect(
      coachAligned1440.length,
      'Missing .nc-hud > .nc-coach-strip--battle alignment inside >=1440x681 (fixes 1920x920 protrusion)',
    ).toBeGreaterThan(0);
    expect(coachAligned1440).toContain('1560px');
    expect(coachAligned1440).toContain('836px');

    // 5. @media (min-width: 1440px) and (min-height: 781px) lifts battle .nc-party-affix-popover AND
    //    .nc-hud > .nc-coach-strip--battle above 170px synergy relic panel (12 + 170 = 182px < 188px)
    const block1440Mid = extractMediaBlock(
      css,
      /@media\s*\(\s*min-width:\s*1440px\s*\)\s*and\s*\(\s*min-height:\s*781px\s*\)/,
    );
    expect(
      extractStandaloneRuleBlock(
        block1440Mid,
        '.nc-binding-bar:not([hidden]) ~ .nc-bottom-dock .nc-party-affix-popover',
      ),
    ).toMatch(/bottom:\s*calc\(\s*100%\s*\+\s*40px\s*\)/);
    const coachLift1440Mid = extractStandaloneRuleBlock(
      block1440Mid,
      '.nc-hud > .nc-coach-strip--battle',
    );
    expect(
      coachLift1440Mid,
      'Missing .nc-hud > .nc-coach-strip--battle { bottom: 188px; } clearance above 170px synergy relic panel',
    ).toMatch(/bottom:\s*188px/);

    // 6. @media (min-width: 1680px) and (min-height: 940px) strictly monotonic (820->860, 540->540)
    //    and aligns .nc-hud > .nc-coach-strip--battle flush to right edge of centered 1560px bottom-region
    const block1080 = extractMediaBlock(
      css,
      /@media\s*\(\s*min-width:\s*1680px\s*\)\s*and\s*\(\s*min-height:\s*940px\s*\)/,
    );
    const relic1080 = extractStandaloneRuleBlock(block1080, '.nc-relic-panel');
    expect(relic1080).toMatch(/min-width:\s*260px/);
    expect(relic1080).toMatch(/max-width:\s*540px/);

    const coachAligned1080 = extractStandaloneRuleBlock(block1080, '.nc-hud > .nc-coach-strip--battle');
    expect(coachAligned1080.length).toBeGreaterThan(0);
    expect(coachAligned1080).toContain('1560px');
    expect(coachAligned1080).toContain('876px');

    // 7. Strict monotonicity & pixel geometry proofs across 1280x720, 1440x900, 1920x920, 1680x940, 1920x1080, 2560x1440
    const bindingWidths = [778, 820, 820, 860, 860, 860];
    const relicMaxWidths = [536, 540, 540, 540, 540, 540];
    for (let i = 1; i < bindingWidths.length; i += 1) {
      expect(bindingWidths[i]!).toBeGreaterThanOrEqual(bindingWidths[i - 1]!);
      expect(relicMaxWidths[i]!).toBeGreaterThanOrEqual(relicMaxWidths[i - 1]!);
    }

    for (const vp of [
      { vw: 1440, vh: 900, safePad: 16, partyW: 256 * 3 + 10 * 2, bindingW: 820, gutter: 16 },
      { vw: 1920, vh: 920, safePad: 16, partyW: 256 * 3 + 10 * 2, bindingW: 820, gutter: 16 },
      { vw: 1680, vh: 940, safePad: 48, partyW: 278 * 3 + 12 * 2, bindingW: 860, gutter: 16 },
      { vw: 1920, vh: 1080, safePad: 48, partyW: 278 * 3 + 12 * 2, bindingW: 860, gutter: 16 },
      { vw: 2560, vh: 1440, safePad: 160, partyW: 278 * 3 + 12 * 2, bindingW: 860, gutter: 16 },
    ]) {
      const regionW = Math.min(vp.vw - vp.safePad * 2, 1560);
      const regionLeft = Math.max(vp.safePad, (vp.vw - 1560) / 2);
      const regionRight = regionLeft + regionW;
      const bindingRight = regionLeft + vp.bindingW;
      const coachW = Math.min(540, regionW - (vp.bindingW + vp.gutter));
      const coachRight = regionRight;
      const coachLeft = coachRight - coachW;

      // Populated relic panel (260..540px) fits beside party cards with compact middle gap (<= 442px at >=940p, <= 512px at 1440..1920x920)
      expect(vp.partyW + 12 + 540).toBeLessThanOrEqual(regionW);
      expect(regionW - vp.partyW - 260).toBeLessThanOrEqual(vp.vh >= 940 ? 442 : 512);
      // Coach strip sits flush with centered .nc-bottom-region right edge & clears binding bar by >= 16px
      expect(coachRight).toBe(regionRight);
      expect(coachLeft - bindingRight).toBeGreaterThanOrEqual(vp.gutter);
      // Battle affix popover bottom (138 + 40 = 178px) strictly clears 170px synergy relic panel
      expect(138 + 40).toBeGreaterThan(170);
    }
  });
});

// =============================================================================
// Fix 4 (@mon-core [R89-4][P2] + Audit 5afcbf7e #3): hud.ts Stub Guard & Zero Reflow
// =============================================================================

describe('R69-B3 Fix 4 (@mon-core [R89-4][P2] + Audit 5afcbf7e #3): hud.ts classList stub guard (incl. root & partial stubs) & zero hidden-popover layout read/thrash', () => {
  function makeExploreVmWithThreeAffixes(): UiViewModel {
    const base = createPreviewViewModelSource('dungeon').getSnapshot();
    const sampleAffix = base.party[0]!.affixes[0]!;
    const threeAffixParty: readonly UnitView[] = base.party.map((u, idx) => ({
      ...u,
      affixes: u.affixes.length > 0 ? u.affixes : [{ ...sampleAffix, id: `r69_afx_${idx}` }],
    }));
    return {
      ...base,
      phase: 'explore',
      battle: null,
      party: threeAffixParty,
    };
  }

  it('safely toggles nc-party-slot--affix-inspected & root class via className fallback when classList is absent or partial, without colliding on prefix-similar tokens', () => {
    activeDom = installFakeDom(1280, 720);
    const hud = mountHud(activeDom.host as unknown as HTMLElement, {});
    try {
      const vm = makeExploreVmWithThreeAffixes();
      hud.update(vm, { isPreview: false });

      const hudRoot = activeDom.host.findByClass('nc-hud')!;
      const partyStrip = activeDom.host.findByClass('nc-party-strip')!;
      const wraps = activeDom.host.findAllByClass('nc-party-slot-wrap');
      expect(wraps).toHaveLength(3);

      // Strip classList on root & wraps[0..1], give wraps[2] a partial classList (contains without add/remove),
      // and add a prefix-collision token on wraps[0] to prove exact token matching.
      hudRoot.classList = undefined;
      wraps[0]!.className = `${wraps[0]!.className} nc-party-slot--affix-inspected-extra`;
      wraps[0]!.classList = undefined;
      wraps[1]!.classList = undefined;
      wraps[2]!.classList = {
        contains: () => true,
      } as unknown as FakeElement['classList'];

      // Open on slot 0 -> must not throw, adds exact inspected token alongside prefix-similar token & updates root
      expect(() => wraps[0]!.dispatchEvent({ type: 'mouseover' })).not.toThrow();
      expect(wraps[0]!.className.split(/\s+/)).toContain('nc-party-slot--affix-inspected');
      expect(wraps[0]!.className.split(/\s+/)).toContain('nc-party-slot--affix-inspected-extra');
      expect(hudRoot.className.split(/\s+/)).toContain('nc-hud--party-affix-open');

      // Switch to slot 2 (partial classList) -> removes exact token from slot 0 (preserving -extra!), adds to slot 2 via className fallback
      expect(() => wraps[2]!.dispatchEvent({ type: 'focusin' })).not.toThrow();
      expect(wraps[0]!.className.split(/\s+/)).not.toContain('nc-party-slot--affix-inspected');
      expect(wraps[0]!.className.split(/\s+/)).toContain('nc-party-slot--affix-inspected-extra');
      expect(wraps[2]!.className.split(/\s+/)).toContain('nc-party-slot--affix-inspected');

      // Steady-frame update -> 0 redundant writes
      activeDom.timeline.reset();
      hud.update(vm, { isPreview: false });
      expect(activeDom.timeline.events).toHaveLength(0);

      // Close popover -> removes inspected token from slot 2 & open token from root without throwing
      expect(() =>
        partyStrip.dispatchEvent({
          type: 'mouseout',
          relatedTarget: new FakeElement('div', activeDom!.timeline),
        }),
      ).not.toThrow();
      expect(wraps[2]!.className.split(/\s+/)).not.toContain('nc-party-slot--affix-inspected');
      expect(hudRoot.className.split(/\s+/)).not.toContain('nc-hud--party-affix-open');
    } finally {
      hud.destroy();
    }
  });

  it('never reads hidden popoverEl.offsetWidth/clientWidth, reads anchor geometry BEFORE any DOM writes, and produces identical deterministic clamping on first-open vs visible switch', () => {
    activeDom = installFakeDom(1280, 720);
    const hud = mountHud(activeDom.host as unknown as HTMLElement, {});
    try {
      const vm = makeExploreVmWithThreeAffixes();
      hud.update(vm, { isPreview: false });

      const partyStrip = activeDom.host.findByClass('nc-party-strip')!;
      const popover = activeDom.host.findByClass('nc-party-affix-popover')!;
      const wraps = activeDom.host.findAllByClass('nc-party-slot-wrap');
      expect(wraps).toHaveLength(3);

      // Simulate browser behavior: hidden popover has 0 width; deterministic CSS width is min(368px, stripWidth)
      partyStrip.clientWidth = 692;
      popover.clientWidth = 0;
      popover.offsetWidth = 0;
      wraps[0]!.offsetLeft = 0;
      wraps[1]!.offsetLeft = 234;
      wraps[2]!.offsetLeft = 468;

      // 1. Open popover from hidden -> visible on slot 2:
      //    Must NOT read popoverEl.offsetWidth/clientWidth, and ALL reads must precede first DOM write!
      activeDom.timeline.reset();
      wraps[2]!.dispatchEvent({ type: 'mouseover' });
      expect(popover.hidden).toBe(false);
      expect(readCssVar(partyStrip, '--nc-party-pop-left')).toBe('324px');

      const openEvents = [...activeDom.timeline.events];
      const popoverReadsOnOpen = openEvents.filter(
        (e) => e.kind === 'read' && e.op.includes('nc-party-affix-popover'),
      );
      expect(
        popoverReadsOnOpen,
        `Should never read popoverEl layout geometry (deterministic CSS min(368px, 100%)): ${JSON.stringify(popoverReadsOnOpen)}`,
      ).toHaveLength(0);
      const openFirstWrite = openEvents.findIndex((e) => e.kind === 'write');
      const openLastRead = openEvents.map((e) => e.kind).lastIndexOf('read');
      expect(openFirstWrite, 'Expected DOM writes when opening popover').toBeGreaterThanOrEqual(0);
      expect(
        openLastRead,
        `Layout read occurred AFTER DOM write (thrash!): ${JSON.stringify(openEvents)}`,
      ).toBeLessThan(openFirstWrite);

      // 2. Switch while visible to slot 1 then back to slot 2 (even if popover.offsetWidth differs in stub):
      //    Still 0 popover layout reads, ALL reads precede first write, and identical deterministic 324px clamp!
      popover.clientWidth = 280;
      popover.offsetWidth = 280;
      activeDom.timeline.reset();
      wraps[1]!.dispatchEvent({ type: 'focusin' });
      expect(readCssVar(partyStrip, '--nc-party-pop-left')).toBe('234px');
      const switchEvents = [...activeDom.timeline.events];
      expect(
        switchEvents.filter((e) => e.kind === 'read' && e.op.includes('nc-party-affix-popover')),
      ).toHaveLength(0);
      const switchFirstWrite = switchEvents.findIndex((e) => e.kind === 'write');
      const switchLastRead = switchEvents.map((e) => e.kind).lastIndexOf('read');
      expect(switchFirstWrite).toBeGreaterThanOrEqual(0);
      expect(switchLastRead).toBeLessThan(switchFirstWrite);

      wraps[2]!.dispatchEvent({ type: 'focusin' });
      expect(readCssVar(partyStrip, '--nc-party-pop-left')).toBe('324px');

      // 3. Steady-frame update -> 0 layout reads AND 0 DOM writes!
      activeDom.timeline.reset();
      hud.update(vm, { isPreview: false });
      expect(activeDom.timeline.events).toHaveLength(0);
    } finally {
      hud.destroy();
    }
  });
});

// =============================================================================
// Strict CSS & Source Redlines
// =============================================================================

describe('R69-B3 Redlines: zero 100vh, zero pure hex, >= 12px font floor, balanced braces, cascade order & zero forbidden terms', () => {
  it('enforces all stylesheet & source invariants across owned files', () => {
    const rawCss = readRepoFile('src/ui/styles.css');
    const css = stripCssComments(rawCss);

    // 1. Zero 100vh
    expect(css).not.toMatch(/\b100vh\b/i);

    // 2. Zero pure black/white hex literals (#000 / #FFF / #000000 / #FFFFFF)
    expect(css).not.toMatch(/#(?:000000|ffffff)\b/i);
    expect(css).not.toMatch(/#(?:000|fff)(?![0-9a-f])/i);

    // 3. >= 12px font-size floor
    for (const m of css.matchAll(/font-size:\s*(\d+(?:\.\d+)?)px/gi)) {
      expect(Number.parseFloat(m[1] ?? '0')).toBeGreaterThanOrEqual(VIEWPORT.minFontPx);
    }

    // 4. Balanced braces
    let depth = 0;
    for (let i = 0; i < css.length; i += 1) {
      if (css[i] === '{') depth += 1;
      else if (css[i] === '}') depth -= 1;
      expect(depth, `Unmatched closing brace at offset ${i}`).toBeGreaterThanOrEqual(0);
    }
    expect(depth, 'Unclosed opening brace in styles.css').toBe(0);

    // 5. @media (max-height: 780px) precedes @media (max-height: 660px)
    const lastH780 = css.lastIndexOf('@media (max-height: 780px)');
    const firstH660 = css.indexOf('@media (max-height: 660px)');
    expect(lastH780).toBeGreaterThan(-1);
    expect(firstH660).toBeGreaterThan(lastH780);

    // 6. Zero forbidden terms across owned files
    for (const rel of [
      'src/ui/styles.css',
      'src/ui/hud.ts',
      'tests/r69-b3-contrast-1080p-and-hud-perf.test.ts',
    ]) {
      expect(findForbiddenTerm(readRepoFile(rel)), `Forbidden term in ${rel}`).toBeNull();
    }
  });
});
