/**
 * R69-B7M Regression Suite (RED-FIRST):
 *
 * Covers:
 * 1. Live Top #1 (`b94fae7d`):
 *    - Battle action bar `[Tab]` vs `[P]` color separation: `.nc-battle-action-btn--target`
 *      moves to cold teal/jade accent (`>= 7.0:1` Normal / Protan / Deutan, hover `(0,3,0)` beats `.nc-btn`),
 *      leaving amber exclusively for `[P] 结契`.
 *    - Enabled `.nc-battle-action-btn--pact:where(:not(:disabled))` boosts warm amber pull & brightness
 *      while keeping `(0,1,0)` specificity below `.nc-btn--coach-pulse` and preserving R69-B3 contrast contracts.
 *    - Non-dense `.nc-battle-action-btn` widens horizontal padding (`3px 6px` -> `3px 9px`) for 720p breathing room
 *      while keeping dense 6-button (`3px 3px`), compact (`2px 5px`), and 1080p (`5px 10px`) overrides intact.
 *    - `.nc-factor-chip--neg` brightens negative factor chip text (`#FFC7BE`) + subtle dark-crimson fill
 *      & left breathing room (`>= 5.5:1` AA/CVD on both panel and fill, preserving R68-B1 baseline).
 * 2. Live Top #2 (`0397f1c6`):
 *    - Codex left list scroll container `.nc-codex-grid-pane` adds soft ~18px bottom feathered `mask-image`
 *      without altering `padding`/`height`, adding `blur`, or triggering any reflow.
 * 3. Live Top #3 + 5-Dim Audit `bc89bf26` #5 [P1]:
 *    - Settlement 720p (`max-height: 780px`) & 1024x640 (`max-width: 1240px, max-height: 680px`) vertical
 *      compaction (`.nc-settlement-next-hook`, `.nc-settlement-bound-box > .nc-settlement-unlock-banner`,
 *      `.nc-settlement-bound-box`, `.nc-settlement-growth-box`) so defeat postmortem clears sticky footer,
 *      plus unified footer surface `rgba(18, 25, 43, 0.97)` eliminating the `#192238` seam.
 *    - `settlementOverlay.ts` full z-index + LCA + `isElementVisible` (`display: none` / `visibility: hidden|collapse`
 *      / `aria-hidden="true"`) + try/catch `hasHigherOpenDialog()` protecting Tab trap from lower-z (`55..56`)
 *      lingering dialogs and preventing focus theft when higher-z (`65`/`85`/`90`) dialogs are open.
 *    - Headless/hostile stub guards on `drawMiniSprite` (`!ctx` zeroes canvas dimensions), `powerBarFill.style`,
 *      and `destroy()` (`backdrop.hidden = true` + `remove?.()` -> `parentNode?.removeChild?.(backdrop)`).
 */
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { findForbiddenTerm } from '../src/data/index';
import { VIEWPORT } from '../src/render/coords';
import { createPreviewViewModelSource } from '../src/ui/previewAdapter';
import { mountSettlementOverlay } from '../src/ui/settlementOverlay';
import type { CodexView, SettlementView } from '../src/ui/viewModel';

// =============================================================================
// CSS Parsing & WCAG 2.1 AA / CVD Contrast Helpers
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

function stripTsComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:\\])\/\/[^\n]*/g, '$1');
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function extractAllStandaloneRuleBlocks(css: string, selector: string): string[] {
  const escaped = escapeRegExp(selector);
  const re = new RegExp(`(?:^|[};\\n])[ \\t]*${escaped}[ \\t]*\\{([^}]*)\\}`, 'g');
  const out: string[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(css)) !== null) {
    out.push(m[1] ?? '');
  }
  return out;
}

function extractLastStandaloneRuleBlock(css: string, selector: string): string {
  const all = extractAllStandaloneRuleBlocks(css, selector);
  return all.length > 0 ? all[all.length - 1]! : '';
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

function linearToSrgb(l: number): number {
  const clamped = Math.max(0, Math.min(1, l));
  const v = clamped <= 0.0031308 ? clamped * 12.92 : 1.055 * Math.pow(clamped, 1 / 2.4) - 0.055;
  return Math.round(v * 255);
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

function simulateCvdLinear(rgb: Rgb, m: readonly (readonly [number, number, number])[]): Rgb {
  const r = linearizeChannel(rgb[0]);
  const g = linearizeChannel(rgb[1]);
  const b = linearizeChannel(rgb[2]);
  return [
    linearToSrgb(m[0]![0] * r + m[0]![1] * g + m[0]![2] * b),
    linearToSrgb(m[1]![0] * r + m[1]![1] * g + m[1]![2] * b),
    linearToSrgb(m[2]![0] * r + m[2]![1] * g + m[2]![2] * b),
  ];
}

function simulateCvdSrgb(rgb: Rgb, m: readonly (readonly [number, number, number])[]): Rgb {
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

function expectContrastAllModes(fg: Rgb, bg: Rgb, minRatio: number, label: string): void {
  expect(contrastRatio(fg, bg), `${label} (Normal)`).toBeGreaterThanOrEqual(minRatio);
  expect(
    contrastRatio(simulateCvdLinear(fg, PROTAN_MATRIX), simulateCvdLinear(bg, PROTAN_MATRIX)),
    `${label} (Protan linear)`,
  ).toBeGreaterThanOrEqual(minRatio);
  expect(
    contrastRatio(simulateCvdLinear(fg, DEUTAN_MATRIX), simulateCvdLinear(bg, DEUTAN_MATRIX)),
    `${label} (Deutan linear)`,
  ).toBeGreaterThanOrEqual(minRatio);
  expect(
    contrastRatio(simulateCvdSrgb(fg, PROTAN_MATRIX), simulateCvdSrgb(bg, PROTAN_MATRIX)),
    `${label} (Protan sRGB)`,
  ).toBeGreaterThanOrEqual(minRatio);
  expect(
    contrastRatio(simulateCvdSrgb(fg, DEUTAN_MATRIX), simulateCvdSrgb(bg, DEUTAN_MATRIX)),
    `${label} (Deutan sRGB)`,
  ).toBeGreaterThanOrEqual(minRatio);
}

// =============================================================================
// Configurable Headless DOM Harness for Settlement Overlay Hardening Tests
// =============================================================================

interface WindowListenerEntry {
  readonly type: string;
  readonly listener: (event: unknown) => void;
  readonly capture: boolean;
}

interface FakeDomOptions {
  readonly omitStyle?: boolean;
  readonly throwingStyle?: boolean;
  readonly omitRemove?: boolean;
  readonly throwingRemove?: boolean;
  readonly omitCanvasGetContext?: boolean;
  readonly throwingCanvasGetContext?: boolean;
  readonly partialCanvasContext?: boolean;
  readonly throwingCanvasContextMethods?: boolean;
  readonly computedStyles?: WeakMap<object, Partial<CSSStyleDeclaration>>;
  readonly throwingGetComputedStyle?: boolean;
  readonly throwingActiveElement?: boolean;
  readonly enableDocQuerySelectorAll?: boolean;
}

class FakeElement {
  public nodeType = 1;
  public readonly tagName: string;
  public id = '';
  public className = '';
  public hidden = false;
  public disabled = false;
  public title = '';
  public type = '';
  public tabIndex = 0;
  public width = 0;
  public height = 0;
  public isConnected = true;
  public parentNode: FakeElement | FakeDocument | null = null;
  public parentElement: FakeElement | null = null;
  public style: Record<string, string> | undefined;
  public readonly attributes = new Map<string, string>();
  public readonly children: FakeElement[] = [];
  public readonly listeners: Array<{
    readonly type: string;
    readonly listener: (ev: unknown) => void;
  }> = [];
  public focusCount = 0;
  public blurCount = 0;
  public classList: {
    add: (...tokens: string[]) => void;
    remove: (...tokens: string[]) => void;
    toggle: (token: string, force?: boolean) => boolean;
    contains: (token: string) => boolean;
  };
  public remove?: () => void;
  public getContext?: (type: string) => CanvasRenderingContext2D | null;
  private _textContent = '';
  private readonly ownerDoc: FakeDocument;

  constructor(tagName: string, ownerDoc: FakeDocument, options?: FakeDomOptions) {
    this.tagName = tagName.toUpperCase();
    this.ownerDoc = ownerDoc;

    if (options?.throwingStyle) {
      Object.defineProperty(this, 'style', {
        configurable: true,
        get() {
          throw new TypeError('style getter blocked');
        },
      });
    } else if (options?.omitStyle) {
      this.style = undefined;
    } else {
      this.style = {};
    }

    this.classList = {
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
      toggle: (token: string, force?: boolean): boolean => {
        const list = this.className.split(/\s+/).filter(Boolean);
        const has = list.includes(token);
        const want = force === undefined ? !has : force;
        if (want && !has) list.push(token);
        if (!want && has) list.splice(list.indexOf(token), 1);
        this.className = list.join(' ');
        return want;
      },
      contains: (token: string): boolean =>
        this.className.split(/\s+/).filter(Boolean).includes(token),
    };

    if (options?.throwingRemove) {
      this.remove = (): void => {
        throw new Error('backdrop.remove() threw');
      };
    } else if (!options?.omitRemove) {
      this.remove = (): void => {
        if (this.parentNode instanceof FakeElement) {
          this.parentNode.removeChild(this);
        } else {
          this.parentNode = null;
          this.parentElement = null;
          this.setConnectedRecursive(false);
        }
      };
    }

    if (this.tagName === 'CANVAS') {
      if (options?.throwingCanvasGetContext) {
        this.getContext = (): CanvasRenderingContext2D | null => {
          throw new Error('canvas.getContext threw');
        };
      } else if (options?.partialCanvasContext) {
        this.getContext = (): CanvasRenderingContext2D | null =>
          ({}) as unknown as CanvasRenderingContext2D;
      } else if (options?.throwingCanvasContextMethods) {
        this.getContext = (): CanvasRenderingContext2D | null =>
          ({
            setTransform() {
              throw new Error('setTransform blocked');
            },
            clearRect() {
              throw new Error('clearRect blocked');
            },
          }) as unknown as CanvasRenderingContext2D;
      } else if (!options?.omitCanvasGetContext) {
        this.getContext = (): CanvasRenderingContext2D | null => null;
      }
    }
  }

  public get textContent(): string {
    if (this.children.length === 0) return this._textContent;
    return this._textContent + this.children.map((c) => c.textContent).join('');
  }

  public set textContent(val: string) {
    this._textContent = val;
    for (const c of this.children) {
      c.parentNode = null;
      c.parentElement = null;
      c.isConnected = false;
    }
    this.children.length = 0;
  }

  public hasToken(token: string): boolean {
    return this.className.split(/\s+/).filter(Boolean).includes(token);
  }

  public appendChild<T extends FakeElement>(child: T): T {
    if (child.parentNode instanceof FakeElement) {
      child.parentNode.removeChild(child);
    }
    child.parentNode = this;
    child.parentElement = this;
    child.setConnectedRecursive(this.isConnected);
    this.children.push(child);
    return child;
  }

  private setConnectedRecursive(connected: boolean): void {
    this.isConnected = connected;
    for (const c of this.children) {
      c.setConnectedRecursive(connected);
    }
  }

  public removeChild(child: FakeElement): void {
    const idx = this.children.indexOf(child);
    if (idx >= 0) {
      this.children.splice(idx, 1);
      child.parentNode = null;
      child.parentElement = null;
      child.setConnectedRecursive(false);
      if (this.ownerDoc.rawActiveElement === child) {
        this.ownerDoc.rawActiveElement = null;
      }
    }
  }

  public replaceChildren(...nodes: FakeElement[]): void {
    for (const c of this.children) {
      c.parentNode = null;
      c.parentElement = null;
      c.setConnectedRecursive(false);
    }
    this.children.length = 0;
    this._textContent = '';
    for (const n of nodes) {
      this.appendChild(n);
    }
  }

  public setAttribute(name: string, value: string): void {
    this.attributes.set(name, String(value));
    if (name === 'id') this.id = String(value);
  }

  public getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  public getAttributeNames(): string[] {
    return Array.from(this.attributes.keys());
  }

  public removeAttribute(name: string): void {
    this.attributes.delete(name);
  }

  public addEventListener(type: string, listener: (ev: unknown) => void): void {
    this.listeners.push({ type, listener });
  }

  public removeEventListener(type: string, listener: (ev: unknown) => void): void {
    for (let i = this.listeners.length - 1; i >= 0; i -= 1) {
      if (this.listeners[i]!.type === type && this.listeners[i]!.listener === listener) {
        this.listeners.splice(i, 1);
      }
    }
  }

  public focus(): void {
    this.focusCount += 1;
    this.ownerDoc.rawActiveElement = this;
  }

  public blur(): void {
    this.blurCount += 1;
    if (this.ownerDoc.rawActiveElement === this) {
      this.ownerDoc.rawActiveElement = null;
    }
  }

  public closest(selector: string): FakeElement | null {
    let cur: FakeElement | FakeDocument | null = this;
    let depth = 0;
    while (cur instanceof FakeElement && depth < 64) {
      if (selector === '[role="dialog"]' && cur.getAttribute('role') === 'dialog') return cur;
      if (selector === '[hidden]' && (cur.hidden || cur.attributes.has('hidden'))) return cur;
      cur = cur.parentNode;
      depth += 1;
    }
    return null;
  }

  public querySelectorAll(selector: string): FakeElement[] {
    if (selector === '[role="dialog"]') {
      return this.findAll((el) => el.getAttribute('role') === 'dialog');
    }
    return [];
  }

  public findAll(predicate: (el: FakeElement) => boolean): FakeElement[] {
    const out: FakeElement[] = [];
    const visit = (node: FakeElement): void => {
      if (predicate(node)) out.push(node);
      for (const child of node.children) visit(child);
    };
    visit(this);
    return out;
  }

  public findAllByClass(token: string): FakeElement[] {
    return this.findAll((el) => el.hasToken(token));
  }

  public findByClass(token: string): FakeElement | null {
    return this.findAllByClass(token)[0] ?? null;
  }
}

class FakeDocument {
  public readonly nodeType = 9;
  public rawActiveElement: unknown = null;
  public body: FakeElement | null = null;
  public documentElement: FakeElement | null = null;
  public querySelectorAll?: (selector: string) => FakeElement[];
  private readonly options: FakeDomOptions | undefined;

  constructor(options?: FakeDomOptions) {
    this.options = options;
    if (options?.throwingActiveElement) {
      Object.defineProperty(this, 'activeElement', {
        configurable: true,
        get() {
          throw new Error('activeElement blocked');
        },
      });
    } else {
      Object.defineProperty(this, 'activeElement', {
        configurable: true,
        get: () => this.rawActiveElement,
        set: (v: unknown) => {
          this.rawActiveElement = v;
        },
      });
    }
    if (options?.enableDocQuerySelectorAll) {
      this.querySelectorAll = (selector: string): FakeElement[] =>
        this.body ? this.body.querySelectorAll(selector) : [];
    }
  }

  public createElement(tag: string): FakeElement {
    return new FakeElement(tag, this, this.options);
  }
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

interface KeyDispatchResult {
  readonly defaultPrevented: boolean;
  readonly propagationStopped: boolean;
  readonly immediatePropagationStopped: boolean;
}

interface InstalledDom {
  readonly doc: FakeDocument;
  readonly body: FakeElement;
  readonly host: FakeElement;
  readonly computedStyles: WeakMap<object, Partial<CSSStyleDeclaration>>;
  readonly windowListeners: WindowListenerEntry[];
  dispatchWindowKeyDown(init: {
    readonly key: string;
    readonly code?: string;
    readonly shiftKey?: boolean;
    readonly ctrlKey?: boolean;
    readonly altKey?: boolean;
    readonly metaKey?: boolean;
    readonly isComposing?: boolean;
    readonly defaultPrevented?: boolean;
  }): KeyDispatchResult;
  restore(): void;
}

let activeDom: InstalledDom | null = null;

afterEach(() => {
  vi.restoreAllMocks();
  activeDom?.restore();
  activeDom = null;
});

function installFakeDom(options?: FakeDomOptions): InstalledDom {
  const prevDescriptors = new Map<string, PropertyDescriptor | undefined>();
  for (const key of DOM_KEYS) {
    prevDescriptors.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  }

  const computedStyles = options?.computedStyles ?? new WeakMap<object, Partial<CSSStyleDeclaration>>();
  const doc = new FakeDocument(options);
  const body = doc.createElement('body');
  const host = doc.createElement('div');
  body.appendChild(host);
  doc.body = body;
  const windowListeners: WindowListenerEntry[] = [];

  const winObj: Record<string, unknown> = {
    devicePixelRatio: 1,
    addEventListener(
      type: string,
      listener: (event: unknown) => void,
      opts?: boolean | { readonly capture?: boolean },
    ): void {
      const capture = typeof opts === 'boolean' ? opts : Boolean(opts?.capture);
      windowListeners.push({ type, listener, capture });
    },
    removeEventListener(
      type: string,
      listener: (event: unknown) => void,
      opts?: boolean | { readonly capture?: boolean },
    ): void {
      const capture = typeof opts === 'boolean' ? opts : Boolean(opts?.capture);
      for (let i = windowListeners.length - 1; i >= 0; i -= 1) {
        const entry = windowListeners[i]!;
        if (entry.type === type && entry.listener === listener && entry.capture === capture) {
          windowListeners.splice(i, 1);
        }
      }
    },
    getComputedStyle(el: object): Partial<CSSStyleDeclaration> {
      if (options?.throwingGetComputedStyle) {
        throw new Error('getComputedStyle blocked');
      }
      return computedStyles.get(el) ?? {};
    },
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
  };

  Object.defineProperty(globalThis, 'document', {
    value: doc,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, 'window', {
    value: winObj,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, 'HTMLElement', {
    value: FakeElement,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, 'HTMLButtonElement', {
    value: FakeElement,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, 'HTMLCanvasElement', {
    value: FakeElement,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, 'Element', {
    value: FakeElement,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, 'Node', {
    value: FakeElement,
    configurable: true,
    writable: true,
  });

  const installed: InstalledDom = {
    doc,
    body,
    host,
    computedStyles,
    windowListeners,
    dispatchWindowKeyDown(init): KeyDispatchResult {
      let defaultPrevented = Boolean(init.defaultPrevented);
      let propagationStopped = false;
      let immediatePropagationStopped = false;
      const ev = {
        key: init.key,
        code: init.code ?? init.key,
        shiftKey: Boolean(init.shiftKey),
        ctrlKey: Boolean(init.ctrlKey),
        altKey: Boolean(init.altKey),
        metaKey: Boolean(init.metaKey),
        isComposing: Boolean(init.isComposing),
        get defaultPrevented(): boolean {
          return defaultPrevented;
        },
        preventDefault(): void {
          defaultPrevented = true;
        },
        stopPropagation(): void {
          propagationStopped = true;
        },
        stopImmediatePropagation(): void {
          immediatePropagationStopped = true;
        },
      };
      for (const entry of [...windowListeners]) {
        if (entry.type === 'keydown') {
          entry.listener(ev);
          if (immediatePropagationStopped) break;
        }
      }
      return { defaultPrevented, propagationStopped, immediatePropagationStopped };
    },
    restore(): void {
      for (const key of DOM_KEYS) {
        const desc = prevDescriptors.get(key);
        if (desc) {
          Object.defineProperty(globalThis, key, desc);
        } else {
          delete (globalThis as Record<string, unknown>)[key];
        }
      }
    },
  };

  activeDom = installed;
  return installed;
}

function makeDefeatSettlementFixture(): SettlementView {
  return {
    outcome: 'defeat',
    floorReached: 2,
    maxFloor: 5,
    turnsElapsed: 24,
    battlesWon: 3,
    pactsSucceeded: 1,
    pactsAttempted: 2,
    relicsCollected: 2,
    previousCodexBoundCount: 3,
    codexBoundCount: 5,
    codexDiscoveredCount: 8,
    codexTotalSpecies: 48,
    nextRunBonusPct: 1.0,
    nextRunBonusLabel: '+1.0%',
    runBonusDeltaLabel: '+0.4%',
    nextTargetHint: '第 2 层常出没「苔蚀兽」，先叠虚弱再按 [P] 结契。',
    defeatPostmortem: '复盘：面对木行高盾敌阵未切出火行主战，下局可先以挂弱破盾再转爆发收尾。',
    newlyBoundSpecies: ['苔蚀兽'],
    newlyBoundBeasts: [
      { speciesId: 'corrode_moss', name: '苔蚀兽', clan: 'corrode', element: 'wood' },
    ],
  };
}

function makeCodexFixture(): CodexView {
  return createPreviewViewModelSource('settlement').getSnapshot().codex;
}

function createStackedDialog(
  doc: FakeDocument,
  parent: FakeElement,
  backdropClass: string,
  zIndex?: string,
): { readonly backdrop: FakeElement; readonly dialog: FakeElement; readonly btn: FakeElement } {
  const backdrop = doc.createElement('div');
  backdrop.className = backdropClass;
  if (zIndex !== undefined && backdrop.style) {
    backdrop.style.zIndex = zIndex;
  }
  const dialog = doc.createElement('section');
  dialog.setAttribute('role', 'dialog');
  dialog.setAttribute('aria-modal', 'true');
  const btn = doc.createElement('button');
  btn.textContent = '其他弹窗按钮';
  dialog.appendChild(btn);
  backdrop.appendChild(dialog);
  parent.appendChild(backdrop);
  return { backdrop, dialog, btn };
}

// =============================================================================
// 1. Live Top #1 (b94fae7d): Battle Action Separation, Pact Pull, 720p Padding & Neg Factor Chip
// =============================================================================

describe('R69-B7M Top #1 (b94fae7d): Battle action [Tab]/[P] palette separation, pact warmth, 720p padding & negative factor chip', () => {
  it('separates [Tab] target button onto cold teal/jade palette (>= 7.0:1 Normal/Protan/Deutan) with (0,3,0) hover beating .nc-btn', () => {
    const css = stripCssComments(readRepoFile('src/ui/styles.css'));
    const baseCss = extractBaseCssOutsideMedia(css);
    const bgIndigo = resolveCssHexVar(css, '--nc-bg-indigo');
    const bgPanel = resolveCssHexVar(css, '--nc-bg-panel');

    const targetRule = extractLastStandaloneRuleBlock(baseCss, '.nc-battle-action-btn--target');
    expect(targetRule.length, 'Missing .nc-battle-action-btn--target rule').toBeGreaterThan(0);

    // Must abandon warm ochre/amber so amber belongs exclusively to [P] 结契
    expect(targetRule).not.toMatch(/--nc-foe-ochre|--nc-amber-/);
    expect(targetRule).toMatch(/border-color:\s*var\(--nc-ally-teal\)/);
    expect(targetRule).toMatch(/color:\s*var\(--nc-jade-bright\)/);
    expect(targetRule).toMatch(/background:\s*rgba\(\s*18\s*,\s*36\s*,\s*46\s*,\s*0?\.92\s*\)/);

    const targetBgDecl = /background:\s*([^;]+);/.exec(targetRule)?.[1] ?? '';
    const targetFgDecl = /(?:^|[;\s])color:\s*([^;]+);/.exec(targetRule)?.[1] ?? '';
    const targetBorderDecl = /border-color:\s*([^;]+);/.exec(targetRule)?.[1] ?? '';

    for (const backdrop of [bgIndigo, bgPanel] as const) {
      const surface = resolveCssColorDecl(css, targetBgDecl, backdrop);
      const fg = resolveCssColorDecl(css, targetFgDecl, surface);
      const border = resolveCssColorDecl(css, targetBorderDecl, backdrop);
      expectContrastAllModes(fg, surface, 7.0, '.nc-battle-action-btn--target text');
      expectContrastAllModes(border, backdrop, 6.0, '.nc-battle-action-btn--target border');
    }

    // Hover must use (0,3,0) :not(:disabled):hover so it beats .nc-btn:hover:not(:disabled) (0,3,0)
    const targetHover = extractLastStandaloneRuleBlock(
      baseCss,
      '.nc-battle-action-btn--target:not(:disabled):hover',
    );
    expect(
      targetHover.length,
      'Missing (0,3,0) .nc-battle-action-btn--target:not(:disabled):hover rule',
    ).toBeGreaterThan(0);
    expect(targetHover).not.toMatch(/--nc-amber-/);
    expect(css.indexOf('.nc-battle-action-btn--target:not(:disabled):hover')).toBeGreaterThan(
      css.indexOf('.nc-btn:hover:not(:disabled)'),
    );

    const hoverBgDecl = /background:\s*([^;]+);/.exec(targetHover)?.[1] ?? '';
    const hoverFgDecl = /(?:^|[;\s])color:\s*([^;]+);/.exec(targetHover)?.[1] ?? targetFgDecl;
    const hoverSurface = resolveCssColorDecl(css, hoverBgDecl, bgIndigo);
    const hoverFg = resolveCssColorDecl(css, hoverFgDecl, hoverSurface);
    expectContrastAllModes(hoverFg, hoverSurface, 7.0, '.nc-battle-action-btn--target hover text');
  });

  it('brightens enabled [P] pact button warm amber fill/text/inset glow while preserving (0,1,0) coach-pulse precedence and >= 8:1/7:1 contrast', () => {
    const css = stripCssComments(readRepoFile('src/ui/styles.css'));
    const baseCss = extractBaseCssOutsideMedia(css);
    const bgIndigo = resolveCssHexVar(css, '--nc-bg-indigo');
    const bgElevated = resolveCssHexVar(css, '--nc-bg-elevated');

    const activePactRule = extractLastStandaloneRuleBlock(
      baseCss,
      '.nc-battle-action-btn--pact:where(:not(:disabled))',
    );
    expect(activePactRule.length).toBeGreaterThan(0);
    expect(activePactRule).toMatch(/background:\s*rgba\(\s*58\s*,\s*40\s*,\s*18\s*,\s*0?\.94\s*\)/);
    expect(activePactRule).toMatch(/color:\s*#FCE2B0/i);
    expect(activePactRule).toMatch(/box-shadow:[^;]*inset\s+0\s+1px\s+0\s+rgba\(\s*242\s*,\s*197\s*,\s*124\s*,\s*0?\.28\s*\)/);

    // Every :where(:not(:disabled)) pact rule must appear BEFORE .nc-btn--coach-pulse (0,1,0)
    const lastPactIdx = css.lastIndexOf('.nc-battle-action-btn--pact:where(:not(:disabled))');
    const coachIdx = css.indexOf('.nc-btn--coach-pulse');
    expect(lastPactIdx).toBeGreaterThan(-1);
    expect(coachIdx).toBeGreaterThan(lastPactIdx);

    // Contrast verification on the winning warm amber surface
    const pactBgDecl = /background:\s*([^;]+);/.exec(activePactRule)?.[1] ?? '';
    const pactFgDecl = /(?:^|[;\s])color:\s*([^;]+);/.exec(activePactRule)?.[1] ?? '';
    const pactBorderDecl = /border-color:\s*([^;]+);/.exec(activePactRule)?.[1] ?? 'var(--nc-amber-primary)';
    const pactSurface = resolveCssColorDecl(css, pactBgDecl, bgIndigo);
    const pactFg = resolveCssColorDecl(css, pactFgDecl, pactSurface);
    const pactBorder = resolveCssColorDecl(css, pactBorderDecl, bgIndigo);
    expect(contrastRatio(pactFg, pactSurface)).toBeGreaterThanOrEqual(8.0);
    expectContrastAllModes(pactFg, pactSurface, 7.0, '.nc-battle-action-btn--pact enabled text');
    expect(contrastRatio(pactBorder, bgIndigo)).toBeGreaterThanOrEqual(6.0);

    // Hover contrast over both indigo and elevated navy
    const activeHoverRule = extractLastStandaloneRuleBlock(
      baseCss,
      '.nc-battle-action-btn--pact:not(:disabled):hover',
    );
    expect(activeHoverRule.length).toBeGreaterThan(0);
    const hoverBgDecl = /background:\s*([^;]+);/.exec(activeHoverRule)?.[1] ?? '';
    const hoverFgDecl = /(?:^|[;\s])color:\s*([^;]+);/.exec(activeHoverRule)?.[1] ?? pactFgDecl;
    for (const baseBg of [bgIndigo, bgElevated] as const) {
      const hoverSurface = resolveCssColorDecl(css, hoverBgDecl, baseBg);
      const hoverFg = resolveCssColorDecl(css, hoverFgDecl, hoverSurface);
      expect(contrastRatio(hoverFg, hoverSurface)).toBeGreaterThanOrEqual(6.5);
    }
  });

  it('widens base non-dense .nc-battle-action-btn padding to 3px 9px while keeping dense (3px 3px) & compact overrides intact', () => {
    const css = stripCssComments(readRepoFile('src/ui/styles.css'));
    const baseCss = extractBaseCssOutsideMedia(css);

    const activeBaseBtn = extractLastStandaloneRuleBlock(baseCss, '.nc-battle-action-btn');
    expect(activeBaseBtn).toMatch(/padding:\s*3px\s+9px/);

    // Must precede dense override so 6-button Boss battles keep compact 3px 3px
    const lastBaseBtnIdx = baseCss.lastIndexOf('\n.nc-battle-action-btn {');
    const denseBtnIdx = baseCss.indexOf('\n.nc-battle-actions--dense .nc-battle-action-btn {');
    expect(lastBaseBtnIdx).toBeGreaterThan(-1);
    expect(denseBtnIdx).toBeGreaterThan(lastBaseBtnIdx);

    const denseRule = extractLastStandaloneRuleBlock(
      baseCss,
      '.nc-battle-actions--dense .nc-battle-action-btn',
    );
    expect(denseRule).toMatch(/padding:\s*3px\s+3px/);
  });

  it('brightens .nc-factor-chip--neg text to #FFC7BE with dark-crimson tint & left breathing room (>= 5.5:1 AA/CVD)', () => {
    const css = stripCssComments(readRepoFile('src/ui/styles.css'));
    const baseCss = extractBaseCssOutsideMedia(css);
    const bgPanel = resolveCssHexVar(css, '--nc-bg-panel');
    const bgIndigo = resolveCssHexVar(css, '--nc-bg-indigo');

    const activeNegRule = extractLastStandaloneRuleBlock(baseCss, '.nc-factor-chip--neg');
    expect(activeNegRule).toMatch(/color:\s*#FFC7BE/i);
    expect(activeNegRule).toMatch(/background:\s*rgba\(\s*56\s*,\s*22\s*,\s*30\s*,\s*0?\.88\s*\)/);
    expect(activeNegRule).toMatch(/padding-left:\s*9px/);

    const negBgDecl = /background:\s*([^;]+);/.exec(activeNegRule)?.[1] ?? '';
    const negFg = parseHexColor('#FFC7BE');
    expectContrastAllModes(negFg, bgPanel, 5.5, '.nc-factor-chip--neg over panel');
    expectContrastAllModes(
      negFg,
      resolveCssColorDecl(css, negBgDecl, bgPanel),
      5.5,
      '.nc-factor-chip--neg over burgundy fill on panel',
    );
    expectContrastAllModes(
      negFg,
      resolveCssColorDecl(css, negBgDecl, bgIndigo),
      5.5,
      '.nc-factor-chip--neg over burgundy fill on indigo',
    );

    // 720p non-compact keeps extra left breathing room on negative factor chips
    const block780 = extractMediaBlock(css, /@media\s*\(\s*max-height:\s*780px\s*\)/);
    const neg780 = extractLastStandaloneRuleBlock(
      block780,
      '.nc-binding-factors:not(.nc-binding-factors--compact) > .nc-factor-chip--neg',
    );
    expect(neg780).toMatch(/padding-left:\s*9px/);
  });
});

// =============================================================================
// 2. Live Top #2 (0397f1c6): Codex Left Grid Pane Soft Bottom Feathered Mask
// =============================================================================

describe('R69-B7M Top #2 (0397f1c6): Codex left scroll grid soft bottom feathered mask without layout shift or blur', () => {
  it('adds ~18px bottom linear-gradient mask-image to .nc-codex-grid-pane while preserving padding, zero height override, and zero blur', () => {
    const css = stripCssComments(readRepoFile('src/ui/styles.css'));
    const baseCss = extractBaseCssOutsideMedia(css);

    const gridPaneBlocks = extractAllStandaloneRuleBlocks(baseCss, '.nc-codex-grid-pane');
    expect(gridPaneBlocks.length).toBeGreaterThan(0);
    const combinedGridPane = gridPaneBlocks.join('\n');

    // Padding untouched (12px 14px), no fixed height override, no blur/backdrop-filter
    expect(combinedGridPane).toMatch(/padding:\s*12px\s+14px/);
    expect(combinedGridPane).not.toMatch(/(?:^|[;\s])height\s*:/);
    expect(combinedGridPane).not.toMatch(/backdrop-filter|blur\(/i);

    // Soft bottom fade only in final ~18px (keeps scrolled-to-bottom last row text > 18px clear)
    expect(combinedGridPane).toMatch(
      /-webkit-mask-image:\s*linear-gradient\([\s\S]*?180deg[\s\S]*?calc\(\s*100%\s*-\s*18px\s*\)[\s\S]*?100%\s*\)/,
    );
    expect(combinedGridPane).toMatch(
      /(?:^|[;\s])mask-image:\s*linear-gradient\([\s\S]*?180deg[\s\S]*?calc\(\s*100%\s*-\s*18px\s*\)[\s\S]*?100%\s*\)/,
    );
  });
});

// =============================================================================
// 3A. Live Top #3: Settlement 720p/1024x640 Compaction & Unified Footer Surface
// =============================================================================

describe('R69-B7M Top #3 CSS: Settlement 720p/1024x640 vertical compaction & unified sticky footer background', () => {
  it('unifies .nc-settlement-actions surface & bottom skirt shadow to rgba(18, 25, 43, 0.97) matching .nc-settlement-card', () => {
    const css = stripCssComments(readRepoFile('src/ui/styles.css'));
    const baseCss = extractBaseCssOutsideMedia(css);

    const cardRule = extractLastStandaloneRuleBlock(baseCss, '.nc-settlement-card');
    expect(cardRule).toMatch(/background:\s*rgba\(\s*18\s*,\s*25\s*,\s*43\s*,\s*0?\.97\s*\)/);

    const activeActionsRule = extractLastStandaloneRuleBlock(baseCss, '.nc-settlement-actions');
    expect(activeActionsRule).toMatch(/background:\s*rgba\(\s*18\s*,\s*25\s*,\s*43\s*,\s*0?\.97\s*\)/);
    expect(activeActionsRule).toMatch(/0\s+24px\s+0\s+rgba\(\s*18\s*,\s*25\s*,\s*43\s*,\s*0?\.97\s*\)/);
  });

  it('tightens settlement hook, unlock banner (beating late base specificity), bound-box & growth-box in both 720p and 1024x640 media blocks', () => {
    const css = stripCssComments(readRepoFile('src/ui/styles.css'));
    const block780 = extractMediaBlock(css, /@media\s*\(\s*max-height:\s*780px\s*\)/);
    const block1240 = extractMediaBlock(
      css,
      /@media\s*\(\s*max-width:\s*1240px\s*\)\s*,\s*\(\s*max-height:\s*680px\s*\)/,
    );

    for (const [label, block] of [
      ['@media (max-height: 780px)', block780],
      ['@media (max-width: 1240px), (max-height: 680px)', block1240],
    ] as const) {
      expect(block.length, `Missing ${label}`).toBeGreaterThan(0);

      const nextHook = extractLastStandaloneRuleBlock(block, '.nc-settlement-next-hook');
      expect(nextHook, `${label} .nc-settlement-next-hook`).toMatch(/padding:\s*5px\s+10px/);
      expect(nextHook, `${label} .nc-settlement-next-hook line-height`).toMatch(/line-height:\s*1\.32/);

      // Must use (0,2,0) .nc-settlement-bound-box > .nc-settlement-unlock-banner so it beats late base (0,1,0) rule
      const unlockBanner = extractLastStandaloneRuleBlock(
        block,
        '.nc-settlement-bound-box > .nc-settlement-unlock-banner',
      );
      expect(
        unlockBanner,
        `${label} .nc-settlement-bound-box > .nc-settlement-unlock-banner`,
      ).toMatch(/padding:\s*4px\s+10px/);

      const boundBox = extractLastStandaloneRuleBlock(block, '.nc-settlement-bound-box');
      expect(boundBox, `${label} .nc-settlement-bound-box gap`).toMatch(/gap:\s*5px/);

      const growthBox = extractLastStandaloneRuleBlock(block, '.nc-settlement-growth-box');
      expect(growthBox, `${label} .nc-settlement-growth-box gap`).toMatch(/gap:\s*3px/);
    }
  });
});

// =============================================================================
// 3B. Audit bc89bf26 #5 [P1]: Settlement z-index/LCA/Visibility Focus Trap & Stub Guards
// =============================================================================

describe('R69-B7M Audit bc89bf26 #5 [P1]: settlementOverlay z-index-aware hasHigherOpenDialog & headless stub hardening', () => {
  it('keeps Tab trap & first-open auto-focus working when a lower-z residual dialog (z=55..56) is open before or after settlement (z=60)', () => {
    const dom = installFakeDom();
    const onUiSound = vi.fn<(variant: 'focus' | 'confirm') => void>();

    // Mount lower-z residual shrine (z=55) BEFORE settlement
    const shrineBefore = createStackedDialog(dom.doc, dom.host, 'nc-shrine-backdrop', '55');
    shrineBefore.btn.focus();

    const overlay = mountSettlementOverlay(dom.host as unknown as HTMLElement, {
      onReturnToBaseCamp: vi.fn(),
      onRestartRun: vi.fn(),
      onOpenCodex: vi.fn(),
      onUiSound,
    });

    try {
      const settleBackdrop = dom.host.findByClass('nc-settlement-backdrop')!;
      settleBackdrop.style!.zIndex = '60';

      // Also append a lower-z vault (z=56) AFTER settlement in DOM order and put focus in it!
      const vaultAfter = createStackedDialog(dom.doc, dom.host, 'nc-vault-backdrop', '56');
      vaultAfter.btn.focus();

      // Opening settlement (z=60) MUST take initial focus despite lower-z open dialogs (55 & 56)
      overlay.update(makeDefeatSettlementFixture(), makeCodexFixture(), false, {
        reducedMotion: true,
        unlockNoticeTitles: ['残薪系首发'],
      });
      const baseCampBtn = dom.host.findByClass('nc-settlement-basecamp-btn')!;
      const codexBtn = dom.host.findByClass('nc-settlement-codex-btn')!;
      expect(dom.doc.rawActiveElement).toBe(baseCampBtn);

      // Even if focus somehow wandered into lower-z vault (z=56), Shift+Tab / Tab MUST still be trapped by settlement (z=60)
      vaultAfter.btn.focus();
      onUiSound.mockClear();
      const tabResult = dom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab', shiftKey: false });
      expect(tabResult.defaultPrevented).toBe(true);
      expect(tabResult.immediatePropagationStopped).toBe(true);
      expect(dom.doc.rawActiveElement).toBe(baseCampBtn);
      expect(onUiSound).toHaveBeenCalledWith('focus');

      // Wrapping Shift+Tab from baseCampBtn wraps to codexBtn even with lower-z dialogs open
      const shiftTabResult = dom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab', shiftKey: true });
      expect(shiftTabResult.defaultPrevented).toBe(true);
      expect(dom.doc.rawActiveElement).toBe(codexBtn);
    } finally {
      overlay.destroy();
    }
  });

  it('does NOT steal focus on first open and yields Tab when a higher-z dialog (z=65/85/90) is open (including DOM-earlier & sibling-container LCA)', () => {
    const dom = installFakeDom({ enableDocQuerySelectorAll: true });
    const onUiSound = vi.fn<(variant: 'focus' | 'confirm') => void>();

    // Higher-z baseCamp (z=65) mounted BEFORE settlement in DOM order
    const baseCampEarlier = createStackedDialog(dom.doc, dom.host, 'nc-basecamp-backdrop', '65');
    baseCampEarlier.btn.focus();

    const overlay = mountSettlementOverlay(dom.host as unknown as HTMLElement, {
      onReturnToBaseCamp: vi.fn(),
      onRestartRun: vi.fn(),
      onOpenCodex: vi.fn(),
      onUiSound,
    });

    try {
      const settleBackdrop = dom.host.findByClass('nc-settlement-backdrop')!;
      settleBackdrop.style!.zIndex = '60';

      // First open while baseCamp (z=65) is visible: MUST NOT steal focus!
      overlay.update(makeDefeatSettlementFixture(), makeCodexFixture(), false, {
        reducedMotion: true,
      });
      expect(dom.doc.rawActiveElement).toBe(baseCampEarlier.btn);

      // Tab MUST yield to baseCamp (z=65)
      const tabYield = dom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab' });
      expect(tabYield.defaultPrevented).toBe(false);
      expect(tabYield.propagationStopped).toBe(false);
      expect(onUiSound).not.toHaveBeenCalled();

      // Close settlement and hide baseCamp, then open sibling-container codex (z=90) on document.body (outside host!)
      overlay.update(null, makeCodexFixture());
      baseCampEarlier.backdrop.hidden = true;

      const siblingRoot = dom.doc.createElement('div');
      dom.body.appendChild(siblingRoot);
      const codexExternal = createStackedDialog(dom.doc, siblingRoot, 'nc-codex-backdrop', '90');
      codexExternal.btn.focus();

      // Re-open settlement while external codex (z=90) is visible: MUST NOT steal focus!
      overlay.update(makeDefeatSettlementFixture(), makeCodexFixture(), false, {
        reducedMotion: true,
      });
      expect(dom.doc.rawActiveElement).toBe(codexExternal.btn);

      const tabYieldCodex = dom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab' });
      expect(tabYieldCodex.defaultPrevented).toBe(false);
      expect(onUiSound).not.toHaveBeenCalled();
    } finally {
      overlay.destroy();
    }
  });

  it('ignores higher-z dialogs hidden via display:none, visibility:hidden, visibility:collapse, or aria-hidden="true"', () => {
    const dom = installFakeDom();
    const onUiSound = vi.fn<(variant: 'focus' | 'confirm') => void>();

    const overlay = mountSettlementOverlay(dom.host as unknown as HTMLElement, {
      onReturnToBaseCamp: vi.fn(),
      onRestartRun: vi.fn(),
      onOpenCodex: vi.fn(),
      onUiSound,
    });

    try {
      const settleBackdrop = dom.host.findByClass('nc-settlement-backdrop')!;
      settleBackdrop.style!.zIndex = '60';

      const dNone = createStackedDialog(dom.doc, dom.host, 'nc-basecamp-backdrop', '65');
      dNone.backdrop.style!.display = 'none';

      const dVisHidden = createStackedDialog(dom.doc, dom.host, 'nc-chronicle-backdrop', '85');
      dom.computedStyles.set(dVisHidden.backdrop, { visibility: 'hidden' });

      const dVisCollapse = createStackedDialog(dom.doc, dom.host, 'nc-codex-backdrop', '90');
      dom.computedStyles.set(dVisCollapse.dialog, { visibility: 'collapse' });

      const dAriaHidden = createStackedDialog(dom.doc, dom.host, 'nc-codex-backdrop', '90');
      dAriaHidden.backdrop.setAttribute('aria-hidden', 'true');

      // All higher-z dialogs are invisible -> settlement takes initial focus & traps Tab normally
      overlay.update(makeDefeatSettlementFixture(), makeCodexFixture(), false, {
        reducedMotion: true,
      });
      const baseCampBtn = dom.host.findByClass('nc-settlement-basecamp-btn')!;
      const codexBtn = dom.host.findByClass('nc-settlement-codex-btn')!;
      expect(dom.doc.rawActiveElement).toBe(baseCampBtn);

      const wrapBack = dom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab', shiftKey: true });
      expect(wrapBack.defaultPrevented).toBe(true);
      expect(dom.doc.rawActiveElement).toBe(codexBtn);
      expect(onUiSound).toHaveBeenCalledWith('focus');
    } finally {
      overlay.destroy();
    }
  });

  it('survives hostile/throwing DOM & Canvas2D stubs, zeroes canvas dimensions when !ctx, and falls back to parentNode.removeChild in destroy()', () => {
    // Case A: null getContext('2d') MUST zero canvas width & height (no dead backing store allocation)
    const domNullCtx = installFakeDom();
    const overlayNullCtx = mountSettlementOverlay(domNullCtx.host as unknown as HTMLElement, {
      onRestartRun: vi.fn(),
    });
    try {
      overlayNullCtx.update(makeDefeatSettlementFixture(), makeCodexFixture(), false, {
        reducedMotion: true,
      });
      const canvases = domNullCtx.host.findAll((el) => el.tagName === 'CANVAS');
      expect(canvases.length).toBeGreaterThan(0);
      for (const c of canvases) {
        expect(c.width).toBe(0);
        expect(c.height).toBe(0);
      }
    } finally {
      overlayNullCtx.destroy();
      domNullCtx.restore();
      activeDom = null;
    }

    // Case B: omitStyle + omitRemove + omitCanvasGetContext -> update() & destroy() succeed cleanly,
    // backdrop.hidden becomes true and parentNode.removeChild detaches backdrop!
    const domMinimal = installFakeDom({
      omitStyle: true,
      omitRemove: true,
      omitCanvasGetContext: true,
    });
    const overlayMinimal = mountSettlementOverlay(domMinimal.host as unknown as HTMLElement, {
      onReturnToBaseCamp: vi.fn(),
      onRestartRun: vi.fn(),
      onOpenCodex: vi.fn(),
    });
    const minimalBackdrop = domMinimal.host.findByClass('nc-settlement-backdrop')!;
    expect(() =>
      overlayMinimal.update(makeDefeatSettlementFixture(), makeCodexFixture(), false, {
        reducedMotion: true,
      }),
    ).not.toThrow();
    expect(minimalBackdrop.hidden).toBe(false);
    expect(() => overlayMinimal.destroy()).not.toThrow();
    expect(minimalBackdrop.hidden).toBe(true);
    expect(minimalBackdrop.parentNode).toBeNull();
    expect(overlayMinimal.isOpen()).toBe(false);
    domMinimal.restore();
    activeDom = null;

    // Case C: Hostile throwing getters (style, getContext, getComputedStyle, activeElement, querySelectorAll, remove)
    const domHostile = installFakeDom({
      throwingStyle: true,
      throwingCanvasGetContext: true,
      throwingGetComputedStyle: true,
      throwingActiveElement: true,
      throwingRemove: true,
    });
    domHostile.host.querySelectorAll = () => {
      throw new Error('querySelectorAll blocked');
    };
    const overlayHostile = mountSettlementOverlay(domHostile.host as unknown as HTMLElement, {
      onRestartRun: vi.fn(),
    });
    expect(() =>
      overlayHostile.update(makeDefeatSettlementFixture(), makeCodexFixture(), false, {
        reducedMotion: true,
      }),
    ).not.toThrow();
    expect(() => domHostile.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab' })).not.toThrow();
    expect(() => overlayHostile.destroy()).not.toThrow();
    expect(overlayHostile.isOpen()).toBe(false);
    expect(domHostile.windowListeners).toHaveLength(0);
    domHostile.restore();
    activeDom = null;

    // Case D: Partial Canvas2D context (omits setTransform/clearRect) & throwing setTransform/clearRect
    for (const opts of [
      { partialCanvasContext: true },
      { throwingCanvasContextMethods: true },
    ] as const) {
      const domCtx = installFakeDom(opts);
      const overlayCtx = mountSettlementOverlay(domCtx.host as unknown as HTMLElement, {
        onRestartRun: vi.fn(),
      });
      try {
        expect(() =>
          overlayCtx.update(makeDefeatSettlementFixture(), makeCodexFixture(), false, {
            reducedMotion: true,
          }),
        ).not.toThrow();
      } finally {
        overlayCtx.destroy();
        domCtx.restore();
        activeDom = null;
      }
    }
  });

  it('preserves .nc-nowrap and .nc-settlement-sub-clause structure & starter carryover copy untouched', () => {
    const dom = installFakeDom();
    const overlay = mountSettlementOverlay(dom.host as unknown as HTMLElement, {
      onReturnToBaseCamp: vi.fn(),
      onRestartRun: vi.fn(),
      onOpenCodex: vi.fn(),
    });
    try {
      overlay.update(makeDefeatSettlementFixture(), makeCodexFixture(), false, {
        reducedMotion: true,
      });
      const clauses = dom.host.findAllByClass('nc-settlement-sub-clause');
      const nowraps = dom.host.findAllByClass('nc-nowrap');
      expect(clauses).toHaveLength(2);
      expect(nowraps.length).toBeGreaterThanOrEqual(2);
      expect(clauses[0]!.textContent).toContain('含首发首次入谱 1 种');
      expect(clauses[1]!.textContent).toContain('已目击 8/48');
    } finally {
      overlay.destroy();
    }
  });
});

// =============================================================================
// 4. Hard Redlines Across Owned Files
// =============================================================================

describe('R69-B7M Hard Redlines: CSS & TS invariants across owned files', () => {
  it('enforces zero 100vh, zero #000/#FFF, >=12px fonts, zero blur/backdrop-filter, zero western stars, balanced braces, media order & TS hygiene', () => {
    const rawCss = readRepoFile('src/ui/styles.css');
    const css = stripCssComments(rawCss);

    expect(css).not.toMatch(/\b100vh\b/i);
    expect(css).not.toMatch(/#(?:000000|ffffff)\b/i);
    expect(css).not.toMatch(/#(?:000|fff)(?![0-9a-f])/i);
    expect(css).not.toMatch(/backdrop-filter:(?!\s*none\b)|\bblur\s*\(/i);
    expect(rawCss).not.toContain('★');

    for (const m of css.matchAll(/font-size:\s*(\d+(?:\.\d+)?)px/gi)) {
      expect(Number.parseFloat(m[1] ?? '0')).toBeGreaterThanOrEqual(VIEWPORT.minFontPx);
    }

    let depth = 0;
    for (let i = 0; i < css.length; i += 1) {
      if (css[i] === '{') depth += 1;
      else if (css[i] === '}') {
        depth -= 1;
        expect(depth, `Unmatched closing brace at offset ${i}`).toBeGreaterThanOrEqual(0);
      }
    }
    expect(depth, 'Unclosed opening brace in styles.css').toBe(0);

    const lastH780 = css.lastIndexOf('@media (max-height: 780px)');
    const firstH660 = css.indexOf('@media (max-height: 660px)');
    expect(lastH780).toBeGreaterThan(-1);
    expect(firstH660).toBeGreaterThan(lastH780);

    const rawSettlementTs = readRepoFile('src/ui/settlementOverlay.ts');
    const settlementCode = stripTsComments(rawSettlementTs);
    expect(settlementCode).not.toMatch(/\bany\b/);
    expect(rawSettlementTs).not.toMatch(/@ts-ignore|eslint-disable/);
    expect(settlementCode).not.toMatch(/\binnerHTML\b|\bMath\.random\b/);
    expect(rawSettlementTs).not.toContain('★');

    for (const rel of [
      'src/ui/styles.css',
      'src/ui/settlementOverlay.ts',
      'tests/r69-b7m-visual-top3-and-settlement.test.ts',
    ]) {
      expect(findForbiddenTerm(readRepoFile(rel)), `Forbidden term in ${rel}`).toBeNull();
    }
  });
});
